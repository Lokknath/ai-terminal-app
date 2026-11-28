import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const repoRoot = path.resolve('.')

async function loadTs(relPath, userDataDir) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sec-'))
  const absPath = path.join(repoRoot, relPath)
  const outFile = path.join(tmpDir, path.basename(relPath, '.ts') + '.cjs')
  const handlers = new Map()

  await esbuild.build({
    stdin: { contents: fs.readFileSync(absPath, 'utf8'), resolveDir: path.dirname(absPath), loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: outFile,
    plugins: [
      {
        name: 'mock-electron',
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock-e' }))
          build.onLoad({ filter: /.*/, namespace: 'mock-e' }, () => ({
            contents: `
              module.exports = {
                app: { getPath: () => ${JSON.stringify(userDataDir)} },
                BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => null },
                dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
                ipcMain: { handle: (c, f) => globalThis.__nexusSecHandlers.set(c, f), on: () => {} }
              };
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })
  globalThis.__nexusSecHandlers = handlers
  const mod = require(outFile)
  return { mod, handlers, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) }
}

test('dev-tools-manager rejects invalid, non-integer, and self PIDs', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sec-ud-'))
  const loaded = await loadTs('src/main/dev-tools-manager.ts', userDataDir)
  try {
    const { isValidTargetPid } = loaded.mod
    assert.equal(isValidTargetPid(0), false)
    assert.equal(isValidTargetPid(1), false)
    assert.equal(isValidTargetPid(-42), false)
    assert.equal(isValidTargetPid(1.5), false)
    assert.equal(isValidTargetPid(NaN), false)
    assert.equal(isValidTargetPid(Infinity), false)
    assert.equal(isValidTargetPid(process.pid), false)
    assert.equal(isValidTargetPid(process.ppid), false)
    assert.equal(isValidTargetPid(999999), true)
  } finally {
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('file-manager blocks accountId path traversal and keeps handoffs inside userData', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-fm-ud-'))
  const testRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-fm-cwd-'))
  const loaded = await loadTs('src/main/file-manager.ts', userDataDir)
  try {
    loaded.mod.initFileManager()
    const generateHandoff = loaded.handlers.get('generate-handoff-state')
    const res = await generateHandoff({}, testRepoDir, 'Test', 'Check safety', '../../escape/attempt')
    assert.equal(res.success, true)
    assert.ok(res.handoffPath.startsWith(path.join(userDataDir, 'accounts')))
    // Ensure git working directory was NOT polluted with .handoff.md
    assert.equal(fs.existsSync(path.join(testRepoDir, '.handoff.md')), false)
    assert.equal(fs.existsSync(path.join(testRepoDir, '.nexus')), false)
  } finally {
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
    fs.rmSync(testRepoDir, { recursive: true, force: true })
  }
})

test('Main security guards and clean public source checks pass', () => {
  const mainIndex = fs.readFileSync(path.join(repoRoot, 'src/main/index.ts'), 'utf8')
  assert.equal(mainIndex.includes('ensureKeychainCompatibility'), false)
  assert.equal(mainIndex.includes('AutomationControlled'), false)
  assert.match(mainIndex, /will-attach-webview/)
  assert.match(mainIndex, /delete webPreferences\.preload/)
  assert.match(mainIndex, /isAllowedAuthPopupUrl/)

  const apiWorkspace = fs.readFileSync(
    path.join(repoRoot, 'src/renderer/src/components/ApiWorkspace.tsx'),
    'utf8'
  )
  assert.equal(apiWorkspace.includes('easemytrip'), false)
  assert.equal(apiWorkspace.includes('etmsid='), false)

  const commandPalette = fs.readFileSync(
    path.join(repoRoot, 'src/renderer/src/components/CommandPalette.tsx'),
    'utf8'
  )
  assert.equal(commandPalette.includes('window.prompt('), false)
})
