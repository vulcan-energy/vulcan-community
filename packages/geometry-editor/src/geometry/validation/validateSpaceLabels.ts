// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { SpaceLabel, Zone } from '../types';
import { withHostFindings, type HostValidationFindings, type ValidationIssue, type ValidationResult } from './types';
import {
  aggregateSpaceLabelsForZone,
  formatTreatedFloorAreaMismatch,
  TREATED_FLOOR_AREA_FIELD,
  getTreatedFloorAreaLabelMismatch,
  isLivingRoomSpaceLabel,
  isSpaceLabelOpenToLivingRoom,
  resolveRoomTypeRule,
  spaceLabelPlanAreaM2,
} from '../../lib/spaceLabelDerivation';
import {
  analyzeSpaceLabelGeometry,
  analyzeZoneSpaceLabels,
  isMaterialTreatedAreaDifference,
} from '../../lib/spaceLabelGeometry';
import type { Element } from '../types';
import { elementFloorIndex, getTreatedFloorElements, isVerticalLineWall, treatedFloorAreaByLevel } from '../../lib/zoneDerivation';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { fingerprintInferenceWallSet } from '../../lib/spaceInference/inferSpacesFromWalls';

export type SpaceLabelValidationContext = {
  zones: Zone[];
  elementsById?: Record<string, Element>;
  /** With `elementsById`, the walls an edited inferred label is checked against (`fingerprintInferenceWallSet`). */
  floors?: Array<{ zIndex: number }>;
  /** Issues the host adds for a task the user chose to run. */
  hostFindings?: HostValidationFindings | null;
};

/** Space labels by name, as the editor lists them: "Kitchen", "Kitchen" and "Hall", or "A", "B" and "C". */
function labelNames(ids: readonly string[], spaceLabelsById: Readonly<Record<string, SpaceLabel>>): string {
  const names = ids.flatMap((id) => (spaceLabelsById[id] ? [`"${spaceLabelsById[id].name}"`] : []));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
}

const ADJACENCY_EPS_M = 0.03;
/** Stairs and partition thickness leave a few percent unlabelled; a forgotten room leaves more. */
const UNLABELLED_FLOOR_WARNING_MIN_M2 = 1;
const UNLABELLED_FLOOR_WARNING_RATIO = 0.05;
const MIN_SHARED_EDGE_M = 0.1;

type Point2 = { x: number; y: number };

function toRing2(label: SpaceLabel): Point2[] {
  return (label.coordinates ?? []).map((c) => ({ x: c.x, y: c.y }));
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function distancePointToLine(p: Point2, a: Point2, b: Point2): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len = Math.hypot(vx, vy);
  if (len <= ADJACENCY_EPS_M) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(cross(vx, vy, p.x - a.x, p.y - a.y)) / len;
}

function sharedCollinearLength(a: Point2, b: Point2, c: Point2, d: Point2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const cdx = d.x - c.x;
  const cdy = d.y - c.y;
  const abLen = Math.hypot(abx, aby);
  const cdLen = Math.hypot(cdx, cdy);
  if (abLen <= ADJACENCY_EPS_M || cdLen <= ADJACENCY_EPS_M) return 0;

  const parallel = Math.abs(cross(abx, aby, cdx, cdy)) / (abLen * cdLen) <= 0.001;
  if (!parallel) return 0;
  if (distancePointToLine(c, a, b) > ADJACENCY_EPS_M || distancePointToLine(d, a, b) > ADJACENCY_EPS_M) {
    return 0;
  }

  const ux = abx / abLen;
  const uy = aby / abLen;
  const project = (p: Point2): number => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const s0 = 0;
  const s1 = abLen;
  const t0 = project(c);
  const t1 = project(d);
  const overlap = Math.min(Math.max(s0, s1), Math.max(t0, t1)) - Math.max(Math.min(s0, s1), Math.min(t0, t1));
  return Math.max(0, overlap);
}

function ringsShareBoundary(a: Point2[], b: Point2[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]!;
    const a1 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j]!;
      const b1 = b[(j + 1) % b.length]!;
      if (sharedCollinearLength(a0, a1, b0, b1) >= MIN_SHARED_EDGE_M) return true;
    }
  }
  return false;
}

function isAdjacentToLivingRoom(label: SpaceLabel, labels: SpaceLabel[]): boolean {
  const ring = toRing2(label);
  return labels.some((other) => {
    if (other.id === label.id) return false;
    if (other.zoneId !== label.zoneId || other.storey !== label.storey) return false;
    if (!isLivingRoomSpaceLabel(other)) return false;
    return ringsShareBoundary(ring, toRing2(other));
  });
}

export function getOpenToLivingRoomAdjacencyWarning(label: SpaceLabel, labels: SpaceLabel[]): string | null {
  if (!isSpaceLabelOpenToLivingRoom(label)) return null;
  if (isAdjacentToLivingRoom(label, labels)) return null;
  return `Space label "${label.name}" is open to the living room but does not touch a living room space. Move the space label next to a living room space, or clear Open to living on the space label.`;
}

/**
 * Warnings for Space labels, plus errors when treated floor area is materially wrong.
 */
export function validateSpaceLabels(
  spaceLabelsById: Record<string, SpaceLabel>,
  spaceLabelIds: string[],
  context: SpaceLabelValidationContext,
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const warn = (
    message: string,
    spaceLabelId?: string,
    spaceLabelIds?: string[],
  ): ValidationIssue => ({
    message,
    source: 'geometry',
    ...(spaceLabelId ? { spaceLabelId } : {}),
    ...(spaceLabelIds && spaceLabelIds.length > 0 ? { spaceLabelIds } : {}),
  });

  const primaryZoneId = context.zones.find((z) => !z.isPlaceholder)?.id;
  const primaryZone = context.zones.find((z) => !z.isPlaceholder);
  const elements = Object.values(context.elementsById ?? {}).filter(Boolean);
  // The walls as they are now, by zone, as the room finder prints them (syncInferredSpaceLabelsForZone).
  const wallPrints = new Map<string, string>();
  const currentWallPrint = (zoneId: string): string => {
    if (!context.floors || !context.elementsById) return '';
    if (!wallPrints.has(zoneId)) wallPrints.set(zoneId, fingerprintInferenceWallSet(elements, zoneId, context.floors));
    return wallPrints.get(zoneId)!;
  };
  const primaryLabels = spaceLabelIds
    .map((id) => spaceLabelsById[id])
    .filter((label): label is SpaceLabel => !!label && (!primaryZoneId || label.zoneId === primaryZoneId));
  const allLabels = spaceLabelIds
    .map((id) => spaceLabelsById[id])
    .filter((label): label is SpaceLabel => !!label);
  const geometryAnalysis = primaryZone
    ? analyzeZoneSpaceLabels(primaryZone.id, primaryLabels, elements)
    : analyzeSpaceLabelGeometry(primaryLabels);
  // The untyped labels the zone's area counts as rest of the dwelling (none while no label has a type).
  const countedUntyped = new Set(primaryZone ? aggregateSpaceLabelsForZone(primaryLabels, primaryZone.id, undefined, geometryAnalysis).countedUntypedLabelIds : []);

  for (const id of spaceLabelIds) {
    const label = spaceLabelsById[id];
    if (!label) continue;

    const rt = label.room_type?.trim() ?? '';
    if (!rt) {
      warnings.push(
        warn(
          countedUntyped.has(id)
            ? `Space label "${label.name}" has no room type, so Vulcan counts it as rest of the dwelling. Choose its room type.`
            : `Space label "${label.name}" has no room type. Choose its room type.`,
          id,
        ),
      );
      continue;
    }

    const coords = label.coordinates;
    if (!coords || coords.length < 3) {
      warnings.push(warn(`Space label "${label.name}" has fewer than three corners. Redraw the space label.`, id));
      continue;
    }

    const area = spaceLabelPlanAreaM2(label);
    if (area <= 0) {
      warnings.push(warn(`Space label "${label.name}" has no plan area. Redraw the space label.`, id));
    }

    const { known } = resolveRoomTypeRule(rt);
    if (!known) {
      warnings.push(
        warn(
          `Space label "${label.name}" has a room type Vulcan does not know ("${rt}"), so its area counts as the rest of the dwelling. Choose a room type for the space label.`,
          id,
        ),
      );
    }

    const openToLivingWarning = getOpenToLivingRoomAdjacencyWarning(label, allLabels);
    if (openToLivingWarning) {
      warnings.push(warn(openToLivingWarning, id));
    }

    if (primaryZoneId && label.zoneId !== primaryZoneId) {
      warnings.push(
        warn(
          `Space label "${label.name}" is not on the primary thermal zone, so Vulcan does not count its area. Move the space label onto the primary thermal zone.`,
          id,
        ),
      );
    }

    const source = label.source ?? label.extra_json?.space_label_source;
    const inferredPrint = typeof label.extra_json?.inference_wall_print === 'string'
      ? label.extra_json.inference_wall_print
      : '';
    const currentPrint = source === 'edited_inferred' && inferredPrint ? currentWallPrint(label.zoneId) : '';
    if (currentPrint && inferredPrint !== currentPrint) {
      warnings.push(
        warn(
          `The walls changed after you edited room "${label.name}". Use Refresh footprints to update the room.`,
          id,
        ),
      );
    }
  }

  for (const issue of geometryAnalysis.issues) {
    warnings.push(warn(
      `Space labels ${labelNames(issue.labelIds, spaceLabelsById)} overlap by ${issue.areaM2.toFixed(2)} m², so Vulcan leaves that area out of the room areas. Move the labels so they do not overlap.`,
      undefined,
      issue.labelIds,
    ));
  }

  for (const [storey, coverage] of geometryAnalysis.storeyCoverage) {
    if (!isMaterialTreatedAreaDifference(coverage.outsideM2, coverage.labelledM2)) continue;
    const ids = [...coverage.outsideLabelIds];
    const one = ids.length === 1;
    issues.push(warn(
      `${one ? 'Space label' : 'Space labels'} ${labelNames(ids, spaceLabelsById)} on ${fhsFloorCodeForCanvasFloor(storey)} ${one ? 'is' : 'are'} ${coverage.outsideM2.toFixed(1)} m² outside the treated floor, so that area is not in the treated floor area. Move ${one ? 'it' : 'them'} onto the floor, or draw the missing floor.`,
      undefined,
      ids,
    ));
  }

  if (primaryZone && primaryLabels.some((label) => (label.room_type?.trim() ?? '') !== '')) {
    const zoneElements = elements.filter((el) => el.zoneId === primaryZone.id);
    const levelsThatAreStoreys = new Set(
      zoneElements.filter(isVerticalLineWall).map(elementFloorIndex).filter((level): level is number => level !== null),
    );
    for (const floor of getTreatedFloorElements(zoneElements)) {
      const level = elementFloorIndex(floor);
      if (level === null) continue;
      if (floor.type === 'BuildingElementGround' || (floor as { pitch?: number }).pitch === 180) levelsThatAreStoreys.add(level);
    }
    for (const [level, floorM2] of treatedFloorAreaByLevel(zoneElements)) {
      const levelLabels = primaryLabels.filter((label) => Math.floor(label.coordinates[0]?.z ?? Number.NaN) === level);
      // A pitch-0 partition alone, with no walls or labels on its level, is a ceiling and not a missed storey.
      if (levelLabels.length === 0 && !levelsThatAreStoreys.has(level)) continue;
      const labelledM2 = levelLabels.reduce(
        (sum, label) => sum + (geometryAnalysis.effectiveAreasByLabelId[label.id] ?? 0),
        0,
      );
      const unlabelledM2 = floorM2 - labelledM2;
      if (unlabelledM2 > UNLABELLED_FLOOR_WARNING_MIN_M2 && unlabelledM2 / floorM2 > UNLABELLED_FLOOR_WARNING_RATIO) {
        warnings.push(warn(
          `${unlabelledM2.toFixed(1)} m² of the floor on ${fhsFloorCodeForCanvasFloor(level)} has no space label, so it is not in the treated floor area. Label that area, unless the area is not part of the dwelling.`,
        ));
      }
    }
  }

  // The zone's area is the treated floor area on every target (vulcan-model-transform `build_zone_structure`:
  // Core's zone area, FHS and HEM:EPC's living room and rest of dwelling areas), so the check runs on every target.
  if (primaryZone) {
    const mismatch = getTreatedFloorAreaLabelMismatch(primaryZone, primaryLabels, geometryAnalysis);
    if (mismatch) issues.push({ ...warn(formatTreatedFloorAreaMismatch(mismatch)), fieldKey: TREATED_FLOOR_AREA_FIELD });
  }

  const host = context.hostFindings;
  const own = spaceLabelIds.flatMap((id) => (host?.spaceLabels?.[id] ?? []).map((issue) => ({ ...issue, spaceLabelId: id })));
  const result = withHostFindings(issues, warnings, own, host?.blockingWarnings);
  return {
    hasIssues: result.issues.length > 0,
    issues: result.issues,
    hasWarnings: result.warnings.length > 0,
    warnings: result.warnings,
  };
}
