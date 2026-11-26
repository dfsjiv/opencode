import http from "node:http"
import https from "node:https"
import { connect } from "node:net"
import { localPreviewURL } from "@opencode/app/loopback"

export async function probeLocalPreview(value: string, mode: "port" | "http", signal?: AbortSignal) {
  const url = localPreviewURL(value)
  if (!url || signal?.aborted) return false
  const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(1500)]) : AbortSignal.timeout(1500)
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  // Resolve only to literal loopback addresses, even if the system overrides localhost lookup.
  const addresses = url.hostname === "localhost" ? ["127.0.0.1", "::1"] : [url.hostname.replace(/^\[|\]$/g, "")]
  const results = await Promise.all(
    addresses.map((host) => (mode === "port" ? portOpen(host, port, abort) : httpReady(url, host, port, abort))),
  )
  return results.some(Boolean)
}

function portOpen(host: string, port: number, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, signal })
    socket.once("error", () => resolve(false))
    socket.once("close", () => resolve(false))
    socket.once("connect", () => {
      resolve(true)
      socket.destroy()
    })
  })
}

function httpReady(url: URL, hostname: string, port: number, signal: AbortSignal) {
  const request = url.protocol === "https:" ? https.request : http.request
  return new Promise<boolean>((resolve) => {
    const call = request(
      {
        hostname,
        port,
        path: url.pathname + url.search,
        headers: { host: url.host },
        ...(url.protocol === "https:" && url.hostname === "localhost" ? { servername: "localhost" } : {}),
        method: "GET",
        signal,
        agent: false,
      },
      (response) => {
        const code = response.statusCode
        resolve(code !== undefined && code >= 200 && code < 400)
        response.destroy()
      },
    )
    call.once("error", () => resolve(false))
    call.end()
  })
}
