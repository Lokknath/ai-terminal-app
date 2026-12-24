import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const { outputFiles } = await esbuild.build({
  entryPoints: ['src/renderer/src/utils/format-date.ts'],
  bundle: true,
  format: 'esm',
  write: false
})
const { formatLocalDateTime } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
)

test('usage dates format with and without a time (the dashboard crashed on this)', () => {
  const at = Date.UTC(2026, 0, 15, 12, 0)
  assert.match(formatLocalDateTime(at), /2026/)
  assert.match(formatLocalDateTime(at, true), /2026/)
  assert.ok(formatLocalDateTime(at).length > formatLocalDateTime(at, true).length)
})
