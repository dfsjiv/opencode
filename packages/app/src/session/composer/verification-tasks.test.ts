import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Tasks, editVerificationTask, verificationCommandKey } from "./verification-tasks"

describe("verification task templates", () => {
  const fields = {
    name: "Check and preview",
    command: "bun run typecheck",
    preview: "http://localhost:3000/",
    startup: "bun run dev",
  }

  test("loads the commands without copying the source task's identity or delivery setting", () => {
    const source = { ...fields, id: "source-task", required: true, cwd: "/repo/pkg" }

    expect(editVerificationTask(source)).toEqual({ ...fields, id: "", required: false })
    expect(editVerificationTask(source, source)).toEqual(source)
  })

  test("accepts tasks saved before working directories were supported", () => {
    const task = { ...fields, id: "legacy-task", required: true }
    expect(Schema.decodeUnknownSync(Tasks)({ items: [task] })).toEqual({ items: [task] })
  })

  test("distinguishes results for the same command in different directories", () => {
    const command = fields.command
    const directory = "D:\\repo"

    const implicit = verificationCommandKey({ command }, directory)
    expect(verificationCommandKey({ command, cwd: "d:/repo/" }, directory)).toBe(implicit)
    expect(verificationCommandKey({ command: "\n" + command + "\n" }, directory)).toBe(implicit)
    expect(verificationCommandKey({ command: "\n" + command + "\n", cwd: "d:/repo/" }, directory)).not.toBe(implicit)
    expect(verificationCommandKey({ command, cwd: "D:\\repo\\pkg" }, directory)).not.toBe(implicit)
    expect(verificationCommandKey({ command, cwd: "/Repo" }, "/repo")).not.toBe(
      verificationCommandKey({ command }, "/repo"),
    )
  })

  test("clears the task form when selecting a new blank task", () => {
    expect(editVerificationTask()).toEqual({
      name: "",
      command: "",
      preview: "",
      startup: "",
      id: "",
      required: false,
    })
  })
})
