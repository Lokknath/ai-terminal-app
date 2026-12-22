import type { AgentStatus, WaitingKind } from '../store/AppContext'

export interface AgentDetectionResult {
  status: AgentStatus
  waitingKind?: WaitingKind
  promptQuestion?: string
  detectedCli?: 'claude' | 'codex' | 'agy' | 'cursor' | 'copilot' | 'shell'
  lastActiveAt: number
}

export interface DetectAgentStateOptions {
  screenLines?: string[]
  idleMs?: number
}

function normalizeTerminalCarriageReturns(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line
      const parts = line.split('\r')
      for (let i = parts.length - 1; i >= 0; i--) {
        if (parts[i].trim().length > 0) return parts[i]
      }
      return parts[parts.length - 1] || ''
    })
    .join('\n')
}

export function stripAnsi(text: string): string {
  const cleaned = text
    // Strip OSC sequences (window titles, hyperlinks) and APC/PM/SOS sequences
    // eslint-disable-next-line no-control-regex
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1B[_^X][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    // Strip CSI and single-char Esc sequences
    // eslint-disable-next-line no-control-regex
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '')
  return normalizeTerminalCarriageReturns(cleaned)
}

// Explicit interactive permission/confirmation prompts
const APPROVAL_WAITING_PATTERNS = [
  /run command\s+[^\r\n?]+\?/i,
  /(?:\[|\()(?:\s*y\/n|\s*yes\/no|\s*Y\/n|\s*y\/N|\s*approve|\s*confirm|\s*allow|\s*accept)(?:\]|\))/i,
  /\b(?:\[Y\/n\]|\[y\/N\]|\(y\/n\))\b/i,
  /\(y\)es\s*\/\s*\(n\)o/i,

  // File access & tool permissions
  /allow\s+(?:file\s+)?access\s+(?:to\s+)?[^\r\n?]+/i,
  /permission\s+(?:to\s+)?(?:read|write|access|edit)\s+[^\r\n?]+/i,
  /allow\s+(?:claude|agy|gemini|codex)\s+to\s+[^\r\n?]+/i,
  /allow\s+tool\s+[^\r\n?]+/i,
  /file\s+access\s+required/i,
  /requires\s+permission/i,
  /approval\s+required/i,
  /confirm\s+changes\?/i,
  /apply\s+(?:this\s+)?change\?/i,

  // Enter & continuation prompts
  /press\s+(?:enter|return)\s+to\s+(?:continue|proceed|accept|confirm)/i,
  /\[enter\s+to\s+continue\]/i,
  /hit\s+enter\s+to/i,
  /waiting for (?:user|confirmation|approval)/i
]

// Interactive option pickers / selection menus
const SELECTION_WAITING_PATTERNS = [
  /select\s+(?:an\s+)?option:?/i,
  /choose\s+(?:an\s+)?option:?/i,
  /use\s+arrow\s+keys/i,
  /(?:↑\/↓|up\/down)\s+to\s+(?:move|navigate|select|choose)/i,
  /enter\s+to\s+(?:select|submit|choose)/i,
  /space\s+to\s+(?:toggle|select)/i,
  /enter\s+(?:your\s+)?choice:?/i,
  /pick\s+(?:one|an\s+option):?/i
]

// Questions directed to the user (above an idle prompt or inline)
const QUESTION_WAITING_PATTERNS = [
  /allow\s+[^\r\n?]+\?/i,
  /do you want (?:me )?to\s+[^\r\n?]+\?/i,
  /are you sure you want to\s+[^\r\n?]+\?/i,
  /would you like (?:me )?to\s+[^\r\n?]+\?/i,
  /should i\s+[^\r\n?]+\?/i,
  /ready to (?:start|proceed|continue|begin)[^\r\n?]*\?/i,
  /which\s+[^\r\n?]+\?/i,
  /what\s+(?:would you like|should we|do you prefer)[^\r\n?]*\?/i,
  /let me know\s+(?:which|what|if you'd like|how you'd like)/i
]

const WAITING_PATTERNS = [
  ...APPROVAL_WAITING_PATTERNS,
  ...SELECTION_WAITING_PATTERNS,
  ...QUESTION_WAITING_PATTERNS
]

const BOX_OR_SEPARATOR_LINE_REGEX = /^[\s─━═┌┐└┘├┤┬┴┼╭╮╰╯│┃\-_=·•.*]+$/
const AUTOCOMPLETE_FOOTER_REGEX =
  /(?:↑\/↓\s*Navigate|tab\s+Complete|esc\s+to\s+cancel|\(tab to cycle\)|Exit the CLI)/i

function isDecorativeOrHintLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return true
  if (BOX_OR_SEPARATOR_LINE_REGEX.test(trimmed)) return true
  if (AUTOCOMPLETE_FOOTER_REGEX.test(trimmed)) return true
  return false
}

function isSlashAutocompleteActive(lines: string[]): boolean {
  const tailText = lines.slice(-6).join('\n')
  return /↑\/↓\s*Navigate/i.test(tailText) && /tab\s+Complete/i.test(tailText)
}

function detectInteractiveChoiceList(lines: string[]): string | undefined {
  if (isSlashAutocompleteActive(lines)) return undefined
  const candidates = lines.slice(-8)
  let numberedOrRadioCount = 0
  let headerPrompt: string | undefined
  for (const raw of candidates) {
    const line = raw.trim()
    if (!line || isDecorativeOrHintLine(line)) continue
    if (/^(?:[❯›●○◉◯]\s+|\[\s*[xX* ]?\s*\]\s+|\(?\d+[.)\]]\s+)\S/.test(line)) {
      numberedOrRadioCount += 1
    } else if (line.endsWith('?') || line.endsWith(':')) {
      headerPrompt = line
    }
  }
  if (numberedOrRadioCount >= 2) {
    return headerPrompt || 'Select an option'
  }
  return undefined
}

function detectTrailingUserQuestion(contentLines: string[]): string | undefined {
  const tail = contentLines.slice(-3)
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i].trim()
    if (!line) continue
    // Ignore user-typed prompt lines, separator lines, and URLs with query strings
    if (/^[│┃]?\s*(?:>|❯|›|\$|%|#)\s/.test(line) || /^[─━╭╮╰╯┌┐└┘]+$/.test(line)) continue
    if (/^https?:\/\/\S+$/.test(line)) continue

    if (QUESTION_WAITING_PATTERNS.some((pat) => pat.test(line))) {
      return line
    }
    // Check for natural question sentence near the end of assistant reply
    const sentenceMatch = line.match(/([A-Z][^.!?\n]{4,140}\?)(?:\s|$)/)
    if (sentenceMatch) {
      return sentenceMatch[1].trim()
    }
  }
  return undefined
}

const DESTRUCTIVE_COMMAND =
  /\brm\s+-[a-z]*[rf]|\bsudo\b|\bmkfs\b|\bdd\s+if=|\bgit\s+(?:push\s+(?:-f\b|.*--force)|reset\s+--hard|clean\s+-[a-z]*f)|\b(?:drop|truncate)\s+(?:table|database|schema)\b|\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z)?sh\b|\bshutdown\b|\breboot\b/i

/** Prompts that must wait for a person, even with auto-approve switched on. */
export function isDestructivePrompt(text: string): boolean {
  return DESTRUCTIVE_COMMAND.test(text)
}

/**
 * Intelligently determines whether a waiting prompt expects a direct Enter ('\r')
 * or an approval ('y\r').
 */
export function getSuggestedAutoInput(
  promptQuestion?: string,
  tailText = ''
): { key: '\r' | 'y\r'; label: 'Enter' | 'Approve (y)' } {
  const combined = `${promptQuestion || ''} ${tailText}`.toLowerCase()
  if (
    /press (?:enter|return)/.test(combined) ||
    /\[enter/.test(combined) ||
    /hit enter/.test(combined) ||
    /continue\.\.\./.test(combined) ||
    /to accept/.test(combined) ||
    /select an option/.test(combined)
  ) {
    return { key: '\r', label: 'Enter' }
  }
  return { key: 'y\r', label: 'Approve (y)' }
}

// Active TUI spinner / interrupt indicators and bounded agent progress status lines
const ACTIVE_TUI_BUSY_PATTERNS = [
  /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+\S/,
  /\besc\s+to\s+interrupt\b/i,
  /\bctrl\+c\s+to\s+(?:cancel|interrupt)\b/i
]

const WORKING_PATTERNS = [
  ...ACTIVE_TUI_BUSY_PATTERNS,
  /(?:^|\n)\s*(?:[●•*⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*)?(?:thinking(?:\.\.\.|…|\s*$)|running(?:\s+command)?(?::|\.\.\.|…)|executing(?:\.\.\.|…|\s|$)|generating(?:\s+code|\s+response)?(?:\.\.\.|…|\s*$)|editing\s+file(?::|\b)|analyzing(?:\s+codebase|\s+files|\s+workspace)?(?:\.\.\.|…|\s*$)|searching(?:\s+codebase|\s+files)?(?:\.\.\.|…|\s*$)|fetching(?:\.\.\.|…|\s*$)|writing\s+to\b|applying\s+changes\b)/im
]

// Regex matching finished/completed signals
const DONE_PATTERNS = [
  /\btask completed\b/i,
  /\bdone in \d+/i,
  /\b(?:✓|✔)\s*(?:all tasks finished|completed|done)/i,
  /\bfinished in \d+/i,
  /\bwork finished\b/i
]

// Regex matching fatal error or rate-limit signals
const ERROR_PATTERNS = [
  /\brate limit reached\b/i,
  /\bquota exceeded\b/i,
  /\b429 too many requests\b/i,
  /\bfatal:\s+/i,
  /\bunhandled rejection\b/i,
  /\bexecution failed with exit code\b/i
]

const TUI_FOOTER_LINE_REGEX =
  /^(?:\?\s+for\s+shortcuts|shift\+tab|accept\s+edits|bypass\s+permissions|auto\s*·|plan\s*·|gemini\s+\d|claude\s+|codex\s+|press\s+ctrl)/i

const BARE_PROMPT_LINE_REGEX = /^(?:>|❯|›|\$|%|#)(?:\s.*)?$/
const EMPTY_PROMPT_LINE_REGEX = /^(?:>|❯|›|\$|%|#)\s*$/
const SHELL_PROMPT_LINE_REGEX = /(?:^|\s)(?:[a-zA-Z0-9_\-~@:.]+[\s❯$#>%\\]\s*)$/

function hasIdleCliOrShellPrompt(lines: string[]): boolean {
  if (lines.length === 0) return false
  const tail = lines.slice(-5)

  // Match TUI CLIs (agy, claude, codex) that draw an empty `>` or `❯` prompt above 1-2 footer lines
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i].trim()
    if (EMPTY_PROMPT_LINE_REGEX.test(line)) {
      const below = tail.slice(i + 1)
      if (below.length === 0 || below.every((b) => TUI_FOOTER_LINE_REGEX.test(b.trim()))) {
        return true
      }
    }
    // Boxed/bordered prompts like `│ >` or `> ` with trailing footer
    if (/^[│┃]?\s*(?:>|❯|›)\s*$/.test(line)) {
      const below = tail.slice(i + 1)
      if (
        below.length === 0 ||
        below.every((b) => TUI_FOOTER_LINE_REGEX.test(b.trim()) || /^[─━╰╯└┘]+$/.test(b.trim()))
      ) {
        return true
      }
    }
    // Traditional shell prompt (`user@host ~/repo % `) at the very bottom
    if (i === tail.length - 1 && (SHELL_PROMPT_LINE_REGEX.test(line) || BARE_PROMPT_LINE_REGEX.test(line))) {
      return true
    }
  }
  return false
}

function extractPromptQuestion(tailText: string): string | undefined {
  const lines = tailText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !isDecorativeOrHintLine(l))
  if (!lines.length) return undefined

  // Inspect the last 4 meaningful lines for the most descriptive question
  const recent = lines.slice(-4).reverse()
  for (const line of recent) {
    if (WAITING_PATTERNS.some((pattern) => pattern.test(line))) {
      // Clean and sanitize the question line
      const clean = line.replace(/^[•\->?*#]+\s*/, '').trim()
      return clean.length > 90 ? `${clean.slice(0, 87)}...` : clean
    }
  }

  const lastLine = recent[0] || ''
  return lastLine.length > 70 ? `${lastLine.slice(0, 67)}...` : lastLine
}

export function detectAgentState(
  recentOutput: string,
  currentStatus: AgentStatus = 'idle',
  options?: DetectAgentStateOptions
): AgentDetectionResult {
  const clean = stripAnsi(recentOutput)
  const now = Date.now()
  const idleMs = options?.idleMs ?? 0

  const rawLines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const screenLines = (options?.screenLines || [])
    .map((l) => stripAnsi(l).trim())
    .filter(Boolean)
  const effectiveLines = screenLines.length > 0 ? screenLines : rawLines
  const tail = clean.slice(-1500).trim()
  const activeTrailingLines = effectiveLines.slice(-3).join('\n')
  const screenTailBlock = effectiveLines.slice(-5).join('\n')

  // Identify CLI flavor from recent output banner or prompt
  let detectedCli: AgentDetectionResult['detectedCli'] = undefined
  const cliLookupText = `${tail}\n${screenTailBlock}`
  if (/(?:claude(?:\.ai)?|anthropic\s+claude|claude\s+code)/i.test(cliLookupText))
    detectedCli = 'claude'
  else if (/(?:openai\s+codex|codex\s+cli|\bcodex\s*>)/i.test(cliLookupText))
    detectedCli = 'codex'
  else if (/(?:antigravity\s+cli|\bagy\b|\bantigravity\b|gemini\s+\d)/i.test(cliLookupText))
    detectedCli = 'agy'
  else if (/(?:cursor-agent|\bcursor\b)/i.test(cliLookupText)) detectedCli = 'cursor'
  else if (/(?:gh\s+copilot|copilot\s+cli)/i.test(cliLookupText)) detectedCli = 'copilot'

  // 1. Error checks in active trailing lines
  if (ERROR_PATTERNS.some((pat) => pat.test(activeTrailingLines))) {
    return {
      status: 'error',
      detectedCli,
      lastActiveAt: now
    }
  }

  const hasExplicitBusyIndicator = ACTIVE_TUI_BUSY_PATTERNS.some((pat) => pat.test(screenTailBlock))
  const isPromptIdle = !hasExplicitBusyIndicator && hasIdleCliOrShellPrompt(effectiveLines)

  // Strip divider/footer & empty prompt lines when inspecting the agent's latest message
  const slashMenuOpen = isSlashAutocompleteActive(effectiveLines)
  const contentLines = effectiveLines.filter((raw) => {
    const trimmed = raw.trim()
    if (!trimmed) return false
    if (isDecorativeOrHintLine(trimmed)) return false
    if (TUI_FOOTER_LINE_REGEX.test(trimmed)) return false
    if (EMPTY_PROMPT_LINE_REGEX.test(trimmed)) return false
    if (/^[│┃]?\s*(?:>|❯|›)\s*$/.test(trimmed)) return false
    return true
  })
  const contentTailText = contentLines.slice(-4).join('\n')

  // 2. Waiting check: distinguish approval, interactive selection, and user question
  if (APPROVAL_WAITING_PATTERNS.some((pat) => pat.test(activeTrailingLines))) {
    return {
      status: 'waiting',
      waitingKind: 'approval',
      promptQuestion: extractPromptQuestion(activeTrailingLines),
      detectedCli,
      lastActiveAt: now
    }
  }

  const selectionChoiceHeader = detectInteractiveChoiceList(contentLines)
  if (
    !slashMenuOpen &&
    (SELECTION_WAITING_PATTERNS.some((pat) => pat.test(screenTailBlock) || pat.test(contentTailText)) ||
      selectionChoiceHeader)
  ) {
    const question =
      extractPromptQuestion(contentTailText) || selectionChoiceHeader || 'Select an option'
    return {
      status: 'waiting',
      waitingKind: 'selection',
      promptQuestion: question.length > 90 ? `${question.slice(0, 87)}...` : question,
      detectedCli,
      lastActiveAt: now
    }
  }

  const trailingQuestion =
    !hasExplicitBusyIndicator && contentLines.length > 0
      ? detectTrailingUserQuestion(contentLines)
      : undefined
  if (trailingQuestion) {
    const cleanQ = trailingQuestion.replace(/^[•\->?*#]+\s*/, '').trim()
    return {
      status: 'waiting',
      waitingKind: 'question',
      promptQuestion: cleanQ.length > 90 ? `${cleanQ.slice(0, 87)}...` : cleanQ,
      detectedCli,
      lastActiveAt: now
    }
  }

  // 3. Working check: spinners/interrupt cues always win; non-spinner progress cues ignored once
  // settled at an idle prompt or silent for >= 4s.
  if (hasExplicitBusyIndicator) {
    return {
      status: 'working',
      detectedCli,
      lastActiveAt: now
    }
  }
  if (!isPromptIdle && idleMs < 4000 && WORKING_PATTERNS.some((pat) => pat.test(activeTrailingLines))) {
    return {
      status: 'working',
      detectedCli,
      lastActiveAt: now
    }
  }

  // 4. Done check in active trailing lines
  if (DONE_PATTERNS.some((pat) => pat.test(activeTrailingLines))) {
    return {
      status: 'done',
      detectedCli,
      lastActiveAt: now
    }
  }

  // 5. Prompt at rest or silence timeout settles active working state to completed/done
  if (isPromptIdle) {
    if (currentStatus === 'working') {
      return {
        status: 'done',
        detectedCli,
        lastActiveAt: now
      }
    }
    return {
      status: currentStatus === 'done' ? 'done' : 'idle',
      detectedCli,
      lastActiveAt: now
    }
  }

  if (currentStatus === 'working' && idleMs >= 4000) {
    return {
      status: 'done',
      detectedCli,
      lastActiveAt: now
    }
  }

  return {
    status: currentStatus === 'working' ? 'working' : currentStatus === 'done' ? 'done' : 'idle',
    detectedCli,
    lastActiveAt: now
  }
}
