import { InvalidRequestError } from "@opencode/protocol/errors"
import { Config } from "@opencode/schema/config"
import { openAICompatibleBaseURL } from "@opencode/util/openai-compatible-url"
import { Effect, Option, Schema } from "effect"
import { makeParser } from "effect/encoding/Sse"

const ModelList = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) })
const Completion = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      delta: Schema.optional(Schema.Struct({ content: Schema.optional(Schema.NullOr(Schema.String)) })),
      message: Schema.optional(Schema.Struct({ content: Schema.optional(Schema.NullOr(Schema.String)) })),
    }),
  ),
})
const ResponseOutput = Schema.Struct({
  output: Schema.Array(
    Schema.Struct({
      content: Schema.optional(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            text: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
})
const ResponseEvent = Schema.Struct({
  type: Schema.String,
  delta: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  response: Schema.optional(Schema.Unknown),
})
const ErrorMessage = Schema.Struct({
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Union([Schema.String, Schema.Struct({ message: Schema.optional(Schema.String) })])),
  response: Schema.optional(
    Schema.Struct({
      error: Schema.optional(Schema.NullOr(Schema.Struct({ message: Schema.optional(Schema.String) }))),
    }),
  ),
})
const parseJSON = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
type ProbeFailure = Extract<Config.CustomProviderProbeResult, { type: "error" }>

export function validateBaseURL(value: string) {
  const baseURL = openAICompatibleBaseURL(value)
  if (baseURL) return Effect.succeed(baseURL)
  return Effect.fail(
    new InvalidRequestError({
      field: "baseURL",
      message: "Enter an HTTP or HTTPS base URL without credentials, a query, or a fragment.",
    }),
  )
}

export function validModelID(id: string | undefined): id is string {
  return !!id && !/\s/u.test(id) && !["__proto__", "constructor", "prototype"].includes(id)
}

export async function probeCustomProvider(
  probe: Config.CustomProviderProbe,
  baseURL: string,
  signal: AbortSignal,
): Promise<Config.CustomProviderProbeResult> {
  const responses = probe.protocol === "responses"
  const url = baseURL + (probe.action === "models" ? "/models" : responses ? "/responses" : "/chat/completions")
  const timeout = AbortSignal.timeout(15_000)
  const prompt = "Reply with OK."
  const body =
    probe.action === "test"
      ? JSON.stringify(
          responses
            ? {
                model: probe.modelID,
                input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
                stream: true,
                store: false,
              }
            : { model: probe.modelID, messages: [{ role: "user", content: prompt }], stream: true },
        )
      : undefined

  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        accept: body ? "text/event-stream, application/json" : "application/json",
        ...(probe.apiKey ? { authorization: `Bearer ${probe.apiKey}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.any([signal, timeout]),
    })
    if (!response.ok) {
      const status = response.status
      const reason = probeStatus(status)
      const payload = await readJSON(response, 16 * 1024).catch(() => undefined)
      return { type: "error", reason, status, detail: safeProbeText(errorMessage(payload), probe.apiKey) }
    }
    if (probe.action === "test" && response.headers.get("content-type")?.includes("text/event-stream")) {
      return await readStream(response, responses, probe.apiKey)
    }
    const json = await readJSON(response, 2 * 1024 * 1024)
    if (probe.action === "models") {
      const result = Schema.decodeUnknownOption(ModelList)(json)
      if (Option.isNone(result))
        return { type: "error", reason: "response", detail: safeProbeText(errorMessage(json), probe.apiKey) }
      return { type: "models", models: [...new Set(result.value.data.map((model) => model.id).filter(validModelID))] }
    }
    const text = safeProbeText(replyText(json, responses), probe.apiKey)
    if (text) return { type: "test", text }
    return { type: "error", reason: "response", detail: safeProbeText(errorMessage(json), probe.apiKey) }
  } catch {
    return { type: "error", reason: timeout.aborted ? "timeout" : "network" }
  }
}

function errorMessage(value: unknown) {
  const data = Option.getOrUndefined(Schema.decodeUnknownOption(ErrorMessage)(value))
  return (
    (typeof data?.error === "string" ? data.error : data?.error?.message) ??
    data?.response?.error?.message ??
    data?.message
  )
}

export function probeStatus(status?: number): ProbeFailure["reason"] {
  if (status === 401) return "authentication"
  if (status === 403) return "forbidden"
  if (status === 404) return "notFound"
  if (status === 429) return "rateLimit"
  return "http"
}

export function safeProbeText(value: string | undefined, key?: string) {
  if (!value) return
  return (
    (key ? value.replaceAll(key, "••••") : value)
      .replace(/\bBearer\s+[^\s"',;]+/giu, "Bearer ••••")
      .replace(/\bsk-[a-z\d_-]{8,}/giu, "••••")
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, " ")
      .trim()
      .slice(0, 500) || undefined
  )
}

function replyText(value: unknown, responses: boolean, event?: typeof ResponseEvent.Type): string | undefined {
  if (!responses) {
    const choice = Option.getOrUndefined(Schema.decodeUnknownOption(Completion)(value))?.choices[0]
    return choice?.delta?.content ?? choice?.message?.content ?? undefined
  }
  if (event?.type === "response.output_text.delta") return event.delta
  if (event?.type === "response.output_text.done") return event.text
  if (event?.type === "response.completed") value = event.response
  const output = Option.getOrUndefined(Schema.decodeUnknownOption(ResponseOutput)(value))?.output
  return output
    ?.flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("")
}

async function readStream(
  response: Response,
  responses: boolean,
  key?: string,
): Promise<Config.CustomProviderProbeResult> {
  const state: { text: string; done: boolean; failure?: ProbeFailure } = { text: "", done: false }
  const parser = makeParser((event) => {
    if (event._tag !== "Event" || state.done) return
    if (event.data === "[DONE]") {
      state.done = true
      return
    }
    const value = Option.getOrUndefined(parseJSON(event.data))
    const frame = responses ? Option.getOrUndefined(Schema.decodeUnknownOption(ResponseEvent)(value)) : undefined
    const detail = safeProbeText(errorMessage(value), key)
    if (
      detail ||
      event.event === "error" ||
      event.event === "response.failed" ||
      frame?.type === "response.failed" ||
      frame?.type === "error"
    ) {
      state.failure = { type: "error", reason: "response", detail }
      state.done = true
      return
    }
    const text = replyText(value, responses, frame)
    const fullResponse = frame?.type === "response.completed" || frame?.type === "response.output_text.done"
    if (text && (!fullResponse || !state.text)) state.text += text
    if (fullResponse || state.text.length >= 500) state.done = true
  })
  const reader = response.body?.getReader()
  if (!reader) return { type: "error", reason: "response" }
  const decoder = new TextDecoder()
  let size = 0
  try {
    while (!state.done) {
      const { done, value } = await reader.read()
      if (done) {
        parser.feed(decoder.decode())
        break
      }
      size += value.length
      if (size > 2 * 1024 * 1024 || parser.feed(decoder.decode(value, { stream: true }))) break
    }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const text = safeProbeText(state.text, key)
  return state.failure ?? (text ? { type: "test", text } : { type: "error", reason: "response" })
}

async function readJSON(response: Response, limit: number): Promise<unknown> {
  if (!response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => undefined)
        return
      }
      text += decoder.decode(value, { stream: true })
    }
    return Option.getOrUndefined(parseJSON(text + decoder.decode()))
  } finally {
    reader.releaseLock()
  }
}
