import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
const distDir = path.join(rootDir, 'dist')
const targetApp = '/Applications/ai-terminal-app.app'
const stagingApp = '/Applications/.ai-terminal-app.app.staging'
const backupApp = '/Applications/.ai-terminal-app.app.backup'
const userAppsCopy = path.join(process.env.HOME || '', 'Applications', 'ai-terminal-app.app')
const entitlementsPath = path.join(rootDir, 'build', 'entitlements.mac.plist')
const lsregisterBin =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

function run(cmd, args, options = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`)
  execFileSync(cmd, args, { cwd: rootDir, stdio: 'inherit', ...options })
}

function getRunningAppPids() {
  const res = spawnSync(
    'pgrep',
    ['-f', 'ai-terminal-app.app/Contents/MacOS/ai-terminal-app'],
    { encoding: 'utf8' }
  )
  if (res.status !== 0 || !res.stdout) return []
  return res.stdout
    .split(/\r?\n/)
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 1)
}

async function stopRunningInstances() {
  let pids = getRunningAppPids()
  if (pids.length === 0) return

  console.log(`Stopping running ai-terminal-app instance(s): ${pids.join(', ')}`)
  if (fs.existsSync(targetApp)) {
    // Asking by exact .app path avoids LaunchServices "Where is..." prompts.
    spawnSync('osascript', ['-e', `tell application "${targetApp}" to quit`], {
      stdio: 'ignore'
    })
  }

  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    pids = getRunningAppPids()
    if (pids.length === 0) return
    await new Promise((r) => setTimeout(r, 200))
  }

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      /* already exited */
    }
  }
  await new Promise((r) => setTimeout(r, 500))

  for (const pid of getRunningAppPids()) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already exited */
    }
  }
}

function findBuiltAppBundle() {
  const candidates =
    process.arch === 'arm64'
      ? [
          path.join(distDir, 'mac-arm64', 'ai-terminal-app.app'),
          path.join(distDir, 'mac-universal', 'ai-terminal-app.app'),
          path.join(distDir, 'mac', 'ai-terminal-app.app')
        ]
      : [
          path.join(distDir, 'mac', 'ai-terminal-app.app'),
          path.join(distDir, 'mac-universal', 'ai-terminal-app.app'),
          path.join(distDir, 'mac-arm64', 'ai-terminal-app.app')
        ]
  return candidates.find((p) => fs.existsSync(p)) || null
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('scripts/build-mac.mjs only runs on macOS.')
  }

  for (const dir of [
    path.join(distDir, 'mac-arm64'),
    path.join(distDir, 'mac'),
    path.join(distDir, 'mac-universal'),
    stagingApp,
    backupApp
  ]) {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  run('npm', ['run', 'build'])
  run('npx', ['electron-builder', '--mac', '--dir'])

  const builtApp = findBuiltAppBundle()
  if (!builtApp) {
    throw new Error(`Could not locate built .app bundle under ${distDir}`)
  }

  spawnSync('xattr', ['-cr', builtApp], { stdio: 'ignore' })
  run('codesign', [
    '--force',
    '--deep',
    '--sign',
    '-',
    '--entitlements',
    entitlementsPath,
    builtApp
  ])
  run('codesign', ['--verify', '--deep', '--strict', builtApp])

  await stopRunningInstances()

  run('ditto', [builtApp, stagingApp])
  spawnSync('xattr', ['-cr', stagingApp], { stdio: 'ignore' })
  run('codesign', ['--verify', '--deep', '--strict', stagingApp])

  const hadPrevious = fs.existsSync(targetApp)
  if (hadPrevious) {
    fs.renameSync(targetApp, backupApp)
  }

  try {
    fs.renameSync(stagingApp, targetApp)
  } catch (err) {
    if (hadPrevious && fs.existsSync(backupApp) && !fs.existsSync(targetApp)) {
      fs.renameSync(backupApp, targetApp)
    }
    throw err
  }

  fs.rmSync(backupApp, { recursive: true, force: true })
  if (userAppsCopy && fs.existsSync(userAppsCopy)) {
    fs.rmSync(userAppsCopy, { recursive: true, force: true })
  }
  fs.rmSync(path.dirname(builtApp), { recursive: true, force: true })

  if (fs.existsSync(lsregisterBin)) {
    spawnSync(lsregisterBin, ['-f', targetApp], { stdio: 'ignore' })
  }

  console.log(`Deployed and verified: ${targetApp} (${process.arch})`)
}

main().catch((err) => {
  console.error('[build-mac] Failed:', err)
  process.exit(1)
})
