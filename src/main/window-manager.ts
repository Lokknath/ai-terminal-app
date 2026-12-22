// Extra workspace windows. Terminals live in the main process, so moving a pane
// between windows only re-attaches its output; the shell keeps running.
import { app, ipcMain, type BrowserWindow, type WebContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export const MAIN_WINDOW = 'main'
const SESSION_FILE = /^workspace-session-(w\d+)\.json$/

const windows = new Map<string, BrowserWindow>()
const ids = new WeakMap<WebContents, string>()
const queues = new Map<string, unknown[]>()

export function getWindowId(contents?: WebContents): string {
  return (contents && ids.get(contents)) || MAIN_WINDOW
}

export function getAppWindows(): BrowserWindow[] {
  return [...windows.values()].filter((w) => !w.isDestroyed())
}

export function isAppContents(contents: WebContents | null): boolean {
  return contents !== null && ids.has(contents)
}

export function sessionFileFor(windowId: string): string {
  const name =
    windowId === MAIN_WINDOW ? 'workspace-session.json' : `workspace-session-${windowId}.json`
  return path.join(app.getPath('userData'), name)
}

function readPanes(windowId: string): unknown[] {
  try {
    const data = JSON.parse(fs.readFileSync(sessionFileFor(windowId), 'utf8'))
    return Array.isArray(data?.panes) ? data.panes : []
  } catch {
    return []
  }
}

export function savedWindowIds(): string[] {
  try {
    return fs
      .readdirSync(app.getPath('userData'))
      .map((name) => SESSION_FILE.exec(name)?.[1])
      .filter((id): id is string => Boolean(id) && readPanes(id as string).length > 0)
  } catch {
    return []
  }
}

export function nextWindowId(): string {
  const taken = new Set([...windows.keys(), ...savedWindowIds()])
  let n = 2
  while (taken.has(`w${n}`)) n++
  return `w${n}`
}

function deliver(windowId: string, panes: unknown[]): void {
  if (panes.length === 0) return
  queues.set(windowId, [...(queues.get(windowId) ?? []), ...panes])
  const target = windows.get(windowId)
  if (target && !target.isDestroyed()) {
    target.webContents.send('window-panes-available')
    target.show()
    target.focus()
  }
}

/** Track a window. Closing a secondary window hands its panes back to the main one. */
export function registerWindow(
  windowId: string,
  window: BrowserWindow,
  isQuitting: () => boolean
): void {
  windows.set(windowId, window)
  ids.set(window.webContents, windowId)
  window.on('close', () => {
    if (windowId === MAIN_WINDOW || isQuitting()) return
    deliver(MAIN_WINDOW, readPanes(windowId))
    fs.rmSync(sessionFileFor(windowId), { force: true })
  })
  window.once('closed', () => windows.delete(windowId))
}

function isPane(value: unknown): value is { id: string; type: string } {
  const pane = value as { id?: unknown; type?: unknown }
  return (
    Boolean(pane) &&
    typeof pane.id === 'string' &&
    (pane.type === 'terminal' || pane.type === 'webchat')
  )
}

export function initWindowManager(openWindow: (windowId: string) => void): void {
  ipcMain.handle('window-move-pane', (event, pane: unknown, target: unknown) => {
    if (!isPane(pane)) return false
    const source = getWindowId(event.sender)
    let destination = target === 'new' ? nextWindowId() : String(target)
    if (target === 'new') openWindow(destination)
    else if (!windows.has(destination)) destination = MAIN_WINDOW
    if (destination === source) return false
    deliver(destination, [pane])
    return true
  })
  ipcMain.handle('window-take-panes', (event) => {
    const windowId = getWindowId(event.sender)
    const panes = queues.get(windowId) ?? []
    queues.delete(windowId)
    return panes
  })
}
