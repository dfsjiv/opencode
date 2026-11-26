import { isShellNotFoundError } from "@opencode/client/promise"
import { localPreviewURL } from "@/runtime/server/loopback"
import { uuid } from "@opencode/util/uuid"
import { createSignal, onCleanup } from "solid-js"
import type { useServerSDK } from "@/runtime/server/client"
import {
  initialPreviewState,
  transitionPreview,
  type PreviewEvent,
  type PreviewProcess,
  type PreviewState,
} from "./preview-machine"
import { readVerificationOutput } from "./verification-output"

type ShellAPI = Pick<ReturnType<typeof useServerSDK>["api"]["shell"], "create" | "get" | "list" | "remove" | "output">
type Watching = Extract<PreviewState, { type: "waiting" | "ready" }>

const REQUEST_TIMEOUT = 10_000
const START_REQUEST_TIMEOUT = 20_000
const READY_TIMEOUT = 60_000
const READY_POLL = 1_000
const RUNNING_POLL = 4_000

export function createPreviewRun(input: {
  api: ShellAPI
  directory: string
  probe: (url: string, mode: "port" | "http", signal: AbortSignal) => Promise<boolean>
  open: (url: string) => void
  remember: (process: PreviewProcess | undefined) => void
}) {
  const [state, setState] = createSignal(initialPreviewState)
  const lifetime = new AbortController()
  const location = { directory: input.directory }
  const request = () => ({ signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(REQUEST_TIMEOUT)]) })
  const dispatch = (event: PreviewEvent) => setState((current) => transitionPreview(current, event))
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    lifetime.abort()
    clearTimeout(timer)
    dispatch({ type: "dispose" })
  })

  const watch = async (current: Watching, deadline: number) => {
    if (state() !== current) return
    const { attempt, process } = current
    const ref = { id: process.id, location }
    try {
      let { data } = await input.api.get(ref, request())
      if (state() !== current) return
      if (data.metadata.verificationPreview !== process.token) {
        if (dispatch({ type: "failed", attempt, reason: "missing" }).type === "failed") input.remember(undefined)
        return
      }

      if (current.type === "waiting" && data.status === "running") {
        const ready = await input.probe(process.url, "http", lifetime.signal)
        if (state() !== current) return
        if (ready) {
          // The command may have exited while the HTTP probe was in flight, e.g. after losing a port race.
          data = (await input.api.get(ref, request())).data
          if (state() !== current) return
          if (data.status === "running") {
            const running = dispatch({ type: "reachable", attempt })
            if (running.type === "ready") {
              timer = setTimeout(() => void watch(running, deadline), RUNNING_POLL)
              if (current.openWhenReady) input.open(process.url)
            }
            return
          }
        }
      }

      if (data.status !== "running" || (current.type === "waiting" && Date.now() >= deadline)) {
        const log = await readVerificationOutput(input.api.output, ref, request).catch(() => undefined)
        if (state() !== current) return
        if (data.status === "running") {
          dispatch({ type: "failed", attempt, reason: "timeout", retain: true, log })
          return
        }
        dispatch({ type: "failed", attempt, reason: "exit", log, exit: data.exit })
        input.remember(undefined)
        return
      }

      timer = setTimeout(() => void watch(current, deadline), current.type === "ready" ? RUNNING_POLL : READY_POLL)
    } catch (error) {
      if (state() !== current) return
      if (isShellNotFoundError(error)) {
        dispatch({ type: "failed", attempt, reason: "missing" })
        input.remember(undefined)
        return
      }
      dispatch({ type: "failed", attempt, reason: "connection", retain: true })
    }
  }

  const start = async (command: string, url: string) => {
    const parsed = localPreviewURL(url)
    if (!parsed || !command.trim()) return
    const spec = { command: command.trim(), url: parsed.href, token: uuid() }
    const previous = state()
    const preparing = dispatch({ type: "start", request: spec })
    if (preparing === previous || preparing.type !== "preparing") return
    const attempt = preparing.attempt

    try {
      const occupied = await input.probe(spec.url, "port", lifetime.signal)
      if (state() !== preparing) return
      if (occupied) {
        dispatch({ type: "failed", attempt, reason: "occupied" })
        return
      }

      const shell = await input.api
        .create(
          {
            command: spec.command,
            cwd: input.directory,
            location,
            metadata: { verificationPreview: spec.token },
          },
          { signal: AbortSignal.timeout(START_REQUEST_TIMEOUT) },
        )
        .then(
          ({ data }) => data,
          async () => {
            const { data } = await input.api.list({ location }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
            return data.find((shell) => shell.metadata.verificationPreview === spec.token)
          },
        )
      if (!shell) {
        dispatch({ type: "failed", attempt, reason: "launch" })
        return
      }
      const waiting = dispatch({ type: "spawned", attempt, id: shell.id })
      if (waiting.type !== "waiting" || waiting.process.id !== shell.id) {
        void input.api
          .remove({ id: shell.id, location }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
          .catch(() => undefined)
        return
      }
      input.remember(waiting.process)
      void watch(waiting, Date.now() + READY_TIMEOUT)
    } catch {
      dispatch({ type: "failed", attempt, reason: "launch" })
    }
  }

  const stop = async () => {
    const previous = state()
    const stopping = dispatch({ type: "stop" })
    if (stopping === previous || stopping.type !== "stopping") return
    clearTimeout(timer)
    const { attempt, process } = stopping
    const ref = { id: process.id, location }
    try {
      const { data } = await input.api.get(ref, request())
      if (state() !== stopping) return
      if (data.metadata.verificationPreview !== process.token) {
        dispatch({ type: "failed", attempt, reason: "missing" })
        input.remember(undefined)
        return
      }
      await input.api.remove(ref, request())
    } catch (error) {
      if (state() !== stopping) return
      if (!isShellNotFoundError(error)) {
        dispatch({ type: "failed", attempt, reason: "stop", retain: true })
        return
      }
    }
    if (state() !== stopping) return
    dispatch({ type: "stopped", attempt })
    input.remember(undefined)
  }

  return {
    state,
    start,
    stop,
    restore(process: PreviewProcess) {
      if (!localPreviewURL(process.url)) return
      const previous = state()
      const next = dispatch({ type: "restore", process })
      if (next !== previous && next.type === "waiting") void watch(next, Date.now() + READY_TIMEOUT)
    },
    retry() {
      const previous = state()
      const next = dispatch({ type: "retry" })
      if (next !== previous && next.type === "waiting") void watch(next, Date.now() + READY_TIMEOUT)
    },
  }
}
