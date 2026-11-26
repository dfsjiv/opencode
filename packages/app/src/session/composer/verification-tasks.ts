import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import type { useServerSDK } from "@/runtime/server/client"

export const Tasks = Persistence.struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      command: Schema.String,
      preview: Schema.String,
      startup: Schema.String,
      required: Schema.Boolean,
    }),
  ),
})

export const Evidence = Persistence.struct({
  items: Schema.Array(
    Schema.Struct({
      command: Schema.String,
      checkId: Schema.optional(Schema.String),
      outcome: Schema.Literals(["passed", "failed", "timeout", "stopped", "unknown"]),
      revision: Schema.optional(Schema.String),
      finishedAt: Schema.Number,
    }),
  ),
})

export type ProjectTask = (typeof Tasks.Type.items)[number]
export type CheckEvidence = (typeof Evidence.Type.items)[number]

/** Compare the server's reported working diff. Keep only its digest in local storage. */
export async function verificationRevision(
  vcs: ReturnType<typeof useServerSDK>["api"]["vcs"],
  directory: string,
  signal: AbortSignal,
) {
  if (!crypto.subtle) return
  const location = { directory }
  const info = await vcs.get({ location, includeRevision: "true" }, { signal })
  if (!info.data.revision) return
  const diff = await vcs.diff({ location, mode: "working", untracked: "files" }, { signal })
  if (diff.data.some((file) => file.more || !file.patch)) return
  const content = JSON.stringify([
    info.data.revision,
    info.data.branch.current,
    diff.data.toSorted((a, b) => a.file.localeCompare(b.file)).map(({ file, status, patch }) => [file, status, patch]),
  ])
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function evidenceFreshness(record: CheckEvidence, revision?: string) {
  if (!record.revision || !revision) return "unverified"
  return record.revision === revision ? "current" : "outdated"
}
