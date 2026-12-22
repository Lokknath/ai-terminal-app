import { ipcMain, app, session, safeStorage, BrowserWindow } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { readCodexUsage } from './usage-limits'
import { readClaudeUsage } from './claude-usage'
import { getSystemPath } from './agent-registry'
import { backupCorruptFile, writeAtomicJson } from './user-data-store'
import { buildSanitizedBaseEnv } from './pty-manager'
import { getWindowId, sessionFileFor } from './window-manager'
import { isBlockedEnvKey, isGoogleIdentityUrl, isSafeProfileDir, removeProfileCredentials } from './security'

const execFilePromise = promisify(execFile)

export interface UsageWindow {
  id: string
  label: string
  bucket?: string
  usedPercent?: number
  resetsAt?: number
  observedAt?: number
}

export interface AccountUsage {
  usedTokens?: number
  limitTokens?: number
  quotaPercent?: number
  requestsRemaining?: number
  resetsAt?: string | number
  tier?: string
  windows?: UsageWindow[]
  resets?: {
    available?: number
    fullAvailable?: number
    fiveHourAvailable?: number
    expiresAt?: number
  }
  source?: 'local-codex' | 'claude-web' | 'manual'
  observedAt?: number
}

export type UserRole = 'admin' | 'developer' | 'analyst' | 'agent' | 'viewer'
export type UserStatus = 'active' | 'inactive' | 'pending_auth'

export interface AIAccount {
  id: string
  providerId: 'claude' | 'chatgpt' | 'gemini' | 'custom'
  name: string
  displayName?: string
  email?: string
  role?: UserRole
  subscriptionTier?: string
  status?: UserStatus
  url: string
  partition: string
  cliConfigDir?: string
  profileDir?: string
  googleEmail?: string
  isDefault?: boolean
  /** Fixed at creation: this account owns the standard ~/.claude, ~/.codex or ~/.gemini folder. */
  usesHomeDir?: boolean
  usage?: AccountUsage
  envVars?: Record<string, string>
  notes?: string
  createdAt: number
  lastActiveAt?: number
}

export interface CLIAccountAuth {
  loggedIn: boolean
  email?: string
  subscriptionType?: string
  authMethod?: string
  configDir?: string
  usage?: AccountUsage
}

const DEFAULT_ACCOUNTS: AIAccount[] = [
  {
    id: 'claude-default',
    providerId: 'claude',
    name: 'Claude.ai (Main)',
    url: 'https://claude.ai',
    partition: 'persist:account-claude-default',
    isDefault: true,
    role: 'admin',
    status: 'active',
    createdAt: Date.now()
  },
  {
    id: 'chatgpt-default',
    providerId: 'chatgpt',
    name: 'ChatGPT (Main)',
    url: 'https://chatgpt.com',
    partition: 'persist:account-chatgpt-default',
    isDefault: true,
    role: 'developer',
    status: 'active',
    createdAt: Date.now()
  },
  {
    id: 'gemini-default',
    providerId: 'gemini',
    name: 'Gemini (Main)',
    url: 'https://gemini.google.com',
    partition: 'persist:account-gemini-default',
    isDefault: true,
    role: 'developer',
    status: 'active',
    createdAt: Date.now()
  },
  {
    id: 'brave-browser-default',
    providerId: 'custom',
    name: 'Brave Browser',
    url: 'https://search.brave.com',
    partition: 'persist:account-brave-default',
    role: 'viewer',
    status: 'active',
    createdAt: Date.now()
  }
]

function getAccountsFile(): string {
  return path.join(app.getPath('userData'), 'ai-accounts.json')
}

export function normalizePartition(rawPartition?: string, fallbackName = 'account'): string {
  let suffix = (rawPartition || '').trim()
  if (suffix.startsWith('persist:')) {
    suffix = suffix.slice('persist:'.length)
  } else if (suffix.startsWith('persist_')) {
    suffix = suffix.slice('persist_'.length)
  }

  if (!suffix) {
    const slug =
      fallbackName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'account'
    suffix = `account-${slug}-${Date.now()}`
  } else {
    suffix =
      suffix
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .replace(/^-+|-+$/g, '') || `account-${Date.now()}`
  }
  return `persist:${suffix}`
}

type StoredAccount = Omit<AIAccount, 'envVars'> & {
  envVars?: Record<string, string> // Legacy accounts are migrated on the next write.
  envVarsEncrypted?: string
}

let mutationQueue: Promise<unknown> = Promise.resolve()
const inFlightCliAuth = new Map<string, Promise<CLIAccountAuth>>()

function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation)
  mutationQueue = result.catch(() => undefined)
  return result
}

const BUILTIN_HOME_IDS = new Set(['claude-default', 'chatgpt-default', 'gemini-default'])
// Encrypted blobs we could not open (locked keychain, re-signed build). Kept so a
// later write does not erase the user's keys.
const unreadableSecrets = new Map<string, string>()

/** Force an account onto its own web partition and CLI folder. */
function isolateAccount(account: AIAccount, others: AIAccount[]): void {
  const rest = others.filter((a) => a.id !== account.id)
  while (rest.some((a) => a.partition === account.partition)) {
    account.partition = `${account.partition}-${account.id}`
  }
  if (account.cliConfigDir) {
    const dir = path.resolve(getAccountCLIConfigDir(account))
    if (rest.some((a) => path.resolve(getAccountCLIConfigDir(a)) === dir)) {
      account.cliConfigDir = undefined
    }
  }
}

function getLocalSecretKey(): Buffer {
  const keyPath = path.join(app.getPath('userData'), '.nexus-storage.key')
  if (fs.existsSync(keyPath)) {
    const hex = fs.readFileSync(keyPath, 'utf-8').trim()
    if (/^[a-fA-F0-9]{64}$/.test(hex)) return Buffer.from(hex, 'hex')
    backupCorruptFile(keyPath)
  }
  const newKey = crypto.randomBytes(32)
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 })
  const tempPath = `${keyPath}.tmp.${process.pid}`
  fs.writeFileSync(tempPath, newKey.toString('hex'), { mode: 0o600 })
  fs.chmodSync(tempPath, 0o600)
  fs.renameSync(tempPath, keyPath)
  return newKey
}

function encryptWithLocalSecret(text: string): string {
  const key = getLocalSecretKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  let encrypted = cipher.update(text, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const tag = cipher.getAuthTag().toString('hex')
  return `fallback:${iv.toString('hex')}:${tag}:${encrypted}`
}

function decryptWithLocalSecret(payload: string): string | null {
  try {
    const parts = payload.slice(9).split(':')
    if (parts.length !== 3) return null
    const [ivHex, tagHex, encryptedHex] = parts
    const key = getLocalSecretKey()
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'))
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8')
    decrypted += decipher.final('utf8')
    return decrypted
  } catch {
    return null
  }
}

async function encryptEnvVars(envVars: Record<string, string>): Promise<string> {
  const json = JSON.stringify(envVars)
  try {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(json)
      return encrypted.toString('base64')
    }
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(json)
      return encrypted.toString('base64')
    }
  } catch (err) {
    console.warn('[Account Manager] safeStorage encryption fallback activated:', err)
  }
  return encryptWithLocalSecret(json)
}

async function decryptEnvVars(encryptedStr: string): Promise<Record<string, string>> {
  if (encryptedStr.startsWith('fallback:')) {
    const decrypted = decryptWithLocalSecret(encryptedStr)
    if (!decrypted) throw new Error('Stored secrets could not be decrypted')
    return JSON.parse(decrypted) as Record<string, string>
  }
  try {
    const buf = Buffer.from(encryptedStr, 'base64')
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const decrypted = await safeStorage.decryptStringAsync(buf)
      return JSON.parse(decrypted.result) as Record<string, string>
    }
    if (safeStorage.isEncryptionAvailable()) {
      const decrypted = safeStorage.decryptString(buf)
      return JSON.parse(decrypted) as Record<string, string>
    }
  } catch (err) {
    console.warn('[Account Manager] safeStorage decrypt error, trying local secret fallback:', err)
  }
  const fallbackDec = decryptWithLocalSecret(encryptedStr)
  if (!fallbackDec) throw new Error('Stored secrets could not be decrypted')
  return JSON.parse(fallbackDec) as Record<string, string>
}

export async function readAccounts(): Promise<AIAccount[]> {
  try {
    const file = getAccountsFile()
    if (fs.existsSync(file)) {
      // Account metadata can contain old plaintext env vars. Restrict even a legacy file.
      fs.chmodSync(file, 0o600)
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'))
      if (Array.isArray(data)) {
        let repairedPartitions = false
        const accounts = await Promise.all(
          data.map(async (acc: StoredAccount) => {
            let cliConfigDir = acc.cliConfigDir
            if (cliConfigDir && cliConfigDir.includes('gcloud')) {
              cliConfigDir = cliConfigDir.replace('gcloud', 'gemini')
            }
            const normalizedPartition = normalizePartition(acc.partition, acc.name || acc.id)
            if (normalizedPartition !== acc.partition) {
              repairedPartitions = true
            }
            let envVars = acc.envVars
            if (acc.envVarsEncrypted) {
              try {
                envVars = await decryptEnvVars(acc.envVarsEncrypted)
                unreadableSecrets.delete(acc.id)
              } catch {
                envVars = undefined
                unreadableSecrets.set(acc.id, acc.envVarsEncrypted)
              }
            }
            const { envVarsEncrypted: _encrypted, ...account } = acc
            void _encrypted
            return {
              ...account,
              partition: normalizedPartition,
              cliConfigDir,
              envVars
            }
          })
        )

        // Ensure each AI provider has at least one account marked default
        let updatedDefaults = repairedPartitions
        const providers = ['gemini', 'claude', 'chatgpt'] as const
        for (const prov of providers) {
          const provAccounts = accounts.filter((a) => a.providerId === prov)
          if (provAccounts.length > 0 && !provAccounts.some((a) => a.isDefault)) {
            provAccounts[0].isDefault = true
            updatedDefaults = true
          }
        }
        // Decide once which account owns each home CLI folder, so later changes to
        // "default" never move another account onto those credentials.
        for (const account of accounts) {
          if (account.usesHomeDir !== undefined) continue
          account.usesHomeDir =
            BUILTIN_HOME_IDS.has(account.id) ||
            (Boolean(account.isDefault) &&
              !account.cliConfigDir &&
              !accounts.some(
                (a) => a.providerId === account.providerId && BUILTIN_HOME_IDS.has(a.id)
              ))
          updatedDefaults = true
        }
        if (updatedDefaults) {
          // Re-read inside the queue so a stale snapshot cannot undo a newer change.
          void serializeMutation(async () => writeAccounts(await readAccounts())).catch((e) =>
            console.warn('Could not persist updated defaults:', e)
          )
        }

        return accounts
      }
    }
  } catch (err) {
    console.error('Error reading accounts file:', err)
    backupCorruptFile(getAccountsFile())
  }
  // Seed defaults when no valid saved accounts file exists (fresh install or recovered corruption).
  // Written directly: queueing here deadlocks when the caller is itself a queued mutation.
  const defaults = DEFAULT_ACCOUNTS.map((a) => ({ ...a, usesHomeDir: BUILTIN_HOME_IDS.has(a.id) }))
  if (!fs.existsSync(getAccountsFile())) writeAtomicJson(getAccountsFile(), defaults, 0o600)
  return defaults
}

export async function writeAccounts(accounts: AIAccount[]): Promise<void> {
  const file = getAccountsFile()
  const stored: StoredAccount[] = await Promise.all(
    accounts.map(async (account) => {
      const { envVars, ...metadata } = account
      if (!envVars || Object.keys(envVars).length === 0) {
        const kept = unreadableSecrets.get(account.id)
        return kept ? { ...metadata, envVarsEncrypted: kept } : metadata
      }
      const encrypted = await encryptEnvVars(envVars)
      return { ...metadata, envVarsEncrypted: encrypted }
    })
  )
  writeAtomicJson(file, stored, 0o600)
  // Other windows hold their own copy of the account list.
  for (const window of BrowserWindow.getAllWindows?.() ?? []) {
    window.webContents.send('accounts-changed')
  }
}

export function getAccountCLIConfigDir(account: AIAccount): string {
  const home = app.getPath('home')

  if (account.cliConfigDir) {
    if (account.cliConfigDir === '~') return home
    if (account.cliConfigDir.startsWith('~/')) return path.join(home, account.cliConfigDir.slice(2))
    return account.cliConfigDir
  }

  // Primary/default accounts without an explicit isolated folder use the standard home CLI dir
  // so existing CLI histories (~/.claude, ~/.codex, ~/.gemini) remain intact.
  const isDefaultProfile = account.usesHomeDir === true || BUILTIN_HOME_IDS.has(account.id)
  if (isDefaultProfile) {
    if (account.providerId === 'claude') return path.join(home, '.claude')
    if (account.providerId === 'chatgpt') return path.join(home, '.codex')
    if (account.providerId === 'gemini' || (account.providerId as string) === 'antigravity') {
      return path.join(home, '.gemini')
    }
  }

  // Every secondary account is isolated to its own designated profile folder
  if (account.providerId === 'claude') {
    return path.join(home, `.claude-${account.id}`)
  }

  if (account.providerId === 'chatgpt') {
    return path.join(home, `.codex-${account.id}`)
  }

  if (account.providerId === 'gemini' || (account.providerId as string) === 'antigravity') {
    return path.join(home, `.gemini-${account.id}`)
  }

  return path.join(home, `.custom-${account.id}`)
}

interface JwtClaims {
  email?: string
  'https://api.openai.com/profile'?: { email?: string }
  'https://api.openai.com/auth'?: { chatgpt_plan_type?: string }
  [key: string]: unknown
}

function parseJwtPayload(token?: string): JwtClaims | null {
  if (!token) return null
  try {
    const parts = token.split('.')
    if (parts.length >= 2) {
      return JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8')) as JwtClaims
    }
  } catch {
    /* ignore */
  }
  return null
}

export function initAccountManager(): void {
  ipcMain.handle('get-account-usage', async (_event, id: string): Promise<AccountUsage | null> => {
    if (typeof id !== 'string') return null
    const account = (await readAccounts()).find((item) => item.id === id)
    if (!account) return null
    if (account.providerId === 'chatgpt') return readCodexUsage(getAccountCLIConfigDir(account))
    if (account.providerId === 'claude') return readClaudeUsage(account.partition)
    return null
  })

  ipcMain.handle('save-account-usage', (_event, id: string, input: unknown) =>
    serializeMutation(async () => {
      if (typeof id !== 'string') return false
      const accounts = await readAccounts()
      const account = accounts.find((item) => item.id === id)
      if (!account) return false
      if (input === null) {
        delete account.usage
      } else {
        if (!input || typeof input !== 'object') return false
        const candidate = input as AccountUsage
        const allowed = new Set(['five-hour', 'weekly', 'daily'])
        const windows = Array.isArray(candidate.windows)
          ? candidate.windows
              .filter(
                (window) =>
                  window &&
                  typeof window === 'object' &&
                  allowed.has(window.id) &&
                  typeof window.usedPercent === 'number' &&
                  Number.isFinite(window.usedPercent) &&
                  window.usedPercent >= 0 &&
                  window.usedPercent <= 100 &&
                  (window.resetsAt === undefined ||
                    (typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt)))
              )
              .slice(0, 3)
              .map((window) => ({
                id: window.id,
                label:
                  window.id === 'five-hour'
                    ? '5-hour limit'
                    : window.id === 'weekly'
                      ? 'Weekly limit'
                      : 'Daily limit',
                usedPercent: window.usedPercent,
                resetsAt: window.resetsAt
              }))
          : []
        const available = candidate.resets?.available
        const expiresAt = candidate.resets?.expiresAt
        if (
          (available !== undefined &&
            (!Number.isInteger(available) || available < 0 || available > 100)) ||
          (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt < 0))
        ) {
          return false
        }
        account.usage = {
          source: 'manual',
          observedAt: Date.now(),
          windows,
          resets: { available, expiresAt }
        }
      }
      await writeAccounts(accounts)
      return true
    })
  )
  ipcMain.handle('get-ai-accounts', () => readAccounts())

  ipcMain.handle('save-ai-account', (_event, rawAccount: AIAccount) =>
    serializeMutation(async () => {
      if (!rawAccount || typeof rawAccount !== 'object') {
        throw new Error('Account payload is invalid')
      }
      const allowedProviders = new Set(['claude', 'chatgpt', 'gemini', 'custom'])
      if (!allowedProviders.has(rawAccount.providerId)) {
        throw new Error('Unsupported AI provider')
      }
      const name = (rawAccount.name || '').trim()
      if (!name) {
        throw new Error('Account name is required')
      }
      const rawId = (rawAccount.id || '').trim() || `acc-${Date.now()}`
      const id = rawId.replace(/[^a-zA-Z0-9_-]/g, '-') || `acc-${Date.now()}`
      const partition = normalizePartition(rawAccount.partition, name)

      let validatedUrl = typeof rawAccount.url === 'string' ? rawAccount.url.trim() : ''
      try {
        const parsed = new URL(validatedUrl)
        if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) throw new Error()
        validatedUrl = parsed.toString()
      } catch {
        validatedUrl =
          rawAccount.providerId === 'claude'
            ? 'https://claude.ai'
            : rawAccount.providerId === 'chatgpt'
              ? 'https://chatgpt.com'
              : rawAccount.providerId === 'gemini'
                ? 'https://gemini.google.com'
                : 'https://search.brave.com'
      }

      const sanitizedEnvVars: Record<string, string> = {}
      if (rawAccount.envVars && typeof rawAccount.envVars === 'object' && !Array.isArray(rawAccount.envVars)) {
        for (const [k, v] of Object.entries(rawAccount.envVars)) {
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !isBlockedEnvKey(k) && typeof v === 'string') {
            sanitizedEnvVars[k] = v
          }
        }
      }

      const account: AIAccount = {
        id,
        providerId: rawAccount.providerId,
        name,
        displayName: typeof rawAccount.displayName === 'string' ? rawAccount.displayName.trim() || undefined : undefined,
        email: typeof rawAccount.email === 'string' ? rawAccount.email.trim() || undefined : undefined,
        role: rawAccount.role || 'developer',
        subscriptionTier:
          typeof rawAccount.subscriptionTier === 'string'
            ? rawAccount.subscriptionTier.trim() || undefined
            : undefined,
        status: rawAccount.status || 'active',
        url: validatedUrl,
        partition,
        cliConfigDir:
          typeof rawAccount.cliConfigDir === 'string' &&
          // eslint-disable-next-line no-control-regex
          !/[\x00-\x1f\x7f]/.test(rawAccount.cliConfigDir)
            ? rawAccount.cliConfigDir.trim() || undefined
            : undefined,
        googleEmail:
          (typeof rawAccount.googleEmail === 'string' ? rawAccount.googleEmail.trim() : '') ||
          (typeof rawAccount.email === 'string' ? rawAccount.email.trim() : '') ||
          undefined,
        isDefault: Boolean(rawAccount.isDefault),
        usage: rawAccount.usage,
        envVars: Object.keys(sanitizedEnvVars).length > 0 ? sanitizedEnvVars : undefined,
        notes: typeof rawAccount.notes === 'string' ? rawAccount.notes.trim() || undefined : undefined,
        createdAt:
          typeof rawAccount.createdAt === 'number' && Number.isFinite(rawAccount.createdAt)
            ? rawAccount.createdAt
            : Date.now(),
        lastActiveAt: Date.now()
      }

      const accounts = await readAccounts()
      const index = accounts.findIndex((a) => a.id === account.id)
      account.usesHomeDir =
        index >= 0
          ? accounts[index].usesHomeDir
          : !accounts.some((a) => a.providerId === account.providerId)
      isolateAccount(account, accounts)

      // If marked default, clear default from other accounts of the SAME provider
      if (account.isDefault) {
        accounts.forEach((a) => {
          if (a.providerId === account.providerId && a.id !== account.id) {
            a.isDefault = false
          }
        })
      } else {
        const others = accounts.filter(
          (a) => a.providerId === account.providerId && a.id !== account.id
        )
        if (others.length === 0) {
          account.isDefault = true
        }
      }

      if (index >= 0) {
        accounts[index] = account
      } else {
        accounts.push(account)
      }
      await writeAccounts(accounts)
      return true
    })
  )

  ipcMain.handle('delete-ai-account', (_event, id: string) =>
    serializeMutation(async () => {
      if (typeof id !== 'string' || !id.trim()) return false
      const current = await readAccounts()
      const deleted = current.find((a) => a.id === id)
      const accounts = current.filter((a) => a.id !== id)
      // Ensure each provider retains a default account
      const providers = ['gemini', 'claude', 'chatgpt'] as const
      for (const prov of providers) {
        const provAccounts = accounts.filter((a) => a.providerId === prov)
        if (provAccounts.length > 0 && !provAccounts.some((a) => a.isDefault)) {
          provAccounts[0].isDefault = true
        }
      }
      await writeAccounts(accounts)

      if (deleted) {
        try {
          removeProfileCredentials(
            getAccountCLIConfigDir(deleted),
            app.getPath('home'),
            accounts.map(getAccountCLIConfigDir)
          )
        } catch (err) {
          console.warn('[Account Manager] Could not remove login files:', err)
        }
        const partitionStillUsed = accounts.some((a) => a.partition === deleted.partition)
        if (!partitionStillUsed && /^persist:[a-zA-Z0-9_-]+$/.test(deleted.partition)) {
          try {
            await session.fromPartition(deleted.partition).clearStorageData()
          } catch {
            /* ignore session cleanup failure */
          }
        }
        const safeId = deleted.id.replace(/[^a-zA-Z0-9_-]/g, '')
        if (safeId) {
          const accountDataDir = path.join(app.getPath('userData'), 'accounts', safeId)
          try {
            if (fs.existsSync(accountDataDir)) {
              fs.rmSync(accountDataDir, { recursive: true, force: true })
            }
          } catch {
            /* ignore handoff cleanup failure */
          }
        }
      }
      return true
    })
  )

  ipcMain.handle('export-accounts', async () => {
    const accounts = await readAccounts()
    const safeAccounts = accounts.map((acc) => ({
      ...acc,
      envVars: acc.envVars
        ? Object.fromEntries(Object.keys(acc.envVars).map((k) => [k, '••••••••']))
        : undefined
    }))
    return JSON.stringify(
      { version: '1.0', exportedAt: Date.now(), accounts: safeAccounts },
      null,
      2
    )
  })

  ipcMain.handle('import-accounts', async (_event, jsonData: string) => {
    return serializeMutation(async () => {
      try {
        if (typeof jsonData !== 'string' || jsonData.length > 2 * 1024 * 1024) {
          return { success: false, count: 0, error: 'Import payload is invalid or too large' }
        }
        const parsed = JSON.parse(jsonData)
        const incoming: AIAccount[] = Array.isArray(parsed) ? parsed : parsed?.accounts
        if (!Array.isArray(incoming) || incoming.length === 0) {
          return { success: false, count: 0, error: 'No accounts found in import file' }
        }
        const existing = await readAccounts()
        const allowedProviders = new Set(['claude', 'chatgpt', 'gemini', 'custom'])
        let count = 0
        for (const item of incoming) {
          if (!item || typeof item !== 'object') continue
          if (
            typeof item.id !== 'string' ||
            typeof item.name !== 'string' ||
            !allowedProviders.has(item.providerId)
          ) {
            continue
          }
          const safeId = item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
          const safeName = item.name.trim()
          if (!safeId || !safeName) continue

          let validatedUrl = typeof item.url === 'string' ? item.url.trim() : ''
          try {
            const parsedUrl = new URL(validatedUrl)
            if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
              throw new Error()
            }
            validatedUrl = parsedUrl.toString()
          } catch {
            validatedUrl =
              item.providerId === 'claude'
                ? 'https://claude.ai'
                : item.providerId === 'chatgpt'
                  ? 'https://chatgpt.com'
                  : item.providerId === 'gemini'
                    ? 'https://gemini.google.com'
                    : 'https://search.brave.com'
          }

          const partition = normalizePartition(item.partition, safeName)
          const idx = existing.findIndex((e) => e.id === safeId)
          const prevEnv = idx >= 0 ? existing[idx].envVars || {} : {}
          const mergedEnv: Record<string, string> = { ...prevEnv }
          if (item.envVars && typeof item.envVars === 'object' && !Array.isArray(item.envVars)) {
            for (const [k, v] of Object.entries(item.envVars)) {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string') continue
              if (isBlockedEnvKey(k)) continue
              if (v !== '••••••••') {
                mergedEnv[k] = v
              }
            }
          }

          const normalized: AIAccount = {
            ...(idx >= 0 ? existing[idx] : {}),
            id: safeId,
            providerId: item.providerId,
            name: safeName,
            displayName: typeof item.displayName === 'string' ? item.displayName.trim() || undefined : undefined,
            email: typeof item.email === 'string' ? item.email.trim() || undefined : undefined,
            role: item.role || (idx >= 0 ? existing[idx].role : 'developer'),
            subscriptionTier:
              typeof item.subscriptionTier === 'string'
                ? item.subscriptionTier.trim() || undefined
                : undefined,
            status: item.status || (idx >= 0 ? existing[idx].status : 'active'),
            url: validatedUrl,
            partition,
            cliConfigDir:
              typeof item.cliConfigDir === 'string' && isSafeProfileDir(item.cliConfigDir.trim())
                ? item.cliConfigDir.trim()
                : idx >= 0
                  ? existing[idx].cliConfigDir
                  : undefined,
            googleEmail:
              typeof item.googleEmail === 'string'
                ? item.googleEmail.trim() || undefined
                : idx >= 0
                  ? existing[idx].googleEmail
                  : undefined,
            isDefault: Boolean(item.isDefault),
            notes: typeof item.notes === 'string' ? item.notes.trim() || undefined : undefined,
            createdAt:
              typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                ? item.createdAt
                : Date.now(),
            lastActiveAt: Date.now(),
            envVars: Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined
          }

          normalized.usesHomeDir =
            idx >= 0
              ? existing[idx].usesHomeDir
              : !existing.some((a) => a.providerId === normalized.providerId)
          isolateAccount(normalized, existing)

          if (idx >= 0) {
            existing[idx] = normalized
          } else {
            existing.push(normalized)
          }
          count++
        }
        // Guarantee single default per provider after import
        for (const prov of ['gemini', 'claude', 'chatgpt'] as const) {
          const provAccounts = existing.filter((a) => a.providerId === prov)
          if (provAccounts.length === 0) continue
          const defaults = provAccounts.filter((a) => a.isDefault)
          if (defaults.length === 0) {
            provAccounts[0].isDefault = true
          } else if (defaults.length > 1) {
            defaults.slice(1).forEach((d) => {
              d.isDefault = false
            })
          }
        }
        await writeAccounts(existing)
        return { success: count > 0, count, ...(count === 0 ? { error: 'No valid accounts in import file' } : {}) }
      } catch (err) {
        return {
          success: false,
          count: 0,
          error: err instanceof Error ? err.message : 'Invalid JSON file'
        }
      }
    })
  })

  // Detect CLI Google/OAuth auth status & usage asynchronously without blocking UI thread
  ipcMain.handle(
    'get-cli-account-auth',
    async (_event, requested: AIAccount): Promise<CLIAccountAuth> => {
      // Trust the saved record over whatever the renderer sent.
      const account =
        (await readAccounts()).find((a) => a.id === requested?.id) ?? requested
      const cfgDir = getAccountCLIConfigDir(account)
      const inFlightKey = `${account.id}:${account.providerId}:${cfgDir}:${account.googleEmail || ''}:${account.envVars?.GEMINI_API_KEY ? '1' : '0'}`
      const existingCheck = inFlightCliAuth.get(inFlightKey)
      if (existingCheck) return existingCheck

      const checkPromise = (async (): Promise<CLIAccountAuth> => {
        const home = app.getPath('home')
        const isDefaultDir =
          cfgDir === path.join(home, '.claude') ||
          cfgDir === path.join(home, '.codex') ||
          cfgDir === path.join(home, '.gemini')

        const envPath = getSystemPath()

      if (account.providerId === 'claude') {
        // Prefer the CLI's own answer. A credential file alone cannot prove that
        // its token is still accepted by the provider.
        try {
          const { stdout, stderr } = await execFilePromise('claude', ['auth', 'status'], {
            timeout: 8000,
            encoding: 'utf-8',
            env: {
              ...buildSanitizedBaseEnv(process.env),
              PATH: envPath,
              ...(isDefaultDir ? {} : { CLAUDE_CONFIG_DIR: cfgDir })
            }
          }).catch((err) => ({ stdout: err.stdout || '', stderr: err.stderr || '' }))
          const jsonMatch = `${stdout}\n${stderr}`.match(/\{[\s\S]*\}/)
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0])
            if (
              parsed.email &&
              (account.email !== parsed.email || !account.subscriptionTier)
            ) {
              void serializeMutation(async () => {
                const accs = await readAccounts()
                const acc = accs.find((a) => a.id === account.id)
                if (acc) {
                  acc.email = parsed.email
                  if (parsed.subscriptionType) acc.subscriptionTier = parsed.subscriptionType
                  await writeAccounts(accs)
                }
              })
            }
            return {
              loggedIn: !!parsed.loggedIn,
              email: parsed.email,
              subscriptionType: parsed.subscriptionType,
              authMethod: 'claude-cli',
              configDir: cfgDir
            }
          }
        } catch {
          // Fall back to local profile detection when the CLI is unavailable.
        }

        // Fast disk inspection fallback (0ms)
        const possibleJsonPaths = [
          path.join(cfgDir, '.claude.json'),
          path.join(cfgDir, 'claude.json'),
          isDefaultDir ? path.join(home, '.claude.json') : null
        ].filter(Boolean) as string[]

        for (const p of possibleJsonPaths) {
          try {
            if (fs.existsSync(p)) {
              const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'))
              if (parsed.oauthAccount?.emailAddress) {
                const subType = parsed.oauthAccount?.seatTier || 'Pro'
                if (!account.email || !account.subscriptionTier) {
                  void serializeMutation(async () => {
                    const accs = await readAccounts()
                    const acc = accs.find((a) => a.id === account.id)
                    if (acc) {
                      acc.email = acc.email || parsed.oauthAccount.emailAddress
                      acc.subscriptionTier = acc.subscriptionTier || subType
                      await writeAccounts(accs)
                    }
                  })
                }
                return {
                  loggedIn: true,
                  email: parsed.oauthAccount.emailAddress,
                  subscriptionType: subType,
                  authMethod: 'profile-detected',
                  configDir: cfgDir
                }
              }
            }
          } catch {
            /* ignore read error */
          }
        }

        return { loggedIn: false, configDir: cfgDir }
      }

      if (account.providerId === 'chatgpt') {
        // Ensure CODEX_HOME directory exists so codex never crashes with path missing
        try {
          fs.mkdirSync(cfgDir, { recursive: true })
        } catch {
          /* ignore */
        }

        const readCodexAuthInfo = (): { email?: string; plan?: string } => {
          const authJsonPath = path.join(cfgDir, 'auth.json')
          const globalAuthJson = isDefaultDir ? path.join(home, '.codex', 'auth.json') : null
          for (const p of [authJsonPath, globalAuthJson].filter(Boolean) as string[]) {
            try {
              if (fs.existsSync(p)) {
                const data = JSON.parse(fs.readFileSync(p, 'utf-8'))
                const token = data.tokens?.id_token || data.tokens?.access_token
                const payload = parseJwtPayload(token)
                if (payload) {
                  const email =
                    payload.email || payload['https://api.openai.com/profile']?.email || undefined
                  const plan = payload['https://api.openai.com/auth']?.chatgpt_plan_type || 'Plus'
                  return { email, plan }
                }
              }
            } catch {
              /* ignore read error */
            }
          }
          return {}
        }

        try {
          const { stdout, stderr } = await execFilePromise('codex', ['login', 'status'], {
            timeout: 8000,
            encoding: 'utf-8',
            env: {
              ...buildSanitizedBaseEnv(process.env),
              PATH: envPath,
              ...(isDefaultDir ? {} : { CODEX_HOME: cfgDir })
            }
          }).catch((err) => ({ stdout: err.stdout || '', stderr: err.stderr || '' }))
          const status = `${stdout}\n${stderr}`
          if (/\b(?:not )?logged in\b/i.test(status)) {
            const loggedIn = /\blogged in\b/i.test(status) && !/\bnot logged in\b/i.test(status)
            const jwtInfo = loggedIn ? readCodexAuthInfo() : {}
            const resolvedEmail = jwtInfo.email || (loggedIn ? 'Codex account' : undefined)
            const resolvedTier = jwtInfo.plan
              ? `ChatGPT ${jwtInfo.plan}`
              : loggedIn
                ? 'Codex account'
                : undefined
            if (loggedIn && jwtInfo.email && (!account.email || !account.subscriptionTier)) {
              void serializeMutation(async () => {
                const accs = await readAccounts()
                const acc = accs.find((a) => a.id === account.id)
                if (acc) {
                  acc.email = acc.email || jwtInfo.email
                  if (resolvedTier) acc.subscriptionTier = acc.subscriptionTier || resolvedTier
                  await writeAccounts(accs)
                }
              })
            }
            return {
              loggedIn,
              email: resolvedEmail,
              configDir: cfgDir,
              subscriptionType: resolvedTier,
              authMethod: 'codex-cli'
            }
          }
        } catch {
          // Fall back to local profile detection when the CLI is unavailable.
        }

        // Fast disk inspection for auth.json (0ms)
        const jwtFallback = readCodexAuthInfo()
        if (jwtFallback.email || jwtFallback.plan) {
          const email = jwtFallback.email || 'ChatGPT User'
          const sub = `ChatGPT ${jwtFallback.plan || 'Plus'}`
          if (!account.email || !account.subscriptionTier) {
            void serializeMutation(async () => {
              const accs = await readAccounts()
              const acc = accs.find((a) => a.id === account.id)
              if (acc) {
                acc.email = acc.email || email
                acc.subscriptionTier = acc.subscriptionTier || sub
                await writeAccounts(accs)
              }
            })
          }
          return {
            loggedIn: true,
            email,
            configDir: cfgDir,
            subscriptionType: sub,
            authMethod: 'profile-detected'
          }
        }

        return { loggedIn: false, configDir: cfgDir }
      }

      if (account.providerId === 'gemini' || (account.providerId as string) === 'antigravity') {
        // 1. Check if the account has an API key configured
        if (account.envVars?.GEMINI_API_KEY) {
          return {
            loggedIn: true,
            email: 'API Key Configured',
            configDir: cfgDir,
            subscriptionType: 'Gemini API Key',
            authMethod: 'api-key'
          }
        }

        // 2. Check for Antigravity / Gemini CLI OAuth credential files in this account's isolated directory.
        // Do NOT treat jetski_state.pbtxt or settings.json alone as logged in (agy creates them before login).
        const profileCredentialFiles = [
          path.join(cfgDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
          path.join(cfgDir, 'antigravity-cli', 'antigravity-oauth-token'),
          path.join(cfgDir, 'credentials.json'),
          path.join(cfgDir, 'oauth_credentials.json'),
          ...(isDefaultDir
            ? [
                path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
                path.join(home, '.gemini', 'credentials.json'),
                path.join(home, '.gemini', 'oauth_credentials.json')
              ]
            : [])
        ]
        const hasTokenFile = profileCredentialFiles.some((f) => fs.existsSync(f))

        // 3. Detect the actual authenticated email from this profile's agy CLI logs (without reading token secrets).
        let detectedCliEmail: string | undefined
        const logDirs = [
          path.join(cfgDir, '.gemini', 'antigravity-cli', 'log'),
          path.join(cfgDir, 'antigravity-cli', 'log'),
          ...(isDefaultDir ? [path.join(home, '.gemini', 'antigravity-cli', 'log')] : [])
        ]
        for (const logDir of logDirs) {
          try {
            if (!fs.existsSync(logDir)) continue
            const logFiles = fs
              .readdirSync(logDir)
              .filter((f) => f.startsWith('cli-') && f.endsWith('.log'))
              .map((f) => {
                const full = path.join(logDir, f)
                return { full, mtimeMs: fs.statSync(full).mtimeMs }
              })
              .sort((a, b) => b.mtimeMs - a.mtimeMs)
              .slice(0, 3)

            for (const { full } of logFiles) {
              const content = fs.readFileSync(full, 'utf-8')
              const matches = [
                ...content.matchAll(
                  /(?:OAuth: authenticated successfully as |applyAuthResult: email=)([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g
                )
              ]
              if (matches.length > 0) {
                detectedCliEmail = matches[matches.length - 1][1]
                break
              }
            }
            if (detectedCliEmail) break
          } catch {
            /* ignore log inspection error */
          }
        }

        const hasKeychainDefaultAuth = isDefaultDir && Boolean(detectedCliEmail)
        if (hasTokenFile || hasKeychainDefaultAuth) {
          return {
            loggedIn: true,
            email: detectedCliEmail || account.googleEmail || `${account.name} (Active)`,
            configDir: cfgDir,
            subscriptionType: 'Gemini Subscription',
            authMethod: detectedCliEmail ? 'agy-cli' : 'profile-detected'
          }
        }

        return {
          loggedIn: false,
          configDir: cfgDir
        }
      }

        return { loggedIn: false, configDir: cfgDir }
      })()

      inFlightCliAuth.set(inFlightKey, checkPromise)
      try {
        return await checkPromise
      } finally {
        inFlightCliAuth.delete(inFlightKey)
      }
    }
  )

  // Check if Web Chat partition has active session cookies
  ipcMain.handle(
    'check-partition-web-auth',
    async (_event, partition: string, providerId: string) => {
      try {
        if (!/^persist:[a-zA-Z0-9_-]+$/.test(partition)) {
          return { isAuthenticated: false, cookieCount: 0 }
        }
        const ses = session.fromPartition(partition)
        const cookies = await ses.cookies.get({})
        let isAuthenticated = false
        let userEmail: string | undefined
        const onDomain = (domain: string | undefined, host: string): boolean => {
          const normalized = (domain || '').replace(/^\./, '').toLowerCase()
          return normalized === host || normalized.endsWith(`.${host}`)
        }

        if (providerId === 'claude') {
          isAuthenticated = cookies.some(
            (c) => c.name === 'sessionKey' && onDomain(c.domain, 'claude.ai')
          )
        } else if (providerId === 'chatgpt') {
          isAuthenticated = cookies.some(
            (c) =>
              c.name.includes('session-token') &&
              (onDomain(c.domain, 'chatgpt.com') || onDomain(c.domain, 'openai.com'))
          )
        } else if (providerId === 'gemini') {
          isAuthenticated = cookies.some(
            (c) =>
              (c.name === '__Secure-1PSID' || c.name === 'SID' || c.name === 'SSID') && onDomain(c.domain, 'google.com')
          )
          if (isAuthenticated) {
            for (const c of cookies) {
              if (c.value) {
                const m = c.value.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i)
                if (m && !m[1].endsWith('google.com') && !m[1].endsWith('gstatic.com') && !m[1].endsWith('googleapis.com')) {
                  userEmail = m[1]
                  break
                }
              }
            }
            // Auto-persist detected email to account if partition matches
            if (userEmail) {
              const detected = userEmail
              void serializeMutation(async () => {
                const accs = await readAccounts()
                const acc = accs.find((a) => a.partition === partition && a.providerId === 'gemini')
                if (acc && acc.googleEmail !== detected) {
                  acc.googleEmail = detected
                  await writeAccounts(accs)
                }
              })
            }
          }
        }

        return { isAuthenticated, cookieCount: cookies.length, userEmail }
      } catch {
        return { isAuthenticated: false, cookieCount: 0 }
      }
    }
  )

  // Disk-backed workspace session persistence across system/app restarts
  ipcMain.handle('save-workspace-session', async (event, data: unknown) => {
    try {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return false
      const file = sessionFileFor(getWindowId(event.sender))
      writeAtomicJson(file, data, 0o600)
      return true
    } catch (err) {
      console.error('[Session Storage] Failed to save workspace session to disk:', err)
      return false
    }
  })

  ipcMain.handle('load-workspace-session', async (event) => {
    const file = sessionFileFor(getWindowId(event.sender))
    try {
      if (fs.existsSync(file)) {
        try {
          fs.chmodSync(file, 0o600)
        } catch {
          /* ignore */
        }
        return JSON.parse(fs.readFileSync(file, 'utf-8'))
      }
      return null
    } catch {
      backupCorruptFile(file)
      return null
    }
  })

  // Save Google SSO Credentials
  ipcMain.handle(
    'save-google-sso-credentials',
    async (_event, accountId: string, email: string) => {
      return serializeMutation(async () => {
        if (typeof email !== 'string' || !/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email)) return false
        const accounts = await readAccounts()
        const target = accounts.find((a) => a.id === accountId && a.providerId === 'gemini')
        if (target) {
          target.googleEmail = email
          await writeAccounts(accounts)
          return true
        }
        return false
      })
    }
  )

  // Dedicated In-App Google Sign-In Window with Session Partition
  ipcMain.handle(
    'open-google-login-window',
    async (_event, partition: string, providerId: string) => {
      return new Promise<{ success: boolean; email?: string }>((resolve) => {
        try {
          const targetPartition = partition || 'persist:account-gemini-default'
          if (!/^persist:[a-zA-Z0-9_-]+$/.test(targetPartition)) {
            resolve({ success: false })
            return
          }
          const authWin = new BrowserWindow({
            width: 540,
            height: 700,
            show: true,
            title: 'Sign in with Google - Nexus AI Terminal',
            webPreferences: {
              partition: targetPartition,
              contextIsolation: true,
              sandbox: true
            }
          })

          let resolved = false
          let typedEmail: string | undefined = undefined

          const checkSuccess = async (): Promise<void> => {
            if (resolved) return
            try {
              const ses = session.fromPartition(targetPartition)
              const cookies = await ses.cookies.get({})
              const hasAuth = cookies.some(
                (c) =>
                  (c.name === '__Secure-1PSID' || c.name === 'SID' || c.name === 'SSID') &&
                  c.domain &&
                  c.domain.includes('google.com')
              )

              if (hasAuth && isGoogleIdentityUrl(authWin.webContents.getURL())) {
                resolved = true
                let email: string | undefined = undefined

                // 1. Try DOM inspection within the authenticated webContents
                try {
                  const domEmail = await authWin.webContents.executeJavaScript(`
                    (() => {
                      try {
                        const links = Array.from(document.querySelectorAll('a[aria-label*="@"], button[aria-label*="@"], div[aria-label*="@"]'));
                        for (const el of links) {
                          const label = el.getAttribute('aria-label') || '';
                          const m = label.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                          if (m && !m[1].endsWith('google.com')) return m[1];
                        }
                        const idEls = Array.from(document.querySelectorAll('[data-email], [data-identifier], [title*="@"]'));
                        for (const el of idEls) {
                          const val = el.getAttribute('data-email') || el.getAttribute('data-identifier') || el.getAttribute('title') || '';
                          const m = val.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                          if (m && !m[1].endsWith('google.com')) return m[1];
                        }
                        const imgs = Array.from(document.querySelectorAll('img[alt*="@"]'));
                        for (const img of imgs) {
                          const alt = img.getAttribute('alt') || '';
                          const m = alt.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                          if (m && !m[1].endsWith('google.com')) return m[1];
                        }
                        if (window.WIZ_global_data) {
                          const str = JSON.stringify(window.WIZ_global_data);
                          const m = str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/);
                          if (m && !m[1].endsWith('google.com') && !m[1].endsWith('gstatic.com') && !m[1].endsWith('googleapis.com')) return m[1];
                        }
                        return null;
                      } catch {
                        return null;
                      }
                    })()
                  `)
                  if (domEmail && typeof domEmail === 'string') {
                    email = domEmail
                  }
                } catch {
                  /* ignore DOM eval error */
                }

                // 2. Try ACCOUNT_CHOOSER cookie
                if (!email) {
                  const chooser = cookies.find((c) => c.name === 'ACCOUNT_CHOOSER')
                  if (chooser?.value) {
                    const match = chooser.value.match(
                      /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
                    )
                    if (match) email = match[1]
                  }
                }

                // 3. Fallback to typed identifier entered during login
                if (!email && typedEmail) {
                  email = typedEmail
                }

                // If email detected, persist it immediately before resolving
                if (email) {
                  const detected = email
                  await serializeMutation(async () => {
                    const accs = await readAccounts()
                    const acc =
                      accs.find((a) => a.partition === targetPartition) ||
                      (targetPartition ? null : accs.find((a) => a.providerId === 'gemini'))
                    if (acc) {
                      acc.googleEmail = detected
                      await writeAccounts(accs)
                    }
                  })
                }

                setTimeout(() => {
                  if (!authWin.isDestroyed()) authWin.close()
                }, 1000)
                resolve({ success: true, email })
              }
            } catch {
              /* ignore check error */
            }
          }

          const inspectInput = async (): Promise<void> => {
            try {
              if (!isGoogleIdentityUrl(authWin.webContents.getURL())) return
              const val = await authWin.webContents.executeJavaScript(`
                (() => {
                  const input = document.querySelector('input[type="email"], #identifierId, input[name="identifier"]');
                  return input ? input.value : null;
                })()
              `)
              if (val && typeof val === 'string' && val.includes('@')) {
                typedEmail = val.trim()
              }
            } catch {
              /* ignore */
            }
          }

          authWin.webContents.on('did-navigate', (_e, url) => {
            void inspectInput()
            if (
              url.includes('myaccount.google.com') ||
              url.includes('gemini.google.com') ||
              url.includes('accounts.google.com/ManageAccount') ||
              url.includes('google.com/search')
            ) {
              void checkSuccess()
            }
          })

          authWin.webContents.on('did-finish-load', () => {
            void inspectInput()
            void checkSuccess()
          })

          authWin.on('closed', () => {
            if (!resolved) {
              resolved = true
              resolve({ success: false })
            }
          })

          const startUrl =
            providerId === 'gemini'
              ? 'https://accounts.google.com/signin/v2/identifier?service=googleplay&continue=https%3A%2F%2Fgemini.google.com'
              : 'https://accounts.google.com/signin'
          void authWin.loadURL(startUrl)
        } catch {
          resolve({ success: false })
        }
      })
    }
  )
}
