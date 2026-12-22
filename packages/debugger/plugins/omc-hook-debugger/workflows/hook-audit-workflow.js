export const meta = {
  name: 'hook-audit-workflow',
  description: 'Static audit + live subprocess dry-run + latency profile workflow for Claude Code hooks and Mods on sonnet/medium.',
  phases: [
    'Phase 1: Static Config & Mod Audit',
    'Phase 2: Live Subprocess Dry-Run Probes',
    'Phase 3: Latency Profile & Remediation Report',
  ],
}

async function runHookAuditWorkflow() {
  const targetDir =
    typeof args === 'string' && args.trim().length > 0
      ? args.trim()
      : args && typeof args === 'object' && typeof args.targetDir === 'string'
        ? args.targetDir
        : '.'

  const AGENT_POLICY = {
    model: 'sonnet',
    effort: 'medium',
  }

  phase('Phase 1: Static Config & Mod Audit')
  log('Auditing .claude/settings.json and plugins/*/hooks/hooks.json under sonnet/medium policy.')

  const staticResults = await parallel([
    () =>
      agent(
        `Call hook_audit_workspace with targetDir="${targetDir}". Summarize all errors, warnings, broken matchers, missing scripts, and Mod hygiene findings.`,
        {
          ...AGENT_POLICY,
          label: 'Static Hook Config Audit',
          schema: {
            type: 'object',
            required: ['healthy', 'errors', 'warnings', 'findings'],
            properties: {
              healthy: { type: 'boolean' },
              errors: { type: 'number' },
              warnings: { type: 'number' },
              findings: { type: 'array', items: { type: 'string' } },
            },
          },
        }
      ),
    () =>
      agent(
        `Call hook_list_mods with targetDir="${targetDir}". Verify every register.js exports register(on) and guards gating hooks with .catch handlers.`,
        {
          ...AGENT_POLICY,
          label: 'Mod Fail-Closed Inventory',
          schema: {
            type: 'object',
            required: ['modCount', 'allFailClosed', 'mods'],
            properties: {
              modCount: { type: 'number' },
              allFailClosed: { type: 'boolean' },
              mods: { type: 'array', items: { type: 'string' } },
            },
          },
        }
      ),
  ])

  phase('Phase 2: Live Subprocess Dry-Run Probes')
  log('Executing real child-process dry-runs for discovered shell hooks.')

  const dryRunProbes = await agent(
    `Using hook_dryrun_event, test workspace hooks discovered in Phase 1 (such as .claude/hooks/fitness-ratchet.mjs --hook and plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs) with realistic JSON payloads. Report exact exit codes, decisions, and latencies.`,
    {
      ...AGENT_POLICY,
      label: 'Live Hook Dry-Runs',
      schema: {
        type: 'object',
        required: ['probesRun', 'blockedCount', 'errorCount', 'summary'],
        properties: {
          probesRun: { type: 'number' },
          blockedCount: { type: 'number' },
          errorCount: { type: 'number' },
          summary: { type: 'string' },
        },
      },
    }
  )

  phase('Phase 3: Latency Profile & Remediation Report')
  log('Profiling hook latency and assembling actionable sign-off report.')

  const profileReport = await agent(
    `Run hook_latency_profile on critical workspace hooks and produce a final readiness verdict based on static audit (${JSON.stringify(staticResults.filter(Boolean))}) and dry-run probes (${JSON.stringify(dryRunProbes)}).`,
    {
      ...AGENT_POLICY,
      label: 'Latency & Readiness Sign-Off',
      schema: {
        type: 'object',
        required: ['ready', 'maxP95Ms', 'recommendations'],
        properties: {
          ready: { type: 'boolean' },
          maxP95Ms: { type: 'number' },
          recommendations: { type: 'array', items: { type: 'string' } },
        },
      },
    }
  )

  return {
    status: profileReport && profileReport.ready ? 'healthy' : 'action_required',
    modelPolicy: 'sonnet-medium',
    targetDir,
    staticResults: staticResults.filter(Boolean),
    dryRunProbes,
    profileReport,
  }
}

await runHookAuditWorkflow()
