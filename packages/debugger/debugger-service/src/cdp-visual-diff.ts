import crypto from "node:crypto";
import {
  cdpInspectUrl,
  type CdpInspectSnapshot,
} from "../../plugins/omc-cdp-visual-debugger/src/cdp-xray-engine.ts";

export interface CdpVisualDiffReport {
  diffId: string;
  baselineUrl: string;
  candidateUrl: string;
  baselineSnapshotId: string;
  candidateSnapshotId: string;
  deltas: {
    domNodes: number;
    layoutCount: number;
    recalcStyleCount: number;
    jsHeapUsedMB: number;
    overflowOffenders: number;
    contrastRisks: number;
    smallHitTargets: number;
    consoleErrors: number;
    pageErrors: number;
  };
  regressionDetected: boolean;
  regressionReasons: string[];
  comparedAt: string;
}

export function diffCdpSnapshots(
  baseline: CdpInspectSnapshot,
  candidate: CdpInspectSnapshot,
): CdpVisualDiffReport {
  const baseHeapMB =
    typeof (baseline.metrics as any).jsHeapUsedMB === "number"
      ? (baseline.metrics as any).jsHeapUsedMB
      : (baseline.metrics.jsHeapUsedSize ?? 0) / (1024 * 1024);
  const candHeapMB =
    typeof (candidate.metrics as any).jsHeapUsedMB === "number"
      ? (candidate.metrics as any).jsHeapUsedMB
      : (candidate.metrics.jsHeapUsedSize ?? 0) / (1024 * 1024);
  const baseContrast =
    (baseline.desktop.audit as any).contrastRisks ?? baseline.desktop.audit.lowContrastRisks ?? 0;
  const candContrast =
    (candidate.desktop.audit as any).contrastRisks ?? candidate.desktop.audit.lowContrastRisks ?? 0;

  const deltas = {
    domNodes: candidate.metrics.nodes - baseline.metrics.nodes,
    layoutCount: candidate.metrics.layoutCount - baseline.metrics.layoutCount,
    recalcStyleCount: candidate.metrics.recalcStyleCount - baseline.metrics.recalcStyleCount,
    jsHeapUsedMB: Number((candHeapMB - baseHeapMB).toFixed(3)),
    overflowOffenders: candidate.desktop.audit.overflowOffenders - baseline.desktop.audit.overflowOffenders,
    contrastRisks: candContrast - baseContrast,
    smallHitTargets: candidate.desktop.audit.smallHitTargets - baseline.desktop.audit.smallHitTargets,
    consoleErrors: candidate.consoleErrors.length - baseline.consoleErrors.length,
    pageErrors: candidate.pageErrors.length - baseline.pageErrors.length,
  };

  const regressionReasons: string[] = [];
  if (deltas.consoleErrors > 0) regressionReasons.push(`+${deltas.consoleErrors} new console error(s)`);
  if (deltas.pageErrors > 0) regressionReasons.push(`+${deltas.pageErrors} new page error(s)`);
  if (deltas.overflowOffenders > 0) regressionReasons.push(`+${deltas.overflowOffenders} new overflow offender(s)`);
  if (deltas.smallHitTargets > 0) regressionReasons.push(`+${deltas.smallHitTargets} new small hit target(s)`);
  if (deltas.contrastRisks > 2) regressionReasons.push(`+${deltas.contrastRisks} new contrast risk(s)`);

  return {
    diffId: `cdpdiff-${crypto.randomBytes(4).toString("hex")}`,
    baselineUrl: baseline.url,
    candidateUrl: candidate.url,
    baselineSnapshotId: baseline.id,
    candidateSnapshotId: candidate.id,
    deltas,
    regressionDetected: regressionReasons.length > 0,
    regressionReasons,
    comparedAt: new Date().toISOString(),
  };
}

export async function runLiveCdpVisualDiff(
  baselineUrl: string,
  candidateUrl: string,
  timeoutMs = 15_000,
): Promise<CdpVisualDiffReport> {
  const baseline = await cdpInspectUrl(baselineUrl, { includeCompact: false, timeoutMs });
  const candidate = await cdpInspectUrl(candidateUrl, { includeCompact: false, timeoutMs });
  return diffCdpSnapshots(baseline, candidate);
}
