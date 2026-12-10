import { Config } from "@opencode/schema/config"
import { ConfigShell } from "@opencode/schema/config/shell"
import { DevelopmentEnvironment } from "@opencode/schema/config/development-environment"
import { VerificationManifest } from "@opencode/schema/config/verification-manifest"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { LocationQuery, locationQueryOpenApi } from "./location.js"
import { InvalidRequestError } from "../errors.js"

export const ConfigGroup = HttpApiGroup.make("server.config")
  .add(
    HttpApiEndpoint.get("config.get", "/api/config", {
      query: LocationQuery,
      success: Schema.Array(Config.Entry),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "config.get",
          summary: "Get configuration",
          description:
            "Return configuration documents and discovery sources for the requested location, from lowest to highest priority.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("config.shells", "/api/config/shell", {
      success: Schema.Array(ConfigShell.Option),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "config.shells",
        summary: "List available shells",
        description: "Return shells available to terminal and agent execution.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.patch("config.update", "/api/experimental/config", {
      payload: Config.Patch,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.config.update",
        summary: "Update global configuration",
        description: "Update the global shell, custom providers, or shared skill folders.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("config.skillFolders", "/api/experimental/config/skill-folders", {
      success: Schema.Array(Schema.String),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.config.skillFolders",
        summary: "List shared skill folders",
        description: "Return absolute skill directories configured in the server's user configuration files.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("config.customProviders", "/api/experimental/config/custom-provider", {
      success: Schema.Array(Config.CustomProviderProfile),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.config.customProviders",
        summary: "List editable custom API profiles",
        description:
          "Experimental: may change without compatibility guarantees. Return global custom API settings without secrets.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("config.probeCustomProvider", "/api/experimental/config/custom-provider/probe", {
      payload: Config.CustomProviderProbe,
      success: Config.CustomProviderProbeResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.config.probeCustomProvider",
        summary: "Probe an OpenAI-compatible provider",
        description:
          "Experimental: may change without compatibility guarantees. List models or test a model without saving credentials or configuration.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("config.testSavedCustomProvider", "/api/experimental/config/custom-provider/test-saved", {
      payload: Config.CustomProviderSavedTest,
      success: Config.CustomProviderProbeResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.config.testSavedCustomProvider",
        summary: "Test a saved provider through the OpenCode model runtime",
        description: "Generate a short test reply through the saved provider and model in the base configuration.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("config.developmentEnvironment", "/api/experimental/config/development-environment", {
      query: LocationQuery,
      success: DevelopmentEnvironment.Info,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.config.developmentEnvironment",
          summary: "Inspect the development environment",
          description:
            "Experimental: may change without compatibility guarantees. Detect project scripts and available tools without executing commands.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("config.verificationManifest", "/api/experimental/config/verification-manifest", {
      query: LocationQuery,
      success: VerificationManifest.Result,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.config.verificationManifest",
          summary: "Read a checkout's verification manifest",
          description: "List checkout-local verification tasks and working directories for review without running commands.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "config", description: "Location-scoped configuration routes." }))
