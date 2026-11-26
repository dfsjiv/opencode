import { Button } from "@opencode/ui/button"
import { createSignal, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useData, useServer } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { errorMessage } from "@/shell/layout/helpers"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import {
  initialVerificationDirectoryState,
  transitionVerificationDirectory,
  verificationDirectoryBusy,
  type VerificationDirectoryEvent,
} from "./verification-directory-machine"

export function createVerificationDirectory(input: {
  directory: string
  sessionID: string
  canMove: () => boolean
  signal: AbortSignal
}) {
  const language = useLanguage()
  const server = useServer()
  const sdk = useServerSDK()
  const data = useData()
  const pickDirectory = useDirectoryPicker()
  const [state, setState] = createSignal(initialVerificationDirectoryState)
  const dispatch = (event: VerificationDirectoryEvent) =>
    setState((current) => transitionVerificationDirectory(current, event, input.directory))

  onCleanup(() => dispatch({ type: "dispose" }))

  return {
    state,
    busy: () => verificationDirectoryBusy(state()),
    canMove: input.canMove,
    cancel: () => dispatch({ type: "cancel" }),
    pick() {
      if (!input.canMove() || state().type !== "idle") return
      const next = dispatch({ type: "pick" })
      if (next.type !== "picking") return
      pickDirectory({
        server: server.conn,
        location: { directory: input.directory },
        title: language.t("session.verification.directoryChange"),
        stacked: true,
        onSelect: (result) =>
          dispatch({
            type: "picked",
            attempt: next.attempt,
            directory: (Array.isArray(result) ? result[0] : result) ?? undefined,
          }),
      })
    },
    async submit() {
      const current = state()
      if (!input.canMove() || (current.type !== "selected" && current.type !== "failed")) return
      const next = dispatch({ type: "submit" })
      if (next.type !== "moving") return
      try {
        await sdk.api.session.move(
          { sessionID: input.sessionID, directory: next.directory, delivery: "queue" },
          { signal: AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]) },
        )
        if (dispatch({ type: "submitted", attempt: next.attempt }).type === "submitted")
          void data.session.sync(input.sessionID).catch(() => undefined)
      } catch (cause) {
        dispatch({
          type: "failed",
          attempt: next.attempt,
          message: errorMessage(cause, language.t("common.requestFailed")),
        })
      }
    },
  }
}

export function VerificationDirectory(props: {
  directory: string
  controller: ReturnType<typeof createVerificationDirectory>
}) {
  const language = useLanguage()
  const state = props.controller.state
  const selected = () => {
    const current = state()
    if (current.type === "selected" || current.type === "failed") return current
  }
  return (
    <div class="flex min-w-0 flex-col gap-2 rounded-md border border-v2-border-border-base p-3 text-12-regular text-v2-text-text-muted">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span>{language.t("session.verification.directory")}</span>
        <Show when={!selected() && !props.controller.busy()}>
          <Button
            variant="neutral"
            disabled={state().type !== "idle" || !props.controller.canMove()}
            onClick={props.controller.pick}
          >
            {language.t("session.verification.directoryChange")}
          </Button>
        </Show>
      </div>
      <code class="break-all text-v2-text-text-base" dir="auto">
        {props.directory}
      </code>
      <Show when={selected()}>
        {(target) => (
          <>
            <div>{language.t("session.verification.directoryConfirm")}</div>
            <code class="break-all text-v2-text-text-base" dir="auto">
              {target().directory}
            </code>
            <Show when={target().type === "failed" && target()}>
              {(failure) => {
                const result = failure()
                if (result.type === "failed") return <p role="alert">{result.message}</p>
              }}
            </Show>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="neutral"
                disabled={!props.controller.canMove()}
                onClick={() => void props.controller.submit()}
              >
                {language.t("session.verification.directoryMove")}
              </Button>
              <Button variant="ghost" onClick={props.controller.cancel}>
                {language.t("common.cancel")}
              </Button>
            </div>
          </>
        )}
      </Show>
      <Show when={props.controller.busy()}>
        <div class="flex items-center gap-2" role="status">
          {language.t(
            state().type === "submitted" ? "session.verification.directorySubmitted" : "session.location.moving",
          )}
        </div>
      </Show>
    </div>
  )
}
