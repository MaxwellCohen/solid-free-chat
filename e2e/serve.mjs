/**
 * The server every e2e spec runs against: `vite preview`, kept alive.
 *
 * `vite preview` serves the build through `wrangler dev`. Wrangler's dev proxy
 * treats one lost connection between its proxy worker and the app worker
 * ("Network connection lost.") as fatal and exits. That happened in roughly
 * one full run in three, and every later test then failed with
 * ERR_CONNECTION_REFUSED.
 *
 * This script listens on the e2e port, forwards to the preview on port + 1000,
 * starts the preview again when it exits or stops answering, and holds
 * requests until it answers.
 * A restart costs the tests a few seconds instead of the run.
 *
 * Usage: node e2e/serve.mjs <port>
 */
import { execFileSync, spawn } from 'node:child_process'
import http from 'node:http'

const port = Number(process.argv[2] ?? 3000)
const inner = port + 1000
/** How long a request waits for the preview to come (back) up. */
const HOLD_MS = 45_000

/** A page answers in milliseconds; this long with no reply means it is stuck. */
const STALL_MS = 10_000

let child
let startedAt = 0
let stopping = false
let restarts = 0

/**
 * Kills vite, wrangler and workerd together. They stay in this script's
 * process group (so Playwright's own shutdown still reaches them), and a
 * workerd whose wrangler died no longer has a parent to be found by, so pick
 * them out of the group by name.
 */
function killPreview() {
  let rows = ''
  try {
    rows = execFileSync('ps', ['-eo', 'pid=,pgid=,args='], { encoding: 'utf8' })
  } catch {
    return
  }
  const group = groupId()
  for (const row of rows.split('\n')) {
    const [, pid, pgid, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row) ?? []
    if (!pid || pgid !== group || Number(pid) === process.pid) continue
    if (!PREVIEW_PROCESS.test(args)) continue
    try {
      process.kill(Number(pid), 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

/** The preview's own processes, never a shell that merely mentions them. */
const PREVIEW_PROCESS =
  /^(npm exec (vite|wrangler) |\S*node\S* (--\S+ )*\S*node_modules\/\S*(vite|wrangler)|\S*@cloudflare\/workerd\S*\/bin\/workerd )/

/** This script's process group id. */
function groupId() {
  return execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
    encoding: 'utf8',
  }).trim()
}

function startPreview() {
  startedAt = Date.now()
  const started = spawn(
    'npx',
    ['vite', 'preview', '--port', String(inner), '--strictPort'],
    { stdio: 'inherit' },
  )
  child = started
  started.on('exit', (code) => {
    if (stopping || child !== started) return
    restarts++
    console.warn(
      `[e2e-serve] preview exited with code ${code}; restart #${restarts}`,
    )
    // Wrangler can exit and leave workerd behind on the port.
    killPreview()
    setTimeout(startPreview, 250)
  })
}

/** Wrangler can also die or hang while vite stays up; start all of it again. */
function restartStalled() {
  // One restart at a time: several requests notice the same stall.
  if (stopping || Date.now() - startedAt < STALL_MS) return
  restarts++
  console.warn(`[e2e-serve] preview stopped answering; restart #${restarts}`)
  killPreview()
  startPreview()
}

function forward(req, res, body, deadline) {
  const retry = () => {
    if (res.headersSent || res.destroyed) return res.destroy()
    if (Date.now() < deadline) {
      setTimeout(() => forward(req, res, body, deadline), 250)
      return
    }
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end('The preview server did not come back in time.')
  }
  const upstream = http.request(
    {
      host: 'localhost',
      port: inner,
      method: req.method,
      path: req.url,
      headers: req.headers,
    },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers)
      reply.pipe(res)
      reply.on('error', () => res.destroy())
    },
  )
  upstream.setTimeout(STALL_MS, () => {
    if (!res.headersSent) restartStalled()
    upstream.destroy(new Error('stalled'))
  })
  upstream.on('error', retry)
  res.on('close', () => upstream.destroy())
  upstream.end(body)
}

const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () =>
    forward(req, res, Buffer.concat(chunks), Date.now() + HOLD_MS),
  )
  req.on('error', () => res.destroy())
})

function stop() {
  stopping = true
  killPreview()
  server.close()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

startPreview()
server.listen(port)
