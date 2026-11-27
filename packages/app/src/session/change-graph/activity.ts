import type { JsonValue, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { sameDirectory } from "@opencode/util/path"
import { Option, Schema } from "effect"
import type { ServerApi } from "@/runtime/server/api"

const decodeString = Schema.decodeUnknownOption(Schema.String)

const decodeNumber = Schema.decodeUnknownOption(Schema.Number)

const decodeFileChange = Schema.decodeUnknownOption(
  Schema.Struct({ file: Schema.String, patch: Schema.optional(Schema.Unknown) }),
)

const decodeInstruction = Schema.decodeUnknownOption(Schema.Struct({ paths: Schema.Array(Schema.Unknown) }))

const decodeCalls = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ tool: Schema.String })))

const asString = (value: JsonValue | undefined) => Option.getOrUndefined(decodeString(value))

const asNumber = (value: JsonValue | undefined) => Option.getOrUndefined(decodeNumber(value))

export type GraphOperation = {
  id: string
  title: string
  kind: string
  status: string
  files: string[]
  command?: string
  code?: string
  output?: string
  patch?: string
  cwd?: string
  /** An abbreviated object name printed by a successful commit. Resolve against the displayed Git history before linking. */
  hash?: string
}

export type GraphTask = {
  id: string
  sessionID: string
  title: string
  time: number
  operations: GraphOperation[]
  files: string[]
  response?: string
}

export type ActivityCursor = {
  sessionID: string
  directory: string
  after: string
  first: SessionMessageInfo
  // Descending transcript rows from a task whose user prompt is on an older page.
  trailing: SessionMessageInfo[]
}

export type GraphActivity = { tasks: GraphTask[]; limited: boolean; next?: ActivityCursor }

type ActivityApi = { session: Pick<ServerApi["session"], "get">; message: Pick<ServerApi["message"], "list"> }

const messageLimit = 100

/** Git's current %h takes the whole object database into account, including objects outside the displayed page. */
export function resolveGraphCommit(
  prefix: string | undefined,
  commits: readonly { hash: string; shortHash?: string }[],
) {
  if (!prefix || !/^[a-f0-9]{4,64}$/i.test(prefix)) return
  const evidence = prefix.toLowerCase()

  const matches = commits.filter(({ hash, shortHash }) => {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) return false

    if (hash.toLowerCase() === evidence) return true

    return (
      !!shortHash &&
      /^[a-f0-9]{4,64}$/i.test(shortHash) &&
      evidence.startsWith(shortHash.toLowerCase()) &&
      hash.toLowerCase().startsWith(evidence)
    )
  })

  return matches.length === 1 ? matches[0]?.hash : undefined
}

function commitHash(command: string, output: string) {
  // Accept only a direct invocation. Combined commands, redirection and shell expansion can print a different hash
  // or run Git in a different worktree. Omit an uncertain edge and keep the original command and log visible.
  const direct = /^git(?:\.exe)?[ \t]+commit(?=[ \t]|$)/i.exec(command.trim())

  if (!direct || /[\r\n;&|<>$%!\x60^]/.test(command)) return
  const args = command.trim().slice(direct[0].length)

  // Parentheses in conventional commit subjects are literal when the whole -m argument is quoted.
  // If any occur, require a simple argv with no escaping, shell groups or quote concatenation.
  if (/[()]/.test(args)) {
    const literalArgs = /^(?:[ \t]+(?:(?:-m[ \t]+|--message(?:[ \t]+|=))(?:"[^"\\]*"|'[^'\\]*')|[^\s"'()\\]+))+$/

    if (!literalArgs.test(args)) return
  }

  if (/(?:^|\s)--(?:dry-run|porcelain|short|long)(?:\s|=|$)/.test(command)) return
  const summary = /^\[(?:[^\s\]]+|detached HEAD)(?: \(root-commit\))? ([0-9a-f]{4,64})\](?: |$)/i
  const lines = output.trim().split(/\r?\n/)
  const hash = summary.exec(lines[0] ?? "")?.[1]

  return hash && !lines.slice(1).some((line) => summary.test(line)) ? hash : undefined
}

function fileChanges(value: JsonValue | undefined) {
  if (!Array.isArray(value)) return []

  return value.flatMap((entry) => {
    const parsed = Option.getOrUndefined(decodeFileChange(entry))

    if (!parsed) return []

    return [{ file: parsed.file, patch: Option.getOrUndefined(decodeString(parsed.patch)) }]
  })
}

function operation(messageID: string, tool: SessionMessageAssistantTool, directory: string): GraphOperation {
  const state = tool.state
  const input = state.status === "streaming" ? undefined : state.input
  const metadata = "metadata" in state ? state.metadata : undefined
  const shell = tool.name === "shell" || tool.name === "bash"
  const command = shell ? asString(input?.command) : undefined

  const texts =
    "content" in state ? (state.content?.flatMap((part) => (part.type === "text" ? [part.text] : [])) ?? []) : []

  if (state.status === "error") texts.push(state.error.message)
  const output = texts.join("\n")
  const changes = fileChanges(metadata?.files)

  // The write tool records only this success receipt. Its proposed content can differ from the formatted file.
  const receipt =
    tool.name === "write" && state.status === "completed" && !changes.length
      ? /^(?:Created|Wrote) file successfully: ([^\r\n]+)$/.exec(output.trim())?.[1]
      : undefined

  const workdir = asString(input?.workdir)
  const inputCwd = asString(input?.cwd)

  const local = [input?.workdir, input?.cwd].every((path) => {
    if (path === undefined || path === ".") return true
    const text = asString(path)

    return text !== undefined && sameDirectory(directory, text)
  })

  const finished =
    state.status === "completed" &&
    tool.executed !== true &&
    metadata?.exit === 0 &&
    !metadata.timeout &&
    !metadata.killed &&
    !metadata.signal &&
    metadata.status !== "running" &&
    !metadata.truncated &&
    !input?.background

  const exit = asNumber(metadata?.exit)

  const shellFailed =
    shell && (metadata?.timeout === true || metadata?.killed === true || (exit !== undefined && exit !== 0))

  const description = asString(input?.description)
  const calls = tool.name === "execute" ? Option.getOrUndefined(decodeCalls(metadata?.toolCalls)) : undefined
  const callNames = calls && [...new Set(calls.map((call) => call.tool))].join(" · ")

  return {
    id: messageID + "/" + tool.id,
    kind: tool.name,
    title: description || callNames || tool.name,
    status: shellFailed || (tool.name === "execute" && metadata?.error === true) ? "error" : state.status,
    code: tool.name === "execute" ? asString(input?.code) : undefined,
    files: receipt ? [receipt] : [...new Set(changes.map((entry) => entry.file))],
    patch: changes.flatMap((entry) => (entry.patch ? [entry.patch] : [])).join("\n") || undefined,
    output: output || undefined,
    command,
    cwd: shell && tool.executed !== true ? (workdir ?? inputCwd ?? directory) : undefined,
    hash: command && local && finished ? commitHash(command, output) : undefined,
  }
}

function tasksFromMessages(messages: SessionMessageInfo[], sessionID: string, directory: string) {
  const tasks: GraphTask[] = []
  let task: GraphTask | undefined

  for (const message of messages) {
    if (message.type === "user") {
      task = { id: message.id, sessionID, title: message.text, time: message.time.created, operations: [], files: [] }
      tasks.push(task)
      continue
    }

    if (message.type === "synthetic") {
      // The read tool can inject repository instructions between two assistant steps in the same request.
      if (Option.isSome(decodeInstruction(message.metadata?.instruction))) continue
    }

    if (message.type === "idle" || message.type === "synthetic" || message.type === "shell") {
      // A user-run shell command is its own transcript item. It is never evidence that an AI task made a commit.
      task = undefined
      continue
    }

    if (!task || message.type !== "assistant") continue
    const files = new Set(task.files)

    for (const part of message.content) {
      if (part.type === "tool") {
        const op = operation(message.id, part, directory)
        task.operations.push(op)

        for (const file of op.files) files.add(file)
      }

      if (part.type === "text" && part.text)
        task.response = task.response ? task.response + "\n\n" + part.text : part.text
    }

    for (const file of message.snapshot?.files ?? []) files.add(file)
    task.files = [...files]
  }

  return tasks.reverse()
}

export async function loadGraphActivity(
  client: ActivityApi,
  directory: string,
  sessionID: string | undefined,
  signal?: AbortSignal,
  cursor?: ActivityCursor,
): Promise<GraphActivity> {
  if (!directory || !sessionID) return { tasks: [], limited: false }
  const session = await client.session.get({ sessionID }, { signal })

  if (session.id !== sessionID || !sameDirectory(session.location.directory, directory))
    return { tasks: [], limited: false }
  const resume = cursor?.sessionID === sessionID && sameDirectory(cursor.directory, directory) ? cursor : undefined

  // Keep the extra row with its server-issued cursor. Even a nonempty final page has a cursor.
  const page = await client.message.list(
    resume
      ? { sessionID, limit: messageLimit, cursor: resume.after }
      : { sessionID, limit: messageLimit + 1, order: "desc" },
    { signal },
  )

  const rows = resume ? [resume.first, ...page.data] : page.data
  const recent = rows.slice(0, messageLimit)

  const boundary = recent.findIndex(
    (message) =>
      message.type === "location-switched" ||
      // The session projector gives every inherited row a new ID ending in _<sequence>. New turns keep native IDs.
      (session.fork && /^msg_[a-z0-9]+_\d+$/i.test(message.id)),
  )

  const event = recent[boundary]

  if (event?.type === "location-switched" && !sameDirectory(directory, event.location.directory)) {
    return { tasks: [], limited: true }
  }

  const current = [...(resume?.trailing ?? []), ...(boundary === -1 ? recent : recent.slice(0, boundary))]
  const first = rows[messageLimit]
  const after = page.cursor.next

  const next =
    boundary === -1 && first && after
      ? {
          sessionID,
          directory,
          after,
          first,
          trailing: current.slice(current.findLastIndex((row) => row.type === "user") + 1),
        }
      : undefined

  return {
    tasks: tasksFromMessages(current.reverse(), sessionID, directory),
    limited: !!next || boundary !== -1,
    next,
  }
}
