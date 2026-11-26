import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { VerificationManifest } from "@opencode/schema/config/verification-manifest"
import { AbsolutePath } from "@opencode/schema/schema"
import { Effect, Schema } from "effect"
import { git, initGit } from "../../core/test/fixture/git"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"

const readManifest = Effect.fnUntraced(function* (
  server: { base: string; headers: Record<string, string> },
  location: string,
) {
  const url = new URL("/api/experimental/config/verification-manifest", server.base)
  url.searchParams.set("location[directory]", location)
  const response = yield* Effect.promise((signal) => fetch(url, { headers: server.headers, signal }))
  expect(response.status).toBe(200)
  return Schema.decodeUnknownSync(VerificationManifest.Result)(yield* Effect.promise(() => response.json()))
})

it.live("reads the selected worktree's manifest from a nested session without running a task", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-verification-checkout-")))
    const primary = path.join(tmp.path, "primary")
    const linked = path.join(tmp.path, "linked")
    const config = path.join(tmp.path, "global")
    const relative = path.join(".opencode", "verification.json")
    const source = path.join(linked, relative)
    const nested = path.join(linked, "apps", "demo")
    const command = "echo verification-review > ran.txt"

    yield* Effect.promise(async () => {
      await initGit(primary)
      await fs.mkdir(path.join(primary, ".opencode"))
      await fs.writeFile(
        path.join(primary, relative),
        JSON.stringify({ version: 1, tasks: [{ id: "primary-only", name: "Primary", command: "git status" }] }),
      )
      await git(primary, "add", relative)
      await git(primary, "commit", "-m", "Add verification fixture")
      await git(primary, "worktree", "add", "--detach", linked)
      await Promise.all([fs.mkdir(nested, { recursive: true }), fs.mkdir(config)])
      await fs.writeFile(
        source,
        "\uFEFF" +
          JSON.stringify({
            version: 1,
            tasks: [
              { id: "nested", name: "Nested", command, cwd: "apps\\demo" },
              { id: "checkout", name: "Checkout", command: "git status" },
            ],
          }),
      )
    })

    const server = yield* startServer(config)
    const manifest = yield* readManifest(server, nested)
    expect(manifest).toEqual({
      status: "ready",
      source: AbsolutePath.make(source),
      root: AbsolutePath.make(linked),
      tasks: [
        { id: "nested", name: "Nested", command, cwd: "apps/demo", directory: AbsolutePath.make(nested) },
        { id: "checkout", name: "Checkout", command: "git status", cwd: ".", directory: AbsolutePath.make(linked) },
      ],
    })
    expect(yield* Effect.promise(() => Bun.file(path.join(nested, "ran.txt")).exists())).toBe(false)
  }),
)

it.live("rejects malformed, duplicate and out-of-checkout verification manifest entries", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-verification-validation-")))
    const project = path.join(tmp.path, "project")
    const outside = path.join(tmp.path, "outside")
    const config = path.join(tmp.path, "global")
    const manifestDirectory = path.join(project, ".opencode")
    const source = path.join(manifestDirectory, "verification.json")
    const task = { id: "check", name: "Check", command: "git status" }
    const linkType = process.platform === "win32" ? "junction" : "dir"
    yield* Effect.promise(async () => {
      await initGit(project)
      await Promise.all([fs.mkdir(manifestDirectory), fs.mkdir(outside), fs.mkdir(config)])
      await fs.writeFile(path.join(project, "file.txt"), "not a directory")
      await fs.symlink(outside, path.join(project, "escape"), linkType)
    })

    const server = yield* startServer(config)
    expect(yield* readManifest(server, project)).toEqual({ status: "missing" })

    const write = (value: unknown) => Effect.promise(() => fs.writeFile(source, JSON.stringify(value)))
    yield* write({ version: 2, tasks: [task] })
    expect(yield* readManifest(server, project)).toMatchObject({ status: "invalid", source, reason: "format" })
    yield* write({ version: 1, tasks: [{ ...task, required: true }] })
    expect(yield* readManifest(server, project)).toMatchObject({ status: "invalid", source, reason: "format" })
    yield* write({ version: 1, tasks: [task, task] })
    expect(yield* readManifest(server, project)).toMatchObject({
      status: "invalid",
      source,
      reason: "duplicate",
      taskID: "check",
    })

    const directories = [
      "/tmp/outside",
      "C:\\temp",
      "C:temp",
      "\\\\host\\share",
      "../outside",
      ".\\..\\outside",
      "escape",
      "file.txt",
      "missing",
    ]
    for (const cwd of directories) {
      yield* write({ version: 1, tasks: [{ ...task, cwd }] })
      expect(yield* readManifest(server, project)).toMatchObject({
        status: "invalid",
        source,
        reason: "directory",
        taskID: "check",
      })
    }

    // A redirect at .opencode must not disclose another directory's manifest either.
    yield* Effect.promise(async () => {
      await fs.rename(manifestDirectory, path.join(project, "previous-config"))
      await fs.writeFile(path.join(outside, "verification.json"), JSON.stringify({ version: 1, tasks: [task] }))
      await fs.symlink(outside, manifestDirectory, linkType)
    })
    expect(yield* readManifest(server, project)).toMatchObject({ status: "invalid", source, reason: "unreadable" })
  }),
)
