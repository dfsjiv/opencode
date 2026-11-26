import { Key } from "@solid-primitives/keyed"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { reportStatus, type VerificationReport } from "./verification-report"

export function VerificationReports(props: { reports: readonly VerificationReport[]; revision?: string }) {
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  const reports = createMemo(() => (open() ? props.reports.toSorted((a, b) => b.startedAt - a.startedAt) : []))

  const timestamp = createMemo(
    () => new Intl.DateTimeFormat(language.intl(), { dateStyle: "medium", timeStyle: "medium" }),
  )

  const duration = createMemo(
    () => new Intl.NumberFormat(language.intl(), { style: "unit", unit: "second", maximumFractionDigits: 2 }),
  )

  const elapsed = (start: number, end: number) => duration().format(Math.max(0, end - start) / 1000)

  return (
    <details
      class="min-w-0 rounded-md border border-v2-border-border-base p-3 text-12-regular text-v2-text-text-base"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary class="cursor-pointer">{language.t("session.verification.reports.title")}</summary>
      <Show when={open()}>
        <div class="mt-2 flex min-w-0 flex-col gap-2">
          <Key
            each={reports()}
            by="id"
            fallback={<p class="text-v2-text-text-muted">{language.t("session.verification.reports.empty")}</p>}
          >
            {(report) => {
              const [expanded, setExpanded] = createSignal(false)

              const freshness = () => {
                if (report().changedDuringRun) return "session.verification.reports.unverifiedRun"

                if (!report().revision || !props.revision) return "session.verification.unverified"

                return report().revision === props.revision
                  ? "session.verification.reports.current"
                  : "session.verification.outdated"
              }

              return (
                <article class="min-w-0 border-t border-v2-border-border-base pt-2">
                  <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
                    <summary class="cursor-pointer break-words">
                      {language.t(`session.verification.reports.${reportStatus(report())}`)} ·{" "}
                      <time dateTime={new Date(report().startedAt).toISOString()}>
                        {timestamp().format(report().startedAt)}
                      </time>
                      {" · "}
                      <code title={report().id}>{report().id.slice(0, 8)}</code>
                    </summary>
                    <Show when={expanded()}>
                      <dl class="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-v2-text-text-muted">
                        <dt>{language.t("settings.section.server")}</dt>
                        <dd class="break-all" dir="auto">
                          {report().server}
                        </dd>
                        <Show when={report().worktree}>
                          {(worktree) => (
                            <>
                              <dt>{language.t("session.new.workspace.existingLabel")}</dt>
                              <dd class="break-all font-mono" dir="auto">
                                {worktree()}
                              </dd>
                            </>
                          )}
                        </Show>
                        <dt>{language.t("session.verification.directory")}</dt>
                        <dd class="break-all font-mono" dir="auto">
                          {report().directory}
                        </dd>
                        <Show when={report().branch}>
                          {(branch) => (
                            <>
                              <dt>{language.t("session.verification.reports.branch")}</dt>
                              <dd class="break-all font-mono" dir="auto">
                                {branch()}
                              </dd>
                            </>
                          )}
                        </Show>
                        <Show when={report().commit}>
                          {(commit) => (
                            <>
                              <dt>{language.t("session.verification.reports.commit")}</dt>
                              <dd class="break-all font-mono" dir="ltr">
                                {commit()}
                              </dd>
                            </>
                          )}
                        </Show>
                        <Show when={report().dirty !== undefined}>
                          <dt>{language.t("session.verification.reports.workingChanges")}</dt>
                          <dd>
                            {language.t(
                              report().dirty
                                ? "session.verification.reports.dirty"
                                : "session.verification.reports.clean",
                            )}
                          </dd>
                        </Show>
                        <Show when={report().finishedAt}>
                          {(end) => (
                            <>
                              <dt>{language.t("session.verification.reports.duration")}</dt>
                              <dd>{elapsed(report().startedAt, end())}</dd>
                            </>
                          )}
                        </Show>
                      </dl>
                      <p class="mt-1 text-v2-text-text-muted">{language.t(freshness())}</p>
                      <ol class="mt-2 flex min-w-0 flex-col gap-2">
                        <For each={report().tasks}>
                          {(task) => (
                            <li class="min-w-0 border-l border-v2-border-border-base pl-2">
                              <div class="flex flex-wrap items-baseline gap-x-2">
                                <Show when={task.name}>{(name) => <span class="break-words">{name()}</span>}</Show>
                                <span>{language.t(`session.verification.reports.${task.status}`)}</span>
                                <Show
                                  when={
                                    task.finishedAt !== undefined &&
                                    task.startedAt !== undefined &&
                                    elapsed(task.startedAt, task.finishedAt)
                                  }
                                >
                                  {(time) => <span class="text-v2-text-text-muted">{time()}</span>}
                                </Show>
                                <Show when={task.exit !== undefined}>
                                  <span class="text-v2-text-text-muted">
                                    {language.t("session.activity.shell.exitCode", { code: String(task.exit) })}
                                  </span>
                                </Show>
                              </div>
                              <code class="block break-all whitespace-pre-wrap" dir="auto">
                                {task.command}
                              </code>
                              <div class="break-all text-v2-text-text-muted">
                                {language.t("session.verification.directory")} · <code dir="auto">{task.cwd}</code>
                              </div>
                              <Show
                                when={task.output}
                                fallback={
                                  <Show when={task.finishedAt !== undefined && task.status !== "notRun"}>
                                    <p class="text-v2-text-text-muted">
                                      {language.t(
                                        task.output === ""
                                          ? "session.verification.noOutput"
                                          : "session.verification.logUnavailable",
                                      )}
                                    </p>
                                  </Show>
                                }
                              >
                                {(output) => (
                                  <>
                                    <Show when={task.truncated}>
                                      <p class="text-v2-text-text-muted">
                                        {language.t("session.verification.truncated")}
                                      </p>
                                    </Show>
                                    <pre
                                      aria-label={language.t("session.verification.log")}
                                      class="mt-1 max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-md border border-v2-border-border-base p-2"
                                      dir="auto"
                                    >
                                      {output()}
                                    </pre>
                                  </>
                                )}
                              </Show>
                            </li>
                          )}
                        </For>
                      </ol>
                    </Show>
                  </details>
                </article>
              )
            }}
          </Key>
        </div>
      </Show>
    </details>
  )
}
