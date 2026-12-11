import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

// Keep the public version opaque. Only a digest of the launcher environment is saved in the local profile.
export async function sourceServiceVersion(root: string, profile: string) {
  const fresh = () => `2.0.0-local-${Date.now()}-${randomUUID()}`

  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "--no-optional-locks", "ls-files", "-z", ...args], { cwd: root })

      if (result.exitCode !== 0) throw new Error("Could not identify the source checkout")

      return result.stdout
    }

    const hash = createHash("sha256")
    hash.update(
      JSON.stringify([
        root,
        process.execPath,
        Bun.version,
        Object.entries(process.env).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    // The index describes staged content. Only unstaged or new files need to be read individually.
    hash.update(git("--stage"))

    const paths = new Set(
      git("--modified", "--others", "--exclude-standard", "--deduplicate").toString().split("\0").filter(Boolean),
    )

    // Bun can load ignored dotenv files when the CLI starts in its own directory.
    for (const name of [".env", ".env.local", `.env.${process.env.NODE_ENV ?? "development"}`]) {
      paths.add(join("packages", "cli", name))
    }

    let bytes = 0

    for (const name of [...paths].sort()) {
      const file = join(root, name)

      const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
      })

      hash.update(JSON.stringify([name, stat?.mode, stat?.size]))

      if (!stat) continue
      bytes += stat.size

      // Unusual checkout layouts and large uncommitted assets should not hold up launch.
      if (!stat.isFile() || bytes > 16 * 1024 * 1024) return fresh()
      hash.update(await readFile(file))
    }

    const fingerprint = hash.digest("hex")
    const cache = join(profile, "source-service-version")

    const [previous, cachedVersion] = (await readFile(cache, "utf8").catch(() => "")).split("\n")

    if (previous === fingerprint && /^2\.0\.0-local-[\da-f-]+$/.test(cachedVersion ?? "")) return cachedVersion

    const version = fresh()
    await mkdir(profile, { recursive: true })
    const temp = cache + "." + randomUUID()

    try {
      await writeFile(temp, `${fingerprint}\n${version}`, { flag: "wx" })
      await rename(temp, cache)
    } finally {
      await rm(temp, { force: true })
    }

    return version
  } catch {
    // A missing Git executable or unwritable profile must still allow the latest source to start.
    return fresh()
  }
}
