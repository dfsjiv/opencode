/**
 * A loopback http(s) URL's origin with `localhost`, `127.0.0.1` and `[::1]` read as one host, so two names for the
 * same port compare equal; undefined for any other URL.
 */
export function loopbackOrigin(url: string) {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)

  if (!loopbackHost(parsed.hostname)) return

  return `${parsed.protocol}//127.0.0.1:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}`
}

/**
 * Whether a server URL is the app's own server under any loopback name: the one rule the window (whether a server is
 * local) and the desktop's main process (whether its pages share the browser profile) both use.
 */
export function sameLoopbackServer(url: string, own: string | undefined) {
  const origin = loopbackOrigin(url)

  return !!origin && !!own && origin === loopbackOrigin(own)
}

function loopbackHost(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
}

/** Parses an HTTP preview URL addressed to this machine, without URL credentials. */
export function localPreviewURL(value: string) {
  const url = URL.parse(value)
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    !loopbackHost(url.hostname) ||
    url.username ||
    url.password ||
    url.port === "0"
  )
    return
  return url
}
