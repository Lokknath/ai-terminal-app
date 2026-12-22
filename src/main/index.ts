import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  session,
  Menu,
  clipboard,
  nativeTheme,
  powerSaveBlocker,
  powerMonitor,
  Notification,
  Tray,
  nativeImage
} from 'electron'
import { join } from 'path'
import fs from 'fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { initPtyManager, cleanupAllPty, emergencyCleanupSync } from './pty-manager'
import { initAgentRegistry } from './agent-registry'
import { initAccountManager } from './account-manager'
import { initFileManager } from './file-manager'
import { initApiClient } from './api-client'
import { initDevToolsManager } from './dev-tools-manager'
import {
  MAIN_WINDOW,
  getAppWindows,
  initWindowManager,
  isAppContents,
  nextWindowId,
  registerWindow,
  savedWindowIds
} from './window-manager'
import { initUserDataStore } from './user-data-store'
import {
  initClipboardManager,
  recordClip,
  pauseClipboardPolling,
  resumeClipboardPolling
} from './clipboard-manager'

// Prevent silent crashes on unhandled errors
process.on('uncaughtException', (error) => {
  console.error('[Main Process Uncaught Exception]', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[Main Process Unhandled Rejection]', reason)
})

let terminalShutdownStarted = false
let powerBlockerId: number | null = null
export function updatePowerSaveBlocker(enable: boolean): boolean {
  try {
    if (enable) {
      if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
        // Use prevent-app-suspension so background agents stay alive without forcing display power drain.
        powerBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      }
      return powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)
    }
    if (powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId)
    }
    powerBlockerId = null
    return false
  } catch {
    powerBlockerId = null
    return false
  }
}

let hasCleanedUp = false
export function handleEmergencyTeardown(source: string): void {
  if (hasCleanedUp) return
  hasCleanedUp = true
  console.log(`[Lifecycle] Emergency teardown initiated by ${source}`)
  try {
    updatePowerSaveBlocker(false)
  } catch {
    // ignore
  }
  try {
    emergencyCleanupSync()
  } catch (err) {
    console.error('[Lifecycle] emergencyCleanupSync failed:', err)
  }
  removeSingletonLocksSync()
}

// Process termination signal handlers to ensure child processes never become orphaned
process.on('SIGINT', () => {
  handleEmergencyTeardown('SIGINT')
  process.exit(0)
})
process.on('SIGTERM', () => {
  handleEmergencyTeardown('SIGTERM')
  process.exit(0)
})
process.on('SIGHUP', () => {
  handleEmergencyTeardown('SIGHUP')
  process.exit(0)
})
process.on('exit', () => {
  handleEmergencyTeardown('process.exit')
})

// Clean up orphaned POSIX singleton symlinks left behind by abruptly terminated instances
function removeSingletonLocksSync(): void {
  try {
    const userDataPath = app.getPath('userData')
    const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket']
    for (const file of lockFiles) {
      const fullPath = join(userDataPath, file)
      try {
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath)
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function cleanStaleSingletonLocks(): void {
  try {
    const userDataPath = app.getPath('userData')
    const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket']
    for (const file of lockFiles) {
      const fullPath = join(userDataPath, file)
      try {
        const stat = fs.lstatSync(fullPath)
        if (stat.isSymbolicLink()) {
          const target = fs.readlinkSync(fullPath)
          const pidMatch = target.match(/-(\d+)$/)
          let isRunning = false
          if (pidMatch) {
            const pid = parseInt(pidMatch[1], 10)
            try {
              process.kill(pid, 0)
              isRunning = true
            } catch {
              isRunning = false
            }
          }
          if (!isRunning) {
            console.log(`[ProcessSingleton] Removing stale lockfile ${file} -> ${target}`)
            fs.unlinkSync(fullPath)
          }
        } else if (stat.isSocket()) {
          console.log(`[ProcessSingleton] Removing stale socket ${file}`)
          fs.unlinkSync(fullPath)
        }
      } catch {
        // Ignore if file doesn't exist or stat fails
      }
    }
  } catch (err) {
    console.warn('[ProcessSingleton] Stale lock check skipped:', err)
  }
}

// Prevent GPU process crashes from tearing down the application
app.commandLine.appendSwitch('disable-gpu-process-crash-limit')
// Prevent unnecessary background renderer Mach port contention
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess')

function getPlatformClientHints(): { userAgent: string; secChPlatform: string } {
  if (process.platform === 'win32') {
    return {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      secChPlatform: '"Windows"'
    }
  }
  if (process.platform === 'linux') {
    return {
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      secChPlatform: '"Linux"'
    }
  }
  return {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    secChPlatform: '"macOS"'
  }
}

const PLATFORM_HINTS = getPlatformClientHints()
export const CHROME_USER_AGENT = PLATFORM_HINTS.userAgent

export const FIREFOX_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0'

app.userAgentFallback = CHROME_USER_AGENT

async function openSafeExternal(url: string): Promise<boolean> {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      await shell.openExternal(parsed.toString())
      return true
    }
  } catch (error) {
    console.error('Could not open external URL:', error)
  }
  return false
}

function pruneClipboardTempImages(): void {
  try {
    const imageDir = join(app.getPath('temp'), 'nexus-clipboard-images')
    if (!fs.existsSync(imageDir)) return
    const cutoff = Date.now() - 7 * 24 * 60 * 60_000
    const files = fs
      .readdirSync(imageDir)
      .map((name) => {
        const fullPath = join(imageDir, name)
        try {
          const stat = fs.statSync(fullPath)
          return stat.isFile() ? { fullPath, mtimeMs: stat.mtimeMs } : null
        } catch {
          return null
        }
      })
      .filter((item): item is { fullPath: string; mtimeMs: number } => item !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    for (let i = 0; i < files.length; i++) {
      if (i >= 50 || files[i].mtimeMs < cutoff) {
        try {
          fs.unlinkSync(files[i].fullPath)
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

cleanStaleSingletonLocks()
pruneClipboardTempImages()

let mainWindowRef: BrowserWindow | null = null
const hasSingleInstanceLock = app.requestSingleInstanceLock()

// Register custom protocol schemes for external OAuth redirects (e.g. nexus://oauth?token=...)
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('nexus', process.execPath, [join(__dirname, '../../')])
    app.setAsDefaultProtocolClient('ai-terminal', process.execPath, [join(__dirname, '../../')])
  }
} else {
  app.setAsDefaultProtocolClient('nexus')
  app.setAsDefaultProtocolClient('ai-terminal')
}

function handleProtocolUrl(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'nexus:' || parsed.protocol === 'ai-terminal:') {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        if (mainWindowRef.isMinimized()) mainWindowRef.restore()
        mainWindowRef.show()
        mainWindowRef.focus()
        mainWindowRef.webContents.send('oauth-protocol-opened', {
          url: rawUrl,
          path: parsed.pathname || parsed.hostname,
          searchParams: Object.fromEntries(parsed.searchParams.entries())
        })
      }
    }
  } catch (err) {
    console.error('Failed to parse protocol URL:', err)
  }
}

// macOS deep link event
app.on('open-url', (event, url) => {
  event.preventDefault()
  handleProtocolUrl(url)
})

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    // A second copy would write to the same account and workspace profile.
    // Keep one owner of that profile and bring its window back to the front.
    if (!mainWindowRef || mainWindowRef.isDestroyed()) {
      if (app.isReady()) createWindow()
      return
    }
    if (mainWindowRef.isMinimized()) mainWindowRef.restore()
    mainWindowRef.show()
    mainWindowRef.focus()

    // Windows / Linux protocol link check
    const deepLink = commandLine.find(
      (arg) => arg.startsWith('nexus://') || arg.startsWith('ai-terminal://')
    )
    if (deepLink) {
      handleProtocolUrl(deepLink)
    }
  })
}

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              {
                label: 'Force Quit & Kill All Subprocesses',
                accelerator: 'CommandOrControl+Alt+Q',
                click: (): void => {
                  handleEmergencyTeardown('Menu Force Quit')
                  app.exit(0)
                }
              },
              { role: 'quit' as const }
            ]
          }
        ]
      : [
          {
            label: 'File',
            submenu: [
              {
                label: 'Force Quit & Kill All Subprocesses',
                accelerator: 'CommandOrControl+Alt+Q',
                click: (): void => {
                  handleEmergencyTeardown('Menu Force Quit')
                  app.exit(0)
                }
              },
              { role: 'quit' as const }
            ]
          }
        ]),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'pasteAndMatchStyle' as const },
        { role: 'delete' as const },
        { role: 'selectAll' as const }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' as const },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const }
      ]
    },
    {
      label: 'Window',
      submenu: [
        {
          label: 'New Window',
          accelerator: 'CommandOrControl+Shift+N',
          click: (): void => {
            createWindow(nextWindowId())
          }
        },
        { role: 'minimize' as const },
        { role: 'zoom' as const },
        ...(isMac
          ? [
              { type: 'separator' as const },
              { role: 'front' as const },
              { type: 'separator' as const },
              { role: 'window' as const }
            ]
          : [{ role: 'close' as const }])
      ]
    }
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
}

let appTray: Tray | null = null

function setupSystemTray(): void {
  try {
    const iconPath = join(__dirname, '../../resources/icon.png')
    if (!fs.existsSync(iconPath)) return
    const image = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    appTray = new Tray(image)
    appTray.setToolTip('Nexus Workspace (Running in background)')

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open Nexus Workspace',
        click: (): void => {
          if (mainWindowRef && !mainWindowRef.isDestroyed()) {
            if (mainWindowRef.isMinimized()) mainWindowRef.restore()
            mainWindowRef.show()
            mainWindowRef.focus()
          } else {
            createWindow()
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Background Session Active',
        enabled: false
      },
      { type: 'separator' },
      {
        label: 'Quit Nexus Workspace',
        accelerator: 'CmdOrCtrl+Q',
        click: (): void => {
          terminalShutdownStarted = true
          app.quit()
        }
      }
    ])

    appTray.setContextMenu(contextMenu)
    appTray.on('click', () => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        if (mainWindowRef.isVisible()) {
          mainWindowRef.focus()
        } else {
          if (mainWindowRef.isMinimized()) mainWindowRef.restore()
          mainWindowRef.show()
          mainWindowRef.focus()
        }
      } else {
        createWindow()
      }
    })
  } catch (err) {
    console.warn('[Tray] Failed to initialize tray:', err)
  }
}

const configuredSessions = new WeakSet<Electron.Session>()

function setupSession(ses: Electron.Session): void {
  if (configuredSessions.has(ses)) return
  configuredSessions.add(ses)
  ses.setUserAgent(CHROME_USER_AGENT)
  // Electron grants every permission by default. Only the app's own window gets
  // camera, microphone, location, clipboard reads and the like; websites do not.
  const allowed = (contents: Electron.WebContents | null, permission: string): boolean =>
    isAppContents(contents) ||
    permission === 'clipboard-sanitized-write' ||
    permission === 'fullscreen'
  ses.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowed(contents, permission))
  )
  ses.setPermissionCheckHandler((contents, permission) => allowed(contents, permission))
  try {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders }
      headers['User-Agent'] = CHROME_USER_AGENT
      headers['Sec-CH-UA'] = '"Chromium";v="133", "Google Chrome";v="133", "Not?A_Brand";v="99"'
      headers['Sec-CH-UA-Mobile'] = '?0'
      headers['Sec-CH-UA-Platform'] = PLATFORM_HINTS.secChPlatform
      delete headers['Sec-CH-UA-Model']
      callback({ cancel: false, requestHeaders: headers })
    })
  } catch {
    /* session header hook already attached */
  }
}

const AUTH_POPUP_HOST_SUFFIXES = [
  'accounts.google.com',
  'accounts.youtube.com',
  'appleid.apple.com',
  'auth.openai.com',
  'chatgpt.com',
  'claude.ai',
  'anthropic.com',
  'auth0.com',
  'login.live.com',
  'login.microsoftonline.com',
  'github.com'
]

function isAllowedAuthPopupUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase()
  if (lower === 'about:blank') return true
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (host === 'github.com') {
      return parsed.pathname.startsWith('/login') || parsed.pathname.startsWith('/sessions')
    }
    return AUTH_POPUP_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    )
  } catch {
    return false
  }
}

function createWindow(windowId: string = MAIN_WINDOW): BrowserWindow {
  const isMain = windowId === MAIN_WINDOW
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    title: 'Nexus',
    backgroundColor: '#101218',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 16 }
        }
      : {}),
    width: 1200,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
      additionalArguments: [`--nexus-window=${windowId}`]
    }
  })
  if (isMain) mainWindowRef = mainWindow
  registerWindow(windowId, mainWindow, () => terminalShutdownStarted)

  let hasShown = false
  const showSafely = (): void => {
    if (hasShown || mainWindow.isDestroyed()) return
    hasShown = true
    mainWindow.show()
    mainWindow.focus()
    if (process.platform === 'darwin') {
      app.focus({ steal: true })
    }
  }

  // 1. Primary trigger: ready-to-show
  mainWindow.once('ready-to-show', () => {
    showSafely()
  })

  // 2. Secondary trigger: did-finish-load
  mainWindow.webContents.once('did-finish-load', () => {
    showSafely()
  })

  // 3. Fallback safety timer: ensures window ALWAYS shows within 1200ms
  const fallbackTimer = setTimeout(() => {
    showSafely()
  }, 1200)

  // Herdr-Style Background Persistence: closing the window detaches/hides instead of killing agents
  mainWindow.on('close', (event) => {
    if (isMain && !terminalShutdownStarted) {
      event.preventDefault()
      mainWindow.hide()
    }
  })

  mainWindow.once('closed', () => {
    clearTimeout(fallbackTimer)
    if (!isMain) return
    mainWindowRef = null
    void cleanupAllPty()
  })

  // WebContents Crash & Reload Protection with infinite-loop prevention
  const crashTimestamps: number[] = []
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[Renderer Process Gone] Reason: ${details.reason}, Code: ${details.exitCode}`)
    const now = Date.now()
    crashTimestamps.push(now)
    // Keep timestamps from the last 30 seconds
    const recentCrashes = crashTimestamps.filter((t) => now - t < 30_000)

    if (recentCrashes.length > 3) {
      console.error(
        '[Renderer Process Gone] Exceeded maximum reload attempts (3 crashes within 30s). Halting reload loop.'
      )
      return
    }

    if (details.reason !== 'clean-exit' && !mainWindow.isDestroyed()) {
      console.log('[Renderer Process Gone] Reloading page...')
      setTimeout(() => {
        if (!mainWindow.isDestroyed()) mainWindow.reload()
      }, 500)
    }
  })

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      console.error(
        `[Renderer Load Failed] Code: ${errorCode}, Desc: ${errorDescription}, URL: ${validatedURL}`
      )
    }
  )

  mainWindow.webContents.setWindowOpenHandler((details) => {
    void openSafeExternal(details.url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, destination) => {
    let allowed = destination === mainWindow.webContents.getURL()
    if (process.env['ELECTRON_RENDERER_URL']) {
      try {
        allowed =
          new URL(destination).origin === new URL(process.env['ELECTRON_RENDERER_URL']).origin
      } catch {
        allowed = false
      }
    }
    if (!allowed) {
      event.preventDefault()
      void openSafeExternal(destination)
    }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return
  nativeTheme.themeSource = 'dark'
  // Setup macOS Application Menu with standard Edit roles (undo, redo, cut, copy, paste, selectAll)
  setupApplicationMenu()
  setupSystemTray()

  // Set app user model id for windows
  electronApp.setAppUserModelId('com.lokknath.ai-terminal-app')

  setupSession(session.defaultSession)

  // Configure every created web-contents (webviews, OAuth popups, browser windows)
  app.on('web-contents-created', (_event, contents) => {
    contents.setUserAgent(CHROME_USER_AGENT)
    setupSession(contents.session)

    contents.on('will-attach-webview', (attachEvent, webPreferences, params) => {
      // Never allow untrusted webview tags to attach custom preloads or Node access.
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.nodeIntegrationInWorker = false
      webPreferences.nodeIntegrationInSubFrames = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      if (params.src) {
        try {
          const parsed = new URL(params.src)
          if (!['http:', 'https:', 'about:'].includes(parsed.protocol)) {
            attachEvent.preventDefault()
          }
        } catch {
          attachEvent.preventDefault()
        }
      }
    })

    // Universal right-click context menu (Cut, Copy, Paste, Select All)
    contents.on('context-menu', (_e, params) => {
      const menu = Menu.buildFromTemplate([
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const, enabled: params.editFlags.canCut },
        { role: 'copy' as const, enabled: params.editFlags.canCopy },
        { role: 'paste' as const, enabled: params.editFlags.canPaste },
        { role: 'pasteAndMatchStyle' as const, enabled: params.editFlags.canPaste },
        { type: 'separator' as const },
        { role: 'selectAll' as const, enabled: params.editFlags.canSelectAll }
      ])
      menu.popup()
    })

    // Handle webviews and popup child windows
    if (contents.getType() === 'webview' || contents.getType() === 'window') {
      contents.setWindowOpenHandler((details) => {
        const lower = details.url.toLowerCase()
        if (lower !== 'about:blank') {
          try {
            if (!['http:', 'https:'].includes(new URL(details.url).protocol)) {
              return { action: 'deny' }
            }
          } catch {
            return { action: 'deny' }
          }
        }

        if (isAllowedAuthPopupUrl(details.url)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 620,
              height: 760,
              show: true,
              autoHideMenuBar: true,
              title: 'Sign In - Nexus',
              webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                session: contents.session // Preserve cookies in the exact same account partition!
              }
            }
          }
        }

        void openSafeExternal(details.url)
        return { action: 'deny' }
      })
    }
  })

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))
  ipcMain.handle('open-external-url', (_e, url: unknown) =>
    typeof url === 'string' ? openSafeExternal(url) : false
  )

  // Clipboard IPC handlers for seamless token and image paste
  ipcMain.handle('read-clipboard-text', async () => {
    try {
      const text = await clipboard.readText()
      return typeof text === 'string' ? text : ''
    } catch {
      return ''
    }
  })
  ipcMain.handle('write-clipboard-text', (_e, text: string) => {
    if (typeof text === 'string') {
      try {
        clipboard.writeText(text)
        recordClip(text)
      } catch {
        // ignore
      }
    }
    return true
  })
  ipcMain.handle('read-clipboard-image', async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw = clipboard as any
      // 1. Try legacy/standard Electron synchronous readImage
      if (typeof raw.readImage === 'function') {
        const img = raw.readImage()
        if (img && !img.isEmpty()) {
          const imageDir = join(app.getPath('temp'), 'nexus-clipboard-images')
          fs.mkdirSync(imageDir, { recursive: true, mode: 0o700 })
          const filePath = join(imageDir, `clipboard_${Date.now()}.png`)
          fs.writeFileSync(filePath, img.toPNG(), { mode: 0o600 })
          return filePath
        }
      }
      // 2. Try async W3C ClipboardItem read API
      if (typeof clipboard.read === 'function') {
        const items = await clipboard.read()
        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith('image/'))
          if (imageType) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const blob: any = await item.getType(imageType)
            if (blob && typeof blob.arrayBuffer === 'function') {
              const arrayBuffer = await blob.arrayBuffer()
              const buffer = Buffer.from(arrayBuffer)
              if (buffer.length > 0) {
                const imageDir = join(app.getPath('temp'), 'nexus-clipboard-images')
                fs.mkdirSync(imageDir, { recursive: true, mode: 0o700 })
                const filePath = join(imageDir, `clipboard_${Date.now()}.png`)
                fs.writeFileSync(filePath, buffer, { mode: 0o600 })
                return filePath
              }
            }
          }
        }
      }
      return null
    } catch (err) {
      console.error('[Clipboard] Failed to read clipboard image:', err)
      return null
    }
  })
  ipcMain.handle('save-clipboard-image-buffer', (_e, buffer: Uint8Array) => {
    try {
      if (buffer && buffer.length > 0 && buffer.length <= 25 * 1024 * 1024) {
        const imageDir = join(app.getPath('temp'), 'nexus-clipboard-images')
        fs.mkdirSync(imageDir, { recursive: true, mode: 0o700 })
        const filePath = join(imageDir, `pasted_${Date.now()}.png`)
        fs.writeFileSync(filePath, Buffer.from(buffer), { mode: 0o600 })
        return filePath
      }
      return null
    } catch (err) {
      console.error('[Clipboard] Failed to save image buffer:', err)
      return null
    }
  })

  // Power save blocker IPC bindings

  ipcMain.handle('set-keep-awake', (_e, enable: boolean) => {
    return updatePowerSaveBlocker(Boolean(enable))
  })

  ipcMain.handle('get-keep-awake-status', () => {
    return powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)
  })

  // System suspend/resume events — notify renderer to reconnect terminals on wake (debounced to avoid duplicate fire on wake+unlock)
  let lastResumeTimestamp = 0
  const notifyResume = (): void => {
    resumeClipboardPolling()
    const now = Date.now()
    if (now - lastResumeTimestamp < 2500) return
    lastResumeTimestamp = now
    for (const window of getAppWindows()) window.webContents.send('system-resume')
  }
  const notifySuspend = (): void => {
    pauseClipboardPolling()
    for (const window of getAppWindows()) window.webContents.send('system-suspend')
  }
  powerMonitor.on('resume', notifyResume)
  powerMonitor.on('unlock-screen', notifyResume)
  powerMonitor.on('suspend', notifySuspend)
  powerMonitor.on('lock-screen', notifySuspend)


  // Native desktop notifications for blocked / completed agents
  ipcMain.handle(
    'send-desktop-notification',
    (event, { title, body, paneId }: { title: string; body: string; paneId?: string }) => {
      if (Notification.isSupported()) {
        const notif = new Notification({
          title: title || 'Nexus Workspace',
          body: body || '',
          silent: false
        })
        if (paneId) {
          notif.on('click', () => {
            // The window that raised the notification is the one holding the pane.
            const window = BrowserWindow.fromWebContents(event.sender)
            if (!window || window.isDestroyed()) return
            if (window.isMinimized()) window.restore()
            window.show()
            window.focus()
            window.webContents.send('notification-focus-terminal', paneId)
          })
        }
        notif.show()
        return true
      }
      return false
    }
  )

  const mainWindow = createWindow()
  initUserDataStore()
  initPtyManager()
  initAgentRegistry()
  initAccountManager()
  initFileManager(mainWindow)
  initApiClient()
  initDevToolsManager()
  initClipboardManager()
  initWindowManager((windowId) => {
    createWindow(windowId)
  })
  for (const windowId of savedWindowIds()) createWindow(windowId)

  // Graceful App Restart & Clean Quit IPC handlers
  ipcMain.handle('app-restart', () => {
    app.relaunch()
    app.exit(0)
  })
  ipcMain.handle('app-graceful-quit', () => {
    app.quit()
  })
  ipcMain.handle('app-force-quit', () => {
    handleEmergencyTeardown('app-force-quit IPC')
    app.exit(0)
  })

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    } else if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      if (mainWindowRef.isMinimized()) mainWindowRef.restore()
      mainWindowRef.show()
      mainWindowRef.focus()
    }
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', (event) => {
  event.preventDefault()
  if (terminalShutdownStarted) return
  terminalShutdownStarted = true
  // Browser webviews can cancel a second app.quit() through beforeunload.
  // Once PTYs have been retired, exit directly rather than leaving Nexus open.
  const fallback = setTimeout(() => {
    console.warn('Terminal shutdown exceeded six seconds; exiting Nexus.')
    removeSingletonLocksSync()
    app.exit(0)
  }, 6_000)
  // Let the renderer's short workspace and notes autosave timers finish before
  // a direct exit bypasses the normal window lifecycle.
  void Promise.all([
    cleanupAllPty().catch((error) => console.error('Terminal shutdown failed:', error)),
    new Promise<void>((resolve) => setTimeout(resolve, 450))
  ]).finally(() => {
    clearTimeout(fallback)
    removeSingletonLocksSync()
    app.exit(0)
  })
})

app.on('will-quit', () => {
  handleEmergencyTeardown('app.will-quit')
})
