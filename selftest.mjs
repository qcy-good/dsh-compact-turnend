/**
 * Self test for dsh-compact-turnend.
 *
 *   node selftest.mjs
 *
 * Covers config normalization, the official retained-tail formula, the trigger
 * predicate, surface-position range selection, guard state, and one handler-level
 * turn-stopping flow with a mocked Host context. No Host, no session, no network.
 */
import assert from 'node:assert/strict'

import {
  DEFAULT_CONFIG,
  apply,
  canAttempt,
  computeRetainTokens,
  consumePendingTurn,
  createGuardState,
  normalizeConfig,
  planTurnEnd,
  proposeRange,
  reduceGuardEvent,
  selectCompat,
  shouldCompact,
} from './index.js'

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log(`ok ${passed} - ${name}`)
}

check('defaults', () => {
  const config = normalizeConfig({})
  assert.deepEqual(config, DEFAULT_CONFIG)
})

check('clamps triggerRatio and retainRatio, keeps explicit retainTokens', () => {
  assert.equal(normalizeConfig({ triggerRatio: 0.99 }).triggerRatio, 0.95)
  assert.equal(normalizeConfig({ triggerRatio: 0.01 }).triggerRatio, 0.1)
  assert.equal(normalizeConfig({ retainRatio: 0.99 }).retainRatio, 0.9)
  assert.equal(normalizeConfig({ retainTokens: 150000 }).retainTokens, 150000)
  assert.equal(normalizeConfig({ retainTokens: -1 }).retainTokens, null)
})

check('official retain formula matches the live model values', () => {
  assert.equal(computeRetainTokens({
    contextWindow: 1048576,
    reservedCompletionTokens: 256000,
    retainRatio: 0.16,
  }), 126812)
})

check('retain override and invalid inputs', () => {
  assert.equal(computeRetainTokens({
    contextWindow: 1048576,
    reservedCompletionTokens: 256000,
    retainRatio: 0.16,
    retainTokens: 150000,
  }), 150000)
  assert.equal(computeRetainTokens({ contextWindow: 0, retainRatio: 0.16 }), null)
  assert.equal(computeRetainTokens({ contextWindow: 1048576, retainRatio: 0 }), null)
  assert.equal(computeRetainTokens({
    contextWindow: 1000,
    reservedCompletionTokens: 2000,
    retainRatio: 0.16,
  }), null)
})

check('trigger predicate', () => {
  const base = {
    enabled: true,
    contextWindow: 1048576,
    minTotalTokens: 100000,
    ratio: 0.6,
  }
  assert.equal(shouldCompact({ ...base, pressureTokens: 629146 }), true)
  assert.equal(shouldCompact({ ...base, pressureTokens: 629145 }), false)
  assert.equal(shouldCompact({ ...base, pressureTokens: 600000 }), false)
  assert.equal(shouldCompact({ ...base, pressureTokens: 650000, minTotalTokens: 700000 }), false)
  assert.equal(shouldCompact({ ...base, pressureTokens: 650000, enabled: false }), false)
  assert.equal(shouldCompact({ ...base, pressureTokens: NaN }), false)
  assert.equal(shouldCompact({ ...base, pressureTokens: 650000, contextWindow: 0 }), false)
})

const surface = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]
const priced = surface.map((seq) => ({ seq, tokens: 100 }))

check('range keeps the priced tail before it', () => {
  const range = proposeRange(surface, priced, 300, false)
  assert.deepEqual(range, { startIdx: 0, endIdx: 6, start: 100, end: 106, retained: 300 })
})

check('range skips a system head', () => {
  const range = proposeRange(surface, priced, 300, true)
  assert.deepEqual(range, { startIdx: 1, endIdx: 6, start: 101, end: 106, retained: 300 })
})

check('range overshoots to the whole node that crosses the budget', () => {
  const range = proposeRange(surface, priced, 150, true)
  assert.deepEqual(range, { startIdx: 1, endIdx: 7, start: 101, end: 107, retained: 200 })
})

check('range is null when the whole surface fits in the tail', () => {
  assert.equal(proposeRange(surface, priced, 1200, false), null)
  assert.equal(proposeRange(surface, priced, 1000, true), null)
})

check('range rejects invalid budgets and surfaces', () => {
  assert.equal(proposeRange(surface, priced, 0, false), null)
  assert.equal(proposeRange(surface, priced, -1, false), null)
  assert.equal(proposeRange([], [], 100, false), null)
  assert.equal(proposeRange(surface, priced.slice(1), 100, false), null)
  assert.equal(proposeRange(surface, priced.map((node, index) => ({ ...node, seq: node.seq + (index === 0 ? 1 : 0) })), 100, false), null)
  assert.equal(proposeRange(null, priced, 100, false), null)
  assert.equal(proposeRange(surface, null, 100, false), null)
})

check('missing node tokens count as zero', () => {
  const blank = surface.map((seq) => ({ seq }))
  assert.equal(proposeRange(surface, blank, 100, true), null)
})

check('compat defaults and normalization', () => {
  assert.equal(normalizeConfig({}).compat, 'auto')
  assert.equal(normalizeConfig({ compat: '0.4' }).compat, '0.4')
  assert.equal(normalizeConfig({ compat: '0.3' }).compat, '0.3')
  assert.equal(normalizeConfig({ compat: 'bad' }).compat, 'auto')
})

check('compat selection uses the live compaction config shape', () => {
  assert.equal(selectCompat('auto', { retainRatio: 0.16 }), '0.3')
  assert.equal(selectCompat('auto', { retainTail: false, quoteTokens: 32768 }), '0.4')
  assert.equal(selectCompat('auto', { quoteTokens: 1 }), '0.4')
  assert.equal(selectCompat('0.3', { retainTail: false }), '0.3')
  assert.equal(selectCompat('0.4', { retainRatio: 0.16 }), '0.4')
})

const guardBase = {
  enabled: true,
  isSubagent: false,
  pressureTokens: 650000,
  contextWindow: 1048576,
  minTotalTokens: 100000,
  ratio: 0.6,
  now: 1000,
}

check('guard blocks active, official, plugin and cooldown attempts', () => {
  const state = createGuardState()
  assert.equal(canAttempt(state, guardBase), true)
  state.compactionActive = true
  assert.equal(canAttempt(state, guardBase), false)
  state.compactionActive = false
  state.officialAttemptedThisTurn = true
  assert.equal(canAttempt(state, guardBase), false)
  state.officialAttemptedThisTurn = false
  state.pluginAttemptedThisTurn = true
  assert.equal(canAttempt(state, guardBase), false)
  state.pluginAttemptedThisTurn = false
  state.cooldownUntil = 1001
  assert.equal(canAttempt(state, guardBase), false)
  state.cooldownUntil = 0
  assert.equal(canAttempt(state, { ...guardBase, isSubagent: true }), false)
  assert.equal(canAttempt(state, { ...guardBase, pressureTokens: 1000 }), false)
})

check('guard separates official, manual and plugin compactions', () => {
  const official = createGuardState()
  reduceGuardEvent(official, { type: 'compaction/start', data: { turn: 3 } })
  assert.equal(official.compactionActive, true)
  assert.equal(official.officialAttemptedThisTurn, true)
  reduceGuardEvent(official, { type: 'compaction/end', data: { turn: 3, error: 'boom' } })
  assert.equal(official.compactionActive, false)
  assert.equal(official.officialFailedThisTurn, true)
  assert.equal(canAttempt(official, guardBase), false)
  reduceGuardEvent(official, { type: 'turn/start', data: { turn: 4 } })
  assert.equal(official.officialAttemptedThisTurn, false)
  assert.equal(official.officialFailedThisTurn, false)
  assert.equal(canAttempt(official, guardBase), true)

  const manual = createGuardState()
  reduceGuardEvent(manual, { type: 'compaction/start', data: { turn: null } })
  assert.equal(manual.officialAttemptedThisTurn, false)
  assert.equal(manual.compactionActive, true)
  reduceGuardEvent(manual, { type: 'compaction/end', data: { turn: null, error: 'boom' } })
  assert.equal(manual.compactionActive, false)
  assert.equal(manual.officialFailedThisTurn, false)
  assert.equal(canAttempt(manual, guardBase), true)

  const plugin = createGuardState()
  plugin.pluginCompacting = true
  reduceGuardEvent(plugin, { type: 'compaction/start', data: { turn: 5 } })
  assert.equal(plugin.officialAttemptedThisTurn, false)
  reduceGuardEvent(plugin, { type: 'compaction/end', data: { turn: 5, error: 'boom' } })
  assert.equal(plugin.officialFailedThisTurn, false)
})

check('turn-stopping plans one action per turn and 0.4 pending is consumed at idle', () => {
  const direct = createGuardState()
  assert.equal(planTurnEnd(direct, 1, guardBase), 'compact')
  assert.equal(planTurnEnd(direct, 1, guardBase), 'none')

  const pending = createGuardState()
  assert.equal(planTurnEnd(pending, 7, { ...guardBase, compat: '0.4' }), 'pending')
  assert.equal(pending.pendingTaskEnd, true)
  assert.equal(planTurnEnd(pending, 7, { ...guardBase, compat: '0.4' }), 'none')
  assert.equal(consumePendingTurn(pending), 7)
  assert.equal(pending.pendingTaskEnd, false)
  assert.equal(consumePendingTurn(pending), null)

  const nextTurn = createGuardState()
  nextTurn.lastTurnStoppingTurn = 1
  reduceGuardEvent(nextTurn, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(nextTurn.lastTurnStoppingTurn, null)
  assert.equal(planTurnEnd(nextTurn, 2, guardBase), 'compact')
})

async function checkAsync(name, fn) {
  await fn()
  passed += 1
  console.log(`ok ${passed} - ${name}`)
}

await checkAsync('handler skips turn-stopping during a manual compaction, then resumes after it ends', async () => {
  const handlers = new Map()
  let compactNowCalls = 0
  const pressure = { pressureTokens: 50000, contextWindow: 100000 }
  const session = { id: 'selftest-session' }
  const agent = { id: 'selftest-agent', session }
  const compaction = {
    config: { retainTail: false, quoteTokens: 32768 },
    async compactNow() {
      compactNowCalls += 1
      return {}
    },
  }
  const ctx = {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(fn)
    },
    agentPresets: {
      serviceFor(_agent, name) {
        return name === 'compaction' ? compaction : undefined
      },
    },
    tokenMeter: {
      contextPressure() {
        return pressure
      },
    },
    llm: {},
  }
  apply(ctx, {
    enabled: true,
    triggerRatio: 0.1,
    minTotalTokens: 1000,
    cooldownMs: 0,
    dryRun: false,
    debug: false,
    compat: 'auto',
  })
  const emit = async (name, ...args) => {
    for (const fn of handlers.get(name) ?? []) await fn(...args)
  }

  await emit('session/event', session, { type: 'compaction/start', data: { turn: null } })
  await emit('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
  assert.equal(compactNowCalls, 0)

  await emit('session/event', session, { type: 'compaction/end', data: { turn: null } })
  await emit('agent/turn-stopping', { agent, turn: 2, signal: new AbortController().signal })
  await emit('agent/status', { agent, status: 'idle' })
  assert.equal(compactNowCalls, 1)
})

console.log(`\nselftest: ${passed} passed`)
