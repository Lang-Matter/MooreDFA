const STORE_KEY = 'cdp_xray_debugger_state_v1'

function defaultState() {
  return {
    modelPolicy: 'sonnet-medium',
    targetUrl: '',
    overflowBudget: 0,
    smallHitBudget: 0,
    turnCount: 0,
    inspections: [],
    lastTelemetry: null,
  }
}

async function readState($) {
  const existing = await $.store.get(STORE_KEY)
  if (existing && typeof existing === 'object' && Array.isArray(existing.inspections)) {
    return existing
  }
  const init = defaultState()
  await $.store.set(STORE_KEY, init)
  return init
}

async function writeState($, state) {
  if (state.inspections.length > 50) {
    state.inspections = state.inspections.slice(-50)
  }
  await $.store.set(STORE_KEY, state)
  return state
}

export function register(on, options) {
  const defaultOverflowBudget =
    options && typeof options.overflow_budget === 'number' && options.overflow_budget >= 0
      ? options.overflow_budget
      : 0

  on('session.start', async ($, e, next) => {
    const state = await readState($)
    state.overflowBudget = defaultOverflowBudget
    await writeState($, state)

    await $.tool.register({
      name: 'cdp_xray_session_note',
      description:
        'Record live Chrome DevTools Protocol (CDP) X-Ray telemetry from cdp_xray_url or cdp_trace_interaction into the Claude Code Pane HUD.',
      inputSchema: {
        type: 'object',
        properties: {
          snapshotId: { type: 'string' },
          url: { type: 'string' },
          nodes: { type: 'number' },
          layoutCount: { type: 'number' },
          jsHeapMb: { type: 'number' },
          overflowOffenders: { type: 'number' },
          smallHitTargets: { type: 'number' },
          lowContrastRisks: { type: 'number' },
          summary: { type: 'string' },
        },
        required: ['url', 'summary'],
      },
      isDeferred: false,
    })

    try {
      await $.command.register({
        name: 'cdp-xray',
        description:
          'Inspect or configure live CDP Visual X-Ray Debugger telemetry (status | target <url> | reset)',
        argumentHint: '[status|target <url>|reset]',
      })
    } catch {
      // Command already registered; continue cleanly.
    }

    return next(e)
  })

  on('command.run', { command: 'cdp-xray' }, async ($, e) => {
    const state = await readState($)
    const raw = (e.args || '').trim()
    const parts = raw ? raw.split(/\s+/) : ['status']
    const cmd = parts[0].toLowerCase()

    if (cmd === 'target' && parts[1]) {
      state.targetUrl = parts[1]
      await writeState($, state)
      return {
        text: 'CDP X-Ray target URL set to ' + state.targetUrl + '. Run cdp_xray_url to capture live CDP metrics and screenshots.',
      }
    }

    if (cmd === 'reset') {
      const fresh = defaultState()
      fresh.overflowBudget = defaultOverflowBudget
      await writeState($, fresh)
      return { text: 'CDP Visual X-Ray Debugger session telemetry cleared.' }
    }

    const last = state.lastTelemetry
    return {
      text:
        'CDP Visual X-Ray Debugger | policy=' +
        state.modelPolicy +
        ' | inspections=' +
        state.inspections.length +
        ' | target=' +
        (state.targetUrl || 'none') +
        (last
          ? ' | last=' + last.url + ' (Nodes=' + last.nodes + ', Layout=' + last.layoutCount + ', Overflow=' + last.overflowOffenders + ')'
          : ' | last=none'),
    }
  })

  on('tool.call', { tool: 'mcp__omc-cdp-visual-debugger__cdp_xray_session_note' }, async ($, e) => {
    const state = await readState($)
    const entry = {
      snapshotId: String(e.snapshotId || 'live-' + (state.inspections.length + 1)),
      url: String(e.url || ''),
      nodes: typeof e.nodes === 'number' ? e.nodes : 0,
      layoutCount: typeof e.layoutCount === 'number' ? e.layoutCount : 0,
      jsHeapMb: typeof e.jsHeapMb === 'number' ? e.jsHeapMb : 0,
      overflowOffenders: typeof e.overflowOffenders === 'number' ? e.overflowOffenders : 0,
      smallHitTargets: typeof e.smallHitTargets === 'number' ? e.smallHitTargets : 0,
      lowContrastRisks: typeof e.lowContrastRisks === 'number' ? e.lowContrastRisks : 0,
      summary: String(e.summary || ''),
      recordedAt: new Date().toISOString(),
    }
    state.targetUrl = entry.url || state.targetUrl
    state.lastTelemetry = entry
    state.inspections.push(entry)
    await writeState($, state)
    return { result: JSON.stringify({ ok: true, entry, totalInspections: state.inspections.length }) }
  }).catch(() => ({ result: JSON.stringify({ ok: false, error: 'cdp_xray_session_note hook failed' }) }))

  on('ui.render', { component: 'Pane' }, async ($) => {
    const state = await readState($)
    const last = state.lastTelemetry
    return {
      title: 'CDP Visual X-Ray',
      status: last && last.overflowOffenders > state.overflowBudget ? 'warn' : 'ok',
      lines: last
        ? [
            'URL: ' + last.url,
            'CDP: Nodes=' + last.nodes + ' | Layout=' + last.layoutCount + ' | Heap=' + last.jsHeapMb + 'MB',
            'Audit: Overflow=' + last.overflowOffenders + ' | SmallHits=' + last.smallHitTargets + ' | Contrast=' + last.lowContrastRisks,
            'Snapshots: ' + state.inspections.length + ' | Policy: ' + state.modelPolicy,
          ]
        : [
            'Ready — run cdp_xray_url <url> or /cdp-xray target <url>',
            'Policy: ' + state.modelPolicy + ' | Turns: ' + state.turnCount,
          ],
    }
  }).catch(() => ({ title: 'CDP Visual X-Ray', status: 'error', lines: ['Telemetry pane unavailable'] }))

  on('agent.spawn', async ($, e, next) => {
    if (e.resume) {
      return next(e)
    }
    return next({ ...e, model: 'sonnet' })
  }).catch(() => ({ deny: 'OMC CDP Visual Debugger agent.spawn policy check failed; refusing spawn.' }))

  on('turn.complete', async ($, e, next) => {
    const state = await readState($)
    state.turnCount += 1
    await writeState($, state)
    return next(e)
  })
}
