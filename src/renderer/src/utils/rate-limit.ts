import { stripAnsi } from './agent-state-detector'

export const RATE_LIMIT_DETECTION_REGEX =
  /rate limit reached|hit usage limit|individual quota reached|resets in|resets at|429 too many requests|quota exceeded|you've hit the limit|usage limit exceeded|exhausted your capacity|try again in\s+\d+|retry after\s+\d+/i

export const WAIT_BACKOFF_STEPS_MS = [120_000, 300_000, 600_000] as const
export const MAX_AUTO_RESUME_ATTEMPTS = WAIT_BACKOFF_STEPS_MS.length
export const AUTO_RESUME_VERIFY_WINDOW_MS = 15_000
const MIN_WAIT_MS = 10_000
const MAX_WAIT_MS = 24 * 60 * 60 * 1000
const RESET_SAFETY_BUFFER_MS = 3_000

export type ResumeCommandMode = 'continue' | 'enter'

/**
 * Strips complete ANSI escapes, incomplete trailing/leading CSI/SGR fragments
 * (such as `210m` when `\x1b[38;5;` splits across PTY chunks), and pure box borders.
 */
export function sanitizeRateLimitMessage(rawText: string, maxLength = 220): string {
  const withoutAnsi = stripAnsi(rawText)
  const lines = withoutAnsi
    .split(/\r?\n/)
    .map((line) =>
      line
        // Drop partial SGR / CSI fragments left over when an escape sequence splits across PTY chunks
        // eslint-disable-next-line no-control-regex
        .replace(/\x1B(?:\[[\d;?]*|\][^\x07]*)?$/g, '')
        .replace(/^(?:\[\??\d+(?:;\d+)*|\d+(?:;\d+)*)m\s*/g, '')
        // Normalize spacing between warning glyphs and following words
        .replace(/([⚠⛔🚫⏱])(?=\S)/gu, '$1 ')
        .replace(/[─━═┌┐└┘├┤┬┴┼╭╮╰╯│┃]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((line) => line.length > 0)

  if (lines.length === 0) return ''

  // Prefer the lines most relevant to quota / reset details
  const prioritized = lines.filter((line) =>
    /quota|rate limit|usage limit|resets?\s+(?:in|at)|429|try again|retry after|upgrade|capacity/i.test(
      line
    )
  )
  const chosen = (prioritized.length > 0 ? prioritized.slice(-2) : lines.slice(-2)).join(' ')
  if (chosen.length <= maxLength) return chosen
  return `${chosen.slice(0, maxLength - 3).trimEnd()}...`
}

/**
 * Extracts clean quota notice text preferring rendered xterm buffer lines (ANSI-free)
 * with fallback to raw chunk/buffer sanitization.
 */
export function extractRateLimitMessage(screenLines: string[], fallbackChunk: string): string {
  const cleanTail = screenLines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-8)
    .join('\n')

  const fromScreen = cleanTail ? sanitizeRateLimitMessage(cleanTail) : ''
  if (fromScreen && RATE_LIMIT_DETECTION_REGEX.test(fromScreen)) {
    return fromScreen
  }
  const fromChunk = sanitizeRateLimitMessage(fallbackChunk)
  return fromChunk || fromScreen || 'Rate limit reached on this account.'
}

/**
 * Parses reset wait duration from rate-limit messages:
 * - Relative durations: "resets in 45s", "resets in 2m 30s", "resets in 4h 12m", "try again in 90 seconds"
 * - Clock timestamps: "resets at 5:30 PM", "resets at 17:45"
 * Adds a 3-second safety buffer on parsed durations so the provider quota window has reopened.
 */
export function parseResetDelayMs(text: string, nowMs = Date.now()): number | null {
  const clean = sanitizeRateLimitMessage(text, 500)
  if (!clean) return null

  // 1. Relative durations with optional compound hours/minutes/seconds
  const relContext =
    clean.match(
      /(?:resets?\s+in|try again in|retry\s+(?:after|in)|available\s+in|wait(?:\s+for)?)\s+([^.;!\n]{1,40})/i
    )?.[1] || ''

  if (relContext) {
    let totalMs = 0
    let matchedUnit = false
    const unitRegex =
      /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b)/gi
    let match: RegExpExecArray | null
    while ((match = unitRegex.exec(relContext)) !== null) {
      const value = Number.parseFloat(match[1])
      if (!Number.isFinite(value) || value < 0) continue
      const unit = match[2].toLowerCase()
      if (unit.startsWith('h')) {
        totalMs += value * 3_600_000
        matchedUnit = true
      } else if (unit.startsWith('m')) {
        totalMs += value * 60_000
        matchedUnit = true
      } else if (unit.startsWith('s')) {
        totalMs += value * 1_000
        matchedUnit = true
      }
    }
    if (matchedUnit && totalMs > 0) {
      return Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, Math.round(totalMs + RESET_SAFETY_BUFFER_MS)))
    }
  }

  // 2. Clock time like "resets at 5:30 PM" or "resets at 17:45"
  const clockMatch = clean.match(
    /resets?\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i
  )
  if (clockMatch) {
    let hours = Number.parseInt(clockMatch[1], 10)
    const minutes = clockMatch[2] ? Number.parseInt(clockMatch[2], 10) : 0
    const meridiem = clockMatch[3]?.toLowerCase()

    if (Number.isFinite(hours) && Number.isFinite(minutes) && minutes >= 0 && minutes < 60) {
      if (meridiem === 'pm' && hours >= 1 && hours <= 11) hours += 12
      else if (meridiem === 'am' && hours === 12) hours = 0

      if (hours >= 0 && hours <= 23) {
        const now = new Date(nowMs)
        const target = new Date(nowMs)
        target.setHours(hours, minutes, 0, 0)
        if (target.getTime() <= now.getTime() + 2_000) {
          target.setDate(target.getDate() + 1)
        }
        const delta = target.getTime() - nowMs + RESET_SAFETY_BUFFER_MS
        if (delta >= MIN_WAIT_MS && delta <= MAX_WAIT_MS) {
          return delta
        }
      }
    }
  }

  return null
}

/**
 * Determines whether the halted CLI expects `Enter` (on an explicit retry prompt/menu)
 * or `continue` (when sitting back at a normal input prompt such as `>`).
 */
export function inferResumeCommandMode(screenLines: string[]): ResumeCommandMode {
  const tail = screenLines.slice(-8).join('\n').toLowerCase()
  if (
    /press\s+(?:enter|return)\s+to\s+retry/.test(tail) ||
    /\[enter\]\s*(?:retry|try again)/.test(tail) ||
    /(?:^|\n)\s*(?:[❯›●]|\d+[.)])\s*(?:wait|retry|try again)\b/m.test(tail)
  ) {
    return 'enter'
  }
  return 'continue'
}

export function getNextBackoffMs(retryAttempt: number): number {
  const index = Math.max(0, Math.min(WAIT_BACKOFF_STEPS_MS.length - 1, retryAttempt))
  return WAIT_BACKOFF_STEPS_MS[index]
}

export function formatCountdownDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(clamped / 3600)
  const mins = Math.floor((clamped % 3600) / 60)
  const secs = clamped % 60
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
