// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Orphan and mismatch flags for existing {@link ThermalBridgeLinear} elements (suggest-TB modal / health).
 * Pure functions — safe to test without React.
 *
 * Pairwise **overlap** uses {@link overlapStretchBetweenSegmentElements} — **3D** parallel segments within
 * perpendicular tolerance ({@link TB_SEGMENT_OVERLAP_LINE_SEP_TOL_M}), not plan-only 2D projection.
 *
 * Each issue has a **category** ({@link LinearThermalBridgeIssueCategory}) for cross-junction grouping
 * and a **kind** ({@link LinearThermalBridgeIssueKind}) for the specific rule. New junction rules should
 * reuse an existing category where possible; add a new `kind` when the message or predicate is new.
 */
import type { StackFloor } from '../../lib/elementCanvasFloor';
import type {
  BuildingElementGround,
  Element,
  Floor,
  MechanicalVentilationDuctwork,
  ThermalBridgeLinear,
  WaterPipework,
} from '../types';
import { JUNCTION_TYPE_ENUM } from '../../lib/simplifiedFabricMap';
import { e16e17CornerPlanMessage } from './linearTbCornerValidation';
import {
  DEFAULT_TB_DEDUPE_TOLERANCE_M,
  FAR_FROM_HOST_TOL_M,
} from './thermalBridgeTolerances';
import { getJunctionContract } from './junctionContractRegistry';
import {
  bestPlanEdgeMatchForLinearTb,
  missingHostsMessage,
  missingSourceHostNames,
  planCoordinatesForHostElement,
  readThermalBridgeSourceWallIds,
  resolveHostElementForLinearTb,
  shouldSkipOutlineChecksForTwoHostRoofJunction,
  thermalBridgeSourceHostIdSet,
  tbPlanAlignmentMessageForMatchedEdge,
} from './tbLinkage';
import { validateHostForProposerPattern } from './junctionHostPredicates';
import { overlapStretchBetweenSegmentElements, segmentOverlapCandidatePairs, type Vec3 } from './linearTbSegmentOverlap';
import { SERVICE_LINE_ELEMENT_TYPES } from '../../lib/serviceLineDrawModes';
import { ductEndpoints, ductRunUnitPoint } from '../../lib/mvhrDuctwork';
import { pointsConnected } from '../../lib/snapUtils';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { basementFloorSurfaceElevationM, isBasementGroundElement } from '../../lib/basementGeometry';

const JUNCTION_SET = new Set(JUNCTION_TYPE_ENUM);
const BASEMENT_E22_ELEVATION_TOL_M = 0.03;

/**
 * Bridge-agnostic validation classes for UI grouping, analytics, and reuse across junction codes.
 * Fine-grained {@link LinearThermalBridgeIssue.kind} stays stable for tests and debugging.
 */
export type LinearThermalBridgeIssueCategory =
  /** Declared junction_type not in Table 3.7 / known enum */
  | 'vocabulary'
  /** parent_element does not resolve to an element in zone */
  | 'reference_unresolved'
  /** Required secondary references incomplete or broken (e.g. thermal_bridge_source host ids for corners) */
  | 'association_invalid'
  /** Resolved host fails junction-specific type/shape predicate (e.g. R1–R3 need roof window) */
  | 'host_type_mismatch'
  /** TB vs single-host plan outline: distance to edge, alignment, span — shared geometric layer */
  | 'outline_geometry'
  /** TB vs multiple hosts in plan (e.g. wall–wall intersection for corners) */
  | 'multi_host_geometry';

export type LinearThermalBridgeIssueKind =
  | 'orphan_unresolved_parent'
  | 'orphan_e16e17_incomplete_walls'
  /** No parent, and every element its `thermal_bridge_source` joins is gone. */
  | 'orphan_source_hosts_missing'
  | 'mismatch_e16e17_corner_plan'
  | 'mismatch_junction_parent_host_pattern'
  | 'mismatch_basement_e22_elevation'
  | 'orphan_segment_far_from_host'
  | 'mismatch_tb_plan_alignment'
  | 'overlap_duplicate_colinear_segment'
  | 'mismatch_unknown_junction_type';

type LinearThermalBridgeIssueSeverity = 'error' | 'warning';

export interface LinearThermalBridgeIssue {
  elementId: string;
  name: string;
  junctionType: string | undefined;
  category: LinearThermalBridgeIssueCategory;
  kind: LinearThermalBridgeIssueKind;
  message: string;
  severity: LinearThermalBridgeIssueSeverity;
  /** Overlap issues only: the shared stretch's two ends (world coords), the same on both issues of a pair. */
  overlapStretch?: [Vec3, Vec3];
}

/** Stable mapping from fine-grained kind → general category (one category per kind today). */
export function categoryForLinearThermalBridgeIssueKind(kind: LinearThermalBridgeIssueKind): LinearThermalBridgeIssueCategory {
  switch (kind) {
    case 'mismatch_unknown_junction_type':
      return 'vocabulary';
    case 'orphan_unresolved_parent':
      return 'reference_unresolved';
    case 'orphan_e16e17_incomplete_walls':
    case 'orphan_source_hosts_missing':
      return 'association_invalid';
    case 'mismatch_e16e17_corner_plan':
      return 'multi_host_geometry';
    case 'mismatch_junction_parent_host_pattern':
      return 'host_type_mismatch';
    case 'mismatch_basement_e22_elevation':
      return 'outline_geometry';
    case 'orphan_segment_far_from_host':
    case 'mismatch_tb_plan_alignment':
    case 'overlap_duplicate_colinear_segment':
      return 'outline_geometry';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function linearThermalBridgeIssue(
  base: Omit<LinearThermalBridgeIssue, 'category'>,
): LinearThermalBridgeIssue {
  return {
    ...base,
    category: categoryForLinearThermalBridgeIssueKind(base.kind),
  };
}

function extraRecord(tb: ThermalBridgeLinear): Record<string, unknown> {
  const ex = tb.extra_json;
  if (ex && typeof ex === 'object' && !Array.isArray(ex)) return ex as Record<string, unknown>;
  return {};
}

function junctionTypeFromExtra(ex: Record<string, unknown>): string | undefined {
  const jt = ex.junction_type;
  return typeof jt === 'string' && jt.trim() ? jt.trim() : undefined;
}

function basementE22ElevationMessage(
  tb: ThermalBridgeLinear,
  host: Element | undefined,
): string | null {
  if (host?.type !== 'BuildingElementGround') return null;
  const ground = host as BuildingElementGround;
  if (!isBasementGroundElement(ground)) return null;
  const surfaceM = basementFloorSurfaceElevationM(ground);
  if (surfaceM === null) return null;
  const coords = tb.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const z0 = coords[0]?.z;
  const z1 = coords[1]?.z;
  if (typeof z0 !== 'number' || !Number.isFinite(z0) || typeof z1 !== 'number' || !Number.isFinite(z1)) {
    return null;
  }
  const maxDiff = Math.max(Math.abs(z0 - surfaceM), Math.abs(z1 - surfaceM));
  if (maxDiff <= BASEMENT_E22_ELEVATION_TOL_M) return null;
  return `E22 basement floor line should sit at basement floor surface ${surfaceM.toFixed(2)} m; current endpoint elevations are ${z0.toFixed(2)} m and ${z1.toFixed(2)} m.`;
}

/**
 * All detected issues. Per-TB singleton checks emit at most one issue each (priority chain); pairwise overlap
 * may add further issues so the same TB can appear in multiple issue rows. `floors` (the store's, not
 * yet effective) place each MVHR unit in metres for the duct overlap exemption.
 */
export function findLinearThermalBridgeIssues(
  elements: Element[] | ReadonlyArray<Element>,
  floors: Floor[],
): LinearThermalBridgeIssue[] {
  const list = Array.isArray(elements) ? elements : [...elements];
  const byId: Record<string, Element> = {};
  for (const e of list) {
    if (e?.id) byId[e.id] = e;
  }

  const out: LinearThermalBridgeIssue[] = [];

  for (const el of list) {
    if (el.type !== 'ThermalBridgeLinear') continue;
    const tb = el as ThermalBridgeLinear;
    if (tb.isPlaceholder) continue;

    const ex = extraRecord(tb);
    const jt = junctionTypeFromExtra(ex);
    const junctionContract = jt ? getJunctionContract(jt) : undefined;
    const cornerRules = junctionContract?.validation.usesDualWallCornerRules === true;
    const srcWallIds = readThermalBridgeSourceWallIds(ex);
    if (jt && !JUNCTION_SET.has(jt)) {
      out.push(
        linearThermalBridgeIssue({
          elementId: tb.id,
          name: tb.name || tb.id,
          junctionType: jt,
          kind: 'mismatch_unknown_junction_type',
          message: `Junction type "${jt}" is not a Table 3.7 reference (E1–E25, P1–P8, R1–R11).`,
          severity: 'warning',
        }),
      );
      continue;
    }

    const parentStr = tb.parent_element?.trim() ?? '';
    let resolvedHost: Element | undefined;
    if (parentStr) {
      const host = resolveHostElementForLinearTb(parentStr, tb.zoneId, byId);
      if (!host) {
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'orphan_unresolved_parent',
            message: `The parent element "${parentStr}" does not match any element in this zone.`,
            severity: 'warning',
          }),
        );
        continue;
      }
      resolvedHost = host;
    } else if (
      !cornerRules &&
      [srcWallIds.a, srcWallIds.b].some(Boolean) &&
      ![srcWallIds.a, srcWallIds.b].some((id) => id && byId[id])
    ) {
      // No parent, and every element it joins is gone (an open removes the E1-E4 case,
      // dropDeletedThermalBridgeHosts; a corner has its own check below).
      out.push(
        linearThermalBridgeIssue({
          elementId: tb.id,
          name: tb.name || tb.id,
          junctionType: jt,
          kind: 'orphan_source_hosts_missing',
          message: `${missingHostsMessage('thermal bridge', missingSourceHostNames(ex, byId))} Delete it, or draw what it joins again.`,
          severity: 'warning',
        }),
      );
      continue;
    }

    if (
      resolvedHost &&
      junctionContract &&
      !cornerRules
    ) {
      const pattern = junctionContract.proposerHostPattern;
      if (pattern !== 'general_linear_tb' && pattern !== 'external_wall_corner_two_opaque') {
        const v = validateHostForProposerPattern(resolvedHost, pattern, jt);
        if (!v.ok) {
          out.push(
            linearThermalBridgeIssue({
              elementId: tb.id,
              name: tb.name || tb.id,
              junctionType: jt,
              kind: 'mismatch_junction_parent_host_pattern',
              message: v.detail,
              severity: 'warning',
            }),
          );
          continue;
        }
      }
    }

    if (jt === 'E22' && resolvedHost) {
      const elevationMsg = basementE22ElevationMessage(tb, resolvedHost);
      if (elevationMsg) {
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'mismatch_basement_e22_elevation',
            message: elevationMsg,
            severity: 'warning',
          }),
        );
        continue;
      }
    }

    if (cornerRules) {
      const { a, b } = srcWallIds;
      const missingHosts = missingSourceHostNames(ex, byId);
      if (missingHosts.length > 0) {
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'orphan_e16e17_incomplete_walls',
            message: missingHostsMessage('corner thermal bridge', missingHosts),
            severity: 'warning',
          }),
        );
        continue;
      }
      if (!a || !b) {
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'orphan_e16e17_incomplete_walls',
            message: 'This corner thermal bridge is not linked to its two walls.',
            severity: 'warning',
          }),
        );
        continue;
      }
      const cornerMsg = e16e17CornerPlanMessage(tb, byId[a]!, byId[b]!);
      if (cornerMsg) {
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'mismatch_e16e17_corner_plan',
            message: cornerMsg,
            severity: 'warning',
          }),
        );
        continue;
      }
    }

    const e16e17ok =
      (jt === 'E16' || jt === 'E17') &&
      !!srcWallIds.a &&
      !!srcWallIds.b &&
      !!byId[srcWallIds.a!] &&
      !!byId[srcWallIds.b!];

    const skipTwoHostRoofOutline = shouldSkipOutlineChecksForTwoHostRoofJunction(jt, ex, byId);

    if (
      parentStr &&
      resolvedHost &&
      !e16e17ok &&
      junctionContract?.validation.usesSingleParentOutlineChecks !== false &&
      !skipTwoHostRoofOutline
    ) {
      const host = resolvedHost;
      const edgeMatch = bestPlanEdgeMatchForLinearTb(tb, host);
      const tol = Math.max(FAR_FROM_HOST_TOL_M, DEFAULT_TB_DEDUPE_TOLERANCE_M * 2);
      if (edgeMatch && edgeMatch.midpointDistToEdgeM > tol) {
        const dist = edgeMatch.midpointDistToEdgeM;
        out.push(
          linearThermalBridgeIssue({
            elementId: tb.id,
            name: tb.name || tb.id,
            junctionType: jt,
            kind: 'orphan_segment_far_from_host',
            message: `The line is ${dist.toFixed(2)} m from the nearest edge of its element. Move the line onto the edge, or link it to the correct element.`,
            severity: 'warning',
          }),
        );
        continue;
      }
      if (edgeMatch) {
        const plan = planCoordinatesForHostElement(host);
        if (plan) {
          const alignMsg = tbPlanAlignmentMessageForMatchedEdge(tb, plan, edgeMatch);
          if (alignMsg) {
            out.push(
              linearThermalBridgeIssue({
                elementId: tb.id,
                name: tb.name || tb.id,
                junctionType: jt,
                kind: 'mismatch_tb_plan_alignment',
                message: alignMsg,
                severity: 'warning',
              }),
            );
            continue;
          }
        }
      }
    }
  }

  appendColinearSegmentOverlapIssues(out, list, floors);

  return out;
}

type ColinearOverlapGroup = {
  singular: string;
  riskNote: string;
  /** Pairs of this type that may legitimately share a stretch; `unitPoint` is a duct's reached unit point. */
  isExempt: (a: Element, b: Element, unitPoint: (duct: Element) => Vec3 | null) => boolean;
};

/** Identical end to end: both ends coincide (either direction). */
function sameSegment(a: Element, b: Element): boolean {
  const ea = ductEndpoints(a);
  const eb = ductEndpoints(b);
  if (!ea || !eb) return false;
  const same = (p: Vec3, q: Vec3) => pointsConnected(a, p, b, q);
  return (same(ea[0], eb[0]) && same(ea[1], eb[1])) || (same(ea[0], eb[1]) && same(ea[1], eb[0]));
}

/**
 * Different roles or units never clash. Same-role runs that both reach their unit are radial runs
 * bundled side by side, so they may share a stretch, unless they are the same segment twice or
 * share a joint away from the unit (one chain folding back on itself).
 */
function isExemptDuctOverlap(a: Element, b: Element, ductUnitPoint: (duct: Element) => Vec3 | null): boolean {
  const da = a as MechanicalVentilationDuctwork;
  const db = b as MechanicalVentilationDuctwork;
  const parentA = da.parent_element?.trim();
  const parentB = db.parent_element?.trim();
  if (da.duct_type !== db.duct_type || (parentA && parentB && parentA !== parentB)) return true;
  if (sameSegment(a, b)) return false;
  const unitPoint = ductUnitPoint(da);
  if (!unitPoint || !ductUnitPoint(db)) return false;
  const ea = ductEndpoints(a)!;
  const eb = ductEndpoints(b)!;
  return !ea.some((p) =>
    !pointsConnected(a, p, undefined, unitPoint) && eb.some((q) => pointsConnected(a, p, b, q)));
}

const COLINEAR_OVERLAP_GROUP_BY_TYPE: Record<(typeof SERVICE_LINE_ELEMENT_TYPES)[number], ColinearOverlapGroup> = {
  ThermalBridgeLinear: {
    singular: 'thermal bridge',
    riskNote: 'risk of double-counting ψ·L',
    isExempt: (a, b) =>
      shouldSuppressThermalBridgeColinearOverlapPair(
        junctionTypeFromExtra(extraRecord(a as ThermalBridgeLinear)),
        junctionTypeFromExtra(extraRecord(b as ThermalBridgeLinear)),
        a as ThermalBridgeLinear,
        b as ThermalBridgeLinear,
      ),
  },
  MechanicalVentilationDuctwork: {
    singular: 'duct run',
    riskNote: 'risk of double-counting duct length',
    isExempt: isExemptDuctOverlap,
  },
  WaterPipework: {
    singular: 'pipe run',
    riskNote: 'risk of double-counting pipe length',
    isExempt: (a, b) => (a as WaterPipework).pipework_type !== (b as WaterPipework).pipework_type,
  },
};

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function shouldSuppressThermalBridgeColinearOverlapPair(
  jtA: string | undefined,
  jtB: string | undefined,
  tbA: ThermalBridgeLinear,
  tbB: ThermalBridgeLinear,
): boolean {
  if (!jtA || !jtB) return false;
  const aCode = jtA.trim();
  const bCode = jtB.trim();
  const set = new Set([aCode, bCode]);
  const isGroundFamilyPair = set.has('E5') && set.has('P1');
  // Same co-location one storey band up: an external wall's E6 run and a party
  // wall's P2/P3 legitimately share the internal floor slab edge.
  const isIntermediateFamilyPair = set.has('E6') && (set.has('P2') || set.has('P3'));

  if (isGroundFamilyPair || isIntermediateFamilyPair) {
    const aIds = thermalBridgeSourceHostIdSet(extraRecord(tbA));
    const bIds = thermalBridgeSourceHostIdSet(extraRecord(tbB));
    if (aIds.size === 0 || bIds.size === 0) return true;
    return !setsEqual(aIds, bIds);
  }

  if (aCode === bCode) return false;
  const aIds = thermalBridgeSourceHostIdSet(extraRecord(tbA));
  const bIds = thermalBridgeSourceHostIdSet(extraRecord(tbB));
  if (aIds.size === 0 || bIds.size === 0) return false;
  return !setsEqual(aIds, bIds);
}

/** TB × TB, duct × duct, pipe × pipe — not cross-type. */
function appendColinearSegmentOverlapIssues(
  out: LinearThermalBridgeIssue[],
  list: readonly Element[],
  floors: Floor[],
): void {
  // Each duct's unit point once per pass (resolving it rebuilds the unit's runs), and the
  // effective floors only when a duct pair needs them.
  let effectiveFloors: StackFloor[] | undefined;
  const unitPointByDuct = new Map<Element, Vec3 | null>();
  const ductUnitPoint = (duct: Element): Vec3 | null => {
    if (!unitPointByDuct.has(duct)) {
      effectiveFloors ??= withEffectiveStoreyHeights(floors, list as Element[]);
      unitPointByDuct.set(duct, ductRunUnitPoint(duct as MechanicalVentilationDuctwork, list, effectiveFloors));
    }
    return unitPointByDuct.get(duct)!;
  };
  for (const elementType of SERVICE_LINE_ELEMENT_TYPES) {
    const g = COLINEAR_OVERLAP_GROUP_BY_TYPE[elementType];
    const els = list.filter((e) => e.type === elementType && !e.isPlaceholder) as Element[];
    for (const [i, j] of segmentOverlapCandidatePairs(els)) {
      const a = els[i]!;
      const b = els[j]!;
      const stretch = overlapStretchBetweenSegmentElements(a, b);
      if (!stretch || g.isExempt(a, b, ductUnitPoint)) continue;
      const overlapLen = stretch.length;
      const overlapStretch: [Vec3, Vec3] = [stretch.start, stretch.end];

      const jta = elementType === 'ThermalBridgeLinear' ? junctionTypeFromExtra(extraRecord(a as ThermalBridgeLinear)) : undefined;
      const jtb = elementType === 'ThermalBridgeLinear' ? junctionTypeFromExtra(extraRecord(b as ThermalBridgeLinear)) : undefined;

      const msg = (other: Element): string => {
        const jtOther =
          elementType === 'ThermalBridgeLinear'
            ? junctionTypeFromExtra(extraRecord(other as ThermalBridgeLinear))
            : undefined;
        const suffix = jtOther ? ` (${jtOther})` : '';
        return `Overlaps another ${g.singular} (~${overlapLen.toFixed(2)} m along the common run) with "${other.name || other.id}"${suffix} — ${g.riskNote}.`;
      };

      out.push(
        linearThermalBridgeIssue({
          elementId: a.id,
          name: a.name || a.id,
          junctionType: jta,
          kind: 'overlap_duplicate_colinear_segment',
          message: msg(b),
          severity: 'error',
          overlapStretch,
        }),
      );
      out.push(
        linearThermalBridgeIssue({
          elementId: b.id,
          name: b.name || b.id,
          junctionType: jtb,
          kind: 'overlap_duplicate_colinear_segment',
          message: msg(a),
          severity: 'error',
          overlapStretch,
        }),
      );
    }
  }
}
