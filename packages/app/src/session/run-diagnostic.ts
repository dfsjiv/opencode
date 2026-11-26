import type { SessionStructuredError } from "@opencode/client/promise"

type InterruptState = "idle" | "sending" | "requested" | "disposed"
type InterruptEvent = "send" | "accepted" | "failed" | "dispose"

export function transitionDiagnosticInterrupt(state: InterruptState, event: InterruptEvent): InterruptState {
  if (state === "disposed") return state
  if (event === "dispose") return "disposed"
  if (state === "idle" && event === "send") return "sending"
  if (state === "sending" && event === "accepted") return "requested"
  if (state === "sending" && event === "failed") return "idle"
  return state
}

export function diagnosticCategory(error: Pick<SessionStructuredError, "status" | "type">) {
  if (error.status === 401 || (error.type === "provider.auth" && error.status !== 403)) return "authentication"
  if (error.status === 403 || error.type === "permission.rejected") return "access"
  if (error.status === 429 || error.type === "provider.rate-limit" || error.type === "provider.quota") return "limit"
  if ((error.status ?? 0) >= 500 || error.type === "provider.internal") return "upstream"
  if (["provider.transport", "provider.timeout", "provider.unreachable"].includes(error.type)) return "connection"
  if (error.type === "provider.invalid-request" || error.type === "provider.invalid-output" || error.status === 400)
    return "request"
  return "other"
}

export function diagnosticProtocol(packageName?: string) {
  if (
    packageName === "@opencode/ai/providers/openai-compatible-responses" ||
    packageName === "@opencode/ai/providers/openai-compatible/responses" ||
    packageName === "@opencode/ai/providers/openai/responses"
  )
    return "Responses"
  if (
    packageName === "@opencode/ai/providers/openai-compatible" ||
    packageName === "aisdk:@ai-sdk/openai-compatible" ||
    packageName === "@opencode/ai/providers/openai/chat"
  )
    return "Chat Completions"
  if (
    packageName === "@opencode/ai/providers/anthropic" ||
    packageName === "@opencode/ai/providers/anthropic-compatible"
  )
    return "Messages"
}

// Provider and model identifiers are user-defined. Exclude URLs and common credential formats from this display.
export function diagnosticLabel(value: string) {
  if (
    !value ||
    value.length > 160 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} ./_()+:-]*$/u.test(value) ||
    /(?:https?[:/]|\bsk-[\w-]{8,}|^eyJ[A-Za-z0-9_-]+\.)/iu.test(value)
  )
    return
  return value
}
