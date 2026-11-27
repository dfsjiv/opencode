import { FileDiff } from "@opencode/schema/file-diff"
import { Location } from "@opencode/schema/location"
import { NonNegativeInt, PositiveInt, optional } from "@opencode/schema/schema"
import { Vcs } from "@opencode/schema/vcs"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { LocationQuery, locationQueryOpenApi } from "./location.js"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "../errors.js"

const InitQuery = Schema.Struct({
  ...LocationQuery.fields,
  provider: Schema.optional(Schema.String),
})

export class VcsInitNotSupportedError extends Schema.TaggedError<VcsInitNotSupportedError>()(
  "VcsInitNotSupportedError",
  { providerID: Schema.String, message: Schema.String },
  { httpApiStatus: 501 },
) {}

const BranchesQuery = Schema.Struct({
  ...LocationQuery.fields,
  search: Schema.optional(Schema.String),
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional),
})

const DiffQuery = Schema.Struct({
  ...LocationQuery.fields,
  mode: Vcs.Mode,
  base: optional(Schema.String),
  context: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
  untracked: optional(Vcs.Untracked),
})

export const VcsGroup = HttpApiGroup.make("server.vcs")
  .add(
    HttpApiEndpoint.get("experimental.vcs.history", "/api/experimental/vcs/history", {
      query: Schema.Struct({
        ...LocationQuery.fields,
        limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional),
        offset: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
      }),
      success: Location.response(Vcs.History),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.history",
          summary: "List local Git commit history",
          description:
            "Experimental: may change without compatibility guarantees. Page through this worktree's HEAD and all local branch tips in topological order, up to 100 commits per page.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("experimental.vcs.commit", "/api/experimental/vcs/commit", {
      query: Schema.Struct({
        ...LocationQuery.fields,
        hash: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
      }),
      success: Location.response(Vcs.CommitDetail),
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.vcs.commit",
          summary: "Read a Git commit and its changes",
          description:
            "Experimental: may change without compatibility guarantees. Get the full commit message and its diff against the first parent, or the empty tree for a root commit.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("vcs.init", "/api/vcs/init", {
      query: InitQuery,
      success: HttpApiSchema.NoContent,
      error: [ConflictError, InvalidRequestError, VcsInitNotSupportedError, ServiceUnavailableError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.init",
          summary: "Initialize VCS repository",
          description:
            "Initialize a repository using the selected VCS provider in a markerless project's directory and refresh its location services. Omitting provider defaults to git; built-in git and hg providers support initialization. An unknown provider returns 400; a registered provider without init returns 501.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.get", "/api/vcs", {
      query: Schema.Struct({ ...LocationQuery.fields, includeRevision: optional(Schema.Literal("true")) }),
      success: Location.response(Vcs.Info),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.get",
          summary: "VCS info",
          description:
            "Get current and default branch information for the requested location, with the current Git revision when requested.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.base", "/api/vcs/base", {
      query: LocationQuery,
      success: Location.response(Schema.NullOr(Vcs.Base)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.base",
          summary: "VCS review base",
          description:
            "Infer a local review base from named branch creation history, or the repository default only when currently on that branch. Returns null before the first commit or when the provider lacks base metadata; ambiguous Git history requires an explicit base on diff requests.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.status", "/api/vcs/status", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Vcs.FileStatus)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.status",
          summary: "VCS status",
          description: "List uncommitted working-copy changes relative to the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.branch.list", "/api/vcs/branch", {
      query: BranchesQuery,
      success: Location.response(Vcs.BranchList),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.branch.list",
          summary: "VCS branches",
          description: "List local and remote branches available at the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("vcs.diff", "/api/vcs/diff", {
      query: DiffQuery,
      success: Location.response(Schema.Array(FileDiff.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "vcs.diff",
          summary: "VCS diff",
          description:
            "Diff HEAD to the working copy (working), the base merge-base to the working copy (branch), or the base merge-base to HEAD (committed). Omitting base preserves repository-default comparison; supplying it overrides the comparison without saving it.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "vcs",
      description: "Location-scoped version control routes.",
    }),
  )
