import type { Config } from "@opencode/schema/config"

type Result = Config.CustomProviderProbeResult
type Failure = Extract<Result, { type: "error" }>
type ModelTest = Extract<Result, { type: "test" }> | Failure
export type { ModelTest }
export type ProbeAction = "models" | "test" | "runtime"
type Operation = ProbeAction | "save"
type Draft = {
  attempt: number
  saveFailed?: boolean
  models?: Extract<Result, { type: "models" }> | Failure
  test?: ModelTest
  runtime?: ModelTest
}

type State =
  | (Draft & ({ type: "editing" } | { type: "working"; operation: Operation }))
  | { type: "saved" | "disposed" }

type Event =
  | { type: "start"; operation: Operation }
  | { type: "probe.result"; attempt: number; result: Result }
  | { type: "saved" | "save.failed"; attempt: number }
  | { type: "connection.changed" | "model.changed" | "disposed" }

export const initialCustomProviderState: State = { type: "editing", attempt: 0 }

export function transitionCustomProvider(state: State, event: Event): State {
  if (event.type === "disposed") return { type: "disposed" }
  if (state.type === "editing") {
    if (event.type === "connection.changed") return { ...state, models: undefined, test: undefined, runtime: undefined }
    if (event.type === "model.changed") return { ...state, test: undefined, runtime: undefined }
    if (event.type !== "start") return state
    return {
      ...state,
      type: "working",
      operation: event.operation,
      attempt: state.attempt + 1,
      saveFailed: false,
      models: event.operation === "models" ? undefined : state.models,
      test: event.operation === "test" ? undefined : state.test,
      runtime: event.operation === "runtime" ? undefined : state.runtime,
    }
  }
  if (state.type !== "working" || !("attempt" in event) || event.attempt !== state.attempt) return state
  const { attempt, models, test, runtime, operation } = state
  if (event.type === "probe.result") {
    if (operation === "models" && event.result.type !== "test")
      return { type: "editing", attempt, models: event.result, test, runtime }
    if (operation === "test" && event.result.type !== "models")
      return { type: "editing", attempt, models, test: event.result, runtime }
    if (operation === "runtime" && event.result.type !== "models")
      return { type: "editing", attempt, models, test, runtime: event.result }
  }
  if (operation === "save" && event.type === "saved") return { type: "saved" }
  if (operation === "save" && event.type === "save.failed")
    return { type: "editing", attempt, models, test, runtime, saveFailed: true }
  return state
}
