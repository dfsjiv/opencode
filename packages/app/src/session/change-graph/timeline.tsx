import { For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { GraphTask } from "./activity"
import { compactTitle } from "./labels"
import type { GraphCommit, GraphModel } from "./layout"
import "./timeline.css"

export function ChangeTimeline(props: {
  graph: GraphModel
  git: boolean
  branch?: string
  head?: string
  commits: readonly GraphCommit[]
  tasks: readonly GraphTask[]
  selected?: string
  expanded?: string
  matches?: ReadonlySet<string>
  onSelect: (id: string) => void
}) {
  const language = useLanguage()

  const instant = (value: number) =>
    new Date(value).toLocaleString(language.intl(), { dateStyle: "medium", timeStyle: "short" })

  const isDimmed = (id: string) => !!props.matches && !props.matches.has(id)

  const linkedTaskCount = (hash: string) => {
    let count = 0

    for (const set of props.graph.taskCommits.values()) {
      if (set.has(hash)) count++
    }

    return count
  }

  return (
    <div class="cg-timeline" data-scrollable>
      <Show when={props.git}>
        <section class="cg-tl-group">
          <div class="cg-tl-group-head">
            <i class="cg-dot cg-commit" />
            <span>{language.t("session.changeGraph.history")}</span>
            <span class="cg-badge">{props.commits.length}</span>
          </div>
          <div class="cg-tl-track">
            <button
              type="button"
              class="cg-tl-card cg-tl-worktree"
              classList={{ "cg-tl-dimmed": isDimmed("worktree") }}
              aria-pressed={props.selected === "worktree"}
              onClick={() => props.onSelect("worktree")}
            >
              <span class="cg-tl-rail-dot cg-worktree" aria-hidden="true" />
              <div class="cg-tl-body">
                <div class="cg-tl-top">
                  <strong>{language.t("session.changeGraph.worktree")}</strong>
                  <Show when={props.branch || props.head}>
                    <span class="cg-branch-pill">{props.branch || props.head?.slice(0, 8)}</span>
                  </Show>
                </div>
                <p class="cg-tl-sub">{language.t("session.changeGraph.uncommitted")}</p>
              </div>
            </button>
            <For each={props.commits}>
              {(commit) => {
                const id = "git-" + commit.hash
                const taskCount = () => linkedTaskCount(commit.hash)

                return (
                  <button
                    type="button"
                    class="cg-tl-card cg-tl-commit"
                    classList={{ "cg-tl-dimmed": isDimmed(id) }}
                    aria-pressed={props.selected === id}
                    onClick={() => props.onSelect(id)}
                  >
                    <span
                      class="cg-tl-rail-dot cg-commit"
                      classList={{ "cg-tl-rail-merge": commit.parents.length > 1 }}
                      aria-hidden="true"
                    />
                    <div class="cg-tl-body">
                      <div class="cg-tl-top">
                        <span class="cg-chip cg-chip-mono">{commit.shortHash}</span>
                        <For each={commit.branches}>{(branch) => <span class="cg-branch-pill">{branch}</span>}</For>
                        <Show when={commit.parents.length > 1}>
                          <span class="cg-mini-tag">{language.t("session.changeGraph.merge")}</span>
                        </Show>
                        <Show when={taskCount() > 0}>
                          <span class="cg-tl-tag-ai">
                            <i class="cg-dot cg-task" />
                            {taskCount()}
                          </span>
                        </Show>
                      </div>
                      <strong class="cg-tl-title">{commit.subject || commit.shortHash}</strong>
                      <p class="cg-tl-sub">
                        {commit.author} · {instant(commit.time)}
                      </p>
                    </div>
                  </button>
                )
              }}
            </For>
          </div>
        </section>
      </Show>

      <Show when={props.tasks.length > 0}>
        <section class="cg-tl-group">
          <div class="cg-tl-group-head">
            <i class="cg-dot cg-task" />
            <span>{language.t("session.changeGraph.activity")}</span>
            <span class="cg-badge">{props.tasks.length}</span>
          </div>
          <div class="cg-tl-track cg-tl-track-ai">
            <For each={props.tasks}>
              {(task, index) => {
                const id = "task-" + task.id
                const order = () => props.tasks.length - index()
                const isExpanded = () => props.expanded === task.id || props.selected === id
                const linkedHashes = () => [...(props.graph.taskCommits.get(task.id) ?? [])]

                return (
                  <div class="cg-tl-task-wrap">
                    <button
                      type="button"
                      class="cg-tl-card cg-tl-task"
                      classList={{ "cg-tl-dimmed": isDimmed(id) }}
                      aria-pressed={props.selected === id}
                      onClick={() => props.onSelect(id)}
                    >
                      <span class="cg-tl-rail-dot cg-task" aria-hidden="true" />
                      <div class="cg-tl-body">
                        <div class="cg-tl-top">
                          <span class="cg-chip cg-chip-mono">#{order()}</span>
                          <span class="cg-tl-time">{instant(task.time)}</span>
                          <Show when={task.operations.length > 0}>
                            <span class="cg-mini-tag">
                              {task.operations.length} {language.t("session.changeGraph.opsShort")}
                            </span>
                          </Show>
                          <Show when={task.files.length > 0}>
                            <span class="cg-mini-tag">
                              {task.files.length} {language.t("session.changeGraph.filesShort")}
                            </span>
                          </Show>
                        </div>
                        <strong class="cg-tl-title">
                          {compactTitle(task.title, 96) || language.t("session.changeGraph.task")}
                        </strong>
                        <Show when={linkedHashes().length > 0}>
                          <div class="cg-tl-linked">
                            <For each={linkedHashes()}>
                              {(hash) => <span class="cg-chip cg-chip-mono">{hash.slice(0, 7)}</span>}
                            </For>
                          </div>
                        </Show>
                      </div>
                    </button>
                    <Show when={isExpanded() && task.operations.length > 0}>
                      <div class="cg-tl-ops">
                        <For each={task.operations}>
                          {(op, opIndex) => {
                            const opID = "op-" + op.id

                            return (
                              <button
                                type="button"
                                class="cg-tl-op"
                                classList={{
                                  "cg-tl-op-error": op.status === "error",
                                  "cg-tl-dimmed": isDimmed(opID),
                                }}
                                aria-pressed={props.selected === opID}
                                onClick={() => props.onSelect(opID)}
                              >
                                <span class="cg-chip cg-chip-mono">{opIndex() + 1}</span>
                                <span class="cg-tl-op-kind">{op.kind}</span>
                                <span class="cg-tl-op-title">
                                  {op.title === op.kind ? `${op.kind} #${opIndex() + 1}` : op.title}
                                </span>
                                <Show when={op.files.length > 0}>
                                  <span class="cg-mini-tag">
                                    {op.files.length} {language.t("session.changeGraph.filesShort")}
                                  </span>
                                </Show>
                              </button>
                            )
                          }}
                        </For>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </section>
      </Show>
    </div>
  )
}
