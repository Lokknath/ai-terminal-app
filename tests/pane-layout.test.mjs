import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require(path.resolve('node_modules/esbuild'))
const { outputFiles } = await esbuild.build({
  entryPoints: ['src/renderer/src/utils/pane-layout.ts'],
  bundle: true,
  format: 'esm',
  write: false
})
const layout = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
)

function assertNoOverlap(items) {
  for (const a of items) {
    assert.ok(a.x >= 0 && a.x + a.w <= 12 && a.w >= 2 && a.h >= 2, JSON.stringify(a))
    for (const b of items) {
      if (a.i >= b.i) continue
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
      assert.ok(apart, `${a.i} overlaps ${b.i}`)
    }
  }
}
const area = (items) => items.reduce((sum, b) => sum + b.w * b.h, 0)
const build = (n) =>
  Array.from({ length: n }, (_, i) => `p${i}`).reduce((items, id) => layout.addItem(items, id), [])

test('adding and removing panes keeps the grid full with no overlap', () => {
  for (let n = 1; n <= 6; n++) {
    const items = build(n)
    assert.equal(items.length, n)
    assertNoOverlap(items)
    assert.equal(area(items), 96)
    for (const victim of items) assertNoOverlap(layout.removeItem(items, victim.i))
  }
  assert.equal(area(layout.removeItem(build(2), 'p1')), 96)
})

test('closing a pane keeps the sizes the user chose elsewhere', () => {
  const custom = [
    { i: 'a', x: 0, y: 0, w: 8, h: 8 },
    { i: 'b', x: 8, y: 0, w: 4, h: 4 },
    { i: 'c', x: 8, y: 4, w: 4, h: 4 }
  ]
  const after = layout.removeItem(custom, 'c')
  assert.equal(after.find((p) => p.i === 'a').w, 8)
  assert.equal(after.find((p) => p.i === 'b').h, 8)
})

test('splitting a narrow pane does not overlap its neighbour', () => {
  const row = ['a', 'b', 'c'].map((i, n) => ({ i, x: n * 4, y: 0, w: 4, h: 8 }))
  const items = layout.splitItem(row, 'a', 'd', 'right')
  assertNoOverlap(items)
  assert.equal(area(items), 96)
})

test('reconcile removes docked panes, restores them, and is a no-op otherwise', () => {
  const items = build(3)
  assert.equal(layout.reconcileLayout(items, ['p0', 'p1', 'p2']), items)
  const docked = layout.reconcileLayout(items, ['p0', 'p2'])
  assert.deepEqual(docked.map((b) => b.i).sort(), ['p0', 'p2'])
  assert.equal(area(docked), 96)
  assertNoOverlap(layout.reconcileLayout(docked, ['p0', 'p1', 'p2']))
})

test('quick resize and edge snapping never overlap', () => {
  for (let n = 2; n <= 6; n++) {
    for (const width of [4, 6, 8, 12]) assertNoOverlap(layout.resizeWidth(build(n), 'p0', width))
    for (const side of ['left', 'right', 'top', 'bottom', 'full']) {
      assertNoOverlap(layout.snapItem(build(n), 'p0', side))
    }
  }
})
