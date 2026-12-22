import { app, ipcMain, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export interface StoredNote {
  id: string
  title: string
  content: string
  updatedAt: number
}

export interface StoredApiRequest {
  id: string
  name: string
  method: string
  url: string
  headers: string
  body: string
}

export interface StoredApiHistoryItem {
  id: string
  method: string
  url: string
  status: number
  durationMs: number
  at: number
}

export interface StoredEnvVar {
  id: string
  key: string
  value: string
  enabled: boolean
}

export interface StoredStopwatch {
  running: boolean
  accumulatedMs: number
  startTime: number | null
}

export interface UserAppData {
  version: 1
  notes?: StoredNote[]
  apiSaved?: StoredApiRequest[]
  apiHistory?: StoredApiHistoryItem[]
  apiEnv?: StoredEnvVar[]
  /** True when the OS keychain refused to open the stored API data. */
  apiLocked?: boolean
  keepAwake?: boolean
  stopwatch?: StoredStopwatch
  terminalFontSize?: number
  swarmHistory?: string[]
  updatedAt: number
}

export function ensureUserDataDir(): string {
  const dir = app.getPath('userData')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function writeAtomicJson(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.tmp.${process.pid}`
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode })
    fs.chmodSync(tempPath, mode)
    fs.renameSync(tempPath, filePath)
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath)
    } catch {
      /* ignore cleanup error */
    }
    throw err
  }
}

export function backupCorruptFile(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const backupPath = `${filePath}.corrupt-${Date.now()}`
    fs.renameSync(filePath, backupPath)
    try {
      fs.chmodSync(backupPath, 0o600)
    } catch {
      /* ignore */
    }
    console.warn(`[UserData] Backed up corrupt file to ${backupPath}`)
    return backupPath
  } catch {
    return null
  }
}

export function readJsonSafe<T>(
  filePath: string,
  options: { backupOnCorrupt?: boolean } = {}
): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    try {
      fs.chmodSync(filePath, 0o600)
    } catch {
      /* ignore on platforms without POSIX chmod */
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch (err) {
    console.error(`[UserData] Failed parsing ${filePath}:`, err)
    if (options.backupOnCorrupt) {
      backupCorruptFile(filePath)
    }
    return null
  }
}

function getAppDataFile(): string {
  return path.join(ensureUserDataDir(), 'app-data.json')
}

function sanitizeNotes(raw: unknown): StoredNote[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .filter(
      (item): item is StoredNote =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredNote).id === 'string' &&
        typeof (item as StoredNote).title === 'string' &&
        typeof (item as StoredNote).content === 'string' &&
        typeof (item as StoredNote).updatedAt === 'number' &&
        Number.isFinite((item as StoredNote).updatedAt)
    )
    .slice(0, 100)
    .map((n) => ({
      id: n.id.slice(0, 120),
      title: n.title.slice(0, 200),
      content: n.content.slice(0, 500_000),
      updatedAt: n.updatedAt
    }))
}

function sanitizeApiSaved(raw: unknown): StoredApiRequest[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .filter(
      (item): item is StoredApiRequest =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredApiRequest).id === 'string' &&
        typeof (item as StoredApiRequest).name === 'string' &&
        typeof (item as StoredApiRequest).method === 'string' &&
        typeof (item as StoredApiRequest).url === 'string'
    )
    .slice(0, 40)
    .map((r) => ({
      id: r.id.slice(0, 120),
      name: r.name.slice(0, 200),
      method: r.method.slice(0, 16),
      url: r.url.slice(0, 8192),
      headers: typeof r.headers === 'string' ? r.headers.slice(0, 64_000) : '',
      body: typeof r.body === 'string' ? r.body.slice(0, 2_000_000) : ''
    }))
}

function sanitizeApiHistory(raw: unknown): StoredApiHistoryItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .filter(
      (item): item is StoredApiHistoryItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredApiHistoryItem).id === 'string' &&
        typeof (item as StoredApiHistoryItem).method === 'string' &&
        typeof (item as StoredApiHistoryItem).url === 'string' &&
        typeof (item as StoredApiHistoryItem).status === 'number'
    )
    .slice(0, 30)
    .map((h) => ({
      id: h.id.slice(0, 120),
      method: h.method.slice(0, 16),
      url: h.url.slice(0, 8192),
      status: h.status,
      durationMs: typeof h.durationMs === 'number' && Number.isFinite(h.durationMs) ? h.durationMs : 0,
      at: typeof h.at === 'number' && Number.isFinite(h.at) ? h.at : Date.now()
    }))
}

function sanitizeApiEnv(raw: unknown): StoredEnvVar[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw
    .filter(
      (item): item is StoredEnvVar =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredEnvVar).key === 'string' &&
        typeof (item as StoredEnvVar).value === 'string'
    )
    .slice(0, 100)
    .map((v, index) => ({
      id: typeof v.id === 'string' ? v.id.slice(0, 120) : `env-${index}`,
      key: v.key.slice(0, 200),
      value: v.value.slice(0, 16_000),
      enabled: v.enabled !== false
    }))
}

type ApiSecrets = Pick<UserAppData, 'apiSaved' | 'apiHistory' | 'apiEnv'>
type AppDataFile = Partial<UserAppData> & { apiSecrets?: string }

const canEncrypt = (): boolean => Boolean(safeStorage?.isEncryptionAvailable?.())

/** Null means the blob exists but cannot be opened right now. */
function openApiSecrets(parsed: AppDataFile): ApiSecrets | null {
  if (!parsed.apiSecrets) return parsed
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.apiSecrets, 'base64')))
  } catch {
    return null
  }
}

/** Saved requests, history and variables carry tokens: encrypt them for disk. */
function sealAppData(data: UserAppData, lockedBlob?: string): AppDataFile {
  const { apiSaved, apiHistory, apiEnv, apiLocked, ...rest } = data
  if (apiLocked) return { ...rest, apiSecrets: lockedBlob }
  if (!canEncrypt()) return { ...rest, apiSaved, apiHistory, apiEnv }
  const json = JSON.stringify({ apiSaved, apiHistory, apiEnv })
  return { ...rest, apiSecrets: safeStorage.encryptString(json).toString('base64') }
}

function sanitizeStopwatch(raw: unknown): StoredStopwatch | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const sw = raw as StoredStopwatch
  if (typeof sw.accumulatedMs !== 'number' || !Number.isFinite(sw.accumulatedMs)) return undefined
  return {
    running: Boolean(sw.running),
    accumulatedMs: Math.max(0, sw.accumulatedMs),
    startTime: typeof sw.startTime === 'number' && Number.isFinite(sw.startTime) ? sw.startTime : null
  }
}

export function readUserAppData(filePath = getAppDataFile()): UserAppData {
  const parsed = readJsonSafe<AppDataFile>(filePath, { backupOnCorrupt: true })
  if (!parsed || typeof parsed !== 'object') {
    return { version: 1, updatedAt: 0 }
  }
  const secrets = openApiSecrets(parsed)
  return {
    version: 1,
    notes: sanitizeNotes(parsed.notes),
    apiSaved: sanitizeApiSaved(secrets?.apiSaved),
    apiHistory: sanitizeApiHistory(secrets?.apiHistory),
    apiEnv: sanitizeApiEnv(secrets?.apiEnv),
    ...(secrets ? {} : { apiLocked: true }),
    keepAwake: typeof parsed.keepAwake === 'boolean' ? parsed.keepAwake : undefined,
    stopwatch: sanitizeStopwatch(parsed.stopwatch),
    terminalFontSize:
      typeof parsed.terminalFontSize === 'number' &&
      parsed.terminalFontSize >= 8 &&
      parsed.terminalFontSize <= 32
        ? parsed.terminalFontSize
        : undefined,
    swarmHistory: Array.isArray(parsed.swarmHistory)
      ? parsed.swarmHistory.filter((s): s is string => typeof s === 'string').slice(0, 50)
      : undefined,
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
  }
}

let appDataQueue: Promise<unknown> = Promise.resolve()

export function updateUserAppData(
  patch: Partial<UserAppData>,
  filePath = getAppDataFile()
): Promise<UserAppData> {
  const op = appDataQueue.then(() => {
    const current = readUserAppData(filePath)
    const next: UserAppData = {
      ...current,
      updatedAt: Date.now()
    }
    if ('notes' in patch) {
      const sanitized = sanitizeNotes(patch.notes)
      if (sanitized) next.notes = sanitized
    }
    if ('apiSaved' in patch) {
      const sanitized = sanitizeApiSaved(patch.apiSaved)
      if (sanitized) next.apiSaved = sanitized
    }
    if ('apiHistory' in patch) {
      const sanitized = sanitizeApiHistory(patch.apiHistory)
      if (sanitized) next.apiHistory = sanitized
    }
    if ('apiEnv' in patch) {
      const sanitized = sanitizeApiEnv(patch.apiEnv)
      if (sanitized) next.apiEnv = sanitized
    }
    if (typeof patch.keepAwake === 'boolean') {
      next.keepAwake = patch.keepAwake
    }
    if ('stopwatch' in patch) {
      const sanitized = sanitizeStopwatch(patch.stopwatch)
      if (sanitized) next.stopwatch = sanitized
    }
    if (
      typeof patch.terminalFontSize === 'number' &&
      Number.isFinite(patch.terminalFontSize) &&
      patch.terminalFontSize >= 8 &&
      patch.terminalFontSize <= 32
    ) {
      next.terminalFontSize = patch.terminalFontSize
    }
    if (Array.isArray(patch.swarmHistory)) {
      next.swarmHistory = patch.swarmHistory
        .filter((s): s is string => typeof s === 'string')
        .slice(0, 50)
    }
    const lockedBlob = current.apiLocked
      ? readJsonSafe<AppDataFile>(filePath)?.apiSecrets
      : undefined
    writeAtomicJson(filePath, sealAppData(next, lockedBlob), 0o600)
    return next
  })
  appDataQueue = op.catch(() => undefined)
  return op
}

export function initUserDataStore(): void {
  ensureUserDataDir()
  // Re-write data left in plain text by earlier versions.
  const stored = readJsonSafe<AppDataFile>(getAppDataFile())
  if ((stored?.apiSaved || stored?.apiHistory) && canEncrypt()) void updateUserAppData({})
  ipcMain.handle('get-user-app-data', () => readUserAppData())
  ipcMain.handle('update-user-app-data', (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return readUserAppData()
    }
    return updateUserAppData(patch as Partial<UserAppData>)
  })
  ipcMain.handle('get-user-data-info', () => ({
    userDataPath: app.getPath('userData')
  }))
}
