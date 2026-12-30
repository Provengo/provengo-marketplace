// Run with: node --test plugins/vibe-web/mcp/serve.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SERVE = fileURLToPath(new URL('./serve.mjs', import.meta.url))
const win = process.platform === 'win32'

// A stand-in engine: a tool server with one tool, which fails to start while `broken` exists.
const ENGINE = `
const fs = require('fs'), path = require('path')
if (process.argv[2] !== 'mcp' || fs.existsSync(path.join(__dirname, 'broken'))) process.exit(1)
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l); if (m.id === undefined) return
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: 'e', version: '1' } }
    : m.method === 'tools/list' ? { tools: [{ name: 'list_suites' }] } : { content: [{ type: 'text', text: 'from the engine' }] }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
}).on('close', () => process.exit(0))`

function install(dir, { name = '@achiyae/vibe-testing', version = '0.5.5', broken = false } = {}) {
  const pkg = path.join(dir, 'node_modules', name)
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(pkg, 'cli.js'), ENGINE)
  if (broken) fs.writeFileSync(path.join(pkg, 'broken'), '')
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version, bin: { 'provengo-vibe': 'cli.js' } }))
  fs.writeFileSync(path.join(dir, win ? 'provengo-vibe.cmd' : 'provengo-vibe'), '', { mode: 0o755 })
  return pkg
}

function session(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-serve-'))
  let child
  t.after(() => {
    child?.kill()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const seen = []
  const waiting = []
  const until = want =>
    new Promise((ok, no) => {
      const hit = seen.find(want)
      if (hit) return ok(hit)
      const timer = setTimeout(() => no(new Error('no answer; saw ' + JSON.stringify(seen))), 8000)
      waiting.push({ want, ok: m => (clearTimeout(timer), ok(m)) })
    })
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  let id = 0
  return {
    dir,
    seen,
    until,
    async open() {
      child = spawn(process.execPath, [SERVE], { env: { ...process.env, PATH: dir, VIBE_WEB_POLL_MS: '50' }, stdio: ['pipe', 'pipe', 'inherit'] })
      createInterface({ input: child.stdout }).on('line', l => {
        const m = JSON.parse(l)
        seen.push(m)
        for (const w of waiting.splice(0)) w.want(m) ? w.ok(m) : waiting.push(w)
      })
      const r = await this.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
      send({ method: 'notifications/initialized' })
      return r
    },
    ask(method, params) {
      const mine = ++id
      send({ id: mine, method, params })
      return until(m => m.id === mine)
    },
    async close() {
      const ended = new Promise(r => child.on('exit', r))
      child.stdin.end()
      return ended
    },
  }
}

const changed = m => m.method === 'notifications/tools/list_changed'

test('with an engine installed, its tool server answers', async t => {
  const s = session(t)
  install(s.dir)
  await s.open()
  assert.equal((await s.ask('tools/list')).result.tools[0].name, 'list_suites')
  assert.equal(await s.close(), 0)
})

test('with no engine it connects with no tools, then hands over once the engine is installed', async t => {
  const s = session(t)
  assert.equal((await s.open()).result.protocolVersion, '2025-06-18')
  assert.deepEqual((await s.ask('tools/list')).result.tools, [])
  const early = await s.ask('tools/call', { name: 'list_suites' })
  assert.equal(early.result.isError, true)
  assert.match(early.result.content[0].text, /pvg-vibe-web/)
  install(s.dir)
  await s.until(changed)
  assert.equal((await s.ask('tools/list')).result.tools[0].name, 'list_suites')
  assert.equal((await s.ask('tools/call', { name: 'list_suites' })).result.content[0].text, 'from the engine')
  assert.equal(s.seen.filter(changed).length, 1)
  assert.equal(await s.close(), 0)
})

test('an engine that cannot start yet is tried again', async t => {
  const s = session(t)
  await s.open()
  const pkg = install(s.dir, { broken: true })
  await new Promise(r => setTimeout(r, 400))
  assert.deepEqual((await s.ask('tools/list')).result.tools, [])
  fs.rmSync(path.join(pkg, 'broken'))
  await s.until(changed)
  assert.equal((await s.ask('tools/list')).result.tools.length, 1)
})

test('an engine too old for the tool server is not started', async t => {
  const s = session(t)
  install(s.dir, { name: '@provengo/vibe-testing', version: '0.3.4' })
  await s.open()
  assert.deepEqual((await s.ask('tools/list')).result.tools, [])
  install(s.dir)
  await s.until(changed)
})

test('leaving while still waiting ends the process', async t => {
  const s = session(t)
  await s.open()
  assert.equal(await s.close(), 0)
})

// Claude Code reads .mcp.json before it sets the session's variables, so a variable named there is reported as
// missing and reaches the server as literal text, hiding the real value the server is given anyway.
test('the server config names no variable but the plugin folder', () => {
  const text = fs.readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8')
  assert.deepEqual([...new Set(text.match(/\$\{[^}]*\}/g))], ['${CLAUDE_PLUGIN_ROOT}'])
})
