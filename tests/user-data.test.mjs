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
