import { useState, useEffect, useCallback, useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { useApp } from '../store/AppContext'
import {
  X,
  Plus,
  Trash2,
  ExternalLink,
  Check,
  Edit2,
  Terminal,
  Globe,
  RefreshCw,
  AlertCircle,
  Sparkles,
  Star,
  Key,
  Eye,
  EyeOff,
  Download,
  Upload,
  Search,
  CornerDownLeft,
  Zap,
  CheckCircle2
} from 'lucide-react'
import {
  AIAccount,
  DetectedCLI,
  CLIAccountAuth,
  UserRole,
  UserStatus,
  getProviderCliLoginCommand
} from '../types'
import { SubscriptionBadge } from './SubscriptionBadge'

interface SettingsModalProps {
  onOpenAccountLogin?: (account: AIAccount) => void
  onOpenTerminalWithAccount?: (account: AIAccount, command?: string) => void
}

interface AccountLiveStatus {
  cliAuth?: CLIAccountAuth
  webAuth?: { isAuthenticated: boolean; cookieCount: number; userEmail?: string }
  isChecking?: boolean
}

export default function SettingsModal({
  onOpenAccountLogin,
  onOpenTerminalWithAccount
}: SettingsModalProps): JSX.Element {
  const { state, dispatch } = useApp()
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, () => dispatch({ type: 'SET_SHOW_SETTINGS', show: false }))
  const [activeTab, setActiveTab] = useState<'accounts' | 'cli' | 'automation'>('accounts')
  const [accounts, setAccounts] = useState<AIAccount[]>([])
  const [detectedCLIs, setDetectedCLIs] = useState<DetectedCLI[]>([])
  const [accountStatuses, setAccountStatuses] = useState<Record<string, AccountLiveStatus>>({})
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [providerFilter, setProviderFilter] = useState<
    'all' | 'claude' | 'chatgpt' | 'gemini' | 'custom'
  >('all')
  const [searchQuery, setSearchQuery] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // New account form state
  const [showAddForm, setShowAddForm] = useState(false)
  const [newProvider, setNewProvider] = useState<'claude' | 'chatgpt' | 'gemini' | 'custom'>(
    'claude'
  )
  const [newName, setNewName] = useState('')
  const [newDisplayName, setNewDisplayName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newRole, setNewRole] = useState<UserRole>('developer')
  const [newSubscriptionTier, setNewSubscriptionTier] = useState('Pro')
  const [newStatus, setNewStatus] = useState<UserStatus>('active')
  const [newNotes, setNewNotes] = useState('')
  const [newUrl, setNewUrl] = useState('https://claude.ai')
  const [newCliConfigDir, setNewCliConfigDir] = useState('')
  const [newGoogleEmail, setNewGoogleEmail] = useState('')
  const [newEnvVars, setNewEnvVars] = useState<{ key: string; value: string; masked: boolean }[]>(
    []
  )

  // Inline editing state for existing accounts
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDisplayName, setEditDisplayName] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editRole, setEditRole] = useState<UserRole>('developer')
  const [editSubscriptionTier, setEditSubscriptionTier] = useState('')
  const [editStatus, setEditStatus] = useState<UserStatus>('active')
  const [editNotes, setEditNotes] = useState('')
  const [editUrl, setEditUrl] = useState('')
  const [editCliConfigDir, setEditCliConfigDir] = useState('')
  const [editGoogleEmail, setEditGoogleEmail] = useState('')
  const [editEnvVars, setEditEnvVars] = useState<{ key: string; value: string; masked: boolean }[]>(
    []
  )

  const defaultUrls: Record<string, string> = {
    claude: 'https://claude.ai',
    chatgpt: 'https://chatgpt.com',
    gemini: 'https://gemini.google.com',
    custom: 'https://'
  }

  const computeDefaultConfigDir = (
    provider: 'claude' | 'chatgpt' | 'gemini' | 'custom',
    name: string
  ): string => {
    const slug = name.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'account'
    const prefix =
      provider === 'claude'
        ? '~/.claude-'
        : provider === 'chatgpt'
          ? '~/.codex-'
          : provider === 'gemini'
            ? '~/.gemini-'
            : ''
    if (!prefix) return ''
    const used = new Set(
      [...accounts, ...state.aiAccounts]
        .map((a) => (a.cliConfigDir || '').trim().toLowerCase())
        .filter(Boolean)
    )
    let candidate = `${prefix}${slug}`
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${prefix}${slug}-${suffix}`
      suffix++
    }
    return candidate
  }

  const refreshStatuses = useCallback(async (accs: AIAccount[]): Promise<void> => {
    setIsRefreshing(true)
    await Promise.all(
      accs.map(async (acc) => {
        try {
          const [cliAuth, webAuth] = await Promise.all([
            window.api.getCLIAccountAuth(acc).catch(() => ({ loggedIn: false })),
            window.api
              .checkPartitionWebAuth(acc.partition, acc.providerId)
              .catch(() => ({ isAuthenticated: false, cookieCount: 0 }))
          ])
          setAccountStatuses((prev) => ({
            ...prev,
            [acc.id]: { cliAuth, webAuth, isChecking: false }
          }))
        } catch {
          /* skip */
        }
      })
    )
    setIsRefreshing(false)
  }, [])

  const loadData = useCallback(async (): Promise<void> => {
    try {
      const [accs, clis] = await Promise.all([
        window.api.getAIAccounts(),
        window.api.detectCLIAgents()
      ])
      setAccounts(accs)
      dispatch({ type: 'SET_AI_ACCOUNTS', accounts: accs })
      setDetectedCLIs(clis)
      void refreshStatuses(accs)
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Could not load settings',
        error: true
      })
    }
  }, [dispatch, refreshStatuses])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData()
  }, [loadData])

  const handleProviderChange = (prov: 'claude' | 'chatgpt' | 'gemini' | 'custom'): void => {
    setNewProvider(prov)
    setNewUrl(defaultUrls[prov] || 'https://')
    const defaultName =
      prov === 'claude'
        ? 'Claude (Work)'
        : prov === 'chatgpt'
          ? 'ChatGPT (Work)'
          : prov === 'gemini'
            ? 'Gemini (Work)'
            : 'Custom Portal'
    setNewName(defaultName)
    setNewCliConfigDir(computeDefaultConfigDir(prov, defaultName))
  }

  const applyPreset = (preset: 'personal' | 'work' | 'secondary'): void => {
    const provName =
      newProvider === 'claude'
        ? 'Claude'
        : newProvider === 'chatgpt'
          ? 'ChatGPT'
          : newProvider === 'gemini'
            ? 'Gemini'
            : 'Account'
    const name = `${provName} (${preset.charAt(0).toUpperCase() + preset.slice(1)})`
    setNewName(name)
    setNewCliConfigDir(computeDefaultConfigDir(newProvider, name))
  }

  const saveNewAccount = async (): Promise<void> => {
    const name = newName.trim()
    let url: URL
    try {
      url = new URL(newUrl.trim())
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error()
    } catch {
      setFeedback({
        message: 'Enter a valid website URL starting with https:// or http://.',
        error: true
      })
      return
    }
    if (!name) {
      setFeedback({ message: 'Enter a name for this account.', error: true })
      return
    }
    setIsSaving(true)
    setFeedback(null)

    const envVars: Record<string, string> = {}
    for (const item of newEnvVars) {
      const trimmedKey = item.key.trim()
      if (trimmedKey && /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedKey)) {
        envVars[trimmedKey] = item.value
      }
    }

    const slug = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    const newAccount: AIAccount = {
      id: `acc-${slug}-${Date.now()}`,
      providerId: newProvider,
      name,
      displayName: newDisplayName.trim() || undefined,
      email: newEmail.trim() || newGoogleEmail.trim() || undefined,
      role: newRole,
      subscriptionTier: newSubscriptionTier.trim() || undefined,
      status: newStatus,
      url: url.toString(),
      partition: `persist:account-${slug}-${Date.now()}`,
      cliConfigDir: newCliConfigDir.trim() || computeDefaultConfigDir(newProvider, newName),
      googleEmail: newGoogleEmail.trim() || newEmail.trim() || undefined,
      notes: newNotes.trim() || undefined,
      envVars: Object.keys(envVars).length > 0 ? envVars : undefined,
      createdAt: Date.now(),
      lastActiveAt: Date.now()
    }

    try {
      if (!(await window.api.saveAIAccount(newAccount))) throw new Error('Account was not saved')
      setShowAddForm(false)
      setNewName('')
      setNewDisplayName('')
      setNewEmail('')
      setNewRole('developer')
      setNewSubscriptionTier('Pro')
      setNewStatus('active')
      setNewNotes('')
      setNewCliConfigDir('')
      setNewGoogleEmail('')
      setNewEnvVars([])
      await loadData()
      setFeedback({ message: `${name} was added.`, error: false })
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Could not save account',
        error: true
      })
    } finally {
      setIsSaving(false)
    }
  }

  const updateAccountCredentials = async (acc: AIAccount): Promise<void> => {
    let url: URL
    try {
      url = new URL(editUrl.trim())
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error()
    } catch {
      setFeedback({
        message: 'Enter a valid website URL starting with https:// or http://.',
        error: true
      })
      return
    }
    const envVars: Record<string, string> = {}
    for (const item of editEnvVars) {
      const trimmedKey = item.key.trim()
      if (trimmedKey && /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedKey)) {
        envVars[trimmedKey] = item.value
      }
    }
    const updated: AIAccount = {
      ...acc,
      name: editName.trim() || acc.name,
      displayName: editDisplayName.trim() || undefined,
      email: editEmail.trim() || editGoogleEmail.trim() || undefined,
      role: editRole,
      subscriptionTier: editSubscriptionTier.trim() || undefined,
      status: editStatus,
      notes: editNotes.trim() || undefined,
      url: url.toString(),
      cliConfigDir: editCliConfigDir.trim() || acc.cliConfigDir,
      googleEmail: editGoogleEmail.trim() || editEmail.trim() || undefined,
      envVars: Object.keys(envVars).length > 0 ? envVars : undefined,
      lastActiveAt: Date.now()
    }
    setBusyAccountId(acc.id)
    try {
      if (!(await window.api.saveAIAccount(updated))) throw new Error('Account was not saved')
      setEditingAccountId(null)
      setEditName('')
      setEditDisplayName('')
      setEditEmail('')
      setEditRole('developer')
      setEditSubscriptionTier('')
      setEditStatus('active')
      setEditNotes('')
      setEditUrl('')
      setEditCliConfigDir('')
      setEditGoogleEmail('')
      setEditEnvVars([])
      await loadData()
      setFeedback({ message: `${updated.name} was updated.`, error: false })
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Could not update account',
        error: true
      })
    } finally {
      setBusyAccountId(null)
    }
  }

  const handleExportAccounts = async (): Promise<void> => {
    try {
      const data = await window.api.exportAccounts()
      const blob = new Blob([data], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `nexus-accounts-backup-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setFeedback({ message: 'Accounts exported successfully.', error: false })
    } catch {
      setFeedback({ message: 'Could not export accounts.', error: true })
    }
  }

  const handleImportAccounts = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const res = await window.api.importAccounts(text)
      if (res.success) {
        await loadData()
        setFeedback({ message: `Imported ${res.count} account(s) successfully.`, error: false })
      } else {
        setFeedback({ message: res.error || 'Import failed.', error: true })
      }
    } catch {
      setFeedback({ message: 'Invalid JSON file format.', error: true })
    }
    e.target.value = ''
  }

  const deleteAccount = async (id: string): Promise<void> => {
    setBusyAccountId(id)
    try {
      if (!(await window.api.deleteAIAccount(id))) throw new Error('Account was not removed')
      await loadData()
      setPendingDeleteId(null)
      setFeedback({ message: 'Account removed.', error: false })
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Could not remove account',
        error: true
      })
    } finally {
      setBusyAccountId(null)
    }
  }

  const setAsDefaultAccount = async (id: string): Promise<void> => {
    setBusyAccountId(id)
    try {
      const account = accounts.find((item) => item.id === id)
      if (!account || !(await window.api.saveAIAccount({ ...account, isDefault: true }))) {
        throw new Error('Default account was not saved')
      }
      await loadData()
      setFeedback({ message: 'Default account updated.', error: false })
    } catch (error) {
      setFeedback({
        message: error instanceof Error ? error.message : 'Could not change default',
        error: true
      })
    } finally {
      setBusyAccountId(null)
    }
  }

  const filteredAccounts = accounts.filter((acc) => {
    if (providerFilter !== 'all' && acc.providerId !== providerFilter) return false
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      acc.name.toLowerCase().includes(q) ||
      (acc.displayName && acc.displayName.toLowerCase().includes(q)) ||
      (acc.email && acc.email.toLowerCase().includes(q)) ||
      (acc.role && acc.role.toLowerCase().includes(q)) ||
      (acc.subscriptionTier && acc.subscriptionTier.toLowerCase().includes(q)) ||
      (acc.cliConfigDir && acc.cliConfigDir.toLowerCase().includes(q)) ||
      (acc.notes && acc.notes.toLowerCase().includes(q))
    )
  })

  // Admin stats
  const activeWebCount = accounts.filter(
    (a) => accountStatuses[a.id]?.webAuth?.isAuthenticated
  ).length
  const activeCliCount = accounts.filter((a) => accountStatuses[a.id]?.cliAuth?.loggedIn).length
  const defaultAccountsCount = accounts.filter((a) => a.isDefault).length

  const handleSendEnterToSession = (terminalId: string): void => {
    window.electron.ipcRenderer.send('pty-write', terminalId, '\r')
    setFeedback({ message: 'Enter key signal sent to session.', error: false })
  }

  const handleSendEnterToAllWaiting = (): void => {
    const waiting = state.terminals.filter((t) => t.agentState?.status === 'waiting')
    if (waiting.length === 0) {
      setFeedback({ message: 'No waiting agents detected.', error: false })
      return
    }
    waiting.forEach((t) => window.electron.ipcRenderer.send('pty-write', t.id, '\r'))
    setFeedback({
      message: `Sent Enter signal to ${waiting.length} waiting agent(s).`,
      error: false
    })
  }

  const handleToggleAllAutoEnter = (enable: boolean): void => {
    state.terminals.forEach((t) => {
      dispatch({ type: 'TOGGLE_TERMINAL_AUTO_ENTER', id: t.id, enabled: enable })
    })
    setFeedback({
      message: `Auto-Enter ${enable ? 'enabled' : 'disabled'} for all ${state.terminals.length} session(s).`,
      error: false
    })
  }

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(0,0,0,0.7)',
        backdropFilter: 'blur(10px)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 9999
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) dispatch({ type: 'SET_SHOW_SETTINGS', show: false })
      }}
    >
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        accept=".json"
        onChange={handleImportAccounts}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Admin & AI accounts settings"
        style={{
          width: '850px',
          maxWidth: '94vw',
          maxHeight: '88vh',
          backgroundColor: '#141418',
          borderRadius: '16px',
          border: '1px solid rgba(255,255,255,0.1)',
          boxShadow: '0 25px 70px rgba(0,0,0,0.8)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.06)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            backgroundColor: 'rgba(255,255,255,0.02)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '20px' }}>🛡️</span>
            <div>
              <h4 style={{ color: '#fff', margin: 0, fontSize: '15px', fontWeight: 600 }}>
                Nexus · Admin & User Management Panel
              </h4>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#9ba8b8' }}>
                User administration, AI provider multi-logins, isolated CLI directories & automation policies
              </p>
            </div>
          </div>
          <button
            onClick={() => dispatch({ type: 'SET_SHOW_SETTINGS', show: false })}
            aria-label="Close settings"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#888',
              cursor: 'pointer',
              display: 'flex'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {feedback && (
          <div
            className={feedback.error ? 'settings-feedback is-error' : 'settings-feedback'}
            role={feedback.error ? 'alert' : 'status'}
          >
            {feedback.message}
          </div>
        )}

        {/* Tab Navigation */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '8px 20px',
            borderBottom: '1px solid rgba(255,255,255,0.05)',
            backgroundColor: 'rgba(0,0,0,0.2)'
          }}
        >
          <div style={{ display: 'flex', gap: '8px' }}>
            {[
              {
                id: 'accounts' as const,
                label: `👥 Admin & Users (${accounts.length})`
              },
              { id: 'cli' as const, label: `🖥 CLI Registry (${detectedCLIs.length})` },
              { id: 'automation' as const, label: `⚡ Session Auto-Enter` }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  padding: '6px 14px',
                  borderRadius: '6px',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '13px',
                  fontWeight: activeTab === tab.id ? 600 : 500,
                  backgroundColor:
                    activeTab === tab.id ? 'rgba(117, 157, 255, 0.15)' : 'transparent',
                  color: activeTab === tab.id ? '#8baeff' : '#888',
                  transition: 'all 0.1s'
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {activeTab === 'accounts' && (
              <>
                <button
                  type="button"
                  onClick={handleExportAccounts}
                  title="Export accounts as JSON file"
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    color: '#9ba8b8',
                    padding: '4px 10px',
                    borderRadius: '5px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '12px'
                  }}
                >
                  <Download size={12} />
                  <span>Export</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Import accounts from JSON file"
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    color: '#9ba8b8',
                    padding: '4px 10px',
                    borderRadius: '5px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '12px'
                  }}
                >
                  <Upload size={12} />
                  <span>Import</span>
                </button>
                <button
                  type="button"
                  onClick={() => refreshStatuses(accounts)}
                  disabled={isRefreshing}
                  title="Refresh live login status"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: isRefreshing ? '#8baeff' : '#777',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '12px'
                  }}
                >
                  <RefreshCw size={12} className={isRefreshing ? 'spin' : ''} />
                  <span>{isRefreshing ? 'Checking...' : 'Refresh Status'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Content Area */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
          {/* Tab 1: AI Accounts */}
          {activeTab === 'accounts' && (
            <div>
              {/* Info Banner */}
              <div
                style={{
                  backgroundColor: 'rgba(117, 157, 255, 0.05)',
                  border: '1px solid rgba(117, 157, 255, 0.18)',
                  borderRadius: '10px',
                  padding: '12px 14px',
                  marginBottom: '16px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px'
                }}
              >
                <Sparkles size={18} color="#8baeff" style={{ marginTop: '2px', flexShrink: 0 }} />
                <div style={{ fontSize: '12px', color: '#ccc', lineHeight: 1.5 }}>
                  <strong style={{ color: '#8baeff' }}>
                    Multiple Accounts of Same AI Provider:
                  </strong>{' '}
                  Keep separate Claude and ChatGPT web profiles and separate CLI profile
                  directories. Google sign-in opens in your system browser; Gemini terminal sign-in
                  uses its own CLI profile.
                </div>
              </div>

              {/* Admin Stat Overview Cards */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: '10px',
                  marginBottom: '16px'
                }}
              >
                <div
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '10px 12px'
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#888', display: 'block' }}>
                    Registered Users
                  </span>
                  <strong style={{ fontSize: '18px', color: '#fff', fontWeight: 700 }}>
                    {accounts.length}
                  </strong>
                </div>
                <div
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '10px 12px'
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#888', display: 'block' }}>
                    Web Sessions Active
                  </span>
                  <strong style={{ fontSize: '18px', color: '#81c784', fontWeight: 700 }}>
                    {activeWebCount}
                  </strong>
                </div>
                <div
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '10px 12px'
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#888', display: 'block' }}>
                    CLI Profiles Auth
                  </span>
                  <strong style={{ fontSize: '18px', color: '#8baeff', fontWeight: 700 }}>
                    {activeCliCount}
                  </strong>
                </div>
                <div
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '8px',
                    padding: '10px 12px'
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#888', display: 'block' }}>
                    Default Providers
                  </span>
                  <strong style={{ fontSize: '18px', color: '#ffd54f', fontWeight: 700 }}>
                    {defaultAccountsCount}
                  </strong>
                </div>
              </div>

              {/* Sub-header with Filter, Search and Add Button */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '14px',
                  gap: '10px',
                  flexWrap: 'wrap'
                }}
              >
                <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      backgroundColor: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: '5px',
                      padding: '3px 8px',
                      marginRight: '6px'
                    }}
                  >
                    <Search size={13} color="#888" />
                    <input
                      type="text"
                      placeholder="Search users, email, role..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#fff',
                        fontSize: '12px',
                        outline: 'none',
                        width: '180px'
                      }}
                    />
                  </div>
                  {[
                    { id: 'all' as const, label: 'All' },
                    { id: 'claude' as const, label: '🧠 Claude' },
                    { id: 'chatgpt' as const, label: '🤖 ChatGPT' },
                    { id: 'gemini' as const, label: '💎 Gemini' },
                    { id: 'custom' as const, label: '🌐 Custom' }
                  ].map((filter) => (
                    <button
                      key={filter.id}
                      onClick={() => setProviderFilter(filter.id)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: '12px',
                        backgroundColor:
                          providerFilter === filter.id
                            ? 'rgba(255,255,255,0.1)'
                            : 'rgba(255,255,255,0.03)',
                        color: providerFilter === filter.id ? '#fff' : '#777'
                      }}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAddForm(!showAddForm)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 14px',
                    backgroundColor: '#5579db',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    flexShrink: 0
                  }}
                >
                  <Plus size={14} /> Add User / Account
                </button>
              </div>

              {/* Add Account Inline Form */}
              {showAddForm && (
                <div
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(117, 157, 255, 0.3)',
                    borderRadius: '12px',
                    padding: '16px',
                    marginBottom: '18px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                    boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                  >
                    <span style={{ fontSize: '13px', fontWeight: 600, color: '#8baeff' }}>
                      Add New Account / Profile
                    </span>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <span style={{ fontSize: '11px', color: '#9ba8b8', alignSelf: 'center' }}>
                        Quick Presets:
                      </span>
                      {(['personal', 'work', 'secondary'] as const).map((p) => (
                        <button
                          key={p}
                          onClick={() => applyPreset(p)}
                          style={{
                            padding: '2px 8px',
                            background: 'rgba(255,255,255,0.06)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            borderRadius: '4px',
                            color: '#ccc',
                            fontSize: '11px',
                            cursor: 'pointer',
                            textTransform: 'capitalize'
                          }}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '10px' }}>
                    <div>
                      <label
                        style={{
                          display: 'block',
                          fontSize: '12px',
                          color: '#888',
                          marginBottom: '4px'
                        }}
                      >
                        AI Provider
                      </label>
                      <select
                        value={newProvider}
                        onChange={(e) =>
                          handleProviderChange(
                            e.target.value as 'claude' | 'chatgpt' | 'gemini' | 'custom'
                          )
                        }
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: '#1c1c22',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none'
                        }}
                      >
                        <option value="claude">🧠 Claude (Claude.ai / claude CLI)</option>
                        <option value="chatgpt">🤖 ChatGPT (chatgpt.com / codex CLI)</option>
                        <option value="gemini">💎 Google Gemini (gemini.google.com)</option>
                        <option value="custom">🌐 Custom Portal URL</option>
                      </select>
                    </div>

                    <div>
                      <label
                        style={{
                          display: 'block',
                          fontSize: '12px',
                          color: '#888',
                          marginBottom: '4px'
                        }}
                      >
                        Account Label / Name
                      </label>
                      <input
                        value={newName}
                        aria-label="Account name"
                        onChange={(e) => {
                          setNewName(e.target.value)
                          setNewCliConfigDir(computeDefaultConfigDir(newProvider, e.target.value))
                        }}
                        placeholder="e.g. Claude (Work) or Personal ChatGPT"
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none',
                          boxSizing: 'border-box'
                        }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                        User Full Name / Display Name
                      </label>
                      <input
                        value={newDisplayName}
                        onChange={(e) => setNewDisplayName(e.target.value)}
                        placeholder="e.g. Loknath Surabhi"
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none',
                          boxSizing: 'border-box'
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                        User Email Address (Universal)
                      </label>
                      <input
                        type="email"
                        value={newEmail}
                        onChange={(e) => {
                          setNewEmail(e.target.value)
                          if (newProvider === 'gemini') setNewGoogleEmail(e.target.value)
                        }}
                        placeholder="e.g. user@company.com"
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none',
                          boxSizing: 'border-box'
                        }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                        User Role
                      </label>
                      <select
                        value={newRole}
                        onChange={(e) => setNewRole(e.target.value as UserRole)}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: '#1c1c22',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none'
                        }}
                      >
                        <option value="developer">Developer</option>
                        <option value="admin">Administrator</option>
                        <option value="analyst">Analyst</option>
                        <option value="agent">Autonomous Agent</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                        Subscription Tier
                      </label>
                      <input
                        value={newSubscriptionTier}
                        onChange={(e) => setNewSubscriptionTier(e.target.value)}
                        placeholder="e.g. Pro, Team, Plus, Advanced"
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none',
                          boxSizing: 'border-box'
                        }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                        Account Status
                      </label>
                      <select
                        value={newStatus}
                        onChange={(e) => setNewStatus(e.target.value as UserStatus)}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          backgroundColor: '#1c1c22',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '6px',
                          color: '#fff',
                          fontSize: '13px',
                          outline: 'none'
                        }}
                      >
                        <option value="active">Active</option>
                        <option value="pending_auth">Pending Auth</option>
                        <option value="inactive">Inactive</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#888', marginBottom: '4px' }}>
                      Admin Notes & Description
                    </label>
                    <input
                      value={newNotes}
                      onChange={(e) => setNewNotes(e.target.value)}
                      placeholder="e.g. Internal team account, production credentials"
                      style={{
                        width: '100%',
                        padding: '6px 10px',
                        backgroundColor: 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        borderRadius: '6px',
                        color: '#fff',
                        fontSize: '12px',
                        outline: 'none',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>

                  <div>
                    <label htmlFor="new-account-url" className="settings-field-label">
                      Website URL
                    </label>
                    <input
                      id="new-account-url"
                      type="url"
                      value={newUrl}
                      onChange={(e) => setNewUrl(e.target.value)}
                      placeholder="https://example.com"
                      aria-describedby="new-account-url-help"
                      className="settings-text-input"
                    />
                    <span id="new-account-url-help" className="settings-field-help">
                      Use the site where this account signs in.
                    </span>
                  </div>

                  {/* Isolated Profile Directory */}
                  <div
                    style={{
                      padding: '10px 12px',
                      backgroundColor: 'rgba(117, 157, 255, 0.04)',
                      border: '1px solid rgba(117, 157, 255, 0.15)',
                      borderRadius: '8px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                    >
                      <label style={{ fontSize: '12px', color: '#8baeff', fontWeight: 500 }}>
                        📁 Isolated Terminal Profile Directory:
                      </label>
                      <span style={{ fontSize: '11px', color: '#9ba8b8' }}>
                        Env var:{' '}
                        {newProvider === 'claude'
                          ? 'CLAUDE_CONFIG_DIR'
                          : newProvider === 'chatgpt'
                            ? 'CODEX_HOME'
                            : 'GEMINI_DIR / HOME'}
                      </span>
                    </div>
                    <input
                      value={newCliConfigDir}
                      onChange={(e) => setNewCliConfigDir(e.target.value)}
                      placeholder="~/.claude-work"
                      style={{
                        width: '100%',
                        padding: '6px 8px',
                        backgroundColor: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        borderRadius: '4px',
                        color: '#81c784',
                        fontSize: '12px',
                        fontFamily: 'monospace',
                        boxSizing: 'border-box'
                      }}
                    />
                    <span style={{ fontSize: '11px', color: '#888' }}>
                      This profile uses its own directory for CLI sign-in and stays separate from
                      other accounts.
                    </span>
                  </div>

                  {/* Custom Environment Variables & Secrets */}
                  <div
                    style={{
                      padding: '10px 12px',
                      backgroundColor: 'rgba(255, 255, 255, 0.02)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: '8px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                    >
                      <label
                        style={{
                          fontSize: '11px',
                          color: '#8baeff',
                          fontWeight: 600,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <Key size={12} /> Custom Environment Variables & Secrets (Encrypted)
                      </label>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <button
                          type="button"
                          onClick={() => {
                            const defaultKey =
                              newProvider === 'claude'
                                ? 'ANTHROPIC_API_KEY'
                                : newProvider === 'chatgpt'
                                  ? 'OPENAI_API_KEY'
                                  : newProvider === 'gemini'
                                    ? 'GEMINI_API_KEY'
                                    : 'API_KEY'
                            setNewEnvVars((prev) => [
                              ...prev,
                              { key: defaultKey, value: '', masked: true }
                            ])
                          }}
                          style={{
                            fontSize: '10px',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background: 'rgba(117,157,255,0.12)',
                            border: '1px solid rgba(117,157,255,0.3)',
                            color: '#8baeff',
                            cursor: 'pointer'
                          }}
                        >
                          + Add API Key
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setNewEnvVars((prev) => [
                              ...prev,
                              { key: '', value: '', masked: false }
                            ])
                          }
                          style={{
                            fontSize: '10px',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background: 'rgba(255,255,255,0.06)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#ccc',
                            cursor: 'pointer'
                          }}
                        >
                          + Add Variable
                        </button>
                      </div>
                    </div>

                    {newEnvVars.length === 0 ? (
                      <span style={{ fontSize: '11px', color: '#666', fontStyle: 'italic' }}>
                        Optional: Set API keys or custom tokens to inject into this account&apos;s
                        terminals.
                      </span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {newEnvVars.map((item, idx) => (
                          <div
                            key={idx}
                            style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                          >
                            <input
                              value={item.key}
                              onChange={(e) => {
                                const val = e.target.value
                                setNewEnvVars((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, key: val } : it))
                                )
                              }}
                              placeholder="VARIABLE_NAME"
                              style={{
                                width: '40%',
                                padding: '4px 8px',
                                backgroundColor: 'rgba(255,255,255,0.06)',
                                border: '1px solid rgba(255,255,255,0.12)',
                                borderRadius: '4px',
                                color: '#8baeff',
                                fontSize: '11px',
                                fontFamily: 'monospace'
                              }}
                            />
                            <input
                              type={item.masked ? 'password' : 'text'}
                              value={item.value}
                              onChange={(e) => {
                                const val = e.target.value
                                setNewEnvVars((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, value: val } : it))
                                )
                              }}
                              placeholder="Secret value"
                              style={{
                                flex: 1,
                                padding: '4px 8px',
                                backgroundColor: 'rgba(255,255,255,0.06)',
                                border: '1px solid rgba(255,255,255,0.12)',
                                borderRadius: '4px',
                                color: '#fff',
                                fontSize: '11px',
                                fontFamily: 'monospace'
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setNewEnvVars((prev) =>
                                  prev.map((it, i) =>
                                    i === idx ? { ...it, masked: !it.masked } : it
                                  )
                                )
                              }}
                              title={item.masked ? 'Show value' : 'Hide value'}
                              style={{
                                padding: '4px 6px',
                                background: 'transparent',
                                border: 'none',
                                color: '#888',
                                cursor: 'pointer'
                              }}
                            >
                              {item.masked ? <Eye size={13} /> : <EyeOff size={13} />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setNewEnvVars((prev) => prev.filter((_, i) => i !== idx))
                              }}
                              title="Remove variable"
                              style={{
                                padding: '4px 6px',
                                background: 'transparent',
                                border: 'none',
                                color: '#e57373',
                                cursor: 'pointer'
                              }}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                    <button
                      onClick={() => setShowAddForm(false)}
                      style={{
                        padding: '6px 14px',
                        background: 'transparent',
                        border: '1px solid rgba(255,255,255,0.1)',
                        color: '#aaa',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        fontSize: '12px'
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={saveNewAccount}
                      disabled={isSaving}
                      style={{
                        padding: '6px 16px',
                        background: '#5579db',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '6px',
                        cursor: newName.trim() ? 'pointer' : 'default',
                        fontSize: '12px',
                        fontWeight: 600
                      }}
                    >
                      {isSaving ? 'Saving…' : 'Save Account'}
                    </button>
                  </div>
                </div>
              )}

              {/* Duplicate CLI auth / profile clash warning */}
              {(() => {
                const emailGroups = new Map<string, string[]>()
                const dirGroups = new Map<string, string[]>()
                for (const acc of accounts) {
                  const st = accountStatuses[acc.id]?.cliAuth
                  const cliEmail = st?.email?.trim().toLowerCase()
                  if (
                    st?.loggedIn &&
                    cliEmail &&
                    cliEmail.includes('@') &&
                    !cliEmail.endsWith('(active)')
                  ) {
                    const key = `${acc.providerId}:${cliEmail}`
                    emailGroups.set(key, [...(emailGroups.get(key) || []), acc.name])
                  }
                  const cfgDir = (st?.configDir || acc.cliConfigDir || '').trim().toLowerCase()
                  if (cfgDir) {
                    const key = `${acc.providerId}:${cfgDir}`
                    dirGroups.set(key, [...(dirGroups.get(key) || []), acc.name])
                  }
                }
                const clashes: string[] = []
                for (const [key, names] of emailGroups.entries()) {
                  if (names.length > 1) {
                    const email = key.split(':').slice(1).join(':')
                    clashes.push(
                      `${names.join(' and ')} are both authenticated as ${email} in their CLI profiles. Run /logout then /login in one account's terminal with a different account.`
                    )
                  }
                }
                for (const [key, names] of dirGroups.entries()) {
                  if (names.length > 1) {
                    const dir = key.split(':').slice(1).join(':')
                    clashes.push(
                      `${names.join(' and ')} point to the same CLI profile directory (${dir}). Edit one account to use a unique directory.`
                    )
                  }
                }
                if (clashes.length === 0) return null
                return (
                  <div
                    role="alert"
                    style={{
                      padding: '10px 12px',
                      marginBottom: '10px',
                      borderRadius: '8px',
                      backgroundColor: 'rgba(255, 183, 77, 0.1)',
                      border: '1px solid rgba(255, 183, 77, 0.35)',
                      color: '#ffd599',
                      fontSize: '12px',
                      lineHeight: 1.45,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px'
                    }}
                  >
                    <strong style={{ color: '#ffb74d', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <AlertCircle size={14} /> Account Clash Detected
                    </strong>
                    {clashes.map((msg, idx) => (
                      <span key={idx}>{msg}</span>
                    ))}
                  </div>
                )
              })()}

              {/* Accounts List */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {filteredAccounts.map((acc) => {
                  const icon =
                    acc.providerId === 'claude'
                      ? '🧠'
                      : acc.providerId === 'chatgpt'
                        ? '🤖'
                        : acc.providerId === 'gemini'
                          ? '💎'
                          : '🌐'
                  const isEditing = editingAccountId === acc.id
                  const status = accountStatuses[acc.id]
                  const isCLILoggedIn = status?.cliAuth?.loggedIn
                  const isWebLoggedIn = status?.webAuth?.isAuthenticated

                  return (
                    <div
                      key={acc.id}
                      style={{
                        padding: '14px 16px',
                        backgroundColor: 'rgba(255,255,255,0.02)',
                        border: isEditing
                          ? '1px solid rgba(117, 157, 255, 0.4)'
                          : '1px solid rgba(255,255,255,0.07)',
                        borderRadius: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                        transition: 'all 0.15s'
                      }}
                    >
                      {/* Top Row: Provider Icon, Name, Badges, and Primary Actions */}
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <span style={{ fontSize: '22px' }}>{icon}</span>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ color: '#fff', fontSize: '14px', fontWeight: 600 }}>
                                {acc.displayName ? `${acc.displayName} (${acc.name})` : acc.name}
                              </span>
                              {acc.role && (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    color:
                                      acc.role === 'admin'
                                        ? '#ffd54f'
                                        : acc.role === 'developer'
                                          ? '#81c784'
                                          : acc.role === 'analyst'
                                            ? '#4fc3f7'
                                            : acc.role === 'agent'
                                              ? '#ba68c8'
                                              : '#bbb',
                                    backgroundColor:
                                      acc.role === 'admin'
                                        ? 'rgba(255, 213, 79, 0.15)'
                                        : acc.role === 'developer'
                                          ? 'rgba(129, 199, 132, 0.15)'
                                          : 'rgba(255, 255, 255, 0.08)',
                                    border: '1px solid rgba(255, 255, 255, 0.15)',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    fontWeight: 600,
                                    textTransform: 'uppercase'
                                  }}
                                >
                                  {acc.role}
                                </span>
                              )}
                              {acc.status && (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    color:
                                      acc.status === 'active'
                                        ? '#81c784'
                                        : acc.status === 'pending_auth'
                                          ? '#ffb74d'
                                          : '#e57373',
                                    backgroundColor: 'rgba(255, 255, 255, 0.05)',
                                    border: '1px solid rgba(255, 255, 255, 0.08)',
                                    padding: '1px 5px',
                                    borderRadius: '4px',
                                    fontWeight: 500
                                  }}
                                >
                                  ● {acc.status === 'pending_auth' ? 'Pending Auth' : acc.status.toUpperCase()}
                                </span>
                              )}
                              <SubscriptionBadge
                                type={acc.subscriptionTier || status?.cliAuth?.subscriptionType || acc.usage?.tier}
                              />
                              <span
                                style={{
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  backgroundColor: 'rgba(117, 157, 255, 0.12)',
                                  border: '1px solid rgba(117, 157, 255, 0.25)',
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  fontWeight: 500,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '3px'
                                }}
                              >
                                <Globe size={10} />{' '}
                                {acc.providerId === 'gemini' ? 'Browser + CLI' : 'Web profile'}
                              </span>

                              {acc.envVars && Object.keys(acc.envVars).length > 0 && (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    color: '#81c784',
                                    backgroundColor: 'rgba(76, 175, 80, 0.12)',
                                    border: '1px solid rgba(76, 175, 80, 0.25)',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    fontWeight: 500,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '3px'
                                  }}
                                  title={`Custom secrets: ${Object.keys(acc.envVars).join(', ')}`}
                                >
                                  <Key size={10} /> {Object.keys(acc.envVars).length} Secret
                                  {Object.keys(acc.envVars).length > 1 ? 's' : ''}
                                </span>
                              )}

                              {acc.isDefault ? (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    color: '#ffd54f',
                                    backgroundColor: 'rgba(255, 213, 79, 0.15)',
                                    border: '1px solid rgba(255, 213, 79, 0.35)',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    fontWeight: 600,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '3px'
                                  }}
                                >
                                  <Star size={10} fill="#ffd54f" /> Default
                                </span>
                              ) : (
                                <button
                                  onClick={() => setAsDefaultAccount(acc.id)}
                                  disabled={busyAccountId !== null}
                                  title="Set as default account for new sessions"
                                  style={{
                                    fontSize: '11px',
                                    color: '#888',
                                    backgroundColor: 'transparent',
                                    border: '1px solid rgba(255, 255, 255, 0.1)',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    cursor: 'pointer'
                                  }}
                                  onMouseOver={(e) => {
                                    e.currentTarget.style.color = '#ffd54f'
                                    e.currentTarget.style.borderColor = 'rgba(255, 213, 79, 0.3)'
                                  }}
                                  onMouseOut={(e) => {
                                    e.currentTarget.style.color = '#888'
                                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.1)'
                                  }}
                                >
                                  Make Default
                                </button>
                              )}
                            </div>

                            <div
                              style={{
                                fontSize: '12px',
                                color: '#a3afbd',
                                fontFamily: 'monospace',
                                marginTop: '4px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                flexWrap: 'wrap'
                              }}
                            >
                              {(acc.email || acc.googleEmail) && (
                                <span
                                  style={{
                                    color: '#8baeff',
                                    backgroundColor: 'rgba(117,157,255,0.08)',
                                    padding: '1px 6px',
                                    borderRadius: '4px'
                                  }}
                                >
                                  ✉ {acc.email || acc.googleEmail}
                                </span>
                              )}
                              <span>{acc.url}</span>
                              <span>•</span>
                              <span style={{ color: '#555' }}>{acc.partition}</span>
                              {acc.cliConfigDir && (
                                <>
                                  <span>•</span>
                                  <span style={{ color: '#81c784' }}>{acc.cliConfigDir}</span>
                                </>
                              )}
                              {acc.notes && (
                                <>
                                  <span>•</span>
                                  <span style={{ color: '#aaa', fontStyle: 'italic' }}>📝 {acc.notes}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Top Action Buttons */}
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <button
                            onClick={() => {
                              if (isEditing) {
                                setEditingAccountId(null)
                                setEditName('')
                                setEditDisplayName('')
                                setEditEmail('')
                                setEditRole('developer')
                                setEditSubscriptionTier('')
                                setEditStatus('active')
                                setEditNotes('')
                                setEditUrl('')
                                setEditCliConfigDir('')
                                setEditGoogleEmail('')
                                setEditEnvVars([])
                              } else {
                                setEditingAccountId(acc.id)
                                setEditName(acc.name)
                                setEditDisplayName(acc.displayName || '')
                                setEditEmail(acc.email || acc.googleEmail || '')
                                setEditRole(acc.role || 'developer')
                                setEditSubscriptionTier(acc.subscriptionTier || '')
                                setEditStatus(acc.status || 'active')
                                setEditNotes(acc.notes || '')
                                setEditUrl(acc.url)
                                setEditCliConfigDir(acc.cliConfigDir || '')
                                setEditGoogleEmail(acc.googleEmail || '')
                                setEditEnvVars(
                                  Object.entries(acc.envVars || {}).map(([key, value]) => ({
                                    key,
                                    value,
                                    masked: true
                                  }))
                                )
                              }
                            }}
                            title="Edit Account Profile"
                            style={{
                              padding: '5px 8px',
                              background: isEditing
                                ? 'rgba(117, 157, 255, 0.2)'
                                : 'rgba(255,255,255,0.05)',
                              border: '1px solid rgba(255,255,255,0.1)',
                              color: isEditing ? '#8baeff' : '#aaa',
                              borderRadius: '6px',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              fontSize: '12px'
                            }}
                          >
                            <Edit2 size={12} />
                          </button>

                          {onOpenTerminalWithAccount && (
                            <button
                              onClick={() => {
                                onOpenTerminalWithAccount(acc)
                                dispatch({ type: 'SET_SHOW_SETTINGS', show: false })
                              }}
                              title="Open Terminal with this account's credentials"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '5px 10px',
                                backgroundColor: 'rgba(76, 175, 80, 0.12)',
                                border: '1px solid rgba(76, 175, 80, 0.3)',
                                color: '#4caf50',
                                borderRadius: '6px',
                                fontSize: '12px',
                                cursor: 'pointer',
                                fontWeight: 500
                              }}
                            >
                              <Terminal size={12} /> Terminal
                            </button>
                          )}

                          <button
                            onClick={() => {
                              if (onOpenAccountLogin) {
                                onOpenAccountLogin(acc)
                                dispatch({ type: 'SET_SHOW_SETTINGS', show: false })
                              }
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '5px 10px',
                              backgroundColor: 'rgba(117, 157, 255, 0.1)',
                              border: '1px solid rgba(117, 157, 255, 0.25)',
                              color: '#8baeff',
                              borderRadius: '6px',
                              fontSize: '12px',
                              cursor: 'pointer',
                              fontWeight: 500
                            }}
                          >
                            <ExternalLink size={12} /> Web Chat
                          </button>

                          <button
                            onClick={() => setPendingDeleteId(acc.id)}
                            disabled={busyAccountId !== null}
                            title="Delete Account"
                            aria-label={`Remove ${acc.name}`}
                            style={{
                              padding: '5px 8px',
                              background: 'rgba(244, 67, 54, 0.1)',
                              border: '1px solid rgba(244, 67, 54, 0.2)',
                              color: '#f44336',
                              borderRadius: '6px',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center'
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      {pendingDeleteId === acc.id && (
                        <div
                          className="delete-confirmation"
                          role="group"
                          aria-label={`Confirm removal of ${acc.name}`}
                        >
                          <span>
                            Remove {acc.name} from Nexus? Its sign-in files are deleted; chat history stays
                            on this device.
                          </span>
                          <button onClick={() => setPendingDeleteId(null)}>Cancel</button>
                          <button
                            onClick={() => deleteAccount(acc.id)}
                            disabled={busyAccountId === acc.id}
                          >
                            {busyAccountId === acc.id ? 'Removing…' : 'Remove account'}
                          </button>
                        </div>
                      )}

                      {/* Status Row: Web Chat & Terminal Status Indicators */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr',
                          gap: '8px',
                          backgroundColor: 'rgba(0,0,0,0.25)',
                          padding: '10px 12px',
                          borderRadius: '8px',
                          border: '1px solid rgba(255,255,255,0.04)'
                        }}
                      >
                        {/* Web Chat Auth Status */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                          <span
                            style={{
                              fontSize: '11px',
                              color: '#888',
                              fontWeight: 600,
                              textTransform: 'uppercase',
                              letterSpacing: '0.4px'
                            }}
                          >
                            Web Chat Session
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {acc.providerId === 'custom' ? (
                              <span style={{ fontSize: '12px', color: '#a3afbd' }}>
                                Custom web profile
                              </span>
                            ) : isWebLoggedIn ? (
                              <span
                                style={{
                                  fontSize: '12px',
                                  color: '#81c784',
                                  fontWeight: 500,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <Check size={12} /> Signed in (active session)
                              </span>
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  width: '100%'
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: '12px',
                                    color: '#ffb74d',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '3px'
                                  }}
                                >
                                  <AlertCircle size={12} /> Not signed in
                                </span>
                                {acc.providerId === 'gemini' && (
                                  <button
                                    onClick={async () => {
                                      const res = await window.api.openGoogleLoginWindow(
                                        acc.partition,
                                        acc.providerId
                                      )
                                      if (res.success) {
                                        const updatedAccounts = await window.api.getAIAccounts()
                                        setAccounts(updatedAccounts)
                                        dispatch({
                                          type: 'SET_AI_ACCOUNTS',
                                          accounts: updatedAccounts
                                        })
                                        await refreshStatuses(updatedAccounts)
                                      }
                                    }}
                                    style={{
                                      padding: '2px 8px',
                                      backgroundColor: 'rgba(66, 133, 244, 0.15)',
                                      border: '1px solid rgba(66, 133, 244, 0.4)',
                                      color: '#8ab4f8',
                                      borderRadius: '4px',
                                      fontSize: '11px',
                                      fontWeight: 600,
                                      cursor: 'pointer'
                                    }}
                                    title="Sign in with Google inside Nexus"
                                  >
                                    Google Sign-In
                                  </button>
                                )}
                                {onOpenAccountLogin && (
                                  <button
                                    onClick={() => {
                                      onOpenAccountLogin(acc)
                                      dispatch({ type: 'SET_SHOW_SETTINGS', show: false })
                                    }}
                                    style={{
                                      padding: '2px 8px',
                                      backgroundColor: 'rgba(117, 157, 255, 0.12)',
                                      border: '1px solid rgba(117, 157, 255, 0.3)',
                                      color: '#8baeff',
                                      borderRadius: '4px',
                                      fontSize: '11px',
                                      fontWeight: 500,
                                      cursor: 'pointer'
                                    }}
                                  >
                                    Web Chat ▶
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Terminal CLI Auth Status */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                          <span
                            style={{
                              fontSize: '11px',
                              color: '#888',
                              fontWeight: 600,
                              textTransform: 'uppercase',
                              letterSpacing: '0.4px'
                            }}
                          >
                            Terminal / CLI Session
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {isCLILoggedIn ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span
                                  style={{
                                    fontSize: '12px',
                                    color: '#81c784',
                                    fontWeight: 500,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}
                                >
                                  <Check size={12} /> {status?.cliAuth?.email || 'Authenticated'}
                                </span>
                                {status?.cliAuth?.subscriptionType && (
                                  <span
                                    style={{
                                      fontSize: '10px',
                                      backgroundColor: 'rgba(76,175,80,0.2)',
                                      color: '#a5d6a7',
                                      padding: '1px 5px',
                                      borderRadius: '3px',
                                      fontWeight: 600
                                    }}
                                  >
                                    {status.cliAuth.subscriptionType}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  width: '100%'
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: '12px',
                                    color: '#ffb74d',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '3px'
                                  }}
                                >
                                  <AlertCircle size={12} /> Not logged in
                                </span>
                                {onOpenTerminalWithAccount &&
                                  getProviderCliLoginCommand(acc.providerId, acc) && (
                                    <button
                                      onClick={() => {
                                        const loginCmd = getProviderCliLoginCommand(
                                          acc.providerId,
                                          acc
                                        )
                                        onOpenTerminalWithAccount(acc, loginCmd)
                                        dispatch({ type: 'SET_SHOW_SETTINGS', show: false })
                                      }}
                                      style={{
                                        padding: '2px 8px',
                                        backgroundColor: 'rgba(76, 175, 80, 0.12)',
                                        border: '1px solid rgba(76, 175, 80, 0.3)',
                                        color: '#81c784',
                                        borderRadius: '4px',
                                        fontSize: '11px',
                                        fontWeight: 500,
                                        cursor: 'pointer'
                                      }}
                                    >
                                      Login in Terminal ▶
                                    </button>
                                  )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Codex & Claude Account Usage Reporting */}
                      {isCLILoggedIn && status?.cliAuth?.usage && (
                        <div
                          style={{
                            marginTop: '8px',
                            padding: '6px 12px',
                            backgroundColor: 'rgba(255, 255, 255, 0.02)',
                            borderRadius: '8px',
                            border: '1px solid rgba(255, 255, 255, 0.04)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            fontSize: '12px',
                            color: '#888'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <Sparkles size={12} color="#8baeff" />
                            <span>Usage & Quota:</span>
                            <span style={{ color: '#eee', fontWeight: 500 }}>
                              {status.cliAuth.subscriptionType || 'Active'}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span
                              style={{
                                color: '#81c784',
                                fontFamily: 'monospace',
                                fontSize: '11px'
                              }}
                            >
                              {status.cliAuth.usage.resetsAt || 'Active'}
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Inline Edit Form for Account */}
                      {isEditing && (
                        <div
                          style={{
                            padding: '12px',
                            backgroundColor: 'rgba(117, 157, 255, 0.04)',
                            border: '1px solid rgba(117, 157, 255, 0.2)',
                            borderRadius: '8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '10px'
                          }}
                        >
                          {/* Row 1: Account Identifier & Display Name */}
                          <div
                            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}
                          >
                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#888',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Account ID / System Name
                              </label>
                              <input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              />
                            </div>

                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Display Name (User / Profile)
                              </label>
                              <input
                                value={editDisplayName}
                                onChange={(e) => setEditDisplayName(e.target.value)}
                                placeholder="e.g. Alex Morgan"
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(117,157,255,0.3)',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              />
                            </div>
                          </div>

                          {/* Row 2: Universal Email & Subscription Tier */}
                          <div
                            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}
                          >
                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Universal User Email
                              </label>
                              <input
                                type="email"
                                value={editEmail}
                                onChange={(e) => {
                                  setEditEmail(e.target.value)
                                  setEditGoogleEmail(e.target.value)
                                }}
                                placeholder="user@company.com"
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '4px',
                                  color: '#8baeff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              />
                            </div>

                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#888',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Subscription Tier
                              </label>
                              <input
                                value={editSubscriptionTier}
                                onChange={(e) => setEditSubscriptionTier(e.target.value)}
                                placeholder="e.g. Pro, Team, Enterprise, Max"
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              />
                            </div>
                          </div>

                          {/* Row 3: Role & Status */}
                          <div
                            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}
                          >
                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#888',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                User Role
                              </label>
                              <select
                                value={editRole}
                                onChange={(e) => setEditRole(e.target.value as UserRole)}
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              >
                                <option value="admin">Admin (Full Access & Settings)</option>
                                <option value="developer">Developer (Terminals & APIs)</option>
                                <option value="analyst">Analyst (Web Chat & Prompts)</option>
                                <option value="agent">Agent (Autonomous Runner)</option>
                                <option value="viewer">Viewer (Read Only)</option>
                              </select>
                            </div>

                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#888',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Account Status
                              </label>
                              <select
                                value={editStatus}
                                onChange={(e) => setEditStatus(e.target.value as UserStatus)}
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box'
                                }}
                              >
                                <option value="active">Active (Enabled)</option>
                                <option value="pending_auth">Pending Authentication</option>
                                <option value="inactive">Inactive (Disabled)</option>
                              </select>
                            </div>
                          </div>

                          {/* Row 4: Website URL & Profile Directory */}
                          <div
                            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}
                          >
                            <div>
                              <label className="settings-field-label">Website URL</label>
                              <input
                                aria-label={`Website URL for ${acc.name}`}
                                type="url"
                                value={editUrl}
                                onChange={(e) => setEditUrl(e.target.value)}
                                className="settings-text-input"
                              />
                            </div>

                            <div>
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  display: 'block',
                                  marginBottom: '3px'
                                }}
                              >
                                Isolated Profile Directory (
                                {acc.providerId === 'claude'
                                  ? 'CLAUDE_CONFIG_DIR'
                                  : acc.providerId === 'chatgpt'
                                    ? 'CODEX_HOME'
                                    : 'GEMINI_DIR'}
                                )
                              </label>
                              <input
                                value={editCliConfigDir}
                                onChange={(e) => setEditCliConfigDir(e.target.value)}
                                placeholder="~/.claude-work"
                                style={{
                                  width: '100%',
                                  padding: '6px 8px',
                                  backgroundColor: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(117,157,255,0.3)',
                                  borderRadius: '4px',
                                  color: '#81c784',
                                  fontSize: '12px',
                                  outline: 'none',
                                  boxSizing: 'border-box',
                                  fontFamily: 'monospace'
                                }}
                              />
                            </div>
                          </div>

                          {/* Row 5: Admin Notes */}
                          <div>
                            <label className="settings-field-label">Admin Notes & Comments</label>
                            <input
                              value={editNotes}
                              onChange={(e) => setEditNotes(e.target.value)}
                              placeholder="e.g. Primary team account, corporate billing, experimental agent role"
                              className="settings-text-input"
                            />
                          </div>

                          {/* Custom Environment Variables & Secrets for Edit */}
                          <div
                            style={{
                              padding: '10px 12px',
                              backgroundColor: 'rgba(255, 255, 255, 0.02)',
                              border: '1px solid rgba(255, 255, 255, 0.08)',
                              borderRadius: '8px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '8px'
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center'
                              }}
                            >
                              <label
                                style={{
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  fontWeight: 600,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <Key size={12} /> Custom Environment Variables & Secrets (Encrypted)
                              </label>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const defaultKey =
                                      acc.providerId === 'claude'
                                        ? 'ANTHROPIC_API_KEY'
                                        : acc.providerId === 'chatgpt'
                                          ? 'OPENAI_API_KEY'
                                          : acc.providerId === 'gemini'
                                            ? 'GEMINI_API_KEY'
                                            : 'API_KEY'
                                    setEditEnvVars((prev) => [
                                      ...prev,
                                      { key: defaultKey, value: '', masked: true }
                                    ])
                                  }}
                                  style={{
                                    fontSize: '10px',
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    background: 'rgba(117,157,255,0.12)',
                                    border: '1px solid rgba(117,157,255,0.3)',
                                    color: '#8baeff',
                                    cursor: 'pointer'
                                  }}
                                >
                                  + Add API Key
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditEnvVars((prev) => [
                                      ...prev,
                                      { key: '', value: '', masked: false }
                                    ])
                                  }
                                  style={{
                                    fontSize: '10px',
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    background: 'rgba(255,255,255,0.06)',
                                    border: '1px solid rgba(255,255,255,0.15)',
                                    color: '#ccc',
                                    cursor: 'pointer'
                                  }}
                                >
                                  + Add Variable
                                </button>
                              </div>
                            </div>

                            {editEnvVars.length === 0 ? (
                              <span
                                style={{ fontSize: '11px', color: '#666', fontStyle: 'italic' }}
                              >
                                No custom environment variables configured.
                              </span>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                {editEnvVars.map((item, idx) => (
                                  <div
                                    key={idx}
                                    style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                                  >
                                    <input
                                      value={item.key}
                                      onChange={(e) => {
                                        const val = e.target.value
                                        setEditEnvVars((prev) =>
                                          prev.map((it, i) =>
                                            i === idx ? { ...it, key: val } : it
                                          )
                                        )
                                      }}
                                      placeholder="VARIABLE_NAME"
                                      style={{
                                        width: '40%',
                                        padding: '4px 8px',
                                        backgroundColor: 'rgba(255,255,255,0.06)',
                                        border: '1px solid rgba(255,255,255,0.12)',
                                        borderRadius: '4px',
                                        color: '#8baeff',
                                        fontSize: '11px',
                                        fontFamily: 'monospace'
                                      }}
                                    />
                                    <input
                                      type={item.masked ? 'password' : 'text'}
                                      value={item.value}
                                      onChange={(e) => {
                                        const val = e.target.value
                                        setEditEnvVars((prev) =>
                                          prev.map((it, i) =>
                                            i === idx ? { ...it, value: val } : it
                                          )
                                        )
                                      }}
                                      placeholder="Secret value"
                                      style={{
                                        flex: 1,
                                        padding: '4px 8px',
                                        backgroundColor: 'rgba(255,255,255,0.06)',
                                        border: '1px solid rgba(255,255,255,0.12)',
                                        borderRadius: '4px',
                                        color: '#fff',
                                        fontSize: '11px',
                                        fontFamily: 'monospace'
                                      }}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditEnvVars((prev) =>
                                          prev.map((it, i) =>
                                            i === idx ? { ...it, masked: !it.masked } : it
                                          )
                                        )
                                      }}
                                      title={item.masked ? 'Show value' : 'Hide value'}
                                      style={{
                                        padding: '4px 6px',
                                        background: 'transparent',
                                        border: 'none',
                                        color: '#888',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      {item.masked ? <Eye size={13} /> : <EyeOff size={13} />}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditEnvVars((prev) => prev.filter((_, i) => i !== idx))
                                      }}
                                      title="Remove variable"
                                      style={{
                                        padding: '4px 6px',
                                        background: 'transparent',
                                        border: 'none',
                                        color: '#e57373',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      <X size={13} />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                            <button
                              onClick={() => setEditingAccountId(null)}
                              style={{
                                padding: '4px 10px',
                                background: 'transparent',
                                border: '1px solid rgba(255,255,255,0.1)',
                                color: '#aaa',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '11px'
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              onClick={() => updateAccountCredentials(acc)}
                              disabled={busyAccountId === acc.id}
                              style={{
                                padding: '4px 14px',
                                background: '#5579db',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '11px',
                                fontWeight: 600
                              }}
                            >
                              {busyAccountId === acc.id ? 'Saving…' : 'Save Changes'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Tab 2: CLI Tools */}
          {activeTab === 'cli' && (
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '14px'
                }}
              >
                <div>
                  <h5
                    style={{ margin: '0 0 3px', color: '#fff', fontSize: '13px', fontWeight: 600 }}
                  >
                    System CLI Coding Agents (BYOA)
                  </h5>
                  <p style={{ margin: 0, fontSize: '12px', color: '#9ba8b8' }}>
                    Tools installed on your Mac. These launch directly in terminal panes with your
                    isolated profiles.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {[
                  {
                    cmd: 'claude',
                    name: 'Claude Code CLI',
                    icon: '🧠',
                    pkg: '@anthropic-ai/claude-code',
                    desc: 'Anthropic agentic terminal tool. Supports Google login & CLAUDE_CONFIG_DIR.'
                  },
                  {
                    cmd: 'codex',
                    name: 'Codex CLI',
                    icon: '🤖',
                    pkg: '@openai/codex',
                    desc: "OpenAI's terminal coding agent. Supports ChatGPT login & CODEX_HOME."
                  },
                  {
                    cmd: 'agy',
                    name: 'Antigravity CLI (agy)',
                    icon: '🚀',
                    pkg: 'Google Antigravity',
                    desc: "Google's agentic terminal tool with native Google OAuth sign-in and profile isolation."
                  },
                  {
                    cmd: 'aider',
                    name: 'Aider',
                    icon: '⚡',
                    pkg: 'aider-chat',
                    desc: 'Git-aware AI pair programming in terminal.'
                  },
                  {
                    cmd: 'gh',
                    name: 'GitHub CLI',
                    icon: '🐙',
                    pkg: 'gh',
                    desc: 'GitHub repository tools in your terminal.'
                  }
                ].map((item) => {
                  const detected = detectedCLIs.find((d) => d.cmd === item.cmd)
                  // If item is claude, check if we have primary status
                  const primaryClaude = accounts.find((a) => a.providerId === 'claude')
                  const primaryClaudeStatus = primaryClaude
                    ? accountStatuses[primaryClaude.id]?.cliAuth
                    : undefined

                  return (
                    <div
                      key={item.cmd}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        backgroundColor: detected
                          ? 'rgba(76, 175, 80, 0.05)'
                          : 'rgba(255,255,255,0.02)',
                        border: detected
                          ? '1px solid rgba(76, 175, 80, 0.2)'
                          : '1px solid rgba(255,255,255,0.04)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <span style={{ fontSize: '20px' }}>{item.icon}</span>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ color: '#fff', fontSize: '13px', fontWeight: 600 }}>
                              {item.name}
                            </span>
                            <span
                              style={{
                                fontSize: '12px',
                                color: '#a3afbd',
                                fontFamily: 'monospace'
                              }}
                            >
                              ({item.cmd})
                            </span>
                            {item.cmd === 'claude' && primaryClaudeStatus?.loggedIn && (
                              <span
                                style={{
                                  fontSize: '11px',
                                  color: '#81c784',
                                  backgroundColor: 'rgba(76,175,80,0.15)',
                                  padding: '1px 5px',
                                  borderRadius: '3px',
                                  fontWeight: 500
                                }}
                              >
                                ● {primaryClaudeStatus.email}{' '}
                                {primaryClaudeStatus.subscriptionType
                                  ? `(${primaryClaudeStatus.subscriptionType.toUpperCase()})`
                                  : ''}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '12px', color: '#9ba8b8', marginTop: '2px' }}>
                            {item.desc}
                          </div>
                          {detected && (
                            <div
                              style={{
                                fontSize: '11px',
                                color: '#81c784',
                                fontFamily: 'monospace',
                                marginTop: '3px'
                              }}
                            >
                              {detected.path}
                            </div>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {detected ? (
                          <span
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontSize: '12px',
                              color: '#81c784',
                              fontWeight: 600
                            }}
                          >
                            <Check size={14} /> Ready
                          </span>
                        ) : (
                          <span style={{ fontSize: '12px', color: '#888' }}>
                            Install: <code>npm i -g {item.pkg}</code>
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Tab 3: Automation & Auto-Enter */}
          {activeTab === 'automation' && (
            <div>
              {/* Info Banner */}
              <div
                style={{
                  backgroundColor: 'rgba(255, 183, 77, 0.08)',
                  border: '1px solid rgba(255, 183, 77, 0.25)',
                  borderRadius: '10px',
                  padding: '14px 16px',
                  marginBottom: '16px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px'
                }}
              >
                <Zap size={20} color="#ffb74d" style={{ marginTop: '2px', flexShrink: 0 }} />
                <div style={{ fontSize: '12px', color: '#ccc', lineHeight: 1.5 }}>
                  <strong style={{ color: '#ffb74d' }}>
                    Autonomous AI Prompt & File-Access Auto-Enter:
                  </strong>{' '}
                  CLI coding agents (Claude Code, OpenAI Codex, Antigravity, Aider) pause when
                  requesting file writes, tool calls, or interactive prompt answers. When{' '}
                  <strong style={{ color: '#81c784' }}>Auto-Enter</strong> is enabled, Nexus
                  intelligently detects waiting prompts and automatically transmits an Enter (
                  <code>\r</code>) or affirmative confirmation (<code>y\r</code>) after a 500ms
                  buffer, preventing sessions from stalling.
                </div>
              </div>

              {/* Action Toolbar */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '16px',
                  flexWrap: 'wrap',
                  gap: '10px',
                  backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid rgba(255, 255, 255, 0.06)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: '#fff' }}>
                    Active Sessions ({state.terminals.length})
                  </span>
                  {state.terminals.some((t) => t.agentState?.status === 'waiting') && (
                    <span
                      style={{
                        fontSize: '11px',
                        backgroundColor: 'rgba(255, 183, 77, 0.2)',
                        color: '#ffb74d',
                        border: '1px solid rgba(255, 183, 77, 0.4)',
                        padding: '1px 7px',
                        borderRadius: '4px',
                        fontWeight: 600,
                        animation: 'pulse 2s infinite'
                      }}
                    >
                      ⚠️{' '}
                      {
                        state.terminals.filter((t) => t.agentState?.status === 'waiting')
                          .length
                      }{' '}
                      Waiting for Input
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    onClick={handleSendEnterToAllWaiting}
                    disabled={!state.terminals.some((t) => t.agentState?.status === 'waiting')}
                    title="Send Enter keystroke to all agents currently waiting for confirmation"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '6px 12px',
                      backgroundColor: state.terminals.some((t) => t.agentState?.status === 'waiting')
                        ? 'rgba(255, 183, 77, 0.25)'
                        : 'rgba(255, 255, 255, 0.04)',
                      border: state.terminals.some((t) => t.agentState?.status === 'waiting')
                        ? '1px solid rgba(255, 183, 77, 0.5)'
                        : '1px solid rgba(255, 255, 255, 0.08)',
                      color: state.terminals.some((t) => t.agentState?.status === 'waiting')
                        ? '#ffb74d'
                        : '#777',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: state.terminals.some((t) => t.agentState?.status === 'waiting')
                        ? 'pointer'
                        : 'default'
                    }}
                  >
                    <CornerDownLeft size={13} />
                    <span>Send Enter to Waiting</span>
                  </button>

                  <button
                    onClick={() => handleToggleAllAutoEnter(true)}
                    disabled={state.terminals.length === 0}
                    title="Enable Auto-Enter on all active terminal sessions"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '6px 12px',
                      backgroundColor: 'rgba(129, 199, 132, 0.12)',
                      border: '1px solid rgba(129, 199, 132, 0.3)',
                      color: '#81c784',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: state.terminals.length > 0 ? 'pointer' : 'default'
                    }}
                  >
                    <Zap size={13} />
                    <span>Enable Auto-Enter All</span>
                  </button>

                  <button
                    onClick={() => handleToggleAllAutoEnter(false)}
                    disabled={state.terminals.length === 0}
                    title="Disable Auto-Enter on all active terminal sessions"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '6px 12px',
                      backgroundColor: 'rgba(255, 255, 255, 0.04)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      color: '#aaa',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: state.terminals.length > 0 ? 'pointer' : 'default'
                    }}
                  >
                    <span>Disable All</span>
                  </button>
                </div>
              </div>

              {/* Terminal Sessions List */}
              {state.terminals.length === 0 ? (
                <div
                  style={{
                    padding: '36px 20px',
                    textAlign: 'center',
                    backgroundColor: 'rgba(255, 255, 255, 0.015)',
                    borderRadius: '10px',
                    border: '1px dashed rgba(255, 255, 255, 0.1)'
                  }}
                >
                  <Terminal size={32} color="#555" style={{ marginBottom: '8px' }} />
                  <div style={{ color: '#aaa', fontSize: '13px', fontWeight: 500 }}>
                    No terminal sessions currently open.
                  </div>
                  <div style={{ color: '#666', fontSize: '12px', marginTop: '4px' }}>
                    Launch an AI agent session from the top navigation bar or the Admin & Users tab.
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {state.terminals.map((t) => {
                    const isWaiting = t.agentState?.status === 'waiting'
                    const isWorking = t.agentState?.status === 'working'
                    const isDone = t.agentState?.status === 'done'

                    return (
                      <div
                        key={t.id}
                        style={{
                          padding: '12px 16px',
                          borderRadius: '10px',
                          backgroundColor: isWaiting
                            ? 'rgba(255, 183, 77, 0.05)'
                            : 'rgba(255, 255, 255, 0.02)',
                          border: isWaiting
                            ? '1px solid rgba(255, 183, 77, 0.3)'
                            : '1px solid rgba(255, 255, 255, 0.06)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px'
                        }}
                      >
                        {/* Top: Terminal info & status */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <span style={{ fontSize: '18px' }}>
                              {t.providerId === 'claude'
                                ? '🧠'
                                : t.providerId === 'chatgpt'
                                  ? '🤖'
                                  : t.providerId === 'gemini'
                                    ? '💎'
                                    : '⚡'}
                            </span>
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ color: '#fff', fontSize: '13px', fontWeight: 600 }}>
                                  {t.name}
                                </span>
                                <span
                                  style={{
                                    fontSize: '11px',
                                    color: '#8baeff',
                                    fontFamily: 'monospace'
                                  }}
                                >
                                  ID: {t.id.slice(0, 8)}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: '11px',
                                  color: '#777',
                                  fontFamily: 'monospace',
                                  marginTop: '2px'
                                }}
                              >
                                {t.cwd}
                              </div>
                            </div>
                          </div>

                          {/* Agent State Badge */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            {isWaiting && (
                              <span
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  fontSize: '11px',
                                  color: '#ffb74d',
                                  backgroundColor: 'rgba(255, 183, 77, 0.15)',
                                  border: '1px solid rgba(255, 183, 77, 0.35)',
                                  padding: '2px 8px',
                                  borderRadius: '4px',
                                  fontWeight: 600
                                }}
                              >
                                <AlertCircle size={11} /> Waiting for Enter
                              </span>
                            )}
                            {isWorking && (
                              <span
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  fontSize: '11px',
                                  color: '#81c784',
                                  backgroundColor: 'rgba(129, 199, 132, 0.15)',
                                  border: '1px solid rgba(129, 199, 132, 0.3)',
                                  padding: '2px 8px',
                                  borderRadius: '4px',
                                  fontWeight: 600
                                }}
                              >
                                ● Running
                              </span>
                            )}
                            {isDone && (
                              <span
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  fontSize: '11px',
                                  color: '#8baeff',
                                  backgroundColor: 'rgba(117, 157, 255, 0.12)',
                                  border: '1px solid rgba(117, 157, 255, 0.25)',
                                  padding: '2px 8px',
                                  borderRadius: '4px',
                                  fontWeight: 500
                                }}
                              >
                                <Check size={11} /> Completed
                              </span>
                            )}
                            {!isWaiting && !isWorking && !isDone && (
                              <span
                                style={{
                                  fontSize: '11px',
                                  color: '#888',
                                  backgroundColor: 'rgba(255, 255, 255, 0.04)',
                                  padding: '2px 8px',
                                  borderRadius: '4px'
                                }}
                              >
                                Idle
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Waiting prompt snippet if detected */}
                        {isWaiting && (t.agentState?.promptQuestion || t.agentState?.reason) && (
                          <div
                            style={{
                              backgroundColor: 'rgba(0, 0, 0, 0.3)',
                              padding: '6px 10px',
                              borderRadius: '6px',
                              border: '1px solid rgba(255, 183, 77, 0.2)',
                              fontSize: '11px',
                              color: '#ffb74d',
                              fontFamily: 'monospace'
                            }}
                          >
                            ⚠️ {t.agentState.promptQuestion || t.agentState.reason}
                          </div>
                        )}

                        {/* Automation Toggles & Actions */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            borderTop: '1px solid rgba(255, 255, 255, 0.04)',
                            paddingTop: '8px'
                          }}
                        >
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            {/* Auto-Enter Toggle */}
                            <button
                              onClick={() =>
                                dispatch({ type: 'TOGGLE_TERMINAL_AUTO_ENTER', id: t.id })
                              }
                              title="Automatically press Enter when prompts or file access confirmations appear"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '5px',
                                fontSize: '11px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                backgroundColor: t.autoEnter
                                  ? 'rgba(129, 199, 132, 0.2)'
                                  : 'rgba(255, 255, 255, 0.04)',
                                border: t.autoEnter
                                  ? '1px solid rgba(129, 199, 132, 0.4)'
                                  : '1px solid rgba(255, 255, 255, 0.1)',
                                color: t.autoEnter ? '#81c784' : '#888'
                              }}
                            >
                              <Zap size={11} fill={t.autoEnter ? '#81c784' : 'none'} />
                              <span>Auto-Enter: {t.autoEnter ? 'ON' : 'OFF'}</span>
                            </button>

                            {/* Auto-Approve Toggle */}
                            <button
                              onClick={() =>
                                dispatch({ type: 'TOGGLE_TERMINAL_AUTO_APPROVE', id: t.id })
                              }
                              title="Automatically approve tool executions (sends 'y')"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '5px',
                                fontSize: '11px',
                                fontWeight: 500,
                                cursor: 'pointer',
                                backgroundColor: t.autoApprove
                                  ? 'rgba(117, 157, 255, 0.2)'
                                  : 'rgba(255, 255, 255, 0.04)',
                                border: t.autoApprove
                                  ? '1px solid rgba(117, 157, 255, 0.4)'
                                  : '1px solid rgba(255, 255, 255, 0.1)',
                                color: t.autoApprove ? '#8baeff' : '#888'
                              }}
                            >
                              <CheckCircle2 size={11} />
                              <span>Auto-Approve: {t.autoApprove ? 'ON' : 'OFF'}</span>
                            </button>

                            {/* Prevent Sleep Toggle */}
                            <button
                              onClick={() =>
                                dispatch({ type: 'TOGGLE_TERMINAL_PREVENT_SLEEP', id: t.id })
                              }
                              title="Keep Mac awake during active tasks in this session"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '5px',
                                fontSize: '11px',
                                fontWeight: 500,
                                cursor: 'pointer',
                                backgroundColor: t.preventSleep
                                  ? 'rgba(255, 213, 79, 0.15)'
                                  : 'rgba(255, 255, 255, 0.04)',
                                border: t.preventSleep
                                  ? '1px solid rgba(255, 213, 79, 0.35)'
                                  : '1px solid rgba(255, 255, 255, 0.1)',
                                color: t.preventSleep ? '#ffd54f' : '#888'
                              }}
                            >
                              <span>Prevent Sleep: {t.preventSleep ? 'ON' : 'OFF'}</span>
                            </button>
                          </div>

                          {/* Quick Keystroke Action */}
                          <button
                            onClick={() => handleSendEnterToSession(t.id)}
                            title="Send Enter keystroke immediately to this session"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '4px 12px',
                              borderRadius: '5px',
                              backgroundColor: isWaiting
                                ? 'rgba(255, 183, 77, 0.25)'
                                : 'rgba(255, 255, 255, 0.06)',
                              border: isWaiting
                                ? '1px solid rgba(255, 183, 77, 0.45)'
                                : '1px solid rgba(255, 255, 255, 0.12)',
                              color: isWaiting ? '#ffb74d' : '#ccc',
                              fontSize: '11px',
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            <CornerDownLeft size={11} />
                            <span>↵ Send Enter</span>
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
