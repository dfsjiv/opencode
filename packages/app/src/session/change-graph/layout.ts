import type { VcsCommit } from "@opencode/client/promise"
import { resolveGraphCommit, type GraphTask } from "./activity"

export type GraphCommit = VcsCommit

export type GraphNode = {
  id: string
  kind: "worktree" | "commit" | "task" | "operation"
  title: string
  caption: string
  radius: number
  time?: number
  order?: number
  author?: string
  shortHash?: string
  branches?: readonly string[]
  isMerge?: boolean
  opCount?: number
  fileCount?: number
  expanded?: boolean
  status?: string
}

export type GraphEdge = { from: string; to: string; type: "git" | "activity" | "evidence" | "sequence" }

export type GraphModel = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  byID: Map<string, GraphNode>
  taskCommits: Map<string, Set<string>>
}

export function layoutGraph(input: {
  commits: readonly GraphCommit[]
  head?: string
  git: boolean
  tasks: readonly GraphTask[]
  expanded?: string
  labels: { worktree: string; worktreeDetail: string; task: string; operation: string }
}): GraphModel {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const taskCommits = new Map<string, Set<string>>()

  if (input.git) {
    nodes.push({
      id: "worktree",
      kind: "worktree",
      title: input.labels.worktree,
      caption: input.labels.worktreeDetail,
      radius: 12,
    })

    if (input.head) edges.push({ from: "worktree", to: "git-" + input.head, type: "git" })
  }

  for (const commit of input.commits) {
    const id = "git-" + commit.hash
    const isMerge = commit.parents.length > 1
    nodes.push({
      id,
      kind: "commit",
      title: commit.subject || commit.shortHash,
      caption: [commit.shortHash, ...commit.branches].join(" · "),
      radius: isMerge ? 13 : commit.branches.length ? 11 : 8,
      time: commit.time,
      author: commit.author,
      shortHash: commit.shortHash,
      branches: commit.branches,
      isMerge,
    })

    for (const parent of commit.parents) edges.push({ from: id, to: "git-" + parent, type: "git" })
  }

  // Non-Git sessions have no commit backbone. Reveal real tool calls to make their clusters visible on arrival.
  const previewAll =
    !input.git &&
    input.tasks.length <= 6 &&
    input.tasks.reduce((total, task) => total + task.operations.length, 0) <= 24

  for (const [index, task] of input.tasks.entries()) {
    const id = "task-" + task.id
    const expanded = task.id === input.expanded
    const visibleOperations = expanded || previewAll ? task.operations.length : !input.git && index < 6 ? 2 : 0
    nodes.push({
      id,
      kind: "task",
      title: task.title,
      caption: input.labels.task,
      radius: 10 + Math.min(7, Math.sqrt(task.operations.length) * 1.6),
      time: task.time,
      order: input.tasks.length - index,
      opCount: task.operations.length,
      fileCount: task.files.length,
      expanded: task.operations.length > 0 && visibleOperations >= task.operations.length,
    })

    if (index > 0) {
      edges.push({ from: "task-" + input.tasks[index - 1]!.id, to: id, type: "sequence" })
    }

    const linked = new Set<string>()

    for (const [opIndex, op] of task.operations.entries()) {
      const hash = resolveGraphCommit(op.hash, input.commits)

      if (hash) linked.add(hash)

      if (opIndex >= visibleOperations) continue
      const opID = "op-" + op.id
      nodes.push({
        id: opID,
        kind: "operation",
        title: op.title === op.kind ? `${op.kind} #${opIndex + 1}` : op.title,
        caption: op.kind || input.labels.operation,
        radius: 6.5,
        status: op.status,
        fileCount: op.files.length,
      })
      edges.push({ from: id, to: opID, type: "activity" })
    }

    taskCommits.set(task.id, linked)

    for (const hash of linked) edges.push({ from: id, to: "git-" + hash, type: "evidence" })
  }

  const byID = new Map(nodes.map((node) => [node.id, node]))

  // Missing parents (shallow clone or another page) still appear in commit details, without phantom nodes.
  return { nodes, byID, edges: edges.filter((edge) => byID.has(edge.to)), taskCommits }
}
