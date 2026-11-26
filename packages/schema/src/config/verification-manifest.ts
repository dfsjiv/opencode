export * as VerificationManifest from "./verification-manifest.js"

import { Schema } from "effect"
import { AbsolutePath, optional } from "../schema.js"

export const Task = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  directory: AbsolutePath,
}).annotate({ identifier: "VerificationManifest.Task" })

export interface Task extends Schema.Schema.Type<typeof Task> {}

export const Result = Schema.Union([
  Schema.Struct({ status: Schema.Literal("missing") }),
  Schema.Struct({
    status: Schema.Literal("invalid"),
    source: AbsolutePath,
    reason: Schema.Literals(["unreadable", "format", "duplicate", "directory"]),
    taskID: Schema.String.pipe(optional),
  }),
  Schema.Struct({
    status: Schema.Literal("ready"),
    source: AbsolutePath,
    root: AbsolutePath,
    tasks: Schema.Array(Task),
  }),
]).annotate({ identifier: "VerificationManifest.Result" })

export type Result = typeof Result.Type
