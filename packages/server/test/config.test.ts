import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Config } from "@opencode/schema/config"
import { DevelopmentEnvironment } from "@opencode/schema/config/development-environment"
import { Effect, Schedule, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { initGit } from "../../core/test/fixture/git"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"
import { AbsolutePath } from "@opencode/schema/schema"

it.live("returns ordered config entries for the requested directory", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-endpoint-")))
    const global = path.join(tmp.path, "global")
    const project = path.join(tmp.path, "project")
    const config = path.join(project, "opencode.json")
    yield* Effect.promise(() =>
      Promise.all([fs.mkdir(global, { recursive: true }), fs.mkdir(project, { recursive: true })]),
    )
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        JSON.stringify({
          permissions: [
            { action: "shell", resource: "*", effect: "ask" },
            { action: "shell", resource: "git status", effect: "allow" },
          ],
          mcp: { servers: { docs: { type: "remote", url: "https://example.com/mcp" } } },
        }),
      ),
    )
    const server = yield* startServer(global)
    const url = new URL("/api/config", server.base)
    url.searchParams.set("location[directory]", project)
    const response = yield* Effect.promise(() => fetch(url, { headers: server.headers }))
    const body: unknown = yield* Effect.promise(() => response.json())
    const entries = Schema.decodeUnknownSync(Schema.Array(Config.Entry))(body)

    expect(response.status).toBe(200)
    expect(Array.isArray(entries)).toBe(true)
    const document = entries.find(
      (entry): entry is Config.Document => entry.type === "document" && entry.path === config,
    )
    expect(document?.info.permissions).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "shell", resource: "git status", effect: "allow" },
    ])
    expect(document?.path).toBe(AbsolutePath.make(config))
    if (!Array.isArray(body)) throw new Error("Expected a config entry array")
    const raw = body.find((entry) => isRecord(entry) && entry["type"] === "document" && entry["path"] === config)
    if (!isRecord(raw) || !isRecord(raw["info"])) throw new Error("Expected a config document")
    expect(raw["info"]).not.toHaveProperty("default_agent")
    expect(raw["info"]).not.toHaveProperty("model")
    const mcp = raw["info"]["mcp"]
    if (!isRecord(mcp) || !isRecord(mcp["servers"]) || !isRecord(mcp["servers"]["docs"]))
      throw new Error("Expected an MCP server config")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("headers")
    expect(mcp["servers"]["docs"]).not.toHaveProperty("oauth")
  }),
)

it.live("inspects the requested directory and recommends its scripts from the enclosing project environment", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-development-environment-")))
    const project = path.join(tmp.path, "project")
    const directory = path.join(project, "app")
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(async () => {
      await initGit(project)
      await Promise.all([fs.mkdir(directory), fs.mkdir(global)])
      await Promise.all([
        fs.writeFile(
          path.join(project, "package.json"),
          JSON.stringify({ packageManager: "pnpm@9.2.0", scripts: { start: "root-only" } }),
        ),
        fs.writeFile(path.join(project, ".nvmrc"), "22\n"),
        fs.writeFile(path.join(project, "AGENTS.md"), "Project instructions"),
        fs.writeFile(path.join(directory, "pyproject.toml"), '[project]\nname = "example"\n'),
        fs.writeFile(path.join(directory, ".python-version"), "3.12\n"),
        fs.writeFile(
          path.join(directory, "package.json"),
          "\uFEFF" +
            JSON.stringify({
              scripts: {
                dev: "vite --port 4242",
                "dev:complex": "vite --port 5000 && echo done",
                typecheck: "node -e \"require('fs').writeFileSync('ran', '')\"",
                test: "echo 'Use the package-level tests' && exit 1",
                "test;unsafe": "echo unsafe",
              },
            }),
        ),
      ])
    })

    const server = yield* startServer(global)
    const url = new URL("/api/experimental/config/development-environment", server.base)
    url.searchParams.set("location[directory]", directory)
    const inspect = Effect.gen(function* () {
      const response = yield* Effect.promise((signal) => fetch(url, { headers: server.headers, signal }))
      expect(response.status).toBe(200)
      return Schema.decodeUnknownSync(DevelopmentEnvironment.Info)(yield* Effect.promise(() => response.json()))
    })
    const detected = yield* inspect

    expect(detected.directory).toBe(AbsolutePath.make(directory))
    expect(detected.platform).toBe(
      (["win32", "darwin", "linux"] as const).find((platform) => platform === process.platform) ?? "other",
    )
    expect(detected.shell).not.toBe("")
    expect(detected.tools).toEqual(expect.arrayContaining([{ name: "git", available: true }]))
    expect(detected.stacks).toEqual(["javascript", "python"])
    expect(detected.packageManager).toEqual({
      name: "pnpm",
      version: "9.2.0",
      source: "../package.json#packageManager",
    })
    expect(detected.requirements).toEqual([
      { name: "node", version: "22", source: "../.nvmrc" },
      { name: "python", version: "3.12", source: ".python-version" },
    ])
    expect(detected.instructions).toEqual(["../AGENTS.md"])
    expect(detected.commands).toEqual([
      { kind: "startup", script: "dev", command: "pnpm run dev", preview: "http://localhost:4242/" },
      { kind: "startup", script: "dev:complex", command: "pnpm run dev:complex" },
      { kind: "check", script: "typecheck", command: "pnpm run typecheck" },
    ])
    expect(yield* Effect.promise(() => Bun.file(path.join(directory, "ran")).exists())).toBe(false)

    yield* Effect.promise(() =>
      Promise.all(["bun.lock", "pnpm-lock.yaml"].map((name) => fs.writeFile(path.join(directory, name), ""))),
    )
    const conflicted = yield* inspect
    expect(conflicted.packageManager).toBeUndefined()
    expect(conflicted.conflictingManagers).toEqual(["bun", "pnpm"])
    expect(conflicted.commands).toEqual([])
  }),
)

it.live("updates the global shell without replacing unrelated JSONC", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-config-shells-")))
    const global = path.join(tmp.path, "global")
    const config = path.join(global, "opencode.jsonc")
    yield* Effect.promise(() => fs.mkdir(global, { recursive: true }))
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        `{
  // keep this comment
  "model": "provider/model",
  "shell": "bash"
}
`,
      ),
    )
    const server = yield* startServer(global)
    const response = yield* Effect.promise(() =>
      fetch(new URL("/api/experimental/config", server.base), {
        method: "PATCH",
        headers: { ...server.headers, "content-type": "application/json" },
        body: JSON.stringify({ shell: "/bin/zsh" }),
      }),
    )

    expect(response.status).toBe(204)
    const text = yield* Effect.promise(() => fs.readFile(config, "utf8"))
    expect(text).toContain("// keep this comment")
    expect(text).toContain('"model": "provider/model"')
    expect(text).toContain('"shell": "/bin/zsh"')

    const shells = yield* Effect.promise(() =>
      fetch(new URL("/api/config/shell", server.base), { headers: server.headers }),
    )
    expect(shells.status).toBe(200)
    expect(Array.isArray(yield* Effect.promise(() => shells.json()))).toBe(true)
  }),
)

it.live("creates and edits a custom provider under the same ID without exposing its API key", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-custom-provider-")))
    const config = path.join(tmp.path, "opencode.jsonc")
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        '{\n  // keep the existing setup\n  "providers": { "existing": { "name": "Keep me" } }\n}\n',
      ),
    )
    const requests: Array<{ path: string; authorization: string | null; model: unknown }> = []
    const gateway = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const body: unknown = request.method === "POST" ? await request.json() : undefined
            const model = isRecord(body) ? body["model"] : undefined
            requests.push({
              path: new URL(request.url).pathname,
              authorization: request.headers.get("authorization"),
              model,
            })
            if (request.method === "GET") return Response.json({ data: [{ id: "gateway/chat" }] })
            if (model === "gateway/new")
              return Response.json(
                {
                  error: { message: "Request refused for " + request.headers.get("authorization"), type: "forbidden" },
                },
                { status: 403 },
              )
            if (new URL(request.url).pathname.endsWith("/responses")) {
              const events = [
                { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_test" } },
                { type: "response.output_text.delta", output_index: 0, item_id: "msg_test", delta: "Ready" },
                { type: "response.completed", response: { id: "resp_test" } },
              ]
              return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), {
                headers: { "content-type": "text/event-stream" },
              })
            }
            const chunk = {
              id: "chatcmpl-test",
              object: "chat.completion.chunk",
              created: 1,
              model,
              choices: [{ index: 0, delta: { role: "assistant", content: "Ready" }, finish_reason: "stop" }],
            }
            return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
              headers: { "content-type": "text/event-stream" },
            })
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const server = yield* startServer(tmp.path)
    const baseURL = new URL("/v1", gateway.url).href
    const provider = {
      id: "custom-api-1234",
      name: "Example Gateway",
      baseURL: baseURL + "/chat/completions",
      models: ["gateway/chat", "gateway/code"] as const,
      apiKey: "test-provider-key",
    }
    const update = (customProvider: NonNullable<Config.Patch["customProvider"]>) =>
      Effect.promise(() =>
        fetch(new URL("/api/experimental/config", server.base), {
          method: "PATCH",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({ customProvider }),
        }),
      )

    expect((yield* update({ ...provider, baseURL: "file:///invalid" })).status).toBe(400)
    expect((yield* update(provider)).status).toBe(204)
    expect((yield* update(provider)).status).toBe(204)
    expect((yield* update({ ...provider, baseURL: "http://localhost:9999/v1" })).status).toBe(400)

    const saved = yield* Effect.promise(() => fs.readFile(config, "utf8"))
    expect(saved).toContain("// keep the existing setup")
    expect(saved).not.toContain(provider.apiKey)
    const data: unknown = yield* Effect.promise(() =>
      fetch(new URL("/api/credential", server.base), { headers: server.headers }).then((response) => response.json()),
    )
    expect(data).toEqual({
      data: [
        expect.objectContaining({
          integrationID: provider.id,
          active: true,
          value: { type: "key", key: provider.apiKey, metadata: { customProviderOrigin: gateway.url.origin } },
        }),
      ],
    })
    const entry = Schema.decodeUnknownSync(Config.Info)(Bun.JSONC.parse(saved))
    expect(entry.providers?.existing?.name).toBe("Keep me")
    expect(entry.providers?.[provider.id]).toMatchObject({
      name: provider.name,
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL },
      models: { "gateway/chat": {}, "gateway/code": {} },
    })

    const modelURL = new URL("/api/model", server.base)
    modelURL.searchParams.set("location[directory]", tmp.path)
    const catalog = yield* Effect.gen(function* () {
      const response = yield* Effect.promise((signal) => fetch(modelURL, { headers: server.headers, signal }))
      const body: unknown = yield* Effect.promise(() => response.json())
      const { data } = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Model.Info) }))(body)
      const models = data.filter((model) => model.providerID === provider.id)
      if (models.length === 0) return yield* Effect.fail("Custom provider catalog has not reloaded")
      return models.map((model) => model.id).toSorted()
    }).pipe(Effect.retry({ times: 20, schedule: Schedule.spaced("50 millis") }))
    expect(catalog).toEqual([Model.ID.make("gateway/chat"), Model.ID.make("gateway/code")])

    const generate = () =>
      Effect.promise(async () => {
        const response = await fetch(new URL("/api/experimental/generate/text", server.base), {
          method: "POST",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Say ready", model: { providerID: provider.id, id: "gateway/chat" } }),
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ data: { text: "Ready" } })
      })
    yield* generate()
    expect(requests).toEqual([
      { path: "/v1/chat/completions", authorization: "Bearer " + provider.apiKey, model: "gateway/chat" },
    ])

    const profiles = () =>
      Effect.promise(async () => {
        const response = await fetch(new URL("/api/experimental/config/custom-provider", server.base), {
          headers: server.headers,
        })
        expect(response.status).toBe(200)
        return response.json()
      })
    expect(yield* profiles()).toEqual([
      { id: provider.id, name: provider.name, baseURL, models: provider.models, hasAPIKey: true },
    ])

    const probe = (input: Partial<Config.CustomProviderProbe>) =>
      Effect.promise(async () => {
        const response = await fetch(new URL("/api/experimental/config/custom-provider/probe", server.base), {
          method: "POST",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({ id: provider.id, baseURL, action: "models", useSavedKey: true, ...input }),
        })
        expect(response.status).toBe(200)
        return response.json()
      })
    expect(yield* probe({})).toEqual({ type: "models", models: ["gateway/chat"] })
    expect(requests.at(-1)?.authorization).toBe("Bearer " + provider.apiKey)
    const tested = requests.length
    const alternate = new URL("/v2", gateway.url).href
    expect(yield* probe({ baseURL: alternate })).toEqual({ type: "error", reason: "authentication" })
    expect(requests).toHaveLength(tested)

    const changed = {
      edit: true,
      id: provider.id,
      name: "Updated Gateway",
      baseURL: alternate,
      models: ["gateway/chat", "gateway/new"] as const,
    }
    expect((yield* update(changed)).status).toBe(400)
    expect(
      yield* probe({ baseURL: alternate, action: "test", modelID: "gateway/chat", apiKey: "replacement-key" }),
    ).toEqual({
      type: "test",
      text: "Ready",
    })
    expect(yield* profiles()).toEqual([
      { id: provider.id, name: provider.name, baseURL, models: provider.models, hasAPIKey: true },
    ])
    expect(yield* probe({})).toEqual({ type: "models", models: ["gateway/chat"] })
    expect(requests.at(-1)?.authorization).toBe("Bearer " + provider.apiKey)

    // Simulate a retained model with project-specific settings in the existing JSONC.
    yield* Effect.promise(() =>
      fs.writeFile(
        config,
        saved.replace('"gateway/chat": {', '"gateway/chat": {\n        "name": "Keep this model name",'),
      ),
    )
    expect((yield* update({ ...changed, apiKey: "replacement-key" })).status).toBe(204)
    expect((yield* update({ ...changed, apiKey: "replacement-key" })).status).toBe(204)
    expect(yield* profiles()).toEqual([
      { id: provider.id, name: changed.name, baseURL: alternate, models: changed.models, hasAPIKey: true },
    ])
    expect(yield* probe({ baseURL: alternate })).toEqual({ type: "models", models: ["gateway/chat"] })
    expect(requests.at(-1)).toMatchObject({ path: "/v2/models", authorization: "Bearer replacement-key" })
    const edited = yield* Effect.promise(() => fs.readFile(config, "utf8"))
    expect(edited).toContain("// keep the existing setup")
    expect(edited).not.toContain("replacement-key")
    const updated = Schema.decodeUnknownSync(Config.Info)(Bun.JSONC.parse(edited))
    expect(updated.providers?.existing?.name).toBe("Keep me")
    expect(updated.providers?.[provider.id]?.models?.["gateway/chat"]?.name).toBe("Keep this model name")
    expect(updated.providers?.[provider.id]?.models?.["gateway/code"]).toBeUndefined()
    const current: unknown = yield* Effect.promise(() =>
      fetch(new URL("/api/credential", server.base), { headers: server.headers }).then((response) => response.json()),
    )
    expect(current).toEqual({
      data: [
        expect.objectContaining({
          integrationID: provider.id,
          active: true,
          value: { type: "key", key: "replacement-key", metadata: { customProviderOrigin: gateway.url.origin } },
        }),
      ],
    })

    yield* Effect.gen(function* () {
      const response = yield* Effect.promise(() => fetch(modelURL, { headers: server.headers }))
      const body: unknown = yield* Effect.promise(() => response.json())
      const { data } = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Array(Model.Info) }))(body)
      if (!data.some((model) => model.providerID === provider.id && model.id === "gateway/new"))
        return yield* Effect.fail("Custom provider edits have not reloaded")
    }).pipe(Effect.retry({ times: 20, schedule: Schedule.spaced("50 millis") }))
    yield* generate()
    expect(requests.at(-1)).toEqual({
      path: "/v2/chat/completions",
      authorization: "Bearer replacement-key",
      model: "gateway/chat",
    })
    expect((yield* update({ ...changed, apiKey: "key-only-rotation" })).status).toBe(204)
    yield* generate()
    expect(requests.at(-1)?.authorization).toBe("Bearer key-only-rotation")

    expect((yield* update({ ...changed, protocol: "responses" })).status).toBe(204)
    expect((yield* profiles())[0]).toMatchObject({ id: provider.id, protocol: "responses", hasAPIKey: true })
    expect(yield* probe({ baseURL: alternate, action: "test", modelID: "gateway/chat" })).toEqual({
      type: "test",
      text: "Ready",
    })
    expect(requests.at(-1)).toMatchObject({ path: "/v2/responses", authorization: "Bearer key-only-rotation" })
    yield* generate()
    expect(requests.at(-1)).toMatchObject({ path: "/v2/responses", authorization: "Bearer key-only-rotation" })

    const testSaved = (modelID: string, id = provider.id) =>
      Effect.promise(async () => {
        const response = await fetch(new URL("/api/experimental/config/custom-provider/test-saved", server.base), {
          method: "POST",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({ id, modelID }),
        })
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(Config.CustomProviderProbeResult)(await response.json())
      })
    const requestCount = requests.length
    expect(yield* testSaved("gateway/chat", "custom-api-ffff")).toEqual({ type: "error", reason: "notFound" })
    expect(yield* testSaved("gateway/unsaved")).toEqual({ type: "error", reason: "notFound" })
    expect(requests).toHaveLength(requestCount)
    expect(yield* testSaved("gateway/chat")).toEqual({ type: "test", text: "Ready" })
    expect(requests.at(-1)).toEqual({
      path: "/v2/responses",
      model: "gateway/chat",
      authorization: "Bearer key-only-rotation",
    })
    const forbidden = yield* testSaved("gateway/new")
    expect(forbidden).toMatchObject({ type: "error", reason: "forbidden", status: 403 })
    expect(JSON.stringify(forbidden)).not.toContain("key-only-rotation")
    expect(requests.slice(requestCount).map(({ model }) => model)).toEqual(["gateway/chat", "gateway/new"])
  }),
)

it.live("discovers and tests custom provider models without saving anything", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-custom-provider-probe-")))
    const requests: Array<{ path: string; method: string; authorization: string | null; body?: unknown }> = []
    const gateway = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const path = new URL(request.url).pathname
            const authorization = request.headers.get("authorization")
            const body: unknown = request.method === "POST" ? await request.json() : undefined
            requests.push({ path, method: request.method, authorization, body })
            if (path === "/manual/models") return new Response(null, { status: 404 })
            if (authorization !== "Bearer sample-key") return new Response(null, { status: 401 })
            if (path === "/v1/models")
              return Response.json({ data: [{ id: "gateway/chat" }, { id: "gateway/chat" }, { id: "gateway/code" }] })
            if (!isRecord(body) || body.stream !== true || "max_tokens" in body)
              return Response.json({ error: { message: "This route requires streaming" } }, { status: 400 })
            if (body.model === "gateway/rejected")
              return Response.json({ error: { message: "Model is unavailable for sample-key" } }, { status: 400 })
            if (body.model === "gateway/forbidden")
              return Response.json({ error: { message: "Only approved coding clients are allowed." } }, { status: 403 })
            const responses = path === "/v1/responses"
            const first = responses
              ? { type: "response.output_text.delta", delta: "O" }
              : { choices: [{ delta: { content: "O" } }] }
            const second = responses
              ? { type: "response.output_text.delta", delta: "K" }
              : { choices: [{ delta: { content: "K" } }] }
            return new Response(
              "data: " + JSON.stringify(first) + "\n\ndata: " + JSON.stringify(second) + "\n\ndata: [DONE]\n\n",
              {
                headers: { "content-type": "text/event-stream" },
              },
            )
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const server = yield* startServer(tmp.path)
    const probeURL = new URL("/api/experimental/config/custom-provider/probe", server.base)
    const baseURL = new URL("/v1/chat/completions/", gateway.url).href
    const probe = (input: Partial<Config.CustomProviderProbe>) =>
      Effect.promise(async () => {
        const response = await fetch(probeURL, {
          method: "POST",
          headers: { ...server.headers, "content-type": "application/json" },
          body: JSON.stringify({ id: "custom-api-4321", baseURL, apiKey: "sample-key", action: "models", ...input }),
        })
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(Config.CustomProviderProbeResult)(await response.json())
      })

    expect(yield* probe({})).toEqual({ type: "models", models: ["gateway/chat", "gateway/code"] })
    expect(yield* probe({ action: "test", modelID: "gateway/code" })).toEqual({ type: "test", text: "OK" })
    expect(
      yield* probe({
        action: "test",
        modelID: "gateway/code",
        protocol: "responses",
        baseURL: new URL("/v1/responses/", gateway.url).href,
      }),
    ).toEqual({
      type: "test",
      text: "OK",
    })
    expect(yield* probe({ apiKey: "incorrect" })).toEqual({ type: "error", reason: "authentication", status: 401 })
    expect(yield* probe({ action: "test", modelID: "gateway/forbidden" })).toEqual({
      type: "error",
      reason: "forbidden",
      status: 403,
      detail: "Only approved coding clients are allowed.",
    })
    expect(yield* probe({ action: "test", modelID: "gateway/rejected" })).toEqual({
      type: "error",
      reason: "http",
      status: 400,
      detail: "Model is unavailable for ••••",
    })
    expect(yield* probe({ baseURL: new URL("/manual", gateway.url).href })).toEqual({
      type: "error",
      reason: "notFound",
      status: 404,
    })
    expect(requests.slice(0, 3)).toEqual([
      { path: "/v1/models", method: "GET", authorization: "Bearer sample-key" },
      {
        path: "/v1/chat/completions",
        method: "POST",
        authorization: "Bearer sample-key",
        body: {
          model: "gateway/code",
          messages: [{ role: "user", content: "Reply with OK." }],
          stream: true,
        },
      },
      {
        path: "/v1/responses",
        method: "POST",
        authorization: "Bearer sample-key",
        body: {
          model: "gateway/code",
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Reply with OK." }] }],
          stream: true,
          store: false,
        },
      },
    ])

    expect(yield* Effect.promise(() => Bun.file(path.join(tmp.path, "opencode.jsonc")).exists())).toBe(false)
    const profiles = yield* Effect.promise(() =>
      fetch(new URL("/api/experimental/config/custom-provider", server.base), { headers: server.headers }),
    )
    expect(profiles.status).toBe(200)
    expect(yield* Effect.promise(() => profiles.json())).toEqual([])
    const credentials: unknown = yield* Effect.promise(() =>
      fetch(new URL("/api/credential", server.base), { headers: server.headers }).then((response) => response.json()),
    )
    expect(credentials).toEqual({ data: [] })
  }),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
