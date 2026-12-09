import { Link } from '@tanstack/solid-router'

import { requestConnectModal } from '../lib/connect-request'

/**
 * Shown on feature pages when no provider key is saved. The link lands on the
 * chat page with the connect dialog already open.
 */
export function ApiKeyNotice(props: { action: string }) {
  return (
    <p
      class="border-border bg-card text-card-foreground mb-4 rounded-xl border p-4 text-sm"
      role="status"
      data-testid="api-key-notice"
    >
      Add an API key to {props.action}.{' '}
      <Link
        to="/"
        class="text-primary font-medium underline underline-offset-4"
        onClick={() => requestConnectModal()}
      >
        Connect a provider
      </Link>
    </p>
  )
}
