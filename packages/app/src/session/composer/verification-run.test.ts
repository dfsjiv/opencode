import { expect, test } from "bun:test"
import { initialVerificationState, transitionVerification, verificationResult } from "./verification-machine"

test("only an exited check with exit code zero passes", () => {
  const command = "bun run typecheck"
  expect(verificationResult({ command, status: "exited", exit: 0 }).outcome).toBe("passed")
  expect(verificationResult({ command, status: "exited", exit: 7 }, { output: "type error", truncated: true })).toEqual(
    {
      command,
      outcome: "failed",
      exit: 7,
      output: "type error",
      truncated: true,
    },
  )
  expect(verificationResult({ command, status: "exited" }).outcome).toBe("unknown")
  expect(verificationResult({ command, status: "timeout", exit: 0 }).outcome).toBe("timeout")
  expect(verificationResult({ command, status: "killed" }).outcome).toBe("stopped")
})

test("restoring a check does not restore the delivery queue", () => {
  const check = { id: "sh_check", command: "bun run test", revision: "snapshot" }
  const start = transitionVerification(initialVerificationState, { type: "start", pending: ["bun run lint"] })
  const running = transitionVerification(start, { type: "created", attempt: 1, check })
  expect(running.pending).toEqual(["bun run lint"])
  expect(transitionVerification(running, { type: "stop" }).pending).toBeUndefined()
  expect(transitionVerification(initialVerificationState, { type: "restore", check }).pending).toBeUndefined()
})

test("stopping and retrying an unconfirmed check invalidate responses from older reads", () => {
  const check = { id: "sh_check", command: "bun run typecheck" }
  const starting = transitionVerification(initialVerificationState, { type: "start" })
  expect(starting).toEqual({ type: "starting", attempt: 1 })
  expect(transitionVerification(starting, { type: "start" })).toBe(starting)
  const running = transitionVerification(starting, { type: "created", attempt: 1, check })
  const unavailable = transitionVerification(running, { type: "unavailable", attempt: 1 })
  expect(transitionVerification(unavailable, { type: "start" })).toBe(unavailable)
  const retry = transitionVerification(unavailable, { type: "retry" })
  expect(retry).toEqual({ type: "tracking", attempt: 2, check })
  expect(transitionVerification(retry, { type: "missing", attempt: 1 })).toBe(retry)

  const stopping = transitionVerification(retry, { type: "stop" })
  const passed = verificationResult({ command: check.command, status: "exited", exit: 0 })
  expect(transitionVerification(stopping, { type: "finished", attempt: 2, result: passed })).toBe(stopping)
  expect(transitionVerification(stopping, { type: "stopped", attempt: 3 })).toEqual({ type: "stopped", attempt: 3 })
  const disposed = transitionVerification(stopping, { type: "dispose" })
  expect(transitionVerification(disposed, { type: "stopped", attempt: 3 })).toBe(disposed)
})
