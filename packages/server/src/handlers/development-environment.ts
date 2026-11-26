import path from "node:path"
import { Location } from "@opencode/core/location"
import { ShellSelect } from "@opencode/core/shell/select"
import { which } from "@opencode/core/util/which"
import type { DevelopmentEnvironment } from "@opencode/schema/config/development-environment"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Option, Schema } from "effect"

const lockfiles = {
  bun: ["bun.lock", "bun.lockb"],
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
} as const
const pythonFiles = ["pyproject.toml", "requirements.txt", "Pipfile", "uv.lock", ".python-version"]
const instructionFiles = ["AGENTS.md", "CLAUDE.md"]
const paths = {
  node: ["node"],
  bun: ["bun"],
  npm: ["npm"],
  pnpm: ["pnpm"],
  yarn: ["yarn"],
  git: ["git"],
  python: ["python3", "python", "py"],
}
const dictionary = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const Manifest = Schema.Struct({
  packageManager: Schema.optional(Schema.Unknown),
  engines: Schema.optional(Schema.Unknown),
  scripts: Schema.optional(Schema.Unknown),
})
const manifestFromJson = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest))
type Folder = {
  path: string
  files: Set<string>
  manifest?: typeof Manifest.Type
}

export const inspectDevelopmentEnvironment = Effect.fn("DevelopmentEnvironment.inspect")(function* (
  fs: FSUtil.Interface,
) {
  const location = yield* Location.Service
  const shells = yield* ShellSelect.Service
  const directory = location.directory
  const root = FSUtil.contains(location.project.directory, directory) ? location.project.directory : directory
  const rootPath = yield* fs.resolve(root)

  const files = (folder: string) =>
    fs.readDirectory(folder).pipe(
      Effect.map((names) => new Set(names)),
      Effect.orElseSucceed(() => new Set<string>()),
    )

  // Follow safe in-worktree links, then read a bounded manifest or a small version file.
  const read = (folder: string, name: string, limit: number) =>
    Effect.gen(function* () {
      const file = yield* fs.realPath(path.join(folder, name))
      if (!FSUtil.contains(rootPath, file)) return
      const info = yield* fs.stat(file)
      if (info.type !== "File" || info.size > limit) return
      const text = yield* fs.readFileString(file)
      return text.length <= limit ? text.replace(/^\uFEFF/u, "") : undefined
    }).pipe(Effect.orElseSucceed(() => undefined))

  const directories = yield* fs
    .up({ targets: ["."], start: directory, stop: root })
    .pipe(Effect.orElseSucceed(() => [directory]))
  const folders = yield* Effect.forEach(
    directories,
    Effect.fnUntraced(function* (folder) {
      const found = yield* files(folder)
      const manifest = found.has("package.json") ? yield* read(folder, "package.json", 512 * 1024) : undefined
      return {
        path: folder,
        files: found,
        manifest: manifest === undefined ? undefined : Option.getOrUndefined(manifestFromJson(manifest)),
      }
    }),
  )
  // The first folder is the execution directory; parent manifests only provide environment settings.
  const current = folders[0]
  const source = (folder: string, filename: string) =>
    path.relative(directory, path.join(folder, filename)).replaceAll("\\", "/")
  const javascript = !!current?.files.has("package.json")
  const python = folders.some((folder) => pythonFiles.some((name) => folder.files.has(name)))
  const manager = pickManager(folders, source, !!current?.manifest)
  const tools = Object.entries(paths).map(([name, candidates]) => ({
    name,
    available: candidates.some((tool) => Boolean(which(tool))),
  }))
  const shell = yield* shells.resolve({ priority: "config" })
  const platform = process.platform

  const requirements = yield* Effect.forEach(
    ["node", "bun", "python"],
    Effect.fnUntraced(function* (name) {
      for (const folder of folders) {
        const engines = Option.getOrUndefined(dictionary(folder.manifest?.engines))
        const requirement = cleanVersion(engines?.[name])
        if (requirement)
          return { name, version: requirement, source: source(folder.path, "package.json") + "#engines." + name }
        for (const filename of name === "node" ? [".node-version", ".nvmrc"] : [`.${name}-version`]) {
          if (!folder.files.has(filename)) continue
          const version = cleanVersion(yield* read(folder.path, filename, 256))
          if (version) return { name, version, source: source(folder.path, filename) }
        }
      }
    }),
  )

  return {
    directory,
    platform: platform === "win32" || platform === "darwin" || platform === "linux" ? platform : "other",
    shell: path.basename(shell),
    tools,
    stacks: [...(javascript ? (["javascript"] as const) : []), ...(python ? (["python"] as const) : [])],
    manifest: current?.manifest ? "ready" : javascript ? "unreadable" : "absent",
    ...manager,
    requirements: requirements.filter((value) => value !== undefined),
    instructions: folders.flatMap((folder) =>
      instructionFiles.filter((name) => folder.files.has(name)).map((name) => source(folder.path, name)),
    ),
    commands: commands(current?.manifest, manager.packageManager?.name),
  } satisfies DevelopmentEnvironment.Info
})

function cleanVersion(value: unknown) {
  if (typeof value !== "string") return
  const version = value.trim()
  if (!version || version.length > 100 || !/^[a-z0-9.*~^<>=| +&_-]+$/iu.test(version)) return
  return version
}

function pickManager(
  folders: readonly Folder[],
  source: (folder: string, filename: string) => string,
  hasManifest: boolean,
): Pick<DevelopmentEnvironment.Info, "packageManager" | "conflictingManagers"> {
  for (const folder of folders) {
    const raw = folder.manifest?.packageManager
    const declared = typeof raw === "string" ? /^([a-z][a-z0-9-]*)(?:@([^\s]+))?$/u.exec(raw.trim()) : undefined
    if (declared?.[1])
      return {
        packageManager: {
          name: declared[1],
          version: cleanVersion(declared[2]?.split("+")[0]),
          source: source(folder.path, "package.json") + "#packageManager",
        },
        conflictingManagers: [],
      }
    const locks = Object.entries(lockfiles).flatMap(([name, files]) => {
      const filename = files.find((file) => folder.files.has(file))
      return filename ? [{ name, source: source(folder.path, filename) }] : []
    })
    if (locks.length > 1) return { conflictingManagers: locks.map((lock) => lock.name) }
    if (locks[0]) return { packageManager: locks[0], conflictingManagers: [] }
  }
  return { packageManager: hasManifest ? { name: "npm" } : undefined, conflictingManagers: [] }
}

function commands(manifest: Folder["manifest"], manager: string | undefined): DevelopmentEnvironment.Info["commands"] {
  if (!manager || !Object.hasOwn(lockfiles, manager)) return []
  const scripts = Option.getOrUndefined(dictionary(manifest?.scripts))
  const list = Object.entries(scripts ?? {}).flatMap(([script, body]) => {
    if (typeof body !== "string" || !body.trim() || !/^[a-z0-9][a-z0-9:_-]*$/iu.test(script)) return []
    if (/^(?:echo\s+[^&\r\n]*?\s*&&\s*)?(?:false|exit\s+(?:\/b\s+)?1)\s*$/iu.test(body.trim())) return []
    const startup = /^(?:dev|start|serve|preview)(?::[a-z0-9:_-]+)?$/u.test(script)
    const check =
      /^(?:check|typecheck|test|lint|build)(?::[a-z0-9:_-]+)?$/u.test(script) && !script.split(":").includes("watch")
    if (!startup && !check) return []
    return [
      {
        kind: startup ? ("startup" as const) : ("check" as const),
        script,
        command: `${manager} run ${script}`,
        preview: startup ? previewAddress(body) : undefined,
      },
    ]
  })
  return [
    ...list.filter((item) => item.kind === "startup").slice(0, 12),
    ...list.filter((item) => item.kind === "check").slice(0, 12),
  ]
}

function previewAddress(script: string) {
  if (/[;&|\r\n]/u.test(script) || /(?:^|\s)--https(?:=|\s|$)/u.test(script)) return
  if ([...script.matchAll(/(?:^|\s)--port(?==|\s|$)/gu)].length !== 1) return
  const [match, next] = [...script.matchAll(/(?:^|\s)--port(?:=|\s+)(?:"(\d{1,5})"|'(\d{1,5})'|(\d{1,5}))(?=\s|$)/gu)]
  if (!match || next) return
  const port = Number(match[1] ?? match[2] ?? match[3])
  if (!port || port > 65535) return
  return `http://localhost:${port}/`
}
