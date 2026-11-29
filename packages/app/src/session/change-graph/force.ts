import type { GraphModel } from "./layout"

type Point = { x: number; y: number; vx: number; vy: number; radius: number; degree: number }

type Spring = { a: Point; b: Point; length: number }

const turn = Math.PI * 2

const goldenAngle = Math.PI * (3 - Math.sqrt(5))

const reach = 132

const cellKey = (x: number, y: number) => (x + 32768) * 65536 + (y + 32768)

function angle(id: string) {
  let hash = 0

  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0

  return (((hash >>> 0) % 541) / 541) * turn
}

/** Coordinates are independent of the camera. Only the mounted canvas schedules frames. */
export function createForceSimulation() {
  const points = new Map<string, Point>()
  const cells = new Map<number, Point[]>()
  const pool: Point[][] = []
  let links: Spring[] = []
  let alpha = 0
  let pinned: Point | undefined

  function update(graph: GraphModel) {
    const neighbours = new Map<string, string[]>(graph.nodes.map((node) => [node.id, []]))

    for (const edge of graph.edges) {
      neighbours.get(edge.from)!.push(edge.to)
      neighbours.get(edge.to)!.push(edge.from)
    }

    for (const [id, point] of points) {
      const node = graph.byID.get(id)

      if (!node) {
        points.delete(id)

        if (pinned === point) pinned = undefined
      } else {
        point.radius = node.radius
      }
    }

    const warm = points.size === 0
    const queue = [...points.keys()]
    let visited = 0
    let components = 0

    function place(id: string, x: number, y: number) {
      points.set(id, { x, y, vx: 0, vy: 0, radius: graph.byID.get(id)!.radius, degree: 0 })
      queue.push(id)
    }

    // Grow from surviving neighbours first. Newly revealed operations start around their actual task.
    // Give disconnected components independent seeds; no artificial edge is drawn between them.
    function grow() {
      while (visited < queue.length) {
        const id = queue[visited++]!
        const origin = points.get(id)!
        const children = neighbours.get(id)!.filter((child) => !points.has(child))
        const phase = angle(id)
        children.forEach((child, index) => {
          const theta = phase + (children.length > 14 ? goldenAngle * index : (turn * index) / children.length)
          const distance = children.length > 14 ? 24 + 18 * Math.sqrt(index + 1) : 56
          place(child, origin.x + Math.cos(theta) * distance, origin.y + Math.sin(theta) * distance)
        })
      }
    }

    grow()

    for (const node of graph.nodes) {
      if (points.has(node.id)) continue
      const distance = 61 * Math.sqrt(components)
      place(node.id, Math.cos(components * goldenAngle) * distance, Math.sin(components * goldenAngle) * distance)
      components++
      grow()
    }

    for (const [id, point] of points) point.degree = neighbours.get(id)!.length
    links = graph.edges.map((edge) => {
      const a = points.get(edge.from)!
      const b = points.get(edge.to)!
      const gap = { activity: 38, git: 59, evidence: 76, sequence: 86 }[edge.type]

      return { a, b, length: gap + a.radius + b.radius + 3 * Math.sqrt(Math.max(a.degree, b.degree)) }
    })
    alpha = points.size ? 0.95 : 0

    if (warm) {
      // Pre-relax to make the initial fit meaningful, while keeping a large expansion off the UI's critical path.
      const steps = Math.min(32, Math.ceil(1800 / Math.max(1, points.size)))

      for (let i = 0; i < steps; i++) tick()
    }
  }

  function tick() {
    if (alpha < 0.012) return false

    for (const { a, b, length } of links) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distance = Math.max(0.1, Math.hypot(dx, dy))
      const k = (0.24 * alpha * (distance - length)) / distance
      const bias = a.degree / (a.degree + b.degree)
      a.vx += dx * k * (1 - bias)
      a.vy += dy * k * (1 - bias)
      b.vx -= dx * k * bias
      b.vy -= dy * k * bias
    }

    // Repulsion has a finite range. Reuse a flat spatial hash and bucket pool to avoid per-frame GC churn.
    for (const bucket of cells.values()) {
      bucket.length = 0
      pool.push(bucket)
    }

    cells.clear()

    for (const point of points.values()) {
      const x = Math.floor(point.x / reach)
      const y = Math.floor(point.y / reach)

      for (let i = x - 1; i <= x + 1; i++) {
        for (let j = y - 1; j <= y + 1; j++) {
          const bucket = cells.get(cellKey(i, j))

          if (!bucket) continue

          for (const other of bucket) {
            let dx = point.x - other.x
            const dy = point.y - other.y

            if (!dx && !dy) dx = 0.1
            const squared = dx * dx + dy * dy

            if (squared >= reach * reach) continue
            const distance = Math.sqrt(squared)
            const overlap = Math.max(0, point.radius + other.radius + 10 - distance)
            const charge = Math.min(5, 1700 / squared) * (1 - distance / reach)
            const k = (charge * alpha + 0.36 * overlap) / distance
            point.vx += dx * k
            point.vy += dy * k
            other.vx -= dx * k
            other.vy -= dy * k
          }
        }
      }

      const key = cellKey(x, y)
      const bucket = cells.get(key)

      if (bucket) {
        bucket.push(point)
      } else {
        const next = pool.pop() ?? []
        next.push(point)
        cells.set(key, next)
      }
    }

    for (const point of points.values()) {
      if (point === pinned) {
        point.vx = 0
        point.vy = 0
        continue
      }

      point.vx = 0.72 * (point.vx - point.x * 0.005 * alpha)
      point.vy = 0.72 * (point.vy - point.y * 0.005 * alpha)
      point.x += point.vx
      point.y += point.vy
    }

    alpha *= 0.957

    return alpha >= 0.012
  }

  function bounds() {
    if (!points.size) return { x: 0, y: 0, width: 1, height: 1 }
    let left = Infinity
    let top = Infinity
    let right = -Infinity
    let bottom = -Infinity

    for (const point of points.values()) {
      left = Math.min(left, point.x - point.radius)
      right = Math.max(right, point.x + point.radius)
      top = Math.min(top, point.y - point.radius)
      bottom = Math.max(bottom, point.y + point.radius)
    }

    return { x: left, y: top, width: right - left, height: bottom - top }
  }

  function drag(id: string, x: number, y: number) {
    const point = points.get(id)

    if (!point || !Number.isFinite(x) || !Number.isFinite(y)) return
    pinned = point
    point.x = x
    point.y = y
    point.vx = 0
    point.vy = 0
    alpha = Math.max(alpha, 0.6)
  }

  function release(id: string) {
    if (!pinned || pinned !== points.get(id)) return
    pinned = undefined
    alpha = Math.max(alpha, 0.48)
  }

  function settle() {
    while (tick()) {
      /* Run to the same resting state without scheduling animation. */
    }
  }

  return { points, update, tick, drag, release, bounds, settle }
}
