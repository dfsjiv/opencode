import { expect, type Locator, type Page } from "@playwright/test"
import type { OpenCodeClient } from "@opencode/client"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

const check = expect.configure({ timeout: 25_000 })

async function captureGraph(page: Page, file: string) {
  await page.bringToFront()
  const session = await page.context().newCDPSession(page)

  try {
    // Capture the rendered surface directly; Electron may throttle animation-frame callbacks
    // used by Playwright's screenshot preparation when the developer window loses focus.
    const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true })
    await writeFile(file, Buffer.from(data, "base64"))
  } finally {
    await session.detach()
  }
}

async function checkDockResize(page: Page, artifacts: string) {
  const dock = page.locator('[data-slot="session-change-graph-side"]')
  await page.setViewportSize({ width: 1600, height: 840 })
  await check(dock).toBeVisible()
  // Let ResizeObserver deliver the wide layout before the divider snapshots its drag bounds.
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  const handle = dock.locator('[data-component="resize-handle"]').first()
  const width = () => dock.evaluate((el) => Math.round(el.getBoundingClientRect().width))
  // Exercise an explicit drag that fits the wide layout and must clamp at 900px.
  const preferredWidth = 1000
  const delta = preferredWidth - (await width())
  const start = await handle.evaluate((element) => element.getBoundingClientRect().x)
  await handle.dispatchEvent("pointerdown", { pointerId: 33, button: 0, clientX: start, clientY: 300 })
  await page.evaluate((x) => {
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 33, clientX: x, clientY: 300 }))
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 33, button: 0, clientX: x, clientY: 300 }))
  }, start - delta)

  await check.poll(width).toBe(preferredWidth)
  await page.setViewportSize({ width: 900, height: 840 })
  const chat = page.getByRole("textbox", { name: "Prompt", exact: true })
  await check(chat).toBeEditable()
  const chatWidth = () => dock.evaluate((el) => Math.round(el.previousElementSibling!.getBoundingClientRect().width))
  await check.poll(chatWidth).toBeGreaterThanOrEqual(400)
  expect(await width()).toBeLessThanOrEqual(500)
  await check.poll(() => chat.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(200)
  await captureGraph(page, join(artifacts, "docked-900.png"))
  console.log(`900px window: chat ${await chatWidth()}px, graph ${await width()}px.`)

  await page.setViewportSize({ width: 1600, height: 840 })
  await check.poll(width).toBe(preferredWidth)
  await page.setViewportSize({ width: 1320, height: 840 })
}

// Use the rendered circle for pointer input. Its label can extend the SVG group's bounding box.
async function centerOfNode(node: Locator) {
  const circle = node.locator("circle.cg-network-disc")
  await check(circle).toBeVisible()

  return circle.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const group = element.closest(".cg-network-node")

    if (!group?.contains(document.elementFromPoint(x, y))) throw new Error("Graph node is outside the hit area")

    return { x, y }
  })
}

async function changeCamera(page: Page, canvas: Locator, dragNode: Locator, tapNode: Locator, detail: Locator) {
  const stage = canvas.locator("svg.cg-network-stage")
  const camera = stage.locator(".cg-network-camera")

  const matrix = () =>
    camera.evaluate((element: SVGGraphicsElement) => {
      const m = element.getScreenCTM()!

      return { x: m.e, y: m.f, scale: m.a }
    })

  const background = await stage.evaluate((svg) => {
    const rect = svg.getBoundingClientRect()

    for (const yFraction of [0.12, 0.84, 0.42]) {
      for (const xFraction of [0.12, 0.74, 0.4]) {
        const x = rect.x + rect.width * xFraction
        const y = rect.y + rect.height * yFraction
        const el = document.elementFromPoint(x, y)

        if (el && svg.contains(el) && !el.closest('[role="button"]')) return { x, y }
      }
    }

    throw new Error("No graph background available for panning")
  })

  // An independent touch contact sends trusted Chromium pointer events in the desktop
  // window even while the workstation's mouse is in use elsewhere.
  const input = await page.context().newCDPSession(page)
  await input.send("Emulation.setTouchEmulationEnabled", { enabled: true })

  const touch = (type: "touchStart" | "touchMove" | "touchEnd", point?: { x: number; y: number }) =>
    input.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ ...point, id: 1 }] : [] })

  try {
    await touch("touchStart", await centerOfNode(tapNode))
    await touch("touchEnd")
    await check(tapNode).toHaveAttribute("aria-pressed", "true")
    const initial = await matrix()
    await touch("touchStart", background)
    await touch("touchMove", { x: background.x + 57, y: background.y + 29 })
    await touch("touchEnd")
    await check.poll(async () => (await matrix()).x - initial.x).toBeGreaterThan(35)
    await check.poll(async () => (await matrix()).y - initial.y).toBeGreaterThan(15)

    // Move away from the top end of the zoom range before checking wheel zoom.
    await canvas.getByRole("button", { name: "Zoom out", exact: true }).press("Enter")
    await check.poll(async () => (await matrix()).scale).toBeLessThan(initial.scale)
    const zoomedOut = await matrix()
    // An occluded Electron window can wait indefinitely for Chromium's compositor to acknowledge
    // a CDP wheel packet. Exercise the graph's native wheel listener at the same screen coordinates.
    await stage.dispatchEvent("wheel", {
      clientX: background.x,
      clientY: background.y,
      deltaY: -200,
      bubbles: true,
      cancelable: true,
    })
    await check.poll(async () => (await matrix()).scale).toBeGreaterThan(zoomedOut.scale * 1.02)
    await canvas.getByRole("button", { name: "Fit graph", exact: true }).press("Enter")
    // Fit must bring every node back into the graph pane after moving the camera.
    await check
      .poll(() =>
        stage.evaluate((svg) => {
          const bounds = svg.getBoundingClientRect()

          return Array.from(svg.querySelectorAll("circle.cg-network-disc")).every((node) => {
            const r = node.getBoundingClientRect()

            return (
              r.left >= bounds.left - 1 &&
              r.top >= bounds.top - 1 &&
              r.right <= bounds.right + 1 &&
              r.bottom <= bounds.bottom + 1
            )
          })
        }),
      )
      .toBe(true)

    const selected = await detail.getByRole("heading", { level: 2 }).innerText()
    const cameraBeforeDrag = await matrix()
    const start = await centerOfNode(dragNode)
    await touch("touchStart", start)
    await touch("touchMove", { x: start.x + 50, y: start.y + 32 })
    await check
      .poll(async () => {
        const current = await centerOfNode(dragNode)

        return Math.hypot(current.x - start.x - 50, current.y - start.y - 32)
      })
      .toBeLessThan(14)
    await touch("touchEnd")
    await check(detail.getByRole("heading", { level: 2 })).toHaveText(selected)
    const end = await matrix()
    expect(Math.hypot(end.x - cameraBeforeDrag.x, end.y - cameraBeforeDrag.y)).toBeLessThan(2)
  } finally {
    await input.send("Emulation.setTouchEmulationEnabled", { enabled: false })
    await input.detach()
  }

  console.log("Graph camera and node drag passed.")
}

export async function runChangeGraphSmoke(
  page: Page,
  api: OpenCodeClient,
  fixture: { primary: string; secondary: string },
  env: Record<string, string>,
  artifacts: string,
) {
  // Keep the target at a deterministic coordinate between reading its bounds and sending
  // native pointer input. The force tests also exercise the animated integration ticks.
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" })
  // Electron throttles hidden windows. This regression exercises a visible, interactive session.
  const focus = await page.context().newCDPSession(page)
  await focus.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await page.setViewportSize({ width: 1320, height: 840 })
  await page.bringToFront()

  const git = (...args: string[]) => {
    const result = Bun.spawnSync({
      cmd: ["git", ...args],
      cwd: fixture.primary,
      env: {
        ...env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(env.OPENCODE_TEST_HOME, "gitconfig"),
        GIT_AUTHOR_NAME: "Graph QA",
        GIT_COMMITTER_NAME: "Graph QA",
        GIT_AUTHOR_EMAIL: "qa@localhost",
        GIT_COMMITTER_EMAIL: "qa@localhost",
      },
    })

    if (result.exitCode !== 0) throw new Error(result.stderr.toString())

    return result.stdout.toString().trim()
  }

  git("switch", "-c", "idea-a")
  await writeFile(join(fixture.primary, "idea-a.txt"), "A first prototype\n")
  git("add", "idea-a.txt")
  const output = git("commit", "-m", "Try idea A")
  const a = git("rev-parse", "HEAD")
  git("switch", "-c", "idea-b", "main")
  await writeFile(join(fixture.primary, "idea-b.txt"), "A second prototype\n")
  git("add", "idea-b.txt")
  git("commit", "-m", "Try idea B")
  const b = git("rev-parse", "HEAD")
  git("switch", "main")
  git("merge", "--ff-only", "idea-b")
  git("merge", "--no-ff", "idea-a", "-m", "Combine both ideas")
  await writeFile(join(fixture.primary, "pending.txt"), "Only in the main worktree\n")

  const location = { directory: fixture.primary }
  const directory = fixture.primary
  const template = await api.session.create({ location, title: "Graph QA template" })
  const title = "Change graph inspection"
  const request = "Implement the first prototype"
  const operation = "Commit the first prototype"

  const session = await api.experimental.session.import({
    location,
    info: { ...template, id: "ses_graphinspection", title },
    messages: [
      { type: "user", id: "msg_graph_request", text: request, time: { created: 1 } },
      {
        type: "assistant",
        id: "msg_graph_reply",
        agent: "build",
        model: { providerID: "fixture", id: "fixture" },
        time: { created: 2, completed: 3 },
        content: [
          {
            type: "tool",
            name: "shell",
            id: "graph_commit",
            time: { created: 2, ran: 2, completed: 3 },
            state: {
              status: "completed",
              input: { command: 'git commit -m "Try idea A"', workdir: directory, description: operation },
              content: [{ type: "text", text: output }],
              metadata: { exit: 0 },
            },
          },
        ],
      },
    ],
  })

  const other = await api.session.create({
    location: { directory: fixture.secondary },
    title: "Detached graph inspection",
  })

  const history = await api.experimental.vcs.history({ location })
  expect(history.data.commits.find((commit) => commit.hash === history.data.head)?.parents).toEqual([b, a])
  expect(history.data.commits.find((commit) => commit.hash === a)?.branches).toContain("idea-a")
  expect(history.data.commits.find((commit) => commit.hash === b)?.branches).toContain("idea-b")

  // Electron can throttle animation frames while the developer is working in another window.
  const click = async (target: Locator) => {
    await check(target).toBeVisible()

    if (await target.evaluate((element) => element instanceof SVGElement)) await target.press("Enter")
    else await target.evaluate((element: HTMLElement) => element.click())
  }

  const button = (name: string) => page.getByRole("button", { name, exact: true })

  const open = async (name: string) => {
    await click(button("Home"))
    await click(page.getByRole("button", { name: new RegExp(name) }))
    // The first session mount also loads a cold Vite bundle and attaches its backend location.
    await button("Project change graph").waitFor({ state: "visible", timeout: 90_000 })
    await click(button("Project change graph"))
    await check(page.getByRole("heading", { name: "Project change graph", exact: true })).toBeVisible()
  }

  await open(session.title!)
  const canvas = page.getByRole("region", { name: "Change graph", exact: true })
  const node = (name: string) => canvas.getByRole("button", { name, exact: true })
  const detail = page.getByRole("region", { name: "Details", exact: true })
  await check(node("Try idea A")).toBeVisible()
  await check(node("Try idea B")).toBeVisible()
  await checkDockResize(page, artifacts)
  await click(node("Working tree"))
  await check(detail).toContainText("pending.txt")
  await writeFile(join(fixture.primary, "live.txt"), "Created while the graph was open\n")
  git("add", "live.txt")
  const liveCommit = "Commit while the graph is open"
  const started = Date.now()
  git("commit", "-m", liveCommit)
  await check(node(liveCommit)).toBeVisible()
  console.log(`New commit appeared without refresh after ${Date.now() - started}ms.`)
  await check(node("Working tree")).toHaveAttribute("aria-pressed", "true")
  await click(node(liveCommit))
  await check(detail).toContainText(git("rev-parse", "HEAD"))
  await check(detail).toContainText("live.txt")
  await captureGraph(page, join(artifacts, "live-commit.png"))
  await click(button("Full screen"))
  await click(node("Combine both ideas"))
  await check(detail.getByRole("button", { name: a.slice(0, 8) })).toBeVisible()
  await check(detail.getByRole("button", { name: b.slice(0, 8) })).toBeVisible()
  await check(detail).toContainText("idea-a.txt")
  await click(detail.locator("summary").filter({ hasText: "idea-a.txt" }))
  await check(detail.getByText(/\+A first prototype/)).toBeVisible()
  await check(detail).not.toContainText("idea-b.txt")
  await click(node("Try idea A"))
  await check(detail).toContainText(request)
  await click(node(request))
  await check(detail).toContainText("Try idea A")
  await click(node(operation))
  await check(detail).toContainText('git commit -m "Try idea A"')
  await check(detail).toContainText(output.split(/\r?\n/)[0]!)
  await captureGraph(page, join(artifacts, "change-graph.png"))
  await click(node("Working tree"))
  await check(detail).toContainText("pending.txt")
  await page.reload({ waitUntil: "domcontentloaded" })
  await check(node("Combine both ideas")).toBeVisible()
  await click(button("Back to session"))
  await check(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  await open(other.title!)
  await check(node("Try idea A")).toBeVisible()
  await check(node(request)).toHaveCount(0)
  await click(node("Working tree"))
  await check(detail.getByText("No file changes.", { exact: true })).toBeVisible()
  await check(detail).not.toContainText("pending.txt")

  const boundary = join(artifacts, "outside-repository")
  const standalone = { directory: join(boundary, "notes") }
  await mkdir(standalone.directory, { recursive: true })
  // The fixtures all live inside this repository's tmp. Stop Git discovery at the fixture boundary.
  await writeFile(join(boundary, ".git"), "gitdir: unavailable-fixture-repository\n")
  expect((await api.experimental.vcs.history({ location: standalone })).data.git).toBe(false)
  const standaloneTemplate = await api.session.create({ title: "Standalone graph template", location: standalone })
  const intro = "验收侧边栏的导航体验"

  const original =
    intro + "\n\n" + "Record the result of each usability check. ".repeat(12) + "End of the complete request."

  const sampleTime = Date.now() - 20_000

  const readPair = (id: string, started: number) => ({
    type: "assistant",
    id,
    agent: "build",
    model: { providerID: "fixture", id: "fixture" },
    time: { created: started, completed: started + 1 },
    content: ["README.md", "notes.md"].map((name, index) => ({
      type: "tool",
      id: "read_" + index,
      name: "read",
      time: { created: started, completed: started + 1 },
      state: { status: "completed", input: { description: name }, content: [{ type: "text", text: name }] },
    })),
  })

  const notes = await api.experimental.session.import({
    location: standalone,
    info: { ...standaloneTemplate, id: "ses_graphnotebook", title: "Navigation notebook" },
    messages: [
      { type: "user", id: "msg_alternative", text: "探索键盘操作", time: { created: sampleTime } },
      readPair("msg_keys_result", sampleTime + 1),
      { type: "user", id: "msg_layout", text: "对比两种菜单布局", time: { created: sampleTime + 3 } },
      readPair("msg_layout_result", sampleTime + 4),
      { type: "user", id: "msg_notes", text: original, time: { created: sampleTime + 6 } },
      {
        type: "assistant",
        id: "msg_eight_steps",
        agent: "build",
        model: { providerID: "fixture", id: "fixture" },
        time: { created: sampleTime + 7, completed: sampleTime + 16 },
        content: Array.from({ length: 8 }, (_, i) => ({
          type: "tool",
          name: "execute",
          id: "check_" + i,
          time: { created: sampleTime + 7 + i, ran: sampleTime + 7 + i, completed: sampleTime + 8 + i },
          state: {
            status: "completed",
            input: {},
            content: [{ type: "text", text: "Navigation check " + (i + 1) + " complete" }],
          },
        })),
      },
    ],
  })

  await open(notes.title!)
  await click(button("Full screen"))
  await check(canvas.getByText("This directory is outside a Git worktree.", { exact: true })).toBeVisible()
  const promptNode = canvas.getByRole("button", { name: new RegExp("^" + intro) })
  await click(promptNode)
  await check(detail.getByRole("heading", { level: 2 })).toHaveText(intro)
  const full = detail.locator("details").filter({ has: page.getByText("Full request", { exact: true }) })
  await click(full.locator("summary"))
  await check(full).toContainText("End of the complete request.")
  await click(full.locator("summary"))
  await check(canvas.locator("g.cg-network-node")).toHaveCount(15)
  await check(canvas.locator("line.cg-network-activity")).toHaveCount(12)
  await check(node("Working tree")).toHaveCount(0)
  await captureGraph(page, join(artifacts, "activity-network.png"))
  await click(node("execute #8"))
  await check(detail.getByRole("heading", { level: 2 })).toHaveText("execute #8")
  await check(detail).toContainText("Navigation check 8 complete")
  await changeCamera(page, canvas, node("对比两种菜单布局"), node("探索键盘操作"), detail)
  await focus.detach()
  console.log(
    "Desktop change graph passed: both branches, merge diff, linked logs, drag, pan, zoom and fit, worktree isolation, reload, and an eight-operation task without Git.",
  )
}
