import { Effect, Option } from "effect"
import { spawn } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { brotliDecompressSync } from "node:zlib"
import { AppArchive } from "./app-archive"
import { OPENCODE_LOCAL } from "./version"

export type AssetMap = Readonly<Record<string, string | Uint8Array>>
/** Each asset's brotli-compressed bytes, when the build embedded them. */
export type BrotliMap = Readonly<Record<string, Uint8Array>>

export const load = Effect.fn("cli.app-assets.load")(function* () {
  const embedded = yield* Effect.tryPromise(() => import("virtual:opencode-app-assets")).pipe(
    Effect.map((module) => AppArchive.decode(module.default())),
    Effect.option,
  )
  if (Option.isSome(embedded) && (Object.keys(embedded.value).length > 0 || !OPENCODE_LOCAL))
    return {
      files: lazy(embedded.value, (key) => brotliDecompressSync(embedded.value[key]!)),
      brotli: embedded.value,
    }
  if (!OPENCODE_LOCAL) return yield* Effect.fail(new Error("Web UI assets are missing from the CLI build"))
  return { files: yield* sourceAssets(), brotli: undefined }
})

const sourceAssets = Effect.fnUntraced(function* () {
  const cli = process.env.OPENCODE_DESKTOP_CLI_DEV
  const app = cli ? path.resolve(cli, "../app") : path.resolve(import.meta.dirname, "../../app")
  // The desktop renderer uses Vite directly. Only a browser visiting the source server needs this build.
  if (cli && process.env.OPENCODE_DESKTOP_SKIP_WEB_UI !== "1") {
    yield* Effect.tryPromise((signal) => buildWebUi(app, signal))
  }
  const root = path.join(app, "dist")
  const files = yield* Effect.tryPromise(() => readdir(root, { recursive: true, withFileTypes: true }))
  const assets: Record<string, string> = Object.create(null)
  for (const file of files) {
    if (file.isDirectory() || file.name.endsWith(".map")) continue
    const target = path.join(file.parentPath, file.name)
    if (file.isSymbolicLink() && !statSync(target).isFile()) continue
    assets[path.relative(root, target).split(path.sep).join("/")] = target
  }
  if (!assets["index.html"]) return yield* Effect.fail(new Error("Web UI assets are missing index.html"))
  return lazy(assets, (key) => readFileSync(assets[key]!))
})

function buildWebUi(cwd: string, signal: AbortSignal) {
  const uploadMaps = process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT
  return new Promise<void>((resolve, reject) => {
    const build = spawn("bun", ["run", "build", ...(uploadMaps ? [] : ["--sourcemap", "false"])], {
      cwd,
      env: { ...process.env, VITE_OPENCODE_SERVER_MODE: "origin" },
      signal,
      stdio: ["ignore", "ignore", "inherit"],
      windowsHide: true,
    })
    build.once("error", reject)
    build.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`Pairing web UI build exited with code ${code}`)),
    )
  })
}

function lazy(assets: Readonly<Record<string, unknown>>, load: (key: string) => Buffer): AssetMap {
  // Immutable browser caching makes retaining decompressed copies in the server unnecessary.
  return new Proxy(
    {},
    {
      get: (_, key) => {
        if (typeof key !== "string" || assets[key] === undefined) return
        const body = load(key)
        return isText(key) ? body.toString("utf8") : body
      },
    },
  )
}

function isText(file: string) {
  return file === "_headers" || /\.(?:css|html|js|json|svg|txt|webmanifest|xml)$/.test(file)
}
