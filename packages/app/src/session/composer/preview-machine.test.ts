import { expect, test } from "bun:test"
import { canStartPreview, initialPreviewState, transitionPreview } from "./preview-machine"

const request = { command: "bun run dev", url: "http://127.0.0.1:3000/", token: "launch-a" }
const process = { ...request, id: "sh_preview" }

test("starts at most once and opens only after the preview responds", () => {
  const preparing = transitionPreview(initialPreviewState, { type: "start", request })
  expect(preparing).toEqual({ type: "preparing", attempt: 1, request })
  expect(transitionPreview(preparing, { type: "start", request })).toBe(preparing)
  expect(transitionPreview(preparing, { type: "reachable", attempt: 1 })).toBe(preparing)
  const waiting = transitionPreview(preparing, { type: "spawned", attempt: 1, id: process.id })
  expect(waiting).toEqual({ type: "waiting", attempt: 1, process, openWhenReady: true })
  expect(transitionPreview(waiting, { type: "reachable", attempt: 1 })).toEqual({ type: "ready", attempt: 1, process })
})

test("a timed-out restored preview can be retried or stopped without starting another process", () => {
  const waiting = transitionPreview(initialPreviewState, { type: "restore", process })
  expect(waiting).toEqual({ type: "waiting", attempt: 1, process, openWhenReady: false })
  const timedOut = transitionPreview(waiting, {
    type: "failed",
    attempt: 1,
    reason: "timeout",
    retain: true,
    log: { output: "warming up", truncated: false },
  })
  expect(timedOut).toMatchObject({ type: "failed", reason: "timeout", process, log: { output: "warming up" } })
  expect(canStartPreview(timedOut)).toBe(false)
  const retry = transitionPreview(timedOut, { type: "retry" })
  expect(retry).toEqual({ type: "waiting", attempt: 2, process, openWhenReady: false })
  expect(transitionPreview(retry, { type: "reachable", attempt: 1 })).toBe(retry)
  const stopping = transitionPreview(retry, { type: "stop" })
  expect(stopping).toEqual({ type: "stopping", attempt: 3, process })
  expect(transitionPreview(stopping, { type: "reachable", attempt: 2 })).toBe(stopping)
  expect(transitionPreview(stopping, { type: "stopped", attempt: 3 })).toEqual({ type: "stopped", attempt: 3 })
})
