import { createSignal, onSettled } from 'solid-js'

/** Open/close state for a popover that closes on Escape or an outside press. */
export function createDismissable() {
  const [open, setOpen] = createSignal(false)
  let trigger: HTMLElement | undefined
  let panel: HTMLElement | undefined

  const close = (refocus = false) => {
    setOpen(false)
    if (refocus) trigger?.focus()
  }

  onSettled(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open()) close(true)
    }
    const onDown = (e: PointerEvent) => {
      if (!open()) return
      const t = e.target as Node
      if (panel?.contains(t) || trigger?.contains(t)) return
      close()
    }
    addEventListener('keydown', onKey)
    addEventListener('pointerdown', onDown)
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('pointerdown', onDown)
    }
  })

  return {
    open,
    toggle: () => setOpen(!open()),
    close,
    triggerRef: (el: HTMLElement) => (trigger = el),
    panelRef: (el: HTMLElement) => (panel = el),
  }
}
