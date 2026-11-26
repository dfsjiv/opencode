import { isShellNotFoundError } from "@opencode/client/promise"
import { uuid } from "@opencode/util/uuid"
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

import type { VerificationReport, VerificationReportTask } from "./verification-report"
import type { CheckEvidence, VerificationSnapshot } from "./verification-tasks"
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
  server: string
  worktree: () => string | undefined
  reports: { get: (id: string) => VerificationReport | undefined; save: (report: VerificationReport) => void }
  remember: (check: VerificationCheck | undefined) => void
  snapshot: (signal: AbortSignal) => Promise<VerificationSnapshot>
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

  // A restored legacy check can still update its evidence without creating a historical report.
  const updateTask = (
    ref: Pick<VerificationCheck, "reportID" | "taskIndex">,
    fields: Partial<VerificationReportTask>,
    update: Partial<Pick<VerificationReport, "finishedAt" | "changedDuringRun" | keyof VerificationSnapshot>> = {},
  ) => {
    if (!ref.reportID || ref.taskIndex === undefined) return
    const report = input.reports.get(ref.reportID)
    if (!report || report.finishedAt !== undefined || !report.tasks[ref.taskIndex]) return
    input.reports.save({
      ...report,
      ...update,
      tasks: report.tasks.map((task, index) => (index === ref.taskIndex ? { ...task, ...fields } : task)),
    })
  }

  const endTask = (
    ref: Pick<VerificationCheck, "reportID" | "taskIndex">,
    status: "stopped" | "failed" | "unknown",
  ) => {
    const finishedAt = Date.now()
    updateTask(ref, { status, finishedAt }, { finishedAt })
  }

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

      const [output, snapshot] = await Promise.all([
        readVerificationOutput(input.api.output, ref, request).catch(() => undefined),
        tracking.check.revision ? input.snapshot(request().signal).catch(() => undefined) : undefined,
      ])
      if (state() !== tracking) return
      const result = verificationResult(data, output)
      const finishedAt = data.time.completed ?? Date.now()
      const revision = snapshot?.revision
      const [next, ...remaining] = tracking.pending ?? []
      const advance = next && result.outcome === "passed" && input.canRun?.() !== false
      updateTask(
        tracking.check,
        {
          status: result.outcome,
          startedAt: data.time.started,
          finishedAt,
          exit: result.exit,
          output: result.output,
          truncated: result.truncated,
          cwd: data.cwd,
        },
        {
          ...(advance ? {} : { finishedAt }),
          ...(tracking.check.revision !== revision ? { changedDuringRun: true } : {}),
        },
      )
      input.record?.({
        command: tracking.check.command,
        cwd: result.cwd,
        checkId: tracking.check.id,
        outcome: result.outcome,
        revision: revision === tracking.check.revision ? revision : undefined,
        finishedAt,
      })
      dispatch({ type: "finished", attempt: tracking.attempt, result })
      if (advance && tracking.check.reportID && tracking.check.taskIndex !== undefined) {
        void launch(next, remaining, { reportID: tracking.check.reportID, taskIndex: tracking.check.taskIndex + 1 })
      }
    } catch (error) {
      if (state() !== tracking) return
      if (isShellNotFoundError(error)) {
        endTask(tracking.check, "unknown")
        dispatch({ type: "missing", attempt: tracking.attempt })
        input.remember(undefined)
        return
      }
      dispatch({ type: "unavailable", attempt: tracking.attempt })
    }
  }

  const launch = async (
    task: VerificationCommand,
    pending: readonly VerificationCommand[],
    ref: { reportID: string; taskIndex: number },
  ) => {
    const command = task.cwd === undefined ? task.command.trim() : task.command
    if (!command.trim() || input.canRun?.() === false) return
    const previous = state()
    const starting = dispatch({ type: "start", pending })
    if (starting === previous || starting.type !== "starting") return

    const startedAt = Date.now()
    if (ref.taskIndex === 0) {
      input.reports.save({
        id: ref.reportID,
        sessionID: input.sessionID,
        server: input.server,
        directory: input.directory,
        worktree: input.worktree(),
        startedAt,
        tasks: [task, ...pending].map((item) => ({
          command: item.cwd === undefined ? item.command.trim() : item.command,
          name: item.name,
          cwd: item.cwd ?? input.directory,
          status: "notRun",
        })),
      })
    }
    updateTask(ref, { status: "running", startedAt })
    try {
      const snapshot = await input.snapshot(request().signal).catch(() => undefined)
      if (state() !== starting) return
      const revision = snapshot?.revision
      if (ref.taskIndex === 0) updateTask(ref, {}, snapshot)
      else if (input.reports.get(ref.reportID)?.revision !== revision) updateTask(ref, {}, { changedDuringRun: true })
      if (input.canRun?.() === false) {
        endTask(ref, "stopped")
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
      const check = { id: data.id, command, cwd: data.cwd, revision, ...ref }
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
      if (state() !== starting) return
      endTask(ref, "failed")
      dispatch({ type: "startFailed", attempt: starting.attempt })
    }
  }

  const stop = async () => {
    const previous = state()
    const stopping = dispatch({ type: "stop" })
    if (stopping === previous || stopping.type !== "stopping") return
    clearTimeout(timer)
    try {
      // Removing a shell also deletes its output. Bound the last read so a slow log cannot delay cancellation.
      const ref = { id: stopping.check.id, location }
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1_000)])
      const output = await readVerificationOutput(input.api.output, ref, () => ({ signal })).catch(() => undefined)
      await input.api.remove(ref, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
      if (state() !== stopping) return
      const finishedAt = Date.now()
      updateTask(stopping.check, { status: "stopped", ...output, finishedAt }, { finishedAt })
      dispatch({ type: "stopped", attempt: stopping.attempt })
      input.remember(undefined)
    } catch {
      dispatch({ type: "unavailable", attempt: stopping.attempt })
    }
  }

  const restore = (check: VerificationCheck) => {
    const previous = state()
    const next = dispatch({ type: "restore", check })
    if (next === previous || next.type !== "tracking") return

    const report = check.reportID && input.reports.get(check.reportID)
    const task = report && check.taskIndex !== undefined ? report.tasks[check.taskIndex] : undefined
    if (report && report.finishedAt !== undefined && task && task.status !== "running" && task.status !== "notRun") {
      dispatch({
        type: "finished",
        attempt: next.attempt,
        result: {
          command: task.command,
          cwd: task.cwd,
          outcome: task.status,
          exit: task.exit,
          output: task.output,
          truncated: task.truncated ?? false,
        },
      })
      return
    }

    void follow(next)
  }
  return {
    state,
    start: (task: VerificationCommand, pending: readonly VerificationCommand[] = []) =>
      launch(task, pending, { reportID: uuid(), taskIndex: 0 }),
    stop,
    recover(reports: readonly VerificationReport[], last?: VerificationCheck) {
      for (const report of reports) {
        if (
          report.sessionID !== input.sessionID ||
          report.directory !== input.directory ||
          report.finishedAt !== undefined
        )
          continue
        const index = report.tasks.findIndex((task) => task.status === "running")
        if (last?.reportID === report.id && last.taskIndex === index) continue
        if (index >= 0) endTask({ reportID: report.id, taskIndex: index }, "unknown")
        else input.reports.save({ ...report, finishedAt: Date.now() })
      }
      if (last) restore(last)
    },
    restore,
    retry() {
      const previous = state()
      const next = dispatch({ type: "retry" })
      if (next !== previous && next.type === "tracking") void follow(next)
    },
  }
}
