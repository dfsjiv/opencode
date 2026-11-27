import { expect, test } from "bun:test"
import type { GraphTask } from "./activity"
import { createForceSimulation } from "./force"
import { layoutGraph, type GraphCommit } from "./layout"

const labels = { worktree: "Working tree", worktreeDetail: "Uncommitted", task: "AI task", operation: "Operation" }

const oid = (prefix: string) => prefix.padEnd(40, "0")

function commit(shortHash: string, parents: string[], branches: string[] = []): GraphCommit {
  return {
    hash: oid(shortHash),
    shortHash,
    parents: parents.map(oid),
    subject: shortHash,
    author: "Author",
    time: 1,
    branches,
  }
}

function task(id: string, operations: GraphTask["operations"] = []): GraphTask {
  return { id, sessionID: "s", title: id, time: 1, files: [], operations }
}

test("represents both merge parents, visible refs and verified AI evidence without creating off-page nodes", () => {
  const merge = commit("aaaa111", ["bbbb222", "cccc333"], ["main"])
  const first = commit("bbbb222", ["dddd444"], ["idea-b"])
  const second = commit("cccc333", ["dddd444"], ["idea-a"])

  const ops = [
    { id: "op1", title: "Commit", kind: "shell", status: "completed", files: [], hash: "cccc333" },
    { id: "op2", title: "Unconfirmed", kind: "shell", status: "error", files: [] },
  ]

  const graph = layoutGraph({
    commits: [merge, first, second],
    head: merge.hash,
    git: true,
    tasks: [task("here", ops), task("other")],
    expanded: "here",
    labels,
  })

  expect(graph.byID.get("git-" + merge.hash)).toMatchObject({ isMerge: true, branches: ["main"] })
  expect(graph.edges.filter((edge) => edge.type === "git")).toEqual([
    { from: "worktree", to: "git-" + merge.hash, type: "git" },
    { from: "git-" + merge.hash, to: "git-" + first.hash, type: "git" },
    { from: "git-" + merge.hash, to: "git-" + second.hash, type: "git" },
  ])
  expect(graph.taskCommits.get("here")).toEqual(new Set([second.hash]))
  expect(graph.edges.filter((edge) => edge.type === "evidence")).toEqual([
    { from: "task-here", to: "git-" + second.hash, type: "evidence" },
  ])
  expect(graph.edges.filter((edge) => edge.type === "activity").map((edge) => edge.to)).toEqual(["op-op1", "op-op2"])
  expect(graph.byID.get("op-op2")?.status).toBe("error")
  expect(graph.byID.get("op-op1")?.title).toBe("Commit")
})

test("lays out unrelated non-Git tasks independently and reveals their tools around the selected task", () => {
  const ops = Array.from({ length: 8 }, (_, i) => ({
    id: "op" + i,
    title: "execute",
    kind: "execute",
    status: "completed",
    files: [],
  }))

  const tasks = [task("first"), task("second", ops), task("third")]
  const input = { commits: [], tasks, git: false, labels }
  const collapsed = layoutGraph({ ...input, tasks: [task("first"), task("second"), task("third")] })
  expect(collapsed.byID.has("worktree")).toBe(false)
  expect(collapsed.edges.filter((edge) => edge.type === "activity")).toEqual([])
  expect(collapsed.edges.filter((edge) => edge.type === "sequence")).toEqual([
    { from: "task-first", to: "task-second", type: "sequence" },
    { from: "task-second", to: "task-third", type: "sequence" },
  ])
  expect(collapsed.byID.get("task-first")?.order).toBe(3)
  expect(collapsed.byID.get("task-third")?.order).toBe(1)
  const sim = createForceSimulation()
  sim.update(collapsed)
  sim.settle()
  const before = { ...sim.points.get("task-second")! }
  const expanded = layoutGraph(input)
  expect(expanded.edges.filter((edge) => edge.type === "activity")).toHaveLength(8)
  expect(expanded.byID.get("op-op7")?.title).toBe("execute #8")
  expect(expanded.edges.filter((edge) => edge.type === "activity").every((edge) => edge.from === "task-second")).toBe(
    true,
  )
  sim.update(expanded)
  expect(sim.points.get("task-second")).toMatchObject({ x: before.x, y: before.y })
  const satellites = ops.map((op) => sim.points.get("op-" + op.id)!)
  expect(satellites.some((p) => p.y > before.y + 20)).toBe(true)
  expect(satellites.some((p) => p.y < before.y - 20)).toBe(true)
  sim.settle()
  const hub = sim.points.get("task-second")!

  for (const p of satellites) {
    const distance = Math.hypot(p.x - hub.x, p.y - hub.y)
    expect(distance).toBeGreaterThan(hub.radius + p.radius)
    expect(distance).toBeLessThan(140)
  }

  expect(sim.tick()).toBe(false)
  sim.update(collapsed)
  expect(sim.points.size).toBe(3)
  expect(sim.points.has("op-op0")).toBe(false)
})

test("previews a bounded number of real operations in a long non-Git session and fully expands the chosen task", () => {
  const tasks = Array.from({ length: 9 }, (_, index) =>
    task(
      String(index),
      Array.from({ length: 8 }, (_, call) => ({
        id: index + "-" + call,
        title: "execute",
        kind: "execute",
        status: "completed",
        files: [],
      })),
    ),
  )

  const input = { commits: [], tasks, git: false, labels }
  const preview = layoutGraph(input)
  expect(preview.edges.filter((edge) => edge.type === "activity")).toHaveLength(12)
  expect(preview.edges.filter((edge) => edge.type === "sequence")).toHaveLength(8)
  expect(preview.byID.has("op-0-2")).toBe(false)
  expect(preview.byID.has("op-6-0")).toBe(false)
  const expanded = layoutGraph({ ...input, expanded: "8" })
  expect(expanded.edges.filter((edge) => edge.type === "activity")).toHaveLength(20)
  expect(expanded.byID.has("op-8-7")).toBe(true)
  expect(layoutGraph({ ...input, git: true }).edges.filter((edge) => edge.type === "activity")).toHaveLength(0)
})

test("drag pins a node in world space while its neighbour follows; release cools and fits every circle", () => {
  const head = commit("abcd123", [], ["main"])
  const graph = layoutGraph({ commits: [head], head: head.hash, tasks: [], git: true, labels })
  const sim = createForceSimulation()
  expect(sim.bounds()).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  sim.update(graph)
  sim.settle()
  const id = "git-" + head.hash
  const neighbour = sim.points.get("worktree")!
  const oldX = neighbour.x
  sim.drag(id, oldX + 270, 50)

  for (let i = 0; i < 24; i++) sim.tick()
  expect(sim.points.get(id)).toMatchObject({ x: oldX + 270, y: 50 })
  expect(neighbour.x).toBeGreaterThan(oldX + 50)
  sim.release(id)
  sim.settle()
  expect(sim.points.get(id)!.x).toBeLessThan(oldX + 270)
  const bounds = sim.bounds()

  for (const p of sim.points.values()) {
    expect(p.x - p.radius).toBeGreaterThanOrEqual(bounds.x)
    expect(p.y - p.radius).toBeGreaterThanOrEqual(bounds.y)
    expect(p.x + p.radius).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-8)
    expect(p.y + p.radius).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-8)
  }
})
