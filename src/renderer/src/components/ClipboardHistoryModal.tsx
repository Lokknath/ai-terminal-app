import { useState, useEffect, useRef, useMemo } from 'react'
import {
  ClipboardList,
  Search,
  X,
  Copy,
  Check,
  Terminal,
  Trash2,
  Code,
  FileText,
  Link,
  Braces,
  TerminalSquare
} from 'lucide-react'
import type { ClipboardClip } from '../../../preload/index'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { useApp } from '../store/AppContext'

interface ClipboardHistoryModalProps {
  isOpen: boolean
  onClose: () => void
  onPasteToTerminal?: (text: string) => void
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.floor((Date.now() - timestamp) / 1000)
  if (diffSec < 10) return 'Just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  return `${Math.floor(diffHours / 24)}d ago`
}

function getClipBadge(type: ClipboardClip['type']): { label: string; color: string; icon: JSX.Element } {
  switch (type) {
    case 'json':
      return { label: 'JSON', color: '#f59e0b', icon: <Braces size={11} /> }
    case 'curl':
      return { label: 'cURL', color: '#10b981', icon: <Terminal size={11} /> }
    case 'bash':
      return { label: 'BASH', color: '#38bdf8', icon: <TerminalSquare size={11} /> }
    case 'url':
      return { label: 'URL', color: '#a78bfa', icon: <Link size={11} /> }
    case 'code':
      return { label: 'CODE', color: '#ec4899', icon: <Code size={11} /> }
    default:
      return { label: 'TEXT', color: '#94a3b8', icon: <FileText size={11} /> }
  }
}

export default function ClipboardHistoryModal({
  isOpen,
  onClose,
  onPasteToTerminal
}: ClipboardHistoryModalProps): JSX.Element | null {
  if (!isOpen) return null
  return (
    <ClipboardHistoryDialog
      onClose={onClose}
      onPasteToTerminal={onPasteToTerminal}
    />
  )
}

function ClipboardHistoryDialog({
  onClose,
  onPasteToTerminal
}: Omit<ClipboardHistoryModalProps, 'isOpen'>): JSX.Element {
  const { state } = useApp()
  const [clips, setClips] = useState<ClipboardClip[]>([])
  const [search, setSearch] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [pastedId, setPastedId] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, onClose)

  const activeTerminalId = state.activeSessionId || (state.terminals[0]?.id ?? null)
  const isMac = navigator.platform.toLowerCase().includes('mac')
  const modKey = isMac ? '⌘' : 'Ctrl+'

  useEffect(() => {
    let active = true
    window.api
      .getClipboardHistory()
      .then((history) => {
        if (active) setClips(history || [])
      })
      .catch(() => {})
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 50)
    return () => {
      active = false
      clearTimeout(focusTimer)
    }
  }, [])

  const filteredClips = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return clips
    return clips.filter(
      (c) => c.text.toLowerCase().includes(q) || c.type.toLowerCase().includes(q)
    )
  }, [clips, search])

  const boundedSelectedIndex =
    filteredClips.length === 0 ? 0 : Math.min(selectedIndex, filteredClips.length - 1)

  const handleCopy = async (clip: ClipboardClip): Promise<void> => {
    await window.api.writeClipboardText(clip.text)
    setCopiedId(clip.id)
    setTimeout(() => setCopiedId(null), 1500)
  }

  const handlePaste = (clip: ClipboardClip): void => {
    if (onPasteToTerminal) {
      onPasteToTerminal(clip.text)
    } else if (activeTerminalId) {
      window.electron.ipcRenderer.send('pty-write', activeTerminalId, clip.text)
    }
    setPastedId(clip.id)
    setTimeout(() => {
      setPastedId(null)
      onClose()
    }, 300)
  }

  const handleDelete = async (id: string, e: React.MouseEvent): Promise<void> => {
    e.stopPropagation()
    await window.api.deleteClipboardItem(id)
    setClips((prev) => prev.filter((c) => c.id !== id))
  }

  const handleClearAll = async (): Promise<void> => {
    await window.api.clearClipboardHistory()
    setClips([])
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (filteredClips.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((prev) => {
        const next = Math.min(prev + 1, filteredClips.length - 1)
        scrollToItem(next)
        return next
      })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((prev) => {
        const next = Math.max(prev - 1, 0)
        scrollToItem(next)
        return next
      })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const target = filteredClips[boundedSelectedIndex]
      if (target) {
        if (e.metaKey || e.ctrlKey) {
          void handleCopy(target)
        } else {
          handlePaste(target)
        }
      }
    }
  }

  const scrollToItem = (idx: number): void => {
    if (!listRef.current) return
    const el = listRef.current.children[idx] as HTMLElement | undefined
    if (el) {
      el.scrollIntoView({ block: 'nearest' })
    }
  }

  return (
    <div
      className="modal-backdrop-frosted"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 7, 12, 0.75)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '8vh',
        zIndex: 100000,
        animation: 'nexusFadeIn 150ms cubic-bezier(0.16, 1, 0.3, 1) forwards'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Clipboard History"
        className="clipboard-dialog"
        style={{
          width: '680px',
          maxWidth: '92vw',
          maxHeight: '80vh',
          backgroundColor: '#0e121a',
          borderRadius: '14px',
          border: '1px solid rgba(139, 174, 255, 0.28)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.8), 0 0 25px rgba(139, 174, 255, 0.12)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          animation: 'nexusModalSpringIn 180ms cubic-bezier(0.16, 1, 0.3, 1) forwards'
        }}
        onKeyDown={handleKeyDown}
      >
        {/* Header */}
        <div
          style={{
            padding: '12px 18px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            backgroundColor: 'rgba(255, 255, 255, 0.02)'
          }}
        >
          <ClipboardList size={18} color="#8baeff" />
          <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search
              size={14}
              color="#64748b"
              style={{ position: 'absolute', left: '10px', pointerEvents: 'none' }}
            />
            <input
              ref={inputRef}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setSelectedIndex(0)
              }}
              placeholder={`Search clipboard history... (Press ↵ to paste, ${modKey}↵ to copy)`}
              style={{
                width: '100%',
                padding: '7px 12px 7px 32px',
                backgroundColor: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: '8px',
                color: '#fff',
                fontSize: '13px',
                outline: 'none'
              }}
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  setSelectedIndex(0)
                }}
                style={{
                  position: 'absolute',
                  right: '8px',
                  background: 'none',
                  border: 'none',
                  color: '#94a3b8',
                  cursor: 'pointer',
                  padding: '2px'
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          {clips.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearAll()}
              title="Clear all clipboard history"
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                color: '#f87171',
                padding: '5px 9px',
                borderRadius: '6px',
                fontSize: '11px',
                fontWeight: 500,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <Trash2 size={11} /> Clear
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'none',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              padding: '4px',
              display: 'flex'
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* List of Clips */}
        <div
          ref={listRef}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '8px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px'
          }}
        >
          {filteredClips.length === 0 ? (
            <div
              style={{
                padding: '48px 20px',
                textAlign: 'center',
                color: '#64748b',
                fontSize: '13px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <ClipboardList size={28} color="#334155" />
              <span>{search ? 'No matching clipboard items found.' : 'Clipboard history is empty.'}</span>
              <span style={{ fontSize: '11.5px', color: '#475569' }}>
                Copy any text, cURL snippet, or code to track it here.
              </span>
            </div>
          ) : (
            filteredClips.map((clip, idx) => {
              const isSelected = boundedSelectedIndex === idx
              const badge = getClipBadge(clip.type)
              const isCopied = copiedId === clip.id
              const isPasted = pastedId === clip.id

              return (
                <div
                  key={clip.id}
                  onClick={() => setSelectedIndex(idx)}
                  onDoubleClick={() => handlePaste(clip)}
                  style={{
                    padding: '9px 12px',
                    borderRadius: '8px',
                    backgroundColor: isSelected
                      ? 'rgba(139, 174, 255, 0.12)'
                      : 'rgba(255, 255, 255, 0.02)',
                    border: isSelected
                      ? '1px solid rgba(139, 174, 255, 0.35)'
                      : '1px solid rgba(255, 255, 255, 0.04)',
                    cursor: 'pointer',
                    transition: 'all 120ms ease-out',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                          fontSize: '10px',
                          fontWeight: 700,
                          padding: '2px 6px',
                          borderRadius: '4px',
                          backgroundColor: `${badge.color}20`,
                          color: badge.color,
                          border: `1px solid ${badge.color}40`,
                          letterSpacing: '0.04em'
                        }}
                      >
                        {badge.icon} {badge.label}
                      </span>
                      <span style={{ fontSize: '11px', color: '#64748b' }}>
                        {clip.charCount} chars · {clip.lineCount}{' '}
                        {clip.lineCount === 1 ? 'line' : 'lines'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '11px', color: '#64748b' }}>
                        {formatRelativeTime(clip.copiedAt)}
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleCopy(clip)
                        }}
                        title="Copy to clipboard"
                        style={{
                          background: 'rgba(255, 255, 255, 0.06)',
                          border: 'none',
                          color: isCopied ? '#10b981' : '#94a3b8',
                          padding: '3px 6px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px'
                        }}
                      >
                        {isCopied ? <Check size={11} /> : <Copy size={11} />}
                        <span>{isCopied ? 'Copied' : 'Copy'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handlePaste(clip)
                        }}
                        title="Paste into active terminal"
                        style={{
                          background: isPasted
                            ? 'rgba(16, 185, 129, 0.2)'
                            : 'rgba(139, 174, 255, 0.15)',
                          border: '1px solid rgba(139, 174, 255, 0.3)',
                          color: isPasted ? '#10b981' : '#8baeff',
                          padding: '3px 7px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px'
                        }}
                      >
                        <Terminal size={11} />
                        <span>{isPasted ? 'Pasted!' : 'Paste'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => void handleDelete(clip.id, e)}
                        title="Delete clip"
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#64748b',
                          padding: '3px',
                          cursor: 'pointer',
                          display: 'flex'
                        }}
                        onMouseOver={(e) => (e.currentTarget.style.color = '#f87171')}
                        onMouseOut={(e) => (e.currentTarget.style.color = '#64748b')}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {/* Code / Text snippet */}
                  <pre
                    style={{
                      margin: 0,
                      padding: '6px 8px',
                      borderRadius: '5px',
                      backgroundColor: 'rgba(0, 0, 0, 0.35)',
                      color: isSelected ? '#f1f5f9' : '#cbd5e1',
                      fontSize: '11.5px',
                      fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
                      overflowX: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'pre-wrap',
                      maxHeight: '60px',
                      lineHeight: 1.45
                    }}
                  >
                    {clip.preview}
                  </pre>
                </div>
              )
            })
          )}
        </div>

        {/* Footer shortcuts */}
        <div
          style={{
            padding: '7px 16px',
            borderTop: '1px solid rgba(255, 255, 255, 0.06)',
            backgroundColor: 'rgba(0, 0, 0, 0.2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '11px',
            color: '#64748b'
          }}
        >
          <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
            <span>
              <kbd style={{ background: '#1e293b', padding: '1px 4px', borderRadius: '3px' }}>↑↓</kbd>{' '}
              Navigate
            </span>
            <span>
              <kbd style={{ background: '#1e293b', padding: '1px 4px', borderRadius: '3px' }}>↵</kbd>{' '}
              Paste to Terminal
            </span>
            <span>
              <kbd style={{ background: '#1e293b', padding: '1px 4px', borderRadius: '3px' }}>{modKey}↵</kbd>{' '}
              Copy
            </span>
          </div>
          <span>
            Shortcut: <kbd style={{ background: '#1e293b', padding: '1px 4px', borderRadius: '3px' }}>{modKey}⇧V</kbd>
          </span>
        </div>
      </div>
    </div>
  )
}
