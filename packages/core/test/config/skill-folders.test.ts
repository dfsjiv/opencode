import path from "node:path"
import { expect, test } from "bun:test"
import { parse } from "jsonc-parser"
import { configuredFolders, editSkillFolders } from "../../src/config/skill-folders"

const folder = path.resolve("shared skill library")
const add = { action: "add", path: folder } as const
const remove = { action: "remove", path: folder } as const

test("a shared folder can be registered once and removed without changing other skill sources", () => {
  for (const skills of [
    undefined,
    ["./team", "https://example.org/skills"],
    { paths: ["./team"], urls: ["https://example.org/skills"] },
  ]) {
    const original = JSON.stringify({ shell: "test", skills }).replace("{", "{\n// keep this comment\n")
    const added = editSkillFolders(original, add)
    expect(configuredFolders(added)).toEqual([folder])
    expect(editSkillFolders(added, { ...add, path: folder + path.sep })).toBe(added)
    const removed = editSkillFolders(added, remove)
    expect(configuredFolders(removed)).toEqual([])
    expect(removed).toContain("// keep this comment")
    expect(parse(removed)).toEqual({ shell: "test", skills: skills ?? [] })
  }
})

test("malformed configuration cannot be overwritten by a folder edit", () => {
  for (const text of ["{", '{"skills": 123}', '{"skills":{"paths":true}}'])
    expect(() => editSkillFolders(text, add)).toThrow()
})
