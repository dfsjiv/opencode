import { Button } from "@opencode/ui/button"
import { useMutation } from "@tanstack/solid-query"
import { createMemo, For, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import { createExtensionLoad, ExtensionLoadFailed } from "./extension-load"
import { SettingsList } from "./list"

export function SkillFolders() {
  const sdk = useServerSDK()
  const language = useLanguage()
  const pick = useDirectoryPicker()
  const folders = createExtensionLoad({
    key: () => sdk.scope,
    task: (_, signal) => sdk.api.experimental.config.skillFolders({ signal }),
  })
  onCleanup(sdk.event.on("config.updated", () => folders.invalidate()))
  const paths = createMemo(() => {
    const view = folders.view()
    return view.status === "ready" ? view.value : []
  })
  const save = useMutation(() => ({
    mutationFn: (skillFolder: { action: "add" | "remove"; path: string }) =>
      sdk.api.experimental.config.update({ skillFolder }),
    onSuccess: () => folders.invalidate(),
    onError: (error) =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: formatServerError(error, language.t),
      }),
  }))
  const add = () =>
    pick({
      server: sdk.server,
      title: language.t("settings.skillFolders.add"),
      stacked: true,
      onSelect: (picked) => {
        const path = Array.isArray(picked) ? picked[0] : picked
        if (path) save.mutate({ action: "add", path })
      },
    })

  return (
    <section class="settings-section">
      <div class="flex items-center justify-between gap-2">
        <span class="settings-extension-heading text-13-medium">{language.t("settings.skillFolders.title")}</span>
        <Button size="small" variant="ghost-muted" icon="plus" disabled={save.isPending} onClick={add}>
          {language.t("settings.skillFolders.add")}
        </Button>
      </div>
      <p class="text-13-regular text-v2-text-text-muted">{language.t("settings.skillFolders.description")}</p>
      <Show when={paths().length > 0}>
        <SettingsList variant="catalog">
          <For each={paths()}>
            {(path) => (
              <div class="settings-extension-row">
                <span class="settings-extension-name min-w-0 truncate" title={path}>
                  {path}
                </span>
                <Button
                  size="small"
                  variant="ghost-muted"
                  disabled={save.isPending}
                  aria-label={language.t("settings.skillFolders.removePath", { path })}
                  onClick={() => save.mutate({ action: "remove", path })}
                >
                  {language.t("settings.skillFolders.remove")}
                </Button>
              </div>
            )}
          </For>
        </SettingsList>
      </Show>
      <Show when={folders.view().status === "error"}>
        <ExtensionLoadFailed
          message={language.t("settings.skillFolders.loadFailed")}
          retry={language.t("common.retry")}
          onRetry={folders.retry}
        />
      </Show>
    </section>
  )
}
