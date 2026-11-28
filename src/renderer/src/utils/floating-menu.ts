import { useEffect } from 'react'

let webviewInertCount = 0

/** Acquire a ref-counted shield preventing Electron webviews from stealing pointer events behind open menus. */
export function acquireWebviewInert(): void {
  webviewInertCount += 1
  document.body.classList.add('webview-inert')
}

/** Release one webview pointer-shield hold and re-enable webview input only when all menus close. */
export function releaseWebviewInert(): void {
  webviewInertCount = Math.max(0, webviewInertCount - 1)
  if (webviewInertCount === 0) {
    document.body.classList.remove('webview-inert')
  }
}

export function useWebviewInert(active: boolean): void {
  useEffect(() => {
    if (!active) return
    acquireWebviewInert()
    return () => releaseWebviewInert()
  }, [active])
}

export interface MenuPosition {
  top: number
  left: number
}

/** Compute viewport-clamped fixed coordinates anchored to a trigger element. */
export function computeAnchoredMenuPosition(
  trigger: HTMLElement | null,
  {
    width,
    maxHeight,
    align = 'left'
  }: { width: number; maxHeight: number; align?: 'left' | 'right' }
): MenuPosition | null {
  if (!trigger) return null
  const rect = trigger.getBoundingClientRect()
  const rawLeft = align === 'right' ? rect.right - width : rect.left
  const left = Math.max(8, Math.min(rawLeft, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - maxHeight - 8))
  return { top, left }
}

/** Keep an already-open portal menu aligned if the window resizes or an ancestor scrolls. */
export function useMenuReposition(
  active: boolean,
  compute: () => MenuPosition | null,
  onUpdate: (pos: MenuPosition) => void
): void {
  useEffect(() => {
    if (!active) return
    const sync = (): void => {
      const next = compute()
      if (next) onUpdate(next)
    }
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [active, compute, onUpdate])
}
