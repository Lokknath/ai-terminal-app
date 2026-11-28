import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const repoRoot = path.resolve('.')

async function bundleTs(relPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ui-fn-'))
  const absPath = path.join(repoRoot, relPath)
  const outFile = path.join(tmpDir, path.basename(relPath, '.ts') + '.cjs')
  await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: outFile,
    external: ['electron']
  })
  const mod = require(outFile)
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) }
}

test('curl-converter parses multiline cURL and generates cURL/Axios/Fetch snippets', async () => {
  const loaded = await bundleTs('src/renderer/src/utils/curl-converter.ts')
  try {
    const { parseCurlCommand, axiosToCurl, curlToAxios, curlToFetch } = loaded.mod
    const parsed = parseCurlCommand(
      `curl -X POST 'https://api.example.com/v1/items' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"name":"nexus"}'`
    )
    assert.equal(parsed.method, 'POST')
    assert.equal(parsed.url, 'https://api.example.com/v1/items')
    assert.equal(parsed.headers['Content-Type'], 'application/json')
    assert.equal(parsed.body, '{"name":"nexus"}')

    assert.match(axiosToCurl(parsed), /https:\/\/api\.example\.com\/v1\/items/)
    assert.match(curlToAxios(parsed), /await axios\(\{/)
    assert.match(curlToFetch(parsed), /fetch\('https:\/\/api\.example\.com\/v1\/items'/)
  } finally {
    loaded.cleanup()
  }
})

test('agent-state-detector identifies waiting, working, error, and ANSI prompts accurately', async () => {
  const loaded = await bundleTs('src/renderer/src/utils/agent-state-detector.ts')
  try {
    const { detectAgentState, getSuggestedAutoInput } = loaded.mod
    const waitRes = detectAgentState('\u001b[33mAllow tool edit src/App.tsx? [Y/n]\u001b[0m', 'working')
    assert.equal(waitRes.status, 'waiting')
    assert.equal(getSuggestedAutoInput(waitRes.promptQuestion).key, 'y\r')

    const enterRes = detectAgentState('Press Enter to continue...', 'working')
    assert.equal(enterRes.status, 'waiting')
    assert.equal(getSuggestedAutoInput(enterRes.promptQuestion).key, '\r')

    assert.equal(detectAgentState('Analyzing codebase...', 'idle').status, 'working')
    assert.equal(detectAgentState('429 Too Many Requests', 'working').status, 'error')
  } finally {
    loaded.cleanup()
  }
})

test('usage-limits parses Codex JSONL rollouts while ignoring malformed lines', async () => {
  const loaded = await bundleTs('src/main/usage-limits.ts')
  const tmpCodex = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-codex-usage-'))
  try {
    const sessDir = path.join(tmpCodex, 'sessions', '2026')
    fs.mkdirSync(sessDir, { recursive: true })
    const rollout = path.join(sessDir, 'rollout-001.jsonl')
    const nowIso = new Date().toISOString()
    fs.writeFileSync(
      rollout,
      [
        '{"broken json line',
        JSON.stringify({
          timestamp: nowIso,
          payload: {
            type: 'token_count',
            rate_limits: {
              limit_id: 'codex',
              primary: { used_percent: 42, window_minutes: 300, resets_in_seconds: 1800 },
              secondary: { used_percent: 15, window_minutes: 10080, resets_in_seconds: 86400 }
            }
          }
        })
      ].join('\n'),
      'utf8'
    )

    const usage = await loaded.mod.readCodexUsage(tmpCodex)
    assert.ok(usage)
    assert.equal(usage.source, 'local-codex')
    assert.equal(usage.windows.length, 2)
    assert.equal(usage.windows[0].usedPercent, 42)
  } finally {
    loaded.cleanup()
    fs.rmSync(tmpCodex, { recursive: true, force: true })
  }
})
