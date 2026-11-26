import type { SessionMessageAssistant, SessionStructuredError } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { createSignal, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { diagnosticCategory, diagnosticLabel, transitionDiagnosticInterrupt } from "../run-diagnostic"

export function RunDiagnostic(props: {
  assistant: SessionMessageAssistant
  error: SessionStructuredError
  retry?: SessionMessageAssistant["retry"]
  providerName?: string
  protocol?: string
  stop?: (signal: AbortSignal) => Promise<void>
}) {
  const language = useLanguage()
  const platform = usePlatform()
  const lifetime = new AbortController()
  const [interrupt, setInterrupt] = createSignal<ReturnType<typeof transitionDiagnosticInterrupt>>("idle")
  const dispatch = (event: Parameters<typeof transitionDiagnosticInterrupt>[1]) =>
    setInterrupt((state) => transitionDiagnosticInterrupt(state, event))
  onCleanup(() => {
    dispatch("dispose")
    lifetime.abort()
  })

  const category = () => language.t(`session.diagnostics.${diagnosticCategory(props.error)}`)
  const model = () =>
    [
      diagnosticLabel(props.providerName ?? "") ?? diagnosticLabel(props.assistant.model.providerID),
      diagnosticLabel(props.assistant.model.id),
    ]
      .filter(Boolean)
      .join(" / ")
  const status = () => (props.error.status ? `HTTP ${props.error.status}` : undefined)
  const protocol = () =>
    props.protocol ? language.t("session.diagnostics.configuredProtocol", { protocol: props.protocol }) : undefined
  const metadata = () => [model(), protocol(), status(), category()].filter(Boolean).join(" · ")
  const notifyFailure = () => showToast({ variant: "error", title: language.t("common.requestFailed") })

  const copy = async () => {
    // Build the clipboard from structured fields. Do not include provider error bodies or request data.
    const retry = props.retry
    const timestamp = retry?.at ?? props.assistant.time.completed
    const at = timestamp === undefined ? undefined : new Date(timestamp)
    const time = at && Number.isFinite(at.getTime()) ? at.toISOString() : undefined
    const detail = [
      metadata(),
      time &&
        (retry
          ? language.t("session.diagnostics.retryAt", { attempt: String(retry.attempt), time })
          : language.t("session.diagnostics.failedAt", { time })),
    ]
      .filter(Boolean)
      .join("\n")
    try {
      if (platform.writeClipboardText) await platform.writeClipboardText(detail)
      else if (navigator.clipboard) await navigator.clipboard.writeText(detail)
      else return notifyFailure()
      showToast({ variant: "success", title: language.t("common.copied") })
    } catch {
      notifyFailure()
    }
  }

  const stop = async () => {
    const interruptSession = props.stop
    if (!interruptSession || interrupt() !== "idle") return
    dispatch("send")
    try {
      await interruptSession(AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]))
      dispatch("accepted")
    } catch {
      if (lifetime.signal.aborted) return
      dispatch("failed")
      notifyFailure()
    }
  }

  return (
    <div
      data-slot="session-run-diagnostic"
      class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-1 text-12-regular text-v2-text-text-muted"
    >
      <span class="min-w-0 break-words">{metadata()}</span>
      <Button variant="ghost" size="small" onClick={() => void copy()}>
        {language.t("session.diagnostics.copy")}
      </Button>
      <Show when={props.stop}>
        <Button variant="ghost" size="small" disabled={interrupt() !== "idle"} onClick={() => void stop()}>
          {language.t(interrupt() === "idle" ? "session.diagnostics.stopRetry" : "session.diagnostics.stopping")}
        </Button>
      </Show>
    </div>
  )
}
