import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// Variables that make a shell or runtime load attacker-chosen code, or that
// would move a terminal out of its isolation.
const BLOCKED_ENV =
  /^(PATH|HOME|SHELL|ZDOTDIR|BASH_ENV|ENV|PROMPT_COMMAND|NODE_OPTIONS|NODE_PATH|PYTHONSTARTUP|PYTHONPATH|PERL5OPT|RUBYOPT|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|BASH_FUNC_.*|LD_.*|DYLD_.*)$/i

export function isBlockedEnvKey(key: string): boolean {
  return BLOCKED_ENV.test(key)
}

/** A CLI profile folder must be a plain path strictly inside the user's home. */
export function isSafeProfileDir(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!value || /[\x00-\x1f\x7f]/.test(value)) return false
  if (value === '~') return true
  const home = os.homedir()
  const resolved = value.startsWith('~/') ? path.resolve(home, value.slice(2)) : path.resolve(value)
  return resolved.startsWith(home + path.sep)
}

export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (net.isIPv4(host)) return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  if (net.isIPv6(host)) return host === '::1'
  return false
}

export function isSensitiveHeader(name: string): boolean {
  return /^(host|cookie|authorization|proxy-authorization)$|api[-_]?key|token|secret|auth/i.test(
    name
  )
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\bya29\.[A-Za-z0-9_-]{20,}/
]

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

/** True only for https pages on Google's own sign-in or Gemini hosts. */
export function isGoogleIdentityUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      ['accounts.google.com', 'myaccount.google.com', 'gemini.google.com'].includes(url.hostname)
    )
  } catch {
    return false
  }
}

const CREDENTIAL_FILES = [
  '.credentials.json',
  '.claude.json',
  'claude.json',
  'credentials.json',
  'oauth_credentials.json',
  'oauth_creds.json',
  'google_accounts.json',
  'auth.json',
  'antigravity-oauth-token',
  'antigravity-cli/antigravity-oauth-token',
  '.gemini/antigravity-cli/antigravity-oauth-token'
]

function realpathOr(target: string): string {
  try {
    return fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

/**
 * Delete the login files of a removed account. Chat history stays. Only folders
 * the app named itself (~/.claude-x, ~/.codex-x, ...) are touched, never one that
 * another account uses, and never a file reached through a link out of it.
 */
export function removeProfileCredentials(dir: string, home: string, inUse: string[]): void {
  const real = realpathOr(dir)
  if (path.dirname(real) !== realpathOr(home)) return
  if (!/^\.(claude|codex|gemini|custom)-/.test(path.basename(real))) return
  if (inUse.some((other) => realpathOr(other) === real)) return

  for (const name of CREDENTIAL_FILES) {
    const file = path.join(real, name)
    if (!fs.existsSync(file)) continue
    if (!realpathOr(path.dirname(file)).concat(path.sep).startsWith(real + path.sep)) continue
    fs.rmSync(file, { force: true })
  }
}
