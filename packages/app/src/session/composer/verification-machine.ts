import type { ShellGetOutput } from "@opencode/client/promise"

export type VerificationCommand = { command: string; cwd?: string; name?: string }
export type VerificationCheck = VerificationCommand & {
  id: string
  revision?: string
  reportID?: string
  taskIndex?: number
}
export type VerificationResult = VerificationCommand & {
  outcome: "passed" | "failed" | "timeout" | "stopped" | "unknown"
  exit?: number
  output?: string
  truncated: boolean
}

export type VerificationState = { attempt: number; pending?: readonly VerificationCommand[] } & (
  | { type: "idle" | "starting" | "startFailed" | "missing" | "stopped" }
  | { type: "tracking"; check: VerificationCheck }
  | { type: "unavailable" | "stopping"; check: VerificationCheck }
  | { type: "finished"; result: VerificationResult }
  | { type: "disposed" }
)

export type VerificationEvent =
  | { type: "start"; pending?: readonly VerificationCommand[] }
  | { type: "stop" | "retry" | "dispose" }
  | { type: "restore"; check: VerificationCheck }
  | { type: "created"; attempt: number; check: VerificationCheck }
  | { type: "finished"; attempt: number; result: VerificationResult }
  | { type: "startFailed" | "unavailable" | "missing" | "stopped"; attempt: number }

export const initialVerificationState: VerificationState = { type: "idle", attempt: 0 }

export function canStartVerification(state: VerificationState) {
  return (
    state.type === "idle" ||
    state.type === "finished" ||
    state.type === "startFailed" ||
    state.type === "missing" ||
    state.type === "stopped"
  )
}

export function transitionVerification(state: VerificationState, event: VerificationEvent): VerificationState {
  if (state.type === "disposed") return state
  const attempt = state.attempt
  if (event.type === "dispose") return { type: "disposed", attempt }
  if (event.type === "start" && canStartVerification(state))
    return { type: "starting", attempt: attempt + 1, ...(event.pending?.length ? { pending: event.pending } : {}) }
  if (event.type === "restore" && state.type === "idle")
    return { type: "tracking", attempt: attempt + 1, check: event.check }
  if (event.type === "retry" && state.type === "unavailable")
    return { ...state, type: "tracking", attempt: attempt + 1 }
  if (event.type === "stop" && (state.type === "tracking" || state.type === "unavailable"))
    return { type: "stopping", attempt: attempt + 1, check: state.check }
  if (!("attempt" in event) || event.attempt !== attempt) return state
  if (event.type === "created" && state.type === "starting") return { ...state, type: "tracking", check: event.check }
  if (event.type === "startFailed" && state.type === "starting") return { type: "startFailed", attempt }
  if (event.type === "missing" && state.type === "tracking") return { type: "missing", attempt }
  if (event.type === "finished" && state.type === "tracking") return { type: "finished", attempt, result: event.result }
  if (event.type === "stopped" && state.type === "stopping") return { type: "stopped", attempt }
  if (event.type === "unavailable" && (state.type === "tracking" || state.type === "stopping"))
    return { ...state, type: "unavailable" }
  return state
}

export function verificationResult(
  info: VerificationCommand & Pick<ShellGetOutput["data"], "status" | "exit">,
  output?: { output: string; truncated: boolean },
): VerificationResult {
  const outcome =
    info.status === "timeout"
      ? "timeout"
      : info.status === "killed"
        ? "stopped"
        : info.status !== "exited" || info.exit === undefined
          ? "unknown"
          : info.exit === 0
            ? "passed"
            : "failed"
  return {
    command: info.command,
    ...(info.cwd === undefined ? {} : { cwd: info.cwd }),
    outcome,
    exit: info.exit,
    output: output?.output,
    truncated: output?.truncated ?? false,
  }
}
