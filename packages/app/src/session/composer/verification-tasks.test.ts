import { describe, expect, test } from "bun:test"
import { editVerificationTask } from "./verification-tasks"

describe("verification task templates", () => {
  const fields = {
    name: "Check and preview",
    command: "bun run typecheck",
    preview: "http://localhost:3000/",
    startup: "bun run dev",
  }

  test("loads the commands without copying the source task's identity or delivery setting", () => {
    const source = { ...fields, id: "source-task", required: true }

    expect(editVerificationTask(source)).toEqual({ ...fields, id: "", required: false })
    expect(editVerificationTask(source, source)).toEqual(source)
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
