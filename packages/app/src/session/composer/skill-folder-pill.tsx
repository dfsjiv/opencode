import { Icon } from "@opencode/ui/icon"
import { useMutation } from "@tanstack/solid-query"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import { useDirectoryPicker } from "@/workspaces/selection/picker"

export function SkillFolderPill() {
  const language = useLanguage()
  const sdk = useServerSDK()
  const pick = useDirectoryPicker()
  const add = useMutation(() => ({
    mutationFn: ({ api, path }: { api: typeof sdk.api; path: string }) =>
      api.experimental.config.update({ skillFolder: { action: "add", path } }),
    onSuccess: (_, { path }) =>
      showToast({ variant: "success", title: language.t("session.skillFolder.added"), description: path }),
    onError: (error) =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: formatServerError(error, language.t),
      }),
  }))

  const open = () => {
    const api = sdk.api
    pick({
      server: sdk.server,
      title: language.t("settings.skillFolders.add"),
      onSelect: (result) => {
        const path = Array.isArray(result) ? result[0] : result
        if (path) add.mutate({ api, path })
      },
    })
  }

  return (
    <button
      type="button"
      data-composer-pill
      aria-label={language.t("settings.skillFolders.add")}
      title={language.t("settings.skillFolders.add")}
      disabled={add.isPending}
      onClick={open}
    >
      <span data-composer-pill-icon>
        <Icon name="folder-add-left" />
      </span>
      <span class="truncate">{language.t("settings.extensions.tab.skills")}</span>
    </button>
  )
}
