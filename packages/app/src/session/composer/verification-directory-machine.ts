import { sameDirectory } from "@opencode/util/path"

type LiveState = { attempt: number } & (
  | { type: "idle" | "picking" }
  | { type: "selected" | "moving" | "submitted"; directory: string }
  | { type: "failed"; directory: string; message: string }
)
export type VerificationDirectoryState = LiveState | { type: "disposed" }
export type VerificationDirectoryEvent =
  | { type: "pick" | "cancel" | "submit" | "dispose" }
  | { type: "picked"; attempt: number; directory?: string }
  | { type: "submitted"; attempt: number }
  | { type: "failed"; attempt: number; message: string }

export const initialVerificationDirectoryState: VerificationDirectoryState = { type: "idle", attempt: 0 }

export function verificationDirectoryBusy(state: VerificationDirectoryState) {
  return state.type === "moving" || state.type === "submitted"
}

export function transitionVerificationDirectory(
  state: VerificationDirectoryState,
  event: VerificationDirectoryEvent,
  currentDirectory: string,
): VerificationDirectoryState {
  if (state.type === "disposed") return state
  if (event.type === "dispose") return { type: "disposed" }
  if (event.type === "cancel" && !verificationDirectoryBusy(state)) return { type: "idle", attempt: state.attempt }
  if (event.type === "pick" && state.type === "idle") return { type: "picking", attempt: state.attempt + 1 }
  if (event.type === "submit" && (state.type === "selected" || state.type === "failed"))
    return { type: "moving", directory: state.directory, attempt: state.attempt + 1 }
  if (!("attempt" in event) || event.attempt !== state.attempt) return state
  if (event.type === "picked" && state.type === "picking")
    return event.directory && !sameDirectory(event.directory, currentDirectory)
      ? { type: "selected", directory: event.directory, attempt: state.attempt }
      : { type: "idle", attempt: state.attempt }
  if (event.type === "submitted" && state.type === "moving") return { ...state, type: "submitted" }
  if (event.type === "failed" && state.type === "moving") return { ...state, type: "failed", message: event.message }
  return state
}
