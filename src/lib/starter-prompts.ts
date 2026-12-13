export interface StarterPrompt {
  id: string
  title: string
  description: string
  prompt: string
  example?: string
}

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  {
    id: 'explain',
    title: 'Explain a concept',
    description: 'Get a clear, simple explanation',
    prompt: 'Explain this to a beginner with an analogy and a worked example.',
    example: 'How public-key cryptography works',
  },
  {
    id: 'code',
    title: 'Write some code',
    description: 'Generate a small, working function',
    prompt: 'Write a working implementation with a short usage example.',
    example: 'A TypeScript function that debounces another function',
  },
  {
    id: 'diagram',
    title: 'Draw a diagram',
    description: 'Visualize a flow with Mermaid',
    prompt: 'Draw a Mermaid flowchart for this process.',
    example: 'A sign-in flow with password reset',
  },
  {
    id: 'chart',
    title: 'Make a chart',
    description: 'Plot some data visually',
    prompt: 'Make a bar chart from this data and explain the main takeaway.',
    example: 'Weekly signups: Mon 42, Tue 68, Wed 59, Thu 91, Fri 105',
  },
  {
    id: 'brainstorm',
    title: 'Brainstorm ideas',
    description: 'Get a list of fresh ideas',
    prompt: 'Brainstorm 10 distinct ideas and pick the strongest three.',
    example: 'Side projects for learning a new programming language',
  },
  {
    id: 'summarize',
    title: 'Summarize text',
    description: 'Paste text and get the key points',
    prompt: 'Summarize the following text in 5 bullet points.',
  },
]
