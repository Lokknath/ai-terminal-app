import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const repoRoot = path.resolve('.')

async function loadTsWithMocks(relPath, userDataDir, extraFooter = '') {
  const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-test-build-'))
  const absPath = path.join(repoRoot, relPath)
  const src = fs.readFileSync(absPath, 'utf8') + '\n' + extraFooter
  const outFile = path.join(tmpBuildDir, path.basename(relPath, '.ts') + '.cjs')

  const clearedPartitions = []
  const ipcHandlers = new Map()

  const mockPlugin = {
    name: 'mock-electron-test',
    setup(build) {
      build.onResolve({ filter: /^(electron|node-pty)$/ }, (args) => ({
        path: args.path,
        namespace: 'mock-ns'
      }))
      build.onLoad({ filter: /.*/, namespace: 'mock-ns' }, () => ({
        contents: `
          const fs = require('fs');
          const os = require('os');
          module.exports = {
            app: {
              getPath: (name) => {
                if (name === 'userData') return ${JSON.stringify(userDataDir)};
                if (name === 'home') return os.homedir();
                return os.tmpdir();
              },
              isPackaged: false
            },
            safeStorage: {
              isAsyncEncryptionAvailable: async () => false,
              isEncryptionAvailable: () => false
            },
            session: {
              fromPartition: (partition) => ({
                clearStorageData: async () => {
                  globalThis.__nexusClearedPartitions.push(partition);
                },
                cookies: { get: async () => [] }
              })
            },
            BrowserWindow: class {},
            dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
            ipcMain: {
              handle: (ch, fn) => globalThis.__nexusIpcHandlers.set(ch, fn),
              on: () => {}
            }
          };
        `,
        loader: 'js'
      }))
    }
  }

  globalThis.__nexusClearedPartitions = clearedPartitions
  globalThis.__nexusIpcHandlers = ipcHandlers

  await esbuild.build({
    stdin: { contents: src, resolveDir: path.dirname(absPath), loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: outFile,
    plugins: [mockPlugin]
  })

  const mod = require(outFile)
  return { mod, ipcHandlers, clearedPartitions, cleanup: () => fs.rmSync(tmpBuildDir, { recursive: true, force: true }) }
}

test('writeAtomicJson writes with 0600 permissions and readJsonSafe backs up corrupt JSON', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ud-1-'))
  const loaded = await loadTsWithMocks('src/main/user-data-store.ts', userDataDir)
  try {
    const { writeAtomicJson, readJsonSafe, readUserAppData, updateUserAppData } = loaded.mod
    const targetFile = path.join(userDataDir, 'sample.json')

    writeAtomicJson(targetFile, { ok: true })
    assert.equal(fs.statSync(targetFile).mode & 0o777, 0o600)
    assert.equal(
      fs.readdirSync(userDataDir).some((n) => n.includes('.tmp.')),
      false
    )

    fs.writeFileSync(targetFile, '{corrupt json', 'utf8')
    const recovered = readJsonSafe(targetFile, { backupOnCorrupt: true })
    assert.equal(recovered, null)
    assert.equal(fs.existsSync(targetFile), false)
    assert.equal(
      fs.readdirSync(userDataDir).some((n) => n.startsWith('sample.json.corrupt-')),
      true
    )

    await updateUserAppData({
      keepAwake: true,
      terminalFontSize: 12,
      notes: [{ id: 'n1', title: 'Test', content: 'Hello', updatedAt: 100 }],
      swarmHistory: ['git status']
    })
    const loadedData = readUserAppData()
    assert.equal(loadedData.keepAwake, true)
    assert.equal(loadedData.terminalFontSize, 12)
    assert.equal(loadedData.notes.length, 1)
    assert.deepEqual(loadedData.swarmHistory, ['git status'])
  } finally {
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('account-manager recovers corrupt ai-accounts.json, sanitizes imports, and cleans partition on delete', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ud-2-'))
  const loaded = await loadTsWithMocks('src/main/account-manager.ts', userDataDir)
  try {
    loaded.mod.initAccountManager()
    const accountsFile = path.join(userDataDir, 'ai-accounts.json')
    fs.writeFileSync(accountsFile, '{{{bad-json', 'utf8')

    const getAccounts = loaded.ipcHandlers.get('get-ai-accounts')
    const saveAccount = loaded.ipcHandlers.get('save-ai-account')
    const importAccounts = loaded.ipcHandlers.get('import-accounts')
    const exportAccounts = loaded.ipcHandlers.get('export-accounts')
    const deleteAccount = loaded.ipcHandlers.get('delete-ai-account')

    // Corrupt file should be backed up & default accounts seeded seamlessly
    const defaults = await getAccounts()
    assert.ok(defaults.length >= 3)
    assert.equal(fs.statSync(accountsFile).mode & 0o777, 0o600)
    assert.equal(
      fs.readdirSync(userDataDir).some((n) => n.startsWith('ai-accounts.json.corrupt-')),
      true
    )

    // Save account with encrypted envVars, export masked, then import keeping masked keys + rejecting bad URL
    await saveAccount(
      {},
      {
        id: 'acc-work',
        providerId: 'claude',
        name: 'Work Claude',
        url: 'https://claude.ai',
        partition: 'persist:work-claude',
        envVars: { ANTHROPIC_API_KEY: 'sk-ant-secret', CUSTOM_VAR: 'old' },
        createdAt: 1
      }
    )

    const exportedRaw = await exportAccounts()
    assert.equal(exportedRaw.includes('sk-ant-secret'), false)

    const importRes = await importAccounts(
      {},
      JSON.stringify([
        {
          id: 'acc-work',
          providerId: 'claude',
          name: 'Work Claude',
          url: 'javascript:alert(1)',
          partition: 'persist_weird partition!',
          envVars: { ANTHROPIC_API_KEY: '••••••••', CUSTOM_VAR: 'updated' }
        }
      ])
    )
    assert.equal(importRes.success, true)
    const afterImport = (await getAccounts()).find((a) => a.id === 'acc-work')
    assert.equal(afterImport.url, 'https://claude.ai')
    assert.match(afterImport.partition, /^persist:[a-zA-Z0-9_-]+$/)
    assert.equal(afterImport.envVars.ANTHROPIC_API_KEY, 'sk-ant-secret')
    assert.equal(afterImport.envVars.CUSTOM_VAR, 'updated')

    // Delete cleans partition storage
    await deleteAccount({}, 'acc-work')
    assert.ok(loaded.clearedPartitions.includes(afterImport.partition))
  } finally {
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('get-cli-account-auth distinguishes unauthenticated jetski_state.pbtxt from authenticated agy profiles and detects emails', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-agy-auth-'))
  const loaded = await loadTsWithMocks('src/main/account-manager.ts', userDataDir)
  try {
    loaded.mod.initAccountManager()
    const getCliAuth = loaded.ipcHandlers.get('get-cli-account-auth')

    const profA = path.join(userDataDir, 'prof-a')
    const profB = path.join(userDataDir, 'prof-b')
    const cliA = path.join(profA, '.gemini', 'antigravity-cli')
    const cliB = path.join(profB, '.gemini', 'antigravity-cli')
    fs.mkdirSync(path.join(cliA, 'log'), { recursive: true })
    fs.mkdirSync(path.join(cliB, 'log'), { recursive: true })

    // Unauthenticated profile that only has jetski_state.pbtxt must NOT report logged in
    fs.writeFileSync(path.join(cliA, 'jetski_state.pbtxt'), 'state', 'utf8')
    const unauthed = await getCliAuth({}, {
      id: 'gemini-a',
      providerId: 'gemini',
      name: 'Gemini A',
      url: 'https://gemini.google.com',
      partition: 'persist:account-a',
      cliConfigDir: profA,
      googleEmail: 'stale-web@example.com',
      createdAt: 1
    })
    assert.equal(unauthed.loggedIn, false)

    // Authenticated profiles with token files report their respective CLI log emails
    fs.writeFileSync(path.join(cliA, 'antigravity-oauth-token'), 'tok-a', 'utf8')
    fs.writeFileSync(
      path.join(cliA, 'log', 'cli-20261128_190000.log'),
      'I1128 19:00:00.000 1 server_oauth.go:226] OAuth: authenticated successfully as first@example.com\n',
      'utf8'
    )
    fs.writeFileSync(path.join(cliB, 'antigravity-oauth-token'), 'tok-b', 'utf8')
    fs.writeFileSync(
      path.join(cliB, 'log', 'cli-20261128_190500.log'),
      'I1128 19:05:00.000 1 server_oauth.go:221] applyAuthResult: email=second@example.com, authMethod=consumer, quotaProject=\n',
      'utf8'
    )

    const authA = await getCliAuth({}, {
      id: 'gemini-a',
      providerId: 'gemini',
      name: 'Gemini A',
      url: 'https://gemini.google.com',
      partition: 'persist:account-a',
      cliConfigDir: profA,
      createdAt: 1
    })
    const authB = await getCliAuth({}, {
      id: 'gemini-b',
      providerId: 'gemini',
      name: 'Gemini B',
      url: 'https://gemini.google.com',
      partition: 'persist:account-b',
      cliConfigDir: profB,
      createdAt: 1
    })
    assert.equal(authA.loggedIn, true)
    assert.equal(authA.email, 'first@example.com')
    assert.equal(authA.authMethod, 'agy-cli')
    assert.equal(authB.loggedIn, true)
    assert.equal(authB.email, 'second@example.com')
    assert.equal(authB.authMethod, 'agy-cli')
  } finally {
    loaded.cleanup()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})
