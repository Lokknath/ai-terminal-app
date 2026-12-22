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

test('api-client handles gzip, redirect chain, followRedirects=false, and cross-origin auth stripping', async () => {
  const http = await import('node:http')
  const zlib = await import('node:zlib')
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-api-ud-'))
  const loaded = await loadTs('src/main/api-client.ts', userDataDir)

  let seenAuthOnTarget = null
  const targetServer = http.createServer((req, res) => {
    if (req.url === '/target') {
      seenAuthOnTarget = req.headers.authorization || req.headers['x-api-key'] || null
      const payload = zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true, method: req.method })))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
      res.end(payload)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve))
  const targetPort = targetServer.address().port

  const redirectServer = http.createServer((req, res) => {
    if (req.url === '/bounce') {
      res.writeHead(302, { Location: `http://localhost:${targetPort}/target` })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'image/png' })
    res.end(Buffer.from([137, 80, 78, 71]))
  })
  await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve))
  const redirectPort = redirectServer.address().port

  try {
    loaded.mod.initApiClient()
    const sendApi = loaded.handlers.get('api-send-request')
    const fakeEvent = { sender: { id: 1, once: () => {}, off: () => {} } }

    // 1. followRedirects: true strips Authorization/X-API-Key across origins and decompresses gzip
    const resFollowed = await sendApi(fakeEvent, {
      id: 'req-1',
      method: 'GET',
      url: `http://127.0.0.1:${redirectPort}/bounce`,
      headers: { Authorization: 'Bearer secret', 'X-API-Key': 'k-secret' },
      followRedirects: true
    })
    assert.equal(resFollowed.status, 200)
    assert.equal(seenAuthOnTarget, null)
    assert.equal(resFollowed.redirectChain.length, 1)
    assert.equal(JSON.parse(resFollowed.body).ok, true)

    // 2. followRedirects: false returns 302 directly without following
    const resNoFollow = await sendApi(fakeEvent, {
      id: 'req-2',
      method: 'GET',
      url: `http://127.0.0.1:${redirectPort}/bounce`,
      headers: {},
      followRedirects: false
    })
    assert.equal(resNoFollow.status, 302)
    assert.equal(resNoFollow.redirectChain, undefined)

    // 3. Binary image returns binaryPreviewDataUrl
    const resImg = await sendApi(fakeEvent, {
      id: 'req-3',
      method: 'GET',
      url: `http://127.0.0.1:${redirectPort}/img.png`,
      headers: {}
    })
    assert.equal(resImg.status, 200)
    assert.match(resImg.binaryPreviewDataUrl, /^data:image\/png;base64,/)
  } finally {
    targetServer.close()
    redirectServer.close()
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})
