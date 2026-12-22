import { clipboard, ipcMain, app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { backupCorruptFile, writeAtomicJson } from './user-data-store'
import { looksLikeSecret } from './security'

export interface ClipboardClip {
  id: string
  text: string
  preview: string
  type: 'json' | 'curl' | 'bash' | 'url' | 'code' | 'text'
  copiedAt: number
  charCount: number
  lineCount: number
}

const MAX_CLIPS = 50
const MAX_CLIP_CHARS = 256 * 1024
let clips: ClipboardClip[] = []
let lastTrackedText = ''
let pollInterval: NodeJS.Timeout | null = null
let pollingActive = false

function startClipboardPolling(): void {
  if (pollInterval) clearInterval(pollInterval)
  pollingActive = true
  pollInterval = setInterval(async () => {
    try {
      const text = await clipboard.readText()
      if (!text || typeof text !== 'string' || text === lastTrackedText) return
      // Password managers mark their copies as concealed.
      if (await clipboard.has('org.nspasteboard.ConcealedType')) {
        lastTrackedText = text
        return
      }
      const trimmed = text.trim()
      if (trimmed && trimmed !== lastTrackedText.trim()) {
        recordClip(text)
      }
    } catch {
      // ignore
    }
  }, 1500)
}

export function pauseClipboardPolling(): void {
  pollingActive = false
  if (pollInterval) {
    clearInterval(pollInterval)
    pollInterval = null
  }
}

export function resumeClipboardPolling(): void {
  if (!pollingActive) {
    startClipboardPolling()
  }
}

function getHistoryFilePath(): string {
  return path.join(app.getPath('userData'), 'clipboard-history.json')
}

function detectClipType(text: string): ClipboardClip['type'] {
  const trimmed = text.trim()
  if (!trimmed) return 'text'

  // URL
  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) return 'url'

  // cURL
  if (/^curl\s+/i.test(trimmed) || /--request|--header|-H\s+['"]/i.test(trimmed)) return 'curl'

  // JSON
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed)
      return 'json'
    } catch {
      // not valid json
    }
  }

  // Bash / Shell commands
  const shellKeywords = [
    'git ',
    'npm ',
    'pnpm ',
    'yarn ',
    'npx ',
    'docker ',
    'kubectl ',
    'cd ',
    'ls ',
    'cat ',
    'export ',
    'source ',
    'cargo ',
    'brew ',
    'chmod ',
    'chown ',
    'sudo '
  ]
  if (shellKeywords.some((kw) => trimmed.startsWith(kw) || trimmed.includes(`\n${kw}`))) {
    return 'bash'
  }

  // Code (heuristics: curly braces, indentation, semi-colons, function/class keywords)
  if (
    /\b(function|const|let|var|class|interface|import|from|return|def|fn|pub|impl)\b/.test(
      trimmed
    ) &&
    /[{};=()]/.test(trimmed)
  ) {
    return 'code'
  }

  return 'text'
}

function generatePreview(text: string): string {
  const lines = text.split(/\r?\n/)
  const firstLines = lines.slice(0, 3).join(' ').trim()
  return firstLines.length > 140 ? `${firstLines.slice(0, 137)}...` : firstLines
}

function loadHistory(): void {
  const file = getHistoryFilePath()
  try {
    if (fs.existsSync(file)) {
      try {
        fs.chmodSync(file, 0o600)
      } catch {
        /* ignore */
      }
      const data = fs.readFileSync(file, 'utf-8')
      const parsed = JSON.parse(data)
      if (Array.isArray(parsed)) {
        clips = parsed
          .filter(
            (c) =>
              c &&
              typeof c.id === 'string' &&
              typeof c.text === 'string' &&
              typeof c.copiedAt === 'number'
          )
          .slice(0, MAX_CLIPS)
      }
    }
  } catch (err) {
    console.warn('Failed to read clipboard history from disk:', err)
    backupCorruptFile(file)
  }
}

function saveHistory(): void {
  try {
    const file = getHistoryFilePath()
    writeAtomicJson(file, clips.slice(0, MAX_CLIPS), 0o600)
  } catch (err) {
    console.warn('Failed to save clipboard history to disk:', err)
  }
}

export function recordClip(text: string): ClipboardClip | null {
  if (typeof text !== 'string') return null
  const boundedText = text.length > MAX_CLIP_CHARS ? text.slice(0, MAX_CLIP_CHARS) : text
  const trimmed = boundedText.trim()
  if (!trimmed || trimmed === lastTrackedText.trim()) return null
  lastTrackedText = boundedText
  // Passwords and tokens must never reach the on-disk history.
  if (looksLikeSecret(boundedText)) return null

  // Remove duplicate if already present
  clips = clips.filter((c) => c.text.trim() !== trimmed)

  const clip: ClipboardClip = {
    id: crypto.randomUUID(),
    text: boundedText,
    preview: generatePreview(boundedText),
    type: detectClipType(boundedText),
    copiedAt: Date.now(),
    charCount: text.length,
    lineCount: boundedText.split(/\r?\n/).length
  }

  clips.unshift(clip)
  if (clips.length > MAX_CLIPS) {
    clips = clips.slice(0, MAX_CLIPS)
  }

  saveHistory()
  return clip
}

export function initClipboardManager(): void {
  loadHistory()

  // Track initial clipboard state
  void (async () => {
    try {
      const current = await clipboard.readText()
      if (current && typeof current === 'string' && current.trim()) {
        lastTrackedText = current
        if (!clips.some((c) => c.text.trim() === current.trim())) {
          recordClip(current)
        }
      }
    } catch {
      // ignore
    }
  })()

  // Poller to detect external copy operations (paused automatically on system suspend/lock)
  startClipboardPolling()

  // IPC Handlers
  ipcMain.handle('get-clipboard-history', () => {
    return clips
  })

  ipcMain.handle('clear-clipboard-history', () => {
    clips = []
    saveHistory()
    return true
  })

  ipcMain.handle('delete-clipboard-item', (_e, id: string) => {
    clips = clips.filter((c) => c.id !== id)
    saveHistory()
    return true
  })

  ipcMain.handle('copy-to-clipboard', (_e, text: string) => {
    clipboard.writeText(text)
    recordClip(text)
    return true
  })
}
