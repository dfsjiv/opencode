import type { DevelopmentEnvironmentInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { createMemo, For, Match, Show, Switch } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { createExtensionLoad } from "@/settings/extension-load"

type Suggestion = DevelopmentEnvironmentInfo["commands"][number]

const platforms = { win32: "Windows", darwin: "macOS", linux: "Linux", other: "Other" }
const names: Record<string, string> = {
  javascript: "JavaScript / TypeScript",
  python: "Python",
  node: "Node.js",
  bun: "Bun",
  git: "Git",
}

export function DevelopmentEnvironmentPanel(props: {
  directory: string
  expanded: boolean
  checkDisabled: boolean
  onCheck: (command: string) => void
  preview?: { disabled: boolean; select: (suggestion: Suggestion) => void }
}) {
  const language = useLanguage()
  const sdk = useServerSDK()
  const load = createExtensionLoad({
    key: () => props.directory,
    task: (directory, signal) =>
      sdk.api.experimental.config.developmentEnvironment({ location: { directory } }, { signal }),
  })
  const report = createMemo(() => {
    const view = load.view()
    if (view.status === "ready") return view.value
  })

  return (
    <details open={props.expanded} class="rounded-md border border-v2-border-border-base px-3 py-2">
      <summary class="cursor-pointer text-13-medium text-v2-text-text-base">
        {language.t("session.environment.title")}
      </summary>
      <div class="flex flex-col gap-2 pt-2 text-12-regular text-v2-text-text-muted">
        <Switch>
          <Match when={load.view().status === "loading"}>
            <div class="flex items-center gap-2" role="status">
              <Loader />
              {language.t("session.environment.loading")}
            </div>
          </Match>
          <Match when={load.view().status === "error"}>
            <div class="flex flex-wrap items-center gap-2" role="status">
              {language.t("session.environment.failed")}
              <Button variant="ghost" size="small" onClick={load.retry}>
                {language.t("common.retry")}
              </Button>
            </div>
          </Match>
          <Match when={report()}>
            {(info) => {
              const manager = () => info().packageManager
              const tools = () =>
                info()
                  .tools.filter((tool) => tool.available)
                  .map((tool) => names[tool.name] ?? tool.name)
              const missing = () => info().tools.find((tool) => !tool.available && tool.name === manager()?.name)
              const checks = () => info().commands.filter((item) => item.kind === "check")
              const previews = () => info().commands.filter((item) => item.kind === "startup")

              return (
                <>
                  <div>
                    {language.t("session.environment.host")} · {platforms[info().platform]} ·{" "}
                    <code>{info().shell}</code>
                    <For each={info().stacks}>{(stack) => <> · {names[stack]}</>}</For>
                  </div>
                  <Show when={manager()}>
                    {(item) => (
                      <div class="break-words">
                        {language.t("session.environment.manager")} ·{" "}
                        <code>
                          {item().name}
                          {item().version ? " " + item().version : ""}
                        </code>
                        {" · "}
                        {item().source ?? language.t("session.environment.managerDefault")}
                      </div>
                    )}
                  </Show>
                  <Show when={tools().length}>
                    <div>
                      {language.t("session.environment.tools")} · {tools().join(", ")}
                    </div>
                  </Show>
                  <Show when={missing()}>
                    {(tool) => (
                      <p>
                        {language.t("session.environment.missingTool", { name: names[tool().name] ?? tool().name })}
                      </p>
                    )}
                  </Show>
                  <For each={info().requirements}>
                    {(item) => (
                      <div>
                        {names[item.name] ?? item.name} <code>{item.version}</code> ·{" "}
                        <code class="break-all">{item.source}</code>
                      </div>
                    )}
                  </For>
                  <Show when={info().instructions.length}>
                    <div>
                      {language.t("session.environment.instructions")} ·{" "}
                      <code class="break-all">{info().instructions.join(", ")}</code>
                    </div>
                  </Show>
                  <Switch>
                    <Match when={info().conflictingManagers.length}>
                      <p>
                        {language.t("session.environment.conflicts", { names: info().conflictingManagers.join(", ") })}
                      </p>
                    </Match>
                    <Match when={info().manifest === "unreadable"}>
                      <p>{language.t("session.environment.manifestUnreadable")}</p>
                    </Match>
                    <Match when={info().manifest === "absent"}>
                      <p>{language.t("session.environment.manifestAbsent")}</p>
                    </Match>
                    <Match when={!info().commands.length}>
                      <p>{language.t("session.environment.noScripts")}</p>
                    </Match>
                  </Switch>
                  <Show when={previews().length > 0 && props.preview}>
                    {(selection) => (
                      <div class="flex flex-col gap-1">
                        <span>{language.t("session.environment.startup")} · package.json</span>
                        <div class="flex flex-wrap gap-1">
                          <For each={previews()}>
                            {(item) => (
                              <Button
                                size="small"
                                variant="ghost"
                                disabled={selection().disabled}
                                title={item.preview}
                                onClick={() => selection().select(item)}
                              >
                                <code>{item.command}</code>
                              </Button>
                            )}
                          </For>
                        </div>
                      </div>
                    )}
                  </Show>
                  <Show when={checks().length}>
                    <div class="flex flex-col gap-1">
                      <span>{language.t("session.environment.checks")} · package.json</span>
                      <div class="flex flex-wrap gap-1">
                        <For each={checks()}>
                          {(item) => (
                            <Button
                              size="small"
                              variant="ghost"
                              disabled={props.checkDisabled}
                              onClick={() => props.onCheck(item.command)}
                            >
                              <code>{item.command}</code>
                            </Button>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                </>
              )
            }}
          </Match>
        </Switch>
      </div>
    </details>
  )
}
