import { Vcs } from "@opencode/core/vcs"
import { Git } from "@opencode/core/git"
import { Plugin } from "@opencode/core/plugin/service"
import { Project } from "@opencode/core/project"
import { Worktree } from "@opencode/core/worktree"
import { Bus } from "@opencode/core/bus"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import { VcsInitNotSupportedError } from "@opencode/protocol/groups/vcs"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const VcsHandler = HttpApiBuilder.group(Api, "server.vcs", (handlers) =>
  Effect.gen(function* () {
    const project = yield* Project.Service
    const git = yield* Git.Service
    const bus = yield* Bus.Service
    const locations = yield* LocationServiceMap.Service
    return handlers
      .handle("experimental.vcs.history", ({ query }) =>
        response(
          Effect.gen(function* () {
            const location = yield* Location.Service
            const repository = location.vcs?.type === "git" ? yield* git.repo.discover(location.directory) : undefined
            if (!repository) return { git: false, commits: [] }
            return yield* git.history
              .list(repository, Math.min(query.limit ?? 50, 100), query.offset ?? 0)
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "git", message: error.message })))
          }),
        ),
      )
      .handle("experimental.vcs.commit", ({ query }) =>
        response(
          Effect.gen(function* () {
            const location = yield* Location.Service
            const repository = location.vcs?.type === "git" ? yield* git.repo.discover(location.directory) : undefined
            if (!repository)
              return yield* new InvalidRequestError({ message: "Location has no Git repository", field: "location" })
            const detail = yield* git.history
              .commit(repository, query.hash)
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "git", message: error.message })))
            if (!detail) return yield* new InvalidRequestError({ message: "Commit not found", field: "hash" })
            return detail
          }),
        ),
      )
      .handle("vcs.init", (ctx) =>
        Effect.gen(function* () {
          const location = yield* Location.Service
          const directory = location.project.directory
          const providerID = ctx.query.provider ?? "git"
          const vcs = yield* Vcs.Service
          yield* vcs.initialize(providerID).pipe(
            Effect.mapError((error) => {
              if (error.kind === "missing")
                return new InvalidRequestError({ message: "Project directory does not exist", field: "location" })
              if (error.kind === "conflict")
                return new ConflictError({ message: "Project already has version control", resource: directory })
              if (error.kind === "unknown")
                return new InvalidRequestError({
                  message: "Unknown VCS provider",
                  field: "provider",
                })
              if (error.kind === "unsupported")
                return new VcsInitNotSupportedError({
                  providerID,
                  message: "VCS provider does not support initialization",
                })
              return new ServiceUnavailableError({ service: providerID, message: "VCS initialization failed" })
            }),
          )
          const resolved = yield* project.resolve(directory)
          if (!resolved.vcs)
            return yield* new ServiceUnavailableError({ service: providerID, message: "VCS initialization failed" })
          yield* locations.invalidate(
            Location.Ref.make({ directory: location.directory, workspaceID: location.workspaceID }),
          )
          yield* bus.publish(Worktree.Event.Updated, { projectID: resolved.id })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle("vcs.get", ({ query }) =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            if (!query.includeRevision) return yield* vcs.info()
            yield* Plugin.awaitActivation
            const info = yield* vcs.info()
            const location = yield* Location.Service
            if (location.vcs?.type !== "git") return info
            const repository = yield* git.repo.discover(location.directory)
            if (!repository) return info
            const revision = yield* git.history.head(repository)
            return { ...info, revision }
          }),
        ),
      )
      .handle("vcs.base", () =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs
              .base()
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "vcs", message: error.message })))
          }),
        ),
      )
      .handle("vcs.status", () =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs.status()
          }),
        ),
      )
      .handle("vcs.branch.list", (ctx) =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs.branches({ search: ctx.query.search, limit: Math.min(ctx.query.limit ?? 50, 100) })
          }),
        ),
      )
      .handle("vcs.diff", (ctx) =>
        response(
          Effect.gen(function* () {
            const vcs = yield* Vcs.Service
            return yield* vcs
              .diff(ctx.query.mode, {
                context: ctx.query.context,
                base: ctx.query.base,
                untracked: ctx.query.untracked,
              })
              .pipe(Effect.mapError((error) => new ServiceUnavailableError({ service: "vcs", message: error.message })))
          }),
        ),
      )
  }),
)
