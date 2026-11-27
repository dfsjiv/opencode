export * as Vcs from "./vcs.js"

import { Schema } from "effect"
import { FileDiff } from "./file-diff.js"
import { NonNegativeInt, optional } from "./schema.js"

export const Branch = Schema.Struct({
  current: optional(Schema.String),
  default: optional(Schema.String),
}).annotate({ identifier: "Vcs.Branch" })
export interface Branch extends Schema.Schema.Type<typeof Branch> {}

export const Info = Schema.Struct({
  provider: optional(Schema.String),
  branch: Branch,
  revision: optional(Schema.String),
}).annotate({ identifier: "Vcs.Info" })
export interface Info extends Schema.Schema.Type<typeof Info> {}

export const BranchList = Schema.Array(Schema.String).annotate({ identifier: "Vcs.BranchList" })
export type BranchList = typeof BranchList.Type

export const Base = Schema.Struct({
  name: Schema.String,
  ref: Schema.String,
  source: Schema.Literals(["reflog", "default"]),
}).annotate({ identifier: "Vcs.Base" })
export interface Base extends Schema.Schema.Type<typeof Base> {}

export const Mode = Schema.Literals(["working", "branch", "committed"]).annotate({ identifier: "Vcs.Mode" })
export type Mode = typeof Mode.Type

/** How a diff lists untracked files: one by one, or each untracked folder as one `dir/` entry. */
export const Untracked = Schema.Literals(["files", "folders"]).annotate({ identifier: "Vcs.Untracked" })
export type Untracked = typeof Untracked.Type

export const FileStatus = Schema.Struct({
  file: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  status: Schema.Literals(["added", "deleted", "modified"]),
}).annotate({ identifier: "Vcs.FileStatus" })
export interface FileStatus extends Schema.Schema.Type<typeof FileStatus> {}

export const Commit = Schema.Struct({
  hash: Schema.String,
  shortHash: Schema.String,
  parents: Schema.Array(Schema.String),
  subject: Schema.String,
  author: Schema.String,
  time: Schema.Int,
  branches: Schema.Array(Schema.String),
}).annotate({ identifier: "Vcs.Commit" })
export interface Commit extends Schema.Schema.Type<typeof Commit> {}

export const History = Schema.Struct({
  git: Schema.Boolean,
  head: optional(Schema.String),
  branch: optional(Schema.String),
  commits: Schema.Array(Commit),
  next: optional(NonNegativeInt),
}).annotate({ identifier: "Vcs.History" })
export interface History extends Schema.Schema.Type<typeof History> {}

export const CommitDetail = Schema.Struct({
  message: Schema.String,
  files: Schema.Array(FileDiff.Info),
}).annotate({ identifier: "Vcs.CommitDetail" })
export interface CommitDetail extends Schema.Schema.Type<typeof CommitDetail> {}
