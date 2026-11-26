import { expect, type Locator, type Page } from "@playwright/test"
import type { OpenCodeClient } from "@opencode/client"
import { join } from "node:path"

const primaryTitle = "QA Template Primary"

const secondaryTitle = "QA Template Secondary"

const remoteTitle = "QA Remote Directory Move"

const remoteName = "FreeCode QA Remote"

const marker = "FreeCodeRemoteHistoryMarker"

const timeout = 25_000

const verify = localize("Verify changes", "验收改动")

const home = localize("Home", "主页")

const changeFolder = localize("Change folder", "更改目录")

const cancel = localize("Cancel", "取消")

const runCheck = localize("Run check", "运行检查")

const passed = localize("Last check passed", "上次检查通过")

const taskName = localize("Task name", "任务名称")

const checkCommand = localize("Check command", "检查命令")

const required = localize("Include in delivery checklist", "加入交付检查清单")

const saveTask = localize("Save task", "保存任务")

const addServer = localize("Add server", "添加服务器")

const assertUI = expect.configure({ timeout })

export async function runVerificationFlows(
  page: Page,
  fixture: { primary: string; secondary: string; relativeCwd: string; manifestCommand: string; manifestName: string },
  local: OpenCodeClient,
  remote: OpenCodeClient,
  connection: { url: string; password: string },
) {
  await assertUI(page.getByRole("button", { name: home })).toBeVisible()

  const [first, second] = await Promise.all([
    local.session.create({ title: primaryTitle, location: { directory: fixture.primary } }),
    local.session.create({ title: secondaryTitle, location: { directory: fixture.secondary } }),
  ])

  expect(first.projectID).toBe(second.projectID)

  await openSession(page, primaryTitle)
  const origin = await openVerification(page)
  await assertUI(origin.getByText(directoryPattern(fixture.primary))).toBeVisible()

  const presetName = "QA Git root check"

  const values = [
    [taskName, presetName],
    [checkCommand, "git rev-parse --show-toplevel"],
    [localize("Preview URL", "预览地址"), "http://localhost:48321/"],
    [localize("Preview start command", "预览启动命令"), "bun run dev"],
  ] as const

  for (const [name, value] of values) await fill(origin.getByRole("textbox", { name }), value)
  await click(origin.getByRole("checkbox", { name: required }))
  await click(button(origin, saveTask))
  await click(button(origin, localize("Save as project template", "保存为项目模板")))
  await closeVerification(origin)

  await openSession(page, secondaryTitle)
  const linked = await openVerification(page)
  await assertUI(linked.getByText(directoryPattern(fixture.secondary))).toBeVisible()
  const tasks = linked.getByRole("combobox", { name: localize("Project tasks", "项目任务") })
  const checklist = linked.getByRole("checkbox", { name: required })
  await assertUI(tasks.locator("option")).toHaveCount(1)
  const presets = linked.getByRole("combobox", { name: localize("Project task templates", "项目任务模板") })
  await select(presets, { label: presetName })
  await click(button(linked, localize("Load template into a new task", "载入为新任务")))

  for (const [name, value] of values) await assertUI(linked.getByRole("textbox", { name })).toHaveValue(value)
  await assertUI(checklist).not.toBeChecked()
  await assertUI(tasks).toHaveValue("")
  await click(button(linked, saveTask))
  await assertUI(tasks.locator("option")).toHaveCount(2)
  await click(button(linked, runCheck))
  await assertUI(linked.locator("pre").filter({ hasText: directoryPattern(fixture.secondary, false) })).toBeVisible()
  await assertUI(linked.getByText(passed)).toBeVisible()
  console.log("Linked worktree reused the preset, kept checklist opt-in local, and ran Git in its own checkout.")

  const manifestOpen = button(linked, localize("Import from repository", "从仓库导入"))
  const manifest = page.getByRole("dialog", { name: localize("Import repository task", "导入仓库任务") })
  const entries = manifest.getByRole("combobox", { name: localize("Repository task", "仓库任务") })
  const confirm = button(manifest, localize("Import task", "确认导入"))
  const taskDirectory = join(fixture.secondary, fixture.relativeCwd)
  await click(manifestOpen)
  await assertUI(confirm).toBeDisabled()
  await select(entries, { label: fixture.manifestName })
  await assertUI(manifest.getByText(fixture.manifestCommand, { exact: true })).toBeVisible()
  await assertUI(manifest.getByText(directoryPattern(taskDirectory))).toBeVisible()
  await click(button(manifest, cancel))
  await assertUI(manifest).toBeHidden()
  await assertUI(tasks.locator("option")).toHaveCount(2)
  await click(manifestOpen)
  await select(entries, { label: fixture.manifestName })
  await assertUI(manifest.getByText(fixture.manifestCommand, { exact: true })).toBeVisible()
  await assertUI(manifest.getByText(directoryPattern(taskDirectory))).toBeVisible()
  await click(confirm)
  await assertUI(manifest).toBeHidden()
  await assertUI(tasks.locator("option:checked")).toHaveText(fixture.manifestName)
  await assertUI(checklist).not.toBeChecked()
  await assertUI(linked.getByRole("textbox", { name: checkCommand })).toHaveValue(fixture.manifestCommand)
  await click(button(linked, runCheck))
  await assertUI(linked.locator("pre").filter({ hasText: /^packages\/example\/\s*$/ })).toBeVisible()
  await assertUI(linked.getByText(passed)).toBeVisible()
  await closeVerification(linked)
  console.log("Repository import displayed both command and linked-checkout directory, needed confirmation, and ran there.")

  // Reopening the primary worktree proves its checklist has not been overwritten by either import.
  await openSession(page, primaryTitle)
  const primary = await openVerification(page)
  await select(primary.getByRole("combobox", { name: localize("Project tasks", "项目任务") }), { label: presetName })
  await assertUI(primary.getByRole("checkbox", { name: required })).toBeChecked()
  await closeVerification(primary)

  const remoteSession = await remote.session.create({ title: remoteTitle, location: { directory: fixture.primary } })
  await remote.session.shell({ sessionID: remoteSession.id, command: "echo " + marker })
  const history = () => remote.message.list({ sessionID: remoteSession.id })
  await assertUI.poll(async () => JSON.stringify((await history()).data)).toContain(marker)

  await attachRemote(page, connection)
  await openSession(page, remoteTitle, remoteName)
  const remoteDialog = await openVerification(page)
  await assertUI(remoteDialog.getByText(directoryPattern(fixture.primary))).toBeVisible()
  const picker = page.getByRole("dialog", { name: changeFolder })
  const move = button(remoteDialog, localize("Move session", "确认移动会话"))
  const directory = async () => (await remote.session.get({ sessionID: remoteSession.id })).location.directory

  await click(button(remoteDialog, changeFolder))
  await click(button(picker, cancel))
  await assertUI(picker).toBeHidden()
  await assertUI(remoteDialog.getByText(directoryPattern(fixture.primary))).toBeVisible()
  expect(await directory()).toMatch(directoryPattern(fixture.primary))

  await click(button(remoteDialog, changeFolder))
  await fill(picker.getByRole("combobox"), fixture.secondary)
  await click(button(picker, localize("Select folder", "选择文件夹")))
  await assertUI(picker).toBeHidden()
  await assertUI(remoteDialog.getByText(directoryPattern(fixture.secondary))).toBeVisible()
  expect(await directory()).toMatch(directoryPattern(fixture.primary))

  await click(move)
  await assertUI(page.locator('[data-slot="session-timeline-notice"][data-type="location-switched"]')).toBeVisible()
  await assertUI(page.locator("[data-composer-pill]").filter({ hasText: directoryPattern(fixture.secondary, false) })).toBeVisible()
  const moved = await remote.session.get({ sessionID: remoteSession.id })
  expect(moved.id).toBe(remoteSession.id)
  expect(moved.location.directory).toMatch(directoryPattern(fixture.secondary))
  const messages = (await history()).data
  expect(JSON.stringify(messages)).toContain(marker)
  expect(messages.some((message) => message.type === "location-switched")).toBe(true)
  console.log("Remote directory picker handled cancel and explicit confirmation, preserving the session ID and history.")
}

async function attachRemote(page: Page, connection: { url: string; password: string }) {
  await click(button(page, home))
  await click(button(page, localize("Settings", "设置")))
  await click(page.getByRole("tab", { name: localize("Servers?", "服务器") }))
  const trigger = button(page, addServer)
  await assertUI(trigger).toBeVisible()

  if (await trigger.getAttribute("aria-haspopup")) {
    await trigger.dispatchEvent("pointerdown", { button: 0, pointerType: "mouse", isPrimary: true })
    const item = page.getByRole("menuitem", { name: addServer })
    await assertUI(item).toBeVisible()
    await item.dispatchEvent("keydown", { key: "Enter", code: "Enter" })
  } else {
    await click(trigger)
  }

  const dialog = page.getByRole("dialog", { name: addServer })
  await click(button(dialog, localize("Use password", "使用密码")))
  await fill(dialog.locator("#dialog-server-url"), connection.url)
  await fill(dialog.locator("#dialog-server-name"), remoteName)
  await fill(dialog.locator("#dialog-server-password"), connection.password)
  await click(button(dialog, addServer))
  await assertUI(dialog).toBeHidden()
}

async function openSession(page: Page, title: string, server?: string) {
  await click(button(page, home))

  if (server) await click(button(page, new RegExp(server)))
  await click(button(page, new RegExp(title)))
  await assertUI(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
}

async function openVerification(page: Page) {
  await click(button(page, verify))
  const dialog = page.getByRole("dialog", { name: verify })
  await assertUI(dialog).toBeVisible()

  return dialog
}

async function closeVerification(dialog: Locator) {
  await click(dialog.locator('[data-slot="dialog-close-button"]'))
  await assertUI(dialog).toBeHidden()
}

function button(parent: Page | Locator, name: RegExp) {
  return parent.getByRole("button", { name })
}

function localize(english: string, chinese: string) {
  return new RegExp("^(?:" + english + "|" + chinese + ")$")
}

function directoryPattern(directory: string, exact = true) {
  const expression = directory.split(/[\\/]/).map((part) => part.replace(/[.*+?^$[\\\]{}()|]/g, "\\$&")).join("[\\\\/]")

  return new RegExp(exact ? "^" + expression + "\\s*$" : expression, process.platform === "win32" ? "i" : "")
}

// A developer window launched from an unattended Windows session can be occluded.
// Dispatch the same control events without trying to raise the window or calibrate mouse coordinates.
async function click(locator: Locator) {
  await assertUI(locator).toBeVisible()
  await assertUI(locator).toBeEnabled()
  await locator.evaluate((element) => {
    if (element instanceof HTMLElement) element.click()
  })
}

async function fill(locator: Locator, value: string) {
  await assertUI(locator).toBeEditable()
  await locator.evaluate((element, next) => {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error("Expected a text control")
    element.value = next
    element.dispatchEvent(new Event("input", { bubbles: true }))
  }, value)
}

async function select(locator: Locator, option: { label: string }) {
  await assertUI(locator).toBeEnabled()
  await assertUI(locator.locator("option").filter({ hasText: option.label })).toHaveCount(1)
  await locator.evaluate((element, label) => {
    if (!(element instanceof HTMLSelectElement)) throw new Error("Expected a select control")
    const match = Array.from(element.options).find((item) => item.label === label)

    if (!match) throw new Error("Missing option " + label)
    element.value = match.value
    element.dispatchEvent(new Event("change", { bubbles: true }))
  }, option.label)
}
