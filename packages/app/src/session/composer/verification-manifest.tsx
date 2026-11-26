import type { VerificationManifestTask } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Loader } from "@opencode/ui/loader"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { createExtensionLoad } from "@/settings/extension-load"

export function VerificationManifestDialog(props: {
  directory: string
  imported: (id: string) => boolean
  canImport: () => boolean
  onImport: (task: VerificationManifestTask) => void
}) {
  const dialog = useDialog()
  const sdk = useServerSDK()
  const language = useLanguage()
  const [selected, setSelected] = createSignal<VerificationManifestTask>()
  const manifest = createExtensionLoad({
    key: () => props.directory,
    task: (directory, signal) =>
      sdk.api.experimental.config.verificationManifest({ location: { directory } }, { signal }),
  })
  const response = () => {
    const view = manifest.view()
    if (view.status === "ready") return view.value
  }
  const ready = () => {
    const value = response()
    if (value?.status === "ready") return value
  }
  const invalid = () => {
    const value = response()
    if (value?.status === "invalid") return value
  }
  const task = createMemo(() => {
    const entry = selected()
    if (entry && ready()?.tasks.includes(entry)) return entry
  })
  const replacing = () => {
    const entry = task()
    return entry ? props.imported(entry.id) : false
  }

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup title={language.t("session.verification.manifest.title")} />
      </DialogHeader>
      <DialogBody>
        <div class="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-1 text-v2-text-text-base">
          <Switch>
            <Match when={manifest.view().status === "loading"}>
              <div class="flex items-center gap-2 text-12-regular" role="status">
                <Loader />
                {language.t("common.loading")}
              </div>
            </Match>
            <Match when={manifest.view().status === "error" || response()?.status === "missing" || invalid()}>
              <div class="flex flex-col items-start gap-2 text-12-regular" role="status">
                <Show
                  when={invalid()}
                  fallback={
                    <p>
                      {language.t(
                        response()?.status === "missing"
                          ? "session.verification.manifest.missing"
                          : "session.verification.manifest.failed",
                      )}
                    </p>
                  }
                >
                  {(failure) => (
                    <>
                      <p>{language.t(`session.verification.manifest.${failure().reason}`)}</p>
                      <code class="break-all" dir="auto">
                        {failure().source}
                      </code>
                      <Show when={failure().taskID}>
                        {(id) => <p>{language.t("session.verification.manifest.invalidTask", { id: id() })}</p>}
                      </Show>
                    </>
                  )}
                </Show>
                <Button
                  variant="neutral"
                  onClick={() => {
                    setSelected(undefined)
                    manifest.invalidate()
                  }}
                >
                  {language.t("common.retry")}
                </Button>
              </div>
            </Match>
            <Match when={ready()?.tasks.length === 0}>
              <p class="text-12-regular" role="status">{language.t("session.verification.manifest.empty")}</p>
            </Match>
            <Match when={ready()}>
              {(file) => (
                <>
                  <code class="break-all text-12-regular text-v2-text-text-muted" dir="auto">
                    {file().source}
                  </code>
                  <label class="flex flex-col gap-1 text-12-regular">
                    {language.t("session.verification.manifest.task")}
                    <select
                      class="min-w-0 rounded-md border border-v2-border-border-base bg-transparent p-2"
                      value={task()?.id ?? ""}
                      onChange={(event) => {
                        const id = event.currentTarget.value
                        setSelected(file().tasks.find((item) => item.id === id))
                      }}
                    >
                      <option value="">{language.t("session.verification.manifest.select")}</option>
                      <For each={file().tasks}>
                        {(item) => <option value={item.id}>{item.name}</option>}
                      </For>
                    </select>
                  </label>
                  <Show when={task()}>
                    {(entry) => (
                      <>
                        <p class="text-12-regular text-v2-text-text-muted">
                          {language.t("session.verification.manifest.review")}
                        </p>
                        <dl class="flex flex-col gap-1 text-12-regular">
                          <dt>{language.t("session.verification.command")}</dt>
                          <dd>
                            <pre
                              class="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md border border-v2-border-border-base p-2"
                              dir="auto"
                            >
                              {entry().command}
                            </pre>
                          </dd>
                          <dt class="mt-1">{language.t("session.verification.manifest.workingDirectory")}</dt>
                          <dd>
                            <code class="break-all" dir="auto">
                              {entry().directory}
                            </code>
                          </dd>
                        </dl>
                        <Show when={replacing()}>
                          <p class="text-12-regular text-v2-text-text-muted">
                            {language.t("session.verification.manifest.replaceHint")}
                          </p>
                        </Show>
                      </>
                    )}
                  </Show>
                </>
              )}
            </Match>
          </Switch>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="contrast"
          disabled={!task() || !props.canImport()}
          onClick={() => {
            const entry = task()
            if (!entry || !props.canImport()) return
            props.onImport(entry)
            dialog.close()
          }}
        >
          {language.t(replacing() ? "session.verification.manifest.replace" : "session.verification.manifest.import")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
