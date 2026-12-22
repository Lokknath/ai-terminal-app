import { useState, useMemo } from 'react'
import {
  Terminal,
  AlertCircle,
  Loader2,
  Copy,
  Check,
  Coffee,
  Command,
  Maximize2,
  Server,
  ArrowDownToLine,
  X,
  ClipboardList,
  TerminalSquare,
  Bot,
  Globe,
  Send,
  NotebookPen
} from 'lucide-react'
import { useApp } from '../store/AppContext'

interface StatusBarProps {
  onToggleSidebar?: () => void
  onOpenPalette?: () => void
  onNewTerminal?: () => void
  onToggleFocus?: () => void
  onOpenPortManager?: () => void
  onOpenClipboardHistory?: () => void
}

export default function StatusBar({
  onToggleSidebar,
  onOpenPalette,
  onNewTerminal,
  onToggleFocus,
  onOpenPortManager,
  onOpenClipboardHistory
}: StatusBarProps): JSX.Element {
  const { state, dispatch } = useApp()
  const [copiedPath, setCopiedPath] = useState(false)

  const activeTerminal = useMemo(
    () => state.terminals.find((t) => t.id === state.activeSessionId) || state.terminals[0],
    [state.terminals, state.activeSessionId]
  )

  const waitingTerminals = useMemo(
    () => state.terminals.filter((t) => t.agentState?.status === 'waiting'),
    [state.terminals]
  )
  const waitingBadgeLabel = useMemo(() => {
    const count = waitingTerminals.length
    if (count === 0) return ''
    const approval = waitingTerminals.filter(
      (t) => (t.agentState?.waitingKind || 'approval') === 'approval'
    ).length
    const selection = waitingTerminals.filter(
      (t) => t.agentState?.waitingKind === 'selection'
    ).length
    const question = waitingTerminals.filter(
      (t) => t.agentState?.waitingKind === 'question'
    ).length
    if (approval === count) return `${count} Blocked`
    if (selection === count) return `${count} Selection`
    if (question === count) return `${count} Question`
    return `${count} Needs Input`
  }, [waitingTerminals])
  const workingTerminals = useMemo(
    () => state.terminals.filter((t) => t.agentState?.status === 'working'),
    [state.terminals]
  )
  const doneTerminals = useMemo(
    () => state.terminals.filter((t) => t.agentState?.status === 'done'),
    [state.terminals]
  )

  const activeAccount = useMemo(() => {
    if (!activeTerminal?.accountId) return null
    return state.aiAccounts.find((a) => a.id === activeTerminal.accountId)
  }, [state.aiAccounts, activeTerminal])

  const copyActivePath = (e: React.MouseEvent): void => {
    e.stopPropagation()
    const path = activeTerminal?.cwd || '~'
    navigator.clipboard.writeText(path).then(() => {
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 1800)
    })
  }

  const handleJumpToWaiting = (): void => {
    if (waitingTerminals.length > 0) {
      const currentIndex = waitingTerminals.findIndex((t) => t.id === state.activeSessionId)
      const nextIndex = (currentIndex + 1) % waitingTerminals.length
      const targetId = waitingTerminals[nextIndex].id
      dispatch({ type: 'SET_MODE', mode: 'code' })
      dispatch({ type: 'UNDOCK_SESSION', id: targetId })
      dispatch({ type: 'SET_ACTIVE_SESSION', id: targetId })
      dispatch({ type: 'SET_FOCUS_SESSION', id: targetId })
    }
  }

  const handleJumpToDone = (): void => {
    if (doneTerminals.length > 0) {
      const currentIndex = doneTerminals.findIndex((t) => t.id === state.activeSessionId)
      const nextIndex = (currentIndex + 1) % doneTerminals.length
      const targetId = doneTerminals[nextIndex].id
      dispatch({ type: 'SET_MODE', mode: 'code' })
      dispatch({ type: 'UNDOCK_SESSION', id: targetId })
      dispatch({ type: 'SET_ACTIVE_SESSION', id: targetId })
      dispatch({ type: 'SET_FOCUS_SESSION', id: targetId })
    }
  }

  const scopedPreventSleepCount = useMemo(
    () =>
      state.terminals.filter(
        (t) =>
          t.preventSleep &&
          (t.agentState?.status === 'working' || t.agentState?.status === 'waiting')
      ).length,
    [state.terminals]
  )
  const effectiveKeepAwake = state.keepAwake || scopedPreventSleepCount > 0

  const handleToggleKeepAwake = (): void => {
    if (effectiveKeepAwake) {
      dispatch({ type: 'SET_KEEP_AWAKE', enabled: false })
      for (const term of state.terminals) {
        if (term.preventSleep) {
          dispatch({ type: 'TOGGLE_TERMINAL_PREVENT_SLEEP', id: term.id, enabled: false })
        }
      }
      return
    }
    dispatch({ type: 'SET_KEEP_AWAKE', enabled: true })
  }

  return (
    <footer
      className="nexus-status-bar"
      role="status"
      aria-label="Application status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        height: '32px',
        minHeight: '32px',
        maxHeight: '32px',
        backgroundColor: 'rgba(10, 13, 20, 0.95)',
        backdropFilter: 'blur(16px)',
        borderTop: '1px solid rgba(255, 255, 255, 0.08)',
        padding: '0 12px',
        fontSize: '11px',
        userSelect: 'none',
        zIndex: 100,
        overflow: 'hidden'
      }}
    >
      {/* Left: Terminal count, Swarm telemetry & Workspace App Quick-Switcher */}
      <div
        className="status-bar-section status-bar-left"
        style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}
      >
        <button
          type="button"
          className="status-bar-item status-bar-pill"
          onClick={onNewTerminal}
          title="Active sessions. Click to launch new terminal."
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            padding: '3px 8px',
            borderRadius: '5px',
            backgroundColor: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            color: '#e2e8f0',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: 500
          }}
        >
          <Terminal size={12} color="#8baeff" />
          <span>
            {state.terminals.length} {state.terminals.length === 1 ? 'Session' : 'Sessions'}
          </span>
        </button>

        {waitingTerminals.length > 0 && (
          <button
            type="button"
            className="status-bar-item status-bar-pill is-waiting animate-pulse"
            onClick={handleJumpToWaiting}
            title={`${waitingTerminals.length} agent(s) waiting for input/approval. Click to jump.`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 8px',
              borderRadius: '5px',
              backgroundColor: 'rgba(245, 158, 11, 0.15)',
              border: '1px solid rgba(245, 158, 11, 0.4)',
              color: '#f59e0b',
              cursor: 'pointer',
              fontSize: '11px',
              fontWeight: 600
            }}
          >
            <AlertCircle size={12} color="#f59e0b" />
            <span>{waitingBadgeLabel}</span>
          </button>
        )}
        {workingTerminals.length > 0 && (
          <div
            className="status-bar-item status-bar-pill is-working"
            title={`${workingTerminals.length} session(s) actively working.`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 8px',
              borderRadius: '5px',
              backgroundColor: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              color: '#10b981',
              fontSize: '11px',
              fontWeight: 500
            }}
          >
            <Loader2 size={12} className="animate-spin" color="#10b981" />
            <span>{workingTerminals.length} Working</span>
          </div>
        )}
        {doneTerminals.length > 0 && (
          <button
            type="button"
            className="status-bar-item status-bar-pill is-done"
            onClick={handleJumpToDone}
            title={`${doneTerminals.length} session(s) completed. Click to jump.`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 8px',
              borderRadius: '5px',
              backgroundColor: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(52, 211, 153, 0.3)',
              color: '#34d399',
              cursor: 'pointer',
              fontSize: '11px',
              fontWeight: 500
            }}
          >
            <Check size={11} color="#34d399" />
            <span>{doneTerminals.length} Done</span>
          </button>
        )}
        {waitingTerminals.length === 0 &&
          workingTerminals.length === 0 &&
          doneTerminals.length === 0 && (
          <div
            className="status-bar-item status-bar-pill is-idle"
            title="All sessions idle"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 8px',
              borderRadius: '5px',
              backgroundColor: 'rgba(255, 255, 255, 0.03)',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              color: '#94a3b8',
              fontSize: '11px'
            }}
          >
            <span
              style={{
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                backgroundColor: '#10b981'
              }}
            />
            <span>Swarm Ready</span>
          </div>
        )}

        {/* Workspace Quick-Switcher Icons */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
            padding: '2px 4px',
            backgroundColor: 'rgba(255, 255, 255, 0.03)',
            borderRadius: '6px',
            border: '1px solid rgba(255, 255, 255, 0.06)'
          }}
        >
          {[
            { mode: 'code' as const, icon: TerminalSquare, label: 'Code Grid (⌘1)' },
            { mode: 'agent' as const, icon: Bot, label: 'Agent Dashboard (⌘2)' },
            { mode: 'chat' as const, icon: Globe, label: 'AI Web Chat (⌘3)' },
            { mode: 'api' as const, icon: Send, label: 'API Studio (⌘4)' },
            { mode: 'notes' as const, icon: NotebookPen, label: 'Notes (⌘5)' }
          ].map((app) => {
            const Icon = app.icon
            const isActive = state.mode === app.mode
            return (
              <button
                key={app.mode}
                type="button"
                onClick={() => dispatch({ type: 'SET_MODE', mode: app.mode })}
                title={app.label}
                style={{
                  background: isActive ? 'rgba(139, 174, 255, 0.22)' : 'transparent',
                  border: isActive
                    ? '1px solid rgba(139, 174, 255, 0.45)'
                    : '1px solid transparent',
                  borderRadius: '4px',
                  color: isActive ? '#8baeff' : '#64748b',
                  padding: '3px 6px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  transition: 'all 120ms ease'
                }}
              >
                <Icon size={12} />
              </button>
            )
          })}
        </div>
      </div>

      {/* Center: Docked Sessions Drawer & Active Folder */}
      <div
        className="status-bar-section status-bar-center"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          overflowX: 'auto',
          maxWidth: '55%',
          scrollbarWidth: 'none'
        }}
      >
        {/* Docked Sessions Drawer (Clean, neat pills) */}
        {state.dockedSessionIds.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '2px 6px',
              backgroundColor: 'rgba(139, 174, 255, 0.06)',
              border: '1px solid rgba(139, 174, 255, 0.2)',
              borderRadius: '6px',
              flexShrink: 0
            }}
          >
            <span
              style={{
                fontSize: '10.5px',
                color: '#8baeff',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '3px'
              }}
            >
              <ArrowDownToLine size={11} /> Docked ({state.dockedSessionIds.length}):
            </span>
            {state.dockedSessionIds.map((id) => {
              const session = state.terminals.find((t) => t.id === id)
              if (!session) return null
              const isWaiting = session.agentState?.status === 'waiting'
              const isWorking = session.agentState?.status === 'working'
              const statusColor = isWaiting ? '#f59e0b' : isWorking ? '#10b981' : '#64748b'

              return (
                <div
                  key={id}
                  onClick={() => {
                    dispatch({ type: 'SET_MODE', mode: 'code' })
                    dispatch({ type: 'UNDOCK_SESSION', id })
                    dispatch({ type: 'SET_ACTIVE_SESSION', id })
                  }}
                  title={`Click to restore ${session.name} to active workspace grid`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    backgroundColor: isWaiting
                      ? 'rgba(245, 158, 11, 0.15)'
                      : 'rgba(255, 255, 255, 0.05)',
                    border: isWaiting
                      ? '1px solid rgba(245, 158, 11, 0.45)'
                      : '1px solid rgba(255, 255, 255, 0.1)',
                    color: isWaiting ? '#f59e0b' : '#cbd5e1',
                    fontSize: '10.5px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      backgroundColor: statusColor,
                      boxShadow: isWaiting || isWorking ? `0 0 6px ${statusColor}` : 'none'
                    }}
                  />
                  <span>{session.name}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      dispatch({ type: 'REMOVE_TERMINAL', id })
                    }}
                    title="Close session"
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#64748b',
                      padding: 0,
                      cursor: 'pointer',
                      display: 'flex',
                      marginLeft: '2px'
                    }}
                    onMouseOver={(e) => (e.currentTarget.style.color = '#f87171')}
                    onMouseOut={(e) => (e.currentTarget.style.color = '#64748b')}
                  >
                    <X size={10} />
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {/* Active Session Directory */}
        {activeTerminal && (
          <button
            type="button"
            className="status-bar-cwd-pill"
            onClick={copyActivePath}
            title="Click to copy active terminal working directory"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 8px',
              borderRadius: '5px',
              backgroundColor: 'rgba(255, 255, 255, 0.03)',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              color: '#94a3b8',
              fontSize: '11px',
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            {copiedPath ? <Check size={11} color="#10b981" /> : <Copy size={11} color="#94a3b8" />}
            <span style={{ color: '#cbd5e1' }}>{activeTerminal.cwd || '~'}</span>
            {copiedPath && (
              <span style={{ color: '#10b981', fontWeight: 600, fontSize: '10.5px' }}>Copied!</span>
            )}
          </button>
        )}

        {activeAccount && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 7px',
              borderRadius: '4px',
              backgroundColor: 'rgba(139, 174, 255, 0.08)',
              border: '1px solid rgba(139, 174, 255, 0.2)',
              color: '#8baeff',
              fontSize: '11px',
              fontWeight: 500,
              whiteSpace: 'nowrap'
            }}
          >
            <span>{activeAccount.name}</span>
          </div>
        )}
      </div>

      {/* Right: Keyboard Shortcuts & Tools */}
      <div
        className="status-bar-section status-bar-right"
        style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
      >
        <button
          type="button"
          onClick={() => {
            if (onOpenClipboardHistory) {
              onOpenClipboardHistory()
            } else {
              window.dispatchEvent(new CustomEvent('nexus-open-clipboard-history'))
            }
          }}
          title="Clipboard History (⌘⇧V)"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '3px',
            padding: '2px 6px',
            borderRadius: '4px',
            backgroundColor: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            color: '#94a3b8',
            fontSize: '10.5px',
            cursor: 'pointer'
          }}
        >
          <ClipboardList size={11} color="#8baeff" />
          <span>Clips</span>
        </button>

        <button
          type="button"
          className="status-bar-shortcut-btn"
          onClick={onOpenPalette}
          title="Command Menu (⌘K)"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
            padding: '2px 5px',
            borderRadius: '4px',
            backgroundColor: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            color: '#94a3b8',
            fontSize: '10px',
            cursor: 'pointer'
          }}
        >
          <Command size={10} />
          <span>K</span>
        </button>

        <button
          type="button"
          className="status-bar-shortcut-btn"
          onClick={onToggleSidebar}
          title="Toggle Sidebar (⌘B)"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
            padding: '2px 5px',
            borderRadius: '4px',
            backgroundColor: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            color: '#94a3b8',
            fontSize: '10px',
            cursor: 'pointer'
          }}
        >
          <Command size={10} />
          <span>B</span>
        </button>

        <button
          type="button"
          className="status-bar-shortcut-btn"
          onClick={onToggleFocus}
          title="Toggle Focus / Full (⌘⇧F)"
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '2px 5px',
            borderRadius: '4px',
            backgroundColor: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            color: '#94a3b8',
            cursor: 'pointer'
          }}
        >
          <Maximize2 size={10} />
        </button>

        <button
          type="button"
          className="status-bar-tool-btn"
          onClick={() => {
            if (onOpenPortManager) onOpenPortManager()
            else window.dispatchEvent(new CustomEvent('nexus-open-port-manager'))
          }}
          title="Inspect & Kill Active Dev Ports (3000, 5173, etc.)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '2px 6px',
            borderRadius: '4px',
            backgroundColor: 'rgba(96, 165, 250, 0.1)',
            border: '1px solid rgba(96, 165, 250, 0.25)',
            color: '#60a5fa',
            fontSize: '10px',
            fontWeight: 600,
            cursor: 'pointer'
          }}
        >
          <Server size={11} color="#60a5fa" />
          <span>Ports</span>
        </button>

        <button
          type="button"
          className={`status-bar-tool-btn ${effectiveKeepAwake ? 'is-active' : ''}`}
          onClick={handleToggleKeepAwake}
          title={
            state.keepAwake
              ? 'Caffeine (Keep-Awake) ON — Click to disable and allow Mac sleep'
              : scopedPreventSleepCount > 0
                ? `Run-When-Away active for ${scopedPreventSleepCount} running session(s) — Click to disable sleep prevention`
                : 'Caffeine (Keep-Awake) OFF — Click to prevent Mac sleep'
          }
          aria-pressed={effectiveKeepAwake}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '3px 6px',
            borderRadius: '4px',
            backgroundColor: effectiveKeepAwake
              ? 'rgba(245, 158, 11, 0.18)'
              : 'rgba(255, 255, 255, 0.04)',
            border: effectiveKeepAwake
              ? '1px solid rgba(245, 158, 11, 0.5)'
              : '1px solid rgba(255, 255, 255, 0.08)',
            cursor: 'pointer'
          }}
        >
          <Coffee size={12} color={effectiveKeepAwake ? '#f59e0b' : '#94a3b8'} />
        </button>
      </div>
    </footer>
  )
}
