import { BrowserWindow, session, type Session } from "electron"
import { localPreviewURL } from "@opencode/app/loopback"

const allowedOrigins = new Map<number, string>()
let inspectionSession: Session | undefined

function browserSession() {
  if (inspectionSession) return inspectionSession
  const browser = session.fromPartition("freecode-local-preview-capture", { cache: false })
  browser.setPermissionCheckHandler(() => false)
  browser.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  browser.on("will-download", (event) => event.preventDefault())
  browser.webRequest.onBeforeRequest((details, respond) => {
    const expected = details.webContentsId === undefined ? undefined : allowedOrigins.get(details.webContentsId)
    const origin = localPreviewURL(details.url)?.origin
    respond({ cancel: !expected || origin !== expected || !["GET", "HEAD"].includes(details.method) })
  })
  inspectionSession = browser
  return browser
}

export async function captureLocalPreview(value: string, signal: AbortSignal) {
  const url = localPreviewURL(value)
  if (!url || signal.aborted || allowedOrigins.size > 0) return null
  const browser = browserSession()
  const window = new BrowserWindow({
    show: false,
    width: 1200,
    height: 760,
    useContentSize: true,
    webPreferences: { session: browser, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const page = window.webContents
  const id = page.id
  const abort = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const destroy = () => {
    if (!window.isDestroyed()) window.destroy()
  }
  allowedOrigins.set(id, url.origin)
  abort.addEventListener("abort", destroy, { once: true })
  const errors = new Set<string>()
  const remember = (line: string) => {
    if (errors.size < 20) errors.add(line.slice(0, 300))
  }
  page.setWindowOpenHandler(() => ({ action: "deny" }))
  page.on("will-frame-navigate", (event) => {
    if (localPreviewURL(event.url)?.origin !== url.origin) event.preventDefault()
  })
  page.on("will-redirect", (event) => {
    if (localPreviewURL(event.url)?.origin !== url.origin) event.preventDefault()
  })
  page.on("console-message", ({ level, message }) => {
    if (level === "warning" || level === "error") remember(`[${level}] ${message}`)
  })
  page.on("did-frame-finish-load", (_event, isMainFrame) => {
    if (isMainFrame && localPreviewURL(page.getURL())?.origin !== url.origin) destroy()
  })
  browser.webRequest.onCompleted({ urls: [`${url.origin}/*`] }, (details) => {
    if (details.webContentsId === id && details.statusCode >= 400) {
      const target = URL.parse(details.url)
      if (target) remember(`HTTP ${details.statusCode} ${target.pathname}`)
    }
  })
  try {
    await browser.setProxy({ mode: "direct" })
    await browser.clearStorageData()
    if (abort.aborted) return null
    await page.loadURL(url.href)
    const image = await page.capturePage()
    if (abort.aborted || image.isEmpty()) return null
    const jpg = image.resize({ width: 1000 }).toJPEG(80)
    return { image: "data:image/jpeg;base64," + jpg.toString("base64"), diagnostics: Array.from(errors) }
  } catch {
    return null
  } finally {
    browser.webRequest.onCompleted(null)
    abort.removeEventListener("abort", destroy)
    destroy()
    allowedOrigins.delete(id)
  }
}
