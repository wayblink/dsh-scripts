/**
 * Real-React render check for the registered pane component.
 *
 * Loads `client.js` the way the browser does (a stub `window.__ModuleLoader__`),
 * applies it against a stub client context, then renders the registered pane
 * component with real `react` + `react-dom/server`. That exercises the actual
 * component tree (hooks, `h()` calls, the error boundary's children) instead of
 * a stub.
 *
 * React is not a dependency of this plugin, so the test looks for a copy on this
 * machine and SKIPS (with a message) when none is found: a missing React is not
 * a product failure.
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

test('client pane renders with real React', async (t) => {
  const react = loadReact()
  if (react === null) {
    t.skip('no react/react-dom install found (set DSH_SCRIPTS_REACT to a react-dom package.json)')
    return
  }
  const { React, renderToString } = react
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
  assert.ok(panel, 'pane component registered')

  const html = renderToString(React.createElement(panel, {}))
  assert.match(html, /ds-root/, 'panel root rendered')
  assert.match(html, /ds-head|ds-list|ds-empty/, 'panel chrome rendered')
})
