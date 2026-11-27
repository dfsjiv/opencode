import type { SessionScreen } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { TextField } from "@opencode/ui/text-field"
import { localPreviewURL } from "@/runtime/server/loopback"
import { TextBoundary } from "@opencode/util/text-boundary"
import { uuid } from "@opencode/util/uuid"
import { Schema } from "effect"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { usePlatform } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { ServerProvider, useServer } from "@/runtime/server/current"
import { ServerConnection } from "@/runtime/server/registry"
import { showToast } from "@/shell/notifications/toast"
import { createExtensionLoad } from "@/settings/extension-load"
import {
  Evidence,
  TaskPresets,
  Tasks,
  editVerificationTask,
  evidenceFreshness,
  verificationCommandKey,
  verificationRevision,
  verificationSnapshot,
  type CheckEvidence,
  type ProjectTask,
  type ProjectTaskPreset,
} from "./verification-tasks"
import { DevelopmentEnvironmentPanel } from "./development-environment"
import { activePreview, canStartPreview, type PreviewState } from "./preview-machine"
import { PreviewCapture } from "./preview-capture"
import { createPreviewRun } from "./preview-run"
import { createVerificationDirectory, VerificationDirectory } from "./verification-directory"
import { VerificationManifestDialog } from "./verification-manifest"
import { createVerificationHistory } from "./verification-history"
import { VerificationReports } from "./verification-reports"
import {
  canStartVerification,
  type VerificationCommand,
  type VerificationResult,
  type VerificationState,
} from "./verification-machine"
import { createVerificationRun } from "./verification-run"
import { diagnosticProtocol } from "../run-diagnostic"

const Settings = Persistence.struct({
  command: Schema.String,
  preview: Schema.String,
  startup: Schema.optional(Schema.String),
})
const RunningPreview = Persistence.struct({
  value: Schema.optional(
    Schema.Struct({ id: Schema.String, command: Schema.String, url: Schema.String, token: Schema.String }),
  ),
})
const LastCheck = Persistence.struct({
  value: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      command: Schema.String,
      cwd: Schema.optional(Schema.String),
      revision: Schema.optional(Schema.String),
      reportID: Schema.optional(Schema.String),
      taskIndex: Schema.optional(Schema.Number),
    }),
  ),
})

export function SessionVerification(props: {
  project: string
  directory: string
  sessionID: string
  screen: SessionScreen
  working: Accessor<boolean>
  canRun: Accessor<boolean>
  onReview: () => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const sdk = useServerSDK()
  const server = useServer()
  const platform = usePlatform()
  const [autoDelivery, setAutoDelivery] = createSignal(false)
  const dialogID = "verify-" + uuid()
  const lifetime = new AbortController()
  onCleanup(() => {
    lifetime.abort()
    dialog.close(dialogID)
  })
  const [settings, setSettings, , ready] = persisted(
    Persist.serverWorkspace(sdk.scope, props.project, "verification-settings.v1"),
    Settings,
    { command: "", preview: "" },
  )
  const [tasks, setTasks, , tasksReady] = persisted(
    Persist.serverWorkspace(sdk.scope, props.directory, "verification-tasks.v1"),
    Tasks,
    { items: [] },
  )
  const [evidence, setEvidence, , evidenceReady] = persisted(
    Persist.serverSession(sdk.scope, props.directory, props.sessionID, "verification-evidence.v1"),
    Evidence,
    { items: [] },
  )
  const [last, setLast, , lastReady] = persisted(
    Persist.serverSession(sdk.scope, props.directory, props.sessionID, "verification-last.v1"),
    LastCheck,
    {},
  )
  const [runningPreview, setRunningPreview, , previewReady] = persisted(
    Persist.serverWorkspace(sdk.scope, props.directory, "verification-preview.v1"),
    RunningPreview,
    {},
  )
  const probe = platform.probePreview
  const previewRun =
    probe &&
    createPreviewRun({
      api: sdk.api.shell,
      directory: props.directory,
      probe,
      open(url) {
        if (!platform.openBrowser) return platform.openExternal(url)
        const failed = () => showToast({ title: language.t("session.preview.browserFailed") })
        void platform.openBrowser(url).then((opened) => {
          if (!opened) failed()
        }, failed)
      },
      remember: (value) => setRunningPreview("value", value),
    })
  const managed = () => (server.isLocal ? previewRun : undefined)
  const history = createVerificationHistory(props.directory, () =>
    showToast({ title: language.t("session.verification.reportsSaveFailed") }),
  )
  const endpoint = ServerConnection.http(server.conn)?.url
  const run = createVerificationRun({
    api: sdk.api.shell,
    directory: props.directory,
    sessionID: props.sessionID,
    server:
      server.conn.displayName ||
      (server.isLocal ? language.t("server.thisComputer") : URL.parse(endpoint ?? "")?.host || server.conn.type),
    worktree: history.worktree,
    reports: history,
    canRun: () => canRun(),
    remember: (value) => setLast("value", value),
    snapshot: (signal) => verificationSnapshot(sdk.api.vcs, props.directory, signal),
    record: (entry) =>
      setEvidence("items", (items) => {
        const key = verificationCommandKey(entry, props.directory)
        const matches = (item: CheckEvidence) => verificationCommandKey(item, props.directory) === key
        const previous = items.find(matches)
        if (previous && (previous.checkId === entry.checkId || previous.finishedAt > entry.finishedAt)) return items
        return [entry, ...items.filter((item) => !matches(item))]
      }),
  })

  const directoryMove = createVerificationDirectory({
    directory: props.directory,
    sessionID: props.sessionID,
    signal: lifetime.signal,
    canMove() {
      const preview = managed()?.state()
      return props.canRun() && canStartVerification(run.state()) && (!preview || canStartPreview(preview))
    },
  })
  const canRun = () => props.canRun() && !directoryMove.busy() && history.view().status === "ready"
  const requiredTasks = () => tasks.items.filter((task) => task.required && task.command)
  const runDelivery = () => {
    const queue = new Map(
      requiredTasks().map((task) => [
        verificationCommandKey(task, props.directory),
        { name: task.name, command: task.command, cwd: task.cwd },
      ]),
    )
    const [first, ...remaining] = queue.values()
    if (first && canRun() && canStartVerification(run.state())) void run.start(first, remaining)
  }
  createEffect(
    on(
      props.working,
      (working, previous) => {
        if (previous && !working && server.isLocal && autoDelivery()) runDelivery()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => evidenceReady() && lastReady() && history.view().status === "ready",
      (ready) => {
        if (ready) run.recover(history.reports(), last.value)
      },
    ),
  )
  createEffect(() => {
    if (previewReady() && runningPreview.value) managed()?.restore(runningPreview.value)
  })

  const scope = () => ({ directory: props.directory })
  const scopeLabel = createMemo(() => {
    const model = props.screen.composer.model()
    const data = server.ctx.data
    const branch = data.location.vcs.info(scope())?.branch.current
    const configured =
      model &&
      data.location.model
        .list(scope())
        ?.find((candidate) => candidate.providerID === model.providerID && candidate.id === model.modelID)
    const provider =
      model && data.location.provider.list(scope())?.find((candidate) => candidate.id === model.providerID)
    return [props.directory, branch, diagnosticProtocol(configured?.package ?? provider?.package)]
      .filter(Boolean)
      .join(" · ")
  })
  const canOpen = () => ready() && tasksReady() && evidenceReady() && lastReady() && (!managed() || previewReady())
  const open = () => {
    history.refresh()
    dialog.show(
      () => (
        <ServerProvider conn={server.conn}>
          <VerificationDialog
            project={props.project}
            directory={props.directory}
            directoryMove={directoryMove}
            initial={settings}
            save={(settings) => setSettings(settings)}
            tasks={tasks.items}
            evidence={evidence.items}
            history={history}
            saveTask={(task) =>
              setTasks("items", (items) =>
                items.some((item) => item.id === task.id)
                  ? items.map((item) => (item.id === task.id ? task : item))
                  : [...items, task],
              )
            }
            removeTask={(id) => setTasks("items", (items) => items.filter((item) => item.id !== id))}
            run={run}
            runDelivery={runDelivery}
            autoDelivery={server.isLocal ? { enabled: autoDelivery, set: setAutoDelivery } : undefined}
            previewRun={managed()}
            canRun={canRun}
            onReview={props.onReview}
            composer={props.screen.composer}
          />
        </ServerProvider>
      ),
      directoryMove.cancel,
      dialogID,
      lifetime.signal,
    )
  }

  return (
    <>
      <button
        type="button"
        data-composer-pill
        class="min-w-0 max-w-full"
        title={scopeLabel()}
        aria-label={language.t("session.verification.directory") + " · " + scopeLabel()}
        disabled={!canOpen()}
        onClick={open}
      >
        <span class="truncate">{scopeLabel()}</span>
      </button>
      <button
        type="button"
        data-composer-pill
        class="min-w-0"
        aria-label={language.t("session.verification.title")}
        disabled={!canOpen()}
        onClick={open}
      >
        <span data-composer-pill-icon>
          <Icon name="circle-check" />
        </span>
        <span class="truncate">{language.t("session.verification.title")}</span>
        <Show when={autoDelivery()}>
          <span
            title={language.t("session.verification.autoEnabled")}
            aria-label={language.t("session.verification.autoEnabled")}
          >
            •
          </span>
        </Show>
      </button>
    </>
  )
}

function VerificationDialog(props: {
  project: string
  directory: string
  directoryMove: ReturnType<typeof createVerificationDirectory>
  initial: typeof Settings.Type
  save: (settings: typeof Settings.Type) => void
  tasks: readonly ProjectTask[]
  evidence: readonly CheckEvidence[]
  history: ReturnType<typeof createVerificationHistory>
  saveTask: (task: ProjectTask) => void
  removeTask: (id: string) => void
  run: ReturnType<typeof createVerificationRun>
  runDelivery: () => void
  autoDelivery?: { enabled: Accessor<boolean>; set: (enabled: boolean) => void }
  previewRun?: ReturnType<typeof createPreviewRun>
  canRun: Accessor<boolean>
  onReview: () => void
  composer: SessionScreen["composer"]
}) {
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const server = useServer()
  const manifestDialogID = uuid()
  const manifestLifetime = new AbortController()
  onCleanup(() => {
    manifestLifetime.abort()
    dialog.close(manifestDialogID)
  })
  const previewState = () => props.previewRun?.state()
  const process = () => {
    const current = previewState()
    return current && activePreview(current)
  }
  const running = process()
  const sdk = useServerSDK()
  const [presets, setPresets, , presetsReady] = persisted(
    Persist.serverWorkspace(sdk.scope, props.project, "verification-task-presets.v1"),
    TaskPresets,
    { items: [] },
  )
  const [selectedPreset, setSelectedPreset] = createSignal("")
  const preset = () => presets.items.find((item) => item.name === selectedPreset())
  const [selected, setSelected] = createSignal("")
  const [name, setName] = createSignal("")
  const [required, setRequired] = createSignal(false)
  const [command, setCommand] = createSignal(props.initial.command)
  const [cwd, setCwd] = createSignal<string>()
  const [address, setAddress] = createSignal(running?.url ?? props.initial.preview)
  const [startup, setStartup] = createSignal(running?.command ?? props.initial.startup ?? "")
  const previewBusy = () => {
    const current = previewState()
    return !!current && !canStartPreview(current)
  }
  const preview = createMemo(() => {
    const url = URL.parse(address().trim())
    if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href
  })
  const invalid = () => Boolean(address().trim() && !preview())
  const draft = createMemo(() => {
    const taskName = name().trim()
    const check = cwd() ? command() : command().trim()
    const url = preview() ?? ""
    if (taskName && !invalid() && (check.trim() || url)) {
      return { name: taskName, command: check, preview: url, startup: startup().trim() }
    }
  })
  const existingPreset = () => presets.items.some((item) => item.name === draft()?.name)
  const openAddress = () => process()?.url ?? preview()
  const captureTarget = createMemo(() => {
    const capture = platform.capturePreview
    const url = localPreviewURL(openAddress() ?? "")
    if (props.previewRun && capture && url) return { url: url.href, capture }
  })
  const changed = () =>
    command().trim() !== props.initial.command ||
    (preview() ?? "") !== props.initial.preview ||
    startup().trim() !== (props.initial.startup ?? "")
  const state = props.run.state
  const result = createMemo(() => {
    const current = state()
    return current.type === "finished" ? current.result : undefined
  })
  const workspace = createExtensionLoad({
    key: () => props.directory,
    task: (directory, signal) => verificationRevision(sdk.api.vcs, directory, signal),
  })
  createEffect(
    on(
      () => props.canRun() && state().type !== "tracking" && state().type !== "starting",
      (ready) => {
        if (ready) workspace.invalidate()
      },
      { defer: true },
    ),
  )
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const refreshAfterEdit = () => {
    if (!props.evidence.length && !props.history.reports().length) return
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(workspace.invalidate, 400)
  }
  const events = sdk.event.location(props.directory)
  onCleanup(events.on("filesystem.changed", refreshAfterEdit))
  onCleanup(events.on("vcs.branch.updated", refreshAfterEdit))
  onCleanup(() => clearTimeout(refreshTimer))
  const currentRevision = () => {
    const view = workspace.view()
    return props.canRun() && view.status === "ready" ? view.value : undefined
  }
  const evidenceFor = (task: VerificationCommand) => {
    const key = verificationCommandKey(task, props.directory)
    return props.evidence.find((item) => verificationCommandKey(item, props.directory) === key)
  }
  const requiredTasks = () => props.tasks.filter((task) => task.required && task.command)
  const fillTask = (fields?: ProjectTaskPreset, saved?: ProjectTask) => {
    const task = editVerificationTask(fields, saved)
    setSelected(task.id)
    setName(task.name)
    setRequired(task.required)
    setCommand(task.command)
    setCwd(task.cwd)
    setStartup(task.startup)
    setAddress(task.preview)
  }
  const selectTask = (id: string) => {
    const task = props.tasks.find((item) => item.id === id)
    fillTask(task, task)
  }
  const busy = () => state().type === "starting" || state().type === "tracking" || state().type === "stopping"
  const taskControlsBusy = () => busy() || previewBusy() || props.directoryMove.busy()
  const openManifest = () => {
    void dialog.push(
      () => (
        <ServerProvider conn={server.conn}>
          <VerificationManifestDialog
            directory={props.directory}
            imported={(id) => props.tasks.some((task) => task.id === "git:" + id)}
            canImport={() => !taskControlsBusy()}
            onImport={(entry) => {
              const task = {
                id: "git:" + entry.id,
                name: entry.name,
                command: entry.command,
                cwd: entry.directory,
                preview: "",
                startup: "",
                required: false,
              }
              props.saveTask(task)
              fillTask(task, task)
            }}
          />
        </ServerProvider>
      ),
      undefined,
      manifestDialogID,
      manifestLifetime.signal,
    )
  }
  const activeCheck = () => {
    const current = state()
    return "check" in current ? current.check : result()
  }

  const attach = (result: VerificationResult) => {
    if (!result.output || !props.composer.quotable()) return
    const label = language.t("session.verification.log")
    props.composer.attach({
      type: "quote",
      commentID: uuid(),
      text: `${result.command}\n${TextBoundary.tail(result.output, 8192)}`,
      comment: language.t("session.verification.ask"),
      source: { label, icon: "terminal", subject: "project verification command output" },
    })
    dialog.close()
    props.composer.focus()
  }

  return (
    <Dialog size="x-large">
      <DialogHeader>
        <DialogTitleGroup title={language.t("session.verification.title")} />
      </DialogHeader>
      <DialogBody>
        <div class="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-1">
          <VerificationDirectory directory={props.directory} controller={props.directoryMove} />
          <Show when={props.history.view().status === "error"}>
            <div role="status">
              {language.t("session.verification.reportsLoadFailed")}
              <Button variant="ghost" onClick={props.history.retry}>
                {language.t("common.retry")}
              </Button>
            </div>
          </Show>
          <Show when={props.history.view().status === "ready"}>
            <VerificationReports reports={props.history.reports()} revision={currentRevision()} />
          </Show>
          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="neutral"
              icon="review"
              onClick={() => {
                dialog.close()
                props.onReview()
              }}
            >
              {language.t("session.verification.review")}
            </Button>
            <Button
              variant="neutral"
              disabled={!openAddress()}
              onClick={() => {
                const url = openAddress()
                if (url) platform.openExternal(url)
              }}
            >
              {language.t("session.verification.openPreview")}
            </Button>
          </div>
          <div class="flex flex-col gap-2 rounded-md border border-v2-border-border-base p-3">
            <label class="flex flex-col gap-1 text-12-regular text-v2-text-text-base">
              {language.t("session.verification.tasks")}
              <select
                class="min-w-0 rounded-md border border-v2-border-border-base bg-transparent p-2"
                value={selected()}
                disabled={taskControlsBusy()}
                onChange={(event) => selectTask(event.currentTarget.value)}
              >
                <option value="">{language.t("session.verification.customTask")}</option>
                <For each={props.tasks}>{(task) => <option value={task.id}>{task.name}</option>}</For>
              </select>
            </label>
            <Show when={requiredTasks().length}>
              <div class="flex flex-wrap items-center gap-2">
                <Button
                  variant="neutral"
                  disabled={!canStartVerification(state()) || !props.canRun()}
                  title={language.t("session.verification.deliveryRunHint")}
                  onClick={props.runDelivery}
                >
                  {language.t("session.verification.runDelivery")}
                </Button>
                <Show when={state().pending?.length}>
                  {(count) => (
                    <span class="text-12-regular text-v2-text-text-muted">
                      {language.t("session.verification.deliveryPending", { count: String(count()) })}
                    </span>
                  )}
                </Show>
              </div>
              <details class="text-12-regular text-v2-text-text-muted">
                <summary class="cursor-pointer">
                  {language.t("session.verification.delivery", {
                    passed: String(
                      requiredTasks().filter((task) => {
                        const record = evidenceFor(task)
                        return (
                          record?.outcome === "passed" && evidenceFreshness(record, currentRevision()) === "current"
                        )
                      }).length,
                    ),
                    total: String(requiredTasks().length),
                  })}
                </summary>
                <ul class="flex flex-col gap-1 pt-1">
                  <For each={requiredTasks()}>
                    {(task) => {
                      const record = () => evidenceFor(task)
                      return (
                        <li class="break-words">
                          {task.name} ·{" "}
                          {record()
                            ? language.t(
                                evidenceFreshness(record()!, currentRevision()) === "current"
                                  ? `session.verification.${record()!.outcome}`
                                  : `session.verification.${evidenceFreshness(record()!, currentRevision()) as "outdated" | "unverified"}`,
                              )
                            : language.t("session.verification.idle")}
                        </li>
                      )
                    }}
                  </For>
                </ul>
              </details>
            </Show>
            <Show when={props.autoDelivery}>
              {(auto) => (
                <label class="flex items-center gap-2 text-12-regular text-v2-text-text-muted">
                  <input
                    type="checkbox"
                    checked={auto().enabled()}
                    onChange={(event) => auto().set(event.currentTarget.checked)}
                  />
                  {language.t("session.verification.autoDelivery")}
                </label>
              )}
            </Show>
            <TextField label={language.t("session.verification.taskName")} value={name()} onChange={setName} />
            <label class="flex items-center gap-2 text-12-regular text-v2-text-text-muted">
              <input
                type="checkbox"
                checked={required() && !!command().trim()}
                disabled={!command().trim()}
                onChange={(event) => setRequired(event.currentTarget.checked)}
              />
              {language.t("session.verification.required")}
            </label>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="neutral"
                disabled={props.directoryMove.busy() || !draft()}
                onClick={() => {
                  const task = draft()
                  if (!task) return
                  const id = selected() || uuid()
                  props.saveTask({ ...task, id, cwd: cwd(), required: required() && !!task.command.trim() })
                  setSelected(id)
                }}
              >
                {language.t("session.verification.saveTask")}
              </Button>
              <Show when={!cwd()}>
                <Button
                  variant="neutral"
                  disabled={taskControlsBusy() || !presetsReady() || !draft()}
                  onClick={() => {
                    const task = draft()
                    if (!presetsReady() || !task) return
                    setPresets("items", (items) =>
                      items.some((item) => item.name === task.name)
                        ? items.map((item) => (item.name === task.name ? task : item))
                        : [...items, task],
                    )
                    setSelectedPreset(task.name)
                  }}
                >
                  {language.t(existingPreset() ? "session.verification.updatePreset" : "session.verification.savePreset")}
                </Button>
              </Show>
              <Button variant="neutral" disabled={taskControlsBusy()} onClick={openManifest}>
                {language.t("session.verification.manifest.open")}
              </Button>
              <Show when={selected()}>
                <Button
                  variant="ghost"
                  disabled={busy() || previewBusy() || props.directoryMove.busy()}
                  onClick={() => {
                    props.removeTask(selected())
                    setSelected("")
                  }}
                >
                  {language.t("session.verification.removeTask")}
                </Button>
              </Show>
            </div>
            <Show when={presetsReady() && presets.items.length > 0}>
              <label class="flex flex-col gap-1 text-12-regular text-v2-text-text-base">
                {language.t("session.verification.presets")}
                <select
                  class="min-w-0 rounded-md border border-v2-border-border-base bg-transparent p-2"
                  value={selectedPreset()}
                  disabled={taskControlsBusy()}
                  onChange={(event) => setSelectedPreset(event.currentTarget.value)}
                >
                  <option value="">{language.t("session.verification.pickPreset")}</option>
                  <For each={presets.items}>{(item) => <option value={item.name}>{item.name}</option>}</For>
                </select>
              </label>
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="neutral"
                  disabled={taskControlsBusy() || !preset()}
                  onClick={() => {
                    const item = preset()
                    if (item) fillTask(item)
                  }}
                >
                  {language.t("session.verification.loadPreset")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={taskControlsBusy() || !preset()}
                  onClick={() => {
                    const item = preset()
                    if (!item) return
                    setPresets("items", (items) => items.filter((candidate) => candidate.name !== item.name))
                    setSelectedPreset("")
                  }}
                >
                  {language.t("session.verification.removePreset")}
                </Button>
              </div>
            </Show>
          </div>
          <DevelopmentEnvironmentPanel
            directory={props.directory}
            expanded={!props.initial.command && !props.initial.startup}
            checkDisabled={busy() || !!cwd()}
            onCheck={setCommand}
            preview={
              props.previewRun && {
                get disabled() {
                  return previewBusy()
                },
                select(item) {
                  setStartup(item.command)
                  if (item.preview && !address().trim()) setAddress(item.preview)
                },
              }
            }
          />
          <Show when={cwd()}>
            {(directory) => (
              <div class="flex flex-col gap-1 text-12-regular text-v2-text-text-muted">
                <span>{language.t("session.verification.manifest.workingDirectory")}</span>
                <code class="break-all text-v2-text-text-base" dir="auto">
                  {directory()}
                </code>
              </div>
            )}
          </Show>
          <TextField
            label={language.t("session.verification.command")}
            value={command()}
            onChange={setCommand}
            disabled={busy()}
            placeholder="bun run typecheck"
            class="font-mono"
            multiline
          />
          <TextField
            label={language.t("session.verification.previewURL")}
            description={language.t(
              props.previewRun ? "session.preview.desktopHint" : "session.verification.previewHint",
            )}
            value={address()}
            disabled={previewBusy()}
            onChange={setAddress}
            placeholder="http://localhost:3000"
            validationState={invalid() ? "invalid" : "valid"}
            error={invalid() ? language.t("session.verification.invalidURL") : undefined}
          />
          <Show when={props.previewRun}>
            {(controller) => (
              <PreviewControls
                controller={controller()}
                address={preview}
                startup={startup}
                setStartup={setStartup}
                canRun={props.canRun}
              />
            )}
          </Show>

          <Show when={captureTarget()} keyed>
            {(target) => (
              <PreviewCapture
                url={target.url}
                capture={target.capture}
                quotable={props.composer.quotable()}
                addDiagnostics={(text) => {
                  props.composer.attach({
                    type: "quote",
                    commentID: uuid(),
                    text,
                    comment: language.t("session.preview.inspectAsk"),
                    source: {
                      label: language.t("session.preview.console"),
                      icon: "terminal",
                      subject: "local preview diagnostics",
                    },
                  })
                  dialog.close()
                  props.composer.focus()
                }}
              />
            )}
          </Show>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="neutral"
              disabled={!command().trim() || !canStartVerification(state()) || !props.canRun()}
              onClick={() => void props.run.start({ name: name().trim() || undefined, command: command(), cwd: cwd() })}
            >
              {language.t("session.verification.run")}
            </Button>
            <Show when={state().type === "tracking" || state().type === "unavailable" || state().type === "stopping"}>
              <Button variant="ghost" disabled={state().type === "stopping"} onClick={() => void props.run.stop()}>
                {language.t("session.verification.stop")}
              </Button>
            </Show>
            <Show when={state().type === "unavailable"}>
              <Button variant="ghost" onClick={props.run.retry}>
                {language.t("common.retry")}
              </Button>
            </Show>
          </div>
          <Show when={!props.canRun() && !props.directoryMove.busy() && !busy() && command().trim()}>
            <p class="text-12-regular text-v2-text-text-muted">{language.t("session.verification.waitForSession")}</p>
          </Show>
          <div class="flex min-w-0 items-center gap-2 text-12-regular text-v2-text-text-base" role="status">
            <Show when={busy()}>
              <Loader />
            </Show>
            <span>{language.t(statusKey(state()))}</span>
            <Show when={result()?.exit !== undefined}>
              <span class="text-v2-text-text-muted">
                {language.t("session.activity.shell.exitCode", { code: String(result()?.exit) })}
              </span>
            </Show>
          </div>
          <Show when={evidenceFor({ command: command(), cwd: cwd() })}>
            {(record) => {
              const freshness = () => evidenceFreshness(record(), currentRevision())
              return (
                <p class="text-12-regular text-v2-text-text-muted">
                  {language.t(`session.verification.${record().outcome}`)} ·{" "}
                  {new Date(record().finishedAt).toLocaleString()}
                  <Show when={freshness() !== "current"}>
                    {" · "}
                    {language.t(
                      workspace.view().status === "loading"
                        ? "session.verification.comparing"
                        : freshness() === "outdated"
                          ? "session.verification.outdated"
                          : "session.verification.unverified",
                    )}
                  </Show>
                </p>
              )
            }}
          </Show>
          <Show when={activeCheck()}>
            {(check) => (
              <div class="flex min-w-0 flex-col gap-1 text-v2-text-text-muted">
                <Show when={check().cwd}>
                  {(directory) => <code class="break-all" dir="auto">{directory()}</code>}
                </Show>
                <code class="break-all whitespace-pre-wrap" dir="auto">{check().command}</code>
              </div>
            )}
          </Show>
          <Show when={result()}>
            {(current) => (
              <div class="flex flex-col items-start gap-2">
                <Show
                  when={current().output}
                  fallback={
                    <p class="text-12-regular text-v2-text-text-muted">
                      {language.t(
                        current().output === undefined
                          ? "session.verification.logUnavailable"
                          : "session.verification.noOutput",
                      )}
                    </p>
                  }
                >
                  {(output) => (
                    <>
                      <Show when={current().truncated}>
                        <p class="text-12-regular text-v2-text-text-muted">
                          {language.t("session.verification.truncated")}
                        </p>
                      </Show>
                      <pre
                        class="max-h-44 w-full overflow-auto whitespace-pre-wrap break-all rounded-md border border-v2-border-border-base p-2 text-v2-text-text-base"
                        dir="auto"
                      >
                        {output()}
                      </pre>
                      <Show when={current().outcome !== "passed"}>
                        <Button
                          variant="neutral"
                          disabled={!props.composer.quotable()}
                          onClick={() => attach(current())}
                        >
                          {language.t("session.verification.addLog")}
                        </Button>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
        <Button
          variant="submit"
          disabled={props.directoryMove.busy() || !!cwd() || invalid() || !changed()}
          onClick={() =>
            props.save({ command: command().trim(), preview: preview() ?? "", startup: startup().trim() || undefined })
          }
        >
          {language.t("session.verification.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

function PreviewControls(props: {
  controller: ReturnType<typeof createPreviewRun>
  address: Accessor<string | undefined>
  startup: Accessor<string>
  setStartup: (value: string) => void
  canRun: Accessor<boolean>
}) {
  const language = useLanguage()
  const state = props.controller.state
  const process = () => activePreview(state())
  const local = () => localPreviewURL(props.address() ?? "")
  const failed = createMemo(() => {
    const current = state()
    return current.type === "failed" ? current : undefined
  })
  const working = () => state().type === "preparing" || state().type === "waiting" || state().type === "stopping"
  return (
    <div class="flex flex-col gap-2 border-b border-v2-border-border-base pb-3">
      <TextField
        label={language.t("session.preview.command")}
        value={props.startup()}
        onChange={props.setStartup}
        placeholder="bun run dev"
        class="font-mono"
        disabled={!canStartPreview(state())}
        multiline
      />
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="neutral"
          disabled={!local() || !props.startup().trim() || !canStartPreview(state()) || !props.canRun()}
          onClick={() => {
            const url = local()
            if (url && props.canRun()) void props.controller.start(props.startup(), url.href)
          }}
        >
          {language.t("session.preview.start")}
        </Button>
        <Show when={process()}>
          <Button variant="ghost" disabled={state().type === "stopping"} onClick={() => void props.controller.stop()}>
            {language.t("session.preview.stop")}
          </Button>
          <Show when={failed()}>
            <Button variant="ghost" onClick={props.controller.retry}>
              {language.t("session.preview.retry")}
            </Button>
          </Show>
        </Show>
      </div>
      <Show when={previewStatusKey(state())}>
        {(key) => (
          <div class="flex min-w-0 items-center gap-2 text-12-regular text-v2-text-text-base" role="status">
            <Show when={working()}>
              <Loader />
            </Show>
            <span>{language.t(key())}</span>
            <Show when={failed()?.exit !== undefined}>
              <span class="text-v2-text-text-muted">
                {language.t("session.activity.shell.exitCode", { code: String(failed()?.exit) })}
              </span>
            </Show>
          </div>
        )}
      </Show>
      <Show when={process() && process()?.url !== props.address()}>
        <code class="break-all text-v2-text-text-muted" dir="auto">
          {process()?.url}
        </code>
      </Show>
      <Show when={failed()?.log?.output}>
        {(text) => (
          <div class="flex flex-col gap-1">
            <span class="text-12-regular text-v2-text-text-muted">{language.t("session.preview.log")}</span>
            <Show when={failed()?.log?.truncated}>
              <span class="text-12-regular text-v2-text-text-muted">
                {language.t("session.verification.truncated")}
              </span>
            </Show>
            <pre
              class="max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-md border border-v2-border-border-base p-2 text-v2-text-text-base"
              dir="auto"
            >
              {text()}
            </pre>
          </div>
        )}
      </Show>
    </div>
  )
}

function previewStatusKey(state: PreviewState) {
  if (state.type === "idle" || state.type === "disposed") return
  if (state.type === "preparing" || state.type === "waiting") return "session.preview.starting"
  if (state.type === "failed")
    return state.reason === "stop" ? "session.preview.stopFailed" : (`session.preview.${state.reason}` as const)
  return `session.preview.${state.type}` as const
}

function statusKey(state: VerificationState) {
  if (state.type === "finished") return `session.verification.${state.result.outcome}` as const
  if (state.type === "disposed") return "session.verification.idle"
  return `session.verification.${state.type}` as const
}
