import { createHash } from "node:crypto"

export function isolatedServicePort(profile: string, configured?: string) {
  const port = Number(configured)
  if (Number.isInteger(port) && port > 0 && port <= 65_535) return port

  const key = process.platform === "win32" ? profile.replaceAll("\\", "/").toLowerCase() : profile
  return 20_000 + (createHash("sha256").update(key).digest().readUInt32BE(0) % 20_000)
}
