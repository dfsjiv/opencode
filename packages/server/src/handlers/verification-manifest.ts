import path from "node:path"
import { Location } from "@opencode/core/location"
import type { VerificationManifest } from "@opencode/schema/config/verification-manifest"
import { AbsolutePath } from "@opencode/schema/schema"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Result, Schema, Stream } from "effect"

const maxBytes = 128 * 1024

const Manifest = Schema.Struct({
  version: Schema.Literal(1),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u)),
      name: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(120), Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u)),
      command: Schema.String.check(
        Schema.isNonEmpty(),
        Schema.isMaxLength(8192),
        Schema.isPattern(/^(?!\s*$)[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}]+$/u),
      ),
      cwd: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024), Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u))),
    }),
  ).check(Schema.isMaxLength(100)),
})

const decodeManifest = Schema.decodeUnknownResult(Schema.fromJsonString(Manifest), { onExcessProperty: "error" })

export const readVerificationManifest = Effect.fn("VerificationManifest.read")(function* (fs: FSUtil.Interface) {
  const location = yield* Location.Service
  // This is the requested checkout's root. The project-wide canonical path can point to another worktree.
  const root = location.project.directory
  const source = AbsolutePath.make(path.join(root, ".opencode", "verification.json"))
  const invalid = (reason: Extract<VerificationManifest.Result, { status: "invalid" }>["reason"], taskID?: string) =>
    ({ status: "invalid", source, reason, taskID }) as const
  const file = yield* Effect.result(fs.realPath(source))
  if (Result.isFailure(file)) {
    if (file.failure.reason._tag === "NotFound") return { status: "missing" } as const
    return invalid("unreadable")
  }
  if (!FSUtil.contains(root, file.success)) return invalid("unreadable")
  const info = yield* fs.stat(file.success).pipe(Effect.orElseSucceed(() => undefined))
  if (info?.type !== "File" || info.size > maxBytes) return invalid("unreadable")
  const content = yield* fs.stream(file.success, { bytesToRead: maxBytes + 1 }).pipe(
    Stream.decodeText(),
    Stream.runFold(() => "", (text, chunk) => text + chunk),
    Effect.orElseSucceed(() => undefined),
  )
  if (content === undefined || Buffer.byteLength(content) > maxBytes) return invalid("unreadable")

  const manifest = decodeManifest(content.replace(/^\uFEFF/u, ""))
  if (Result.isFailure(manifest)) return invalid("format")

  const tasks: VerificationManifest.Task[] = []
  const ids = new Set<string>()
  for (const task of manifest.success.tasks) {
    if (ids.has(task.id)) return invalid("duplicate", task.id)
    ids.add(task.id)

    const relative = task.cwd?.replaceAll("\\", "/") ?? "."
    if (relative.startsWith("/") || relative.includes(":") || relative.split("/").includes(".."))
      return invalid("directory", task.id)
    const cwd = path.posix.normalize(relative).replace(/\/$/u, "")
    const directory = yield* fs.realPath(path.join(root, cwd)).pipe(Effect.orElseSucceed(() => undefined))
    if (!directory || !FSUtil.contains(root, directory) || !(yield* fs.isDir(directory)))
      return invalid("directory", task.id)

    tasks.push({ id: task.id, name: task.name, command: task.command, cwd, directory: AbsolutePath.make(directory) })
  }

  return { status: "ready", source, root, tasks } as const satisfies VerificationManifest.Result
})
