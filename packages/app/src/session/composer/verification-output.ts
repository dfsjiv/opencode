import type { ShellOutputInput } from "@opencode/client/promise"
import { stripAnsi } from "@opencode/session-ui/tools/ansi"
import type { useServerSDK } from "@/runtime/server/client"

const OUTPUT_LIMIT = 16 * 1024

export async function readVerificationOutput(
  output: ReturnType<typeof useServerSDK>["api"]["shell"]["output"],
  ref: Pick<ShellOutputInput, "id" | "location">,
  request: () => { signal: AbortSignal },
) {
  const { data: size } = await output({ ...ref, limit: 0 }, request())
  if (!size.size) return { output: "", truncated: false }
  const cursor = Math.max(0, size.size - OUTPUT_LIMIT)
  const { data } = await output({ ...ref, cursor, limit: OUTPUT_LIMIT }, request())
  return { output: stripAnsi(data.output).trim(), truncated: cursor > 0 || data.truncated }
}
