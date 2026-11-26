import { expect, test } from "bun:test"
import {
  diagnosticCategory,
  diagnosticLabel,
  diagnosticProtocol,
  transitionDiagnosticInterrupt,
} from "./run-diagnostic"

test("only one interrupt is sent and late results cannot reopen a closed diagnostic", () => {
  const pending = transitionDiagnosticInterrupt("idle", "send")
  expect(pending).toBe("sending")
  expect(transitionDiagnosticInterrupt(pending, "send")).toBe(pending)
  expect(transitionDiagnosticInterrupt(pending, "failed")).toBe("idle")
  expect(transitionDiagnosticInterrupt(pending, "accepted")).toBe("requested")
  const disposed = transitionDiagnosticInterrupt(pending, "dispose")
  expect(transitionDiagnosticInterrupt(disposed, "accepted")).toBe(disposed)
})

test("distinguishes provider HTTP access failures, temporary upstream errors and local connectivity", () => {
  expect(diagnosticCategory({ type: "provider.auth", status: 401 })).toBe("authentication")
  expect(diagnosticCategory({ type: "provider.auth", status: 403 })).toBe("access")
  expect(diagnosticCategory({ type: "provider.internal", status: 503 })).toBe("upstream")
  expect(diagnosticCategory({ type: "provider.transport" })).toBe("connection")
  expect(diagnosticCategory({ type: "provider.rate-limit", status: 429 })).toBe("limit")
})

test("protocol comes from the configured adapter and never guesses from the model name", () => {
  expect(diagnosticProtocol("@opencode/ai/providers/openai-compatible-responses")).toBe("Responses")
  expect(diagnosticProtocol("@opencode/ai/providers/openai-compatible")).toBe("Chat Completions")
  expect(diagnosticProtocol("custom-api")).toBeUndefined()
})

test("diagnostic identifiers can be localized and omit common credential and URL shapes", () => {
  expect(diagnosticLabel("星驰1")).toBe("星驰1")
  expect(diagnosticLabel("gpt-6.1-sol")).toBe("gpt-6.1-sol")
  expect(diagnosticLabel("sk-fakeVeryLongToken")).toBeUndefined()
  expect(diagnosticLabel("https://gateway.example/path")).toBeUndefined()
  expect(diagnosticLabel("provider\nWith new line")).toBeUndefined()
})
