// Starts the engine's tool server for this session. On a first install the engine is not there yet when
// Claude Code starts the plugin's servers, and Claude Code does not retry one that failed to start. So
// while the engine is missing this answers for it with no tools, and hands over as soon as it is installed.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

// The first engine whose provengo-vibe has the `mcp` command.
const MIN = [0, 5, 2]
const PACKAGES = ['@achiyae/vibe-testing', '@provengo/vibe-testing']
const POLL_MS = Number(process.env.VIBE_WEB_POLL_MS) || 1000
const PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const NOT_READY = 'Vibe-testing is not installed yet. Run /pvg-vibe-web to install and start it.'

const readPackage = dir => {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return PACKAGES.includes(p.name) ? { dir, version: String(p.version), bin: p.bin?.['provengo-vibe'] } : null
  } catch {
    return null
  }
}

const recentEnough = version => {
  const v = version.split('.').map(n => parseInt(n, 10))
  for (let i = 0; i < 3; i++) if (v[i] !== MIN[i]) return v[i] > MIN[i]
  return true
}

/** The command that starts the engine's tool server, or null while there is no usable engine. */
function findEngine() {
  const win = process.platform === 'win32'
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const command = path.join(dir, win ? 'provengo-vibe.cmd' : 'provengo-vibe')
    if (!fs.existsSync(command)) continue
    const candidates = PACKAGES.map(name => path.join(dir, 'node_modules', name))
    if (!win) {
      try {
        for (let d = path.dirname(fs.realpathSync(command)); d !== path.dirname(d); d = path.dirname(d)) candidates.unshift(d)
      } catch {
        // A link that points nowhere yet.
      }
    }
    const found = candidates.map(readPackage).find(Boolean)
    if (found) return recentEnough(found.version) && found.bin ? [process.execPath, path.join(found.dir, found.bin), 'mcp'] : null
    // Installed in a way we cannot look into (a version manager's own launcher): trust the command.
    return win ? ['cmd', '/c', 'provengo-vibe', 'mcp'] : [command, 'mcp']
  }
  return null
}

const start = (argv, stdio) => spawn(argv[0], argv.slice(1), { stdio, windowsHide: true })

/** Answer as a server with no tools until the engine can take over, then pass everything through to it. */
function waitForEngine() {
  const toClient = msg => process.stdout.write(JSON.stringify(msg) + '\n')
  let init = null
  let child = null
  let ready = false
  let timer = null

  const answer = msg => {
    if (msg.id === undefined || msg.method === undefined) return
    const reply = result => toClient({ jsonrpc: '2.0', id: msg.id, result })
    if (msg.method === 'initialize') {
      init = msg.params
      const asked = init?.protocolVersion
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[PROTOCOLS.length - 1],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'vibe-testing', version: '1.0.0' },
      })
    }
    if (msg.method === 'ping') return reply({})
    if (msg.method === 'tools/list') return reply({ tools: [] })
    if (msg.method === 'tools/call') return reply({ content: [{ type: 'text', text: NOT_READY }], isError: true })
    toClient({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
  }

  const look = () => {
    timer = null
    const argv = init ? findEngine() : null
    if (!argv) return again()
    child = start(argv, ['pipe', 'pipe', 'inherit'])
    const mine = child
    // An engine still being installed can fail to start: go back to waiting. Once it has answered, its end is ours.
    const gone = code => {
      if (child !== mine) return
      if (ready) process.exit(code ?? 0)
      child = null
      again()
    }
    child.on('error', () => gone(1))
    child.on('exit', gone)
    child.stdin.on('error', () => {})
    createInterface({ input: child.stdout }).on('line', line => {
      if (ready) return void process.stdout.write(line + '\n')
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.id !== 'vibe-web-handover' || !msg.result) return
      ready = true
      mine.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      toClient({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'vibe-web-handover', method: 'initialize', params: init }) + '\n')
  }
  const again = () => {
    timer ??= setTimeout(look, POLL_MS)
  }

  const input = createInterface({ input: process.stdin })
  input.on('line', line => {
    if (ready) return void child.stdin.write(line + '\n')
    try {
      answer(JSON.parse(line))
    } catch {
      // Not a message.
    }
  })
  input.on('close', () => {
    if (!child) process.exit(0)
    // The engine's server leaves by itself when its input ends; make sure of it.
    child.stdin.end()
    setTimeout(() => {
      child?.kill()
      process.exit(0)
    }, 3000).unref()
    if (!ready) process.exit(0)
  })
  again()
}

const engine = findEngine()
if (engine) {
  const child = start(engine, 'inherit')
  child.on('error', () => process.exit(1))
  child.on('exit', code => process.exit(code ?? 0))
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s))
} else waitForEngine()
