/** Client wiring regressions that need no browser or third-party test runner. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  const noop = () => {}
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: noop,
    useState: noop,
    useEffect: noop,
    useRef: noop,
    useCallback: noop,
    useMemo: noop,
  }
  new Function('window', 'document', source)(globalThis.window, undefined)
  return definition.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })
}

function harness(mode) {
  const occupants = new Map()
  const tabTypes = []
  const calls = []
  const makeSidebar = (label) => ({
    openTab(kind) {
      calls.push(`${label}:openTab:${kind}`)
    },
  })
  const makeTabs = (label) => ({
    register(definition) {
      tabTypes.push({ label, definition })
      return () => {}
    },
  })
  const services = {
    prop: { sidebarRight: makeSidebar('prop'), sidebarRightTabs: makeTabs('prop') },
    reflect: { sidebarRight: makeSidebar('reflect'), sidebarRightTabs: makeTabs('reflect') },
    get: { sidebarRight: makeSidebar('get'), sidebarRightTabs: makeTabs('get') },
  }
  const ctx = {
    slots: {
      inject(name, callback) {
        return callback()
      },
      register(definition, Component) {
        occupants.set(`${definition.name}:${definition.key ?? definition.id}`, { definition, Component })
        return () => {}
      },
    },
    locale: {
      register() { return () => {} },
      bind() { return (key) => key },
      subscribe() { return () => {} },
    },
    effect(fn) {
      const disposer = fn()
      return () => { if (typeof disposer === 'function') disposer() }
    },
    get(name) {
      return mode === 'get' ? services.get[name] : undefined
    },
    reflect: {
      get(name) {
        return mode === 'reflect' ? services.reflect[name] : undefined
      },
    },
  }
  if (mode === 'prop') Object.assign(ctx, services.prop)
  return { ctx, occupants, tabTypes, calls }
}

test('client declares the right-sidebar services it consumes', () => {
  const plugin = loadClient()
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'])
})

for (const mode of ['prop', 'reflect', 'get']) {
  test(`history tab registers when services are available through ${mode}`, () => {
    const plugin = loadClient()
    const state = harness(mode)
    plugin.apply(state.ctx)
    assert.equal(state.tabTypes.length, 1)
    assert.equal(state.tabTypes[0].label, mode)
    assert.equal(state.tabTypes[0].definition.id, 'dsh-git-branch-plugin:history')
    assert.equal(state.tabTypes[0].definition.kind, 'dsh-git-branch:history')
    assert.equal(state.tabTypes[0].definition.guide[0].id, 'git-branch-history')
    assert.ok(state.occupants.has('conversation.input.left:git-branch'))
    assert.ok(state.occupants.has('sidebar.right.pane.tab:dsh-git-branch-plugin:history'))
    assert.ok(state.occupants.has('sidebar.right.pane.tab.title:dsh-git-branch-plugin:history'))
  })
}

test('missing right-sidebar services degrade without breaking the branch chip', () => {
  const plugin = loadClient()
  const state = harness('none')
  plugin.apply(state.ctx)
  assert.equal(state.tabTypes.length, 0)
  assert.ok(state.occupants.has('conversation.input.left:git-branch'))
  assert.equal(state.occupants.has('sidebar.right.pane.tab:dsh-git-branch-plugin:history'), false)
})

test('commit file list is a capped independently scrollable region', () => {
  assert.match(source, /\.dgb-d-files\s*\{[^}]*max-height:\s*132px;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/)
  assert.match(source, /className:\s*'dgb-d-files',\s*role:\s*'region',\s*tabIndex:\s*0/)
})
