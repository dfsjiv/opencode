import { expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { sourceServiceVersion } from "./dev-service-version"

test("source service reuse follows changes in the checkout and launcher environment", async () => {
  const scratch = join(import.meta.dirname, "../../../tmp")
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, "dev-service-test-"))
  const profile = join(dir, "profile")
  const root = join(dir, "repo")
  const version = () => sourceServiceVersion(root, profile)

  const git = (...args: string[]) => {
    expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0)
  }

  const envKey = "FREEDOMCODE_TEST_LAUNCH_ENV"
  const prior = process.env[envKey]

  try {
    await mkdir(root)
    await writeFile(join(root, ".git"), "gitdir: missing-git-dir\n")
    expect(await version()).not.toBe(await version())
    await rm(join(root, ".git"))
    git("init", "--quiet")
    const file = join(root, "service.ts")
    await writeFile(file, "first")
    git("add", "service.ts")
    const initial = await version()
    expect(await version()).toBe(initial)
    await writeFile(file, "other")
    const edited = await version()
    expect(edited).not.toBe(initial)
    expect(await version()).toBe(edited)
    git("add", "service.ts")
    const staged = await version()
    expect(staged).not.toBe(initial)
    await writeFile(join(root, "new module.ts"), "new")
    const added = await version()
    expect(added).not.toBe(staged)
    expect(await version()).toBe(added)
    await rm(file)
    const removed = await version()
    expect(removed).not.toBe(added)
    process.env[envKey] = "fixture-only-secret"
    expect(await version()).not.toBe(removed)
    expect(await readFile(join(profile, "source-service-version"), "utf8")).not.toContain("fixture-only-secret")
  } finally {
    if (prior === undefined) delete process.env[envKey]
    else process.env[envKey] = prior
    await rm(dir, { recursive: true, force: true })
  }
})
