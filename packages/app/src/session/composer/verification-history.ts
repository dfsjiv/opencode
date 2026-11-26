import { Option, Schema } from "effect"
import { createMemo, createSignal } from "solid-js"
import { Persist } from "@/runtime/persistence/storage"
import { usePlatform } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { useServer } from "@/runtime/server/current"
import { createExtensionLoad } from "@/settings/extension-load"
import { Report, type VerificationReport } from "./verification-report"

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Report))

export function createVerificationHistory(directory: string, writeFailed: () => void) {
  const sdk = useServerSDK()
  const server = useServer()
  const platform = usePlatform()
  const [updates, setUpdates] = createSignal<ReadonlyMap<string, VerificationReport>>(new Map())

  const history = createExtensionLoad({
    key: () => directory,
    async task(directory, signal) {
      const location = { directory }
      const info = server.ctx.data.location.info(location) ?? (await sdk.api.location.get({ location }, { signal }))
      const worktree = info.project.id === "global" ? directory : info.project.directory
      const target = Persist.serverWorkspace(sdk.scope, worktree, "verification-reports.v1")
      // Each run has its own key so two sessions in the same checkout can append independently.
      const storage = platform.storage?.(target.storage + ".verification-reports.v1")

      if (!storage?.keys) throw new Error("Desktop report storage is unavailable")

      const keys = await storage.keys()

      const entries = await Promise.all(
        keys.map(async (key) => {
          const report = Option.getOrUndefined(decode(await storage.getItem(key)))

          return report?.id === key ? report : undefined
        }),
      )

      return { worktree, storage, reports: entries.filter((entry) => entry !== undefined) }
    },
  })

  const loaded = () => {
    const view = history.view()

    if (view.status === "ready") return view.value
  }

  const byID = createMemo(() => {
    const items = new Map(loaded()?.reports.map((report) => [report.id, report]))

    for (const [id, report] of updates()) items.set(id, report)

    return items
  })

  const reports = createMemo(() => Array.from(byID().values()))

  return {
    reports,
    view: history.view,
    refresh: history.invalidate,
    retry: history.retry,
    worktree: () => loaded()?.worktree,
    get: (id: string) => byID().get(id),
    save(report: VerificationReport) {
      const store = loaded()?.storage

      if (!store) throw new Error("Report storage must be loaded before running a check")

      setUpdates((previous) => new Map(previous).set(report.id, report))
      void Promise.resolve(store.setItem(report.id, JSON.stringify(report))).catch(writeFailed)
    },
  }
}
