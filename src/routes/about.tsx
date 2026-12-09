import { createFileRoute, Link } from '@tanstack/solid-router'
import { For } from 'solid-js'

export const Route = createFileRoute('/about')({
  component: About,
  head: () => ({ meta: [{ title: 'About · Solid Free Chat' }] }),
})

const PAGES = [
  {
    to: '/',
    name: 'Chat',
    text: 'Talk to a model. Attach files, use skills and tools, share a chat as a link.',
  },
  {
    to: '/review',
    name: 'Review',
    text: 'Paste a piece of writing and get comments on clarity, style, grammar, structure and tone.',
  },
  {
    to: '/saved',
    name: 'Saved',
    text: 'Every message you saved with the star, from all chats, in one list.',
  },
  {
    to: '/arena',
    name: 'Arena',
    text: 'Send one prompt to two or three models at once, compare the answers and vote.',
  },
  {
    to: '/study',
    name: 'Study',
    text: 'Turn a chat or notes into flashcards and review them with spaced repetition.',
  },
  {
    to: '/roundtable',
    name: 'Roundtable',
    text: 'Pick a few personas and a topic, and they discuss it in turns.',
  },
  {
    to: '/gallery',
    name: 'Gallery',
    text: 'Give a theme and a model keeps drawing SVG pictures until you stop it.',
  },
  {
    to: '/insights',
    name: 'Insights',
    text: 'Counts and charts of your chats: messages, tokens, cost, streaks.',
  },
  {
    to: '/dev',
    name: 'Dev',
    text: 'Describe something to build and an agent writes the files in a small workspace.',
  },
] as const

function About() {
  return (
    <main class="mx-auto max-w-2xl px-4 py-8 sm:py-12">
      <h1 class="text-foreground mb-3 text-3xl font-bold tracking-tight">
        About Solid Free Chat
      </h1>
      <p class="text-muted-foreground mb-6">
        A chat app for AI models that runs in your browser. It works with free
        models on OpenRouter, and with your own key for other providers.
      </p>

      <section
        class="border-border bg-card text-card-foreground mb-6 rounded-2xl border p-5"
        aria-labelledby="about-privacy"
      >
        <h2 id="about-privacy" class="mb-2 text-base font-semibold">
          Where your data lives
        </h2>
        <ul class="text-muted-foreground m-0 list-disc space-y-1.5 pl-5 text-sm">
          <li>
            Chats, saved messages, flashcards and pictures are stored in this
            browser only. There is no account and no server copy.
          </li>
          <li>
            Your API key is kept in this browser (only for this tab unless you
            choose to remember it) and is sent only to the provider it belongs
            to.
          </li>
          <li>
            What you type goes to the model provider you picked, so their
            privacy terms apply to it.
          </li>
          <li>
            Clearing this site&apos;s browser data deletes everything. Export
            chats from the chat page first if you want to keep them.
          </li>
        </ul>
      </section>

      <section aria-labelledby="about-pages">
        <h2
          id="about-pages"
          class="text-foreground mb-2 text-base font-semibold"
        >
          Pages
        </h2>
        <ul class="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
          <For each={PAGES}>
            {(page) => (
              <li>
                <Link
                  to={page.to}
                  class="border-border bg-card hover:bg-muted block h-full rounded-xl border p-3"
                >
                  <span class="text-primary block text-sm font-semibold">
                    {page.name}
                  </span>
                  <span class="text-muted-foreground block text-sm">
                    {page.text}
                  </span>
                </Link>
              </li>
            )}
          </For>
        </ul>
      </section>
    </main>
  )
}
