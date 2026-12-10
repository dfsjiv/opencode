import path from "node:path"
import { Config } from "@opencode/core/config"
import { Credential } from "@opencode/core/credential"
import { Generate } from "@opencode/core/generate"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Plugin } from "@opencode/core/plugin/service"
import { AbsolutePath } from "@opencode/core/schema"
import { Global } from "@opencode/util/global"
import { ShellSelect } from "@opencode/core/shell/select"
import type { CustomProviderProbeResult } from "@opencode/schema/config"
import { Integration } from "@opencode/schema/integration"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { FSUtil } from "@opencode/util/fs-util"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { requireConnectable } from "./integration"
import { inspectDevelopmentEnvironment } from "./development-environment"
import { readVerificationManifest } from "./verification-manifest"
import { probeCustomProvider, probeStatus, safeProbeText, validateBaseURL, validModelID } from "./custom-provider"

export const ConfigHandler = HttpApiBuilder.group(Api, "server.config", (handlers) =>
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const base = locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }))

    return handlers
      .handle("config.skillFolders", () =>
        Config.Service.use((config) =>
          config.skillFolders ? config.skillFolders() : Effect.die(new Error("Skill folders unavailable")),
        ).pipe(
          Effect.provide(base),
          Effect.mapError(() => new InvalidRequestError({ message: "Could not read skill folders." })),
        ),
      )
      .handle("config.get", () => Config.Service.use((config) => config.entries()))
      .handle(
        "config.update",
        Effect.fn(function* (ctx) {
          const { shell, customProvider: provider, skillFolder } = ctx.payload
          if (skillFolder) {
            if (provider || shell !== undefined || !path.isAbsolute(skillFolder.path))
              return yield* new InvalidRequestError({
                field: "skillFolder",
                message: "Choose an absolute folder on this server.",
              })
            if (skillFolder.action === "add" && !(yield* fs.isDir(skillFolder.path)))
              return yield* new InvalidRequestError({
                field: "skillFolder",
                message: "The selected directory does not exist.",
              })
            return yield* Config.Service.use((shared) =>
              shared.update ? shared.update({ skillFolder }) : Effect.die(new Error("Config updates are unavailable")),
            ).pipe(
              Effect.provide(base),
              Effect.mapError(() => new InvalidRequestError({ message: "Could not update shared skill folders." })),
            )
          }
          const config = yield* Config.Service
          if (!config.update) return yield* Effect.die(new Error("Config updates are unavailable"))
          if (!provider && shell !== undefined) return yield* config.update({ shell }).pipe(Effect.orDie)
          if (!provider || shell !== undefined)
            return yield* new InvalidRequestError({ message: "Update either the shell or a custom provider." })
          if (!provider.name.trim())
            return yield* new InvalidRequestError({ field: "name", message: "Enter a provider name." })
          const baseURL = yield* validateBaseURL(provider.baseURL)
          if (provider.models.some((id) => !validModelID(id)))
            return yield* new InvalidRequestError({ field: "models", message: "Enter one valid model ID per line." })
          yield* requireConnectable(Integration.ID.make(provider.id))
          return yield* config
            .update({ customProvider: { ...provider, name: provider.name.trim(), baseURL } })
            .pipe(
              Effect.mapError(
                () =>
                  new InvalidRequestError({ message: "Could not save the custom provider in global configuration." }),
              ),
            )
        }),
      )
      .handle(
        "config.customProviders",
        Effect.fn(function* () {
          const config = yield* Config.Service
          if (!config.customProviders) return []
          return yield* config
            .customProviders()
            .pipe(Effect.mapError(() => new InvalidRequestError({ message: "Could not read custom API settings." })))
        }),
      )
      .handle(
        "config.probeCustomProvider",
        Effect.fn(function* (ctx) {
          const probe = ctx.payload
          const baseURL = yield* validateBaseURL(probe.baseURL)
          if (probe.action === "test" && !validModelID(probe.modelID))
            return yield* new InvalidRequestError({ field: "modelID", message: "Enter a valid model ID." })
          const integrationID = Integration.ID.make(probe.id)
          yield* requireConnectable(integrationID)
          if (!probe.useSavedKey || probe.apiKey)
            return yield* Effect.promise((signal) => probeCustomProvider(probe, baseURL, signal))

          const config = yield* Config.Service
          const credentials = yield* Credential.Service
          const profiles = yield* (config.customProviders?.() ?? Effect.succeed([])).pipe(
            Effect.mapError(() => new InvalidRequestError({ message: "Could not read custom API settings." })),
          )
          const profile = profiles.find((item) => item.id === probe.id && item.baseURL === baseURL)
          if (!profile) return { type: "error", reason: "authentication" } as const
          const active = (yield* credentials.list(integrationID)).at(-1)?.value
          if (
            active?.type !== "key" ||
            (active.metadata?.customProviderOrigin && active.metadata.customProviderOrigin !== new URL(baseURL).origin)
          )
            return { type: "error", reason: "authentication" } as const
          return yield* Effect.promise((signal) =>
            probeCustomProvider(
              { ...probe, protocol: probe.protocol ?? profile.protocol, apiKey: active.key },
              baseURL,
              signal,
            ),
          )
        }),
      )
      .handle(
        "config.testSavedCustomProvider",
        Effect.fn(function* ({ payload: { id, modelID } }) {
          if (!validModelID(modelID))
            return yield* new InvalidRequestError({ field: "modelID", message: "Enter a valid model ID." })
          const config = yield* Config.Service
          const integrationID = Integration.ID.make(id)
          const profiles = yield* (config.customProviders?.() ?? Effect.succeed([])).pipe(
            Effect.mapError(() => new InvalidRequestError({ message: "Could not read custom API settings." })),
          )
          if (!profiles.some((profile) => profile.id === id && profile.models.includes(modelID)))
            return { type: "error", reason: "notFound" } as const

          yield* requireConnectable(integrationID)
          const credentials = yield* Credential.Service
          const credential = (yield* credentials.list(integrationID)).at(-1)?.value
          const key = credential?.type === "key" ? credential.key : undefined
          return yield* Effect.gen(function* () {
            yield* Plugin.awaitActivation
            const generate = yield* Generate.Service
            return yield* generate.text({
              prompt: "Reply with OK.",
              model: { providerID: Provider.ID.make(id), id: Model.ID.make(modelID) },
            })
          }).pipe(
            Effect.provide(base),
            Effect.timeoutOption("25 seconds"),
            Effect.map((result): CustomProviderProbeResult => {
              if (result._tag === "None") return { type: "error", reason: "timeout" }
              const text = safeProbeText(result.value, key)
              return text ? { type: "test", text } : { type: "error", reason: "response" }
            }),
            Effect.catch((error): Effect.Effect<CustomProviderProbeResult> => {
              if (error._tag === "Generate.ModelNotFoundError")
                return Effect.succeed({ type: "error", reason: "notFound" })
              if (error._tag !== "Generate.ProviderRequestError")
                return Effect.succeed({ type: "error", reason: "response" })
              return Effect.succeed({
                type: "error",
                reason: probeStatus(error.status),
                status: error.status,
                detail: safeProbeText(error.message, key),
              })
            }),
          )
        }),
      )
      .handle("config.developmentEnvironment", () => inspectDevelopmentEnvironment(fs))
      .handle("config.verificationManifest", () => readVerificationManifest(fs))
      .handle(
        "config.shells",
        Effect.fn(function* () {
          const shell = yield* ShellSelect.Service
          if (!shell.list) return yield* Effect.die(new Error("Shell discovery is unavailable"))
          return yield* shell.list()
        }),
      )
  }),
)
