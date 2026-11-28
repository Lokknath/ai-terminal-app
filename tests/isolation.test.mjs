import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const repoRoot = path.resolve('.')

async function loadTsModule(relPath, fakeHome, extraFooter = '') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-iso-'))
  const absPath = path.join(repoRoot, relPath)
  const outFile = path.join(tmpDir, path.basename(relPath, '.ts') + '.cjs')
  await esbuild.build({
    stdin: {
      contents: fs.readFileSync(absPath, 'utf8') + '\n' + extraFooter,
      resolveDir: path.dirname(absPath),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: outFile,
    plugins: [
      {
        name: 'mock-electron-pty',
        setup(build) {
          build.onResolve({ filter: /^(electron|node-pty)$/ }, (args) => ({
            path: args.path,
            namespace: 'mock-ns'
          }))
          build.onLoad({ filter: /.*/, namespace: 'mock-ns' }, () => ({
            contents: `
              module.exports = {
                app: { getPath: () => ${JSON.stringify(fakeHome)}, isPackaged: false },
                BrowserWindow: class {},
                ipcMain: { handle: () => {}, on: () => {} },
                spawn: () => ({ onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} })
              };
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })
  const mod = require(outFile)
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) }
}

test('getAccountEnv isolates all providers and sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE', async () => {
  const loaded = await loadTsModule('src/renderer/src/types.ts', os.homedir())
  try {
    const { getAccountEnv } = loaded.mod
    assert.equal(
      getAccountEnv({
        id: 'claude-work',
        providerId: 'claude',
        name: 'Claude Work',
        partition: 'persist:account-claude-work',
        cliConfigDir: '~/.claude-work',
        createdAt: 1
      }).CLAUDE_CONFIG_DIR,
      '~/.claude-work'
    )
    assert.equal(
      getAccountEnv({
        id: 'codex-work',
        providerId: 'chatgpt',
        name: 'Codex Work',
        partition: 'persist:account-codex-work',
        cliConfigDir: '~/.codex-work',
        createdAt: 1
      }).CODEX_HOME,
      '~/.codex-work'
    )
    const gem = getAccountEnv({
      id: 'gemini-2',
      providerId: 'gemini',
      name: 'Gemini Two',
      partition: 'persist:account-gemini-2',
      cliConfigDir: '~/.gemini-2',
      createdAt: 1
    })
    assert.equal(gem.GEMINI_DIR, '~/.gemini-2')
    assert.equal(gem.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
    assert.deepEqual(getAccountEnv(undefined), {})
  } finally {
    loaded.cleanup()
  }
})

test('linkSharedProviderAssets strips cli_auth_credentials_store and ZDOTDIR keeps profile shim precedence', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-pty-iso-'))
  const fakeHome = path.join(tmpRoot, 'home')
  fs.mkdirSync(path.join(fakeHome, '.codex', 'skills'), { recursive: true })
  fs.writeFileSync(
    path.join(fakeHome, '.codex', 'config.toml'),
    'model = "gpt-5.4"\ncli_auth_credentials_store = "keychain"\n',
    'utf8'
  )

  const profileA = path.join(fakeHome, '.codex-a')
  const profileB = path.join(fakeHome, '.codex-b')
  fs.mkdirSync(profileB, { recursive: true })
  fs.symlinkSync(path.join(fakeHome, '.codex', 'config.toml'), path.join(profileB, 'config.toml'))

  const origHome = process.env.HOME
  process.env.HOME = fakeHome
  const loaded = await loadTsModule(
    'src/main/pty-manager.ts',
    fakeHome,
    'export { setupZshShimWrapper };'
  )
  try {
    loaded.mod.linkSharedProviderAssets('chatgpt', profileA)
    loaded.mod.linkSharedProviderAssets('chatgpt', profileB)

    for (const prof of [profileA, profileB]) {
      const cfg = path.join(prof, 'config.toml')
      assert.equal(fs.lstatSync(cfg).isSymbolicLink(), false)
      assert.equal(/cli_auth_credentials_store\s*=/.test(fs.readFileSync(cfg, 'utf8')), false)
    }

    if (process.platform === 'darwin') {
      const fakeLocalBin = path.join(fakeHome, '.local', 'bin')
      fs.mkdirSync(fakeLocalBin, { recursive: true })
      fs.writeFileSync(path.join(fakeLocalBin, 'agy'), '#!/bin/sh\necho GLOBAL_AGY\n', {
        mode: 0o755
      })
      // Simulate real user ~/.zprofile & ~/.zshrc overriding PATH after launch
      fs.writeFileSync(
        path.join(fakeHome, '.zprofile'),
        `export PATH="${fakeLocalBin}:/usr/local/bin:$PATH"\n`,
        'utf8'
      )
      fs.writeFileSync(
        path.join(fakeHome, '.zshrc'),
        `export PATH="${fakeLocalBin}:/opt/homebrew/bin:$PATH"\n`,
        'utf8'
      )

      const shimDir = path.join(profileA, 'bin')
      fs.mkdirSync(shimDir, { recursive: true })
      const shimAgy = path.join(shimDir, 'agy')
      fs.writeFileSync(shimAgy, '#!/bin/sh\necho SHIM\n', { mode: 0o755 })
      const zdotDir = loaded.mod.setupZshShimWrapper(profileA, shimDir)
      assert.ok(zdotDir)

      const resProfile = spawnSync('/bin/zsh', ['-l', '-i', '-c', 'which agy'], {
        env: {
          PATH: `${shimDir}:/usr/bin:/bin`,
          HOME: fakeHome,
          ZDOTDIR: zdotDir,
          NEXUS_AGY_BIN_DIR: shimDir
        },
        encoding: 'utf8',
        timeout: 8000
      })
      assert.equal(resProfile.status, 0, resProfile.stderr)
      assert.equal(resProfile.stdout.trim().split(/\r?\n/).pop(), shimAgy)

      const resSystem = spawnSync('/bin/zsh', ['-l', '-i', '-c', 'which agy'], {
        env: {
          PATH: '/usr/bin:/bin',
          HOME: fakeHome
        },
        encoding: 'utf8',
        timeout: 8000
      })
      assert.equal(resSystem.status, 0, resSystem.stderr)
      assert.equal(
        resSystem.stdout.trim().split(/\r?\n/).pop(),
        path.join(fakeLocalBin, 'agy')
      )
    }
  } finally {
    process.env.HOME = origHome
    loaded.cleanup()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
