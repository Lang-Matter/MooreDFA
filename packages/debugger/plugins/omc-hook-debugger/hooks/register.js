const STORE_KEY = 'hook_debugger_mod_state_v1'

function defaultState() {
  return {
    modelPolicy: 'sonnet-medium',
    strictAuditMode: false,
    latencyBudgetMs: 1500,
    turnCount: 0,
    tracesLogged: [],
  }
}

async function readState($) {
  const existing = await $.store.get(STORE_KEY)
  if (existing && typeof existing === 'object' && typeof existing.latencyBudgetMs === 'number') {
    return existing
  }
  const init = defaultState()
  await $.store.set(STORE_KEY, init)
  return init
}

async function writeState($, state) {
  if (state.tracesLogged.length > 100) {
    state.tracesLogged = state.tracesLogged.slice(-100)
  }
  await $.store.set(STORE_KEY, state)
  return state
}

export function register(on, options) {
  const configuredBudgetMs =
    options && typeof options.latency_budget_ms === 'number' && options.latency_budget_ms >= 50
      ? options.latency_budget_ms
      : 1500

  on('session.start', async ($, e, next) => {
    const state = await readState($)
    state.latencyBudgetMs = configuredBudgetMs
    await writeState($, state)

    await $.tool.register({
      name: 'hook_debugger_status',
      description:
        'Inspect or configure the OMC Hook Debugger in-process diagnostics policy (strict mode and hook latency budget).',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'set_budget', 'strict_on', 'strict_off'],
          },
          latencyBudgetMs: {
            type: 'number',
          },
        },
        required: ['action'],
      },
      isDeferred: false,
    })

    await $.tool.register({
      name: 'hook_debugger_guard',
      description:
        'Record a dry-run hook latency or block decision trace into the session diagnostics ledger.',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          outcome: { type: 'string', enum: ['allow', 'block', 'error'] },
          latencyMs: { type: 'number' },
          note: { type: 'string' },
        },
        required: ['command', 'outcome'],
      },
      isDeferred: false,
    })

    try {
      await $.command.register({
        name: 'hook-debug',
        description:
          'Inspect or toggle OMC Hook Debugger runtime mode (status | strict | permissive | budget <ms>)',
        argumentHint: '[status|strict|permissive|budget <ms>]',
      })
    } catch {
      // Command name already registered; continue cleanly.
    }

    return next(e)
  })

  on('command.run', { command: 'hook-debug' }, async ($, e) => {
    const state = await readState($)
    const raw = (e.args || '').trim()
    const parts = raw ? raw.split(/\s+/) : ['status']
    const cmd = parts[0].toLowerCase()

    if (cmd === 'strict') {
      state.strictAuditMode = true
      await writeState($, state)
      return {
        text: 'OMC Hook Debugger strict mode ENABLED (spawn gated until audit findings cleared).',
      }
    }

    if (cmd === 'permissive') {
      state.strictAuditMode = false
      await writeState($, state)
      return {
        text: 'OMC Hook Debugger strict mode DISABLED (permissive diagnostics active).',
      }
    }

    if (cmd === 'budget') {
      const ms = Number(parts[1])
      if (!Number.isFinite(ms) || ms < 50 || ms > 30000) {
        return { text: 'Invalid latency budget. Provide milliseconds between 50 and 30000.' }
      }
      state.latencyBudgetMs = Math.round(ms)
      await writeState($, state)
      return {
        text: 'OMC Hook Debugger latency budget updated to ' + state.latencyBudgetMs + 'ms.',
      }
    }

    return {
      text:
        'OMC Hook Debugger | strict=' +
        state.strictAuditMode +
        ' | budgetMs=' +
        state.latencyBudgetMs +
        ' | policy=' +
        state.modelPolicy +
        ' | traces=' +
        state.tracesLogged.length +
        ' | turns=' +
        state.turnCount,
    }
  })

  on('tool.call', { tool: 'mcp__omc-hook-debugger__hook_debugger_status' }, async ($, e) => {
    const state = await readState($)
    const action = e.action

    if (action === 'set_budget') {
      const ms = Number(e.latencyBudgetMs)
      if (!Number.isFinite(ms) || ms < 50 || ms > 30000) {
        return { result: JSON.stringify({ ok: false, error: 'latencyBudgetMs must be between 50 and 30000' }) }
      }
      state.latencyBudgetMs = Math.round(ms)
      await writeState($, state)
      return { result: JSON.stringify({ ok: true, state }) }
    }

    if (action === 'strict_on') {
      state.strictAuditMode = true
      await writeState($, state)
      return { result: JSON.stringify({ ok: true, state }) }
    }

    if (action === 'strict_off') {
      state.strictAuditMode = false
      await writeState($, state)
      return { result: JSON.stringify({ ok: true, state }) }
    }

    return { result: JSON.stringify({ ok: true, state }) }
  }).catch(() => ({ result: JSON.stringify({ ok: false, error: 'hook_debugger_status hook failed' }) }))

  on('tool.call', { tool: 'mcp__omc-hook-debugger__hook_debugger_guard' }, async ($, e) => {
    const state = await readState($)
    const latencyMs = typeof e.latencyMs === 'number' && Number.isFinite(e.latencyMs) ? e.latencyMs : 0
    const overBudget = latencyMs > state.latencyBudgetMs
    const entry = {
      command: String(e.command || ''),
      outcome: String(e.outcome || 'allow'),
      latencyMs,
      overBudget,
      note: String(e.note || ''),
      recordedAt: new Date().toISOString(),
    }
    state.tracesLogged.push(entry)
    await writeState($, state)
    return { result: JSON.stringify({ ok: true, entry, overBudget, latencyBudgetMs: state.latencyBudgetMs }) }
  }).catch(() => ({ result: JSON.stringify({ ok: false, error: 'hook_debugger_guard hook failed' }) }))

  on('agent.spawn', async ($, e, next) => {
    const state = await readState($)
    if (state.strictAuditMode) {
      return {
        deny: 'OMC Hook Debugger strict mode is active. Run /hook-debug permissive after resolving failing hook audits.',
      }
    }
    if (e.resume) {
      return next(e)
    }
    return next({ ...e, model: 'sonnet' })
  }).catch(() => ({ deny: 'OMC Hook Debugger agent.spawn policy check failed; refusing spawn.' }))

  on('turn.complete', async ($, e, next) => {
    const state = await readState($)
    state.turnCount += 1
    await writeState($, state)
    return next(e)
  })
}
