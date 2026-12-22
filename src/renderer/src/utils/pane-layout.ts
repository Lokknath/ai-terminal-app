// Pure tiling maths for the pane grid: 12 columns by 8 visible rows. Every
// operation keeps panes non-overlapping and leaves unrelated panes untouched.

export interface Box {
  i: string
  x: number
  y: number
  w: number
  h: number
  minW?: number
  minH?: number
}

const COLS = 12
const ROWS = 8
const MIN = 2

const box = (i: string, x: number, y: number, w: number, h: number): Box => ({
  i,
  x,
  y,
  w,
  h,
  minW: MIN,
  minH: MIN
})

const bottom = (items: readonly Box[]): number => Math.max(0, ...items.map((b) => b.y + b.h))

/** Halve the source pane and give the new pane the freed half. */
export function splitItem<T extends Box>(
  items: readonly T[],
  sourceId: string,
  newId: string,
  direction: 'right' | 'down'
): Box[] {
  const source = items.find((b) => b.i === sourceId)
  if (!source) return addItem(items, newId)
  const fitsRight = source.w >= MIN * 2
  const fitsDown = source.h >= MIN * 2
  if (!fitsRight && !fitsDown) return [...items, box(newId, 0, bottom(items), COLS, ROWS / 2)]

  const right = direction === 'right' ? fitsRight : !fitsDown
  const keep = Math.ceil((right ? source.w : source.h) / 2)
  const resized = items.map((b) =>
    b.i !== sourceId ? b : right ? { ...b, w: keep } : { ...b, h: keep }
  )
  const added = right
    ? box(newId, source.x + keep, source.y, source.w - keep, source.h)
    : box(newId, source.x, source.y + keep, source.w, source.h - keep)
  return [...resized, added]
}

/** Add a pane by splitting the largest one. */
export function addItem<T extends Box>(items: readonly T[], newId: string): Box[] {
  if (items.length === 0) return [box(newId, 0, 0, COLS, ROWS)]
  const largest = items.reduce((a, b) => (b.w * b.h >= a.w * a.h ? b : a))
  const wide = largest.w / COLS >= largest.h / ROWS
  return splitItem(items, largest.i, newId, wide ? 'right' : 'down')
}

/** Remove a pane and let the neighbours that exactly border it absorb the space. */
export function removeItem<T extends Box>(items: readonly T[], id: string): Box[] {
  const gone = items.find((b) => b.i === id)
  const rest: Box[] = items.filter((b) => b.i !== id)
  if (!gone) return rest

  const inRows = (b: Box): boolean => b.y >= gone.y && b.y + b.h <= gone.y + gone.h
  const inCols = (b: Box): boolean => b.x >= gone.x && b.x + b.w <= gone.x + gone.w
  const sides: { match: (b: Box) => boolean; span: 'h' | 'w'; grow: (b: Box) => Box }[] = [
    {
      match: (b) => b.x + b.w === gone.x && inRows(b),
      span: 'h',
      grow: (b) => ({ ...b, w: b.w + gone.w })
    },
    {
      match: (b) => b.x === gone.x + gone.w && inRows(b),
      span: 'h',
      grow: (b) => ({ ...b, x: gone.x, w: b.w + gone.w })
    },
    {
      match: (b) => b.y + b.h === gone.y && inCols(b),
      span: 'w',
      grow: (b) => ({ ...b, h: b.h + gone.h })
    },
    {
      match: (b) => b.y === gone.y + gone.h && inCols(b),
      span: 'w',
      grow: (b) => ({ ...b, y: gone.y, h: b.h + gone.h })
    }
  ]
  for (const side of sides) {
    const neighbours = rest.filter(side.match)
    if (neighbours.reduce((sum, b) => sum + b[side.span], 0) !== gone[side.span]) continue
    return rest.map((b) => (side.match(b) ? side.grow(b) : b))
  }
  return rest
}

/** Make the layout match exactly the panes on screen. Returns the input if it already does. */
export function reconcileLayout<T extends Box>(items: readonly T[], ids: string[]): readonly Box[] {
  const wanted = new Set(ids)
  const present = new Set(items.map((b) => b.i))
  if (items.length === ids.length && ids.every((id) => present.has(id))) return items
  let next: Box[] = [...items]
  for (const item of items) if (!wanted.has(item.i)) next = removeItem(next, item.i)
  for (const id of ids) if (!next.some((b) => b.i === id)) next = addItem(next, id)
  return next
}

/** Set a pane's width; its row neighbours share what is left. */
export function resizeWidth<T extends Box>(items: readonly T[], id: string, width: number): Box[] {
  const target = items.find((b) => b.i === id)
  if (!target) return [...items]
  const w = Math.min(COLS, Math.max(MIN, width))
  const row = items.filter((b) => b.y === target.y && b.h === target.h).sort((a, b) => a.x - b.x)
  const others = row.filter((b) => b.i !== id)
  if (others.length === 0) {
    const beside = items.some(
      (b) => b.i !== id && b.y < target.y + target.h && target.y < b.y + b.h
    )
    if (!beside) {
      return items.map((b) => (b.i === id ? { ...b, w, x: Math.min(b.x, COLS - w) } : b))
    }
    // No single row to share the space with: give the target a side and retile the rest.
    const rest: Box[] = items.filter((b) => b.i !== id)
    if (w > COLS - MIN) return snapItem(items, id, 'top')
    return [{ ...target, x: 0, y: 0, w, h: ROWS }, ...tile(rest, w, 0, COLS - w, ROWS)]
  }

  const placed = new Map<string, Box>()
  if (w === COLS) {
    // Neighbours move to their own row underneath.
    const share = Math.floor(COLS / others.length)
    placed.set(id, { ...target, x: 0, w })
    others.forEach((b, n) =>
      placed.set(b.i, {
        ...b,
        x: n * share,
        y: b.y + target.h,
        w: n === others.length - 1 ? COLS - n * share : share
      })
    )
    return items.map((b) => placed.get(b.i) ?? (b.y > target.y ? { ...b, y: b.y + target.h } : b))
  }

  const share = Math.floor((COLS - w) / others.length)
  if (share < MIN) return [...items]
  let x = 0
  for (const b of row) {
    const isLast = b.i === others[others.length - 1].i
    const size = b.i === id ? w : isLast ? COLS - w - share * (others.length - 1) : share
    placed.set(b.i, { ...b, x, w: size })
    x += size
  }
  return items.map((b) => placed.get(b.i) ?? b)
}

export type SnapSide = 'left' | 'right' | 'top' | 'bottom' | 'full'

function tile(items: Box[], x: number, y: number, w: number, h: number): Box[] {
  // Enough columns that the rows still fit inside the requested height.
  const needed = Math.ceil(items.length / Math.max(1, Math.floor(h / MIN)))
  const columns = Math.max(needed, items.length > 2 && w >= MIN * 2 ? 2 : 1)
  const width = Math.floor(w / columns)
  const rows = Math.ceil(items.length / columns)
  const height = Math.max(MIN, Math.floor(h / rows))
  return items.map((b, n) => {
    const column = n % columns
    const row = Math.floor(n / columns)
    const isLast = n === items.length - 1
    return {
      ...b,
      x: x + column * width,
      y: y + row * height,
      w: isLast || column === columns - 1 ? w - column * width : width,
      h: row === rows - 1 ? Math.max(height, h - row * height) : height
    }
  })
}

/** Put one pane on a side of the grid and tile the others in the remaining space. */
export function snapItem<T extends Box>(items: readonly T[], id: string, side: SnapSide): Box[] {
  const target = items.find((b) => b.i === id)
  if (!target) return [...items]
  const others: Box[] = items.filter((b) => b.i !== id)
  const half = { w: COLS / 2, h: ROWS / 2 }
  const whole = { ...target, x: 0, y: 0, w: COLS, h: ROWS }
  if (others.length === 0) return [whole]
  switch (side) {
    case 'left':
      return [{ ...whole, w: half.w }, ...tile(others, half.w, 0, half.w, ROWS)]
    case 'right':
      return [{ ...whole, x: half.w, w: half.w }, ...tile(others, 0, 0, half.w, ROWS)]
    case 'top':
      return [{ ...whole, h: half.h }, ...tile(others, 0, half.h, COLS, half.h)]
    case 'bottom':
      return [{ ...whole, y: half.h, h: half.h }, ...tile(others, 0, 0, COLS, half.h)]
    default:
      return [whole, ...tile(others, 0, ROWS, COLS, ROWS)]
  }
}
