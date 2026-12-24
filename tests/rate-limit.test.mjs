import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const { outputFiles } = await esbuild.build({
  entryPoints: ['src/renderer/src/utils/rate-limit.ts'],
  bundle: true,
  format: 'esm',
  write: false
})
const { sanitizeRateLimitMessage } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
)

test('emoji in a limit message survive cleanup', () => {
  assert.equal(sanitizeRateLimitMessage('😀 rate limit hit'), '😀 rate limit hit')
  assert.equal(sanitizeRateLimitMessage('🚫usage limit reached'), '🚫 usage limit reached')
})
