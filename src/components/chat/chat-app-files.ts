import { askText } from '../../lib/ask-dialog'
import {
  createBackup,
  isBackupFile,
  isEncryptedBackup,
  restoreBackup,
} from '../../lib/chat-backup'
import {
  MAX_IMPORT_BYTES,
  mergeImportedChats,
  parseChatImport,
} from '../../lib/chat-export'
import { isChatGptExport, parseChatGptExport } from '../../lib/chat-import'
import type { ChatAppState } from '../../store/chat.store'
import { chatStore } from '../../store/chat.store'

export function downloadTextFile(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function exportAllChats() {
  const entered = await askText({
    title: 'Export all chats',
    body: 'Add a passphrase to encrypt the backup, or leave it blank for a plain file. You will need the passphrase to import it again.',
    label: 'Backup passphrase (optional)',
    type: 'password',
    confirmLabel: 'Download backup',
  })
  if (entered === null) return
  const passphrase = entered || undefined
  downloadTextFile(
    'solid-free-chat-backup.json',
    await createBackup(chatStore.state, passphrase),
    'application/json',
  )
}

/** Imports a plain chat export or (encrypted) backup, merging into the store. */
export async function importChatsFromFile(
  file: File,
  onImported: () => void,
): Promise<string> {
  if (file.size > MAX_IMPORT_BYTES) return 'File is too large.'
  const text = await file.text()
  let incoming: ChatAppState
  if (isBackupFile(text)) {
    try {
      const passphrase = isEncryptedBackup(text)
        ? ((await askText({
            title: 'This backup is encrypted',
            body: 'Enter the passphrase it was exported with.',
            label: 'Backup passphrase',
            type: 'password',
            confirmLabel: 'Import',
          })) ?? undefined)
        : undefined
      incoming = await restoreBackup(text, passphrase)
    } catch (e) {
      return e instanceof Error ? e.message : 'Could not read backup.'
    }
  } else {
    let isGpt = false
    try {
      isGpt = isChatGptExport(JSON.parse(text))
    } catch {
      /* handled by parser below */
    }
    const result = isGpt ? parseChatGptExport(text) : parseChatImport(text)
    if (!result.ok) return result.error
    incoming = result.state
  }
  const { state, addedIds } = mergeImportedChats(chatStore.state, incoming)
  chatStore.setState(() => state)
  onImported()
  return `Imported ${addedIds.length} chat${addedIds.length === 1 ? '' : 's'}.`
}
