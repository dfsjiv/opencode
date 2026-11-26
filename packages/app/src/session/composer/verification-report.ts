import { Schema } from "effect"

const ReportTask = Schema.Struct({
  name: Schema.optional(Schema.String),
  command: Schema.String,
  cwd: Schema.String,
  status: Schema.Literals(["notRun", "running", "passed", "failed", "timeout", "stopped", "unknown"]),
  startedAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  exit: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
})

export const Report = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  server: Schema.String,
  directory: Schema.String,
  worktree: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  commit: Schema.optional(Schema.String),
  dirty: Schema.optional(Schema.Boolean),
  revision: Schema.optional(Schema.String),
  changedDuringRun: Schema.optional(Schema.Boolean),
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  tasks: Schema.Array(ReportTask),
})

export type VerificationReport = typeof Report.Type
export type VerificationReportTask = typeof ReportTask.Type

export function reportStatus(report: VerificationReport) {
  if (report.finishedAt === undefined) return "running"
  for (const task of report.tasks) {
    if (task.status === "failed" || task.status === "timeout" || task.status === "stopped" || task.status === "unknown")
      return task.status
  }
  return report.tasks.length && report.tasks.every((task) => task.status === "passed") ? "passed" : "unknown"
}
