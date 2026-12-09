import { createFileRoute } from '@tanstack/solid-router'
import ChatApp from '../components/chat/ChatApp'

export const Route = createFileRoute('/')({
  component: Home,
  head: () => ({
    meta: [{ title: 'Chat · Solid Free Chat' }],
  }),
})

function Home() {
  return (
    <main class="bg-background text-foreground h-[calc(100dvh-3.5rem)] in-data-[zen]:h-dvh w-full overflow-hidden">
      <ChatApp />
    </main>
  )
}
