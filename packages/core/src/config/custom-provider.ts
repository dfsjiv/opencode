import { isDeepStrictEqual } from "node:util"
import { Config } from "@opencode/schema/config"
import { ConfigProvider } from "@opencode/schema/config/provider"
import { openAICompatibleBaseURL } from "@opencode/util/openai-compatible-url"
import { Option, Schema } from "effect"
import { applyEdits, findNodeAtLocation, getNodeValue, modify, parseTree, type ParseError } from "jsonc-parser"

const adapters = {
  chatCompletions: "@opencode/ai/providers/openai-compatible",
  responses: "@opencode/ai/providers/openai-compatible-responses",
} as const
const parseProvider = Schema.decodeUnknownOption(ConfigProvider.Info)
const validID = Schema.is(Config.CustomProviderID)
const defaultModel = { capabilities: { input: ["text"] } }

export function customProviderProfile(
  id: string,
  raw: unknown,
): Omit<Config.CustomProviderProfile, "hasAPIKey"> | undefined {
  if (!validID(id)) return
  const provider = parseProvider(raw)
  if (Option.isNone(provider)) return
  const value = provider.value
  if (value.package !== adapters.chatCompletions && value.package !== adapters.responses) return
  const baseURL = typeof value.settings?.baseURL === "string" && openAICompatibleBaseURL(value.settings.baseURL)
  if (!baseURL) return
  return {
    id,
    name: value.name?.trim() || id,
    baseURL,
    models: Object.keys(value.models ?? {}),
    ...(value.package === adapters.responses ? { protocol: "responses" as const } : {}),
  }
}

export function globalProviderDocument(path: string, text: string) {
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  const providers = root && findNodeAtLocation(root, ["providers"])
  return {
    path,
    text,
    valid: root?.type === "object" && !errors.length && (!providers || providers.type === "object"),
    definitions: new Map(
      providers?.type === "object"
        ? providers.children?.flatMap((property) => {
            const [name, value] = property.children ?? []
            return typeof name?.value === "string" && value ? [[name.value, getNodeValue(value)] as const] : []
          })
        : [],
    ),
  }
}

export function updateCustomProvider(
  document: ReturnType<typeof globalProviderDocument>,
  input: NonNullable<Config.Patch["customProvider"]>,
  baseURL: string,
) {
  if (!document.valid) throw new Error("Invalid global provider configuration")
  const target = ["providers", input.id]
  const set = (text: string, key: (string | number)[], value: unknown) =>
    applyEdits(
      text,
      modify(text, [...target, ...key], value, { formattingOptions: { tabSize: 2, insertSpaces: true } }),
    )
  const current = document.definitions.get(input.id)
  const profile = customProviderProfile(input.id, current)
  const adapter = adapters[input.protocol ?? profile?.protocol ?? "chatCompletions"]
  const definition = {
    name: input.name,
    package: adapter,
    settings: { baseURL },
    models: Object.fromEntries(input.models.map((id) => [id, defaultModel])),
  }
  if (!input.edit) {
    if (!document.definitions.has(input.id)) return set(document.text, [], definition)
    if (isDeepStrictEqual(JSON.parse(JSON.stringify(current)), definition)) return document.text
    throw new Error("A custom provider with this ID already exists")
  }

  if (!profile) throw new Error("The custom provider could not be found")
  const withName = input.name === profile.name ? document.text : set(document.text, ["name"], input.name)
  const withURL = baseURL === profile.baseURL ? withName : set(withName, ["settings", "baseURL"], baseURL)
  const retained = new Set(input.models)
  const existing = new Set(profile.models)
  const removed = profile.models.filter((id) => !retained.has(id))
  const added = [...retained].filter((id) => !existing.has(id))
  const withProtocol =
    (profile.protocol ?? "chatCompletions") === (input.protocol ?? profile.protocol ?? "chatCompletions")
      ? withURL
      : set(withURL, ["package"], adapter)
  const pruned = removed.reduce((text, id) => set(text, ["models", id], undefined), withProtocol)
  return added.reduce((text, id) => set(text, ["models", id], defaultModel), pruned)
}
