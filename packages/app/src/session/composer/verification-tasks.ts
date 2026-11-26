import { comparablePath } from "@opencode/util/path"
import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import type { useServerSDK } from "@/runtime/server/client"
import type { VerificationCommand } from "./verification-machine"

const TaskFields = {
  name: Schema.String,
  command: Schema.String,
  preview: Schema.String,
  startup: Schema.String,
}

export const Tasks = Persistence.struct({
  items: Schema.Array(
    Schema.Struct({ ...TaskFields, id: Schema.String, required: Schema.Boolean, cwd: Schema.optional(Schema.String) }),
  ),
})

export const TaskPresets = Persistence.struct({
  items: Schema.Array(Schema.Struct(TaskFields)),
})

export const Evidence = Persistence.struct({
  items: Schema.Array(
    Schema.Struct({
      command: Schema.String,
      cwd: Schema.optional(Schema.String),
      checkId: Schema.optional(Schema.String),
      outcome: Schema.Literals(["passed", "failed", "timeout", "stopped", "unknown"]),
      revision: Schema.optional(Schema.String),
      finishedAt: Schema.Number,
    }),
  ),
})

export type ProjectTask = (typeof Tasks.Type.items)[number]
export type ProjectTaskPreset = (typeof TaskPresets.Type.items)[number]
export type CheckEvidence = (typeof Evidence.Type.items)[number]

export function editVerificationTask(fields?: ProjectTaskPreset, saved?: Pick<ProjectTask, "id" | "required" | "cwd">) {
  return {
    name: fields?.name ?? "",
    command: fields?.command ?? "",
    preview: fields?.preview ?? "",
    startup: fields?.startup ?? "",
    id: saved?.id ?? "",
    required: saved?.required ?? false,
    ...(saved?.cwd === undefined ? {} : { cwd: saved.cwd }),
  }
}

export function verificationCommandKey(task: VerificationCommand, directory: string) {
  const cwd = comparablePath(task.cwd ?? directory)
  const command = task.cwd === undefined ? task.command.trim() : task.command
  return JSON.stringify([command, /^[a-z]:\//i.test(cwd) || cwd.startsWith("//") ? cwd.toLowerCase() : cwd])
}

export type VerificationSnapshot = { branch?: string; commit?: string; dirty?: boolean; revision?: string }

/** Compare the server's reported working diff. Keep only its digest in local storage. */
export async function verificationSnapshot(
  vcs: ReturnType<typeof useServerSDK>["api"]["vcs"],
  directory: string,
  signal: AbortSignal,
): Promise<VerificationSnapshot> {
  const location = { directory }
  const info = await vcs.get({ location, includeRevision: "true" }, { signal })
  const source = { branch: info.data.branch.current, commit: info.data.revision }
  if (!source.commit) return source
  const diff = await vcs.diff({ location, mode: "working", untracked: "files" }, { signal }).catch(() => undefined)
  if (!diff) return source
  const baseline = { ...source, dirty: diff.data.length > 0 }
  if (!crypto.subtle || diff.data.some((file) => file.more || !file.patch)) return baseline
  const content = JSON.stringify([
    info.data.revision,
    info.data.branch.current,
    diff.data.toSorted((a, b) => a.file.localeCompare(b.file)).map(({ file, status, patch }) => [file, status, patch]),
  ])
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content))
  return {
    ...baseline,
    revision: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  }
}

export async function verificationRevision(
  vcs: ReturnType<typeof useServerSDK>["api"]["vcs"],
  directory: string,
  signal: AbortSignal,
) {
  return (await verificationSnapshot(vcs, directory, signal)).revision
}

export function evidenceFreshness(record: CheckEvidence, revision?: string) {
  if (!record.revision || !revision) return "unverified"
  return record.revision === revision ? "current" : "outdated"
}
