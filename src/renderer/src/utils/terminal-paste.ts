export interface FormatTerminalPasteOptions {
  andSubmit?: boolean
  bracketedPasteMode?: boolean
}

export interface FormattedTerminalPaste {
  /** Primary text (optionally wrapped in bracketed paste markers) to write first. */
  payload: string
  /** Whether a delayed Enter (`\r`) should follow after bracketed paste submission. */
  followWithEnter: boolean
}

/**
 * Normalizes clipboard text for safe PTY insertion:
 * - Unwraps backslash-continued `curl` snippets
 * - Avoids replacing internal `\n` with `\r` (which prematurely submits multiline prompts)
 * - Wraps multiline text in ANSI bracketed paste (`\x1b[200~...\x1b[201~`) when supported
 */
export function formatTerminalPastePayload(
  rawText: string,
  options: FormatTerminalPasteOptions = {}
): FormattedTerminalPaste {
  const { andSubmit = false, bracketedPasteMode = true } = options
  if (!rawText) {
    return { payload: '', followWithEnter: false }
  }

  let normalized = rawText
  if (rawText.includes('curl ') && (rawText.includes('\\\n') || rawText.includes('\\\r\n'))) {
    normalized = rawText.replace(/\\\r?\n\s*/g, ' ')
  } else {
    normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  }

  if (andSubmit) {
    normalized = normalized.replace(/[\r\n]+$/, '')
  }

  const isMultiline = normalized.includes('\n')

  if (isMultiline && bracketedPasteMode) {
    return {
      payload: `\x1b[200~${normalized}\x1b[201~`,
      followWithEnter: andSubmit
    }
  }

  if (andSubmit) {
    return {
      payload: `${normalized}\r`,
      followWithEnter: false
    }
  }

  return {
    payload: normalized,
    followWithEnter: false
  }
}
