import { $ } from "bun"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from "node:fs"
import { homedir, hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { sourceServiceVersion } from "./dev-service-version"
import { prepareDevElectron } from "./dev-electron"
import { downloadCliToResources, resolveChannel, windowsify } from "./utils"

type ServerSource = { type: "build" } | { type: "download"; version: string }

type DevOptions = { server: ServerSource; electron: string[] }

async function main() {
  process.env.OPENCODE_CHANNEL = "local"
  process.env.OPENCODE_DISABLE_CHANNEL_DB = "0"
  const options = selectOptions()
  const profile = process.env.OPENCODE_DESKTOP_TEST_ROOT
  process.env.OPENCODE_VERSION ??=
    profile && options.server.type === "build"
      ? await sourceServiceVersion(join(import.meta.dirname, "../../.."), profile)
      : `2.0.0-local-${Date.now()}`

  if (options.server.type === "build") process.env.OPENCODE_DESKTOP_SERVER_CHANNEL = "local"
  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER ??= "1"
  await cloneLockedDevProfile()
  await prepareDesktop()
  await prepareDevServer(options.server)
  await startDesktop(options.electron)
}

async function prepareDesktop() {
  const channel = resolveChannel()
  const stamp = join("resources", "icons", ".channel")
  const iconsReady =
    existsSync(stamp) &&
    readFileSync(stamp, "utf8").trim() === channel &&
    ["icon.ico", "icon.png", "dock.png"].every((name) => existsSync(join("resources", "icons", name)))

  const tasks = [$`bun run install-electron`]

  if (!iconsReady) tasks.push($`bun ./script/copy-icons.ts ${channel}`)
  await Promise.all(tasks)

  if (process.platform === "darwin") process.env.ELECTRON_EXEC_PATH = await prepareDevElectron()
}

function selectOptions(): DevOptions {
  const args = process.argv.slice(2)
  const build = args.indexOf("--build-server")
  const download = args.indexOf("--download-server")

  if (build >= 0 && download >= 0) {
    throw new Error("--build-server and --download-server cannot be used together")
  }

  if (download >= 0 && !args[download + 1]) throw new Error("--download-server requires a version")
  const consumed = new Set([build, download, download >= 0 ? download + 1 : -1])

  return {
    server: download >= 0 ? { type: "download", version: args[download + 1] } : { type: "build" },
    electron: args.filter((_, index) => !consumed.has(index)),
  }
}

async function prepareDevServer(source: ServerSource) {
  if (process.env.OPENCODE_DESKTOP_REUSE_SERVER !== "1") return prepareServer(source)

  if (source.type === "download") {
    return downloadCliToResources(source.version, windowsify("resources/opencode-cli-dev"))
  }

  process.env.OPENCODE_DESKTOP_CLI_DEV = join(import.meta.dirname, "../../cli")
}

async function prepareServer(source: ServerSource) {
  if (source.type === "download")
    return downloadCliToResources(source.version, windowsify("resources/opencode-cli-dev"))

  process.env.OPENCODE_DESKTOP_CLI_DEV = join(import.meta.dirname, "../../cli")

  if (process.platform !== "win32") return
  process.env.OPENCODE_DESKTOP_WSL_CLI_BUILD = join(import.meta.dirname, "../../cli/script/build.ts")
  process.env.OPENCODE_DESKTOP_WSL_CLI_OUTPUT = join(import.meta.dirname, "../resources/opencode-cli-wsl")
}

function defaultDevUserData() {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "ai.opencode.desktop.dev")
  }

  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "ai.opencode.desktop.dev")
  }

  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "ai.opencode.desktop.dev")
}

function isPidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false

  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

function isProfileLocked(userData: string) {
  if (process.platform === "win32") {
    const lockfile = join(userData, "lockfile")

    if (!existsSync(lockfile)) return false

    try {
      const fd = openSync(lockfile, "r+")
      closeSync(fd)

      return false
    } catch {
      return true
    }
  }

  // On macOS and Linux, Chromium's SingletonLock is a dangling symlink targeting `<hostname>-<pid>`.
  const singleton = join(userData, "SingletonLock")
  let target: string

  try {
    target = readlinkSync(singleton)
  } catch {
    return false
  }

  const dash = target.lastIndexOf("-")

  if (dash <= 0) return true
  const lockHost = target.slice(0, dash)
  const pid = Number(target.slice(dash + 1))

  if (lockHost && lockHost !== hostname()) return true

  return isPidAlive(pid)
}

async function hasLiveRegisteredService(serviceFile: string) {
  if (!existsSync(serviceFile)) return false

  try {
    const { Option, Schema } = await import("effect")
    const registeredService = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number }))
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(registeredService)(readFileSync(serviceFile, "utf8")))

    return decoded ? isPidAlive(decoded.pid) : false
  } catch {
    return false
  }
}

// When OpenCode Dev is already running, snapshot only its small desktop profile (`drafts.sqlite` + window state)
// into a per-worktree temp userData dir while sharing the main OpenCode database (`~/.local/share/opencode`) in place.
async function cloneLockedDevProfile() {
  if (process.env.OPENCODE_DESKTOP_USER_DATA || process.env.OPENCODE_DESKTOP_TEST_ROOT) return
  const sourceDir = defaultDevUserData()

  if (!isProfileLocked(sourceDir)) return
  const slug = createHash("sha1").update(import.meta.dirname).digest("hex").slice(0, 8)
  const cloneDir = join(tmpdir(), `opencode-desktop-dev-${slug}`)
  mkdirSync(cloneDir, { recursive: true })

  const sourceDb = join(sourceDir, "drafts.sqlite")
  const cloneDb = join(cloneDir, "drafts.sqlite")

  if (existsSync(sourceDb)) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${cloneDb}${suffix}`, { force: true })
    const db = new Database(sourceDb, { readonly: true })
    db.exec(`VACUUM INTO ${JSON.stringify(cloneDb.replaceAll("\\", "/"))}`)
    db.close()
  }

  for (const entry of readdirSync(sourceDir)) {
    if (
      entry === "opencode.settings" ||
      entry === "Local State" ||
      entry === "Preferences" ||
      entry.startsWith("window-state-")
    ) {
      copyFileSync(join(sourceDir, entry), join(cloneDir, entry))
    }
  }

  const isolatedServiceFile = join(sourceDir, "opencode", "service-local.json")

  if (await hasLiveRegisteredService(isolatedServiceFile)) {
    process.env.XDG_STATE_HOME = sourceDir
    process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE = isolatedServiceFile
  }

  process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir
  process.env.OPENCODE_DESKTOP_REUSE_SERVER = "1"
  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER = "0"
  process.env.OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT ??= "0"
  console.log(`OpenCode Dev is already running; cloned UI state into ${cloneDir} and reusing live background server`)
}

async function startDesktop(args: string[]) {
  // Bun's implicit spawn environment omits values set during preparation.
  process.exitCode = await Bun.spawn(
    ["node", fileURLToPath(new URL("../bin/electron-vite.js", import.meta.resolve("electron-vite"))), "dev", ...args],
    { env: process.env, stdio: ["inherit", "inherit", "inherit"] },
  ).exited
}

await main()
