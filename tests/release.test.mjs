import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))

/** Bundle a main/preload module with a fake electron whose keychain can be locked. */
async function load(relPath, fake) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rel-'))
  const outfile = path.join(outDir, 'mod.cjs')
  globalThis.__fake = fake
  await esbuild.build({
    entryPoints: [path.resolve(relPath)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    plugins: [
      {
        name: 'mock-electron',
        setup(build) {
          build.onResolve({ filter: /^(electron|node-pty)$/ }, (a) => ({
            path: a.path,
            namespace: 'mock'
          }))
          build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            loader: 'js',
            contents: 'module.exports = globalThis.__fake'
          }))
        }
      }
    ]
  })
  return require(outfile)
}

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rel-d-')))

const touch = (file, text = 'secret') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

function keychain(dir) {
  const state = { locked: false }
  return {
    state,
    app: { getPath: () => dir },
    ipcMain: { handle: () => {}, on: () => {} },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(Buffer.from(s).map((b) => b ^ 0x5a)),
      decryptString: (buf) => {
        if (state.locked) throw new Error('keychain locked')
        return Buffer.from(buf.map((b) => b ^ 0x5a)).toString()
      }
    }
  }
}

test('removing credentials keeps history and never follows links out', async () => {
  const sec = await load('src/main/security.ts', {})
  const home = tmp()
  const main = path.join(home, '.claude')
  const extra = path.join(home, '.claude-work')
  touch(path.join(main, '.credentials.json'))
  touch(path.join(main, 'gemini', 'antigravity-oauth-token'))
  touch(path.join(extra, '.credentials.json'))
  touch(path.join(extra, '.claude.json'))
  touch(path.join(extra, 'history.jsonl'))
  fs.symlinkSync(path.join(main, 'gemini'), path.join(extra, 'antigravity-cli'))

  sec.removeProfileCredentials(extra, home, [main])

  assert.equal(fs.existsSync(path.join(extra, '.credentials.json')), false)
  assert.equal(fs.existsSync(path.join(extra, '.claude.json')), false)
  assert.equal(fs.existsSync(path.join(extra, 'history.jsonl')), true)
  assert.equal(fs.existsSync(path.join(main, 'gemini', 'antigravity-oauth-token')), true)
  assert.equal(fs.existsSync(path.join(main, '.credentials.json')), true)
})

test('credentials are left alone for home, shared, custom and linked folders', async () => {
  const sec = await load('src/main/security.ts', {})
  const home = tmp()
  const main = path.join(home, '.codex')
  const shared = path.join(home, '.codex-shared')
  const custom = path.join(home, 'projects', 'cli')
  const linked = path.join(home, '.codex-linked')
  for (const dir of [main, shared, custom]) touch(path.join(dir, 'auth.json'))
  fs.symlinkSync(main, linked)

  sec.removeProfileCredentials(main, home, [])
  sec.removeProfileCredentials(shared, home, [shared])
  sec.removeProfileCredentials(custom, home, [])
  sec.removeProfileCredentials(linked, home, [])

  for (const dir of [main, shared, custom]) {
    assert.equal(fs.existsSync(path.join(dir, 'auth.json')), true, dir)
  }
})

test('API secrets are encrypted on disk and survive a locked keychain', async () => {
  const dir = tmp()
  const fake = keychain(dir)
  const store = await load('src/main/user-data-store.ts', fake)
  const file = path.join(dir, 'app-data.json')

  await store.updateUserAppData(
    {
      apiEnv: [{ id: 'e1', key: 'TOKEN', value: 'sk-live-123', enabled: true }],
      apiSaved: [
        {
          id: '1',
          name: 'n',
          method: 'GET',
          url: 'https://x.test',
          headers: 'Authorization: Bearer abc.def',
          body: ''
        }
      ]
    },
    file
  )
  const raw = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(raw, /sk-live-123|abc\.def/)
  assert.equal(store.readUserAppData(file).apiEnv[0].value, 'sk-live-123')

  fake.state.locked = true
  assert.equal(store.readUserAppData(file).apiLocked, true)
  await store.updateUserAppData({ apiSaved: [], terminalFontSize: 14 }, file)
  fake.state.locked = false
  assert.equal(store.readUserAppData(file).apiSaved.length, 1)
  assert.equal(store.readUserAppData(file).terminalFontSize, 14)
})

test('the renderer bridge only carries known terminal channels', async () => {
  const sent = []
  const exposed = {}
  const previous = process.contextIsolated
  process.contextIsolated = true
  try {
    await load('src/preload/index.ts', {
      contextBridge: { exposeInMainWorld: (k, v) => (exposed[k] = v) },
      ipcRenderer: {
        send: (...a) => sent.push(a),
        on: () => {},
        once: () => {},
        invoke: async () => {},
        removeListener: () => {},
        removeAllListeners: () => {}
      }
    })
  } finally {
    process.contextIsolated = previous
  }
  const bridge = exposed.electron.ipcRenderer
  bridge.send('pty-write', 'a', 'ls')
  assert.throws(() => bridge.send('delete-ai-account', 'x'))
  assert.throws(() => bridge.on('accounts-changed', () => {}))
  assert.equal(bridge.invoke, undefined)
  assert.equal(exposed.electron.process, undefined)
  assert.deepEqual(sent, [['pty-write', 'a', 'ls']])
})

test('deleting an account removes its sign-in files and MCP config is not shared', async () => {
  const home = tmp()
  const data = tmp()
  const previousHome = process.env.HOME
  process.env.HOME = home
  try {
    const handlers = new Map()
    const manager = await load('src/main/account-manager.ts', {
      app: { getPath: (name) => (name === 'userData' ? data : home) },
      ipcMain: { handle: (c, f) => handlers.set(c, f), on: () => {} },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => false,
        isEncryptionAvailable: () => false
      },
      session: { fromPartition: () => ({ clearStorageData: async () => {} }) },
      BrowserWindow: class {}
    })
    const profile = path.join(home, '.claude-work')
    touch(path.join(profile, '.credentials.json'))
    fs.writeFileSync(
      path.join(data, 'ai-accounts.json'),
      JSON.stringify([
        {
          id: 'work',
          providerId: 'claude',
          name: 'work',
          url: 'https://claude.ai',
          partition: 'persist:work',
          cliConfigDir: '~/.claude-work',
          createdAt: 1
        }
      ])
    )
    manager.initAccountManager()
    await handlers.get('delete-ai-account')({}, 'work')
    assert.equal(fs.existsSync(path.join(profile, '.credentials.json')), false)

    const pty = await load('src/main/pty-manager.ts', {
      app: { getPath: () => home },
      ipcMain: { handle: () => {}, on: () => {} },
      BrowserWindow: class {}
    })
    const other = path.join(home, '.claude-other')
    touch(path.join(home, '.claude', 'mcp.json'))
    touch(path.join(home, '.claude', 'CLAUDE.md'))
    fs.mkdirSync(other)
    fs.symlinkSync(path.join(home, '.claude', 'mcp.json'), path.join(other, 'mcp.json'))
    pty.linkSharedProviderAssets('claude', other)
    assert.equal(fs.existsSync(path.join(other, 'mcp.json')), false)
    assert.equal(fs.existsSync(path.join(other, 'CLAUDE.md')), true)
    assert.equal(fs.existsSync(path.join(home, '.claude', 'mcp.json')), true)
  } finally {
    process.env.HOME = previousHome
  }
})
