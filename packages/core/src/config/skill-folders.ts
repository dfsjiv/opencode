import path from "node:path"
import { applyEdits, findNodeAtLocation, modify, parseTree, type ParseError } from "jsonc-parser"
import type { Patch } from "@opencode/schema/config"

function skillArray(text: string) {
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  if (!root || root.type !== "object" || errors.length) throw new Error("Invalid global config")
  const skills = findNodeAtLocation(root, ["skills"])
  const key = skills?.type === "object" ? ["skills", "paths"] : ["skills"]
  const node = findNodeAtLocation(root, key)
  if (node && node.type !== "array") throw new Error("Invalid skills directory list")
  return { key, items: node?.children ?? [] }
}

export function sameFolder(left: string, right: string) {
  return path.isAbsolute(left) && path.isAbsolute(right) && path.relative(left, right) === ""
}

export function configuredFolders(text: string): string[] {
  return skillArray(text).items.flatMap((item) =>
    item.type === "string" && path.isAbsolute(item.value) ? [String(item.value)] : [],
  )
}

export function editSkillFolders(text: string, change: NonNullable<Patch["skillFolder"]>) {
  const { key, items } = skillArray(text)
  const matches = items.flatMap((item, index) =>
    item.type === "string" && sameFolder(item.value, change.path) ? [index] : [],
  )
  const edit = (source: string, index: number, value: string | undefined) =>
    applyEdits(
      source,
      modify(source, [...key, index], value, { formattingOptions: { tabSize: 2, insertSpaces: true } }),
    )
  if (change.action === "add") return matches.length ? text : edit(text, -1, change.path)
  return matches.reverse().reduce((source, index) => edit(source, index, undefined), text)
}
