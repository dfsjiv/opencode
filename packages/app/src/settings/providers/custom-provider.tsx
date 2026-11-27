import { Button } from "@opencode/ui/button"
import { Checkbox } from "@opencode/ui/checkbox"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { TextField } from "@opencode/ui/text-field"
import type { Config } from "@opencode/schema/config"
import { openAICompatibleBaseURL } from "@opencode/util/openai-compatible-url"
import { uuid } from "@opencode/util/uuid"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { createConsoleCatalogSettler } from "@/providers/catalog/console-settle"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"
import {
  initialCustomProviderState,
  transitionCustomProvider,
  type ModelTest,
  type ProbeAction,
} from "./custom-provider-machine"

export function DialogCustomProvider(props: {
  onSaved: () => Promise<void>
  profile?: Config.CustomProviderProfile
  selection?: {
    available: (providerID: string, modelID: string) => boolean
    set: (providerID: string, modelID: string) => void
  }
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const sdk = useServerSDK()
  const profile = props.profile
  const id = profile?.id ?? "custom-api-" + uuid()
  const lifetime = new AbortController()
  const [fields, setFields] = createStore({
    name: profile?.name ?? "",
    baseURL: profile?.baseURL ?? "",
    models: profile?.models.join("\n") ?? "",
    apiKey: "",
    protocol: profile?.protocol ?? "chatCompletions",
  })
  const [target, setTarget] = createSignal("")
  const [filter, setFilter] = createSignal("")
  const [state, setState] = createSignal(initialCustomProviderState)
  const busy = () => state().type === "working"
  const working = () => {
    const current = state()
    return current.type === "working" ? current.operation : undefined
  }
  const draft = () => {
    const current = state()
    return current.type === "editing" || current.type === "working" ? current : undefined
  }
  const url = createMemo(() => openAICompatibleBaseURL(fields.baseURL.trim()))
  const key = () => fields.apiKey.trim()
  const needsNewKey = () => !!profile?.hasAPIKey && !!url() && url() !== profile.baseURL && !key()
  const models = createMemo(() => [
    ...new Set(
      fields.models
        .split(/\r?\n/u)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ])
  const validModels = () =>
    models().length > 0 &&
    models().every((id) => !/\s/u.test(id) && !["__proto__", "constructor", "prototype"].includes(id))
  const selected = () => models().find((model) => model === target()) ?? models()[0]
  const canProbe = () => Boolean(url() && !needsNewKey())
  const canTestRuntime = (modelID: string | undefined) =>
    Boolean(
      modelID &&
        profile?.models.includes(modelID) &&
        url() === profile.baseURL &&
        !key() &&
        fields.protocol === (profile.protocol ?? "chatCompletions"),
    )
  const ready = () => Boolean(fields.name.trim() && canProbe() && validModels())
  const catalog = createMemo(() => {
    const result = draft()?.models
    return result?.type === "models" ? result.models : undefined
  })
  const visibleModels = createMemo(
    () => catalog()?.filter((model) => model.toLowerCase().includes(filter().trim().toLowerCase())) ?? [],
  )
  const settled = createConsoleCatalogSettler({
    isLoaded: () => !!props.selection?.available(id, selected() ?? ""),
    sync: props.onSaved,
  })

  onCleanup(() => {
    lifetime.abort()
    setState((current) => transitionCustomProvider(current, { type: "disposed" }))
  })

  const connectionChanged = (field: "baseURL" | "apiKey", value: string) => {
    setFields(field, value)
    if (field === "baseURL") {
      const endpoint = URL.parse(value.trim())?.pathname.replace(/\/+$/u, "")
      if (endpoint?.endsWith("/responses")) setFields("protocol", "responses")
      if (endpoint?.endsWith("/chat/completions")) setFields("protocol", "chatCompletions")
    }
    setFilter("")
    setState((current) => transitionCustomProvider(current, { type: "connection.changed" }))
  }

  const modelsChanged = (value: string) => {
    const previous = selected()
    setFields("models", value)
    if (selected() !== previous) setState((current) => transitionCustomProvider(current, { type: "model.changed" }))
  }

  const selectTarget = (model: string) => {
    if (model === selected()) return
    setTarget(model)
    setState((current) => transitionCustomProvider(current, { type: "model.changed" }))
  }

  const probe = async (action: ProbeAction) => {
    const baseURL = url()
    const modelID = action === "models" ? undefined : selected()
    const operation =
      action === "runtime" ? modelID && canTestRuntime(modelID) && { action, modelID } : { action, modelID }
    if (
      state().type !== "editing" ||
      dialog.closing ||
      !baseURL ||
      !canProbe() ||
      !operation ||
      (action === "test" && !validModels())
    )
      return
    const pending = transitionCustomProvider(state(), { type: "start", operation: action })
    if (pending.type !== "working") return
    setState(pending)

    const apiKey = key()
    const timeout = AbortSignal.timeout(action === "runtime" ? 30_000 : 20_000)
    const options = { signal: AbortSignal.any([lifetime.signal, timeout]) }
    const config = sdk.api.experimental.config
    const request =
      operation.action === "runtime"
        ? config.testSavedCustomProvider({ id, modelID: operation.modelID }, options)
        : config.probeCustomProvider(
            {
              id,
              baseURL,
              action: operation.action,
              protocol: fields.protocol,
              modelID: operation.modelID,
              apiKey: apiKey || undefined,
              useSavedKey: !apiKey && profile?.hasAPIKey ? true : undefined,
            },
            options,
          )
    const result = await request.catch(
      () => ({ type: "error", reason: timeout.aborted ? "timeout" : "network" }) as const,
    )
    setState((current) => transitionCustomProvider(current, { type: "probe.result", attempt: pending.attempt, result }))
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const baseURL = url()
    const [model, ...rest] = models()
    const modelID = selected()
    if (state().type !== "editing" || !ready() || !baseURL || !model || !modelID || dialog.closing) return
    const saving = transitionCustomProvider(state(), { type: "start", operation: "save" })
    if (saving.type !== "working") return
    setState(saving)

    try {
      const apiKey = key()
      await sdk.api.experimental.config.update(
        {
          customProvider: {
            id,
            name: fields.name.trim(),
            baseURL,
            protocol: fields.protocol,
            models: [model, ...rest],
            ...(profile ? { edit: true } : {}),
            ...(apiKey ? { apiKey } : {}),
          },
        },
        { signal: AbortSignal.timeout(20_000) },
      )
    } catch {
      setState((current) => transitionCustomProvider(current, { type: "save.failed", attempt: saving.attempt }))
      return
    }

    void props.onSaved().catch(() => undefined)
    const outcome = props.selection ? await settled.settle() : undefined
    const saved = transitionCustomProvider(state(), { type: "saved", attempt: saving.attempt })
    if (saved.type !== "saved") return
    setState(saved)
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t(
        profile
          ? "settings.providers.custom.updated"
          : outcome === "loaded"
            ? "settings.providers.custom.used"
            : "settings.providers.custom.saved",
      ),
      description: outcome === "timed-out" ? language.t("settings.providers.custom.usePending") : undefined,
    })
    dialog.close()
    if (outcome === "loaded") props.selection?.set(id, modelID)
  }

  return (
    <Dialog size="x-large" preventBackdropDismiss={busy()}>
      <DialogHeader hideClose={busy()}>
        <DialogTitleGroup
          title={language.t(profile ? "settings.providers.custom.edit" : "settings.providers.custom.add")}
          description={language.t("settings.providers.custom.description")}
        />
      </DialogHeader>
      <DialogBody>
        <form id={id} class="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-1" onSubmit={submit}>
          <TextField
            label={language.t("settings.providers.custom.name")}
            value={fields.name}
            onChange={(value) => setFields("name", value)}
            disabled={busy()}
            required
            autofocus
          />
          <TextField
            label={language.t("settings.providers.custom.baseURL")}
            placeholder="https://api.example.com/v1"
            value={fields.baseURL}
            onChange={(value) => connectionChanged("baseURL", value)}
            validationState={fields.baseURL && !url() ? "invalid" : "valid"}
            error={fields.baseURL && !url() ? language.t("settings.providers.custom.invalidURL") : undefined}
            disabled={busy()}
            required
          />
          <label class="flex flex-col gap-1 text-12-medium text-text-strong">
            {language.t("settings.providers.custom.protocol")}
            <select
              class="w-full rounded-md border border-border-weak-base bg-surface-base px-2 py-1.5 text-12-regular"
              value={fields.protocol}
              disabled={busy()}
              onChange={(event) => {
                setFields("protocol", event.currentTarget.value === "responses" ? "responses" : "chatCompletions")
                setState((current) => transitionCustomProvider(current, { type: "model.changed" }))
              }}
            >
              <option value="chatCompletions">Chat Completions (/chat/completions)</option>
              <option value="responses">Responses (/responses)</option>
            </select>
            <span class="text-12-regular text-text-weak">{language.t("settings.providers.custom.protocolHint")}</span>
          </label>
          <TextField
            label={language.t(
              profile?.hasAPIKey ? "settings.providers.custom.replaceKey" : "settings.providers.custom.key",
            )}
            description={
              profile?.hasAPIKey && !needsNewKey() && url() === profile.baseURL
                ? language.t("settings.providers.custom.keepKey")
                : undefined
            }
            validationState={needsNewKey() ? "invalid" : "valid"}
            error={needsNewKey() ? language.t("settings.providers.custom.newURLKey") : undefined}
            type="password"
            autocomplete="new-password"
            value={fields.apiKey}
            onChange={(value) => connectionChanged("apiKey", value)}
            disabled={busy()}
          />
          <div>
            <Button
              type="button"
              variant={working() === "models" ? "loading" : "neutral"}
              disabled={busy() || !canProbe()}
              onClick={() => void probe("models")}
            >
              {language.t("settings.providers.custom.getModels")}
            </Button>
          </div>
          <Show when={draft()?.models?.type === "error" && draft()?.models}>
            {(result) => {
              const error = result()
              if (error.type !== "error") return
              return <ProbeError error={error} />
            }}
          </Show>
          <Show when={catalog()}>
            <p role="status" class="text-12-regular text-text-weak">
              {language.t(
                catalog()?.length ? "settings.providers.custom.modelsLoaded" : "settings.providers.custom.noModels",
              )}
            </p>
            <Show when={catalog()?.length}>
              <TextField
                label={language.t("settings.providers.custom.filterModels")}
                value={filter()}
                onChange={setFilter}
                disabled={busy()}
              />
              <div class="flex max-h-36 flex-col gap-2 overflow-auto rounded-md border border-border-weak-base p-2">
                <For
                  each={visibleModels()}
                  fallback={
                    <p class="text-12-regular text-text-weak">{language.t("settings.providers.custom.noMatches")}</p>
                  }
                >
                  {(model) => (
                    <Checkbox
                      appearance="compact"
                      checked={models().includes(model)}
                      disabled={busy()}
                      onChange={(checked) =>
                        modelsChanged(
                          (checked ? [...models(), model] : models().filter((id) => id !== model)).join("\n"),
                        )
                      }
                    >
                      <span class="break-all">{model}</span>
                    </Checkbox>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <TextField
            label={language.t("settings.providers.custom.models")}
            description={language.t("settings.providers.custom.modelsHint")}
            value={fields.models}
            onChange={modelsChanged}
            validationState={fields.models && !validModels() ? "invalid" : "valid"}
            disabled={busy()}
            multiline
            required
          />
          <Show when={validModels()}>
            <label class="flex flex-col gap-1 text-12-medium text-text-strong">
              {language.t(
                props.selection ? "settings.providers.custom.modelToUse" : "settings.providers.custom.modelToTest",
              )}
              <select
                class="w-full rounded-md border border-border-weak-base bg-surface-base px-2 py-1.5 text-12-regular"
                value={selected()}
                disabled={busy()}
                onChange={(event) => selectTarget(event.currentTarget.value)}
              >
                <For each={models()}>
                  {(model) => (
                    <option value={model} selected={selected() === model}>
                      {model}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
          <div class="flex flex-col items-start gap-1">
            <Button
              type="button"
              variant={working() === "test" ? "loading" : "neutral"}
              disabled={busy() || !canProbe() || !validModels()}
              onClick={() => void probe("test")}
            >
              {language.t("settings.providers.custom.quickTest")}
            </Button>
            <p class="text-12-regular text-text-weak">{language.t("settings.providers.custom.quickTestHint")}</p>
            <Show when={draft()?.test}>{(result) => <ProbeResult result={result()} />}</Show>
          </div>
          <div class="flex flex-col items-start gap-1">
            <Button
              type="button"
              variant={working() === "runtime" ? "loading" : "neutral"}
              disabled={busy() || !canTestRuntime(selected())}
              onClick={() => void probe("runtime")}
            >
              {language.t("settings.providers.custom.runtimeTest")}
            </Button>
            <p class="text-12-regular text-text-weak">
              {language.t(
                canTestRuntime(selected())
                  ? "settings.providers.custom.runtimeTestHint"
                  : "settings.providers.custom.runtimeNeedsSaved",
              )}
            </p>
            <Show when={draft()?.runtime}>{(result) => <ProbeResult result={result()} />}</Show>
          </div>
          <Show when={draft()?.saveFailed}>
            <p role="alert" class="text-12-regular text-text-danger-base">
              {language.t(profile ? "settings.providers.custom.updateFailed" : "settings.providers.custom.failed")}
            </p>
          </Show>
        </form>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy()} onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant={working() === "save" ? "loading" : "submit"}
          type="submit"
          form={id}
          disabled={busy() || !ready()}
        >
          {language.t(props.selection ? "settings.providers.custom.saveAndUse" : "common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

function ProbeResult(props: { result: ModelTest }) {
  const language = useLanguage()
  return (
    <Show
      when={props.result.type === "test" ? props.result : undefined}
      fallback={
        <Show when={props.result.type === "error" ? props.result : undefined}>
          {(error) => <ProbeError error={error()} />}
        </Show>
      }
    >
      {(result) => (
        <div role="status" class="text-12-regular text-text-weak">
          <div>{language.t("settings.providers.custom.reply")}</div>
          <p class="max-h-24 overflow-auto whitespace-pre-wrap break-all text-text-strong">{result().text}</p>
        </div>
      )}
    </Show>
  )
}

function ProbeError(props: { error: Extract<Config.CustomProviderProbeResult, { type: "error" }> }) {
  const language = useLanguage()
  return (
    <div role="alert" class="text-12-regular text-text-danger-base">
      <p>
        {language.t(`settings.providers.custom.probe.${props.error.reason}`)}
        <Show when={props.error.status}>
          {(status) => <> · {language.t("settings.providers.custom.probe.status", { status: String(status()) })}</>}
        </Show>
      </p>
      <Show when={props.error.detail}>
        <p class="mt-1 break-all">{props.error.detail}</p>
      </Show>
    </div>
  )
}
