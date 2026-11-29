import { chromium, expect, type Browser } from "@playwright/test"
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { randomBytes } from "node:crypto"
import { closeSync, openSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, delimiter, join, resolve } from "node:path"
import { checkRestartedHistory, runRemoteVerification, runVerificationFlows } from "./verification-flows"
import { runChangeGraphSmoke } from "./change-graph"

const root = resolve(import.meta.dirname, "../../..")

// The runner itself connects to the local API and Chromium as well as its child processes.
const noProxy = [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1", "localhost", "::1"].filter(Boolean).join(",")

process.env.NO_PROXY = noProxy

process.env.no_proxy = noProxy

const scratch = join(root, "tmp")

await mkdir(scratch, { recursive: true })

await pruneOldArtifacts(scratch, 3)

const profile = await mkdtemp(join(scratch, "desktop-verify-"))

const desktopRoot = join(profile, "desktop-profile")

const remoteRoot = join(profile, "remote-profile")

const localServiceFile = join(desktopRoot, "desktop", "opencode", "service-local.json")

const readyTimeout = 120_000

const version = "2.0.0-local-" + Date.now()

const remotePassword = randomBytes(24).toString("base64url")

const environment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(?:(?:OPENCODE|VITE_OPENCODE|OTEL|SENTRY)_|PATH$|NO_PROXY$)/i.test(key)),
)

console.log("Desktop verification artifacts: " + profile)

let desktop: ReturnType<typeof Bun.spawn> | undefined

let remote: ReturnType<typeof Bun.spawn> | undefined

let browser: Browser | undefined

async function run() {
  const localEnv = await isolatedEnvironment(desktopRoot)
  // Onboarding opens and selects a draft asynchronously. Preseed its completion
  // only in the fresh test profile, as the desktop startup benchmark does.
  await mkdir(join(desktopRoot, "desktop"), { recursive: true })
  await writeFile(join(desktopRoot, "desktop", "opencode.settings"), JSON.stringify({ firstLaunchOnboardingComplete: true }))
  await writeFile(join(desktopRoot, "desktop", "opencode.global.dat"), JSON.stringify({ language: '{"locale":"en"}' }))

  const fixture = await makeFixture(localEnv)

  if (process.argv.includes("--change-graph")) {
    const { page, localAPI } = await launchDesktop(localEnv)

    try {
      await runChangeGraphSmoke(page, localAPI, fixture, localEnv, profile)
    } catch (error) {
      const snapshot = await page.locator("body").ariaSnapshot({ timeout: 3_000 }).catch(() => "")

      if (snapshot) await writeFile(join(profile, "renderer.txt"), redact(snapshot))
      throw error
    }

    return
  }

  const remoteEnv = await isolatedEnvironment(remoteRoot)

  const remoteProcess = start(
    [
      process.execPath,
      "--cwd",
      join(root, "packages", "cli"),
      "--define=OPENCODE_VERSION=process.env.OPENCODE_VERSION",
      "src/index.ts",
      "serve",
      "--stdio",
      "--hostname",
      "127.0.0.1",
      "--port",
      "0",
    ],
    { ...remoteEnv, OPENCODE_PASSWORD: remotePassword },
    join(profile, "remote.log"),
    "remote",
  )

  remote = remoteProcess
  const [first, remoteUrl] = await Promise.all([launchDesktop(localEnv), remoteAddress(remoteProcess)])

  const remoteAPI = OpenCode.make({
    baseUrl: remoteUrl,
    headers: { authorization: "Basic " + Buffer.from("opencode:" + remotePassword).toString("base64") },
  })

  let current = first

  try {
    const reports = await runVerificationFlows(first.page, fixture, first.localAPI)
    await closeBrowser()
    await stopDesktop()
    current = await launchDesktop(localEnv, first.debuggerID)
    await checkRestartedHistory(current.page, fixture, reports, current.localAPI)
    await runRemoteVerification(current.page, fixture, remoteAPI, { url: remoteUrl, password: remotePassword })
    console.log("Desktop verification regression passed.")
  } catch (error) {
    const snapshot = await current.page.locator("body").ariaSnapshot({ timeout: 3_000 }).catch(() => "")

    if (snapshot) await writeFile(join(profile, "renderer.txt"), redact(snapshot, current.local.auth?.password))
    throw error
  }
}

try {
  await run()
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
} finally {
  await closeBrowser()

  const cleanup = await Promise.allSettled([stopDesktop(), stopRemote()])

  for (const result of cleanup) {
    if (result.status === "rejected") {
      console.error("Could not stop an isolated smoke-test process: " + redact(String(result.reason)))
      process.exitCode = 1
    }
  }
}

async function launchDesktop(localEnv: Record<string, string>, previousDebugger?: string) {
  const child = start(
    [process.execPath, "run", "dev:desktop", "--build-server"],
    {
      ...localEnv,
      OPENCODE_DESKTOP_TEST_ROOT: desktopRoot,
      OPENCODE_DESKTOP_ISOLATED_SERVER: "1",
      OPENCODE_DESKTOP_REUSE_SERVER: "0",
      OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: "0",
      OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
    },
    join(profile, previousDebugger ? "desktop-restart.log" : "desktop.log"),
    "desktop",
  )

  desktop = child

  const [local, debuggerEndpoint] = await Promise.all([
    waitFor("desktop service", child, () => Service.discover({ file: localServiceFile })),
    waitFor("Electron debugger", child, async () => {
      const raw = await readFile(join(desktopRoot, "session", "DevToolsActivePort"), "utf8").catch(() => "")
      const [port, id] = raw.trim().split(/\r?\n/)

      if (Number(port) > 0 && id && id !== previousDebugger) return { url: "http://127.0.0.1:" + port, id }
    }),
  ])

  const instance = await chromium.connectOverCDP(debuggerEndpoint.url, { noDefaults: true, timeout: readyTimeout })
  browser = instance

  const page = await waitFor("Electron renderer", child, async () =>
    instance.contexts().flatMap((context) => context.pages()).find((candidate) => /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//.test(candidate.url())),
  )

  page.setDefaultTimeout(25_000)
  console.log("Connected to isolated Electron dev instance " + debuggerEndpoint.id)

  return { page, local, localAPI: OpenCode.make({ baseUrl: local.url, headers: Service.headers(local) }), debuggerID: debuggerEndpoint.id }
}

async function closeBrowser() {
  if (!browser?.isConnected()) return

  try {
    const cdp = await browser.newBrowserCDPSession()
    await cdp.send("Browser.close")
  } catch {
    // Electron can close the debugging connection before acknowledging its own exit.
  }

  await browser.close().catch(() => undefined)
}

function redact(message: string, localPassword?: string) {
  message = message.replaceAll(remotePassword, "[redacted]")

  return localPassword ? message.replaceAll(localPassword, "[redacted]") : message
}

async function pruneOldArtifacts(dir: string, keep: number) {
  const entries = (await readdir(dir)).filter((name) => name.startsWith("desktop-verify-"))

  if (entries.length <= keep) return

  const dated = await Promise.all(
    entries.map(async (name) => {
      const target = join(dir, name)
      const info = await stat(target).catch(() => undefined)

      return { target, mtime: info?.mtimeMs ?? 0 }
    }),
  )

  dated.sort((a, b) => b.mtime - a.mtime)
  await Promise.all(dated.slice(keep).map(({ target }) => rm(target, { recursive: true, force: true }).catch(() => undefined)))
}

async function isolatedEnvironment(target: string) {
  const dirs = {
    OPENCODE_CONFIG_DIR: join(target, "config"),
    OPENCODE_TEST_HOME: join(target, "home"),
    XDG_STATE_HOME: join(target, "state"),
    XDG_DATA_HOME: join(target, "data"),
    XDG_CACHE_HOME: join(target, "cache"),
    XDG_CONFIG_HOME: join(target, "xdg-config"),
    TEMP: join(target, "temp"),
    TMP: join(target, "temp"),
    TMPDIR: join(target, "temp"),
    NODE_COMPILE_CACHE: join(target, "node-cache"),
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(scratch, "cache", "desktop-verification-transpiler"),
    BUN_INSTALL_CACHE_DIR: join(scratch, "cache", "bun"),
    electron_config_cache: join(scratch, "cache", "electron"),
  }

  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })))
  const portableNode = join(scratch, "tools", "node", "node-v24.18.0-win-x64")

  return {
    ...environment,
    ...dirs,
    PATH: [dirname(process.execPath), portableNode, process.env.PATH].filter(Boolean).join(delimiter),
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
    OPENCODE_VERSION: version,
    OPENCODE_CHANNEL: "local",
    OPENCODE_DB: join(target, "data", "opencode.sqlite"),
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DESKTOP_SKIP_WEB_UI: "1",
    OPENCODE_TEST_ONBOARDING: "0",
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  }
}

async function makeFixture(env: Record<string, string>) {
  const primary = join(profile, "fixture", "primary")
  const secondary = join(profile, "fixture", "secondary")
  const relativeCwd = "packages/example"
  const manifestCommand = "git rev-parse --show-prefix"
  const manifestName = "QA Git CWD"

  await Promise.all([mkdir(join(primary, ".opencode"), { recursive: true }), mkdir(join(primary, relativeCwd), { recursive: true })])
  await writeFile(join(primary, relativeCwd, "README.md"), "Verification fixture\n")
  await writeFile(
    join(primary, ".opencode", "verification.json"),
    JSON.stringify({ version: 1, tasks: [{ id: "git-cwd", name: manifestName, command: manifestCommand, cwd: relativeCwd }] }),
  )

  await writeFile(join(primary, "verify-readme.cjs"), [
    'const ready = require("node:fs").readFileSync("packages/example/README.md", "utf8").includes("ready for delivery")',
    'console.log(ready ? "QA_REPORT_REPAIRED" : "QA_REPORT_MISSING_README")',
    'process.exitCode = ready ? 0 : 1',
  ].join("\n"))

  const git = (...args: string[]) => {
    const result = Bun.spawnSync({
      cmd: ["git", "-c", "core.hooksPath=" + env.OPENCODE_TEST_HOME, ...args],
      cwd: primary,
      env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(env.OPENCODE_TEST_HOME, "gitconfig") },
    })

    if (result.exitCode !== 0) throw new Error("git " + args[0] + " failed: " + result.stderr.toString())
  }

  git("init", "-b", "main")
  git("add", ".")
  git("-c", "user.email=desktop-verification@localhost", "-c", "user.name=Desktop Verification", "commit", "-m", "Seed verification fixture")
  git("worktree", "add", "--detach", secondary)

  return { primary, secondary, relativeCwd, manifestCommand, manifestName }
}

function start(command: string[], env: Record<string, string>, log: string, mode: "desktop" | "remote") {
  const logFD = openSync(log, "a")

  try {
    return Bun.spawn(command, {
      cwd: root,
      env,
      stdin: mode === "remote" ? "pipe" : "ignore",
      stdout: mode === "remote" ? "pipe" : logFD,
      stderr: logFD,
      windowsHide: true,
    })
  } finally {
    closeSync(logFD)
  }
}

async function waitFor<T>(description: string, child: ReturnType<typeof Bun.spawn>, check: () => Promise<T | undefined>) {
  let result: T | undefined
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error(description + " exited with status " + child.exitCode)
    result = await check()

    return result !== undefined
  }, { timeout: readyTimeout, message: "Waiting for " + description }).toBe(true)

  if (result === undefined) throw new Error("Missing " + description)

  return result
}

async function remoteAddress(child: ReturnType<typeof start>) {
  if (!(child.stdout instanceof ReadableStream)) throw new Error("Remote service did not have a readiness pipe")
  let output = ""
  const lines = child.stdout.pipeThrough(new TextDecoderStream(), { signal: AbortSignal.timeout(readyTimeout) })

  for await (const chunk of lines) {
    output += chunk
    // The standalone protocol emits a JSON record when its dynamic port is bound.
    const match = output.match(/^\{"url":"(http:\/\/127\.0\.0\.1:\d+)"\}\r?$/m)

    if (match) return match[1]
  }

  throw new Error("Remote loopback server did not report a listening URL")
}

async function stopDesktop() {
  if (!desktop) return
  await Promise.race([desktop.exited, Bun.sleep(10_000)])

  if (desktop.exitCode === null) {
    if (process.platform === "win32") {
      // Only the process tree spawned above is eligible for forced cleanup.
      Bun.spawnSync(["taskkill.exe", "/pid", String(desktop.pid), "/t", "/f"], { stdout: "ignore", stderr: "ignore" })
    } else desktop.kill()
  }

  await Service.stop({ file: localServiceFile })
}

async function stopRemote() {
  if (!remote || remote.exitCode !== null) return

  if (remote.stdin instanceof Object) await remote.stdin.end()
  await Promise.race([remote.exited, Bun.sleep(7_500)])

  if (remote.exitCode === null) remote.kill()
}
