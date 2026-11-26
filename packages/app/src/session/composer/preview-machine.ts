export type PreviewRequest = { url: string; command: string; token: string }
export type PreviewProcess = PreviewRequest & { id: string }
export type PreviewLog = { output: string; truncated: boolean }
export type PreviewFailure = "occupied" | "launch" | "exit" | "timeout" | "connection" | "missing" | "stop"

export type PreviewState = { attempt: number } & (
  | { type: "idle" | "stopped" | "disposed" }
  | { type: "preparing"; request: PreviewRequest }
  | { type: "waiting"; process: PreviewProcess; openWhenReady: boolean }
  | { type: "ready"; process: PreviewProcess }
  | { type: "stopping"; process: PreviewProcess }
  | { type: "failed"; reason: PreviewFailure; process?: PreviewProcess; log?: PreviewLog; exit?: number }
)

export type PreviewEvent =
  | { type: "start"; request: PreviewRequest }
  | { type: "restore"; process: PreviewProcess }
  | { type: "retry" | "stop" | "dispose" }
  | { type: "spawned"; attempt: number; id: string }
  | { type: "reachable" | "stopped"; attempt: number }
  | { type: "failed"; attempt: number; reason: PreviewFailure; retain?: boolean; log?: PreviewLog; exit?: number }

export const initialPreviewState: PreviewState = { type: "idle", attempt: 0 }

export function activePreview(state: PreviewState) {
  return "process" in state ? state.process : undefined
}

export function canStartPreview(state: PreviewState) {
  return state.type === "idle" || state.type === "stopped" || (state.type === "failed" && !state.process)
}

export function transitionPreview(state: PreviewState, event: PreviewEvent): PreviewState {
  if (state.type === "disposed") return state
  const attempt = state.attempt
  const process = activePreview(state)
  if (event.type === "dispose") return { type: "disposed", attempt }
  if (event.type === "start" && canStartPreview(state))
    return { type: "preparing", attempt: attempt + 1, request: event.request }
  if (event.type === "restore" && state.type === "idle")
    return { type: "waiting", attempt: attempt + 1, process: event.process, openWhenReady: false }
  if (event.type === "retry" && state.type === "failed" && process)
    return { type: "waiting", attempt: attempt + 1, process, openWhenReady: false }
  if (event.type === "stop" && process && state.type !== "stopping")
    return { type: "stopping", attempt: attempt + 1, process }
  if (!("attempt" in event) || event.attempt !== attempt) return state
  if (event.type === "spawned" && state.type === "preparing")
    return { type: "waiting", attempt, process: { ...state.request, id: event.id }, openWhenReady: true }
  if (event.type === "reachable" && state.type === "waiting") return { type: "ready", attempt, process: state.process }
  if (event.type === "stopped" && state.type === "stopping") return { type: "stopped", attempt }
  if (
    event.type === "failed" &&
    (state.type === "preparing" || state.type === "waiting" || state.type === "ready" || state.type === "stopping")
  )
    return {
      type: "failed",
      attempt,
      reason: event.reason,
      process: event.retain ? process : undefined,
      log: event.log,
      exit: event.exit,
    }
  return state
}
