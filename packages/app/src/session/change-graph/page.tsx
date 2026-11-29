import type { FileDiffInfo } from "@opencode/client/promise"
import { Loader } from "@opencode/ui/loader"
import { sameDirectory } from "@opencode/util/path"
import { batch, createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { createExtensionLoad } from "@/settings/extension-load"
import {
  loadGraphActivity,
  resolveGraphCommit,
  type ActivityCursor,
  type GraphOperation,
  type GraphTask,
} from "./activity"
import { layoutGraph, type GraphCommit } from "./layout"
import { ChangeNetwork, type NetworkControls } from "./network"
import { ChangeTimeline } from "./timeline"
import { compactTitle } from "./labels"
import { usePlatform } from "@/runtime/platform/platform"
import "./page.css"

type Props = {
  directory: string
  sessionID: string
  docked?: boolean
  sessionUpdated?: number
  onToggleDock?: () => void
  onBack: () => void
}

type View<T> = { status: "ready"; value: T } | { status: "loading" } | { status: "error" }

const valueOf = <T,>(view: View<T>) => (view.status === "ready" ? view.value : undefined)

export function ChangeGraph(props: Props) {
  const server = useServerSDK()

  return (
    <Show when={JSON.stringify([server.url, props.directory, props.sessionID])} keyed>
      {(_identity) => <DirectoryGraph {...props} />}
    </Show>
  )
}

function LoadStatus(props: { status: "ready" | "loading" | "error"; error: string; retry: () => void }) {
  const language = useLanguage()

  return (
    <Switch>
      <Match when={props.status === "loading"}>
        <span class="cg-notice" role="status">
          <Loader aria-hidden="true" />
          {language.t("session.changeGraph.loading")}
        </span>
      </Match>
      <Match when={props.status === "error"}>
        <span class="cg-notice cg-notice-error" role="status">
          {props.error}
          <button type="button" class="cg-action" onClick={() => props.retry()}>
            {language.t("session.changeGraph.retry")}
          </button>
        </span>
      </Match>
    </Switch>
  )
}

function diffLineClass(line: string) {
  if (line.startsWith("@@")) return "cg-diff-hunk"

  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
    return "cg-diff-meta"
  }

  if (line.startsWith("+")) return "cg-diff-add"

  if (line.startsWith("-")) return "cg-diff-del"

  return "cg-diff-ctx"
}

function PatchView(props: { patch: string }) {
  const lines = createMemo(() => props.patch.split("\n"))

  return (
    <pre class="cg-code cg-diff">
      <For each={lines()}>{(line) => <span class={`cg-diff-line ${diffLineClass(line)}`}>{line || " "}</span>}</For>
    </pre>
  )
}

function FileChanges(props: { files: readonly FileDiffInfo[] }) {
  const language = useLanguage()

  return (
    <section class="cg-section">
      <div class="cg-section-head">
        <h3>{language.t("session.changeGraph.files")}</h3>
        <Show when={props.files.length > 0}>
          <span class="cg-badge">{props.files.length}</span>
        </Show>
      </div>
      <Show when={props.files.length} fallback={<p class="cg-empty">{language.t("session.changeGraph.noFiles")}</p>}>
        <div class="cg-file-list">
          <For each={props.files}>
            {(file) => (
              <details class="cg-file">
                <summary>
                  <span class="cg-file-chevron" aria-hidden="true">
                    ▸
                  </span>
                  <span class={`cg-status-pill cg-status-${file.status}`}>
                    {language.t(`session.changeGraph.${file.status}`)}
                  </span>
                  <span class="cg-path" title={file.file}>
                    {file.file}
                  </span>
                  <span class="cg-count">
                    <Show when={file.additions > 0}>
                      <span class="cg-count-add">+{file.additions}</span>
                    </Show>
                    <Show when={file.deletions > 0}>
                      <span class="cg-count-del">−{file.deletions}</span>
                    </Show>
                  </span>
                </summary>
                <div class="cg-file-body">
                  <Show
                    when={file.patch}
                    fallback={<p class="cg-empty">{language.t("session.changeGraph.noPatch")}</p>}
                  >
                    {(patch) => <PatchView patch={patch()} />}
                  </Show>
                  <Show when={file.more}>
                    <p class="cg-meta">{language.t("session.changeGraph.partial")}</p>
                  </Show>
                </div>
              </details>
            )}
          </For>
        </div>
      </Show>
    </section>
  )
}

function GitChanges(props: { directory: string; hash?: string; revision: number; head?: string }) {
  const server = useServerSDK()
  const language = useLanguage()

  const detail = createExtensionLoad({
    key: () => JSON.stringify([props.revision, props.head]),
    task: async (_, signal) => {
      const location = { directory: props.directory }

      if (props.hash) return (await server.api.experimental.vcs.commit({ location, hash: props.hash }, { signal })).data

      const result = await server.api.vcs.diff(
        { location, mode: "working", context: 3, untracked: "files" },
        { signal },
      )

      return { files: result.data, message: "" }
    },
  })

  const value = () => valueOf(detail.view())

  return (
    <>
      <LoadStatus
        status={detail.view().status}
        error={language.t("session.changeGraph.detailError")}
        retry={detail.retry}
      />
      <Show when={value()}>
        {(data) => (
          <>
            <Show when={data().message.trim().split("\n").slice(1).join("\n").trim()}>
              {(body) => <p class="cg-prose">{body()}</p>}
            </Show>
            <FileChanges files={data().files} />
          </>
        )}
      </Show>
    </>
  )
}

function FileNames(props: { files: readonly string[] }) {
  const language = useLanguage()

  return (
    <Show when={props.files.length}>
      <section class="cg-section">
        <div class="cg-section-head">
          <h3>{language.t("session.changeGraph.files")}</h3>
          <span class="cg-badge">{props.files.length}</span>
        </div>
        <ul class="cg-files">
          <For each={props.files}>{(file) => <li class="cg-file-row">{file}</li>}</For>
        </ul>
      </section>
    </Show>
  )
}

function OperationDetails(props: { operation: GraphOperation; commit?: GraphCommit; jump: (id: string) => void }) {
  const language = useLanguage()

  return (
    <>
      <div class="cg-meta-row">
        <span class="cg-chip">{props.operation.kind}</span>
        <span class={`cg-status-pill cg-status-${props.operation.status === "error" ? "deleted" : "added"}`}>
          {language.t("session.changeGraph.status")} · {props.operation.status}
        </span>
      </div>
      <Show when={props.operation.command}>
        {(command) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.command")}</h3>
            <pre class="cg-code">{command()}</pre>
          </section>
        )}
      </Show>
      <Show when={props.operation.cwd}>
        {(cwd) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.cwd")}</h3>
            <code class="cg-path-block">{cwd()}</code>
          </section>
        )}
      </Show>
      <Show when={props.operation.code}>
        {(code) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.executedCode")}</h3>
            <pre class="cg-code">{code()}</pre>
          </section>
        )}
      </Show>
      <Show when={props.operation.output}>
        {(output) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.log")}</h3>
            <pre class="cg-code">{output()}</pre>
          </section>
        )}
      </Show>
      <FileNames files={props.operation.files} />
      <Show when={props.operation.files.length > 0 && !props.operation.patch}>
        <p class="cg-meta">{language.t("session.changeGraph.unrecordedPatch")}</p>
      </Show>
      <Show when={props.operation.patch}>
        {(patch) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.patch")}</h3>
            <PatchView patch={patch()} />
          </section>
        )}
      </Show>
      <Show when={props.commit}>
        {(commit) => (
          <section class="cg-section">
            <h3>{language.t("session.changeGraph.relatedCommits")}</h3>
            <button type="button" class="cg-card-link" onClick={() => props.jump("git-" + commit().hash)}>
              <span class="cg-chip cg-chip-mono">{commit().shortHash}</span>
              <span class="cg-card-link-title">{commit().subject}</span>
              <span class="cg-card-link-arrow" aria-hidden="true">
                →
              </span>
            </button>
          </section>
        )}
      </Show>
    </>
  )
}

function DirectoryGraph(props: Props) {
  const server = useServerSDK()
  const language = useLanguage()
  const platform = usePlatform()
  const location = { directory: props.directory }
  const [pages, setPages] = createSignal([0])
  const offset = () => pages().at(-1) ?? 0

  const history = createExtensionLoad({
    key: offset,
    task: async (start, signal) =>
      (await server.api.experimental.vcs.history({ location, offset: start, limit: 32 }, { signal })).data,
  })

  const [activitySession, setActivitySession] = createSignal(props.sessionID)
  const [activityPages, setActivityPages] = createSignal<ActivityCursor[]>([])

  const sessionList = createExtensionLoad({
    key: () => location.directory,
    task: async (directory, signal) => {
      const { data } = await server.api.session.list(
        { directory, parentID: null, limit: 35, order: "desc" },
        { signal },
      )

      return data.filter((session) => sameDirectory(directory, session.location.directory))
    },
  })

  const sessions = () => valueOf(sessionList.view()) ?? []
  const activityKey = createMemo(() => ({ sessionID: activitySession(), cursor: activityPages().at(-1) }))

  const activity = createExtensionLoad({
    key: activityKey,
    task: ({ sessionID, cursor }, signal) =>
      loadGraphActivity(server.api, location.directory, sessionID, signal, cursor),
  })

  createEffect(
    on(
      () => props.sessionUpdated,
      () => {
        if (activitySession() !== props.sessionID || activityPages().length > 0) return
        activity.invalidate()
      },
      { defer: true },
    ),
  )

  // History contains at most 32 commit summaries and no diffs. Keep the rendered graph in
  // place when a background read returns the same commits, branch labels and checkout.
  const sameHistory = (
    prev: ReturnType<typeof valueOf<NonNullable<ReturnType<typeof history.view>> extends View<infer U> ? U : never>>,
    next: ReturnType<typeof valueOf<NonNullable<ReturnType<typeof history.view>> extends View<infer U> ? U : never>>,
  ) => {
    if (prev === next) return true

    if (!prev || !next) return false

    if (prev.git !== next.git || prev.head !== next.head || prev.branch !== next.branch || prev.next !== next.next) {
      return false
    }

    if (prev.commits.length !== next.commits.length) return false

    return prev.commits.every((a, i) => {
      const b = next.commits[i]

      return (
        !!b &&
        a.hash === b.hash &&
        a.subject === b.subject &&
        a.branches.length === b.branches.length &&
        a.branches.every((name, j) => name === b.branches[j])
      )
    })
  }

  const git = createMemo(() => valueOf(history.view()), undefined, { equals: sameHistory })

  const [visible, setVisible] = createSignal<boolean>()
  const [pollDelay, setPollDelay] = createSignal(5_000)
  let surface!: HTMLElement

  function refreshLatest() {
    setPollDelay(5_000)

    if (visible() && offset() === 0) history.invalidate()
  }

  onMount(() => {
    let intersects = false
    const visibility = () => setVisible(intersects && !document.hidden)

    const observer = new IntersectionObserver(([entry]) => {
      intersects = entry?.isIntersecting ?? false
      visibility()
    })

    observer.observe(surface)
    const events = server.event.location(location.directory)
    onCleanup(events.on("vcs.branch.updated", refreshLatest))
    onCleanup(events.on("session.idle", refreshLatest))
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("focus", refreshLatest)
    onCleanup(() => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("focus", refreshLatest)
    })
  })
  createEffect(
    on(visible, (shown, previous) => {
      if (shown && previous === false) refreshLatest()
    }),
  )
  createEffect(
    on(
      git,
      () => {
        setPollDelay(5_000)
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    // Same-branch commits and refs advanced by a different worktree don't necessarily
    // change this checkout's .git/HEAD file. Re-read the visible first page with adaptive
    // backoff (5s -> 15s -> 30s) when idle, resetting immediately on activity or focus.
    if (!visible() || offset() !== 0 || history.pending() || !git()?.git) return
    const delay = pollDelay()

    const timer = setTimeout(() => {
      setPollDelay((current) => (current < 15_000 ? 15_000 : 30_000))
      history.invalidate()
    }, delay)

    onCleanup(() => clearTimeout(timer))
  })

  const ai = () => valueOf(activity.view())
  const commits = () => git()?.commits ?? []
  const tasks = () => ai()?.tasks ?? []
  const [chosen, setChosen] = createSignal<string>()
  const [expanded, setExpanded] = createSignal<string>()
  const [query, setQuery] = createSignal("")
  const [copiedHash, setCopiedHash] = createSignal<string>()
  const [viewMode, setViewMode] = createSignal<"network" | "timeline">("network")
  const [revision, setRevision] = createSignal(0)
  const [zoom, setZoom] = createSignal(1)

  const graph = createMemo(() =>
    layoutGraph({
      commits: commits(),
      head: git()?.head,
      git: !!git()?.git,
      tasks: tasks(),
      expanded: expanded(),
      labels: {
        worktree: language.t("session.changeGraph.worktree"),
        worktreeDetail: language.t("session.changeGraph.uncommitted"),
        task: language.t("session.changeGraph.task"),
        operation: language.t("session.changeGraph.operation"),
      },
    }),
  )

  const normalizedQuery = createMemo(() => query().trim().toLowerCase())

  const matchingIDs = createMemo(() => {
    const q = normalizedQuery()

    if (!q) return

    return new Set(
      graph()
        .nodes.filter((node) => {
          const hay = [node.title, node.caption, node.shortHash ?? "", ...(node.branches ?? [])].join(" ").toLowerCase()

          return hay.includes(q)
        })
        .map((node) => node.id),
    )
  })

  const selected = createMemo(
    () =>
      graph().nodes.find((node) => node.id === chosen()) ??
      graph().nodes.find((node) => node.kind === "commit") ??
      graph().nodes[0],
  )

  const selectedCommit = () => commits().find((commit) => "git-" + commit.hash === selected()?.id)
  const selectedTask = () => tasks().find((task) => "task-" + task.id === selected()?.id)

  const selectedOperation = () =>
    tasks()
      .find((task) => task.id === expanded())
      ?.operations.find((op) => "op-" + op.id === selected()?.id)

  const related = (task: GraphTask) => commits().filter((commit) => graph().taskCommits.get(task.id)?.has(commit.hash))

  const relatedTasks = createMemo(() => {
    const commit = selectedCommit()

    return commit ? tasks().filter((task) => graph().taskCommits.get(task.id)?.has(commit.hash)) : []
  })

  const instant = (value: number) =>
    new Date(value).toLocaleString(language.intl(), { dateStyle: "medium", timeStyle: "short" })

  let network: NetworkControls | undefined
  let inspector: HTMLElement | undefined
  createEffect(
    on(
      () => selected()?.id,
      () => inspector?.scrollTo(0, 0),
    ),
  )
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(copiedTimer))

  async function copyHash(hash: string) {
    try {
      const write = platform.writeClipboardText?.(hash) ?? navigator.clipboard?.writeText(hash)

      if (!write) return
      await write
      clearTimeout(copiedTimer)
      setCopiedHash(hash)
      copiedTimer = setTimeout(() => setCopiedHash(undefined), 1500)
    } catch {
      setCopiedHash(undefined)
    }
  }

  function select(id: string, scroll = false) {
    batch(() => {
      if (id.startsWith("task-")) setExpanded(id.slice(5))

      if (id.startsWith("op-")) {
        const owner = tasks().find((task) => task.operations.some((op) => "op-" + op.id === id))

        if (owner) setExpanded(owner.id)
      }

      setChosen(id)
    })

    if (scroll) queueMicrotask(() => network?.focus(id))
  }

  function refresh() {
    history.invalidate()

    if (activityPages().length) setActivityPages([])
    else activity.invalidate()

    sessionList.invalidate()
    setRevision((n) => n + 1)
  }

  function selectSession(id: string) {
    batch(() => {
      setActivitySession(id)
      showActivityPage([])
    })
  }

  function showActivityPage(next: ActivityCursor[]) {
    if (chosen()?.startsWith("task-") || chosen()?.startsWith("op-")) setChosen(undefined)
    setExpanded(undefined)
    setActivityPages(next)
  }

  function page(next: number[]) {
    setChosen(undefined)
    setPages(next)
  }

  const kindLabel = (kind: "commit" | "worktree" | "task" | "operation") => language.t(`session.changeGraph.${kind}`)

  return (
    <main ref={surface} class="cg-page" classList={{ "cg-page-docked": !!props.docked }}>
      <header class="cg-header">
        <button type="button" class="cg-action cg-back" onClick={() => props.onBack()}>
          <span aria-hidden="true">←</span>
          {language.t("session.changeGraph.back")}
        </button>
        <div class="cg-heading">
          <div class="cg-heading-row">
            <h1>{language.t("session.changeGraph.title")}</h1>
            <Show when={git()?.branch}>
              {(branch) => <span class="cg-branch-pill cg-branch-pill-head">{branch()}</span>}
            </Show>
          </div>
          <p class="cg-directory" title={props.directory}>
            {props.directory}
          </p>
        </div>
        <div class="cg-header-actions">
          <Show when={props.onToggleDock}>
            {(toggle) => (
              <button type="button" class="cg-action" onClick={() => toggle()()}>
                {props.docked
                  ? language.t("session.changeGraph.expandFull")
                  : language.t("session.changeGraph.dockSide")}
              </button>
            )}
          </Show>
          <button type="button" class="cg-action" onClick={refresh}>
            {language.t("session.changeGraph.refresh")}
          </button>
        </div>
      </header>
      <div class="cg-content">
        <section class="cg-map" aria-label={language.t("session.changeGraph.graph")}>
          <div class="cg-mapbar">
            <div class="cg-legend">
              <Show when={git()?.git}>
                <span>
                  <i class="cg-dot cg-commit" />
                  {language.t("session.changeGraph.commit")}
                </span>
              </Show>
              <span>
                <i class="cg-dot cg-task" />
                {language.t("session.changeGraph.task")}
              </span>
              <Show when={graph().nodes.some((node) => node.kind === "operation")}>
                <span>
                  <i class="cg-dot cg-operation" />
                  {language.t("session.changeGraph.operation")}
                </span>
              </Show>
            </div>
            <div class="cg-controls">
              <div class="cg-view-toggle" role="group" aria-label={language.t("session.changeGraph.viewMode")}>
                <button
                  type="button"
                  class="cg-view-btn"
                  aria-pressed={viewMode() === "network"}
                  onClick={() => setViewMode("network")}
                >
                  {language.t("session.changeGraph.viewNetwork")}
                </button>
                <button
                  type="button"
                  class="cg-view-btn"
                  aria-pressed={viewMode() === "timeline"}
                  onClick={() => setViewMode("timeline")}
                >
                  {language.t("session.changeGraph.viewTimeline")}
                </button>
              </div>
              <div class="cg-search">
                <input
                  type="search"
                  value={query()}
                  placeholder={language.t("session.changeGraph.search")}
                  aria-label={language.t("session.changeGraph.search")}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
                <Show when={normalizedQuery()}>
                  <span class="cg-search-count">{matchingIDs()?.size ?? 0}</span>
                  <button
                    type="button"
                    class="cg-search-clear"
                    aria-label={language.t("session.changeGraph.clearSearch")}
                    onClick={() => setQuery("")}
                  >
                    ×
                  </button>
                </Show>
              </div>
              <label class="cg-select">
                {language.t("session.changeGraph.session")}
                <select
                  aria-label={language.t("session.changeGraph.session")}
                  value={activitySession()}
                  onChange={(event) => selectSession(event.currentTarget.value)}
                >
                  <option value={props.sessionID}>{language.t("session.changeGraph.currentSession")}</option>
                  <For each={sessions().filter((s) => s.id !== props.sessionID)}>
                    {(s) => (
                      <option value={s.id} selected={s.id === activitySession()}>
                        {s.title || s.id}
                      </option>
                    )}
                  </For>
                </select>
              </label>
              <Show when={viewMode() === "network"}>
                <div class="cg-zoom">
                  <button
                    type="button"
                    class="cg-action"
                    disabled={zoom() <= 0.1}
                    aria-label={language.t("session.changeGraph.zoomOut")}
                    onClick={() => network?.zoomBy(0.8)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    class="cg-zoom-readout"
                    title={language.t("session.changeGraph.fit")}
                    aria-label={language.t("session.changeGraph.fit")}
                    onClick={() => network?.fit()}
                  >
                    {Math.round(zoom() * 100)}%
                  </button>
                  <button
                    type="button"
                    class="cg-action"
                    disabled={zoom() >= 4}
                    aria-label={language.t("session.changeGraph.zoomIn")}
                    onClick={() => network?.zoomBy(1.25)}
                  >
                    +
                  </button>
                </div>
              </Show>
            </div>
          </div>
          <div class="cg-notices">
            <LoadStatus
              status={history.view().status}
              error={language.t("session.changeGraph.gitError")}
              retry={history.retry}
            />
            <LoadStatus
              status={activity.view().status}
              error={language.t("session.changeGraph.aiError")}
              retry={activity.retry}
            />
            <Show when={sessionList.view().status === "error"}>
              <LoadStatus
                status="error"
                error={language.t("session.changeGraph.sessionsError")}
                retry={sessionList.retry}
              />
            </Show>
            <Show when={git()?.git === false}>
              <p>{language.t("session.changeGraph.noGit")}</p>
            </Show>
            <Show when={ai() && !tasks().length}>
              <p>{language.t("session.changeGraph.noActivity")}</p>
            </Show>
            <Show when={ai()?.limited && !ai()?.next}>
              <p>{language.t("session.changeGraph.limited")}</p>
            </Show>
          </div>
          <Show
            when={viewMode() === "network"}
            fallback={
              <ChangeTimeline
                graph={graph()}
                git={!!git()?.git}
                branch={git()?.branch}
                head={git()?.head}
                commits={commits()}
                tasks={tasks()}
                selected={selected()?.id}
                expanded={expanded()}
                matches={matchingIDs()}
                onSelect={(id) => select(id)}
              />
            }
          >
            <ChangeNetwork
              graph={graph()}
              selected={selected()?.id}
              matches={matchingIDs()}
              opsLabel={language.t("session.changeGraph.opsShort")}
              filesLabel={language.t("session.changeGraph.filesShort")}
              onSelect={(id) => select(id)}
              bind={(controls) => (network = controls)}
              onZoom={setZoom}
            />
          </Show>
          <div class="cg-pagination">
            <Show when={activityPages().length > 0}>
              <button type="button" class="cg-action" onClick={() => showActivityPage(activityPages().slice(0, -1))}>
                {language.t("session.changeGraph.newerActivity")}
              </button>
            </Show>
            <Show when={ai()?.next}>
              {(next) => (
                <button type="button" class="cg-action" onClick={() => showActivityPage([...activityPages(), next()])}>
                  {language.t("session.changeGraph.olderActivity")}
                </button>
              )}
            </Show>
            <Show when={pages().length > 1}>
              <button type="button" class="cg-action" onClick={() => page(pages().slice(0, -1))}>
                ← {language.t("session.changeGraph.newer")}
              </button>
            </Show>
            <Show when={git()?.next}>
              {(next) => (
                <button type="button" class="cg-action" onClick={() => page([...pages(), next()])}>
                  {language.t("session.changeGraph.older")} →
                </button>
              )}
            </Show>
          </div>
        </section>
        <section
          ref={inspector}
          class="cg-inspector"
          data-scrollable
          aria-label={language.t("session.changeGraph.details")}
        >
          <Show when={selected()} fallback={<p class="cg-empty">{language.t("session.changeGraph.select")}</p>}>
            {(node) => (
              <>
                <div class="cg-inspector-header">
                  <span class={`cg-kind-pill cg-${node().kind}`}>
                    <i class={`cg-dot cg-${node().kind}`} />
                    {kindLabel(node().kind)}
                  </span>
                  <h2>{node().kind === "task" ? compactTitle(node().title, 72) || kindLabel("task") : node().title}</h2>
                </div>
                <Switch>
                  <Match when={selectedCommit()}>
                    {(commit) => (
                      <>
                        <p class="cg-meta">
                          {commit().author} · {instant(commit().time)}
                        </p>
                        <div class="cg-hash-row">
                          <code class="cg-hash">{commit().hash}</code>
                          <button type="button" class="cg-copy-btn" onClick={() => copyHash(commit().hash)}>
                            {copiedHash() === commit().hash
                              ? language.t("session.changeGraph.copied")
                              : language.t("session.changeGraph.copy")}
                          </button>
                        </div>
                        <Show when={commit().branches.length}>
                          <section class="cg-section">
                            <h3>{language.t("session.changeGraph.branch")}</h3>
                            <div class="cg-pill-row">
                              <For each={commit().branches}>
                                {(branch) => <span class="cg-branch-pill">{branch}</span>}
                              </For>
                            </div>
                          </section>
                        </Show>
                        <Show when={commit().parents.length}>
                          <section class="cg-section">
                            <h3>{language.t("session.changeGraph.parents")}</h3>
                            <div class="cg-pill-row">
                              <For each={commit().parents}>
                                {(hash) => (
                                  <Show
                                    when={commits().some((c) => c.hash === hash)}
                                    fallback={<code class="cg-chip cg-chip-mono">{hash.slice(0, 8)}</code>}
                                  >
                                    <button
                                      type="button"
                                      class="cg-chip cg-chip-mono cg-chip-link"
                                      onClick={() => select("git-" + hash, true)}
                                    >
                                      {hash.slice(0, 8)}
                                    </button>
                                  </Show>
                                )}
                              </For>
                            </div>
                          </section>
                        </Show>
                        <Show when={relatedTasks().length}>
                          <section class="cg-section">
                            <h3>{language.t("session.changeGraph.related")}</h3>
                            <div class="cg-link-list">
                              <For each={relatedTasks()}>
                                {(task) => (
                                  <button
                                    type="button"
                                    class="cg-card-link"
                                    onClick={() => select("task-" + task.id, true)}
                                  >
                                    <i class="cg-dot cg-task" />
                                    <span class="cg-card-link-title">{compactTitle(task.title, 72)}</span>
                                    <span class="cg-card-link-arrow" aria-hidden="true">
                                      →
                                    </span>
                                  </button>
                                )}
                              </For>
                            </div>
                          </section>
                        </Show>
                        <Show when={commit().hash} keyed>
                          {(hash) => <GitChanges directory={props.directory} hash={hash} revision={revision()} />}
                        </Show>
                      </>
                    )}
                  </Match>
                  <Match when={node().kind === "worktree"}>
                    <div class="cg-meta-row">
                      <Show when={git()?.branch || git()?.head}>
                        <span class="cg-branch-pill">{git()?.branch || git()?.head?.slice(0, 8)}</span>
                      </Show>
                    </div>
                    <GitChanges directory={props.directory} revision={revision()} head={git()?.head} />
                  </Match>
                  <Match when={selectedTask()}>
                    {(task) => (
                      <>
                        <p class="cg-meta">{instant(task().time)}</p>
                        <Show when={compactTitle(task().title, 72) !== task().title.trim() && task().id} keyed>
                          {(_id) => (
                            <details class="cg-request">
                              <summary>{language.t("session.changeGraph.fullRequest")}</summary>
                              <p class="cg-prose">{task().title.trim()}</p>
                            </details>
                          )}
                        </Show>
                        <section class="cg-section">
                          <div class="cg-section-head">
                            <h3>{language.t("session.changeGraph.operations")}</h3>
                            <Show when={task().operations.length > 0}>
                              <span class="cg-badge">{task().operations.length}</span>
                            </Show>
                          </div>
                          <Show
                            when={task().operations.length}
                            fallback={<p class="cg-empty">{language.t("session.changeGraph.noOps")}</p>}
                          >
                            <div class="cg-link-list">
                              <For each={task().operations}>
                                {(op, index) => (
                                  <button
                                    type="button"
                                    class="cg-card-link"
                                    onClick={() => select("op-" + op.id, true)}
                                  >
                                    <span class="cg-chip cg-chip-mono">{index() + 1}</span>
                                    <span class="cg-card-link-title">{op.title}</span>
                                    <span class="cg-card-link-arrow" aria-hidden="true">
                                      →
                                    </span>
                                  </button>
                                )}
                              </For>
                            </div>
                          </Show>
                        </section>
                        <Show when={task().response?.trim()}>
                          {(reply) => (
                            <section class="cg-section">
                              <h3>{language.t("session.changeGraph.response")}</h3>
                              <p class="cg-prose">{reply()}</p>
                            </section>
                          )}
                        </Show>
                        <FileNames files={task().files} />
                        <Show when={task().files.length && !task().operations.some((op) => op.patch)}>
                          <p class="cg-meta">{language.t("session.changeGraph.unrecordedPatch")}</p>
                        </Show>
                        <Show when={related(task()).length}>
                          <section class="cg-section">
                            <h3>{language.t("session.changeGraph.relatedCommits")}</h3>
                            <div class="cg-link-list">
                              <For each={related(task())}>
                                {(c) => (
                                  <button
                                    type="button"
                                    class="cg-card-link"
                                    onClick={() => select("git-" + c.hash, true)}
                                  >
                                    <span class="cg-chip cg-chip-mono">{c.shortHash}</span>
                                    <span class="cg-card-link-title">{c.subject}</span>
                                    <span class="cg-card-link-arrow" aria-hidden="true">
                                      →
                                    </span>
                                  </button>
                                )}
                              </For>
                            </div>
                          </section>
                        </Show>
                      </>
                    )}
                  </Match>
                  <Match when={selectedOperation()}>
                    {(op) => (
                      <OperationDetails
                        operation={op()}
                        commit={commits().find((c) => c.hash === resolveGraphCommit(op().hash, commits()))}
                        jump={(id) => select(id, true)}
                      />
                    )}
                  </Match>
                </Switch>
              </>
            )}
          </Show>
        </section>
      </div>
    </main>
  )
}
