import { expect, test } from "bun:test"
import {
  initialVerificationDirectoryState,
  transitionVerificationDirectory,
  verificationDirectoryBusy,
  type VerificationDirectoryEvent,
  type VerificationDirectoryState,
} from "./verification-directory-machine"

const home = "C:\\Users\\lenovo"
const project = "D:\\AI\\freecode"
const step = (state: VerificationDirectoryState, event: VerificationDirectoryEvent) =>
  transitionVerificationDirectory(state, event, home)

test("choosing a folder requires a separate confirmation before moving the session", () => {
  const picking = step(initialVerificationDirectoryState, { type: "pick" })
  expect(step(picking, { type: "submit" })).toBe(picking)
  const selected = step(picking, { type: "picked", attempt: 1, directory: project })
  expect(selected).toEqual({ type: "selected", directory: project, attempt: 1 })
  expect(verificationDirectoryBusy(selected)).toBe(false)
  const moving = step(selected, { type: "submit" })
  expect(moving).toEqual({ type: "moving", directory: project, attempt: 2 })
  expect(step(moving, { type: "submit" })).toBe(moving)
  expect(step(moving, { type: "cancel" })).toBe(moving)
  const submitted = step(moving, { type: "submitted", attempt: 2 })
  expect(verificationDirectoryBusy(submitted)).toBe(true)
  expect(step(submitted, { type: "submit" })).toBe(submitted)
})

test("the same directory and a stale picker response cannot move the session", () => {
  const first = step(initialVerificationDirectoryState, { type: "pick" })
  const same = step(first, { type: "picked", attempt: 1, directory: "c:/users/Lenovo/" })
  expect(same.type).toBe("idle")
  const second = step(same, { type: "pick" })
  const cancelled = step(second, { type: "cancel" })
  expect(step(cancelled, { type: "picked", attempt: 2, directory: project })).toBe(cancelled)
  const third = step(cancelled, { type: "pick" })
  expect(step(third, { type: "picked", attempt: 2, directory: project })).toBe(third)
  const disposed = step(third, { type: "dispose" })
  expect(step(disposed, { type: "picked", attempt: 3, directory: project })).toBe(disposed)
})

test("a failed move allows an explicit retry and ignores the original response", () => {
  const selected = step(step(initialVerificationDirectoryState, { type: "pick" }), {
    type: "picked",
    attempt: 1,
    directory: project,
  })
  const moving = step(selected, { type: "submit" })
  const failed = step(moving, { type: "failed", attempt: 2, message: "Unable to open folder" })
  expect(failed).toMatchObject({ type: "failed", directory: project, message: "Unable to open folder" })
  const retry = step(failed, { type: "submit" })
  expect(step(retry, { type: "submitted", attempt: 2 })).toBe(retry)
  expect(step(retry, { type: "submitted", attempt: 3 })).toMatchObject({ type: "submitted", directory: project })
})
