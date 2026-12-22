import * as pty from 'node-pty'
import { ipcMain, WebContents } from 'electron'
import os from 'os'
import path from 'path'
import fs from 'fs'
import { execFile, exec, execFileSync, execSync } from 'child_process'
import { isBlockedEnvKey } from './security'

interface ManagedPty {
  process: pty.IPty
  owner: WebContents
  bootstrap?: ReturnType<typeof setTimeout>
  exited: Promise<void>
  markExited: () => void
  buffer: string[]
  bufferLength: number
}

const processes = new Map<string, ManagedPty>()
const retiring = new Set<ManagedPty>()
const shell = os.platform() === 'win32' ? 'powershell.exe' : process.env.SHELL || 'bash'
let initialized = false

function resolvePath(value?: string): string {
  if (!value || value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2))
  return path.resolve(value)
}

function resolveEnv(customEnv?: Record<string, string>): Record<string, string> {
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(customEnv || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || isBlockedEnvKey(key)) continue
    // eslint-disable-next-line no-control-regex
    if (/[\x00\r\n]/.test(value) && /(_DIR|_HOME)$/.test(key)) continue
    resolved[key] = value === '~' || value.startsWith('~/') ? resolvePath(value) : value
  }
  return resolved
}

function safeSymlinkOrCopy(source: string, target: string, isDirectory: boolean): void {
  try {
    if (!fs.existsSync(source)) return
    try {
      const stat = fs.lstatSync(target)
      if (stat) return // Target already exists or already symlinked
    } catch {
      // Target does not exist, proceed with creation
    }

    fs.mkdirSync(path.dirname(target), { recursive: true })
    const symlinkType = isDirectory ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file'
    fs.symlinkSync(source, target, symlinkType)
  } catch {
    // Fallback to copy if symlink creation is restricted
    try {
      if (isDirectory) {
        fs.cpSync(source, target, { recursive: true, dereference: false })
      } else {
        fs.copyFileSync(source, target)
      }
    } catch {
      /* ignore non-critical copy errors */
    }
  }
}

export function linkSharedProviderAssets(
  provider: 'claude' | 'gemini' | 'chatgpt',
  targetDir: string
): void {
  const home = os.homedir()
  const resolvedTarget = path.resolve(targetDir)

  if (provider === 'claude') {
    const baseDir = path.join(home, '.claude')
    if (!fs.existsSync(baseDir) || resolvedTarget === path.resolve(baseDir)) return

    // Directories to share across all Claude subscriptions
    const sharedDirs = [
      'skills',
      'plugins',
      'rules',
      'commands',
      'agents',
      'tools',
      'mcp-servers'
    ]
    for (const dir of sharedDirs) {
      const src = path.join(baseDir, dir)
      const dst = path.join(resolvedTarget, dir)
      safeSymlinkOrCopy(src, dst, true)
    }

    // MCP config can hold tokens, so it is per account. Drop links made by older versions.
    for (const file of ['mcp.json', '.mcp.json']) {
      const dst = path.join(resolvedTarget, file)
      try {
        if (fs.readlinkSync(dst) === path.join(baseDir, file)) fs.unlinkSync(dst)
      } catch {
        /* not a link */
      }
    }

    // Prompt files to share across Claude subscriptions
    const sharedFiles = ['CLAUDE.md']
    for (const file of sharedFiles) {
      const src = path.join(baseDir, file)
      const dst = path.join(resolvedTarget, file)
      safeSymlinkOrCopy(src, dst, false)
    }
  } else if (provider === 'gemini') {
    const baseCliDir = path.join(home, '.gemini', 'antigravity-cli')
    const targetCliDir = resolvedTarget.endsWith('antigravity-cli')
      ? resolvedTarget
      : path.join(resolvedTarget, '.gemini', 'antigravity-cli')

    if (fs.existsSync(baseCliDir) && path.resolve(targetCliDir) !== path.resolve(baseCliDir)) {
      const sharedDirs = ['builtin', 'skills', 'rules', 'extensions', 'plugins', 'templates', 'mcp']
      for (const dir of sharedDirs) {
        const src = path.join(baseCliDir, dir)
        const dst = path.join(targetCliDir, dir)
        safeSymlinkOrCopy(src, dst, true)
      }
    }
  } else if (provider === 'chatgpt') {
    const baseDir = path.join(home, '.codex')
    if (!fs.existsSync(baseDir) || resolvedTarget === path.resolve(baseDir)) return

    const sharedDirs = ['skills', 'plugins', 'rules']
    for (const dir of sharedDirs) {
      const src = path.join(baseDir, dir)
      const dst = path.join(resolvedTarget, dir)
      safeSymlinkOrCopy(src, dst, true)
    }

    safeSymlinkOrCopy(path.join(baseDir, 'models_cache.json'), path.join(resolvedTarget, 'models_cache.json'), false)
    // Copy config.toml without keyring credential store so multiple Codex accounts stay isolated in CODEX_HOME/auth.json
    const srcConfig = path.join(baseDir, 'config.toml')
    const dstConfig = path.join(resolvedTarget, 'config.toml')
    try {
      let dstIsSymlink = false
      try {
        dstIsSymlink = fs.lstatSync(dstConfig).isSymbolicLink()
      } catch {
        dstIsSymlink = false
      }
      if (dstIsSymlink) {
        fs.unlinkSync(dstConfig)
      }
      if (!fs.existsSync(dstConfig) && fs.existsSync(srcConfig)) {
        fs.mkdirSync(resolvedTarget, { recursive: true })
        const rawToml = fs.readFileSync(srcConfig, 'utf-8')
        const sanitizedToml = rawToml.replace(/^\s*cli_auth_credentials_store\s*=.*$/gm, '').trimStart()
        fs.writeFileSync(dstConfig, sanitizedToml, 'utf-8')
      } else if (fs.existsSync(dstConfig)) {
        const existingToml = fs.readFileSync(dstConfig, 'utf-8')
        if (/^\s*cli_auth_credentials_store\s*=/m.test(existingToml)) {
          const sanitizedToml = existingToml.replace(/^\s*cli_auth_credentials_store\s*=.*$/gm, '').trimStart()
          fs.writeFileSync(dstConfig, sanitizedToml, 'utf-8')
        }
      }
    } catch {
      /* ignore non-critical config copy errors */
    }
  }
}

const NEXUS_SHIM_MARKER = '# NEXUS_ISOLATED_AGY_SHIM'

const INHERITED_AGENT_ENV_PREFIXES = [
  'ANTIGRAVITY_',
  'JETSKI_',
  'AGY_',
  'GEMINI_',
  'CLAUDE_CODE_',
  'ANTHROPIC_',
  'CODEX_',
  'OPENAI_'
]

const INHERITED_AGENT_ENV_EXACT = new Set([
  'GOOGLE_API_KEY',
  'GOOGLE_ACCOUNT',
  'AUTH_MODE_GEMINI_API_KEY',
  'CLOUDSDK_CORE_ACCOUNT',
  'CLOUDSDK_CONFIG',
  'CLAUDE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'ZDOTDIR',
  'USER_ZDOTDIR',
  'NEXUS_AGY_BIN_DIR',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME'
])

export function buildSanitizedBaseEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const sanitized: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== 'string') continue
    if (
      INHERITED_AGENT_ENV_EXACT.has(key) ||
      INHERITED_AGENT_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      continue
    }
    sanitized[key] = value
  }
  return sanitized
}

function isNexusAgyShim(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > 4096) return false
    const content = fs.readFileSync(filePath, 'utf-8')
    return content.includes(NEXUS_SHIM_MARKER) || content.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1')
  } catch {
    return false
  }
}

function findRealBinary(binaryName: string, searchDirs: string[]): string | null {
  const isWin = process.platform === 'win32'
  const candidates = isWin ? [`${binaryName}.exe`, `${binaryName}.cmd`, binaryName] : [binaryName]
  for (const dir of searchDirs) {
    if (!dir) continue
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate)
      try {
        const stat = fs.statSync(fullPath)
        if (stat.isFile()) {
          // Skip shims generated by Nexus inside isolated profile dirs so arbitrary cliConfigDir paths never recurse
          if (
            isNexusAgyShim(fullPath) ||
            (fullPath.includes(`${path.sep}.gemini-`) && fullPath.endsWith(`${path.sep}bin${path.sep}${candidate}`))
          ) {
            continue
          }
          return fullPath
        }
      } catch {
        // not in this directory
      }
    }
  }
  return null
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`
}

function setupZshShimWrapper(profileRoot: string, shimBinDir: string): string | null {
  try {
    const zdotDir = path.join(profileRoot, '.nexus-zdotdir')
    fs.mkdirSync(zdotDir, { recursive: true })
    const prependSnippet =
      'if [ -n "${NEXUS_AGY_BIN_DIR:-}" ]; then\n  export PATH="${NEXUS_AGY_BIN_DIR}:$PATH"\nfi\n'
    const files: Array<{ name: string; extra?: string }> = [
      { name: '.zshenv' },
      { name: '.zprofile' },
      {
        name: '.zshrc',
        extra:
          'unalias agy 2>/dev/null || true\n' +
          'unfunction agy 2>/dev/null || true\n' +
          'hash -r 2>/dev/null || true\n'
      },
      { name: '.zlogin' }
    ]
    for (const { name, extra } of files) {
      const target = path.join(zdotDir, name)
      const content =
        `# Nexus ZDOTDIR wrapper for isolated CLI PATH precedence (${shimBinDir})\n` +
        `if [ -f "$HOME/${name}" ]; then\n  . "$HOME/${name}"\nfi\n` +
        prependSnippet +
        (extra || '')
      fs.writeFileSync(target, content, { encoding: 'utf-8', mode: 0o644 })
    }
    return zdotDir
  } catch {
    return null
  }
}

function setupBashShimWrapper(profileRoot: string, shimBinDir: string): string | null {
  try {
    const bashEnvFile = path.join(profileRoot, '.nexus-bashenv')
    const content =
      `# Nexus BASH_ENV wrapper for isolated CLI PATH precedence (${shimBinDir})\n` +
      'if [ -n "${NEXUS_AGY_BIN_DIR:-}" ]; then\n' +
      '  export PATH="${NEXUS_AGY_BIN_DIR}:$PATH"\n' +
      'fi\n' +
      'unalias agy 2>/dev/null || true\n' +
      'unset -f agy 2>/dev/null || true\n' +
      'hash -r 2>/dev/null || true\n'
    fs.writeFileSync(bashEnvFile, content, { encoding: 'utf-8', mode: 0o644 })
    return bashEnvFile
  } catch {
    return null
  }
}

function setupIsolatedAgyEnvironment(
  profileRootRaw: string,
  searchDirs: string[],
  customEnv: Record<string, string>
): { binDir: string; profileRoot: string } | null {
  try {
    const resolvedRoot = path.resolve(profileRootRaw)
    const profileRoot =
      path.basename(resolvedRoot) === 'antigravity-cli'
        ? path.dirname(path.dirname(resolvedRoot)) === path.dirname(resolvedRoot)
          ? path.dirname(resolvedRoot)
          : path.basename(path.dirname(resolvedRoot)) === '.gemini'
            ? path.dirname(path.dirname(resolvedRoot))
            : path.dirname(resolvedRoot)
        : resolvedRoot
    const realHome = os.homedir()
    const resolvedProfile = path.resolve(profileRoot)
    if (
      resolvedProfile === path.resolve(realHome) ||
      resolvedProfile === path.resolve(path.join(realHome, '.gemini'))
    ) {
      return null
    }

    fs.mkdirSync(profileRoot, { recursive: true })

    // Preserve developer tools/auth dotfiles inside the isolated HOME without sharing .gemini
    const sharedHomeEntries = [
      '.ssh',
      '.gitconfig',
      '.npmrc',
      '.netrc',
      '.gnupg',
      '.config',
      '.local',
      '.cargo',
      '.aws',
      '.kube',
      '.docker',
      '.zshrc',
      '.zprofile',
      '.bashrc',
      '.bash_profile'
    ]
    for (const entry of sharedHomeEntries) {
      const src = path.join(realHome, entry)
      const dst = path.join(profileRoot, entry)
      try {
        if (!fs.existsSync(src)) continue
        try {
          if (fs.lstatSync(dst)) continue
        } catch {
          // target does not exist yet
        }
        const stat = fs.statSync(src)
        safeSymlinkOrCopy(src, dst, stat.isDirectory())
      } catch {
        /* ignore non-critical entry */
      }
    }

    const isolatedGeminiDir = path.join(profileRoot, '.gemini')
    const isolatedCliDir = path.join(isolatedGeminiDir, 'antigravity-cli')
    fs.mkdirSync(isolatedCliDir, { recursive: true })
    linkSharedProviderAssets('gemini', isolatedCliDir)

    const isolatedStateDir = path.join(profileRoot, '.isolated-state')
    const isolatedCacheDir = path.join(isolatedStateDir, 'cache')
    const isolatedDataDir = path.join(isolatedStateDir, 'data')
    const isolatedXdgStateDir = path.join(isolatedStateDir, 'state')
    const isolatedGcloudDir = path.join(isolatedStateDir, 'gcloud')
    for (const dir of [isolatedCacheDir, isolatedDataDir, isolatedXdgStateDir, isolatedGcloudDir]) {
      fs.mkdirSync(dir, { recursive: true })
    }

    const settingsPath = path.join(isolatedCliDir, 'settings.json')
    const baseSettingsPath = path.join(realHome, '.gemini', 'antigravity-cli', 'settings.json')
    let baseConfig: Record<string, unknown> = {}
    if (fs.existsSync(baseSettingsPath)) {
      try {
        baseConfig = JSON.parse(fs.readFileSync(baseSettingsPath, 'utf-8'))
      } catch {
        /* ignore */
      }
    }
    let existingConfig: Record<string, unknown> = {}
    if (fs.existsSync(settingsPath)) {
      try {
        existingConfig = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
      } catch {
        /* ignore */
      }
    }
    const mergedConfig: Record<string, unknown> = { ...baseConfig, ...existingConfig }
    if (customEnv.AGY_ACCOUNT) {
      mergedConfig.account = customEnv.AGY_ACCOUNT
      mergedConfig.selectedAuthType = 'google_account'
    } else if (!existingConfig.account) {
      delete mergedConfig.account
      delete mergedConfig.selectedAuthType
    }
    fs.writeFileSync(settingsPath, JSON.stringify(mergedConfig, null, 2), 'utf-8')

    const realAgy = findRealBinary('agy', searchDirs)
    if (!realAgy) return null

    const binDir = path.join(profileRoot, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    const unsetSessionVars = [
      'ANTIGRAVITY_AGENT',
      'ANTIGRAVITY_LS_ADDRESS',
      'ANTIGRAVITY_CSRF_TOKEN',
      'ANTIGRAVITY_CONVERSATION_ID',
      'ANTIGRAVITY_TRAJECTORY_ID',
      'ANTIGRAVITY_SOURCE_METADATA',
      'ANTIGRAVITY_AGENTAPI_EXE',
      'ANTIGRAVITY_PROJECT_ID',
      'ANTIGRAVITY_LS_VERSION'
    ]
    if (!customEnv.GEMINI_API_KEY) {
      unsetSessionVars.push('GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AUTH_MODE_GEMINI_API_KEY')
    }

    if (process.platform === 'win32') {
      const shimPath = path.join(binDir, 'agy.cmd')
      const clearLines = unsetSessionVars.map((v) => `set "${v}="`).join('\r\n')
      fs.writeFileSync(
        shimPath,
        `@echo off\r\nREM ${NEXUS_SHIM_MARKER}\r\n${clearLines}\r\n` +
          `set "HOME=${profileRoot}"\r\n` +
          `set "USERPROFILE=${profileRoot}"\r\n` +
          `set "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"\r\n` +
          `set "ANTIGRAVITY_APP_DATA_DIR=${isolatedCliDir}"\r\n` +
          `set "JETSKI_APP_DATA_DIR=${isolatedCliDir}"\r\n` +
          `set "GEMINI_DIR=${isolatedGeminiDir}"\r\n` +
          `set "GEMINI_CLI_DIR=${isolatedGeminiDir}"\r\n` +
          `set "XDG_CACHE_HOME=${isolatedCacheDir}"\r\n` +
          `set "XDG_DATA_HOME=${isolatedDataDir}"\r\n` +
          `set "XDG_STATE_HOME=${isolatedXdgStateDir}"\r\n` +
          `set "CLOUDSDK_CONFIG=${isolatedGcloudDir}"\r\n` +
          `"${realAgy}" %*\r\n`,
        'utf-8'
      )
    } else {
      const shimPath = path.join(binDir, 'agy')
      const unsetFlags = unsetSessionVars.map((v) => `-u ${v}`).join(' ')
      const envAssignments = [
        `HOME=${shellQuote(profileRoot)}`,
        `USERPROFILE=${shellQuote(profileRoot)}`,
        'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1',
        `ANTIGRAVITY_APP_DATA_DIR=${shellQuote(isolatedCliDir)}`,
        `JETSKI_APP_DATA_DIR=${shellQuote(isolatedCliDir)}`,
        `GEMINI_DIR=${shellQuote(isolatedGeminiDir)}`,
        `GEMINI_CLI_DIR=${shellQuote(isolatedGeminiDir)}`,
        `XDG_CACHE_HOME=${shellQuote(isolatedCacheDir)}`,
        `XDG_DATA_HOME=${shellQuote(isolatedDataDir)}`,
        `XDG_STATE_HOME=${shellQuote(isolatedXdgStateDir)}`,
        `CLOUDSDK_CONFIG=${shellQuote(isolatedGcloudDir)}`
      ].join(' ')
      fs.writeFileSync(
        shimPath,
        `#!/bin/sh\n${NEXUS_SHIM_MARKER}\nexec env ${unsetFlags} ${envAssignments} ${shellQuote(realAgy)} "$@"\n`,
        { encoding: 'utf-8', mode: 0o755 }
      )
      fs.chmodSync(shimPath, 0o755)
    }
    return { binDir, profileRoot }
  } catch {
    return null
  }
}

function send(owner: WebContents, channel: string, value: string | number): void {
  try {
    if (!owner.isDestroyed()) owner.send(channel, value)
  } catch {
    // WebContents was destroyed during event dispatch
  }
}

function killProcessTree(pid: number, signal: NodeJS.Signals | string = 'SIGTERM'): void {
  if (!pid) return
  if (process.platform !== 'win32') {
    try {
      // First try killing the entire process group
      process.kill(-pid, signal)
    } catch {
      try {
        // Kill direct child processes to prevent orphaned workers
        execFile('pkill', [`-${signal}`, '-P', String(pid)], () => {})
      } catch {
        // ignore
      }
      try {
        process.kill(pid, signal)
      } catch {
        // Process already terminated
      }
    }
  } else {
    try {
      exec(`taskkill /F /T /PID ${pid}`, () => {})
    } catch {
      try {
        process.kill(pid, signal)
      } catch {
        // Process already terminated
      }
    }
  }
}

function killProcessTreeSync(pid: number): void {
  if (!pid || pid <= 1) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        execFileSync('pkill', ['-9', '-P', String(pid)], { stdio: 'ignore' })
      } catch {
        // ignore if no child processes
      }
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already terminated
      }
    }
  } else {
    try {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' })
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already terminated
      }
    }
  }
}

function stop(id: string, owner?: WebContents, force = false): void {
  const entry = processes.get(id)
  if (!entry || (owner && entry.owner !== owner)) return
  ipcMain.removeAllListeners(`pty-in-${id}`)
  processes.delete(id) // Retire first so a late exit cannot remove a replacement.
  retiring.add(entry)
  if (entry.bootstrap) clearTimeout(entry.bootstrap)
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  killProcessTree(entry.process.pid, signal)
  try {
    entry.process.kill(signal)
  } catch {
    // A shell may have exited before the close event arrives.
  }
}

export function forceKillPty(id: string, owner?: WebContents): void {
  stop(id, owner, true)
}

export function emergencyCleanupSync(): void {
  for (const entry of processes.values()) {
    try {
      if (entry.bootstrap) clearTimeout(entry.bootstrap)
      killProcessTreeSync(entry.process.pid)
      entry.process.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
  for (const entry of retiring) {
    try {
      killProcessTreeSync(entry.process.pid)
      entry.process.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
  processes.clear()
  retiring.clear()
}

function start(
  owner: WebContents,
  id: string,
  name: string,
  cwd: string,
  command?: string,
  customEnv?: Record<string, string>
): void {
  if (typeof id !== 'string' || !id) return
  const existing = processes.get(id)
  if (existing) {
    // Process is already running in background (Herdr-style). Re-attach active owner and stream history.
    existing.owner = owner
    if (existing.buffer.length > 0) {
      send(owner, `pty-history-${id}`, existing.buffer.join(''))
    }
    return
  }
  try {
    const directory = resolvePath(cwd)
    if (!fs.statSync(directory).isDirectory()) throw new Error('Working directory is not a folder')
    const custom = resolveEnv(customEnv)
    for (const key of [
      'CODEX_HOME',
      'CLAUDE_CONFIG_DIR',
      'GEMINI_DIR',
      'GEMINI_CLI_DIR',
      'ANTIGRAVITY_APP_DATA_DIR',
      'JETSKI_APP_DATA_DIR'
    ]) {
      if (custom[key]) fs.mkdirSync(custom[key], { recursive: true })
    }

    // Share common AI provider assets (skills, rules, MCP, templates) across account subscriptions
    if (custom.CLAUDE_CONFIG_DIR) {
      linkSharedProviderAssets('claude', custom.CLAUDE_CONFIG_DIR)
    }
    if (custom.CODEX_HOME) {
      linkSharedProviderAssets('chatgpt', custom.CODEX_HOME)
    }

    const existingPath = (process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(path.delimiter)
    const extraPath = [
      path.join(os.homedir(), '.npm-global', 'bin'),
      path.join(os.homedir(), '.local', 'bin'),
      path.join(os.homedir(), '.cargo', 'bin'),
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin'
    ]
    const baseSearchDirs = [...new Set([...extraPath, ...existingPath])]
    const agyProfileRoot =
      custom.GEMINI_DIR ||
      custom.GEMINI_CLI_DIR ||
      custom.ANTIGRAVITY_APP_DATA_DIR ||
      custom.JETSKI_APP_DATA_DIR
    const isolatedAgy = agyProfileRoot
      ? setupIsolatedAgyEnvironment(agyProfileRoot, baseSearchDirs, custom)
      : null
    const agyShimBinDir = isolatedAgy?.binDir || null
    const shellBaseName = path.basename(shell)
    const zshZdotDir =
      isolatedAgy && shellBaseName === 'zsh'
        ? setupZshShimWrapper(isolatedAgy.profileRoot, isolatedAgy.binDir)
        : null
    const bashEnvFile =
      isolatedAgy && (shellBaseName === 'bash' || shellBaseName === 'sh')
        ? setupBashShimWrapper(isolatedAgy.profileRoot, isolatedAgy.binDir)
        : null
    const pathEntries = agyShimBinDir ? [agyShimBinDir, ...baseSearchDirs] : baseSearchDirs
    const sanitizedBaseEnv = buildSanitizedBaseEnv(process.env)

    const shellArgs = process.platform === 'win32' ? [] : ['-l']
    const child = pty.spawn(shell, shellArgs, {
      name: 'xterm-256color',
      cols: 80,
      rows: 30,
      cwd: directory,
      env: {
        ...sanitizedBaseEnv,
        USER: process.env.USER || os.userInfo().username,
        LOGNAME: process.env.LOGNAME || process.env.USER || os.userInfo().username,
        HOME: os.homedir(),
        SHELL: shell,
        LANG: process.env.LANG || 'en_US.UTF-8',
        PATH: pathEntries.join(path.delimiter),
        TERMINAL_NAME: name,
        NEXUS_ENV: '1',
        NEXUS_PANE_ID: id,
        ...custom,
        ...(agyShimBinDir ? { NEXUS_AGY_BIN_DIR: agyShimBinDir } : {}),
        ...(zshZdotDir ? { ZDOTDIR: zshZdotDir } : {}),
        ...(bashEnvFile ? { BASH_ENV: bashEnvFile, ENV: bashEnvFile } : {})
      } as Record<string, string>
    })
    let markExited!: () => void
    const exited = new Promise<void>((resolve) => {
      markExited = resolve
    })
    const entry: ManagedPty = {
      process: child,
      owner,
      exited,
      markExited,
      buffer: [],
      bufferLength: 0
    }
    processes.set(id, entry)
    // Dynamic channel backward compatibility:
    const ptyInChannel = `pty-in-${id}`
    const ptyInHandler = (_evt: unknown, data: string): void => {
      if (typeof data === 'string') {
        try {
          child.write(data)
        } catch {
          // Process may have exited
        }
      }
    }
    ipcMain.on(ptyInChannel, ptyInHandler)
    child.onData((data) => {
      entry.buffer.push(data)
      entry.bufferLength += data.length
      while (entry.bufferLength > 100_000 && entry.buffer.length > 1) {
        const removed = entry.buffer.shift()
        if (removed) entry.bufferLength -= removed.length
      }
      if (entry.bufferLength > 100_000 && entry.buffer.length === 1) {
        entry.buffer[0] = entry.buffer[0].slice(-100_000)
        entry.bufferLength = 100_000
      }
      if (processes.get(id) === entry) send(entry.owner, `pty-out-${id}`, data)
    })
    child.onExit(({ exitCode }) => {
      ipcMain.removeAllListeners(`pty-in-${id}`)
      entry.markExited()
      retiring.delete(entry)
      if (processes.get(id) !== entry) return
      processes.delete(id)
      if (entry.bootstrap) clearTimeout(entry.bootstrap)
      send(entry.owner, `pty-exit-${id}`, exitCode)
    })
    if (command) {
      let executed = false
      const runBootstrap = (): void => {
        if (executed) return
        executed = true
        if (processes.get(id) === entry) child.write(`${command}\r`)
      }
      const initialDataDisposable = child.onData(() => {
        initialDataDisposable.dispose()
        setTimeout(runBootstrap, 120)
      })
      entry.bootstrap = setTimeout(() => {
        initialDataDisposable.dispose()
        runBootstrap()
      }, 700)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to start terminal'
    send(owner, `pty-error-${id}`, message)
  }
}

export async function cleanupAllPty(): Promise<void> {
  for (const id of processes.keys()) stop(id)
  if (retiring.size === 0) return

  // node-pty posts its exit callback from a native thread. Let those callbacks
  // reach JS before Electron tears down the Node environment on app quit.
  const waitForExit = async (timeout: number): Promise<void> => {
    if (retiring.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.all([...retiring].map((entry) => entry.exited)),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeout)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  await waitForExit(1200)
  for (const entry of retiring) {
    try {
      killProcessTree(entry.process.pid, 'SIGKILL')
      entry.process.kill('SIGKILL')
    } catch {
      // It may have exited between the timeout and the force kill.
    }
  }
  await waitForExit(1200)
}

export function initPtyManager(): void {
  if (initialized) return
  initialized = true

  ipcMain.on(
    'pty-create',
    (
      event,
      id: string,
      name: string,
      cwd: string,
      command?: string,
      env?: Record<string, string>
    ) => {
      start(event.sender, id, name, cwd, command, env)
    }
  )
  ipcMain.on(
    'pty-restart',
    (
      event,
      id: string,
      name: string,
      cwd: string,
      command?: string,
      env?: Record<string, string>
    ) => {
      const existing = processes.get(id)
      if (existing && existing.owner !== event.sender) return
      stop(id, event.sender, true)
      start(event.sender, id, name, cwd, command, env)
    }
  )
  ipcMain.on('pty-write', (event, id: string, data: string) => {
    if (typeof id !== 'string' || typeof data !== 'string') return
    const entry = processes.get(id)
    if (entry) {
      entry.owner = event.sender
      try {
        entry.process.write(data)
      } catch {
        // Process may have exited or PTY closed
      }
    }
  })
  ipcMain.on('pty-input', (event, arg1: string | { id: string; data: string }, arg2?: string) => {
    let id = ''
    let data = ''
    if (typeof arg1 === 'object' && arg1 !== null) {
      id = arg1.id
      data = arg1.data
    } else if (typeof arg1 === 'string') {
      id = arg1
      data = typeof arg2 === 'string' ? arg2 : ''
    }
    const entry = processes.get(id)
    if (entry && typeof data === 'string') {
      entry.owner = event.sender
      try {
        entry.process.write(data)
      } catch {
        // Process may have exited or PTY closed
      }
    }
  })
  ipcMain.on('pty-resize', (event, id: string, cols: number, rows: number) => {
    const entry = processes.get(id)
    if (
      entry &&
      Number.isInteger(cols) &&
      Number.isInteger(rows) &&
      cols > 0 &&
      rows > 0
    ) {
      entry.owner = event.sender
      try {
        entry.process.resize(cols, rows)
      } catch {
        // Process may have exited or PTY closed
      }
    }
  })
  ipcMain.on('pty-kill', (event, id: string) => stop(id, event.sender))
  ipcMain.on('pty-force-kill', (event, id: string) => {
    if (typeof id === 'string') {
      stop(id, event.sender, true)
    }
  })
  ipcMain.on('pty-broadcast', (_event, input: string) => {
    if (typeof input !== 'string') return
    for (const entry of processes.values()) {
      try {
        entry.process.write(input)
      } catch {
        // Process may have exited
      }
    }
  })
  ipcMain.on(
    'pty-send-to-targets',
    (_event, payload: { targetIds: string[]; input: string } | string[]) => {
      // Support both { targetIds, input } object and targetIds array
      if (!payload) return
      if (typeof payload === 'object' && 'targetIds' in payload && 'input' in payload) {
        const { targetIds, input } = payload as { targetIds: string[]; input: string }
        if (!Array.isArray(targetIds) || typeof input !== 'string') return
        for (const id of targetIds) {
          const entry = processes.get(id)
          if (entry) {
            try {
              entry.process.write(input)
            } catch {
              // Process may have exited
            }
          }
        }
      }
    }
  )
  ipcMain.on('pty-request-history', (event, id: string) => {
    const entry = processes.get(id)
    if (entry) {
      entry.owner = event.sender
      if (entry.buffer.length > 0) {
        send(event.sender, `pty-history-${id}`, entry.buffer.join(''))
      }
    }
  })
  ipcMain.on('pty-reconnect', (event, id: string) => {
    const entry = processes.get(id)
    if (entry) {
      entry.owner = event.sender
      if (entry.buffer.length > 0) {
        send(event.sender, `pty-history-${id}`, entry.buffer.join(''))
      }
    }
  })
}
