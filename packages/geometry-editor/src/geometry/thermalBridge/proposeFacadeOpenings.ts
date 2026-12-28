// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Preview-only proposals for façade opening thermal bridges (E1–E4, plus E5/E6 wall–floor, E19 option).
 * Wall openings only: vertical façade (pitch 90 or unset), 2-point line geometry.
 *
 * **Jambs (`jamb_first` / `jamb_second`)** — One vertical E4 line at each **end of the opening segment**
 * (`coordinates[0]` and `coordinates[1]`). This is **not** “left/right when facing the façade”; reversing
 * the segment swaps which endpoint is “first”. For SAP both jambs use the same default ψ (E4).
 *
 * **Messy geometry** — If the two endpoints have different Z, we still assume a **rectangular** opening:
 * sill level = `min(z0, z1)`, top = sill + `height`. Very skewed or non-vertical openings are not modeled;
 * fix the window line in the canvas rather than inferring complex shapes here.
 *
 * **Elevation** — `base_height` is **absolute** sill height in metres above model ground (same as
 * `geometry3dMapper` / `getElementBaseElevation`). When **`floors`** is passed from the store, wall–floor
 * rows (E5/E6) compare the sill to the **slab elevation** of that storey, or to the linked non-basement
 * ground surface for ground E5.
 * Without `floors`, only **ground** wall–floor (E5) is inferred from coarse Z (no intermediate foot).
 */

import { dist2XY } from './proposeAdjacentWallJunction';
import type { StackFloor } from '../../lib/elementCanvasFloor';
import { roundToTwoDecimals, isVerticalPitch } from '../constants';
import { normalizeProfilePoints, readProfiledLineFace, type ProfilePoint } from '../../lib/profileLineFace';
import {
  elementBaseElevationMForTb,
  elementFloorZIndexForTb,
  slabElevationMForFloorZ,
} from '../../lib/geometry3dMapper';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import type { Floor } from '../../geometry/types';
import type {
  BuildingElementAdjacentConditionedSpace,
  BuildingElementGround,
  BuildingElementOpaque,
  BuildingElementTransparent,
  Element,
  ThermalBridgeLinear,
} from '../types';
import { isVulcanUiPartyFloorElement } from '../../lib/assemblyMaterialFabric';
import { psiTable37ForCode } from '../../lib/simplifiedFabricMap';
import {
  findLinkedAdjacentConditionedFloorForLineElement,
  findLinkedGroundSlabForLineElement,
  nonBasementGroundSurfaceElevationM,
  storeyOfPoints,
} from '../../lib/suspendedFloorGeometry';
import { findLinkedBasementGroundForLineElement, isBasementGroundElement } from '../../lib/basementGeometry';

import { DEFAULT_TB_DEDUPE_TOLERANCE_M, lengthMismatch } from './thermalBridgeTolerances';
import { overlapStretchParallelSegments3D } from './linearTbSegmentOverlap';

const last = <T,>(list: T[]): T => list[list.length - 1]!;

/** Re-export for callers importing from facade openings. */
export { DEFAULT_TB_DEDUPE_TOLERANCE_M };
/** Re-export for callers importing from facade openings. */
export { psiTable37ForCode } from '../../lib/simplifiedFabricMap';

/**
 * Below this sill elevation (m above model zero), we omit **E3** (no separate sill detail) and instead
 * propose **E5** (wall–floor) along the opening foot — see `wall_ground_foot` role.
 */
export const SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M = 0.08;

const Z_MATCH_EPS = 1e-4;

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

/**
 * Sill elevation (m above ground) for TB geometry: matches 3D window placement — prefer `base_height`
 * when present; otherwise `min` of endpoint Z (metres in free-drawn canvas).
 */
/** Shared by transparent openings and opaque external doors (CSV / canvas). */
export type FacadeOpeningLineLike = Pick<BuildingElementTransparent, 'coordinates' | 'base_height'>;

export function openingSillElevationMForFacadeTb(t: FacadeOpeningLineLike): {
  zBottomM: number;
  zCoord0: number;
  zCoord1: number;
  usedBaseHeight: boolean;
} {
  const coords = t.coordinates;
  const p0 = coords[0];
  const p1 = coords[1];
  const z0 = typeof p0.z === 'number' && Number.isFinite(p0.z) ? p0.z : 0;
  const z1 = typeof p1.z === 'number' && Number.isFinite(p1.z) ? p1.z : 0;
  const bh = t.base_height;
  if (isFiniteNonNegative(bh)) {
    return { zBottomM: bh, zCoord0: z0, zCoord1: z1, usedBaseHeight: true };
  }
  return { zBottomM: Math.min(z0, z1), zCoord0: z0, zCoord1: z1, usedBaseHeight: false };
}

/** Shared by façade and roof-window jamb proposals. */
export function jambReason(
  openingName: string,
  end: 'first' | 'second',
  usedBaseHeight: boolean,
  z0: number,
  z1: number,
): string {
  const which = end === 'first' ? 'first' : 'second';
  if (usedBaseHeight) {
    return `Jamb at ${which} line point of "${openingName}" (sill elevation from base_height)`;
  }
  if (Math.abs(z0 - z1) > Z_MATCH_EPS) {
    return `Jamb at ${which} line point of "${openingName}" (endpoints had different Z; sill = min Z)`;
  }
  return `Jamb at ${which} line point of "${openingName}" (matches opening height)`;
}

export type FacadeOpeningEdgeRole =
  | 'lintel'
  | 'sill'
  /** Wall–floor junction under opening when sill (E3) is skipped — default E5, optional E19 in UI. */
  | 'wall_ground_foot'
  /** Wall–intermediate-floor junction under opening (E6) — sill near that storey’s slab elevation. */
  | 'wall_intermediate_floor_foot'
  | 'jamb_first'
  | 'jamb_second'
  /** Roof window / rooflight (SAP R1–R3): head, sill, jambs — sloped (`pitch` ≠ 90) or flat (`pitch` 0°). */
  | 'roof_window_head'
  | 'roof_window_sill'
  | 'roof_window_jamb_first'
  | 'roof_window_jamb_second'
  /** Roof window / flat rooflight kerb or upstand (R11) — plan line at sill, separate from R2 in assessment if needed. */
  | 'rooflight_kerb'
  /** Closed external-wall loop in plan: convex (E16) vs reflex / re-entrant (E17), CCW positive area. */
  | 'external_corner_convex'
  | 'external_corner_reentrant'
  /** E5 along an external wall run at ground (not under an opening foot already covered by `wall_ground_foot`). */
  | 'wall_ground_continuous'
  /** E6 along an external wall run at an intermediate floor slab (minus `wall_intermediate_floor_foot` spans). */
  | 'wall_intermediate_continuous'
  /**
   * **P2/P3** (auto): `BuildingElementPartyWall` × horizontal pitch-0 conditioned floor adjacent
   * (`proposePartyWallIntermediateFloorP2P3ThermalBridges`). **P1** / **P6** are party-wall floor junctions only;
   * external wall × ground slab uses **`wall_ground_continuous`** (**E5** / **E19**), not this role.
   */
  | 'party_wall_junction'
  /**
   * External wall × horizontal pitch-0 **`BuildingElementAdjacentUnconditionedSpace_Simple`** exposed floor —
   * Table 3.7 **E20** / **E21** (junction with an **external** wall). **P7** / **P8** are the party-wall analogues.
   */
  | 'unheated_adjacent_wall_junction'
  /** Flat horizontal roof deck edge (`pitch` 0°) — E14 default; E15 (parapet) via dropdown, same line. */
  | 'flat_roof_edge'
  /** Party `BuildingElementPartyWall` line meets external wall — E18. */
  | 'party_to_external_e18'
  /** Sloped roof: low eaves line (E10 / E11). */
  | 'sloped_roof_eaves'
  /** Sloped roof: gable end in plan, perpendicular to first edge (E12 / E13). */
  | 'sloped_roof_gable'
  /** Sloped roof: edge nearly parallel to eaves in plan (R4 / R5 ridge; R6 where a heated slope meets a flat ceiling). */
  | 'sloped_roof_ridge'
  /** Hip or valley between two heated roof planes (R10, or R4 via the dropdown). */
  | 'sloped_roof_hip'
  /** External wall meets horizontal party-**floor** run (E7), pitch 0 with party flag. */
  | 'e7_party_floor_external'
  /** `BuildingElementGround` basement type edge in plan (E22). */
  | 'basement_floor_edge'
  /** Party `BuildingElementPartyWall` colinear with a sloped roof plan edge (P4 / P5). */
  | 'party_wall_to_sloped_roof'
  /** Party wall colinear with a flat (`pitch` 0°) external roof deck edge — **P4** only. */
  | 'party_wall_to_flat_roof'
  /**
   * Sloped roof opaque plan edge × vertical adjacent segment — Table 3.7 **R8** / **R9** (topology inference).
   */
  | 'sloped_roof_to_adjacent_wall_r8_r9'
  /** Dormer roof plane × host roof plane fallback — Table 3.7 **R10**. */
  | 'dormer_roof_to_host_roof_r10';

export interface FacadeOpeningTbProposal {
  proposalId: string;
  openingId: string;
  openingName: string;
  zoneId: string | undefined;
  edgeRole: FacadeOpeningEdgeRole;
  /** User-editable in preview; starts as default for the edge. */
  junctionCode: string;
  suggestedLengthM: number;
  linearThermalTransmittance: number;
  reason: string;
  coordinates: [{ x: number; y: number; z: number }, { x: number; y: number; z: number }];
  /**
   * When set (e.g. wall–floor E5), prefer this for `ThermalBridgeLinear.parent_element` (host wall).
   * Otherwise the preview uses the opening name.
   */
  parentElementForTb?: string | null;
  /** E16/E17: both `BuildingElementOpaque` ids meeting at the plan corner (persisted to `thermal_bridge_source`). */
  cornerHostWallIds?: readonly [string, string];
  /** Generic host pair used when a proposal spans two known fabric elements. */
  hostElementIds?: readonly [string, string];
  /** R8/R9: `[roofElementId, adjacentElementId]` for `thermal_bridge_source` host pairing. */
  roofAdjacentPairIds?: readonly [string, string];
  /** Optional canvas storey membership override; coordinates keep physical metre elevations. */
  floorStoreyIndexForTb?: number;
}

/** Default junction code per edge (Table 3.7 codes: E1/E2 lintel, E3 sill, E4 jamb, E5/E6 wall–floor, E16/E17 corners, R1–R3 roof windows, P adjacent). */
export function defaultJunctionCodeForEdge(
  role: FacadeOpeningEdgeRole,
):
  | 'E1'
  | 'E3'
  | 'E4'
  | 'E5'
  | 'E6'
  | 'E10'
  | 'E11'
  | 'E12'
  | 'E13'
  | 'E16'
  | 'E17'
  | 'E7'
  | 'E18'
  | 'E14'
  | 'E22'
  | 'R1'
  | 'R2'
  | 'R3'
  | 'R4'
  | 'R5'
  | 'R11'
  | 'P1'
  | 'P2'
  | 'P3'
  | 'P4'
  | 'P5'
  | 'E20'
  | 'E21'
  | 'E24'
  | 'R6'
  | 'R7'
  | 'R8'
  | 'R9'
  | 'R10'
  | 'P6'
  | 'P7'
  | 'P8' {
  if (role === 'party_wall_junction') return 'P2';
  if (role === 'unheated_adjacent_wall_junction') return 'E20';
  if (role === 'party_wall_to_sloped_roof') return 'P4';
  if (role === 'party_wall_to_flat_roof') return 'P4';
  if (role === 'roof_window_head') return 'R1';
  if (role === 'roof_window_sill') return 'R2';
  if (role === 'roof_window_jamb_first' || role === 'roof_window_jamb_second') return 'R3';
  if (role === 'rooflight_kerb') return 'R11';
  if (role === 'sloped_roof_ridge') return 'R4';
  if (role === 'lintel') return 'E1';
  if (role === 'sill') return 'E3';
  if (role === 'wall_ground_foot' || role === 'wall_ground_continuous') return 'E5';
  if (role === 'wall_intermediate_floor_foot' || role === 'wall_intermediate_continuous') return 'E6';
  if (role === 'external_corner_convex') return 'E16';
  if (role === 'external_corner_reentrant') return 'E17';
  if (role === 'flat_roof_edge') return 'E14';
  if (role === 'party_to_external_e18') return 'E18';
  if (role === 'sloped_roof_eaves') return 'E10';
  if (role === 'sloped_roof_gable') return 'E12';
  if (role === 'e7_party_floor_external') return 'E7';
  if (role === 'basement_floor_edge') return 'E22';
  if (role === 'sloped_roof_to_adjacent_wall_r8_r9') return 'R8';
  if (role === 'dormer_roof_to_host_roof_r10' || role === 'sloped_roof_hip') return 'R10';
  return 'E4';
}

/** Junction codes allowed in the preview dropdown for this edge role. */
export function junctionOptionsForFacadeEdgeRole(role: FacadeOpeningEdgeRole): readonly string[] {
  /** P6 = inverted ground floor (same ψ as P1); chosen on the same auto rows as P1. */
  if (role === 'party_wall_junction') return ['P1', 'P2', 'P3', 'P6', 'P7', 'P8'];
  if (role === 'unheated_adjacent_wall_junction') return ['E20', 'E21'];
  if (role === 'roof_window_head') return ['R1'];
  if (role === 'roof_window_sill') return ['R2'];
  if (role === 'roof_window_jamb_first' || role === 'roof_window_jamb_second') return ['R3'];
  if (role === 'wall_ground_foot' || role === 'wall_ground_continuous') return ['E5', 'E19'];
  if (role === 'wall_intermediate_floor_foot' || role === 'wall_intermediate_continuous') return ['E6'];
  if (role === 'external_corner_convex' || role === 'external_corner_reentrant') return ['E16', 'E17'];
  if (role === 'flat_roof_edge') return ['E14', 'E15', 'E24'];
  if (role === 'party_to_external_e18') return ['E18'];
  if (role === 'sloped_roof_eaves') return ['E10', 'E11'];
  if (role === 'sloped_roof_gable') return ['E12', 'E13'];
  if (role === 'sloped_roof_ridge') return ['R4', 'R5', 'R6'];
  if (role === 'sloped_roof_hip') return ['R10', 'R4'];
  if (role === 'e7_party_floor_external') return ['E7'];
  if (role === 'basement_floor_edge') return ['E22'];
  if (role === 'party_wall_to_sloped_roof') return ['P4', 'P5'];
  if (role === 'party_wall_to_flat_roof') return ['P4'];
  if (role === 'rooflight_kerb') return ['R11'];
  if (role === 'sloped_roof_to_adjacent_wall_r8_r9') return ['R8', 'R9', 'E24'];
  if (role === 'dormer_roof_to_host_roof_r10') return ['R10'];
  return ['E1', 'E2', 'E3', 'E4'];
}

export function coerceJunctionCodeForEdgeRole(
  role: FacadeOpeningEdgeRole,
  proposalDefault: string,
  override: string | undefined,
): string {
  const opts = junctionOptionsForFacadeEdgeRole(role);
  if (override !== undefined && opts.includes(override)) return override;
  if (opts.includes(proposalDefault)) return proposalDefault;
  return opts[0] ?? proposalDefault;
}

/**
 * True if this transparent element is treated as a vertical wall opening (not roof / sloped polygon).
 */
export function isWallFacadeOpening(el: BuildingElementTransparent): boolean {
  if (el.isPlaceholder) return false;
  const coords = el.coordinates;
  if (!coords || coords.length !== 2) return false;

  const pitch = el.pitch;
  if (typeof pitch === 'number' && Number.isFinite(pitch) && !isVerticalPitch(pitch)) {
    return false;
  }

  const w = typeof el.width === 'number' && el.width > 0 ? el.width : dist2XY(coords[0], coords[1]);
  return w > 0 && typeof el.height === 'number' && el.height > 0;
}

/**
 * External doors are often modeled as {@link BuildingElementOpaque} with `is_external_door` (not transparent).
 * Same façade TB rules as windows when pitch is vertical (90° or unset) and width/height are set.
 */
export function isExternalDoorFacadeOpening(el: BuildingElementOpaque): boolean {
  if (el.isPlaceholder) return false;
  if (el.is_external_door !== true) return false;
  const coords = el.coordinates;
  if (!coords || coords.length !== 2) return false;

  const pitch = el.pitch;
  if (typeof pitch === 'number' && Number.isFinite(pitch) && !isVerticalPitch(pitch)) {
    return false;
  }

  const w = typeof el.width === 'number' && el.width > 0 ? el.width : dist2XY(coords[0], coords[1]);
  return w > 0 && typeof el.height === 'number' && el.height > 0;
}

/** Window/door line openings sharing façade TB geometry fields. */
type VerticalFacadeOpeningHost = {
  id: string;
  name: string;
  zoneId?: string;
  parent_element: string | null;
  coordinates: BuildingElementTransparent['coordinates'];
  width: number;
  height: number;
  base_height?: number;
  extra_json?: Record<string, unknown>;
};

function hostWallForFacadeOpening(
  opening: VerticalFacadeOpeningHost,
  elements: Element[],
): BuildingElementOpaque | null {
  const hostWallName =
    typeof opening.parent_element === 'string' && opening.parent_element.trim() !== ''
      ? opening.parent_element.trim()
      : null;
  if (!hostWallName) return null;
  return elements.find(
    (el): el is BuildingElementOpaque =>
      el.type === 'BuildingElementOpaque' &&
      el.zoneId === opening.zoneId &&
      (el.name ?? '').trim() === hostWallName,
  ) ?? null;
}

function linkedGroundSlabForFacadeOpening(
  opening: VerticalFacadeOpeningHost,
  elements: Element[],
): BuildingElementGround | null {
  // A ground floor on the opening's own storey only: a wall over a basement stands on the storey below.
  const onStorey = (host: { coordinates: ReadonlyArray<{ z?: number }> }) => elements.filter(
    (el): el is BuildingElementGround =>
      el.type === 'BuildingElementGround' && !isBasementGroundElement(el)
      && storeyOfPoints(el.coordinates) === storeyOfPoints(host.coordinates),
  );
  const hostWall = hostWallForFacadeOpening(opening, elements);
  if (hostWall) {
    const linked = findLinkedGroundSlabForLineElement(hostWall, onStorey(hostWall));
    if (linked) return linked;
  }
  return findLinkedGroundSlabForLineElement(opening, onStorey(opening));
}

function linkedConditionedFloorForFacadeOpening(
  opening: VerticalFacadeOpeningHost,
  elements: Element[],
): BuildingElementAdjacentConditionedSpace | null {
  const conditionedFloors = elements.filter(
    (el): el is BuildingElementAdjacentConditionedSpace =>
      el.type === 'BuildingElementAdjacentConditionedSpace' &&
      !el.isPlaceholder &&
      !isVulcanUiPartyFloorElement(el),
  );
  const hostWall = hostWallForFacadeOpening(opening, elements);
  if (hostWall) {
    const linked = findLinkedAdjacentConditionedFloorForLineElement(hostWall, conditionedFloors);
    if (linked) return linked;
  }
  return findLinkedAdjacentConditionedFloorForLineElement(opening, conditionedFloors);
}

function linkedBasementGroundForFacadeOpening(
  opening: VerticalFacadeOpeningHost,
  elements: Element[],
): ReturnType<typeof findLinkedBasementGroundForLineElement> {
  const hostWall = hostWallForFacadeOpening(opening, elements);
  if (hostWall) {
    const linked = findLinkedBasementGroundForLineElement(hostWall, elements);
    if (linked) return linked;
  }
  return findLinkedBasementGroundForLineElement(opening, elements);
}

function appendFacadeOpeningThermalBridgeProposalsForHost(
  t: VerticalFacadeOpeningHost,
  elements: Element[],
  floors: StackFloor[] | undefined,
  useFloors: boolean,
  out: FacadeOpeningTbProposal[],
): void {
  // The callers' filters (isWallFacadeOpening, isExternalDoorFacadeOpening) pass only an opening with a height.
  if (typeof t.height !== 'number' || !(t.height > 0)) return;
  const hostWall =
    typeof t.parent_element === 'string' && t.parent_element.trim() !== '' ? t.parent_element.trim() : null;

  const coords = t.coordinates;
  const p0 = coords[0]!;
  const p1 = coords[1]!;
  const { zBottomM, zCoord0: z0, zCoord1: z1, usedBaseHeight } = openingSillElevationMForFacadeTb(t);

  let zSill: number;
  let useGroundWallFloor: boolean;
  let useIntermediateWallFloor: boolean;
  const linkedGroundSlab = linkedGroundSlabForFacadeOpening(t, elements);
  const linkedGroundSurfaceM = linkedGroundSlab
    ? nonBasementGroundSurfaceElevationM(linkedGroundSlab)
    : null;
  const linkedConditionedFloor = linkedConditionedFloorForFacadeOpening(t, elements);
  const linkedBasementGround = linkedBasementGroundForFacadeOpening(t, elements);
  const linkedToBasementGround = linkedBasementGround !== null;
  // With no ground floor linked, the foot of an opening on its zone's lowest storey is the ground
  // floor's; over a storey below (a basement on F0), it is a sill. Not a storey number: F1 is not
  // the lowest storey when a basement is drawn on F0.
  const openingStorey = storeyOfPoints(t.coordinates);
  const onLowestStorey = !elements.some((el) => el.zoneId === t.zoneId
    && Array.isArray(el.coordinates) && el.coordinates.length > 0
    && storeyOfPoints(el.coordinates as ReadonlyArray<{ z?: number }>) < openingStorey);
  const unheatedBasementWallFloorTargetM =
    linkedBasementGround?.ground.floor_type === 'Unheated_basement'
      ? linkedBasementGround.targetBaseHeightM
      : null;

  if (useFloors && floors) {
    const sillAbsM = elementBaseElevationMForTb(t as Element, floors);
    const floorZ = elementFloorZIndexForTb(t as Element, floors);
    const slabElevM = slabElevationMForFloorZ(floorZ, floors);
    const linkedGroundTargetM = linkedGroundSlab
      ? linkedGroundSurfaceM ?? elementBaseElevationMForTb(linkedGroundSlab, floors)
      : null;
    const linkedConditionedTargetM = linkedConditionedFloor
      ? elementBaseElevationMForTb(linkedConditionedFloor, floors)
      : null;
    const nearStoreySlab = Math.abs(sillAbsM - slabElevM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    const nearLinkedGroundSlab =
      linkedGroundTargetM !== null &&
      Math.abs(sillAbsM - linkedGroundTargetM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    const nearLinkedConditionedFloor =
      linkedConditionedTargetM !== null &&
      Math.abs(sillAbsM - linkedConditionedTargetM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    const nearUnheatedBasementWallFloor =
      unheatedBasementWallFloorTargetM !== null &&
      Math.abs(sillAbsM - unheatedBasementWallFloorTargetM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    if (nearUnheatedBasementWallFloor) {
      useGroundWallFloor = false;
      useIntermediateWallFloor = true;
    } else if (nearLinkedGroundSlab && !linkedToBasementGround) {
      useGroundWallFloor = true;
      useIntermediateWallFloor = false;
    } else if (nearLinkedConditionedFloor) {
      useGroundWallFloor = false;
      useIntermediateWallFloor = true;
    } else {
      useGroundWallFloor = nearStoreySlab && onLowestStorey && !linkedToBasementGround;
      useIntermediateWallFloor = nearStoreySlab && floorZ >= 1;
    }
    zSill = nearUnheatedBasementWallFloor
      ? unheatedBasementWallFloorTargetM
      : useGroundWallFloor && linkedGroundTargetM !== null
        ? linkedGroundTargetM
        : useIntermediateWallFloor && nearLinkedConditionedFloor && linkedConditionedTargetM !== null
          ? linkedConditionedTargetM
        : sillAbsM;
  } else {
    const nearLinkedGroundSurface =
      linkedGroundSurfaceM !== null && Math.abs(zBottomM - linkedGroundSurfaceM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    const nearUnheatedBasementWallFloor =
      unheatedBasementWallFloorTargetM !== null &&
      Math.abs(zBottomM - unheatedBasementWallFloorTargetM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;
    zSill = nearUnheatedBasementWallFloor
      ? unheatedBasementWallFloorTargetM
      : nearLinkedGroundSurface
        ? linkedGroundSurfaceM
        : zBottomM;
    useGroundWallFloor =
      onLowestStorey &&
      !linkedToBasementGround &&
      (nearLinkedGroundSurface || zBottomM <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M);
    useIntermediateWallFloor = nearUnheatedBasementWallFloor;
  }

  const geomWidthM = roundToTwoDecimals(dist2XY(p0, p1));
  const width = typeof t.width === 'number' && t.width > 0 ? t.width : geomWidthM;
  const height = t.height;

  const zTop = zSill + height;
  const horizontalLengthM = geomWidthM > 0 ? geomWidthM : width;

  // A shaped opening (Custom top): lintel and sill follow its edges, each jamb is its height at
  // that end. A flat opening keeps its width and stored height.
  const face = readProfiledLineFace(t.extra_json);
  const topEdge = face && normalizeProfilePoints(face.top_profile);
  const bottomEdge = face && normalizeProfilePoints(face.bottom_profile);
  const shaped = topEdge && bottomEdge ? { top: topEdge, bottom: bottomEdge } : null;
  // A bridge is a straight run whose length the store derives from its two points, so a shaped
  // edge is one run per straight part of it.
  const edgeRuns = (edge: ProfilePoint[]) => {
    const at = (p: ProfilePoint) => ({ x: p0.x + (p1.x - p0.x) * p.t, y: p0.y + (p1.y - p0.y) * p.t, z: zSill + p.h });
    const runs: Array<{ coords: [ReturnType<typeof at>, ReturnType<typeof at>]; length: number }> = [];
    // One run per straight part: drop points that lie on the line through their neighbours.
    const bends = edge.filter((p, k) => {
      if (k === 0 || k === edge.length - 1) return true;
      const [a, b] = [edge[k - 1]!, edge[k + 1]!];
      return Math.abs(a.h + ((b.h - a.h) * (p.t - a.t)) / (b.t - a.t) - p.h) > 1e-6;
    });
    for (let k = 1; k < bends.length; k += 1) {
      const [a, b] = [at(bends[k - 1]!), at(bends[k]!)];
      const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      if (length > 1e-6) runs.push({ coords: [a, b], length });
    }
    return runs;
  };

  const sillA = { x: p0.x, y: p0.y, z: shaped ? zSill + shaped.bottom[0]!.h : zSill };
  const sillB = { x: p1.x, y: p1.y, z: shaped ? zSill + last(shaped.bottom).h : zSill };
  const headA = { x: p0.x, y: p0.y, z: shaped ? zSill + shaped.top[0]!.h : zTop };
  const headB = { x: p1.x, y: p1.y, z: shaped ? zSill + last(shaped.top).h : zTop };
  const jambFirstBottom = sillA;
  const jambFirstTop = headA;
  const jambSecondBottom = sillB;
  const jambSecondTop = headB;
  const usesUnheatedBasementWallFloor =
    useIntermediateWallFloor &&
    unheatedBasementWallFloorTargetM !== null &&
    Math.abs(zSill - unheatedBasementWallFloorTargetM) <= SKIP_SILL_THERMAL_BRIDGE_BELOW_Z_M;

  const roles: Array<{
    role: FacadeOpeningEdgeRole;
    /** Proposal id suffix when an edge has several runs; the role otherwise. */
    id?: string;
    coords: [typeof sillA, typeof sillB];
    length: number;
    reason: string;
    parentElementForTb?: string | null;
  }> = [
    ...(shaped
      ? edgeRuns(shaped.top).map((run, k) => ({
          role: 'lintel' as const,
          id: `lintel:${k}`,
          ...run,
          reason: `Lintel run along part ${k + 1} of the shaped top of opening "${t.name}"`,
        }))
      : [{
          role: 'lintel' as const,
          coords: [headA, headB] as [typeof sillA, typeof sillB],
          length: horizontalLengthM,
          reason: `Lintel run along top of opening "${t.name}" (segment length in plan)`,
        }]),
    ...(useIntermediateWallFloor
      ? [
          {
            role: 'wall_intermediate_floor_foot' as const,
            coords: [sillA, sillB] as [typeof sillA, typeof sillB],
            length: horizontalLengthM,
            reason: usesUnheatedBasementWallFloor
              ? `Wall–unheated-basement floor junction under "${t.name}" (E6 replaces the E3 sill: the sill is near the top of the basement walls)`
              : `Wall–intermediate-floor junction under "${t.name}" (E6 replaces the E3 sill: the sill is near the intermediate floor)`,
            parentElementForTb: hostWall,
          },
        ]
      : useGroundWallFloor
        ? [
            {
              role: 'wall_ground_foot' as const,
              coords: [sillA, sillB] as [typeof sillA, typeof sillB],
              length: horizontalLengthM,
              reason: `Wall–floor junction under "${t.name}" (E5 replaces E3 sill where opening meets ground)`,
              parentElementForTb: hostWall,
            },
          ]
        : shaped
          ? edgeRuns(shaped.bottom).map((run, k) => ({
              role: 'sill' as const,
              id: `sill:${k}`,
              ...run,
              reason: `Sill along part ${k + 1} of the shaped bottom of opening "${t.name}"`,
            }))
          : [
              {
                role: 'sill' as const,
                coords: [sillA, sillB] as [typeof sillA, typeof sillB],
                length: horizontalLengthM,
                reason: `Sill along bottom of opening "${t.name}"`,
              },
            ]),
    {
      role: 'jamb_first',
      coords: [jambFirstBottom, jambFirstTop],
      length: shaped ? headA.z - sillA.z : height,
      reason: jambReason(t.name, 'first', usedBaseHeight, z0, z1),
    },
    {
      role: 'jamb_second',
      coords: [jambSecondBottom, jambSecondTop],
      length: shaped ? headB.z - sillB.z : height,
      reason: jambReason(t.name, 'second', usedBaseHeight, z0, z1),
    },
  ];

  for (const row of roles) {
    // A shaped opening whose top meets its bottom at an end (an apex window) has no jamb there.
    if (shaped && row.length <= 1e-6) continue;
    const code = defaultJunctionCodeForEdge(row.role);
    const proposal: FacadeOpeningTbProposal = {
      proposalId: `${t.id}:${row.id ?? row.role}`,
      openingId: t.id,
      openingName: t.name,
      zoneId: t.zoneId,
      edgeRole: row.role,
      junctionCode: code,
      suggestedLengthM: roundToTwoDecimals(row.length),
      linearThermalTransmittance: psiTable37ForCode(code),
      reason: row.reason,
      coordinates: row.coords,
    };
    if (row.parentElementForTb !== undefined) {
      proposal.parentElementForTb = row.parentElementForTb;
    }
    out.push(proposal);
  }
}

/**
 * A door or window in a party wall: the converter sends it as a party element next to a heated space
 * (`openings_in_party_or_sheltered_walls_as_their_walls`; HEMIE's party window, `window.py`
 * `_party_window_building_element`), which loses no heat, so its edges are no junctions, as the party
 * wall's own face has none. One in a wall to an unheated space keeps its edges: that wall is a
 * heat-loss wall here (`isHeatLossLineWall`), and HEMIE counts it in the y-value area.
 */
function isInPartyWall(opening: VerticalFacadeOpeningHost, elements: readonly Element[]): boolean {
  return !!opening.parent_element && elements.some((host) => host.type === 'BuildingElementPartyWall'
    && host.name === opening.parent_element && host.zoneId === opening.zoneId);
}

/**
 * Build up to four linear TB proposals (lintel, sill, two jambs) for each qualifying wall opening.
 *
 * @param floors — When provided (e.g. from `geometryStore.floors`), E5/E6 wall–floor uses absolute sill vs slab
 *   elevation. Unheated basement wall/floor feet use `height_basement_walls` and E6. When omitted, normal
 *   intermediate-storey E6 is not inferred, but linked unheated-basement E6 can still be inferred.
 */
export function proposeFacadeOpeningThermalBridges(elements: Element[], rawFloors?: Floor[]): FacadeOpeningTbProposal[] {
  const floors = withEffectiveStoreyHeights(rawFloors, elements);
  const out: FacadeOpeningTbProposal[] = [];
  const useFloors = Boolean(floors && floors.length > 0);

  for (const el of elements) {
    if (el.type === 'BuildingElementTransparent') {
      const t = el as BuildingElementTransparent;
      if (!isWallFacadeOpening(t) || isInPartyWall(t, elements)) continue;
      appendFacadeOpeningThermalBridgeProposalsForHost(t, elements, floors, useFloors, out);
    } else if (el.type === 'BuildingElementOpaque') {
      const o = el as BuildingElementOpaque;
      if (!isExternalDoorFacadeOpening(o) || isInPartyWall(o, elements)) continue;
      appendFacadeOpeningThermalBridgeProposalsForHost(o, elements, floors, useFloors, out);
    }
  }

  return out;
}

type ProposalDedupeStatus = 'new' | 'duplicate';

export interface AnnotatedFacadeProposal extends FacadeOpeningTbProposal {
  status: ProposalDedupeStatus;
  /** When duplicate, best-matching existing TB id if found. */
  matchedExistingId?: string;
}

/** Junction types that stand for the same junction as this proposal (a lintel saved as E2 is the E1 proposal). */
export function junctionTypesForProposal(p: Pick<FacadeOpeningTbProposal, 'edgeRole' | 'junctionCode'>): Set<string> {
  const options = new Set(junctionOptionsForFacadeEdgeRole(p.edgeRole));
  options.add(p.junctionCode);
  if (p.edgeRole === 'roof_window_sill') options.add('R11');
  return options;
}

/**
 * A flat-roof deck at base height 0/blank used to sit at 0 m and now sits at the top of its storey,
 * so rows saved before then carry the old z: match these edges on plan position only.
 */
export function proposalMatchesOnPlanOnly(p: Pick<FacadeOpeningTbProposal, 'edgeRole'>): boolean {
  return p.edgeRole === 'flat_roof_edge' || p.edgeRole === 'party_wall_to_flat_roof';
}

/** The `parent_element` a row added from this proposal saves: its host, else the opening. */
export function savedParentForProposal(p: Pick<FacadeOpeningTbProposal, 'parentElementForTb' | 'openingName'>): string {
  const host = p.parentElementForTb !== undefined && p.parentElementForTb !== null ? String(p.parentElementForTb).trim() : '';
  return host !== '' ? host : p.openingName;
}

/** The zone a row added from this proposal saves: its own, else its opening's. */
export function savedZoneForProposal(
  p: Pick<FacadeOpeningTbProposal, 'zoneId' | 'openingId'>,
  elementsById: Readonly<Record<string, Element>>,
): string | undefined {
  return p.zoneId?.trim() || (elementsById[p.openingId] as { zoneId?: string } | undefined)?.zoneId?.trim() || undefined;
}

/** A row and a proposer line agree within this distance (coordinates are saved at 0.01 m). */
export const PROPOSED_LINE_TOL_M = 0.02;

export type TbPoint = { x: number; y: number; z: number };

/** Distance from `q` to segment a–b, in plan or in 3D. */
function distanceToSegment(q: TbPoint, a: TbPoint, b: TbPoint, planOnly: boolean): number {
  const dz = planOnly ? 0 : b.z - a.z;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy + dz * dz;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy + (planOnly ? 0 : (q.z - a.z) * dz)) / len2));
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy), planOnly ? 0 : q.z - (a.z + t * dz));
}

/** True when `covered` falls short of `want` beyond the length tolerance. */
function lengthMismatchOrShort(covered: number, want: number): boolean {
  return covered < want && lengthMismatch(covered, want);
}

export function lineInsideProposal(c: ThermalBridgeLinear['coordinates'], p: FacadeOpeningTbProposal): boolean {
  if (!c || c.length < 2) return false;
  const [a, b] = p.coordinates;
  const planOnly = proposalMatchesOnPlanOnly(p);
  return distanceToSegment(c[0]!, a, b, planOnly) <= PROPOSED_LINE_TOL_M && distanceToSegment(c[1]!, a, b, planOnly) <= PROPOSED_LINE_TOL_M;
}

/**
 * The rows of the proposal's junction family that the overlap check finds on its line
 * ({@link overlapStretchParallelSegments3D}, the rule behind the double-count issue), each with the
 * part of the proposal it covers (0 at one end, 1 at the other). Position decides, whatever the zone
 * or host a row names: a row that overlaps the proposal is reported as a double count if both stay.
 * A row longer than the proposal covers it all; a row beside its line covers none of it.
 */
function rowSpansOnProposal(
  p: FacadeOpeningTbProposal,
  rows: readonly ThermalBridgeLinear[],
): { tb: ThermalBridgeLinear; s0: number; s1: number }[] {
  const types = junctionTypesForProposal(p);
  const [a, b] = p.coordinates;
  const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  if (length < 1e-9) return [];
  const planOnly = proposalMatchesOnPlanOnly(p);
  return rows.flatMap((tb) => {
    const jt = tb.extra_json?.junction_type;
    const c = tb.coordinates;
    if (tb.isPlaceholder || typeof jt !== 'string' || !types.has(jt) || !c || c.length < 2) return [];
    // A flat-roof edge row may carry an old height: compare it at the proposal's height.
    const [c0, c1] = planOnly ? [{ ...c[0]!, z: a.z }, { ...c[1]!, z: b.z }] : [c[0]!, c[1]!];
    const stretch = overlapStretchParallelSegments3D(a, b, c0, c1);
    if (!stretch) return [];
    const at = (q: TbPoint) => Math.hypot(q.x - a.x, q.y - a.y, q.z - a.z) / length;
    return [{ tb, s0: at(stretch.start), s1: at(stretch.end) }];
  });
}

/**
 * Length of the proposal that the rows of its junction family on its line cover between them
 * ({@link rowSpansOnProposal}). One rule for "already added" and for the Inventory length check.
 */
export function coveredLengthOnProposal(p: FacadeOpeningTbProposal, rows: readonly ThermalBridgeLinear[]): number {
  return coveredFraction(rowSpansOnProposal(p, rows)) * p.suggestedLengthM;
}

/** The union of the spans: rows that overlap count once, so an overlap cannot hide a gap. */
function coveredFraction(spans: readonly { s0: number; s1: number }[]): number {
  let covered = 0;
  let end = -Infinity;
  for (const { s0, s1 } of [...spans].sort((x, y) => x.s0 - y.s0)) {
    const start = Math.max(s0, end);
    if (s1 > start) covered += s1 - start;
    end = Math.max(end, s1);
  }
  return covered;
}

/**
 * Tag a proposal as duplicate when the saved rows of its junction family on its line cover its length ({@link coveredLengthOnProposal}). Any option offered for the edge role counts: a lintel
 * saved as E2 is the E1 proposal, and suggesting it again would double-count ψ·L. Rows saved per
 * storey cover a full-height corner together; one full-length row covers the door foot and the runs
 * either side. A row's midpoint alone never decides it.
 */
export function annotateProposalsWithDedupe(
  proposals: FacadeOpeningTbProposal[],
  elements: Element[],
): AnnotatedFacadeProposal[] {
  const existing = elements.filter((e): e is ThermalBridgeLinear => e.type === 'ThermalBridgeLinear' && !e.isPlaceholder);

  return proposals.map((p) => {
    const spans = rowSpansOnProposal(p, existing);
    // The row that covers most of the proposal stands for it.
    const matched = lengthMismatchOrShort(coveredFraction(spans) * p.suggestedLengthM, p.suggestedLengthM)
      ? undefined
      : spans.reduce<(typeof spans)[number] | undefined>((best, r) => (!best || r.s1 - r.s0 > best.s1 - best.s0 ? r : best), undefined)?.tb;

    if (matched) {
      return {
        ...p,
        status: 'duplicate',
        matchedExistingId: matched.id,
      };
    }
    return { ...p, status: 'new' };
  });
}
