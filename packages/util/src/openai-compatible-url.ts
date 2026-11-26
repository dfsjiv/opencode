/** Canonical base URL for an OpenAI-compatible API or a pasted generation endpoint. */
export function openAICompatibleBaseURL(value: string) {
  const url = URL.parse(value)
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    return
  return url.href.replace(/\/+$/u, "").replace(/\/(?:chat\/completions|responses)$/u, "")
}
