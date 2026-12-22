export const meta = {
  name: 'cdp-visual-audit',
  description: 'End-to-end real Chrome DevTools Protocol (CDP) visual X-Ray audit on sonnet/medium: captures Desktop + Compact screenshots, traces interactive DOM mutations, compares light/dark or before/after states, and exports an interactive X-Ray HTML report.',
  phases: [
    'Phase 1: Real CDP X-Ray Capture (Desktop + Compact)',
    'Phase 2: Interactive DOM Mutation & Layout Thrash Trace',
    'Phase 3: State Comparison & Overlay Report Export',
  ],
}

async function runCdpVisualAudit() {
  const targetUrl =
    args && typeof args === 'object' && args.url
      ? String(args.url)
      : typeof args === 'string' && args.trim()
        ? args.trim()
        : 'http://127.0.0.1:3000'
  const clickSelector =
    args && typeof args === 'object' && args.clickSelector ? String(args.clickSelector) : 'button'
  const compareUrl =
    args && typeof args === 'object' && args.compareUrl ? String(args.compareUrl) : ''

  const AGENT_POLICY = {
    model: 'sonnet',
    effort: 'medium',
  }

  phase('Phase 1: Real CDP X-Ray Capture (Desktop + Compact)')
  log('Running real CDP X-Ray inspection on ' + targetUrl)

  const inspectReport = await agent(
    `Call cdp_xray_url on url="${targetUrl}" with includeCompact=true and includeScreenshots=false. Record the summary into the GUI Pane via cdp_xray_session_note. Return snapshotId, metrics, and top visual audit findings.`,
    {
      ...AGENT_POLICY,
      label: 'CDP X-Ray Inspect',
      schema: {
        type: 'object',
        required: ['snapshotId', 'nodes', 'layoutCount', 'overflowOffenders', 'smallHitTargets', 'summary'],
        properties: {
          snapshotId: { type: 'string' },
          nodes: { type: 'number' },
          layoutCount: { type: 'number' },
          overflowOffenders: { type: 'number' },
          smallHitTargets: { type: 'number' },
          summary: { type: 'string' },
        },
      },
    },
  )

  phase('Phase 2: Interactive DOM Mutation & Layout Thrash Trace')
  log('Tracing live MutationObserver and CDP layout deltas on selector: ' + clickSelector)

  const traceReport = await agent(
    `Call cdp_trace_interaction on url="${targetUrl}" with clickSelector="${clickSelector}" and includeScreenshots=false. Report mutation counts, layoutCount delta, recalcStyleCount delta, and any layout thrash risks.`,
    {
      ...AGENT_POLICY,
      label: 'CDP Mutation Trace',
      schema: {
        type: 'object',
        required: ['clicked', 'mutationTotal', 'layoutDelta', 'summary'],
        properties: {
          clicked: { type: 'boolean' },
          mutationTotal: { type: 'number' },
          layoutDelta: { type: 'number' },
          summary: { type: 'string' },
        },
      },
    },
  )

  phase('Phase 3: State Comparison & Overlay Report Export')
  log('Exporting interactive X-Ray overlay HTML and running optional state diff.')

  const finalReport = await agent(
    `${compareUrl ? `First call cdp_compare_states on urlA="${targetUrl}" and urlB="${compareUrl}". ` : ''}Call cdp_export_overlay_html for snapshotId="${inspectReport.snapshotId}". Summarize all real CDP findings and recommended CSS/DOM fixes.`,
    {
      ...AGENT_POLICY,
      label: 'CDP Report Export',
      schema: {
        type: 'object',
        required: ['snapshotId', 'exportedBytes', 'verdict', 'recommendations'],
        properties: {
          snapshotId: { type: 'string' },
          exportedBytes: { type: 'number' },
          verdict: { type: 'string', enum: ['clean', 'warnings', 'action_required'] },
          recommendations: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  )

  return {
    targetUrl,
    modelPolicy: 'sonnet-medium',
    inspectReport,
    traceReport,
    finalReport,
  }
}

await runCdpVisualAudit()
