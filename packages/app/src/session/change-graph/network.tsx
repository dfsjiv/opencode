import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, untrack } from "solid-js"
import { createForceSimulation } from "./force"
import { compactTitle } from "./labels"
import type { GraphEdge, GraphModel, GraphNode } from "./layout"
import "./network.css"

export type NetworkControls = {
  zoomBy: (factor: number) => void
  fit: () => void
  focus: (id: string) => void
}

type Point = { x: number; y: number }

type Camera = Point & { scale: number }

type Label = { node: GraphNode; width: number; height: number; priority: number }

type Gesture = {
  pointer: number
  start: Point
  origin: Point
  node?: string
  moved: boolean
}

const clampScale = (value: number) => Math.min(4, Math.max(0.1, value))

const edgeID = (edge: GraphEdge) => JSON.stringify([edge.type, edge.from, edge.to])

// Only IDs, radii and springs affect the force simulation. Streaming transcript
// text and operation status still update their labels and accessibility attributes.
function sameLayout(graph: GraphModel, previous: GraphModel) {
  if (graph.nodes.length !== previous.nodes.length || graph.edges.length !== previous.edges.length) return false

  return (
    graph.nodes.every((node, i) => node.id === previous.nodes[i]!.id && node.radius === previous.nodes[i]!.radius) &&
    graph.edges.every((edge, i) => {
      const old = previous.edges[i]!

      return edge.from === old.from && edge.to === old.to && edge.type === old.type
    })
  )
}

function labelFor(node: GraphNode) {
  if (node.branches?.length) return compactTitle(node.branches.join(" · "), 24)

  return compactTitle(node.title, node.kind === "operation" ? 22 : 28)
}

function shortClock(value: number) {
  const date = new Date(value)
  const hh = String(date.getHours()).padStart(2, "0")
  const mm = String(date.getMinutes()).padStart(2, "0")

  return `${hh}:${mm}`
}

function sublabelFor(node: GraphNode, opsLabel: string, filesLabel: string) {
  if (node.kind === "task") {
    const parts: string[] = []

    if (node.order !== undefined) parts.push(`#${node.order}`)

    if (node.time !== undefined) parts.push(shortClock(node.time))

    if ((node.opCount ?? 0) > 0) parts.push(`${node.opCount} ${opsLabel}`)

    if ((node.fileCount ?? 0) > 0) parts.push(`${node.fileCount} ${filesLabel}`)

    return parts.join(" · ")
  }

  if (node.kind === "commit") {
    const parts: string[] = []

    if (node.shortHash) parts.push(node.shortHash)

    if (node.time !== undefined) parts.push(shortClock(node.time))

    return parts.join(" · ")
  }

  if (node.kind === "operation") {
    const parts = [node.caption]

    if ((node.fileCount ?? 0) > 0) parts.push(`${node.fileCount} ${filesLabel}`)

    return parts.join(" · ")
  }

  return ""
}

function estimateTextWidth(text: string, cjk: number, latin: number) {
  return Array.from(text).reduce((sum, char) => sum + (char.codePointAt(0)! > 255 ? cjk : latin), 4)
}

export function ChangeNetwork(props: {
  graph: GraphModel
  selected?: string
  matches?: ReadonlySet<string>
  opsLabel: string
  filesLabel: string
  onSelect: (id: string) => void
  onZoom: (scale: number) => void
  bind: (controls: NetworkControls) => void
}) {
  let svg!: SVGSVGElement
  let plane!: SVGGElement
  let size = { width: 0, height: 0 }
  let camera: Camera = { x: 0, y: 0, scale: 1 }
  let followBounds = true
  let reduced = false
  let gesture: Gesture | undefined
  let frame = 0
  const simulation = createForceSimulation()
  const groups = new Map<string, SVGGElement>()
  const lines = new Map<string, SVGLineElement>()
  const texts = new Map<string, SVGTextElement>()
  const [hover, setHover] = createSignal<string>()
  const [focusID, setFocusID] = createSignal<string>()

  const active = createMemo(() => {
    const over = hover()

    if (over && props.graph.byID.has(over)) return over
    const focused = focusID()

    return focused && props.graph.byID.has(focused) ? focused : props.selected
  })

  const edges = createMemo(() => new Map(props.graph.edges.map((edge) => [edgeID(edge), edge])))

  const neighbors = createMemo(() => {
    const id = active()
    const adjacent = new Set<string>()

    for (const edge of props.graph.edges) {
      if (edge.from === id) adjacent.add(edge.to)

      if (edge.to === id) adjacent.add(edge.from)
    }

    return adjacent
  })

  function labelPriority(node: GraphNode) {
    if (node.id === active()) return 9

    if (node.id === props.selected) return 8

    if (props.matches?.has(node.id)) return 7

    if (node.branches?.length) return 6

    if (node.kind === "worktree") return 5

    if (node.kind === "task") return 4

    if (neighbors().has(node.id)) return 3

    return node.isMerge ? 2 : 1
  }

  const labels = createMemo(() => {
    const graph = props.graph
    const result: Label[] = []

    for (const node of graph.nodes) {
      const priority = labelPriority(node)

      if (props.matches && !props.matches.has(node.id) && priority < 8) continue

      if (priority < 2 && graph.nodes.length > 14) continue
      const text = labelFor(node)
      const sub = sublabelFor(node, props.opsLabel, props.filesLabel)
      // The estimate deliberately leaves breathing room around mixed CJK and Latin labels.
      const width = Math.max(estimateTextWidth(text, 12, 7), sub ? estimateTextWidth(sub, 10, 6) : 0)
      result.push({ node, width, height: sub ? 29 : 16, priority })
    }

    return result.sort((a, b) => b.priority - a.priority)
  })

  const dotGrid = new Map<number, { id: string; x: number; y: number; r: number }[]>()
  const dotPool: { id: string; x: number; y: number; r: number }[][] = []
  const placed: { x: number; y: number; right: number; bottom: number }[] = []
  const visible = new Set<string>()
  const dotCellSize = 96
  const dotCellKey = (cx: number, cy: number) => (cx + 16384) * 32768 + (cy + 16384)

  // Place text in screen space. Only the most useful labels that fit between the dots are painted.
  function paintLabels() {
    placed.length = 0
    visible.clear()

    for (const bucket of dotGrid.values()) {
      bucket.length = 0
      dotPool.push(bucket)
    }

    dotGrid.clear()
    let maxDotRadius = 0

    for (const node of props.graph.nodes) {
      const q = simulation.points.get(node.id)

      if (!q) continue
      const x = q.x * camera.scale + camera.x
      const y = q.y * camera.scale + camera.y
      const r = node.radius * camera.scale + 2

      if (x + r < 0 || x - r > size.width || y + r < 0 || y - r > size.height) continue

      if (r > maxDotRadius) maxDotRadius = r
      const key = dotCellKey(Math.floor(x / dotCellSize), Math.floor(y / dotCellSize))
      const bucket = dotGrid.get(key)

      if (bucket) {
        bucket.push({ id: node.id, x, y, r })
      } else {
        const next = dotPool.pop() ?? []
        next.push({ id: node.id, x, y, r })
        dotGrid.set(key, next)
      }
    }

    function overlapsDot(selfID: string, left: number, top: number, right: number, bottom: number) {
      const minX = Math.floor((left - maxDotRadius) / dotCellSize)
      const maxX = Math.floor((right + maxDotRadius) / dotCellSize)
      const minY = Math.floor((top - maxDotRadius) / dotCellSize)
      const maxY = Math.floor((bottom + maxDotRadius) / dotCellSize)

      for (let gx = minX; gx <= maxX; gx++) {
        for (let gy = minY; gy <= maxY; gy++) {
          const bucket = dotGrid.get(dotCellKey(gx, gy))

          if (!bucket) continue

          for (const dot of bucket) {
            if (dot.id === selfID) continue

            if (dot.x + dot.r > left && dot.x - dot.r < right && dot.y + dot.r > top && dot.y - dot.r < bottom) {
              return true
            }
          }
        }
      }

      return false
    }

    const limit = Math.max(3, Math.min(24, Math.round((size.width * size.height) / 23000)))

    for (const { node, priority, width, height } of labels()) {
      if (placed.length >= limit) break
      const point = simulation.points.get(node.id)
      const text = texts.get(node.id)

      if (!point || !text) continue
      const cx = point.x * camera.scale + camera.x
      const cy = point.y * camera.scale + camera.y
      const gap = node.radius * camera.scale + 8

      if (cx < 0 || cx > size.width || cy < 0 || cy > size.height) continue

      const positions = [
        { x: cx - width / 2, y: cy + gap },
        { x: cx - width / 2, y: cy - gap - height },
        { x: cx + gap, y: cy - height / 2 },
        { x: cx - width - gap, y: cy - height / 2 },
      ]

      for (const p of positions) {
        const right = p.x + width
        const bottom = p.y + height

        if (p.x < 3 || right > size.width - 3 || p.y < 1 || bottom > size.height - 1) continue

        if (
          placed.some((box) => p.x < box.right + 4 && right + 4 > box.x && p.y < box.bottom + 3 && bottom + 3 > box.y)
        )
          continue

        // An active label has precedence. Other labels should never cover an interactive dot.
        if (priority < 8 && overlapsDot(node.id, p.x, p.y, right, bottom)) continue
        visible.add(node.id)
        placed.push({ ...p, right, bottom })
        const tx = String(Math.round(p.x + width / 2))
        const ty = String(Math.round(p.y + 12))

        if (text.getAttribute("x") !== tx) {
          text.setAttribute("x", tx)

          for (let i = 0; i < text.children.length; i++) text.children[i]?.setAttribute("x", tx)
        }

        if (text.getAttribute("y") !== ty) text.setAttribute("y", ty)

        break
      }
    }

    for (const [id, text] of texts) {
      const next = visible.has(id) ? "visible" : "hidden"

      if (text.style.visibility !== next) text.style.visibility = next
    }
  }

  let tickCount = 0

  function paint(refit = false, renderLabels = true) {
    if (!plane) return

    for (const [id, element] of groups) {
      const point = simulation.points.get(id)

      if (!point) continue
      const next = `translate(${Math.round(point.x * 10) / 10} ${Math.round(point.y * 10) / 10})`

      if (element.getAttribute("transform") !== next) element.setAttribute("transform", next)
    }

    for (const [id, element] of lines) {
      const edge = edges().get(id)

      if (!edge) continue
      const a = simulation.points.get(edge.from)
      const b = simulation.points.get(edge.to)

      if (!a || !b) continue
      const x1 = String(Math.round(a.x * 10) / 10)
      const y1 = String(Math.round(a.y * 10) / 10)
      const x2 = String(Math.round(b.x * 10) / 10)
      const y2 = String(Math.round(b.y * 10) / 10)

      if (element.getAttribute("x1") !== x1) element.setAttribute("x1", x1)

      if (element.getAttribute("y1") !== y1) element.setAttribute("y1", y1)

      if (element.getAttribute("x2") !== x2) element.setAttribute("x2", x2)

      if (element.getAttribute("y2") !== y2) element.setAttribute("y2", y2)
    }

    if (refit && followBounds) fit()
    else if (renderLabels) paintLabels()
  }

  function updateCamera(next: Camera) {
    const changed = next.scale !== camera.scale
    camera = next

    if (changed) props.onZoom(camera.scale)
    plane.setAttribute("transform", `translate(${camera.x} ${camera.y}) scale(${camera.scale})`)
    paintLabels()
  }

  function fit() {
    followBounds = true

    if (!size.width || !size.height || !simulation.points.size) return
    const box = simulation.bounds()
    const inset = Math.min(60, size.width * 0.13, size.height * 0.14)

    const scale = clampScale(
      Math.min(
        1.55,
        (size.width - 2 * inset) / Math.max(1, box.width),
        (size.height - 2 * inset) / Math.max(1, box.height),
      ),
    )

    updateCamera({
      x: size.width / 2 - (box.x + box.width / 2) * scale,
      y: size.height / 2 - (box.y + box.height / 2) * scale,
      scale,
    })
  }

  function zoomBy(factor: number, anchor: Point = { x: size.width / 2, y: size.height / 2 }) {
    followBounds = false
    const scale = clampScale(camera.scale * factor)
    const ratio = scale / camera.scale
    updateCamera({ scale, x: anchor.x - (anchor.x - camera.x) * ratio, y: anchor.y - (anchor.y - camera.y) * ratio })
  }

  function reveal(id: string) {
    const point = simulation.points.get(id)

    if (!point) return
    const x = point.x * camera.scale + camera.x
    const y = point.y * camera.scale + camera.y

    if (x < 20 || x > size.width - 20 || y < 20 || y > size.height - 20) {
      followBounds = false
      updateCamera({
        ...camera,
        x: size.width / 2 - point.x * camera.scale,
        y: size.height / 2 - point.y * camera.scale,
      })
    }
  }

  function focus(id: string) {
    reveal(id)
    groups.get(id)?.focus({ preventScroll: true })
  }

  function animate() {
    if (frame || !svg) return

    if (reduced) {
      simulation.settle()
      paint(true)

      return
    }

    const step = () => {
      frame = 0
      const running = simulation.tick()
      tickCount++

      if (running) frame = requestAnimationFrame(step)
      paint(!running, !running || tickCount % 2 === 0)
    }

    frame = requestAnimationFrame(step)
  }

  function localPoint(event: { clientX: number; clientY: number }): Point {
    const rect = svg.getBoundingClientRect()

    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function press(event: PointerEvent) {
    if (gesture || !event.isPrimary || event.button !== 0) return
    const group = event.target instanceof Element ? event.target.closest<SVGGElement>(".cg-network-node") : undefined
    const node = group?.dataset.nodeId
    const point = node ? simulation.points.get(node) : undefined
    const start = localPoint(event)
    gesture = {
      pointer: event.pointerId,
      start,
      origin: point ? { x: point.x, y: point.y } : { x: camera.x, y: camera.y },
      node,
      moved: false,
    }
    const target = group ?? svg
    target.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.pointer) return
    const point = localPoint(event)
    const dx = point.x - gesture.start.x
    const dy = point.y - gesture.start.y

    if (!gesture.moved && dx * dx + dy * dy < 16) return
    gesture.moved = true
    followBounds = false
    svg.classList.add("cg-network-dragging")

    if (gesture.node) {
      simulation.drag(gesture.node, gesture.origin.x + dx / camera.scale, gesture.origin.y + dy / camera.scale)

      if (!reduced) animate()
      paint()
    } else {
      updateCamera({ ...camera, x: gesture.origin.x + dx, y: gesture.origin.y + dy })
    }
  }

  function end(pointer?: number, activate = false) {
    if (!gesture || (pointer !== undefined && gesture.pointer !== pointer)) return
    const current = gesture
    gesture = undefined
    svg.classList.remove("cg-network-dragging")

    if (current.node && current.moved) {
      simulation.release(current.node)
      animate()
    } else if (activate && current.node) props.onSelect(current.node)
  }

  function wheel(event: WheelEvent) {
    event.preventDefault()

    if (gesture) return
    const unit = [1, 16, size.height][event.deltaMode] ?? 1
    zoomBy(Math.exp(Math.max(-1, Math.min(1, -event.deltaY * unit * 0.0025))), localPoint(event))
  }

  function nodeKey(event: KeyboardEvent, id: string) {
    if (event.key !== " " && event.key !== "Enter") return
    event.preventDefault()
    event.stopPropagation()

    if (!event.repeat) props.onSelect(id)
  }

  createEffect(
    on(
      () => props.graph,
      (graph, previous) => {
        if (previous && sameLayout(graph, previous)) return
        simulation.update(graph)
        paint(true)
        animate()
      },
    ),
  )
  createEffect(on(labels, () => paintLabels()))

  onMount(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)")

    const motion = () => {
      reduced = media.matches

      if (!reduced) return
      cancelAnimationFrame(frame)
      frame = 0
      simulation.settle()
      paint(true)
    }

    motion()
    media.addEventListener("change", motion)

    const resize = () => {
      const previous = size
      const rect = svg.getBoundingClientRect()
      size = { width: rect.width, height: rect.height }

      if (followBounds) fit()
      else
        updateCamera({
          ...camera,
          x: camera.x + (size.width - previous.width) / 2,
          y: camera.y + (size.height - previous.height) / 2,
        })
    }

    const observer = new ResizeObserver(resize)
    observer.observe(svg)
    resize()
    const blur = () => end()
    window.addEventListener("blur", blur)
    svg.addEventListener("wheel", wheel, { passive: false })
    props.bind({ fit, zoomBy, focus })
    onCleanup(() => {
      observer.disconnect()
      media.removeEventListener("change", motion)
      window.removeEventListener("blur", blur)
      svg.removeEventListener("wheel", wheel)
      cancelAnimationFrame(frame)
    })
  })

  return (
    <svg
      ref={svg}
      class="cg-network-stage"
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={(e) => end(e.pointerId, true)}
      onPointerCancel={(e) => end(e.pointerId)}
      onLostPointerCapture={(e) => end(e.pointerId)}
    >
      <g class="cg-network-camera" ref={plane}>
        <g aria-hidden="true" class="cg-network-links">
          <For each={[...edges().keys()]}>
            {(key) => {
              const edge = edges().get(key)!
              onCleanup(() => lines.delete(key))

              return (
                <line
                  ref={(el) => lines.set(key, el)}
                  class={`cg-network-edge cg-network-${edge.type}`}
                  classList={{
                    "cg-network-active-edge": active() === edge.from || active() === edge.to,
                    "cg-network-filtered":
                      !!props.matches && !props.matches.has(edge.from) && !props.matches.has(edge.to),
                  }}
                />
              )
            }}
          </For>
        </g>
        <For each={props.graph.nodes.map((node) => node.id)}>
          {(id) => {
            const initial = untrack(() => props.graph.byID.get(id)!)
            const node = () => props.graph.byID.get(id) ?? initial
            onCleanup(() => groups.delete(id))

            return (
              <g
                role="button"
                tabindex="0"
                ref={(el) => groups.set(id, el)}
                data-node-id={id}
                class={`cg-network-node cg-network-${node().kind}`}
                classList={{
                  "cg-network-related": neighbors().has(id),
                  "cg-network-failed": node().status === "error",
                  "cg-network-filtered": !!props.matches && !props.matches.has(id),
                }}
                aria-label={compactTitle(node().title, 72)}
                aria-pressed={props.selected === id}
                aria-expanded={node().kind === "task" && node().opCount ? !!node().expanded : undefined}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch" && !gesture) setHover(id)
                }}
                onPointerLeave={() => setHover((old) => (old === id ? undefined : old))}
                onFocus={(e) => {
                  setFocusID(id)

                  if (e.currentTarget.matches(":focus-visible")) reveal(id)
                }}
                onBlur={() => setFocusID((old) => (old === id ? undefined : old))}
                onKeyDown={(e) => nodeKey(e, id)}
                onClick={(e) => {
                  // Pointer taps are handled on release so capture, motion and SVG retargeting
                  // cannot turn a drag into a click. Assistive activation can send a click alone.
                  if (e.detail === 0) props.onSelect(id)
                }}
              >
                <title>{compactTitle(node().title, 72)}</title>
                <circle class="cg-network-hit" r={Math.max(14, node().radius + 5)} />
                <circle class="cg-network-ring" r={node().radius + 4} />
                <circle class="cg-network-disc" r={node().radius} />
                <circle class="cg-network-core" r={Math.max(1.8, node().radius / 4)} />
              </g>
            )
          }}
        </For>
      </g>
      <g class="cg-network-labels" aria-hidden="true">
        <For each={labels().map((item) => item.node.id)}>
          {(id) => {
            const node = () => props.graph.byID.get(id)
            const sub = () => (node() ? sublabelFor(node()!, props.opsLabel, props.filesLabel) : "")
            onCleanup(() => texts.delete(id))

            return (
              <text
                ref={(el) => texts.set(id, el)}
                text-anchor="middle"
                classList={{ "cg-network-active-label": id === active() }}
              >
                <tspan dy="0">{node() ? labelFor(node()!) : ""}</tspan>
                {sub() ? (
                  <tspan class="cg-network-sublabel" dy="13">
                    {sub()}
                  </tspan>
                ) : null}
              </text>
            )
          }}
        </For>
      </g>
    </svg>
  )
}
