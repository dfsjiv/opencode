import { isShellNotFoundError } from "@opencode/client/promise"
import { createSignal, onCleanup } from "solid-js"
import type { useServerSDK } from "@/runtime/server/client"
import {
  initialVerificationState,
  transitionVerification,
  verificationResult,
  type VerificationCheck,
  type VerificationCommand,
  type VerificationEvent,
  type VerificationState,
} from "./verification-machine"

import type { CheckEvidence } from "./verification-tasks"
import { readVerificationOutput } from "./verification-output"

type ShellAPI = Pick<ReturnType<typeof useServerSDK>["api"]["shell"], "create" | "get" | "output" | "remove">
type Tracking = Extract<VerificationState, { type: "tracking" }>

const CHECK_TIMEOUT = 5 * 60_000
const REQUEST_TIMEOUT = 10_000
const POLL_INTERVAL = 1_000

export function createVerificationRun(input: {
  api: ShellAPI
  directory: string
  sessionID: string
  remember: (check: VerificationCheck | undefined) => void
  revision?: (signal: AbortSignal) => Promise<string | undefined>
  record?: (entry: CheckEvidence) => void
  canRun?: () => boolean
}) {
  const [state, setState] = createSignal(initialVerificationState)
  const lifetime = new AbortController()
  const location = { directory: input.directory }
  const request = () => ({ signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(REQUEST_TIMEOUT)]) })
  let timer: ReturnType<typeof setTimeout> | undefined

  const dispatch = (event: VerificationEvent) => setState((current) => transitionVerification(current, event))

  onCleanup(() => {
    lifetime.abort()
    clearTimeout(timer)
    dispatch({ type: "dispose" })
  })

  const follow = async (tracking: Tracking) => {
    if (state() !== tracking) return
    const ref = { id: tracking.check.id, location }
    try {
      const { data } = await input.api.get(ref, request())
      if (state() !== tracking) return

      if (data.status === "running") {
        timer = setTimeout(() => void follow(tracking), POLL_INTERVAL)
        return
      }

      const [output, revision] = await Promise.all([
        readVerificationOutput(input.api.output, ref, request).catch(() => undefined),
        tracking.check.revision ? input.revision?.(request().signal).catch(() => undefined) : undefined,
      ])
      if (state() !== tracking) return
      const result = verificationResult(data, output)
      input.record?.({
        command: tracking.check.command,
        cwd: result.cwd,
        checkId: tracking.check.id,
        outcome: result.outcome,
        revision: revision === tracking.check.revision ? revision : undefined,
        finishedAt: data.time.completed ?? Date.now(),
      })
      dispatch({ type: "finished", attempt: tracking.attempt, result })
      const [next, ...remaining] = tracking.pending ?? []
      if (next && result.outcome === "passed") void start(next, remaining)
    } catch (error) {
      if (isShellNotFoundError(error)) {
        if (dispatch({ type: "missing", attempt: tracking.attempt }).type === "missing") input.remember(undefined)
        return
      }
      dispatch({ type: "unavailable", attempt: tracking.attempt })
    }
  }

  const start = async (task: VerificationCommand, pending: readonly VerificationCommand[] = []) => {
    const command = task.cwd === undefined ? task.command.trim() : task.command
    if (!command.trim() || input.canRun?.() === false) return
    const previous = state()
    const starting = dispatch({ type: "start", pending })
    if (starting === previous || starting.type !== "starting") return

    try {
      const revision = await input.revision?.(request().signal).catch(() => undefined)
      if (state() !== starting) return
      if (input.canRun?.() === false) {
        dispatch({ type: "startFailed", attempt: starting.attempt })
        return
      }
      // Keep the response alive across session switches so a just-created process can be cancelled if its owner left.
      const { data } = await input.api.create(
        {
          command,
          cwd: task.cwd ?? input.directory,
          location,
          timeout: CHECK_TIMEOUT,
          metadata: { verificationSession: input.sessionID },
        },
        { signal: AbortSignal.timeout(REQUEST_TIMEOUT) },
      )
      const check = { id: data.id, command, cwd: data.cwd, revision }
      const tracking = dispatch({ type: "created", attempt: starting.attempt, check })
      if (tracking.type !== "tracking" || tracking.check.id !== check.id) {
        void input.api
          .remove({ id: data.id, location }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
          .catch(() => undefined)
        return
      }
      input.remember(check)
      void follow(tracking)
    } catch {
      dispatch({ type: "startFailed", attempt: starting.attempt })
    }
  }

  const stop = async () => {
    const previous = state()
    const stopping = dispatch({ type: "stop" })
    if (stopping === previous || stopping.type !== "stopping") return
    clearTimeout(timer)
    try {
      await input.api.remove({ id: stopping.check.id, location }, request())
      if (dispatch({ type: "stopped", attempt: stopping.attempt }).type === "stopped") input.remember(undefined)
    } catch {
      dispatch({ type: "unavailable", attempt: stopping.attempt })
    }
  }

  return {
    state,
    start,
    stop,
    restore(check: VerificationCheck) {
      const previous = state()
      const next = dispatch({ type: "restore", check })
      if (next !== previous && next.type === "tracking") void follow(next)
    },
    retry() {
      const previous = state()
      const next = dispatch({ type: "retry" })
      if (next !== previous && next.type === "tracking") void follow(next)
    },
  }
}
