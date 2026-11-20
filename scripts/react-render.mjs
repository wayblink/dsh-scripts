/**
 * Real-React render checks for the pane component and its inner views.
 *
 * Loads `client.js` the way the browser does (a stub `window.__ModuleLoader__`),
 * applies it against a stub client context, then renders with real `react` +
 * `react-dom/server`. The plain pane render catches wiring errors; the
 * standalone DetailPane/ListPane renders cover the branches the browser harness
 * found broken before (an undefined identifier only reachable after selecting a
 * script).
 *
 * React is not a dependency of this plugin, so the test looks for a copy on this
 * machine and SKIPS when none is found: a missing React is not a product
 * failure.
 *
 * Run with `node --test scripts/react-render.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

/** Candidate installs; each entry is a react-dom package.json that resolves react too. */
const CANDIDATES = [
  process.env.DSH_SCRIPTS_REACT,
  '/Users/jyxc-dz-0101035/yard/dozo/node_modules/.pnpm/react-dom@19.1.0_react@19.1.0/node_modules/react-dom/package.json',
].filter((value) => typeof value === 'string' && value !== '')

function loadReact() {
  for (const candidate of CANDIDATES) {
    try {
      const require = createRequire(candidate)
      return { React: require('react'), renderToString: require('react-dom/server').renderToString }
    } catch {
      // try the next candidate
    }
  }
  return null
}

/** Load the client module and apply it against a stub context. */
async function loadApp(React) {
  const source = await readFile(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
  let loaded
  const windowStub = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    __ModuleLoader__: { load: (definition) => (loaded = definition) },
  }
  const documentStub = {
    createElement: () => ({ dataset: {}, textContent: '', remove: () => undefined }),
    head: { appendChild: () => undefined },
    visibilityState: 'visible',
  }
  const compile = new Function(
    'window',
    'document',
    'require',
    'console',
    'setTimeout',
    'setInterval',
    'clearInterval',
    'URLSearchParams',
    'navigator',
    'ResizeObserver',
    `${source}\nreturn window;`,
  )
  compile(
    windowStub,
    documentStub,
    (id) => {
      if (id === 'react') return React
      throw new Error(`unexpected import ${id}`)
    },
    console,
    setTimeout,
    setInterval,
    clearInterval,
    URLSearchParams,
    { clipboard: { writeText: async () => undefined } },
    class {
      observe() {}
      disconnect() {}
    },
  )
  assert.ok(loaded, 'module registered')
  const app = loaded.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected import ${id}`)
  })

  let panel
  /** @type {any} */
  let internals
  const ctx = {
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => undefined
    },
    locale: { register: () => () => undefined, bind: () => (key) => key, subscribe: () => () => undefined },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, component) => {
        panel = component
        return () => undefined
      },
    },
    sidebarRightTabs: { register: () => () => undefined },
    sidebarRight: { openTab: () => undefined },
  }
  app.apply(ctx)
  internals = app.__internals
  assert.ok(panel, 'pane component registered')
  assert.ok(internals, 'test seam exposed')
  return { panel, internals }
}

test('client pane renders with real React', async (t) => {
  const react = loadReact()
  if (react === null) {
    t.skip('no react/react-dom install found (set DSH_SCRIPTS_REACT to a react-dom package.json)')
    return
  }
  const { React, renderToString } = react
  const { panel } = await loadApp(React)
  const html = renderToString(React.createElement(panel, {}))
  assert.match(html, /ds-root/, 'panel root rendered')
  assert.match(html, /ds-head|ds-list|ds-empty/, 'panel chrome rendered')
})

test('detail and list views render standalone (no undefined identifiers)', async (t) => {
  const react = loadReact()
  if (react === null) {
    t.skip('no react/react-dom install found (set DSH_SCRIPTS_REACT to a react-dom package.json)')
    return
  }
  const { React, renderToString } = react
  const { internals } = await loadApp(React)
  const now = Date.now()
  const script = {
    id: 's_1',
    name: 'svc',
    kind: 'service',
    group: 'g',
    cwd: '',
    env: { A: '1' },
    command: 'exec ssh -N -L 8080:127.0.0.1:8080 ws',
    createdAt: '',
    updatedAt: '',
  }
  const draft = { name: 'svc', kind: 'service', group: 'g', cwd: '', envText: 'A=1', command: script.command }
  const base = {
    creating: false,
    draft,
    setDraft: () => undefined,
    dirty: false,
    script,
    now,
    t: (key) => key,
    busy: false,
    error: null,
    notice: null,
    confirmDelete: false,
    onBack: null,
    onSave: () => undefined,
    onRunOp: () => undefined,
    onDuplicate: () => undefined,
    onDeleteRequest: () => undefined,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
    logKey: 's_1',
  }

  const idle = renderToString(React.createElement(internals.DetailPane, { ...base, run: null }))
  assert.match(idle, /8080:127\.0\.0\.1:8080/, 'command is rendered')
  assert.match(idle, /logEmpty/, 'empty log state rendered')

  const run = {
    id: 'r_1',
    scriptId: 's_1',
    status: 'running',
    startedAt: now - 5_000,
    endedAt: null,
    exitCode: null,
    signal: null,
    logPath: '/tmp/x.log',
    truncated: false,
  }
  const running = renderToString(React.createElement(internals.DetailPane, { ...base, run }))
  assert.match(running, /statusRunning/, 'running pill rendered')

  const list = renderToString(
    React.createElement(internals.ListPane, {
      loaded: true,
      scripts: [script],
      groups: ['g', 'empty-group'],
      runs: { s_1: run },
      now,
      selectedId: null,
      collapsed: new Set(),
      onToggleGroup: () => undefined,
      onSelect: () => undefined,
      onCreateGroup: async () => true,
      onReorderGroup: () => undefined,
      onMoveScript: () => undefined,
      t: (key) => key,
    }),
  )
  assert.match(list, /svc/, 'row name rendered')
  assert.match(list, /ds-dot ok/, 'running service gets the ok dot')
  assert.match(list, /ds-newgroup/, 'new-group row rendered')
  assert.match(list, /empty-group/, 'empty named group rendered')
  assert.match(list, /emptyGroup/, 'empty group hint rendered')
  assert.ok(list.indexOf('svc') < list.indexOf('empty-group'), 'library order follows state.groups')
})
