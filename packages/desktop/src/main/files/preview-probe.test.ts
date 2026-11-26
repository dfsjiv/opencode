import { expect, test } from "bun:test"
import { probeLocalPreview } from "./preview-probe"

test("a bound port is detected before launch and HTTP readiness rejects a warming server", async () => {
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      requests.push(path)
      if (path === "/warming") return new Response("starting", { status: 503 })
      if (path === "/redirect") return new Response(null, { status: 302, headers: { location: "/must-not-fetch" } })
      return new Response("ready")
    },
  })
  const base = "http://localhost:" + server.port
  try {
    expect(await probeLocalPreview(base + "/ready", "port")).toBe(true)
    expect(requests).toHaveLength(0)
    expect(await probeLocalPreview(base + "/warming", "http")).toBe(false)
    expect(await probeLocalPreview(base + "/ready", "http")).toBe(true)
    expect(await probeLocalPreview(base + "/redirect", "http")).toBe(true)
    expect(requests).toEqual(["/warming", "/ready", "/redirect"])
  } finally {
    await server.stop(true)
  }
  expect(await probeLocalPreview(base, "port")).toBe(false)
})

test("preview probing accepts only local HTTP addresses without credentials", async () => {
  for (const value of [
    "http://example.invalid:3000",
    "http://localhost.example.invalid:3000",
    "http://localhost@192.0.2.1:3000",
    "http://user:secret@localhost:3000",
    "file:///example",
    "http://localhost:0",
  ]) {
    expect(await probeLocalPreview(value, "port")).toBe(false)
    expect(await probeLocalPreview(value, "http")).toBe(false)
  }
})
