export * as DevelopmentEnvironment from "./development-environment.js"

import { Schema } from "effect"
import { AbsolutePath, optional } from "../schema.js"

const Command = Schema.Struct({
  kind: Schema.Literals(["startup", "check"]),
  script: Schema.String,
  command: Schema.String,
  preview: Schema.String.pipe(optional),
}).annotate({ identifier: "DevelopmentEnvironment.Command" })

export const Info = Schema.Struct({
  directory: AbsolutePath,
  platform: Schema.Literals(["darwin", "win32", "linux", "other"]),
  shell: Schema.String,
  tools: Schema.Array(Schema.Struct({ name: Schema.String, available: Schema.Boolean })),
  stacks: Schema.Array(Schema.Literals(["javascript", "python"])),
  manifest: Schema.Literals(["absent", "unreadable", "ready"]),
  packageManager: Schema.Struct({
    name: Schema.String,
    version: Schema.String.pipe(optional),
    source: Schema.String.pipe(optional),
  }).pipe(optional),
  conflictingManagers: Schema.Array(Schema.String),
  requirements: Schema.Array(Schema.Struct({ name: Schema.String, version: Schema.String, source: Schema.String })),
  instructions: Schema.Array(Schema.String),
  commands: Schema.Array(Command),
}).annotate({ identifier: "DevelopmentEnvironment.Info" })

export interface Info extends Schema.Schema.Type<typeof Info> {}
