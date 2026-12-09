/**
 * In-page replacements for `window.confirm` / `window.prompt`.
 *
 * The browser's own boxes cannot be styled, freeze the page (a streaming
 * reply stalls behind them) and get blocked after a few in a row. These use
 * a native <dialog>, so focus is trapped and Escape cancels.
 *
 *   if (!(await askConfirm({ title: 'Delete this chat?' }))) return
 */

type ConfirmOptions = {
  title: string
  /** One or two plain sentences under the title. */
  body?: string
  /** Label of the button that goes ahead. Default "OK". */
  confirmLabel?: string
  cancelLabel?: string
  /** Style the confirm button as destructive. */
  danger?: boolean
}

type TextOptions = ConfirmOptions & {
  /** Accessible name of the field. */
  label: string
  initial?: string
  type?: 'text' | 'password'
  /** Show a value to copy instead of asking for one. */
  readOnly?: boolean
}

const BTN = 'min-h-10 rounded-lg px-4 text-sm'

function el<TTag extends keyof HTMLElementTagNameMap>(
  tag: TTag,
  className: string,
  text?: string,
): HTMLElementTagNameMap[TTag] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

let seq = 0

function open(
  opts: ConfirmOptions,
  field?: HTMLInputElement,
): Promise<boolean> {
  return new Promise((resolve) => {
    const id = `ask-dialog-${++seq}`
    const dialog = el(
      'dialog',
      'border-border bg-card text-foreground m-auto w-[min(26rem,92vw)] rounded-xl border p-4 backdrop:bg-black/60',
    )
    dialog.setAttribute('aria-labelledby', `${id}-title`)
    dialog.dataset.testid = 'ask-dialog'
    const form = el('form', 'flex flex-col gap-3')
    const title = el('h2', 'text-base font-semibold', opts.title)
    title.id = `${id}-title`
    form.append(title)
    if (opts.body) {
      const body = el('p', 'text-muted-foreground text-sm', opts.body)
      body.id = `${id}-body`
      dialog.setAttribute('aria-describedby', body.id)
      form.append(body)
    }
    if (field) form.append(field)
    const row = el('div', 'flex flex-wrap justify-end gap-2')
    const cancel = el(
      'button',
      `${BTN} border-border hover:bg-muted border`,
      opts.cancelLabel ?? 'Cancel',
    )
    cancel.type = 'button'
    const ok = el(
      'button',
      `${BTN} font-medium ${opts.danger ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-primary text-primary-foreground'}`,
      opts.confirmLabel ?? 'OK',
    )
    ok.type = 'submit'
    row.append(cancel, ok)
    form.append(row)
    dialog.append(form)

    let answer = false
    const previous = document.activeElement
    cancel.addEventListener('click', () => dialog.close())
    // A click on the backdrop lands on the dialog element itself.
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close()
    })
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      answer = true
      dialog.close()
    })
    dialog.addEventListener('close', () => {
      dialog.remove()
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus()
      }
      resolve(answer)
    })
    document.body.append(dialog)
    dialog.showModal()
    if (field) {
      field.focus()
      field.select()
    } else if (opts.danger) {
      // Enter should not destroy anything by accident.
      cancel.focus()
    } else {
      ok.focus()
    }
  })
}

/** Resolves true when the user goes ahead, false on Cancel / Escape. */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false)
  return open(opts)
}

/** Resolves the entered text, or null on Cancel / Escape. */
export async function askText(opts: TextOptions): Promise<string | null> {
  if (typeof document === 'undefined') return null
  const input = el(
    'input',
    'border-border bg-background min-h-10 w-full rounded-lg border px-3 text-sm',
  )
  input.type = opts.type ?? 'text'
  input.value = opts.initial ?? ''
  input.readOnly = opts.readOnly === true
  input.setAttribute('aria-label', opts.label)
  input.autocomplete = 'off'
  if (!input.readOnly) input.placeholder = opts.label
  return (await open(opts, input)) ? input.value : null
}
