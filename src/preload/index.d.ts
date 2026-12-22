import type { ElectronBridge } from './index'

export interface AccountUsage {
  usedTokens?: number
  limitTokens?: number
  quotaPercent?: number
  requestsRemaining?: number
  resetsAt?: string | number
  tier?: string
  windows?: {
    id: string
    label: string
    bucket?: string
    usedPercent?: number
    resetsAt?: number
    observedAt?: number
  }[]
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
  googleEmail?: string
  isDefault?: boolean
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

export interface ClipboardClip {
  id: string
  text: string
  preview: string
  type: 'json' | 'curl' | 'bash' | 'url' | 'code' | 'text'
  copiedAt: number
  charCount: number
  lineCount: number
}

export interface DirectoryItem {
  name: string
  path: string
  hasChildren: boolean
}

export interface SystemFolder {
  name: string
  path: string
  icon: string
}

export interface HandoffResult {
  success: boolean
  handoffPath: string
  gitStatus: string
  gitDiff: string
  prompt: string
}

export interface ApiRequestInput {
  id: string
  method: string
  url: string
  headers: Record<string, string>
  body?: string
  timeoutMs?: number
  followRedirects?: boolean
}

export interface ApiRedirectHop {
  status: number
  url: string
}

export interface ApiResponseOutput {
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  body: string
  durationMs: number
  sizeBytes: number
  truncated: boolean
  binaryPreviewDataUrl?: string
  redirectChain?: ApiRedirectHop[]
}

export interface ListeningPort {
  port: number
  pid: number
  command: string
  user: string
}

export interface GitBranchInfo {
  isGit: boolean
  branch?: string
  dirty?: boolean
  modifiedCount?: number
}

declare global {
  interface Window {
    electron: ElectronBridge
    api: {
      windowId: string
      movePaneToWindow: (pane: unknown, target: 'new' | 'main') => Promise<boolean>
      takeWindowPanes: () => Promise<unknown[]>
      onPanesAvailable: (cb: () => void) => () => void
      onAccountsChanged: (cb: () => void) => () => void
      detectCLIAgents: () => Promise<
        { cmd: string; name: string; providerId: string; path: string }[]
      >
      getAIAccounts: () => Promise<AIAccount[]>
      saveAIAccount: (account: AIAccount) => Promise<boolean>
      deleteAIAccount: (id: string) => Promise<boolean>
      exportAccounts: () => Promise<string>
      importAccounts: (jsonData: string) => Promise<{ success: boolean; count: number; error?: string }>
      getCLIAccountAuth: (account: AIAccount) => Promise<CLIAccountAuth>
      getAccountUsage: (id: string) => Promise<AccountUsage | null>
      saveAccountUsage: (id: string, usage: AccountUsage | null) => Promise<boolean>
      checkPartitionWebAuth: (
        partition: string,
        providerId: string
      ) => Promise<{ isAuthenticated: boolean; cookieCount: number; userEmail?: string }>
      openExternalURL: (url: string) => Promise<boolean>
      getSystemFolders: () => Promise<SystemFolder[]>
      readDirectory: (dirPath: string) => Promise<DirectoryItem[]>
      selectDirectory: (defaultPath?: string) => Promise<string | null>
      generateHandoffState: (
        cwd: string,
        accountName?: string,
        taskSummary?: string,
        accountId?: string
      ) => Promise<HandoffResult>
      readClipboardText: () => Promise<string>
      writeClipboardText: (text: string) => Promise<boolean>
      getClipboardHistory: () => Promise<ClipboardClip[]>
      clearClipboardHistory: () => Promise<boolean>
      deleteClipboardItem: (id: string) => Promise<boolean>
      copyToClipboard: (text: string) => Promise<boolean>
      readClipboardImage: () => Promise<string | null>
      saveClipboardImageBuffer: (buffer: Uint8Array) => Promise<string | null>
      sendApiRequest: (input: ApiRequestInput) => Promise<ApiResponseOutput>
      cancelApiRequest: (id: string) => void
      sendDesktopNotification: (options: {
        title: string
        body: string
        paneId?: string
      }) => Promise<boolean>
      setKeepAwake: (enabled: boolean) => Promise<boolean>
      getKeepAwakeStatus: () => Promise<boolean>
      broadcastTerminalInput: (input: string) => void
      sendToTerminalTargets: (targetIds: string[], input: string) => void
      requestTerminalHistory: (id: string) => void
      forceKillTerminal: (id: string) => void
      getListeningPorts: () => Promise<ListeningPort[]>
      killPortProcess: (pid: number) => Promise<boolean>
      getGitInfo: (cwd: string) => Promise<GitBranchInfo>
      saveWorkspaceSession: (data: unknown) => Promise<boolean>
      loadWorkspaceSession: () => Promise<unknown>
      getUserAppData: () => Promise<{
        version?: number
        notes?: { id: string; title: string; content: string; updatedAt: number }[]
        apiSaved?: { id: string; name: string; method: string; url: string; headers: string; body: string }[]
        apiHistory?: { id: string; method: string; url: string; status: number; durationMs: number; at: number }[]
        apiEnv?: { id: string; key: string; value: string; enabled: boolean }[]
        apiLocked?: boolean
        keepAwake?: boolean
        stopwatch?: { running: boolean; accumulatedMs: number; startTime: number | null }
        terminalFontSize?: number
        swarmHistory?: string[]
        updatedAt?: number
      }>
      updateUserAppData: (patch: {
        notes?: { id: string; title: string; content: string; updatedAt: number }[]
        apiSaved?: { id: string; name: string; method: string; url: string; headers: string; body: string }[]
        apiHistory?: { id: string; method: string; url: string; status: number; durationMs: number; at: number }[]
        apiEnv?: { id: string; key: string; value: string; enabled: boolean }[]
        apiLocked?: boolean
        keepAwake?: boolean
        stopwatch?: { running: boolean; accumulatedMs: number; startTime: number | null }
        terminalFontSize?: number
        swarmHistory?: string[]
      }) => Promise<Record<string, unknown>>
      getUserDataInfo: () => Promise<{ userDataPath: string }>
      saveGoogleSSOCredentials: (accountId: string, email: string) => Promise<boolean>
      openGoogleLoginWindow: (
        partition: string,
        providerId: string
      ) => Promise<{ success: boolean; email?: string }>
      relaunchApp: () => Promise<void>
      quitApp: () => Promise<void>
      forceQuitApp: () => Promise<void>
      onSystemResume: (cb: () => void) => () => void
      onSystemSuspend: (cb: () => void) => () => void
    }
  }
}
