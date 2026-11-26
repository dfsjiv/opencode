import { expect, test } from "bun:test"
import { initialCustomProviderState, transitionCustomProvider } from "./custom-provider-machine"

test("a retry ignores a delayed response from the previous save", () => {
  const submit = { type: "start", operation: "save" } as const
  const first = transitionCustomProvider(initialCustomProviderState, submit)
  expect(first).toMatchObject({ type: "working", operation: "save", attempt: 1 })
  expect(transitionCustomProvider(first, submit)).toBe(first)

  const failed = transitionCustomProvider(first, { type: "save.failed", attempt: 1 })
  expect(failed).toMatchObject({ type: "editing", attempt: 1, saveFailed: true })
  const retry = transitionCustomProvider(failed, submit)
  expect(transitionCustomProvider(retry, { type: "saved", attempt: 1 })).toBe(retry)
  expect(transitionCustomProvider(retry, { type: "saved", attempt: 2 })).toEqual({ type: "saved" })

  const disposed = transitionCustomProvider(retry, { type: "disposed" })
  expect(transitionCustomProvider(disposed, { type: "saved", attempt: 2 })).toBe(disposed)
})

test("quick and OpenCode runtime test results remain visible independently", () => {
  const quick = transitionCustomProvider(initialCustomProviderState, { type: "start", operation: "test" })
  const refused = { type: "error", reason: "forbidden", status: 403 } as const
  const afterQuick = transitionCustomProvider(quick, { type: "probe.result", attempt: 1, result: refused })
  const runtime = transitionCustomProvider(afterQuick, { type: "start", operation: "runtime" })
  expect(runtime).toMatchObject({ type: "working", operation: "runtime", test: refused })
  const reply = { type: "test", text: "OK" } as const
  const afterRuntime = transitionCustomProvider(runtime, { type: "probe.result", attempt: 2, result: reply })
  expect(afterRuntime).toMatchObject({ type: "editing", test: refused, runtime: reply })
  const modelChanged = transitionCustomProvider(afterRuntime, { type: "model.changed" })
  expect(modelChanged).toMatchObject({ type: "editing", test: undefined, runtime: undefined })
})

test("changing the test model clears its reply while changing the connection clears both results", () => {
  const fetching = transitionCustomProvider(initialCustomProviderState, { type: "start", operation: "models" })
  const catalog = { type: "models", models: ["gateway/chat", "gateway/code"] } as const
  const loaded = transitionCustomProvider(fetching, { type: "probe.result", attempt: 1, result: catalog })
  const testing = transitionCustomProvider(loaded, { type: "start", operation: "test" })
  expect(transitionCustomProvider(testing, { type: "probe.result", attempt: 1, result: catalog })).toBe(testing)

  const reply = { type: "test", text: "OK" } as const
  const tested = transitionCustomProvider(testing, { type: "probe.result", attempt: 2, result: reply })
  expect(tested).toMatchObject({ type: "editing", models: catalog, test: reply })
  expect(transitionCustomProvider(tested, { type: "model.changed" })).toMatchObject({
    models: catalog,
    test: undefined,
  })
  expect(transitionCustomProvider(tested, { type: "connection.changed" })).toMatchObject({
    models: undefined,
    test: undefined,
  })
})
