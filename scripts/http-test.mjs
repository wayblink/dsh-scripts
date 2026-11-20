/**
 * Integration checks for the Host routes and supervisor, without DSH.
 *
 * A fake plugin context exposes only what `apply` uses (effect/webServer/inject/
 * get/logger) and serves the exact routes on a real loopback http server, so the
 * panel's actual requests (state / action / logs) are exercised end to end.
 *
 * Run with `node --test scripts/http-test.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'

async function startHarness() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-scripts-http-'))
  await mkdir(join(home, 'storages'), { recursive: true })
  await writeFile(
    join(home, 'storages', 'task_runner.json'),
    JSON.stringify({ tables: { tasks: { a: { name: '隧道 · ws-8080', type: 'command', command: 'sleep 30' } } } }),
  )
  process.env.DSH_HOME = home

  /** @type {Array<() => void>} */
  const disposers = []
  /** @type {Map<string, (req: any, res: any) => Promise<void>>} */
  const routes = new Map()
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const handler = routes.get(path)
    if (handler === undefined) {
      response.writeHead(404)
      response.end('no route')
      return
    }
    handler(request, response).catch((error) => {
      response.writeHead(500)
      response.end(String(error))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = /** @type {any} */ (server.address()).port

  const ctx = {
    webServer: {
      register: (route) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject: (_deps, cb) => cb(ctx),
    get: () => undefined,
    logger: { warn: () => undefined, info: () => undefined },
  }
  apply(ctx, {})
  // Let the store load / legacy import settle.
  await new Promise((resolve) => setTimeout(resolve, 50))

  const base = `http://127.0.0.1:${port}/api/dsh-scripts`
  const post = (body) =>
    fetch(`${base}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-scripts-write': '1' },
      body: JSON.stringify(body),
    })

  return {
    home,
    base,
    post,
    async close() {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          // best effort
        }
      }
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

test('routes: state imports legacy tasks, create/start/stop/logs work end to end', async () => {
  const harness = await startHarness()
  try {
    const state = await (await fetch(`${harness.base}/state`)).json()
    assert.equal(state.scripts.length, 1)
    assert.equal(state.scripts[0].kind, 'service')
    assert.equal(state.migratedLegacy, true)

    // create a service that prints once then sleeps
    const created = await (
      await harness.post({
        op: 'create',
        script: { name: 'svc', kind: 'service', command: "printf 'svc-hello\\n'; sleep 30" },
      })
    ).json()
    const id = created.script.id
    assert.ok(id)

    const started = await (await harness.post({ op: 'start', id })).json()
    assert.equal(started.run.status, 'running')

    await new Promise((resolve) => setTimeout(resolve, 250))
    const live = await (await fetch(`${harness.base}/state`)).json()
    assert.equal(live.runs[id].status, 'running')

    const log = await (await fetch(`${harness.base}/logs?id=${id}&tail=20000`)).text()
    assert.match(log, /svc-hello/)

    // stop is asynchronous (SIGTERM then SIGKILL after a grace period): poll
    await harness.post({ op: 'stop', id })
    let final
    for (let i = 0; i < 80; i += 1) {
      const current = await (await fetch(`${harness.base}/state`)).json()
      final = current.runs[id]
      if (final.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(final.status, 'stopped')

    // a task keeps its exit code
    const task = await (
      await harness.post({ op: 'create', script: { name: 'task', kind: 'task', command: "printf 'task-hello\\n'" } })
    ).json()
    const taskId = task.script.id
    await harness.post({ op: 'start', id: taskId })
    let run
    for (let i = 0; i < 60; i += 1) {
      const current = await (await fetch(`${harness.base}/state`)).json()
      run = current.runs[taskId]
      if (run.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(run.status, 'succeeded')
    assert.equal(run.exitCode, 0)
    assert.match(await (await fetch(`${harness.base}/logs?id=${taskId}`)).text(), /task-hello/)
  } finally {
    await harness.close()
  }
})

test('routes: the client diag endpoint records a line', async () => {
  const harness = await startHarness()
  try {
    const response = await fetch(`${harness.base}/diag`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-scripts-write': '1' },
      body: JSON.stringify({ kind: 'mount', message: 'panel mounted' }),
    })
    assert.equal(response.status, 200)
    const log = await readFile(join(harness.home, 'dsh-scripts', 'client-errors.log'), 'utf8')
    assert.match(log, /panel mounted/)
  } finally {
    await harness.close()
  }
})

test('routes: writes require the panel header; unknown scripts 404', async () => {
  const harness = await startHarness()
  try {
    const refused = await fetch(`${harness.base}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'create', script: { name: 'x', kind: 'task', command: 'true' } }),
    })
    assert.equal(refused.status, 403)

    const missing = await harness.post({ op: 'start', id: 's_nope' })
    assert.equal(missing.status, 400)
    assert.equal((await missing.json()).error, 'not_found')

    const noLog = await fetch(`${harness.base}/logs?id=s_nope`)
    assert.equal(noLog.status, 404)
  } finally {
    await harness.close()
  }
})

test('groups: create, reorder, and auto-append when a script names a new group', async () => {
  const harness = await startHarness()
  try {
    const created = await (await harness.post({ op: 'createGroup', name: '运维' })).json()
    assert.deepEqual(created.groups, ['隧道', '运维'])

    const duplicate = await harness.post({ op: 'createGroup', name: '运维' })
    assert.equal(duplicate.status, 400)
    assert.equal((await duplicate.json()).error, 'duplicate_group')

    const moved = await (await harness.post({ op: 'reorderGroups', names: ['运维', '隧道'] })).json()
    assert.deepEqual(moved.groups, ['运维', '隧道'])

    const unknown = await harness.post({ op: 'reorderGroups', names: ['不存在'] })
    assert.equal(unknown.status, 400)

    // A script that names a fresh group pulls that group into the library list.
    const script = await (await harness.post({ op: 'create', script: { name: 'svc', kind: 'service', group: '新组', command: 'true' } })).json()
    const state = await (await fetch(`${harness.base}/state`)).json()
    assert.ok(state.groups.includes('新组'), 'new script group appears in state.groups')
    assert.equal(state.scripts.find((value) => value.id === script.script.id).group, '新组')
  } finally {
    await harness.close()
  }
})
