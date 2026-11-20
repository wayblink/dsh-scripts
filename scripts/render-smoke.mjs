/**
 * Headless render smoke test for `client.js` (no browser, no real React).
 *
 * A stub React implements just enough hooks for ONE render pass (no re-render,
 * no effects), so the module can be loaded, `apply` exercised against a stub
 * client context, and the registered panel component rendered into an element
 * tree. This catches wiring errors and render-path typos without pretending to
 * verify the real UI.
 *
 * Run with `node --test scripts/render-smoke.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))

/** One-pass React stub. */
function stubReact() {
  let cursor = 0
  const states = []
  const refs = []
  const reset = () => {
    cursor = 0
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    Fragment: 'Fragment',
    Component: class Component {
      constructor(props) {
        this.props = props ?? {}
      }
    },
    useState: (initial) => {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], () => undefined]
    },
    useEffect: () => undefined,
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useRef: (value) => {
      const index = cursor++
      if (!(index in refs)) refs[index] = { current: value }
      return refs[index]
    },
  }
  return { React, reset }
}

/** Walk the produced tree and fail on the classic "component is undefined". */
function walk(node, depth = 0) {
  if (node === null || node === undefined || typeof node === 'string' || typeof node === 'number') return 0
  if (Array.isArray(node)) return node.reduce((total, child) => total + walk(child, depth), 0)
  assert.ok(node.type !== undefined, `element at depth ${depth} has no type`)
  assert.notEqual(typeof node.type, 'undefined', `undefined component at depth ${depth}`)
  return 1 + node.children.reduce((total, child) => total + walk(child, depth + 1), 0)
}

test('client module: loads, applies, and renders the panel once', async () => {
  const source = await readFile(CLIENT, 'utf8')
  const { React, reset } = stubReact()

  /** @type {any} */
  let loaded
  const window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    __ModuleLoader__: {
      load: (definition) => {
        loaded = definition
      },
    },
    document: {
      createElement: () => ({ dataset: {}, textContent: '', remove: () => undefined }),
      head: { appendChild: () => undefined },
      visibilityState: 'visible',
      querySelector: () => null,
    },
  }
  const sandbox = {
    window,
    document: window.document,
    React,
    require: (id) => {
      if (id === 'react') return React
      throw new Error(`unexpected import ${id}`)
    },
    console,
    setTimeout,
    setInterval,
    clearInterval,
    URLSearchParams,
    navigator: { clipboard: { writeText: async () => undefined } },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  }
  const fn = new Function('window', 'document', 'require', 'console', 'setTimeout', 'setInterval', 'clearInterval', 'URLSearchParams', 'navigator', 'ResizeObserver', `${source}\nreturn window;`)
  const withWindow = fn(window, sandbox.document, sandbox.require, console, setTimeout, setInterval, clearInterval, URLSearchParams, sandbox.navigator, sandbox.ResizeObserver)
  assert.ok(loaded, 'module registered through window.__ModuleLoader__')
  assert.equal(loaded.id, 'dsh-scripts')

  const app = loaded.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected import ${id}`)
  })
  assert.ok(Array.isArray(app.inject))
  for (const service of ['slots', 'sidebarRight', 'sidebarRightTabs', 'locale']) {
    assert.ok(app.inject.includes(service), `injects ${service}`)
  }

  /** @type {any} */
  let panel
  /** @type {any} */
  let tab
  const ctx = {
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => undefined
    },
    locale: {
      register: () => () => undefined,
      bind: () => (key) => key,
      subscribe: () => () => undefined,
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        if (options && options.name === 'sidebar.right.pane.tab') panel = component
        return () => undefined
      },
    },
    sidebarRightTabs: {
      register: (descriptor) => {
        tab = descriptor
        return () => undefined
      },
    },
    sidebarRight: { openTab: () => undefined },
  }
  app.apply(ctx)

  assert.ok(tab, 'registers a sidebar tab')
  assert.equal(tab.id, 'dsh-scripts/panel')
  assert.equal(tab.kind, 'dsh-scripts')
  assert.equal(tab.guide.length, 1)
  assert.ok(panel, 'registers the pane component')

  reset()
  const element = panel({})
  const count = walk(element)
  // The registered component is the error boundary wrapping the panel; with
  // effects skipped the walk sees the boundary plus its child. Building that
  // tree at all proves registration and the hook order are sound.
  assert.ok(count >= 2, `registered root renders its children (${count} elements)`)
})
