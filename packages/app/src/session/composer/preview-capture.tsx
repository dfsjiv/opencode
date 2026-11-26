import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { createMemo, createSignal, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { Platform } from "@/runtime/platform/platform"
import { createExtensionLoad } from "@/settings/extension-load"

export function PreviewCapture(props: {
  url: string
  capture: NonNullable<Platform["capturePreview"]>
  quotable: boolean
  addDiagnostics: (text: string) => void
}) {
  const language = useLanguage()
  const [request, setRequest] = createSignal(0)
  const key = createMemo(() => ({ url: props.url, request: request() }))
  const load = createExtensionLoad({
    key,
    task: ({ url, request }, signal) => (request ? props.capture(url, signal) : Promise.resolve(undefined)),
  })
  const report = createMemo(() => {
    const value = load.view()
    if (value.status === "ready") return value.value
  })
  const loading = () => !!request() && load.view().status === "loading"
  const failed = () => !!request() && (load.view().status === "error" || report() === null)

  return (
    <div class="flex flex-col items-start gap-2 border-b border-v2-border-border-base pb-3">
      <Button variant="neutral" disabled={loading()} onClick={() => setRequest((value) => value + 1)}>
        {language.t("session.preview.inspect")}
      </Button>
      <Show when={loading()}>
        <div role="status" class="flex items-center gap-2 text-12-regular text-v2-text-text-muted">
          <Loader />
          {language.t("session.preview.inspecting")}
        </div>
      </Show>
      <Show when={failed()}>
        <p role="status" class="text-12-regular text-v2-text-text-muted">
          {language.t("session.preview.inspectFailed")}
        </p>
      </Show>
      <Show when={report()}>
        {(current) => (
          <>
            <p class="text-12-regular text-v2-text-text-muted">{language.t("session.preview.inspectScope")}</p>
            <img
              src={current().image}
              alt={language.t("session.preview.image")}
              class="max-h-72 w-full rounded-md object-contain"
            />
            <Show when={current().diagnostics.length}>
              <span class="text-12-regular text-v2-text-text-muted">{language.t("session.preview.console")}</span>
              <pre class="max-h-36 w-full overflow-auto whitespace-pre-wrap break-all rounded-md border border-v2-border-border-base p-2">
                {current().diagnostics.join("\n")}
              </pre>
              <Button
                variant="ghost"
                disabled={!props.quotable}
                onClick={() => props.addDiagnostics(current().diagnostics.join("\n"))}
              >
                {language.t("session.preview.addDiagnostics")}
              </Button>
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}
