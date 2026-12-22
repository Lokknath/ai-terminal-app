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

test('curl-converter parses multiline cURL, Chrome $ quoting, -G params, and Axios/fetch snippets', async () => {
  const loaded = await bundleTs('src/renderer/src/utils/curl-converter.ts')
  try {
    const { parseCurlCommand, parseApiImport, axiosToCurl, curlToAxios, curlToFetch } = loaded.mod
    const parsed = parseCurlCommand(
      `curl -X POST 'https://api.example.com/v1/items' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"name":"nexus"}'`
    )
    assert.equal(parsed.method, 'POST')
    assert.equal(parsed.url, 'https://api.example.com/v1/items')
    assert.equal(parsed.headers['Content-Type'], 'application/json')
    assert.equal(parsed.body, '{"name":"nexus"}')

    assert.match(axiosToCurl(parsed), /https:\/\/api\.example\.com\/v1\/items/)
    assert.match(curlToAxios(parsed), /await axios\(\{/)
    assert.match(curlToFetch(parsed), /fetch\("https:\/\/api\.example\.com\/v1\/items"/)

    // Chrome DevTools $'...' ANSI-C quoting & -G query mode
    const chromeCurl = parseCurlCommand(
      `curl 'https://api.example.com/v1/echo' --data-raw $'{\\n  "msg": "it\\'s ok"\\n}'`
    )
    assert.equal(chromeCurl.method, 'POST')
    assert.equal(JSON.parse(chromeCurl.body).msg, "it's ok")

    const getQueryCurl = parseCurlCommand(
      `curl -G 'https://api.example.com/search' -d 'q=nexus' -d 'limit=10'`
    )
    assert.equal(getQueryCurl.method, 'GET')
    assert.equal(getQueryCurl.url, 'https://api.example.com/search?q=nexus&limit=10')
    assert.equal(getQueryCurl.body, '')

    // Axios snippet import
    const axiosParsed = parseApiImport(
      `axios.post('https://api.example.com/items', { data: {"ok":true}, headers: { "X-Test": "1" } })`
    )
    assert.equal(axiosParsed.method, 'POST')
    assert.equal(axiosParsed.url, 'https://api.example.com/items')
    assert.equal(axiosParsed.headers['X-Test'], '1')
    assert.equal(axiosParsed.body, '{"ok":true}')

    // Single quotes in URL must produce valid quoted JS strings
    const quotedCode = curlToAxios({
      method: 'GET',
      url: "https://api.example.com/items?q=a'b",
      headers: {},
      body: ''
    })
    assert.match(quotedCode, /url: "https:\/\/api\.example\.com\/items\?q=a'b"/)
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

    // agy/claude/codex TUI prompt at rest above footer with plain statement settles working -> done
    const agyIdleRes = detectAgentState(
      '7.8k in | 427 out | 140 thinking\nStep completed without issues.\n>\n? for shortcuts   auto · Gemini 4 Hydrogen · medi',
      'working',
      {
        screenLines: [
          '7.8k in | 427 out | 140 thinking',
          'Step completed without issues.',
          '>',
          '? for shortcuts   auto · Gemini 4 Hydrogen · medi'
        ],
        idleMs: 200
      }
    )
    assert.equal(agyIdleRes.status, 'done')
    assert.equal(agyIdleRes.detectedCli, 'agy')

    // User question at end of turn above idle prompt -> waiting (question)
    const agyQuestionRes = detectAgentState('', 'working', {
      screenLines: [
        'Ready to start Step 1? Click Proceed (or confirm in chat).',
        '>',
        '? for shortcuts   plan · Gemini 4 Hydrogen · hi'
      ],
      idleMs: 200
    })
    assert.equal(agyQuestionRes.status, 'waiting')
    assert.equal(agyQuestionRes.waitingKind, 'question')
    assert.match(agyQuestionRes.promptQuestion || '', /Ready to start Step 1\?/)

    // Interactive option picker -> waiting (selection)
    const agySelectionRes = detectAgentState('', 'working', {
      screenLines: [
        'Select deployment target:',
        '❯ 1. Production',
        '  2. Staging',
        'Use arrow keys to move, Enter to select'
      ],
      idleMs: 100
    })
    assert.equal(agySelectionRes.status, 'waiting')
    assert.equal(agySelectionRes.waitingKind, 'selection')

    // Active TUI spinner keeps status working
    const agyBusyRes = detectAgentState('', 'idle', {
      screenLines: ['⠋ Thinking...', 'esc to interrupt'],
      idleMs: 100
    })
    assert.equal(agyBusyRes.status, 'working')

    // Silence settlement (>= 4s idle with no spinner) settles working -> done
    assert.equal(
      detectAgentState('Streaming partial output', 'working', {
        screenLines: ['Some finished output without explicit marker'],
        idleMs: 4200
      }).status,
      'done'
    )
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

test('portal menu webview-inert shield does not disable pointer-events on document.body or menus', () => {
  const mainCss = fs.readFileSync(path.join(repoRoot, 'src/renderer/src/assets/main.css'), 'utf8')
  assert.doesNotMatch(mainCss, /^\s*\.webview-inert\s*,/m)
  assert.match(mainCss, /body\.webview-inert\s+webview/)

  const appTsx = fs.readFileSync(path.join(repoRoot, 'src/renderer/src/App.tsx'), 'utf8')
  assert.match(appTsx, /draggableHandle="\.drag-handle"/)
  assert.match(appTsx, /draggableCancel="[^"]*button[^"]*"/)

  const terminalPaneTsx = fs.readFileSync(
    path.join(repoRoot, 'src/renderer/src/components/TerminalPane.tsx'),
    'utf8'
  )
  assert.doesNotMatch(
    terminalPaneTsx,
    /ref=\{splitMenuRef\}[\s\S]{0,600}ref=\{moreMenuRef\}/
  )
})
