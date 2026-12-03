// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Inventory buckets and classification for linear TB list UI (all zones).
 */
import type { Element, ThermalBridgeLinear } from '../types';
import { isJunctionAutoSuggestedByFacadeTool } from './facadeAutoTbScope';
import type { LinearThermalBridgeIssue, LinearThermalBridgeIssueCategory } from './findLinearThermalBridgeIssues';
import {
  coveredLengthOnProposal,
  junctionTypesForProposal,
  lineInsideProposal,
  PROPOSED_LINE_TOL_M,
  type TbPoint,
  proposalMatchesOnPlanOnly,
  savedParentForProposal,
  savedZoneForProposal,
  type FacadeOpeningTbProposal,
} from './proposeFacadeOpenings';
import {
  bestPlanEdgeMatchForLinearTb,
  readThermalBridgeSourceWallIds,
  resolveHostElementForLinearTb,
  linearTbSegmentLengthM,
  shouldSkipOutlineChecksForTwoHostRoofJunction,
  tbPlanSegmentLengthM,
} from './tbLinkage';
import { lengthMismatch, TB_MIN_PLAN_LENGTH_FOR_ALIGNMENT_M } from './thermalBridgeTolerances';

export { linearTbSegmentLengthM } from './tbLinkage';

export type ThermalBridgeInventoryBucket = 'validated' | 'problematic' | 'manual_only';

export interface ThermalBridgeInventoryRow {
  tb: ThermalBridgeLinear;
  bucket: ThermalBridgeInventoryBucket;
  /** General validation class when {@link findLinearThermalBridgeIssues} reported an issue for this TB */
  linearTbIssueCategory?: LinearThermalBridgeIssueCategory;
  /** Human-readable notes for problematic rows or span mismatch */
  notes: string[];
  zoneName: string;
  junctionType: string | undefined;
  tbLengthM: number | undefined;
  /** Length the row should have: the matching proposer line's full length, else the host edge span in plan. */
  expectedLengthM: number | undefined;
}

function zoneNameForId(zones: ReadonlyArray<{ id: string; name?: string }>, zoneId: string | undefined): string {
  if (!zoneId) return '—';
  const z = zones.find((x) => x.id === zoneId);
  return (z?.name && String(z.name).trim()) || zoneId.slice(0, 8);
}

/**
 * Plan length (m) of the host edge closest to this TB midline — single segment for 2-point hosts,
 * or best matching closed-polygon edge (same rule as auto TB proposals on roofs).
 */
export function impliedPlanSpanMForLinearTbHost(tb: ThermalBridgeLinear, host: Element): number | undefined {
  const m = bestPlanEdgeMatchForLinearTb(tb, host);
  return m !== null ? m.spanM : undefined;
}

export interface ProposedLineMatch {
  proposal: FacadeOpeningTbProposal;
  /** True when the row is the proposer's line; false when it lies inside a longer one. */
  exact: boolean;
  /**
   * For a row inside a longer line: the length of that line that the rows of the same junction on
   * it cover, whatever their host ({@link coveredLengthOnProposal}, the rule "already added" reads).
   * Rows saved per storey (a corner) cover it together.
   */
  coveredLengthM?: number;
}

/**
 * The proposer's line for this row: the same host, zone and junction family, and the same ends
 * (`exact`), else a longer proposer line of that zone and family the row lies inside (both ends within
 * 0.02 m, as rows are saved from proposer lines). The proposer stops a run where an opening's line
 * starts, so a row that is a proposer line has the right length by that rule. How much of that line
 * is covered is the overlap check's rule ({@link coveredLengthOnProposal}), whatever zone or host a row names.
 */
export function proposedLineForThermalBridge(
  tb: ThermalBridgeLinear,
  proposals: readonly FacadeOpeningTbProposal[],
  elementsById: Readonly<Record<string, Element>>,
  /** Every linear TB row in the model. */
  rows: readonly ThermalBridgeLinear[],
): ProposedLineMatch | undefined {
  const parent = tb.parent_element?.trim();
  const jt = tb.extra_json?.junction_type;
  const c = tb.coordinates;
  if (!parent || typeof jt !== 'string' || !c || c.length < 2) return undefined;
  // The same junction: zone, junction family and position (plan only for a flat-roof edge, as the
  // dedupe does). The exact line also has the row's host; a row inside a longer line may name another
  // host (corner rows saved per storey name each storey's wall), as position decides the junction.
  const sameJunction = proposals.filter((p) =>
    savedZoneForProposal(p, elementsById) === tb.zoneId &&
    junctionTypesForProposal(p).has(jt));
  const same = sameJunction.filter((p) => savedParentForProposal(p) === parent);
  const near = (q: TbPoint, r: TbPoint, planOnly: boolean) => Math.hypot(q.x - r.x, q.y - r.y, planOnly ? 0 : q.z - r.z) <= PROPOSED_LINE_TOL_M;
  const exact = same.find((p) => {
    const [a, b] = p.coordinates;
    const planOnly = proposalMatchesOnPlanOnly(p);
    return (near(c[0]!, a, planOnly) && near(c[1]!, b, planOnly)) || (near(c[0]!, b, planOnly) && near(c[1]!, a, planOnly));
  });
  if (exact) return { proposal: exact, exact: true };
  const inside = sameJunction.find((p) => lineInsideProposal(c, p));
  if (!inside) return undefined;
  return { proposal: inside, exact: false, coveredLengthM: coveredLengthOnProposal(inside, rows) };
}

function severityOrder(s: LinearThermalBridgeIssue['severity']): number {
  return s === 'error' ? 0 : 1;
}

/** Group validation issues; errors before warnings; stable by kind. */
export function groupLinearThermalBridgeIssuesByElementId(
  issues: LinearThermalBridgeIssue[],
): Map<string, LinearThermalBridgeIssue[]> {
  const m = new Map<string, LinearThermalBridgeIssue[]>();
  for (const i of issues) {
    const arr = m.get(i.elementId) ?? [];
    arr.push(i);
    m.set(i.elementId, arr);
  }
  for (const arr of m.values()) {
    arr.sort((a, b) => {
      const sd = severityOrder(a.severity) - severityOrder(b.severity);
      if (sd !== 0) return sd;
      return a.kind.localeCompare(b.kind);
    });
  }
  return m;
}

function staleThermalBridgeSourceNotes(tb: ThermalBridgeLinear, elementsById: Record<string, Element>): string[] {
  const ex = tb.extra_json;
  if (!ex || typeof ex !== 'object') return [];
  const raw = (ex as Record<string, unknown>).thermal_bridge_source;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const o = raw as Record<string, unknown>;
  const notes: string[] = [];
  const a = typeof o.host_wall_id === 'string' ? o.host_wall_id.trim() : '';
  const b = typeof o.host_wall_b_id === 'string' ? o.host_wall_b_id.trim() : '';
  if (a && !elementsById[a]) {
    notes.push(`Saved thermal bridge host link "${a}" is not present in this loaded model`);
  }
  if (b && !elementsById[b]) {
    notes.push(`Saved thermal bridge host link "${b}" is not present in this loaded model`);
  }
  return notes;
}

/**
 * Classify one linear TB for inventory (disjoint buckets: problematic > manual_only > validated).
 */
export function classifyThermalBridgeForInventory(
  tb: ThermalBridgeLinear,
  elementsById: Record<string, Element>,
  zones: ReadonlyArray<{ id: string; name?: string }>,
  issuesByElementId: Map<string, LinearThermalBridgeIssue[]>,
  /** The proposer's line that matches this row, when there is one ({@link proposedLineForThermalBridge}). */
  proposedLine: ProposedLineMatch | undefined,
): ThermalBridgeInventoryRow {
  const notes: string[] = [];
  const jt =
    tb.extra_json &&
    typeof tb.extra_json === 'object' &&
    !Array.isArray(tb.extra_json) &&
    typeof (tb.extra_json as Record<string, unknown>).junction_type === 'string'
      ? String((tb.extra_json as Record<string, unknown>).junction_type).trim()
      : undefined;

  if (tb.isPlaceholder) {
    notes.push('Placeholder element');
  }
  const nm = typeof tb.name === 'string' ? tb.name.trim() : '';
  if (!nm) {
    notes.push('Unnamed thermal bridge');
  }

  const issueList = issuesByElementId.get(tb.id);
  if (issueList) {
    for (const issue of issueList) {
      notes.push(issue.message);
    }
  }
  const linearTbIssueCategory = issueList?.[0]?.category;

  notes.push(...staleThermalBridgeSourceNotes(tb, elementsById));

  const exObj =
    tb.extra_json && typeof tb.extra_json === 'object' && !Array.isArray(tb.extra_json)
      ? (tb.extra_json as Record<string, unknown>)
      : undefined;

  const parentStr = tb.parent_element?.trim() ?? '';
  const host = parentStr ? resolveHostElementForLinearTb(parentStr, tb.zoneId, elementsById) : null;
  const tbLen = linearTbSegmentLengthM(tb);
  // One rule for where a line may stop: where the proposer stops it (a run beside an opening leaves
  // out the stretch under the opening), else at the ends of the host edge. A proposer line is
  // compared on full length, as the Length column shows it; a host edge in plan, as on main.
  const hostSpan = host ? impliedPlanSpanMForLinearTbHost(tb, host) : undefined;
  const hostName = host?.name?.trim() || parentStr;
  if (proposedLine?.exact) {
    const want = proposedLine.proposal.suggestedLengthM;
    if (tbLen !== undefined && lengthMismatch(tbLen, want)) {
      notes.push(`The line is ${tbLen.toFixed(2)} m long, but this junction on ${hostName} is ${want.toFixed(2)} m. Change the line to the length of the junction.`);
    }
  } else if (proposedLine) {
    const want = proposedLine.proposal.suggestedLengthM;
    const covered = proposedLine.coveredLengthM ?? 0;
    // Only a gap: lines that overlap get the overlap issue (findLinearThermalBridgeIssues).
    if (covered < want && lengthMismatch(covered, want)) {
      notes.push(`The lines cover ${covered.toFixed(2)} m of this ${want.toFixed(2)} m junction. Change the lines to cover the whole junction.`);
    }
  } else if (host && !shouldSkipOutlineChecksForTwoHostRoofJunction(jt, exObj, elementsById)) {
    const planLen = tbPlanSegmentLengthM(tb);
    if (planLen >= TB_MIN_PLAN_LENGTH_FOR_ALIGNMENT_M && hostSpan !== undefined && lengthMismatch(planLen, hostSpan)) {
      notes.push(`The line is ${planLen.toFixed(2)} m long, but the edge of ${hostName} is ${hostSpan.toFixed(2)} m. Change the line to the length of the edge, or link it to the correct element.`);
    }
  }
  const { a: idA, b: idB } = readThermalBridgeSourceWallIds(exObj);
  if ((jt === 'E16' || jt === 'E17') && (!idA || !idB)) {
    notes.push('Corner TB needs links to its two host walls');
  }

  const bucket: ThermalBridgeInventoryBucket = (() => {
    if (notes.length > 0) return 'problematic';
    if (!isJunctionAutoSuggestedByFacadeTool(jt)) return 'manual_only';
    return 'validated';
  })();

  return {
    tb,
    bucket,
    linearTbIssueCategory,
    notes: bucket === 'problematic' ? notes : bucket === 'manual_only' ? [`Junction ${jt ?? '—'} not in auto-suggest set`] : [],
    zoneName: zoneNameForId(zones, tb.zoneId),
    junctionType: jt,
    tbLengthM: tbLen,
    // A row that shares a junction with other rows is right at its own length once they cover it.
    expectedLengthM: proposedLine && !proposedLine.exact && notes.length === 0 ? tbLen : proposedLine?.proposal.suggestedLengthM ?? hostSpan,
  };
}

export function buildThermalBridgeInventoryRows(
  elementsById: Record<string, Element>,
  zones: ReadonlyArray<{ id: string; name?: string }>,
  issues: LinearThermalBridgeIssue[],
  /** The proposer's lines for this model (`proposeAutoThermalBridges`). */
  proposals: FacadeOpeningTbProposal[],
): ThermalBridgeInventoryRow[] {
  const issueMap = groupLinearThermalBridgeIssuesByElementId(issues);

  const tbs = Object.values(elementsById).filter((e): e is ThermalBridgeLinear => e.type === 'ThermalBridgeLinear');
  const rows: ThermalBridgeInventoryRow[] = tbs.map((tb) =>
    classifyThermalBridgeForInventory(tb, elementsById, zones, issueMap, proposedLineForThermalBridge(tb, proposals, elementsById, tbs)));
  rows.sort((a, b) => {
    const za = a.tb.zoneId ?? '';
    const zb = b.tb.zoneId ?? '';
    if (za !== zb) return za.localeCompare(zb);
    return (a.tb.name || a.tb.id).localeCompare(b.tb.name || b.tb.id);
  });
  return rows;
}
