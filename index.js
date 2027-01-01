/**
 * dsh-compact-turnend — Host half.
 *
 * Compaction is deferred to the end of a DSH turn. On 0.3.x the serial
 * `agent/turn-stopping` event is still inside the open turn, so this plugin can
 * prune first and then compact the older range with the official retained tail.
 * On 0.4.x `turn-stopping` only marks the turn pending; after `agent/status`
 * reaches `idle`, the official `compactNow` handles range selection, checkpoint
 * replacement and recent-message quoting without plugin-side pruning.
 *
 * Retention on the 0.3 path follows the built-in policy:
 *   retainTokens = retainRatio * (contextWindow - reservedCompletionTokens)
 * with the ratio read from the live compaction service when available.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-compact-turnend'
export const inject = ['agentPresets', 'tokenMeter', 'llm']

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const LOG_FILE = path.join(DSH_HOME, 'dsh-compact-turnend.log')
const DEFAULT_RETAIN_RATIO = 0.16
const MAX_BOUNDARY_RETRIES = 40

export const DEFAULT_CONFIG = {
  enabled: true,
  /** Compact once the request reaches this fraction of the model context window. */
  triggerRatio: 0.6,
  /** Override the live compaction retainRatio; null uses the service config. */
  retainRatio: null,
  /** Absolute retained-tail override; null derives it from the official formula. */
  retainTokens: null,
  /** Never compact below this many pressure tokens. */
  minTotalTokens: 100000,
  /** Minimum gap between two attempts in the same session. */
  cooldownMs: 60000,
  /** Resolve everything and log the decision without touching the session. */
  dryRun: false,
  /** Append decisions to ~/.dsh/dsh-compact-turnend.log. */
  debug: false,
  /** Compaction API generation: auto, 0.3, or 0.4. */
  compat: 'auto',
}

export function normalizeConfig(raw) {
  const config = { ...DEFAULT_CONFIG }
  if (!raw || typeof raw !== 'object') return config
  if (typeof raw.enabled === 'boolean') config.enabled = raw.enabled
  if (Number.isFinite(raw.triggerRatio)) {
    config.triggerRatio = Math.min(0.95, Math.max(0.1, raw.triggerRatio))
  }
  if (Number.isFinite(raw.retainRatio)) {
    config.retainRatio = Math.min(0.9, Math.max(0.01, raw.retainRatio))
  }
  if (Number.isInteger(raw.retainTokens) && raw.retainTokens > 0) {
    config.retainTokens = raw.retainTokens
  }
  if (Number.isInteger(raw.minTotalTokens) && raw.minTotalTokens >= 0) {
    config.minTotalTokens = raw.minTotalTokens
  }
  if (Number.isFinite(raw.cooldownMs) && raw.cooldownMs >= 0) {
    config.cooldownMs = raw.cooldownMs
  }
  if (typeof raw.dryRun === 'boolean') config.dryRun = raw.dryRun
  if (typeof raw.debug === 'boolean') config.debug = raw.debug
  if (raw.compat === 'auto' || raw.compat === '0.3' || raw.compat === '0.4') {
    config.compat = raw.compat
  }
  return config
}

/**
 * Official retained-tail budget. An explicit override wins; otherwise the
 * message budget is the context window minus the routed request's completion
 * reserve, matching compaction-basic's `resolveCompactSpec`.
 */
export function computeRetainTokens(input) {
  if (!input || typeof input !== 'object') return null
  if (Number.isInteger(input.retainTokens) && input.retainTokens > 0) return input.retainTokens
  if (!Number.isFinite(input.contextWindow) || input.contextWindow <= 0) return null
  if (!Number.isFinite(input.retainRatio) || input.retainRatio <= 0) return null
  const reserved = Number.isFinite(input.reservedCompletionTokens)
    ? Math.max(0, input.reservedCompletionTokens)
    : 0
  const messageBudget = input.contextWindow - reserved
  if (messageBudget <= 0) return null
  return Math.floor(messageBudget * input.retainRatio)
}

export function shouldCompact(input) {
  if (!input || !input.enabled) return false
  if (!Number.isFinite(input.pressureTokens) || !Number.isFinite(input.contextWindow)) return false
  if (input.contextWindow <= 0) return false
  if (input.pressureTokens < (input.minTotalTokens || 0)) return false
  return input.pressureTokens / input.contextWindow >= input.ratio
}

/**
 * Pick the compaction API generation. 0.4 carries the checkpoint fields
 * (`retainTail` / `quoteTokens`) on the live compaction config; 0.3 does not.
 */
export function selectCompat(configured, compactionConfig) {
  if (configured === '0.3' || configured === '0.4') return configured
  if (compactionConfig && typeof compactionConfig === 'object'
    && ('retainTail' in compactionConfig || 'quoteTokens' in compactionConfig)) {
    return '0.4'
  }
  return '0.3'
}

export function createGuardState() {
  return {
    compactionActive: false,
    pluginCompacting: false,
    officialAttemptedThisTurn: false,
    officialFailedThisTurn: false,
    pluginAttemptedThisTurn: false,
    pendingTaskEnd: false,
    pendingTurn: null,
    lastTurnStoppingTurn: null,
    cooldownUntil: 0,
  }
}

export function canAttempt(state, input) {
  if (!state || !input || !input.enabled) return false
  if (input.isSubagent) return false
  if (state.compactionActive || state.officialAttemptedThisTurn || state.pluginAttemptedThisTurn) return false
  if (!Number.isFinite(input.now) || state.cooldownUntil > input.now) return false
  return shouldCompact({
    enabled: true,
    pressureTokens: input.pressureTokens,
    contextWindow: input.contextWindow,
    minTotalTokens: input.minTotalTokens,
    ratio: input.ratio,
  })
}

/**
 * Decide what a turn-stopping event should do: nothing, mark a pending
 * turn-end (0.4), or compact now (0.3). The event can fire more than once
 * for one turn; only the first decision for that turn is used.
 */
export function planTurnEnd(state, turn, input) {
  if (!state || !input || !Number.isFinite(turn)) return 'none'
  if (state.lastTurnStoppingTurn === turn) return 'none'
  state.lastTurnStoppingTurn = turn
  if (!canAttempt(state, input)) return 'none'
  if (input.compat === '0.4') {
    state.pendingTaskEnd = true
    state.pendingTurn = turn
    return 'pending'
  }
  return 'compact'
}

export function consumePendingTurn(state) {
  if (!state || !state.pendingTaskEnd) return null
  const turn = state.pendingTurn
  state.pendingTaskEnd = false
  state.pendingTurn = null
  return turn
}

export function reduceGuardEvent(state, event) {
  if (!state || !event) return state
  const data = event.data || {}
  if (event.type === 'turn/start') {
    state.officialAttemptedThisTurn = false
    state.officialFailedThisTurn = false
    state.pluginAttemptedThisTurn = false
    state.pendingTaskEnd = false
    state.pendingTurn = null
    state.lastTurnStoppingTurn = null
    return state
  }
  if (event.type === 'compaction/start') {
    state.compactionActive = true
    if (!state.pluginCompacting && data.turn !== null && data.turn !== undefined) {
      state.officialAttemptedThisTurn = true
    }
    return state
  }
  if (event.type === 'compaction/end') {
    state.compactionActive = false
    if (!state.pluginCompacting && data.turn !== null && data.turn !== undefined && data.error) {
      state.officialFailedThisTurn = true
    }
    return state
  }
  return state
}

/**
 * Keep a recent tail of `retainTokens` and return the surface-position range
 * before it. Node 0 is skipped when it is a system/message (the compaction
 * checkpoint is never inside a range).
 */
export function proposeRange(surface, priced, retainTokens, headIsSystem) {
  if (!Array.isArray(surface) || !Array.isArray(priced)) return null
  if (surface.length === 0 || priced.length !== surface.length) return null
  for (let index = 0; index < surface.length; index += 1) {
    if (!priced[index] || priced[index].seq !== surface[index]) return null
  }
  if (!Number.isFinite(retainTokens) || retainTokens <= 0) return null
  const firstIndex = headIsSystem ? 1 : 0
  let accumulated = 0
  let keepIndex = surface.length
  for (let index = surface.length - 1; index >= 0; index -= 1) {
    accumulated += Number(priced[index].tokens) || 0
    keepIndex = index
    if (accumulated >= retainTokens) break
  }
  if (keepIndex <= firstIndex) return null
  return {
    startIdx: firstIndex,
    endIdx: keepIndex - 1,
    start: surface[firstIndex],
    end: surface[keepIndex - 1],
    retained: accumulated,
  }
}

function logLine(config, message) {
  if (!config || !config.debug) return
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`)
  } catch {
    // Debug logging must never affect the Host.
  }
}

function measurePressure(ctx, session) {
  try {
    const pressure = ctx.tokenMeter.contextPressure(session)
    if (pressure
      && Number.isFinite(pressure.pressureTokens)
      && Number.isFinite(pressure.contextWindow)) {
      return pressure
    }
  } catch {
    // Fall through to the measurement-based fallback.
  }
  return null
}

async function fallbackPressure(ctx, session) {
  try {
    const measurement = ctx.tokenMeter.measure(session)
    const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
    const target = header && header.config
    if (!measurement || !target) return null
    const info = await ctx.llm.resolveModelInfo(target.provider, target.model)
    const contextWindow = info && info.context ? info.context.contextWindow : undefined
    if (!Number.isFinite(contextWindow)) return null
    return { pressureTokens: measurement.totalTokens, contextWindow }
  } catch {
    return null
  }
}

async function compactTurnend(ctx, agent, config, signal, pressure) {
  const session = agent.session
  const compaction = ctx.agentPresets.serviceFor(agent, 'compaction')
  if (!compaction || typeof compaction.compactRegion !== 'function') {
    logLine(config, 'skip: compaction service unavailable')
    return
  }
  const pruner = ctx.agentPresets.serviceFor(agent, 'toolResultPruner')
  if (!config.dryRun && pruner && typeof pruner.pruneSession === 'function') {
    try {
      const pruned = pruner.pruneSession(session)
      logLine(config, `pruned count=${pruned && pruned.pruned ? pruned.pruned.length : '?'}`)
    } catch (error) {
      logLine(config, `prune failed: ${error && error.message}`)
    }
  }
  const measurement = ctx.tokenMeter.measure(session)
  const surface = Array.from(session.surface.nodes)
  if (!measurement || !Array.isArray(measurement.nodes)) {
    logLine(config, 'skip: no measurement')
    return
  }
  let headIsSystem = false
  try {
    const head = session.eventAt(surface[0])
    headIsSystem = Boolean(head && head.type === 'system/message')
  } catch {
    // Treat an unreadable head as non-system; the service validates the range.
  }
  const policy = compaction.config && typeof compaction.config === 'object' ? compaction.config : {}
  const retainRatio = config.retainRatio
    ?? (Number.isFinite(policy.retainRatio) ? policy.retainRatio : DEFAULT_RETAIN_RATIO)
  const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined
  const target = header && header.config
  if (!target || !target.provider || !target.model) {
    logLine(config, 'skip: no routed target')
    return
  }
  let info
  try {
    info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
  } catch (error) {
    logLine(config, `skip: model info failed ${error && error.message}`)
    return
  }
  const contextWindow = info && info.context ? info.context.contextWindow : undefined
  if (!Number.isFinite(contextWindow)) {
    logLine(config, 'skip: no context window')
    return
  }
  const reserved = target.maxTokens !== undefined
    ? target.maxTokens
    : (Number.isFinite(info.defaultMaxTokens) ? info.defaultMaxTokens : 0)
  const retainTokens = computeRetainTokens({
    contextWindow,
    reservedCompletionTokens: reserved,
    retainRatio,
    retainTokens: config.retainTokens,
  })
  if (!retainTokens) {
    logLine(config, 'skip: no retain budget')
    return
  }
  const proposal = proposeRange(surface, measurement.nodes, retainTokens, headIsSystem)
  if (!proposal) {
    logLine(config, 'skip: no safe range')
    return
  }
  logLine(
    config,
    `begin ${session.id} window=${contextWindow} reserved=${reserved}`
    + ` total=${measurement.totalTokens}`
    + ` fill=${pressure ? (pressure.pressureTokens / pressure.contextWindow).toFixed(3) : '?'}`
    + ` retain=${retainTokens} startIdx=${proposal.startIdx} endIdx=${proposal.endIdx}`
    + ` retained=${proposal.retained}`,
  )
  if (config.dryRun) {
    logLine(config, 'dry-run: not compacting')
    return
  }
  let endIdx = proposal.endIdx
  for (let attempt = 0; attempt <= MAX_BOUNDARY_RETRIES; attempt += 1) {
    if (endIdx <= proposal.startIdx) break
    try {
      await compaction.compactRegion(surface[proposal.startIdx], surface[endIdx], agent, signal)
      const after = ctx.tokenMeter.measure(session)
      logLine(config, `ok ${session.id} endIdx=${endIdx} attempt=${attempt} after=${after && after.totalTokens}`)
      return
    } catch (error) {
      const message = String((error && error.message) || error)
      logLine(config, `rejected endIdx=${endIdx}: ${message}`)
      if (message.includes('start seq')) return
      endIdx -= 1
    }
  }
  logLine(config, `gave up ${session.id}`)
}

async function compactNowTurnend(ctx, agent, config, signal, pressure) {
  const compaction = ctx.agentPresets.serviceFor(agent, 'compaction')
  if (!compaction || typeof compaction.compactNow !== 'function') {
    logLine(config, 'skip: compactNow unavailable')
    return
  }
  const session = agent.session
  const fill = pressure && Number.isFinite(pressure.contextWindow) && pressure.contextWindow > 0
    ? (pressure.pressureTokens / pressure.contextWindow).toFixed(3)
    : '?'
  logLine(config, `compactNow begin ${session && session.id} fill=${fill}`)
  if (config.dryRun) {
    logLine(config, 'dry-run: not compacting')
    return
  }
  const result = await compaction.compactNow(agent, signal)
  logLine(config, `compactNow ok ${session && session.id} result=${result ? 'yes' : 'null'}`)
}

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  if (!config.enabled) return

  const subagentSessions = new Set()
  const sessionStates = new Map()
  const pendingSignals = new Map()

  function stateFor(sessionId) {
    let state = sessionStates.get(sessionId)
    if (!state) {
      state = createGuardState()
      sessionStates.set(sessionId, state)
    }
    return state
  }

  function dropSession(sessionId) {
    sessionStates.delete(sessionId)
    pendingSignals.delete(sessionId)
  }

  ctx.on('subagent/start', (info) => {
    if (info && info.id) subagentSessions.add(info.id)
  })
  ctx.on('subagent/end', (info) => {
    if (info && info.id) subagentSessions.delete(info.id)
  })
  ctx.on('session/disposed', (session) => {
    if (session && session.id) {
      subagentSessions.delete(session.id)
      dropSession(session.id)
    }
  })
  ctx.on('session/event', (session, event) => {
    if (!session || !session.id || !event) return
    reduceGuardEvent(stateFor(session.id), event)
    if (event.type === 'turn/start') pendingSignals.delete(session.id)
  })

  async function readPressure(session) {
    let pressure = measurePressure(ctx, session)
    if (!pressure) pressure = await fallbackPressure(ctx, session)
    return pressure
  }

  function fillOf(pressure) {
    return pressure && Number.isFinite(pressure.contextWindow) && pressure.contextWindow > 0
      ? (pressure.pressureTokens / pressure.contextWindow).toFixed(3)
      : '?'
  }

  const onTurnStopping = async (payload) => {
    try {
      const agent = payload && payload.agent
      const signal = payload && payload.signal
      const session = agent && agent.session
      if (!agent || !session || !session.id) return
      if (signal && signal.aborted) {
        logLine(config, `skip: aborted turn=${payload.turn}`)
        return
      }
      if (subagentSessions.has(agent.id)) {
        logLine(config, `skip: subagent turn=${payload.turn}`)
        return
      }
      const state = stateFor(session.id)
      const compaction = ctx.agentPresets.serviceFor(agent, 'compaction')
      if (!compaction) {
        logLine(config, 'skip: compaction service unavailable')
        return
      }
      const compat = selectCompat(config.compat, compaction.config)
      if (compat === '0.4' && typeof compaction.compactNow !== 'function') {
        logLine(config, 'skip: compactNow unavailable')
        return
      }
      const pressure = await readPressure(session)
      if (!pressure) {
        logLine(config, 'skip: no pressure')
        return
      }
      const now = Date.now()
      const action = planTurnEnd(state, payload.turn, {
        enabled: config.enabled,
        isSubagent: subagentSessions.has(agent.id),
        compat,
        pressureTokens: pressure.pressureTokens,
        contextWindow: pressure.contextWindow,
        minTotalTokens: config.minTotalTokens,
        ratio: config.triggerRatio,
        now,
      })
      if (action === 'none') {
        logLine(
          config,
          `skip: guard turn=${payload.turn} fill=${fillOf(pressure)} compat=${compat}`
          + ` official=${state.officialAttemptedThisTurn} active=${state.compactionActive}`
          + ` plugin=${state.pluginAttemptedThisTurn} cooldown=${state.cooldownUntil > now}`,
        )
        return
      }
      if (action === 'pending') {
        pendingSignals.set(session.id, { signal, pressure })
        logLine(config, `pending turn=${payload.turn} fill=${fillOf(pressure)}`)
        return
      }
      state.cooldownUntil = now + config.cooldownMs
      state.pluginAttemptedThisTurn = true
      state.pluginCompacting = true
      try {
        await compactTurnend(ctx, agent, config, signal, pressure)
      } finally {
        state.pluginCompacting = false
      }
    } catch (error) {
      logLine(config, `turn-stopping failed: ${error && error.message}`)
    }
  }

  const onStatus = async (payload) => {
    try {
      const agent = payload && payload.agent
      const session = agent && agent.session
      if (!agent || !session || !session.id) return
      if (!payload || payload.status !== 'idle') return
      if (subagentSessions.has(agent.id)) return
      const state = stateFor(session.id)
      const pendingTurn = consumePendingTurn(state)
      const pending = pendingSignals.get(session.id)
      pendingSignals.delete(session.id)
      if (pendingTurn === null) return
      const pendingSignal = pending && pending.signal
      if (pendingSignal && pendingSignal.aborted) {
        logLine(config, `turn-end skip: signal aborted turn=${pendingTurn}`)
        return
      }
      const compaction = ctx.agentPresets.serviceFor(agent, 'compaction')
      if (!compaction) {
        logLine(config, 'turn-end skip: compaction service unavailable')
        return
      }
      const compat = selectCompat(config.compat, compaction.config)
      if (compat !== '0.4') {
        logLine(config, `turn-end skip: compat=${compat}`)
        return
      }
      if (typeof compaction.compactNow !== 'function') {
        logLine(config, 'turn-end skip: compactNow unavailable')
        return
      }
      // `agent/status` is an emit, not awaited. Measure synchronously and call
      // compactNow without an intervening await so its maintenance lock starts
      // before the next user message can enter the agent.
      const pressure = measurePressure(ctx, session) || (pending && pending.pressure)
      if (!pressure) {
        logLine(config, 'turn-end skip: no pressure')
        return
      }
      const now = Date.now()
      if (!canAttempt(state, {
        enabled: config.enabled,
        isSubagent: false,
        pressureTokens: pressure.pressureTokens,
        contextWindow: pressure.contextWindow,
        minTotalTokens: config.minTotalTokens,
        ratio: config.triggerRatio,
        now,
      })) {
        logLine(config, `turn-end skip: guard turn=${pendingTurn}`)
        return
      }
      state.cooldownUntil = now + config.cooldownMs
      state.pluginAttemptedThisTurn = true
      state.pluginCompacting = true
      try {
        await compactNowTurnend(
          ctx,
          agent,
          config,
          pendingSignal || new AbortController().signal,
          pressure,
        )
      } finally {
        state.pluginCompacting = false
      }
    } catch (error) {
      logLine(config, `status idle failed: ${error && error.message}`)
    }
  }

  ctx.on('agent/turn-stopping', onTurnStopping)
  ctx.on('agent/status', onStatus)
}

export default {
  name,
  inject,
  apply,
  normalizeConfig,
  computeRetainTokens,
  shouldCompact,
  proposeRange,
  selectCompat,
  createGuardState,
  canAttempt,
  planTurnEnd,
  consumePendingTurn,
  reduceGuardEvent,
}
