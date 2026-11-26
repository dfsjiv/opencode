import { expect, test } from "bun:test"
import { isolatedServicePort } from "./isolated-port"

test("contenders for one preview profile use a stable port separate from other profiles", () => {
  const preview = isolatedServicePort("/project/tmp/desktop-preview")
  expect(preview).toBe(isolatedServicePort("/project/tmp/desktop-preview"))
  expect(preview).not.toBe(3084)
  expect(preview).not.toBe(isolatedServicePort("/project/tmp/second-preview"))
})

test("a valid override keeps the alternate port fixed and port zero cannot disable contention", () => {
  const profile = "/project/tmp/desktop-preview"
  expect(isolatedServicePort(profile, "43841")).toBe(43841)
  expect(isolatedServicePort(profile, "0")).toBe(isolatedServicePort(profile))
  expect(isolatedServicePort(profile, "65536")).toBe(isolatedServicePort(profile))
})
