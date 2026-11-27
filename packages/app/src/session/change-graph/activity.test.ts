import { expect, test } from "bun:test"
import type { SessionInfo, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { loadGraphActivity, resolveGraphCommit } from "./activity"

const directory = "D:\\code\\first"

const session: SessionInfo = {
  id: "ses_source",
  projectID: "project",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
}

const time = { created: 1 }

const summary = "[topic (root-commit) abcd123] Add graph\n 1 file changed, 1 insertion(+)"

const user = (id: string): SessionMessageInfo => ({ id, type: "user", time, text: "Add graph" })

const assistant = (id: string, ...tools: SessionMessageAssistantTool[]): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model: { providerID: "test", id: "test" },
  time,
  content: tools,
})

function shell(command: string, output = summary, exit = 0, workdir?: string): SessionMessageAssistantTool {
  const entries: [string, string][] = [["command", command]]

  if (workdir) entries.push(["workdir", workdir])

  return {
    id: "call_shell",
    name: "shell",
    type: "tool",
    time,
    state: {
      status: "completed",
      input: Object.fromEntries(entries),
      metadata: { exit },
      content: [{ type: "text", text: output }],
    },
  }
}

function history(messages: SessionMessageInfo[], info = session) {
  return {
    session: { get: async () => info },
    message: {
      list: async (input: { limit?: number; order?: string; cursor?: string }) => {
        expect(input.order).toBe(input.cursor ? undefined : "desc")
        const start = Number(input.cursor ?? 0)
        const data = messages.toReversed().slice(start, start + (input.limit ?? messages.length))

        return { data, cursor: { next: String(start + data.length) } }
      },
    },
  }
}

test("pairs actual tool output and file patches with the user turn, preserving a failed shell's log", async () => {
  const edit: SessionMessageAssistantTool = {
    id: "call_edit",
    name: "edit",
    type: "tool",
    time,
    state: {
      status: "completed",
      input: { path: "untrusted-input-path" },
      content: [{ type: "text", text: "edited" }],
      metadata: { files: [{ file: "src/app.ts", patch: "@@ -1 +1 @@\n-old\n+new" }] },
    },
  }

  const api = history([
    user("msg_u"),
    {
      id: "msg_rules",
      type: "synthetic",
      time,
      text: "Instructions from: src/AGENTS.md",
      metadata: { instruction: { paths: ["src/AGENTS.md"] } },
    },
    assistant("msg_a", edit, shell("git commit -m 'feat(app): add graph'")),
    user("msg_next"),
    assistant("msg_b", shell("bun test", "failed the test", 1)),
  ])

  const result = await loadGraphActivity(api, "d:/code/FIRST/", session.id)
  expect(result.limited).toBe(false)
  expect(result.tasks.map((item) => item.id)).toEqual(["msg_next", "msg_u"])
  expect(result.tasks[0]?.operations[0]).toMatchObject({ status: "error", output: "failed the test" })
  expect(result.tasks[1]?.operations).toMatchObject([
    { id: "msg_a/call_edit", files: ["src/app.ts"], patch: "@@ -1 +1 @@\n-old\n+new" },
    { kind: "shell", hash: "abcd123", output: summary },
  ])
  expect(result.tasks[1]?.files).toEqual(["src/app.ts"])
  const oid = "abcd123" + "0".repeat(33)
  expect(resolveGraphCommit("abcd123", [{ hash: oid, shortHash: "abcd123" }])).toBe(oid)
  // Git lengthens %h for collisions anywhere in the object database, including objects outside the current page.
  expect(resolveGraphCommit("abcd123", [{ hash: oid, shortHash: "abcd1230" }])).toBeUndefined()
  expect(resolveGraphCommit("abcd123", [{ hash: oid }])).toBeUndefined()
  expect(resolveGraphCommit(oid, [{ hash: oid }])).toBe(oid)
  expect(resolveGraphCommit("abcd123", [{ hash: "abcd123" }])).toBeUndefined()
})

test("uses the recorded write receipt and retains the reply and snapshot files without inventing a per-write diff", async () => {
  const write: SessionMessageAssistantTool = {
    type: "tool",
    id: "call",
    name: "write",
    time,
    state: {
      status: "completed",
      input: { path: "proposed.ts", content: "before formatting" },
      content: [{ type: "text", text: "Created file successfully: src/created.ts" }],
    },
  }

  const answer: SessionMessageInfo = {
    id: "msg_done",
    type: "assistant",
    time,
    agent: "build",
    model: { id: "m", providerID: "p" },
    content: [write, { type: "text", text: "Done." }],
    snapshot: { files: ["src/created.ts", "generated.ts"] },
  }

  const result = await loadGraphActivity(history([user("u"), answer]), directory, session.id)
  expect(result.tasks[0]).toMatchObject({
    response: "Done.",
    files: ["src/created.ts", "generated.ts"],
    operations: [{ files: ["src/created.ts"], patch: undefined }],
  })
})

test.each([
  { ...shell("git commit -m hosted"), executed: true },
  shell("echo git commit -m add"),
  shell("git log"),
  shell("git commit --dry-run"),
  shell("git commit -m add", summary, 1),
  shell("git commit -m add", summary, 0, "D:\\code\\second"),
  shell("git commit -m add && echo other"),
  shell('git commit -m "feat(app): $(echo other)"'),
  shell('git commit -m "feat(app): add" (echo other)'),
  shell('git commit -m "feat(app): add'),
  shell("git commit -m add\ncd ../second"),
  shell("git -C ../second commit -m add"),
  shell("git commit -m add", summary + "\n[topic 1234abc] second summary"),
  shell("git commit -m add", "merge abcd123"),
])("keeps logs without inventing a commit edge", async (tool) => {
  const graph = await loadGraphActivity(history([user("u"), assistant("a", tool)]), directory, session.id)
  expect(graph.tasks[0]?.operations).toHaveLength(1)
  expect(graph.tasks[0]?.operations[0]?.hash).toBeUndefined()
})

test("does not mix another worktree, copied fork history, user shells or unowned turns into the selected session", async () => {
  const moved: SessionMessageInfo = {
    id: "msg_move",
    type: "location-switched",
    location: { directory },
    previous: { location: { directory: "/before" } },
    time,
  }

  const inherited = {
    ...session,
    fork: { sessionID: "ses_parent", boundary: { type: "through" as const, messageID: "old" } },
  }

  const api = history(
    [
      user("msg_old"),
      assistant("msg_old_result", shell("git commit -m old")),
      moved,
      user("msg_aBcD_13"),
      assistant("msg_aBcD_14", shell("git commit -m copied")),
      assistant("msg_orphan", shell("git commit -m orphan")),
      user("msg_current"),
      assistant("msg_result", shell("git commit -m mine")),
      {
        id: "msg_shell",
        shellID: "sh_user",
        type: "shell",
        command: "git commit -m manual",
        status: "exited",
        exit: 0,
        time,
      },
      assistant("msg_unowned", shell("git commit -m unowned")),
    ],
    inherited,
  )

  expect(
    (await loadGraphActivity(api, directory, session.id)).tasks.map((task) => [task.id, task.operations.length]),
  ).toEqual([["msg_current", 1]])
  expect((await loadGraphActivity(api, "/before", session.id)).tasks).toEqual([])
  expect((await loadGraphActivity(api, directory, "ses_other")).tasks).toEqual([])

  const locationHistory = history([
    user("msg_other"),
    assistant("msg_old", shell("git commit -m other")),
    moved,
    user("msg_here"),
  ])

  expect((await loadGraphActivity(locationHistory, directory, session.id)).tasks.map((task) => task.id)).toEqual([
    "msg_here",
  ])
})

test("caps the latest native messages and treats a leading assistant without a visible prompt as unowned", async () => {
  const api = history([
    user("old"),
    assistant("a", shell("git commit -m older")),
    ...Array.from({ length: 99 }, (_, i) => user("new" + i)),
  ])

  const result = await loadGraphActivity(api, directory, session.id)
  expect(result.limited).toBe(true)
  expect(result.tasks).toHaveLength(99)
  expect(result.tasks.at(-1)?.id).toBe("new0")
  expect(result.next).toBeDefined()
  const older = await loadGraphActivity(api, directory, session.id, undefined, result.next)
  expect(older.tasks.map((task) => task.id)).toEqual(["old"])
  expect(older.tasks[0]?.operations[0]?.command).toBe("git commit -m older")
  expect(older.next).toBeUndefined()
})

test("labels code-mode operations with the tools actually recorded and preserves their original source", async () => {
  const code = "await tools.read({ path: 'README.md' })"

  const tool: SessionMessageAssistantTool = {
    id: "call_code",
    type: "tool",
    name: "execute",
    time,
    state: {
      status: "completed",
      input: { code },
      content: [{ type: "text", text: "read failed" }],
      metadata: { error: true, toolCalls: [{ tool: "read", status: "error" }] },
    },
  }

  const graph = await loadGraphActivity(history([user("u"), assistant("a", tool)]), directory, session.id)
  expect(graph.tasks[0]?.operations[0]).toMatchObject({
    title: "read",
    kind: "execute",
    status: "error",
    code,
    output: "read failed",
  })
})
