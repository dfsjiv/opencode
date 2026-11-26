import { expect, test } from "bun:test"
import type { ShellCreateInput, ShellGetOutput } from "@opencode/client/promise"
import { createRoot } from "solid-js"
import { initialVerificationState, transitionVerification, verificationResult } from "./verification-machine"
import { createVerificationRun } from "./verification-run"
import { reportStatus, type VerificationReport } from "./verification-report"
import type { CheckEvidence } from "./verification-tasks"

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
  const start = transitionVerification(initialVerificationState, {
    type: "start",
    pending: [{ command: "bun run lint", cwd: "/repo/pkg" }],
  })
  const running = transitionVerification(start, { type: "created", attempt: 1, check })
  expect(running.pending).toEqual([{ command: "bun run lint", cwd: "/repo/pkg" }])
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

test("runs checks in their individual working directories within the same session shell scope", async () => {
  const location = { directory: "/repo" }
  const command = "bun run test"
  const scoped = "\n  bun run test\n"
  const started: ShellCreateInput[] = []
  const checked: Array<string | undefined> = []
  const results: CheckEvidence[] = []
  const reports = new Map<string, VerificationReport>()
  const processes = new Map<string, ShellGetOutput["data"]>()
  const completed = Promise.withResolvers<void>()
  const scope = createRoot((dispose) => ({
    dispose,
    run: createVerificationRun({
      directory: location.directory,
      sessionID: "ses_verify",
      server: "local",
      worktree: () => "/repo",
      snapshot: async () => ({ commit: "head", branch: "dev", revision: "fingerprint" }),
      reports: {
        get: (id) => reports.get(id),
        save: (report) => reports.set(report.id, report),
      },
      remember() {},
      record(result) {
        results.push(result)
        if (results.length === 2) completed.resolve()
      },
      api: {
        async create(input) {
          started.push(input)
          const data: ShellGetOutput["data"] = {
            id: `sh_check${started.length}`,
            status: "exited",
            command: input.command,
            cwd: input.cwd ?? location.directory,
            shell: "bash",
            file: "/unused",
            exit: 0,
            metadata: {},
            time: { started: 1, completed: 2 },
          }
          processes.set(data.id, data)
          return { location, data }
        },
        async get(input) {
          checked.push(input.location?.directory)
          const data = processes.get(input.id)
          if (!data) throw new Error("Unexpected shell id")
          return { location, data }
        },
        async output() {
          return { location, data: { output: "", cursor: 0, size: 0, truncated: false } }
        },
        async remove() {},
      },
    }),
  }))

  try {
    await scope.run.start({ command: "  " + command + "  " }, [{ command: scoped, cwd: "/repo/pkg" }])
    await completed.promise
    expect(started.map((input) => [input.command, input.cwd, input.location])).toEqual([
      [command, "/repo", location],
      [scoped, "/repo/pkg", location],
    ])
    expect(checked).toEqual([location.directory, location.directory])
    expect(results.map((item) => [item.command, item.cwd, item.outcome])).toEqual([
      [command, "/repo", "passed"],
      [scoped, "/repo/pkg", "passed"],
    ])
    expect(scope.run.state()).toMatchObject({ type: "finished", result: { cwd: "/repo/pkg" } })
    const [report] = reports.values()
    expect(reports.size).toBe(1)
    expect(reportStatus(report!)).toBe("passed")
    expect(report).toMatchObject({
      worktree: "/repo",
      branch: "dev",
      commit: "head",
      revision: "fingerprint",
      tasks: [
        { command, status: "passed", cwd: "/repo", exit: 0, output: "" },
        { command: scoped, status: "passed", cwd: "/repo/pkg", exit: 0, output: "" },
      ],
    })
  } finally {
    scope.dispose()
  }
})

test("reopening a session reads its saved result and closes only that session's abandoned reports", () => {
  const directory = "/repo"
  const sessionID = "session-a"
  const task = { name: "Tests", command: "bun test", cwd: directory }
  const previous: VerificationReport = {
    id: "completed",
    directory,
    sessionID,
    server: "local",
    startedAt: 1,
    finishedAt: 2,
    tasks: [{ ...task, status: "failed", exit: 1, output: "two tests failed" }],
  }
  const abandoned: VerificationReport = {
    ...previous,
    id: "abandoned",
    finishedAt: undefined,
    tasks: [
      { ...task, status: "running" },
      { ...task, status: "notRun" },
    ],
  }
  const concurrent = { ...abandoned, id: "other-session", sessionID: "session-b" }
  const records = [previous, abandoned, concurrent]
  const reports = new Map(records.map((report) => [report.id, report]))
  const shellRequests: string[] = []
  const unexpected = async () => {
    shellRequests.push("requested")
    throw new Error("Historical reports must survive their shell processes")
  }
  const scope = createRoot((dispose) => ({
    dispose,
    run: createVerificationRun({
      directory,
      sessionID,
      server: "local",
      worktree: () => directory,
      snapshot: async () => ({}),
      api: { create: unexpected, get: unexpected, output: unexpected, remove: unexpected },
      reports: { get: (id) => reports.get(id), save: (report) => reports.set(report.id, report) },
      remember() {},
    }),
  }))
  try {
    scope.run.recover(records, { ...task, id: "old-shell", reportID: previous.id, taskIndex: 0 })
    expect(scope.run.state()).toMatchObject({
      type: "finished",
      result: { output: "two tests failed", outcome: "failed" },
    })
    expect(shellRequests).toEqual([])
    expect(reports.get(previous.id)).toBe(previous)
    expect(reports.get(concurrent.id)).toBe(concurrent)
    expect(reports.get(abandoned.id)?.tasks.map((step) => step.status)).toEqual(["unknown", "notRun"])
    expect(reports.get(abandoned.id)?.finishedAt).toBeDefined()
  } finally {
    scope.dispose()
  }
})
