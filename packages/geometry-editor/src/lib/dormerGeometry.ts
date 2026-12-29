// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import type {
  BuildingElementOpaque,
  BuildingElementTransparent,
  Element,
  Floor,
} from '../geometry/types';
import { clipOr, robustClipping } from './fitRoof';
import { isPlainMessageError, plainMessageError, shownErrorText } from './jsonTypes';
import { notPitchedRoofPatch } from './shapeUtils';
import { getOpaqueHostBaseElevationAlignedWith3D } from './geometry3dMapper';
import { normalizeOrientation360Deg, roundToTwoDecimals, pitchFacing } from '../geometry/constants';
import type { Pair } from 'polygon-clipping';
import { calculatePolygonArea } from './polygonSync';
import { isPointInPolygon2D } from './pointInPolygon';
import { planarPolygonArea3D } from './planarPolygonArea';
import { dropAssemblyEnvelopeOnFabricOverride } from './assemblyAppliedUi';
import type { ArealHeatCapacityInput } from '../../../geometry-editor-host/src/schemaPort';
import { profiledFaceMeanHeight, reverseProfiledLineFace, type ProfileLineFace } from './profileLineFace';
import { formatRoofRole, getHemieBundle, moveStoredPlanPoints, parseRoofRole } from './hemieBundles';
import { outsidePlanes } from './roofElement';
import { openNoticeLine } from './openNoticeLine';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import {
  computeSlopedPolygonInwardNormal2D,
  elevationAtSlopedVertexM,
} from './geometry3dSloped';
import { orientation360FromSegmentOutwardModelXY, orientation360SlopedFromFirstEdge } from './openingSegmentOutward';
import {
  isOrientationPitchAxis,
  slopeHingeContourSegment,
  slopedPolygonPlaneBasis,
} from './slopePitchAxis';

export type DormerType = 'mono-pitch' | 'flat' | 'gable-front' | 'hip';

/** Mono-pitch and flat dormers have one roof sloping (or level) back onto the host roof. */
function hasSingleRoof(dormerType: DormerType): boolean {
  return dormerType === 'mono-pitch' || dormerType === 'flat';
}
export type DormerBundleRole =
  | 'front-wall-anchor'
  | 'left-cheek-wall'
  | 'right-cheek-wall'
  | 'left-side-window'
  | 'right-side-window'
  | 'roof'
  | 'left-roof'
  | 'right-roof'
  | 'front-roof'
  | 'window';

export interface DormerPlacementDefaults {
  dormerWidth: number;
  dormerDepth: number;
  frontWallHeight: number;
  dormerRoofPitch: number;
  gableRoofPitch: number;
  windowWidth: number;
  windowHeight: number;
  windowSillHeight: number;
  frameAreaFraction: number;
  isUnheatedPitchedRoof: boolean;
  /**
   * Existing buildings: the same window in the cheek walls (the dormer's side window). True makes
   * both; an object makes only the sides it names. Not stored: each side has its window while its
   * member exists (`getDormerWindowMembers`), so a rebuild never brings back a removed one. Unset is
   * No: a new dormer starts without them.
   */
  sideWindows?: boolean | { left: boolean; right: boolean };
  /**
   * False: the draft makes no front window. Not stored: the dormer has one while its window member
   * exists (`getDormerWindowMembers`), so a rebuild keeps the assessor's answer. Unset is Yes: a new
   * dormer starts with one.
   */
  frontWindow?: boolean;
  /**
   * Not a size: the sizes the assessor typed (`DormerBundleEditor`). Stored with the sizes, so a later edit (a shape
   * change) that would change one is refused, and the other sizes are drawn to fit the slope.
   */
  typedSizes?: string[];
}

export interface DormerPlanPoint {
  x: number;
  y: number;
}

export interface DormerHostBasis {
  uAxis: [number, number];
  vAxis: [number, number];
  eavesStart: [number, number];
  eavesEnd: [number, number];
}

export interface DormerCutoutParams {
  dormerType: DormerType;
  windowCenterPlanPoint: DormerPlanPoint;
  dormerWidth: number;
  dormerDepth: number;
}

export interface DormerBundleNames {
  frontWall: string;
  leftCheekWall: string;
  rightCheekWall: string;
  roofs: string[];
  window: string;
}

interface DormerBundleMemberDraft {
  role: DormerBundleRole;
  name: string;
  type: 'BuildingElementOpaque' | 'BuildingElementTransparent';
  parent: string | null;
  updates: Partial<BuildingElementOpaque> | Partial<BuildingElementTransparent>;
}

export interface DormerBundleDraft {
  bundleId: string;
  bundleName: string;
  dormerType: DormerType;
  cutoutPolygon: Array<{ x: number; y: number; z: number }>;
  hostCutoutProjectedArea: number;
  hostCutoutSurfaceArea: number;
  names: DormerBundleNames;
  members: DormerBundleMemberDraft[];
  frontWall: Partial<BuildingElementOpaque>;
  leftCheekWall: Partial<BuildingElementOpaque>;
  rightCheekWall: Partial<BuildingElementOpaque>;
  roof: Partial<BuildingElementOpaque>;
  roofs: Array<{ role: DormerBundleRole; name: string; element: Partial<BuildingElementOpaque> }>;
  window: Partial<BuildingElementTransparent>;
  /** The sizes the dormer is drawn at: an asked size the slope or front wall cannot take is changed to fit. */
  parameters: DormerBundleParameters;
}

export interface DormerBundleParameters extends DormerPlacementDefaults {
  dormerType: DormerType;
  windowCenterPlanPoint: DormerPlanPoint;
}

export type DormerThermalSectionKey =
  | 'front_wall'
  | 'cheek_walls'
  | 'roofs'
  | 'window';

export interface DormerThermalOverrides {
  front_wall?: Record<string, unknown>;
  cheek_walls?: Record<string, unknown>;
  roofs?: Record<string, unknown>;
  window?: Record<string, unknown>;
}

export interface DormerBundleInfo {
  kind: 'dormer';
  role: DormerBundleRole;
  bundle_id: string;
  bundle_name: string | null;
  host_element_name: string;
  anchor_name: string | null;
  roof_name: string | null;
  roof_names: string[] | null;
  window_name: string | null;
  cheek_wall_names: [string, string] | null;
  cutout_polygon: Array<{ x: number; y: number; z: number }>;
  host_cutout_projected_area: number;
  host_cutout_surface_area: number;
  parameters: Partial<DormerBundleParameters>;
  thermal_overrides: DormerThermalOverrides;
}

/** A saved dormer's own values: its shape is unset when the row has none or one the editor does not offer (`dormer_shape`). */
export interface DormerBundleMetadata extends Omit<DormerBundleParameters, 'dormerType'> {
  dormerType?: DormerType;
  kind: 'dormer';
  role: 'front-wall-anchor';
  bundle_id: string;
  bundle_name: string;
  host_element_name: string;
  roof_name: string;
  roof_names: string[];
  window_name: string;
  cheek_wall_names: [string, string];
  cutout_polygon: Array<{ x: number; y: number; z: number }>;
  host_cutout_projected_area: number;
  host_cutout_surface_area: number;
  thermal_overrides: DormerThermalOverrides;
}

export interface DormerResolvedGeometry {
  dormerType: DormerType;
  host: BuildingElementOpaque;
  hostBasis: DormerHostBasis;
  windowCenterPlanPoint: DormerPlanPoint;
  hostBaseElevationM: number;
  cutoutPolygon: Array<{ x: number; y: number; z: number }>;
  hostCutoutProjectedArea: number;
  hostCutoutSurfaceArea: number;
  frontLeft: { x: number; y: number; z: number };
  frontRight: { x: number; y: number; z: number };
  backRight: { x: number; y: number; z: number };
  backLeft: { x: number; y: number; z: number };
  frontBaseHeight: number;
  rearBaseHeight: number;
  frontWallHeight: number;
  roofFrontBaseHeight: number;
  dormerRoofPitch: number;
  gableRoofPitch: number;
  dormerWidth: number;
  dormerDepth: number;
  ridgeHeight: number;
  ridgeFront: { x: number; y: number; z: number } | null;
  ridgeBack: { x: number; y: number; z: number } | null;
  roofSideHeight: number;
  frontRoofPolygon: Array<{ x: number; y: number; z: number }>;
  leftRoofPolygon: Array<{ x: number; y: number; z: number }>;
  rightRoofPolygon: Array<{ x: number; y: number; z: number }>;
  leftRoofFacePoints: Array<{ x: number; y: number; z: number }>;
  rightRoofFacePoints: Array<{ x: number; y: number; z: number }>;
  windowWidth: number;
  windowHeight: number;
  windowSillHeight: number;
  frameAreaFraction: number;
  windowLine: Array<{ x: number; y: number; z: number }>;
  windowBaseHeight: number;
  backIntersectionLeft: { x: number; y: number; z: number; elevation: number };
  backIntersectionRight: { x: number; y: number; z: number; elevation: number };
  leftValleyPoint: { x: number; y: number; z: number; elevation: number };
  rightValleyPoint: { x: number; y: number; z: number; elevation: number };
}

const MIN_FRONT_WALL_HEIGHT_M = 0.1;
const MIN_ROOF_RISE_M = 0.12;
const MIN_WINDOW_WIDTH_M = 0.25;
// The front window's least sill and height, and the gap above it: the converter's refusal names its fixes from them.
const MIN_WINDOW_HEIGHT_M = geometryTolerances.dormer_front_window.min_height_m;
const MIN_WINDOW_SILL_M = geometryTolerances.dormer_front_window.min_sill_m;
const WINDOW_SIDE_CLEARANCE_M = 0.1;
const WINDOW_HEAD_CLEARANCE_M = geometryTolerances.dormer_front_window.head_clearance_m;
const MIN_DORMER_DEPTH_M = 0.2;
const HIP_FRONT_RIDGE_RATIO = 0.35;

const DORMER_PLACEMENT_DEFAULTS: DormerPlacementDefaults = {
  dormerWidth: 2.0,
  dormerDepth: 1.5,
  frontWallHeight: 1.2,
  dormerRoofPitch: 15,
  gableRoofPitch: 35,
  windowWidth: 1.2,
  windowHeight: 1.0,
  // The lowest sill: a 1.0 m window under a 1.2 m front wall's top (`WINDOW_HEAD_CLEARANCE_M`) fits no higher.
  windowSillHeight: MIN_WINDOW_SILL_M,
  frameAreaFraction: 0.25,
  isUnheatedPitchedRoof: false,
};


function generateUniqueName(baseName: string, existingNames: Set<string>): string {
  if (!existingNames.has(baseName)) {
    existingNames.add(baseName);
    return baseName;
  }

  let suffix = 2;
  let candidate = `${baseName} ${suffix}`;
  while (existingNames.has(candidate)) {
    suffix += 1;
    candidate = `${baseName} ${suffix}`;
  }
  existingNames.add(candidate);
  return candidate;
}

function generateUniqueIndexedName(baseName: string, existingNames: Set<string>): string {
  let suffix = 1;
  let candidate = `${baseName} ${suffix}`;
  while (existingNames.has(candidate)) {
    suffix += 1;
    candidate = `${baseName} ${suffix}`;
  }
  existingNames.add(candidate);
  return candidate;
}

function slugifyDormerType(dormerType: DormerType): string {
  return dormerType.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function roundToThreeDecimals(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The parts of a dormer that share one fabric (`thermal_overrides`), by their role. */
export const DORMER_SECTION_ROLES: Readonly<Record<keyof DormerThermalOverrides, readonly DormerBundleRole[]>> = {
  front_wall: ['front-wall-anchor'],
  cheek_walls: ['left-cheek-wall', 'right-cheek-wall'],
  roofs: ['roof', 'front-roof', 'left-roof', 'right-roof'],
  window: ['window'],
};

const DORMER_STRUCTURAL_EXTRA_JSON_KEYS = new Set(['dormer_bundle', 'geometry_face', 'parent_netting_area']);

function sanitizeDormerThermalExtraJson(
  value: unknown,
): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const cleaned = Object.fromEntries(
    Object.entries(record).filter(([key, entryValue]) => {
      if (DORMER_STRUCTURAL_EXTRA_JSON_KEYS.has(key)) return false;
      return entryValue !== undefined;
    }),
  );
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function parseDormerThermalOverrides(value: unknown): DormerThermalOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const record = value as Record<string, unknown>;
  return {
    front_wall: sanitizeDormerThermalExtraJson(record.front_wall),
    cheek_walls: sanitizeDormerThermalExtraJson(record.cheek_walls),
    roofs: sanitizeDormerThermalExtraJson(record.roofs),
    window: sanitizeDormerThermalExtraJson(record.window),
  };
}

function mergeDormerStructuralAndThermalExtraJson(
  structural: Record<string, unknown>,
  thermalOverride?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...thermalOverride,
    ...structural,
  };
}

export function getDormerThermalOverrideExtraJson(
  extraJson: Record<string, unknown> | undefined | null,
): Record<string, unknown> | undefined {
  return sanitizeDormerThermalExtraJson(extraJson);
}

/**
 * A dormer thermal section's next override after an edit. Overrides bypass `updateElement`
 * (they regenerate the bundle), so the assembly override rule runs here, against the base the
 * section rendered: the stored override, or the representative member's own values.
 */
export function dormerThermalOverrideAfterEdit(
  elementType: string,
  currentOverride: Record<string, unknown> | undefined,
  representativeExtraJson: Record<string, unknown> | undefined,
  editedExtraJson: Record<string, unknown> | undefined,
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> | undefined {
  const edited = sanitizeDormerThermalExtraJson(editedExtraJson);
  const base = currentOverride ?? sanitizeDormerThermalExtraJson(representativeExtraJson);
  if (!base) return edited;
  return {
    // A rebuild keeps what a member has (`mergeDormerExtraJson`): a value that the edit takes off is written as none.
    ...Object.fromEntries(Object.keys(base).map((key) => [key, undefined])),
    ...dropAssemblyEnvelopeOnFabricOverride(elementType, base, edited ?? {}, arealHeatCapacity),
  };
}

type DormerLinePoint = { x: number; y: number; z: number };

type ProfiledLineFaceGeometry = ProfileLineFace;

type PlanarFace3DGeometry = {
  kind: 'planar-face-3d';
  points: Array<{ x: number; y: number; z: number }>;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function cross2D(a: [number, number], b: [number, number]): number {
  return a[0] * b[1] - a[1] * b[0];
}

function getDormerInteriorPlanPoint(resolved: DormerResolvedGeometry): DormerPlanPoint {
  const [vx, vy] = resolved.hostBasis.vAxis;
  return {
    x: resolved.windowCenterPlanPoint.x + vx * (resolved.dormerDepth / 2),
    y: resolved.windowCenterPlanPoint.y + vy * (resolved.dormerDepth / 2),
  };
}

function shouldFlipSegmentAwayFromInterior(
  coordinates: [DormerLinePoint, DormerLinePoint],
  interiorPoint: DormerPlanPoint,
): boolean {
  const [start, end] = coordinates;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length <= 1e-9) return false;

  const centerX = (start.x + end.x) / 2;
  const centerY = (start.y + end.y) / 2;
  const outwardX = dy / length;
  const outwardY = -dx / length;
  const toInteriorX = interiorPoint.x - centerX;
  const toInteriorY = interiorPoint.y - centerY;

  return (outwardX * toInteriorX) + (outwardY * toInteriorY) > 0;
}

/** Same convention as {@link deriveWallProperties} for 2-point walls (math wall direction minus global offset). */
function deriveOrientationFromLine(
  coordinates: [DormerLinePoint, DormerLinePoint],
  globalOrientationOffset: number,
): number {
  const [start, end] = coordinates;
  const outward = orientation360FromSegmentOutwardModelXY(start.x, start.y, end.x, end.y, 0);
  const orientation360 = normalizeOrientation360Deg((outward ?? 0) - globalOrientationOffset);
  return roundToTwoDecimals(orientation360);
}

/** Sloped roof faces: same as sloped PV / {@link polygonSync} (uses global orientation offset). */
function deriveOrientationFromSegmentOutwardNormal(
  points: DormerLinePoint[],
  globalOrientationOffset: number,
): number {
  if (points.length < 2) return 0;
  const [start, end] = points;
  const o = orientation360SlopedFromFirstEdge(
    start.x,
    start.y,
    end.x,
    end.y,
    globalOrientationOffset,
  );
  return roundToTwoDecimals(o ?? 0);
}

function canonicalizeDormerSegment(
  coordinates: [DormerLinePoint, DormerLinePoint],
  interiorPoint: DormerPlanPoint,
  globalOrientationOffset: number,
  geometryFace?: ProfiledLineFaceGeometry,
): {
  coordinates: [DormerLinePoint, DormerLinePoint];
  orientation360: number;
  geometryFace?: ProfiledLineFaceGeometry;
} {
  const shouldFlip = shouldFlipSegmentAwayFromInterior(coordinates, interiorPoint);
  const nextCoordinates = shouldFlip
    ? [coordinates[1], coordinates[0]] as [DormerLinePoint, DormerLinePoint]
    : coordinates;

  return {
    coordinates: nextCoordinates,
    orientation360: deriveOrientationFromLine(nextCoordinates, globalOrientationOffset),
    geometryFace: geometryFace
      ? (shouldFlip ? reverseProfiledLineFace(geometryFace) : geometryFace)
      : undefined,
  };
}

function pointsMatch(
  left: DormerLinePoint,
  right: DormerLinePoint,
): boolean {
  return left.x === right.x && left.y === right.y && left.z === right.z;
}

function buildDormerCheekFaceGeometry(
  coordinates: [DormerLinePoint, DormerLinePoint],
  frontPoint: DormerLinePoint,
  frontBaseElevation: number,
  frontTopElevation: number,
  cheekEndElevation: number,
): PlanarFace3DGeometry {
  const [first, second] = coordinates;
  const firstIsFront = pointsMatch(first, frontPoint);
  const front = firstIsFront ? first : second;
  const cheekEnd = firstIsFront ? second : first;
  const frontBottom = { x: front.x, y: front.y, z: frontBaseElevation };
  const frontTop = { x: front.x, y: front.y, z: frontTopElevation };
  const apex = { x: cheekEnd.x, y: cheekEnd.y, z: cheekEndElevation };

  return {
    kind: 'planar-face-3d',
    points: firstIsFront
      ? [frontBottom, frontTop, apex]
      : [apex, frontBottom, frontTop],
  };
}

function reversePolygonKeepingLeadEdge<T>(points: T[]): T[] {
  if (points.length < 2) return points.slice();
  return [points[1], points[0], ...points.slice(2).reverse()];
}

function offsetPointAlongAxis(
  point: DormerLinePoint,
  axis: [number, number],
  distance: number,
): DormerLinePoint {
  return {
    x: point.x + axis[0] * distance,
    y: point.y + axis[1] * distance,
    z: point.z,
  };
}

function canonicalizeDormerPolygonLeadEdge<T extends DormerLinePoint>(
  points: T[],
  interiorPoint: DormerPlanPoint,
): T[] {
  if (points.length < 2) return points.slice();
  const leadEdge: [DormerLinePoint, DormerLinePoint] = [points[0], points[1]];
  return shouldFlipSegmentAwayFromInterior(leadEdge, interiorPoint)
    ? reversePolygonKeepingLeadEdge(points)
    : points.slice();
}

function distanceAlongDirectionToPolygonBoundary(
  origin: [number, number],
  direction: [number, number],
  polygon: Array<[number, number]>,
): number | null {
  if (polygon.length < 3) return null;
  let best: number | null = null;

  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const segment: [number, number] = [b[0] - a[0], b[1] - a[1]];
    const delta: [number, number] = [a[0] - origin[0], a[1] - origin[1]];
    const denom = cross2D(direction, segment);
    if (Math.abs(denom) < 1e-9) continue;

    const t = cross2D(delta, segment) / denom;
    const u = cross2D(delta, direction) / denom;
    if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      if (best === null || t < best) best = t;
    }
  }

  return best;
}

function buildDormerBundleNames(
  existingNames: Set<string>,
  hostName: string,
  dormerType: DormerType,
): DormerBundleNames {
  const hostLabel = hostName.trim() || 'Dormer';
  const typeLabel =
    dormerType === 'gable-front'
      ? 'Gable Dormer'
      : dormerType === 'hip'
        ? 'Hip Dormer'
        : dormerType === 'flat'
          ? 'Flat Dormer'
          : 'Dormer';
  const roofNames =
    hasSingleRoof(dormerType)
      ? [generateUniqueName(`${hostLabel} ${typeLabel} Roof`, existingNames)]
      : dormerType === 'gable-front'
        ? [
            generateUniqueName(`${hostLabel} ${typeLabel} Left Roof`, existingNames),
            generateUniqueName(`${hostLabel} ${typeLabel} Right Roof`, existingNames),
          ]
        : [
            generateUniqueName(`${hostLabel} ${typeLabel} Front Roof`, existingNames),
            generateUniqueName(`${hostLabel} ${typeLabel} Left Roof`, existingNames),
            generateUniqueName(`${hostLabel} ${typeLabel} Right Roof`, existingNames),
          ];

  return {
    frontWall: generateUniqueName(`${hostLabel} ${typeLabel} Front Wall`, existingNames),
    leftCheekWall: generateUniqueName(`${hostLabel} ${typeLabel} Left Cheek`, existingNames),
    rightCheekWall: generateUniqueName(`${hostLabel} ${typeLabel} Right Cheek`, existingNames),
    roofs: roofNames,
    window: generateUniqueName(`${hostLabel} ${typeLabel} Window`, existingNames),
  };
}

function buildDormerBundleDisplayName(
  existingBundleNames: Set<string>,
  hostName: string,
): string {
  const hostLabel = hostName.trim() || 'Dormer';
  return generateUniqueIndexedName(`${hostLabel} Dormer`, existingBundleNames);
}

function getHostPlanPoints(host: BuildingElementOpaque): Array<[number, number]> {
  return host.coordinates.map(({ x, y }) => [x, y]);
}

function normalize2D(x: number, y: number): [number, number] | null {
  const len = Math.hypot(x, y);
  if (len < 1e-9) return null;
  return [x / len, y / len];
}

function parseDormerParameters(raw: unknown): Partial<DormerBundleParameters> {
  if (!raw || typeof raw !== 'object') return {};
  const params = raw as Record<string, unknown>;
  const windowCenterPlanPoint =
    params.windowCenterPlanPoint &&
    typeof params.windowCenterPlanPoint === 'object' &&
    isFiniteNumber((params.windowCenterPlanPoint as Record<string, unknown>).x) &&
    isFiniteNumber((params.windowCenterPlanPoint as Record<string, unknown>).y)
      ? {
          x: (params.windowCenterPlanPoint as Record<string, number>).x,
          y: (params.windowCenterPlanPoint as Record<string, number>).y,
        }
      : undefined;

  return {
    dormerType:
      params.dormerType === 'gable-front' ||
      params.dormerType === 'hip' ||
      params.dormerType === 'mono-pitch' ||
      params.dormerType === 'flat'
        ? params.dormerType
        : undefined,
    windowCenterPlanPoint,
    dormerWidth: isFiniteNumber(params.dormerWidth) ? params.dormerWidth : undefined,
    dormerDepth: isFiniteNumber(params.dormerDepth) ? params.dormerDepth : undefined,
    frontWallHeight: isFiniteNumber(params.frontWallHeight) ? params.frontWallHeight : undefined,
    dormerRoofPitch: isFiniteNumber(params.dormerRoofPitch) ? params.dormerRoofPitch : undefined,
    gableRoofPitch: isFiniteNumber(params.gableRoofPitch) ? params.gableRoofPitch : undefined,
    windowWidth: isFiniteNumber(params.windowWidth) ? params.windowWidth : undefined,
    windowHeight: isFiniteNumber(params.windowHeight) ? params.windowHeight : undefined,
    windowSillHeight: isFiniteNumber(params.windowSillHeight) ? params.windowSillHeight : undefined,
    frameAreaFraction: isFiniteNumber(params.frameAreaFraction) ? params.frameAreaFraction : undefined,
    isUnheatedPitchedRoof:
      typeof params.isUnheatedPitchedRoof === 'boolean'
        ? params.isUnheatedPitchedRoof
        : undefined,
    typedSizes: Array.isArray(params.typedSizes)
      ? params.typedSizes.filter((key): key is string => (DORMER_SIZE_KEYS as readonly string[]).includes(key as string))
      : undefined,
  };
}

function parseDormerPolygon(raw: unknown): Array<{ x: number; y: number; z: number }> {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (point): point is { x: number; y: number; z: number } =>
      !!point &&
      typeof point === 'object' &&
      isFiniteNumber((point as Record<string, unknown>).x) &&
      isFiniteNumber((point as Record<string, unknown>).y) &&
      isFiniteNumber((point as Record<string, unknown>).z),
  );
}

export function getDormerPlacementDefaults(): DormerPlacementDefaults {
  return { ...DORMER_PLACEMENT_DEFAULTS };
}

/**
 * Plan cutout for dormer draw-mode hover preview: same inputs as a click placement (mono-pitch, default
 * dimensions, host base elevation from `floors`). Returns null when geometry cannot be resolved.
 */
export function getDormerDrawPreviewCutoutPolygon(
  host: BuildingElementOpaque,
  windowCenterPlanPoint: DormerPlanPoint,
  floors: Floor[] = [],
  globalOrientationOffset?: number,
  /** The model: the preview runs up into the slope over a room's ceiling, as the placed dormer does. */
  elements?: Iterable<Element>,
): Array<{ x: number; y: number; z: number }> | null {
  const resolved = resolveDormerGeometry({
    host,
    dormerType: 'mono-pitch',
    windowCenterPlanPoint,
    placementDefaults: getDormerPlacementDefaults(),
    hostBaseElevationM: getDormerHostBaseElevationM(host, floors, elements),
    globalOrientationOffset,
    ...(elements ? { continuation: dormerHostContinuation(host, elements) } : {}),
  });
  if (!resolved?.cutoutPolygon?.length) return null;
  return resolved.cutoutPolygon;
}

/**
 * Reference elevation (m) at the host eaves / bottom edge of the sloped plane — same rules as the 3D
 * preview for that opaque. Callers pass the current host + floors whenever the host’s `base_height`,
 * name (roof-like), or storey binding changes so dormer solids stay aligned with the host surface.
 */
export function getDormerHostBaseElevationM(host: BuildingElementOpaque, floors: Floor[] = [], elements: Iterable<Element> = []): number {
  // The model's walls place the storey the host stands on (calculateDerivedBaseHeight).
  return getOpaqueHostBaseElevationAlignedWith3D(host, floors, [...elements]);
}

export function getDormerBundleInfo(element: Element | null | undefined): DormerBundleInfo | null {
  const raw = element?.extra_json?.dormer_bundle;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.kind !== 'dormer') return null;
  if (typeof record.bundle_id !== 'string' || typeof record.host_element_name !== 'string') return null;

  const role = record.role;
  if (
    role !== 'front-wall-anchor' &&
    role !== 'left-cheek-wall' &&
    role !== 'right-cheek-wall' &&
    role !== 'left-side-window' &&
    role !== 'right-side-window' &&
    role !== 'roof' &&
    role !== 'left-roof' &&
    role !== 'right-roof' &&
    role !== 'front-roof' &&
    role !== 'window'
  ) {
    return null;
  }

  const cheekNames =
    Array.isArray(record.cheek_wall_names) &&
    record.cheek_wall_names.length === 2 &&
    typeof record.cheek_wall_names[0] === 'string' &&
    typeof record.cheek_wall_names[1] === 'string'
      ? [record.cheek_wall_names[0], record.cheek_wall_names[1]] as [string, string]
      : null;
  const roofNames =
    Array.isArray(record.roof_names) && record.roof_names.every((name) => typeof name === 'string')
      ? record.roof_names as string[]
      : typeof record.roof_name === 'string'
        ? [record.roof_name]
        : null;

  return {
    kind: 'dormer',
    role,
    bundle_id: record.bundle_id,
    bundle_name: typeof record.bundle_name === 'string' ? record.bundle_name : null,
    host_element_name: record.host_element_name,
    anchor_name: typeof record.anchor_name === 'string' ? record.anchor_name : null,
    roof_name: typeof record.roof_name === 'string' ? record.roof_name : roofNames?.[0] ?? null,
    roof_names: roofNames,
    window_name: typeof record.window_name === 'string' ? record.window_name : null,
    cheek_wall_names: cheekNames,
    cutout_polygon: parseDormerPolygon(record.cutout_polygon),
    host_cutout_projected_area: isFiniteNumber(record.host_cutout_projected_area)
      ? record.host_cutout_projected_area
      : 0,
    host_cutout_surface_area: isFiniteNumber(record.host_cutout_surface_area)
      ? record.host_cutout_surface_area
      : isFiniteNumber(record.host_cutout_projected_area)
        ? record.host_cutout_projected_area
        : 0,
    parameters: parseDormerParameters(record.parameters),
    thermal_overrides: parseDormerThermalOverrides(record.thermal_overrides),
  };
}

/** The source tag of the size fields a dormer sets on its cheeks and roofs. */
export const DORMER_DRAWN_SOURCE = 'drawn by its dormer: change the dormer';

export function getDormerAnchorName(element: Element | null | undefined): string | null {
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo) return null;
  if (bundleInfo.role === 'front-wall-anchor') return element?.name?.trim() || null;
  return bundleInfo.anchor_name?.trim() || null;
}

export function getDormerBundleName(element: Element | null | undefined): string | null {
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo) return null;

  const explicitName = bundleInfo.bundle_name?.trim();
  if (explicitName) return explicitName;

  const anchorName = getDormerAnchorName(element)?.trim();
  if (anchorName) return anchorName;

  const hostLabel = bundleInfo.host_element_name.trim() || 'Dormer';
  return `${hostLabel} Dormer`;
}

// Whether `name` matches the auto-generated dormer bundle pattern for `hostName`:
// either the bare "<host> Dormer" fallback or the indexed "<host> Dormer N".
export function looksLikeAutoDormerBundleName(name: string, hostName: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const hostLabel = hostName.trim() || 'Dormer';
  const base = `${hostLabel} Dormer`;
  if (trimmed === base) return true;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped} \\d+$`).test(trimmed);
}

// Dormers have no `_nameAutoSync` flag (every bundle stores an explicit name), so
// auto-vs-manual is inferred from the name pattern, mirroring element naming.
export function isDormerBundleNameManual(element: Element | null | undefined): boolean {
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo) return false;
  const name = getDormerBundleName(element);
  if (!name) return false;
  return !looksLikeAutoDormerBundleName(name, bundleInfo.host_element_name);
}

// The canonical automatic bundle name for `element`'s dormer, with a unique index
// allocated against the names of all *other* dormer bundles in the model.
export function computeAutoDormerBundleName(
  element: Element | null | undefined,
  elementsById: Record<string, Element>,
): string | null {
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo) return null;
  const otherBundleNames = new Set<string>();
  for (const candidate of Object.values(elementsById)) {
    const candidateInfo = getDormerBundleInfo(candidate);
    if (!candidateInfo || candidateInfo.role !== 'front-wall-anchor') continue;
    if (candidateInfo.bundle_id === bundleInfo.bundle_id) continue;
    const candidateName = getDormerBundleName(candidate);
    if (candidateName) otherBundleNames.add(candidateName);
  }
  return buildDormerBundleDisplayName(otherBundleNames, bundleInfo.host_element_name);
}

export function getDormerBundleElementIds(
  elementsById: Record<string, Element>,
  bundleId: string,
): string[] {
  return Object.values(elementsById)
    .filter((element) => getDormerBundleInfo(element)?.bundle_id === bundleId)
    .map((element) => element.id);
}

/** The dormer's window members of these roles (`window`: the front window; the side windows). */
export function getDormerWindowMembers(
  elementsById: Record<string, Element>,
  bundleId: string,
  roles: readonly DormerBundleRole[],
): Element[] {
  return Object.values(elementsById).filter((element) => {
    const info = getDormerBundleInfo(element);
    return info?.bundle_id === bundleId && roles.includes(info.role);
  });
}

export function getDormerBundleAnchorElement(
  elementsById: Record<string, Element>,
  bundleId: string,
): Element | null {
  const members = Object.values(elementsById).filter(
    (element) => getDormerBundleInfo(element)?.bundle_id === bundleId,
  );
  if (members.length === 0) return null;

  return (
    members.find((element) => getDormerBundleInfo(element)?.role === 'front-wall-anchor') ??
    members.find((element) => {
      const anchorName = getDormerAnchorName(element);
      return !!anchorName && element.name === anchorName;
    }) ??
    members[0] ??
    null
  );
}

export function getDormerBundleMetadata(element: Element | null | undefined): DormerBundleMetadata | null {
  const bundleInfo = getDormerBundleInfo(element);
  if (!bundleInfo || bundleInfo.role !== 'front-wall-anchor') return null;
  if (!bundleInfo.roof_name || !bundleInfo.roof_names?.length || !bundleInfo.window_name || !bundleInfo.cheek_wall_names) {
    return null;
  }

  const params = bundleInfo.parameters;
  if (
    !params.windowCenterPlanPoint ||
    !isFiniteNumber(params.dormerWidth) ||
    !isFiniteNumber(params.dormerDepth) ||
    !isFiniteNumber(params.frontWallHeight) ||
    !isFiniteNumber(params.dormerRoofPitch) ||
    !isFiniteNumber(params.windowWidth) ||
    !isFiniteNumber(params.windowHeight) ||
    !isFiniteNumber(params.windowSillHeight) ||
    !isFiniteNumber(params.frameAreaFraction)
  ) {
    return null;
  }

  return {
    kind: 'dormer',
    role: 'front-wall-anchor',
    bundle_id: bundleInfo.bundle_id,
    bundle_name: getDormerBundleName(element) ?? element?.name?.trim() ?? 'Dormer',
    host_element_name: bundleInfo.host_element_name,
    roof_name: bundleInfo.roof_name,
    roof_names: bundleInfo.roof_names,
    window_name: bundleInfo.window_name,
    cheek_wall_names: bundleInfo.cheek_wall_names,
    cutout_polygon: bundleInfo.cutout_polygon,
    host_cutout_projected_area: bundleInfo.host_cutout_projected_area,
    host_cutout_surface_area: bundleInfo.host_cutout_surface_area,
    thermal_overrides: bundleInfo.thermal_overrides,
    dormerType: params.dormerType,
    windowCenterPlanPoint: params.windowCenterPlanPoint,
    dormerWidth: params.dormerWidth,
    dormerDepth: params.dormerDepth,
    frontWallHeight: params.frontWallHeight,
    dormerRoofPitch: params.dormerRoofPitch,
    gableRoofPitch: isFiniteNumber(params.gableRoofPitch)
      ? params.gableRoofPitch
      : DORMER_PLACEMENT_DEFAULTS.gableRoofPitch,
    windowWidth: params.windowWidth,
    windowHeight: params.windowHeight,
    windowSillHeight: params.windowSillHeight,
    frameAreaFraction: params.frameAreaFraction,
    isUnheatedPitchedRoof: params.isUnheatedPitchedRoof ?? false,
    ...(params.typedSizes ? { typedSizes: params.typedSizes } : {}),
  };
}

export function isDormerAnchorElement(element: Element | null | undefined): element is BuildingElementOpaque {
  return element?.type === 'BuildingElementOpaque' && getDormerBundleMetadata(element) !== null;
}

export function isValidDormerHost(
  element: Element,
  globalOrientationOffset?: number,
): element is BuildingElementOpaque {
  if (element.type !== 'BuildingElementOpaque') return false;
  if (!Array.isArray(element.coordinates) || element.coordinates.length < 3) return false;
  // A dormer goes on a roof slope, never on another dormer (`dormerHostAt`).
  if (getDormerBundleInfo(element)) return false;
  // A dormer opens into the dwelling: a loft roof is not its envelope.
  if (element.is_unheated_pitched_roof === true) return false;
  const pitch = element.pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch) || pitch <= 0 || pitchFacing(pitch) !== 'up') return false;

  const pts = getHostPlanPoints(element);
  if (isOrientationPitchAxis(element)) {
    return slopedPolygonPlaneBasis(
      pts,
      'orientation',
      element.orientation360 ?? 0,
      globalOrientationOffset as number,
    ) !== null;
  }
  const eavesStart = pts[0];
  const eavesEnd = pts[1];
  if (!eavesStart || !eavesEnd) return false;
  if (!normalize2D(eavesEnd[0] - eavesStart[0], eavesEnd[1] - eavesStart[1])) return false;

  return computeSlopedPolygonInwardNormal2D(pts) !== null;
}

/**
 * Why a dormer cannot go on `host`: it is another dormer's element. Null for any other element. `fix`:
 * the draw pill's, or the dormer editor's ("Choose a roof slope in On.").
 */
export function dormerOnDormerProblem(host: Element, fix = 'Place the dormer on a roof slope.'): string | null {
  return getDormerBundleInfo(host) ? `'${getDormerBundleName(host)}' is a dormer. ${fix}` : null;
}

/**
 * Where a dormer placed at `point` goes: the top element under it (`candidates` top first) that
 * holds one, or why it cannot go there (a dormer's own roof is the top element). Null when no
 * element under the point holds one.
 */
export function dormerHostAt(
  candidates: Element[],
  point: { x: number; y: number },
  globalOrientationOffset?: number,
): { host: BuildingElementOpaque } | { problem: string } | null {
  const under = candidates.filter((candidate) => (candidate.coordinates?.length ?? 0) >= 3 && isPointInPolygon2D(point, candidate.coordinates));
  for (const candidate of outsidePlanes(under, getHemieBundle)) {
    const problem = dormerOnDormerProblem(candidate);
    if (problem) return { problem };
    if (isValidDormerHost(candidate, globalOrientationOffset)) return { host: candidate };
  }
  return null;
}

/**
 * A room in the roof's slope runs on, in its plane, as the slope over the room's flat ceiling. A
 * dormer on the room slope may run up into it (its roof meets the main roof above the ceiling).
 */
export function dormerHostContinuation(
  host: BuildingElementOpaque,
  elements: Iterable<Element>,
): BuildingElementOpaque | undefined {
  const tag = host.extra_json?.hemie_bundle as { kind?: unknown; bundle_id?: unknown; role?: unknown } | undefined;
  if (tag?.kind !== 'roof' || typeof tag.role !== 'string') return undefined;
  const slope = parseRoofRole(tag.role);
  if (slope?.kind !== 'slope') return undefined;
  const role = formatRoofRole('over', slope.rest);
  for (const element of elements) {
    const other = element.extra_json?.hemie_bundle as { bundle_id?: unknown; role?: unknown } | undefined;
    if (element.type !== 'BuildingElementOpaque' || other?.bundle_id !== tag.bundle_id || other?.role !== role
      || element.zoneId !== host.zoneId) continue;
    // The roof part draws both pieces from one face: a different pitch is a drawing error.
    const [pitch, hostPitch] = [element.pitch, host.pitch];
    if (typeof pitch !== 'number' || !Number.isFinite(pitch)) {
      throw plainMessageError(`'${element.name}' has no pitch, so a dormer cannot run up into it from '${host.name}'. Redraw the roof part.`);
    }
    if (typeof hostPitch === 'number' && Math.abs(pitch - hostPitch) > 0.05) {
      throw plainMessageError(`'${element.name}' does not continue '${host.name}' at its pitch (${pitch}° against ${hostPitch}°). Set its pitch to ${hostPitch}°, or redraw the roof part.`);
    }
    return element;
  }
  return undefined;
}

const planRing = (points: Array<{ x: number; y: number }> | Array<[number, number]>): Pair[] =>
  points.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y]) as Pair);

/**
 * The refusal where polygon-clipping cannot join or cut the plans of `host` and the slope it runs
 * up into (`clipOr`): a plain message, so the placement shows it.
 */
const cannotJoinPlans = (host: { name: string }, continuation: { name: string }) => (failure: Error): never => {
  console.warn('[Dormer] polygon-clipping failed:', failure);
  throw plainMessageError(`Vulcan cannot join '${host.name}' and '${continuation.name}' in plan, so a dormer cannot run up into it. Move the dormer a little along the roof, or redraw the roof part.`);
};

/** The plan polygons of `a` within `b`. */
function planIntersection(a: Array<{ x: number; y: number }>, b: Array<[number, number]>): Array<Array<{ x: number; y: number; z: number }>> {
  return robustClipping('intersection', [planRing(a)], [planRing(b)])
    .map((poly) => poly[0].slice(0, -1).map(([x, y]) => ({ x, y, z: 0 })));
}

export function deriveDormerHostBasis(
  host: BuildingElementOpaque,
  globalOrientationOffset?: number,
): DormerHostBasis | null {
  if (!isValidDormerHost(host, globalOrientationOffset)) return null;

  const pts = getHostPlanPoints(host);
  if (isOrientationPitchAxis(host)) {
    const basis = slopedPolygonPlaneBasis(
      pts,
      'orientation',
      host.orientation360 ?? 0,
      globalOrientationOffset as number,
    );
    if (!basis) return null;
    const contour = slopeHingeContourSegment(pts, basis.anchorXY, basis.upslope2D);
    if (!contour) return null;
    const contourTangent: [number, number] = [
      basis.upslope2D[1] === 0 ? 0 : basis.upslope2D[1],
      basis.upslope2D[0] === 0 ? 0 : -basis.upslope2D[0],
    ];
    return {
      uAxis: contourTangent,
      vAxis: basis.upslope2D,
      eavesStart: contour[0],
      eavesEnd: contour[1],
    };
  }
  const [ax, ay] = pts[0];
  const [bx, by] = pts[1];
  const uAxis = normalize2D(bx - ax, by - ay);
  const vAxis = computeSlopedPolygonInwardNormal2D(pts);

  if (!uAxis || !vAxis) return null;

  return {
    uAxis,
    vAxis,
    eavesStart: [ax, ay],
    eavesEnd: [bx, by],
  };
}

export function buildDormerCutoutPolygon(
  host: BuildingElementOpaque,
  params: DormerCutoutParams,
  globalOrientationOffset?: number,
): Array<{ x: number; y: number; z: number }> | null {
  const basis = deriveDormerHostBasis(host, globalOrientationOffset);
  if (!basis) return null;

  const { windowCenterPlanPoint, dormerWidth, dormerDepth } = params;
  if (!(dormerWidth > 0) || !(dormerDepth > 0)) return null;

  const [ux, uy] = basis.uAxis;
  const [vx, vy] = basis.vAxis;
  const halfWidth = dormerWidth / 2;
  const z = host.coordinates[0]?.z ?? 0;

  const frontLeft = {
    x: windowCenterPlanPoint.x - ux * halfWidth,
    y: windowCenterPlanPoint.y - uy * halfWidth,
    z,
  };
  const frontRight = {
    x: windowCenterPlanPoint.x + ux * halfWidth,
    y: windowCenterPlanPoint.y + uy * halfWidth,
    z,
  };
  const backRight = {
    x: frontRight.x + vx * dormerDepth,
    y: frontRight.y + vy * dormerDepth,
    z,
  };
  const backLeft = {
    x: frontLeft.x + vx * dormerDepth,
    y: frontLeft.y + vy * dormerDepth,
    z,
  };

  return [frontLeft, frontRight, backRight, backLeft];
}

export function getDormerCutoutProjectedArea(
  polygon: Array<{ x: number; y: number; z: number }>,
): number {
  return calculatePolygonArea(polygon);
}

export function getDormerCutoutSurfaceArea(
  host: BuildingElementOpaque,
  polygon: Array<{ x: number; y: number; z: number }>,
  globalOrientationOffset?: number,
): number {
  if (polygon.length < 3) return 0;
  const hostBasis = deriveDormerHostBasis(host, globalOrientationOffset);
  const hostPitch = host.pitch;
  if (!hostBasis || !isFiniteNumber(hostPitch) || hostPitch <= 0 || pitchFacing(hostPitch) !== 'up') {
    if (isOrientationPitchAxis(host)) return 0;
    return getDormerCutoutProjectedArea(polygon);
  }

  const liftedCutout = polygon.map((point) => ({
    x: point.x,
    y: point.y,
    z: elevationAtSlopedVertexM(
      [point.x, point.y],
      hostBasis.eavesStart,
      hostBasis.vAxis,
      0,
      hostPitch,
    ),
  }));

  return roundToThreeDecimals(planarPolygonArea3D(liftedCutout));
}

export function resolveDormerGeometry(params: {
  host: BuildingElementOpaque;
  dormerType: DormerType;
  windowCenterPlanPoint: DormerPlanPoint;
  placementDefaults?: Partial<DormerPlacementDefaults>;
  hostBaseElevationM?: number;
  globalOrientationOffset?: number;
  /** The slope the host runs on into ({@link dormerHostContinuation}): the dormer may run up into it. */
  continuation?: BuildingElementOpaque;
}): DormerResolvedGeometry | null {
  const {
    host,
    dormerType,
    windowCenterPlanPoint,
    placementDefaults = {},
    hostBaseElevationM,
    globalOrientationOffset,
  } = params;

  const requested: DormerPlacementDefaults = {
    ...DORMER_PLACEMENT_DEFAULTS,
    ...placementDefaults,
  };

  const hostBasis = deriveDormerHostBasis(host, globalOrientationOffset);
  if (!hostBasis) return null;

  const dormerWidth = Math.max(0.2, requested.dormerWidth);
  const [ux, uy] = hostBasis.uAxis;
  const [vx, vy] = hostBasis.vAxis;
  const halfWidth = dormerWidth / 2;
  const z = host.coordinates[0]?.z ?? 0;
  const frontLeft = {
    x: windowCenterPlanPoint.x - ux * halfWidth,
    y: windowCenterPlanPoint.y - uy * halfWidth,
    z,
  };
  const frontRight = {
    x: windowCenterPlanPoint.x + ux * halfWidth,
    y: windowCenterPlanPoint.y + uy * halfWidth,
    z,
  };

  const resolvedHostBaseElevationM = isFiniteNumber(hostBaseElevationM)
    ? hostBaseElevationM
    : getDormerHostBaseElevationM(host);
  const hostPitchDeg = isFiniteNumber(host.pitch) ? host.pitch : 0;
  if (hostPitchDeg <= 0.5) return null;
  const frontBaseHeight = elevationAtSlopedVertexM(
    [frontLeft.x, frontLeft.y],
    hostBasis.eavesStart,
    hostBasis.vAxis,
    resolvedHostBaseElevationM,
    hostPitchDeg,
  );
  const hostPlanPoints = getHostPlanPoints(host);
  // Room for the dormer: the host, and the slope it runs on into, joined.
  const joined = params.continuation
    ? clipOr(() => robustClipping('union', [planRing(hostPlanPoints)], [planRing(getHostPlanPoints(params.continuation!))]), cannotJoinPlans(host, params.continuation))
    : [];
  if (params.continuation && (joined.length !== 1 || joined[0].length !== 1)) {
    throw plainMessageError(`'${params.continuation.name}' does not meet '${host.name}' along an edge, so a dormer cannot run up into it. Redraw the roof part.`);
  }
  const continuation = params.continuation;
  const depthPlanPoints = continuation ? joined[0][0].slice(0, -1).map(([x, y]) => [x, y] as [number, number]) : hostPlanPoints;
  const availableDepthLeft = distanceAlongDirectionToPolygonBoundary(
    [frontLeft.x, frontLeft.y],
    hostBasis.vAxis,
    depthPlanPoints,
  );
  const availableDepthRight = distanceAlongDirectionToPolygonBoundary(
    [frontRight.x, frontRight.y],
    hostBasis.vAxis,
    depthPlanPoints,
  );
  const maxAvailableDepth = Math.min(
    availableDepthLeft ?? Number.POSITIVE_INFINITY,
    availableDepthRight ?? Number.POSITIVE_INFINITY,
  );
  if (!Number.isFinite(maxAvailableDepth) || maxAvailableDepth <= MIN_DORMER_DEPTH_M) return null;

  // A flat dormer is a single roof with no pitch.
  const desiredDormerRoofPitch =
    dormerType === 'flat' ? 0 : clamp(requested.dormerRoofPitch, 0, Math.max(0, hostPitchDeg - 0.5));
  const desiredGableRoofPitch = clamp(requested.gableRoofPitch, 5, 85);
  const hostPitchTan = Math.tan((hostPitchDeg * Math.PI) / 180);
  const requestedFrontWallHeight = Math.max(MIN_FRONT_WALL_HEIGHT_M, requested.frontWallHeight);
  const frontCenter = {
    x: windowCenterPlanPoint.x,
    y: windowCenterPlanPoint.y,
    z,
  };

  let dormerDepth = MIN_DORMER_DEPTH_M;
  let roofFrontBaseHeight = frontBaseHeight + requestedFrontWallHeight;
  let frontWallHeight = requestedFrontWallHeight;
  let dormerRoofPitch = roundToThreeDecimals(desiredDormerRoofPitch);
  let gableRoofPitch = roundToThreeDecimals(desiredGableRoofPitch);

  if (hasSingleRoof(dormerType)) {
    const dormerPitchTan = Math.tan((desiredDormerRoofPitch * Math.PI) / 180);
    const pitchGap = hostPitchTan - dormerPitchTan;
    if (pitchGap <= 1e-6) return null;
    const requestedDepthFromPitch = requestedFrontWallHeight / pitchGap;
    dormerDepth = clamp(requestedDepthFromPitch, MIN_DORMER_DEPTH_M, maxAvailableDepth);
  } else {
    const gableRise = Math.tan((desiredGableRoofPitch * Math.PI) / 180) * (dormerWidth / 2);
    const targetRidgeHeight = frontBaseHeight + requestedFrontWallHeight + gableRise;
    const requestedDepthFromRidge = (targetRidgeHeight - frontBaseHeight) / hostPitchTan;
    dormerDepth = clamp(requestedDepthFromRidge, MIN_DORMER_DEPTH_M, maxAvailableDepth);
  }

  const backRight = {
    x: frontRight.x + vx * dormerDepth,
    y: frontRight.y + vy * dormerDepth,
    z,
  };
  const backLeft = {
    x: frontLeft.x + vx * dormerDepth,
    y: frontLeft.y + vy * dormerDepth,
    z,
  };
  const rearBaseHeight = elevationAtSlopedVertexM(
    [backLeft.x, backLeft.y],
    hostBasis.eavesStart,
    hostBasis.vAxis,
    resolvedHostBaseElevationM,
    hostPitchDeg,
  );
  const backCenter = {
    x: frontCenter.x + vx * dormerDepth,
    y: frontCenter.y + vy * dormerDepth,
    z,
  };
  // One fit rule for every shape: the roof keeps its pitch, and the front wall is as high as asked
  // where the slope has room, else as high as the slope allows (a single roof's front is set below).
  if (!hasSingleRoof(dormerType)) {
    const gableRise = Math.tan((desiredGableRoofPitch * Math.PI) / 180) * (dormerWidth / 2);
    frontWallHeight = Math.min(requestedFrontWallHeight, rearBaseHeight - frontBaseHeight - gableRise);
    if (frontWallHeight <= MIN_FRONT_WALL_HEIGHT_M) return null;
  }
  const valleyDepth = clamp(frontWallHeight / hostPitchTan, 0, dormerDepth);
  const leftValleyPlanPoint = offsetPointAlongAxis(frontLeft, hostBasis.vAxis, valleyDepth);
  const rightValleyPlanPoint = offsetPointAlongAxis(frontRight, hostBasis.vAxis, valleyDepth);
  const valleyElevation = elevationAtSlopedVertexM(
    [leftValleyPlanPoint.x, leftValleyPlanPoint.y],
    hostBasis.eavesStart,
    hostBasis.vAxis,
    resolvedHostBaseElevationM,
    hostPitchDeg,
  );
  const leftValleyPoint = {
    ...leftValleyPlanPoint,
    elevation: roundToThreeDecimals(valleyElevation),
  };
  const rightValleyPoint = {
    ...rightValleyPlanPoint,
    elevation: roundToThreeDecimals(valleyElevation),
  };
  const cutoutPolygon =
    hasSingleRoof(dormerType)
      ? [frontLeft, frontRight, backRight, backLeft]
      : [frontLeft, frontRight, rightValleyPlanPoint, backCenter, leftValleyPlanPoint];

  let ridgeHeight = rearBaseHeight;
  let ridgeFront: { x: number; y: number; z: number } | null = null;
  let ridgeBack: { x: number; y: number; z: number } | null = null;
  let roofSideHeight = 0;
  let frontRoofPolygon: Array<{ x: number; y: number; z: number }> = [];
  let leftRoofPolygon: Array<{ x: number; y: number; z: number }> = [];
  let rightRoofPolygon: Array<{ x: number; y: number; z: number }> = [];
  let leftRoofFacePoints: Array<{ x: number; y: number; z: number }> = [];
  let rightRoofFacePoints: Array<{ x: number; y: number; z: number }> = [];

  if (hasSingleRoof(dormerType)) {
    const dormerPitchTan = Math.tan((desiredDormerRoofPitch * Math.PI) / 180);
    roofFrontBaseHeight = rearBaseHeight - dormerPitchTan * dormerDepth;
    frontWallHeight = roofFrontBaseHeight - frontBaseHeight;
    if (frontWallHeight <= MIN_FRONT_WALL_HEIGHT_M) return null;
    const roofRise = rearBaseHeight - roofFrontBaseHeight;
    if (roofRise < 0) return null;
    dormerRoofPitch = roofRise <= 1e-6
      ? 0
      : roundToThreeDecimals((Math.atan2(roofRise, dormerDepth) * 180) / Math.PI);
    ridgeHeight = rearBaseHeight;
  } else {
    roofFrontBaseHeight = frontBaseHeight + frontWallHeight;
    const computedGableRise = ridgeHeight - roofFrontBaseHeight;
    if (computedGableRise <= MIN_ROOF_RISE_M) return null;
    gableRoofPitch = roundToThreeDecimals(
      (Math.atan2(computedGableRise, dormerWidth / 2) * 180) / Math.PI,
    );
    roofSideHeight = roundToThreeDecimals(
      Math.hypot(dormerDepth, dormerWidth / 2) > 0
        ? ((dormerDepth * frontWallHeight) + (dormerDepth * computedGableRise)) / dormerDepth
        : 0,
    );
    ridgeBack = backCenter;

    if (dormerType === 'gable-front') {
      ridgeFront = frontCenter;
      leftRoofPolygon = [frontLeft, leftValleyPlanPoint, backCenter, frontCenter];
      rightRoofPolygon = [frontRight, rightValleyPlanPoint, backCenter, frontCenter];
      leftRoofFacePoints = [
        { x: frontLeft.x, y: frontLeft.y, z: roofFrontBaseHeight },
        { x: leftValleyPlanPoint.x, y: leftValleyPlanPoint.y, z: valleyElevation },
        { x: backCenter.x, y: backCenter.y, z: ridgeHeight },
        { x: frontCenter.x, y: frontCenter.y, z: ridgeHeight },
      ];
      rightRoofFacePoints = [
        { x: frontRight.x, y: frontRight.y, z: roofFrontBaseHeight },
        { x: rightValleyPlanPoint.x, y: rightValleyPlanPoint.y, z: valleyElevation },
        { x: backCenter.x, y: backCenter.y, z: ridgeHeight },
        { x: frontCenter.x, y: frontCenter.y, z: ridgeHeight },
      ];
    } else {
      const hipInsetDepth = clamp(
        dormerDepth * HIP_FRONT_RIDGE_RATIO,
        0.2,
        Math.max(0.2, dormerDepth - 0.2),
      );
      ridgeFront = {
        x: frontCenter.x + vx * hipInsetDepth,
        y: frontCenter.y + vy * hipInsetDepth,
        z,
      };
      frontRoofPolygon = [frontLeft, frontRight, ridgeFront];
      leftRoofPolygon = [frontLeft, leftValleyPlanPoint, backCenter, ridgeFront];
      rightRoofPolygon = [frontRight, rightValleyPlanPoint, backCenter, ridgeFront];
      leftRoofFacePoints = [
        { x: frontLeft.x, y: frontLeft.y, z: roofFrontBaseHeight },
        { x: leftValleyPlanPoint.x, y: leftValleyPlanPoint.y, z: valleyElevation },
        { x: backCenter.x, y: backCenter.y, z: ridgeHeight },
        { x: ridgeFront.x, y: ridgeFront.y, z: ridgeHeight },
      ];
      rightRoofFacePoints = [
        { x: frontRight.x, y: frontRight.y, z: roofFrontBaseHeight },
        { x: rightValleyPlanPoint.x, y: rightValleyPlanPoint.y, z: valleyElevation },
        { x: backCenter.x, y: backCenter.y, z: ridgeHeight },
        { x: ridgeFront.x, y: ridgeFront.y, z: ridgeHeight },
      ];
    }
  }

  // Run up into the slope over the ceiling, the host loses only its own part (sloped). Our
  // assumption: the slope over the ceiling is not netted. Past the ceiling's edge the dormer's
  // heated space sits over the flat ceiling, and its faces against the loft void (two side
  // triangles and the back) are not drawn; the loft ceiling kept under it stands in for them, a
  // close match: the faces come to about 0.9 of the ceiling kept at a 30° roof (a 2 m wide dormer
  // 1 m past the edge: 1.8 m² against 2.0 m²) and about 1.5 of it at 45°.
  const hostCut = continuation ? clipOr(() => planIntersection(cutoutPolygon, hostPlanPoints), cannotJoinPlans(host, continuation)) : [cutoutPolygon];
  const hostCutoutProjectedArea = hostCut.reduce((sum, ring) => sum + getDormerCutoutProjectedArea(ring), 0);
  const hostCutoutSurfaceArea = hostCut.reduce((sum, ring) => sum + getDormerCutoutSurfaceArea(host, ring, globalOrientationOffset), 0);

  const maxWindowWidth = Math.max(MIN_WINDOW_WIDTH_M, dormerWidth - WINDOW_SIDE_CLEARANCE_M * 2);
  const windowWidth = clamp(requested.windowWidth, MIN_WINDOW_WIDTH_M, maxWindowWidth);
  const maxWindowHeight = Math.max(
    MIN_WINDOW_HEIGHT_M,
    frontWallHeight - MIN_WINDOW_SILL_M - WINDOW_HEAD_CLEARANCE_M,
  );
  const windowHeight = clamp(requested.windowHeight, MIN_WINDOW_HEIGHT_M, maxWindowHeight);
  const maxWindowSillHeight = Math.max(
    MIN_WINDOW_SILL_M,
    frontWallHeight - WINDOW_HEAD_CLEARANCE_M - windowHeight,
  );
  const windowSillHeight = clamp(requested.windowSillHeight, MIN_WINDOW_SILL_M, maxWindowSillHeight);

  const halfWindowWidth = windowWidth / 2;
  const windowLine = [
    {
      x: windowCenterPlanPoint.x - ux * halfWindowWidth,
      y: windowCenterPlanPoint.y - uy * halfWindowWidth,
      z: frontLeft.z,
    },
    {
      x: windowCenterPlanPoint.x + ux * halfWindowWidth,
      y: windowCenterPlanPoint.y + uy * halfWindowWidth,
      z: frontRight.z,
    },
  ];

  return {
    dormerType,
    host,
    hostBasis,
    windowCenterPlanPoint,
    hostBaseElevationM: resolvedHostBaseElevationM,
    cutoutPolygon,
    hostCutoutProjectedArea: roundToThreeDecimals(hostCutoutProjectedArea),
    hostCutoutSurfaceArea: roundToThreeDecimals(hostCutoutSurfaceArea),
    frontLeft,
    frontRight,
    backRight,
    backLeft,
    frontBaseHeight: roundToThreeDecimals(frontBaseHeight),
    rearBaseHeight: roundToThreeDecimals(rearBaseHeight),
    frontWallHeight: roundToThreeDecimals(frontWallHeight),
    roofFrontBaseHeight: roundToThreeDecimals(roofFrontBaseHeight),
    dormerRoofPitch,
    gableRoofPitch,
    dormerWidth: roundToThreeDecimals(dormerWidth),
    dormerDepth: roundToThreeDecimals(dormerDepth),
    ridgeHeight: roundToThreeDecimals(ridgeHeight),
    ridgeFront,
    ridgeBack,
    roofSideHeight,
    frontRoofPolygon,
    leftRoofPolygon,
    rightRoofPolygon,
    leftRoofFacePoints,
    rightRoofFacePoints,
    windowWidth: roundToThreeDecimals(windowWidth),
    windowHeight: roundToThreeDecimals(windowHeight),
    windowSillHeight: roundToThreeDecimals(windowSillHeight),
    frameAreaFraction: clamp(requested.frameAreaFraction, 0, 1),
    windowLine,
    windowBaseHeight: roundToThreeDecimals(frontBaseHeight + windowSillHeight),
    backIntersectionLeft: {
      x: backLeft.x,
      y: backLeft.y,
      z: backLeft.z,
      elevation: roundToThreeDecimals(rearBaseHeight),
    },
    backIntersectionRight: {
      x: backRight.x,
      y: backRight.y,
      z: backRight.z,
      elevation: roundToThreeDecimals(rearBaseHeight),
    },
    leftValleyPoint,
    rightValleyPoint,
  };
}

export function buildDormerBundleDraft(params: {
  host: BuildingElementOpaque;
  dormerType: DormerType;
  windowCenterPlanPoint: DormerPlanPoint;
  existingNames?: Iterable<string>;
  existingBundleNames?: Iterable<string>;
  placementDefaults?: Partial<DormerPlacementDefaults>;
  names?: DormerBundleNames;
  bundleName?: string;
  bundleId?: string;
  /** When omitted, derived from `floors` (if provided) using the same rules as 3D host meshes. */
  hostBaseElevationM?: number;
  /** When set and `hostBaseElevationM` is omitted, elevation matches {@link getDormerHostBaseElevationM}(host, floors). */
  floors?: Floor[];
  thermalOverrides?: DormerThermalOverrides;
  globalOrientationOffset: number;
  /**
   * Existing-building fabric: the window states no frame area fraction, so its frame material
   * sets it (a stated value overrides that).
   */
  omitFrameAreaFraction?: boolean;
  /** The model: a dormer on a room in the roof's slope may run up into the slope over its ceiling. */
  elements?: Iterable<Element>;
}): DormerBundleDraft | null {
  const {
    host,
    dormerType,
    windowCenterPlanPoint,
    existingNames = [],
    existingBundleNames = [],
    placementDefaults = {},
    names: providedNames,
    bundleName: providedBundleName,
    bundleId: providedBundleId,
    hostBaseElevationM,
    floors,
    thermalOverrides = {},
    globalOrientationOffset,
    omitFrameAreaFraction = false,
  } = params;

  const requested: DormerPlacementDefaults = {
    ...DORMER_PLACEMENT_DEFAULTS,
    ...placementDefaults,
  };

  const effectiveHostBaseElevationM =
    hostBaseElevationM ??
    (floors !== undefined ? getDormerHostBaseElevationM(host, floors, params.elements) : undefined);

  const resolved = resolveDormerGeometry({
    host,
    dormerType,
    windowCenterPlanPoint,
    placementDefaults,
    hostBaseElevationM: effectiveHostBaseElevationM,
    globalOrientationOffset,
    ...(params.elements ? { continuation: dormerHostContinuation(host, params.elements) } : {}),
  });
  if (!resolved) return null;

  const nameSet = new Set(existingNames);
  const bundleNameSet = new Set(existingBundleNames);
  const generatedNames = buildDormerBundleNames(nameSet, host.name, dormerType);
  const names = providedNames
    ? {
        frontWall: providedNames.frontWall,
        leftCheekWall: providedNames.leftCheekWall,
        rightCheekWall: providedNames.rightCheekWall,
        roofs: [
          ...providedNames.roofs.slice(0, generatedNames.roofs.length),
          ...generatedNames.roofs.slice(providedNames.roofs.length),
        ].slice(0, generatedNames.roofs.length),
        window: providedNames.window,
      }
    : generatedNames;
  const bundleName = providedBundleName?.trim() || buildDormerBundleDisplayName(bundleNameSet, host.name);
  const bundleId = providedBundleId ?? `${slugifyDormerType(dormerType)}-${host.name || 'roof'}-${nameSet.size}`;

  const sharedBundleMeta = {
    kind: 'dormer' as const,
    bundle_id: bundleId,
    bundle_name: bundleName,
    host_element_name: host.name,
    parameters: {
      dormerType,
      windowCenterPlanPoint,
      dormerWidth: resolved.dormerWidth,
      dormerDepth: resolved.dormerDepth,
      frontWallHeight: resolved.frontWallHeight,
      dormerRoofPitch: resolved.dormerRoofPitch,
      gableRoofPitch: resolved.gableRoofPitch,
      windowWidth: resolved.windowWidth,
      windowHeight: resolved.windowHeight,
      windowSillHeight: resolved.windowSillHeight,
      frameAreaFraction: resolved.frameAreaFraction,
      isUnheatedPitchedRoof: requested.isUnheatedPitchedRoof,
      ...(requested.typedSizes?.length ? { typedSizes: requested.typedSizes } : {}),
    },
    thermal_overrides: thermalOverrides,
  };

  const isMonoPitchDormer = hasSingleRoof(resolved.dormerType);
  const leftCheekEnd = isMonoPitchDormer ? resolved.backLeft : resolved.leftValleyPoint;
  const rightCheekEnd = isMonoPitchDormer ? resolved.backRight : resolved.rightValleyPoint;
  const leftCheekSpan = Math.hypot(
    leftCheekEnd.x - resolved.frontLeft.x,
    leftCheekEnd.y - resolved.frontLeft.y,
  );
  const rightCheekSpan = Math.hypot(
    rightCheekEnd.x - resolved.frontRight.x,
    rightCheekEnd.y - resolved.frontRight.y,
  );
  const dormerInteriorPoint = getDormerInteriorPlanPoint(resolved);
  const frontWallGeometry = canonicalizeDormerSegment(
    [resolved.frontLeft, resolved.frontRight],
    dormerInteriorPoint,
    globalOrientationOffset,
  );
  const leftCheekGeometry = canonicalizeDormerSegment(
    [resolved.frontLeft, leftCheekEnd],
    dormerInteriorPoint,
    globalOrientationOffset,
  );
  const rightCheekGeometry = canonicalizeDormerSegment(
    [resolved.frontRight, rightCheekEnd],
    dormerInteriorPoint,
    globalOrientationOffset,
  );
  const leftCheekFaceGeometry = buildDormerCheekFaceGeometry(
    leftCheekGeometry.coordinates,
    resolved.frontLeft,
    resolved.frontBaseHeight,
    resolved.roofFrontBaseHeight,
    isMonoPitchDormer ? resolved.rearBaseHeight : resolved.leftValleyPoint.elevation,
  );
  const rightCheekFaceGeometry = buildDormerCheekFaceGeometry(
    rightCheekGeometry.coordinates,
    resolved.frontRight,
    resolved.frontBaseHeight,
    resolved.roofFrontBaseHeight,
    isMonoPitchDormer ? resolved.rearBaseHeight : resolved.rightValleyPoint.elevation,
  );
  const windowGeometry = canonicalizeDormerSegment(
    [resolved.windowLine[0], resolved.windowLine[1]],
    dormerInteriorPoint,
    globalOrientationOffset,
  );
  const monoRoofSlopeLength = roundToThreeDecimals(
    resolved.dormerDepth / Math.cos((resolved.dormerRoofPitch * Math.PI) / 180),
  );
  const frontWallArea = roundToThreeDecimals(
    resolved.dormerType === 'gable-front'
      ? (resolved.dormerWidth * resolved.frontWallHeight)
        + (resolved.dormerWidth * (resolved.ridgeHeight - resolved.roofFrontBaseHeight)) / 2
      : resolved.dormerWidth * resolved.frontWallHeight,
  );
  const windowArea = roundToThreeDecimals(resolved.windowWidth * resolved.windowHeight);
  const roofNames = names.roofs;

  const frontWallStructuralExtraJson: Record<string, unknown> = {
    dormer_bundle: {
      ...sharedBundleMeta,
      role: 'front-wall-anchor',
      roof_name: roofNames[0],
      roof_names: roofNames,
      window_name: names.window,
      cheek_wall_names: [names.leftCheekWall, names.rightCheekWall] as [string, string],
      cutout_polygon: resolved.cutoutPolygon,
      host_cutout_projected_area: resolved.hostCutoutProjectedArea,
      host_cutout_surface_area: resolved.hostCutoutSurfaceArea,
    },
    parent_netting_area: resolved.hostCutoutSurfaceArea,
  };
  // A gable front is a wall with a sloped top: it holds its mean height, as Save writes it and an open
  // reads it (`profiledFaceMeanHeight`). The dormer's front height (to the foot of its roof) is the parameter.
  const gableTop = resolved.dormerType === 'gable-front'
    ? [
      { t: 0, h: resolved.frontWallHeight },
      { t: 0.5, h: resolved.ridgeHeight - resolved.frontBaseHeight },
      { t: 1, h: resolved.frontWallHeight },
    ]
    : null;
  if (gableTop) {
    frontWallStructuralExtraJson.geometry_face = {
      kind: 'profiled-line-face',
      top_profile: gableTop,
      bottom_profile: [
        { t: 0, h: 0 },
        { t: 1, h: 0 },
      ],
    };
  }

  const frontWall: Partial<BuildingElementOpaque> = {
    coordinates: frontWallGeometry.coordinates,
    width: resolved.dormerWidth,
    height: gableTop ? roundToTwoDecimals(profiledFaceMeanHeight(gableTop)) : resolved.frontWallHeight,
    area: frontWallArea,
    pitch: 90,
    orientation360: frontWallGeometry.orientation360,
    base_height: resolved.frontBaseHeight,
    extra_json: mergeDormerStructuralAndThermalExtraJson(
      frontWallStructuralExtraJson,
      thermalOverrides.front_wall,
    ),
  };
  const leftCheekWall: Partial<BuildingElementOpaque> = {
    coordinates: leftCheekGeometry.coordinates,
    width: roundToThreeDecimals(leftCheekSpan),
    height: resolved.frontWallHeight,
    area: roundToThreeDecimals((leftCheekSpan * resolved.frontWallHeight) / 2),
    pitch: 90,
    orientation360: leftCheekGeometry.orientation360,
    base_height: resolved.frontBaseHeight,
    extra_json: mergeDormerStructuralAndThermalExtraJson({
      dormer_bundle: {
        ...sharedBundleMeta,
        role: 'left-cheek-wall',
        anchor_name: names.frontWall,
      },
      geometry_face: leftCheekFaceGeometry,
    }, thermalOverrides.cheek_walls),
  };
  const rightCheekWall: Partial<BuildingElementOpaque> = {
    coordinates: rightCheekGeometry.coordinates,
    width: roundToThreeDecimals(rightCheekSpan),
    height: resolved.frontWallHeight,
    area: roundToThreeDecimals((rightCheekSpan * resolved.frontWallHeight) / 2),
    pitch: 90,
    orientation360: rightCheekGeometry.orientation360,
    base_height: resolved.frontBaseHeight,
    extra_json: mergeDormerStructuralAndThermalExtraJson({
      dormer_bundle: {
        ...sharedBundleMeta,
        role: 'right-cheek-wall',
        anchor_name: names.frontWall,
      },
      geometry_face: rightCheekFaceGeometry,
    }, thermalOverrides.cheek_walls),
  };

  const leftRoofArea = roundToThreeDecimals(planarPolygonArea3D(resolved.leftRoofFacePoints));
  const rightRoofArea = roundToThreeDecimals(planarPolygonArea3D(resolved.rightRoofFacePoints));
  const hipFrontRoofPoints = resolved.ridgeFront
    ? [
        { x: resolved.frontLeft.x, y: resolved.frontLeft.y, z: resolved.roofFrontBaseHeight },
        { x: resolved.frontRight.x, y: resolved.frontRight.y, z: resolved.roofFrontBaseHeight },
        { x: resolved.ridgeFront.x, y: resolved.ridgeFront.y, z: resolved.ridgeHeight },
      ]
    : [];
  const hipFrontRoofArea = roundToThreeDecimals(planarPolygonArea3D(hipFrontRoofPoints));

  const drawnRoofs: Array<{ role: DormerBundleRole; name: string; element: Partial<BuildingElementOpaque> }> =
    hasSingleRoof(resolved.dormerType)
      ? [
          {
            role: 'roof',
            name: roofNames[0],
            element: {
              coordinates: canonicalizeDormerPolygonLeadEdge(resolved.cutoutPolygon, dormerInteriorPoint),
              width: resolved.dormerWidth,
              height: monoRoofSlopeLength,
              area: roundToThreeDecimals(resolved.dormerWidth * monoRoofSlopeLength),
              pitch: resolved.dormerRoofPitch,
              orientation360: deriveOrientationFromSegmentOutwardNormal(
                canonicalizeDormerPolygonLeadEdge(resolved.cutoutPolygon, dormerInteriorPoint),
                globalOrientationOffset,
              ),
              base_height: resolved.roofFrontBaseHeight,
              is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
              extra_json: mergeDormerStructuralAndThermalExtraJson({
                dormer_bundle: {
                  ...sharedBundleMeta,
                  role: 'roof',
                  anchor_name: names.frontWall,
                },
              }, thermalOverrides.roofs),
            },
          },
        ]
      : resolved.dormerType === 'gable-front'
        ? [
            {
              role: 'left-roof',
              name: roofNames[0],
              element: {
                coordinates: canonicalizeDormerPolygonLeadEdge(
                  resolved.leftRoofPolygon,
                  dormerInteriorPoint,
                ),
                width: resolved.dormerDepth,
                height: roundToThreeDecimals(leftRoofArea / resolved.dormerDepth),
                area: leftRoofArea,
                pitch: resolved.gableRoofPitch,
                orientation360: deriveOrientationFromSegmentOutwardNormal(
                  canonicalizeDormerPolygonLeadEdge(
                    resolved.leftRoofPolygon,
                    dormerInteriorPoint,
                  ),
                  globalOrientationOffset,
                ),
                base_height: resolved.roofFrontBaseHeight,
                is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
                extra_json: mergeDormerStructuralAndThermalExtraJson({
                  dormer_bundle: {
                    ...sharedBundleMeta,
                    role: 'left-roof',
                    anchor_name: names.frontWall,
                  },
                  geometry_face: {
                    kind: 'planar-face-3d',
                    points: canonicalizeDormerPolygonLeadEdge(
                      resolved.leftRoofFacePoints,
                      dormerInteriorPoint,
                    ),
                  },
                }, thermalOverrides.roofs),
              },
            },
            {
              role: 'right-roof',
              name: roofNames[1],
              element: {
                coordinates: canonicalizeDormerPolygonLeadEdge(
                  resolved.rightRoofPolygon,
                  dormerInteriorPoint,
                ),
                width: resolved.dormerDepth,
                height: roundToThreeDecimals(rightRoofArea / resolved.dormerDepth),
                area: rightRoofArea,
                pitch: resolved.gableRoofPitch,
                orientation360: deriveOrientationFromSegmentOutwardNormal(
                  canonicalizeDormerPolygonLeadEdge(
                    resolved.rightRoofPolygon,
                    dormerInteriorPoint,
                  ),
                  globalOrientationOffset,
                ),
                base_height: resolved.roofFrontBaseHeight,
                is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
                extra_json: mergeDormerStructuralAndThermalExtraJson({
                  dormer_bundle: {
                    ...sharedBundleMeta,
                    role: 'right-roof',
                    anchor_name: names.frontWall,
                  },
                  geometry_face: {
                    kind: 'planar-face-3d',
                    points: canonicalizeDormerPolygonLeadEdge(
                      resolved.rightRoofFacePoints,
                      dormerInteriorPoint,
                    ),
                  },
                }, thermalOverrides.roofs),
              },
            },
          ]
        : [
            {
              role: 'front-roof',
              name: roofNames[0],
              element: {
                coordinates: canonicalizeDormerPolygonLeadEdge([
                  resolved.frontLeft,
                  resolved.frontRight,
                  resolved.ridgeFront!,
                ], dormerInteriorPoint),
                width: resolved.dormerWidth,
                height: roundToThreeDecimals(hipFrontRoofArea / resolved.dormerWidth),
                area: hipFrontRoofArea,
                pitch: resolved.dormerRoofPitch,
                orientation360: deriveOrientationFromSegmentOutwardNormal(
                  canonicalizeDormerPolygonLeadEdge([
                    resolved.frontLeft,
                    resolved.frontRight,
                    resolved.ridgeFront!,
                  ], dormerInteriorPoint),
                  globalOrientationOffset,
                ),
                base_height: resolved.roofFrontBaseHeight,
                is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
                extra_json: mergeDormerStructuralAndThermalExtraJson({
                  dormer_bundle: {
                    ...sharedBundleMeta,
                    role: 'front-roof',
                    anchor_name: names.frontWall,
                  },
                  geometry_face: {
                    kind: 'planar-face-3d',
                    points: canonicalizeDormerPolygonLeadEdge(hipFrontRoofPoints, dormerInteriorPoint),
                  },
                }, thermalOverrides.roofs),
              },
            },
            {
              role: 'left-roof',
              name: roofNames[1],
              element: {
                coordinates: canonicalizeDormerPolygonLeadEdge(
                  resolved.leftRoofPolygon,
                  dormerInteriorPoint,
                ),
                width: resolved.dormerDepth,
                height: roundToThreeDecimals(leftRoofArea / resolved.dormerDepth),
                area: leftRoofArea,
                pitch: resolved.gableRoofPitch,
                orientation360: deriveOrientationFromSegmentOutwardNormal(
                  canonicalizeDormerPolygonLeadEdge(
                    resolved.leftRoofPolygon,
                    dormerInteriorPoint,
                  ),
                  globalOrientationOffset,
                ),
                base_height: resolved.roofFrontBaseHeight,
                is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
                extra_json: mergeDormerStructuralAndThermalExtraJson({
                  dormer_bundle: {
                    ...sharedBundleMeta,
                    role: 'left-roof',
                    anchor_name: names.frontWall,
                  },
                  geometry_face: {
                    kind: 'planar-face-3d',
                    points: canonicalizeDormerPolygonLeadEdge(
                      resolved.leftRoofFacePoints,
                      dormerInteriorPoint,
                    ),
                  },
                }, thermalOverrides.roofs),
              },
            },
            {
              role: 'right-roof',
              name: roofNames[2],
              element: {
                coordinates: canonicalizeDormerPolygonLeadEdge(
                  resolved.rightRoofPolygon,
                  dormerInteriorPoint,
                ),
                width: resolved.dormerDepth,
                height: roundToThreeDecimals(rightRoofArea / resolved.dormerDepth),
                area: rightRoofArea,
                pitch: resolved.gableRoofPitch,
                orientation360: deriveOrientationFromSegmentOutwardNormal(
                  canonicalizeDormerPolygonLeadEdge(
                    resolved.rightRoofPolygon,
                    dormerInteriorPoint,
                  ),
                  globalOrientationOffset,
                ),
                base_height: resolved.roofFrontBaseHeight,
                is_unheated_pitched_roof: requested.isUnheatedPitchedRoof,
                extra_json: mergeDormerStructuralAndThermalExtraJson({
                  dormer_bundle: {
                    ...sharedBundleMeta,
                    role: 'right-roof',
                    anchor_name: names.frontWall,
                  },
                  geometry_face: {
                    kind: 'planar-face-3d',
                    points: canonicalizeDormerPolygonLeadEdge(
                      resolved.rightRoofFacePoints,
                      dormerInteriorPoint,
                    ),
                  },
                }, thermalOverrides.roofs),
              },
            },
          ];
  // A level roof (a flat dormer, or a mono-pitch one with no rise) is never an unheated pitched roof.
  const roofs = drawnRoofs.map((roof) => ({
    ...roof,
    element: { ...roof.element, ...notPitchedRoofPatch({ ...roof.element, type: 'BuildingElementOpaque' } as Element) },
  }));

  const window: Partial<BuildingElementTransparent> = {
    coordinates: windowGeometry.coordinates,
    width: resolved.windowWidth,
    height: resolved.windowHeight,
    area: windowArea,
    pitch: 90,
    orientation360: windowGeometry.orientation360,
    base_height: resolved.windowBaseHeight,
    // Undefined clears a value an earlier draft wrote.
    frame_area_fraction: omitFrameAreaFraction ? undefined : resolved.frameAreaFraction,
    free_area_height: resolved.windowHeight,
    mid_height: roundToThreeDecimals(resolved.windowBaseHeight + resolved.windowHeight / 2),
    extra_json: mergeDormerStructuralAndThermalExtraJson({
      dormer_bundle: {
        ...sharedBundleMeta,
        role: 'window',
        anchor_name: names.frontWall,
      },
    }, thermalOverrides.window),
    // A security risk the assessor picked for the dormer's windows is theirs on each of them; one its other edits copied is not.
    ...(thermalOverrides.window?.[WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key] === true ? { _windowSecurityRiskUserOverride: true } : {}),
  };

  // The same window in each cheek wall: placed from the front corner, where the wall is tallest
  // (it has the front window's sill and head, so it fits the wall's height there).
  const sideWindow = (role: 'left-side-window' | 'right-side-window', cheekName: string, front: DormerLinePoint, end: DormerLinePoint, span: number): DormerBundleMemberDraft => {
    const from = WINDOW_SIDE_CLEARANCE_M;
    const to = from + resolved.windowWidth;
    if (to + WINDOW_SIDE_CLEARANCE_M > span) {
      throw plainMessageError(`The side window does not fit the dormer's side wall '${cheekName}'. Make the window smaller or the dormer deeper.`);
    }
    const at = (x: number) => {
      const t = x / span;
      return { x: front.x + (end.x - front.x) * t, y: front.y + (end.y - front.y) * t, z: front.z + (end.z - front.z) * t };
    };
    const geometry = canonicalizeDormerSegment([at(from), at(to)], dormerInteriorPoint, globalOrientationOffset);
    return {
      role,
      name: `${cheekName} Window`,
      type: 'BuildingElementTransparent',
      parent: cheekName,
      updates: {
        ...window,
        coordinates: geometry.coordinates,
        orientation360: geometry.orientation360,
        extra_json: mergeDormerStructuralAndThermalExtraJson({
          dormer_bundle: { ...sharedBundleMeta, role, anchor_name: names.frontWall },
        }, thermalOverrides.window),
      },
    };
  };
  // The front window's sizes have a floor (`MIN_WINDOW_HEIGHT_M`, `MIN_WINDOW_SILL_M`): under a front wall lower than
  // that, the window would stand above the wall's top. The dormer does not fit there. The height it names keeps the
  // window asked for, under the wall's top as every dormer draws it (`WINDOW_HEAD_CLEARANCE_M`).
  if (requested.frontWindow !== false && resolved.windowSillHeight + resolved.windowHeight > resolved.frontWallHeight + 0.0005) {
    // Up to the next centimetre: the height shown is the least that keeps the window.
    const needed = Math.ceil((Math.max(MIN_WINDOW_SILL_M, requested.windowSillHeight) + Math.max(MIN_WINDOW_HEIGHT_M, requested.windowHeight) + WINDOW_HEAD_CLEARANCE_M) * 100 - 1e-6) / 100;
    throw plainMessageError(`The front window does not fit the dormer's front wall '${names.frontWall}', which is ${sized(resolved.frontWallHeight, 'm')} high. Make the front height ${sized(needed, 'm')} or more, or make the window height ${sized(MIN_WINDOW_HEIGHT_M, 'm')} and move the dormer down the slope.`);
  }
  const sides = requested.sideWindows === true ? { left: true, right: true } : requested.sideWindows || { left: false, right: false };
  const sideWindows: DormerBundleMemberDraft[] = [
    ...(sides.left ? [sideWindow('left-side-window', names.leftCheekWall, resolved.frontLeft, leftCheekEnd, leftCheekSpan)] : []),
    ...(sides.right ? [sideWindow('right-side-window', names.rightCheekWall, resolved.frontRight, rightCheekEnd, rightCheekSpan)] : []),
  ];

  const members: DormerBundleMemberDraft[] = [
    { role: 'front-wall-anchor', name: names.frontWall, type: 'BuildingElementOpaque', parent: host.name, updates: frontWall },
    { role: 'left-cheek-wall', name: names.leftCheekWall, type: 'BuildingElementOpaque', parent: names.frontWall, updates: leftCheekWall },
    { role: 'right-cheek-wall', name: names.rightCheekWall, type: 'BuildingElementOpaque', parent: names.frontWall, updates: rightCheekWall },
    ...roofs.map((roof) => ({ role: roof.role, name: roof.name, type: 'BuildingElementOpaque' as const, parent: null, updates: roof.element })),
    // The front window only when the assessor keeps it (Front window: Yes).
    ...(requested.frontWindow === false ? [] : [{ role: 'window' as const, name: names.window, type: 'BuildingElementTransparent' as const, parent: names.frontWall, updates: window }]),
    ...sideWindows,
  ];

  return {
    bundleId,
    bundleName,
    dormerType,
    cutoutPolygon: resolved.cutoutPolygon,
    hostCutoutProjectedArea: resolved.hostCutoutProjectedArea,
    hostCutoutSurfaceArea: resolved.hostCutoutSurfaceArea,
    names,
    members,
    frontWall,
    leftCheekWall,
    rightCheekWall,
    roof: roofs[0]?.element ?? {},
    roofs,
    window,
    parameters: sharedBundleMeta.parameters,
  };
}

/** The dormer panel's names of the sizes it asks for (`DormerBundleEditor`). */
const DORMER_SIZES = [
  { key: 'dormerWidth', label: 'width', unit: 'm' },
  { key: 'frontWallHeight', label: 'front height', unit: 'm' },
  { key: 'dormerRoofPitch', label: 'roof pitch', unit: '°' },
  { key: 'gableRoofPitch', label: 'roof pitch', unit: '°' },
  { key: 'windowWidth', label: 'window width', unit: 'm' },
  { key: 'windowHeight', label: 'window height', unit: 'm' },
  { key: 'windowSillHeight', label: 'sill height', unit: 'm' },
] as const satisfies readonly { key: keyof DormerPlacementDefaults; label: string; unit: string }[];

export type DormerSizeKey = (typeof DORMER_SIZES)[number]['key'];
export const DORMER_SIZE_KEYS: readonly DormerSizeKey[] = DORMER_SIZES.map((size) => size.key);

/** A size the draft drew other than asked: the slope or the front wall cannot take it. */
export interface DormerSizeChange {
  key: DormerSizeKey;
  label: string;
  unit: string;
  asked: number;
  drawn: number;
}

/**
 * The first of `keys` (every size when unset) that the draft (`drawn`) drew other than `asked`, or null. A size the
 * dormer does not use (a pitch of another shape, a window it has none of) is skipped.
 */
export function dormerSizeChange(asked: DormerBundleParameters, drawn: DormerBundleParameters, keys?: ReadonlySet<string>): DormerSizeChange | null {
  const windows = asked.frontWindow !== false || (asked.sideWindows !== undefined && asked.sideWindows !== false
    && (asked.sideWindows === true || asked.sideWindows.left || asked.sideWindows.right));
  for (const size of DORMER_SIZES) {
    if (keys && !keys.has(size.key)) continue;
    if (size.key === 'dormerRoofPitch' && (asked.dormerType === 'flat' || !hasSingleRoof(asked.dormerType))) continue;
    if (size.key === 'gableRoofPitch' && hasSingleRoof(asked.dormerType)) continue;
    if (size.key.startsWith('window') && !windows) continue;
    const want = asked[size.key];
    const got = drawn[size.key];
    // The panel shows sizes to 2 decimals; a stored size to 3 rounds within this.
    if (!isFiniteNumber(want) || !isFiniteNumber(got) || Math.abs(want - got) <= 0.006) continue;
    return { key: size.key, label: size.label, unit: size.unit, asked: want, drawn: got };
  }
  return null;
}

const sized = (value: number, unit: string) => `${roundToTwoDecimals(value)}${unit === '°' ? '°' : ` ${unit}`}`;

/** What makes room for a larger size: null where nothing but a smaller size does. */
function dormerSizeRoom(key: DormerSizeKey, frontCanRise: boolean): string | null {
  switch (key) {
    case 'dormerWidth': return 'move the dormer on the slope';
    case 'frontWallHeight': return 'move the dormer down the slope';
    case 'dormerRoofPitch': return 'change the Dormer shape';
    case 'gableRoofPitch': return 'change the dormer width, or move the dormer down the slope';
    case 'windowWidth': return 'make the dormer wider';
    case 'windowHeight':
    case 'windowSillHeight':
      return frontCanRise ? `make the front height more. The window top is ${WINDOW_HEAD_CLEARANCE_M} m below the top of the front wall` : null;
  }
}

/**
 * Why an edit cannot draw a size it typed: the panel refuses it with the size that fits, and never draws it smaller
 * than typed (`DormerBundleEditor` `regenerateDormerAnchor`). `frontCanRise`: the front wall is below the most the
 * slope takes, so a higher front wall makes room for a window.
 */
export function dormerTypedSizeRefusal(name: string, hostName: string, change: DormerSizeChange, frontCanRise: boolean): string {
  const fit = sized(change.drawn, change.unit);
  const head = `'${name}' cannot have a ${change.label} of ${sized(change.asked, change.unit)} on '${hostName}'`;
  if (change.asked < change.drawn) return `${head}: the smallest that fits is ${fit}. Enter ${fit} or more.`;
  const room = dormerSizeRoom(change.key, frontCanRise);
  return `${head}: the largest that fits is ${fit}. Enter ${fit} or less${room ? `, or ${room}` : ''}.`;
}

/** A size as the panel names it: "front height of 0.6 m". */
export function dormerSizeText(key: DormerSizeKey, value: number): string {
  const size = DORMER_SIZES.find((item) => item.key === key)!;
  return `${size.label} of ${sized(value, size.unit)}`;
}

/**
 * Why an edit (`edit.name`: "Dormer shape Hip", "A front height of 0.6 m") cannot keep a size the assessor typed
 * in an earlier edit. A dual or hip roof lowers the front wall to keep its pitch, and the window under it; the cause
 * names that. `edit.redo` is the step after the fix ("change the Dormer shape").
 */
export function dormerKeptSizeRefusal(name: string, edit: { name: string; redo: string }, change: DormerSizeChange, front: { asked: number; drawn: number }): string {
  const fit = sized(change.drawn, change.unit);
  const cause = front.drawn < front.asked - 0.006 && change.key !== 'frontWallHeight'
    ? `${edit.name} lowers the front height of '${name}' to ${sized(front.drawn, 'm')}, so its ${change.label} of ${sized(change.asked, change.unit)} does not fit`
    : `${edit.name} cannot keep the ${change.label} of '${name}' at ${sized(change.asked, change.unit)}`;
  return `${cause}: the ${change.asked < change.drawn ? 'smallest' : 'largest'} that fits is ${fit}. Enter ${fit} for the ${change.label}, then ${edit.redo}.`;
}

/** The windows a rebuild keeps: those whose members exist. Nothing stores the answer. */
export function dormerWindowsNow(elementsById: Record<string, Element>, bundleId: string) {
  const has = (role: DormerBundleRole) => getDormerWindowMembers(elementsById, bundleId, [role]).length > 0;
  return { frontWindow: has('window'), sideWindows: { left: has('left-side-window'), right: has('right-side-window') } };
}

/** A dormer member's extra_json as a rebuild writes it: what the user set stays, what the shape sets is the draft's. */
export function mergeDormerExtraJson(existing: Record<string, unknown> | undefined, next: Record<string, unknown> | undefined): Record<string, unknown> {
  const preserved = { ...(existing || {}) };
  delete preserved.dormer_bundle;
  delete preserved.geometry_face;
  delete preserved.parent_netting_area;
  // A value that the edit takes off is `undefined` in the draft (`dormerThermalOverrideAfterEdit`).
  return Object.fromEntries(Object.entries({ ...preserved, ...next }).filter(([, value]) => value !== undefined));
}

/**
 * The writes that draw a placed dormer again on `host`, at its own place and sizes (a roof drawn
 * again under it: the dormer's heights and depth come from the slope), by member id, and the notice
 * line that names each size the slope changed (null when none did). Null where it does not fit on
 * that slope. `refused` where the slope would change a size the assessor typed (a typed size is never
 * drawn smaller: `DormerBundleEditor` refuses it the same way), or where the draw refuses in words
 * (a front window that does not fit): the dormer is left on no slope, the run names it
 * (`E_DORMER_NOT_PLACED`), and `refused` is its one notice line (`dormerNotPlacedLine`).
 */
export function dormerOnHost(
  elementsById: Record<string, Element>,
  anchor: Element,
  host: BuildingElementOpaque,
  globalOrientationOffset: number,
  floors?: Floor[],
): { writes: Record<string, Partial<Element>>; line: string | null } | { refused: string } | null {
  const metadata = getDormerBundleMetadata(anchor);
  if (!metadata || !isValidDormerHost(host, globalOrientationOffset)) return null;
  const name = metadata.bundle_name;
  const shape = metadata.dormerType;
  if (!shape) return { refused: `'${name}' has no shape. Open the dormer and choose its Dormer shape. The run stops until you choose a shape.` };
  const place = `Vulcan could not place '${name}' on '${host.name}'`;
  const asked: DormerBundleParameters = { ...metadata, dormerType: shape, ...dormerWindowsNow(elementsById, metadata.bundle_id) };
  let draft: DormerBundleDraft | null;
  try {
    draft = buildDormerBundleDraft({
      host,
      dormerType: shape,
      windowCenterPlanPoint: metadata.windowCenterPlanPoint,
      placementDefaults: asked,
      names: {
        frontWall: anchor.name,
        leftCheekWall: metadata.cheek_wall_names[0],
        rightCheekWall: metadata.cheek_wall_names[1],
        roofs: metadata.roof_names,
        window: metadata.window_name,
      },
      bundleName: name,
      bundleId: metadata.bundle_id,
      floors,
      thermalOverrides: metadata.thermal_overrides,
      globalOrientationOffset,
      elements: Object.values(elementsById),
      // Its windows keep the fraction they have.
      omitFrameAreaFraction: true,
    });
  } catch (error) {
    if (!isPlainMessageError(error)) throw error;
    return { refused: `${place}. ${shownErrorText(error, '')} Then open the dormer and choose '${host.name}' in On.` };
  }
  if (!draft) return null;
  const typed = dormerSizeChange(asked, draft.parameters, new Set(metadata.typedSizes ?? []));
  if (typed) {
    const fit = sized(typed.drawn, typed.unit);
    return { refused: `${place}: its ${typed.label} of ${sized(typed.asked, typed.unit)} does not fit there. Enter ${fit} or ${typed.asked < typed.drawn ? 'more' : 'less'} for the ${typed.label}, then open the dormer and choose '${host.name}' in On.` };
  }
  const members = getDormerBundleElementIds(elementsById, metadata.bundle_id).map((id) => elementsById[id]!);
  const writes = Object.fromEntries(draft.members.flatMap((member) => {
    const now = members.find((e) => e.name === member.name);
    return now ? [[now.id, { parent_element: member.parent, ...member.updates, extra_json: mergeDormerExtraJson(now.extra_json, member.updates.extra_json) } as Partial<Element>]] : [];
  }));
  // The sizes Vulcan set (not typed) that the slope changed, each named. They only shrink: the next draw asks for these.
  const changed = DORMER_SIZE_KEYS.flatMap((key) => dormerSizeChange(asked, draft.parameters, new Set([key])) ?? []);
  const line = changed.length
    ? changed.map((c) => `Vulcan changed the ${c.label} of '${name}' from ${sized(c.asked, c.unit)} to ${sized(c.drawn, c.unit)} to fit the new roof.`).join(' ')
    : null;
  return { writes, line };
}

/**
 * The one notice line for a dormer a roof draw left on no slope, read from the model as the draw left
 * it: why the slope under it refuses it and what to type (`dormerOnHost`), or which slope to choose,
 * or, with no slope under it or no room on it, to move it and choose its slope, or delete it: a move alone puts it on no slope. The run stops until then
 * (`E_DORMER_NOT_PLACED`, whose message is worded the same).
 */
export function dormerNotPlacedLine(
  elementsById: Record<string, Element>,
  anchor: Element,
  globalOrientationOffset: number,
  floors?: Floor[],
): string {
  const metadata = getDormerBundleMetadata(anchor)!;
  const at = metadata.windowCenterPlanPoint;
  const under = Object.values(elementsById).filter((e): e is BuildingElementOpaque => e.type === 'BuildingElementOpaque'
    && !getDormerBundleMetadata(e) && (e.coordinates?.length ?? 0) >= 3 && isPointInPolygon2D(at, e.coordinates));
  const host = outsidePlanes(under, getHemieBundle).find((e) => isValidDormerHost(e, globalOrientationOffset));
  const name = metadata.bundle_name;
  if (!host) return `'${name}' is on no roof slope. Move the dormer onto a roof slope, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope.`;
  const fit = dormerOnHost(elementsById, anchor, host, globalOrientationOffset, floors);
  if (fit && 'refused' in fit) return fit.refused;
  // No room for it on the slope at all: choosing the slope in On cannot place it.
  if (!fit) return `'${name}' does not fit on '${host.name}'. Move the dormer onto a slope with room for it, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope.`;
  return `'${name}' is on no roof slope. Open the dormer and choose '${host.name}' in On. The run stops until the dormer fits on a roof slope.`;
}

/**
 * Opening a model: an earlier editor's arrow nudge moved a dormer's walls but not the window centre and
 * cutout it stores, so the next dormer edit drew it where it was. The front wall is drawn centred on the
 * window centre, and every gesture now moves both (`moveStoredPlanPoints`), so a centre off the front
 * wall's middle is that nudge's: the centre and cutout move by the same step. A cutout an earlier turn
 * or mirror left (it moved the centre) stays: it only draws the hole in the roof, and the next edit of
 * the dormer draws it again.
 */
export function dormerCentresOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const anchor of elements) {
    const info = getDormerBundleInfo(anchor);
    const centre = info?.parameters.windowCenterPlanPoint;
    if (info?.role !== 'front-wall-anchor' || !centre || anchor.coordinates.length !== 2) continue;
    const [a, b] = anchor.coordinates;
    const dx = (a!.x + b!.x) / 2 - centre.x;
    const dy = (a!.y + b!.y) / 2 - centre.y;
    if (Math.hypot(dx, dy) <= 0.01) continue;
    const step = (p: { x: number; y: number }) => ({ x: Math.round((p.x + dx) * 1e6) / 1e6, y: Math.round((p.y + dy) * 1e6) / 1e6 });
    for (const member of elements) {
      if (getDormerBundleInfo(member)?.bundle_id !== info.bundle_id) continue;
      changed[member.id] = { ...member, extra_json: moveStoredPlanPoints(member.extra_json, step) } as Element;
    }
    lines.push(openNoticeLine({
      what: `${info.bundle_name ?? anchor.name} window centre`,
      after: 'in the middle of its front wall',
      why: "an earlier version kept the centre's old place after a nudge",
    }));
  }
  return { lines, changed };
}

/**
 * A dormer's members with left and right as its next draw on `host` puts them, or none where they are
 * so now. A mirror puts the left side wall, its window and its roof on the right: each takes the role
 * of its place, and keeps its own values there (as a bay's do, `mirroredPartRoles`).
 */
export function dormerSidesAsDrawn(members: readonly Element[], host: Element | undefined, globalOrientationOffset: number): Element[] {
  const at = (role: DormerBundleRole) => members.find((m) => getDormerBundleInfo(m)?.role === role);
  const [anchor, left] = [at('front-wall-anchor'), at('left-cheek-wall')];
  const info = getDormerBundleInfo(anchor);
  const centre = info?.parameters.windowCenterPlanPoint;
  const basis = host?.type === 'BuildingElementOpaque' ? deriveDormerHostBasis(host, globalOrientationOffset) : null;
  if (!anchor || !info || !centre || !basis || left?.coordinates.length !== 2) return [];
  const [p, q] = left.coordinates;
  if (((p!.x + q!.x) / 2 - centre.x) * basis.uAxis[0] + ((p!.y + q!.y) / 2 - centre.y) * basis.uAxis[1] <= 0) return [];
  const [leftRoof, rightRoof] = [at('left-roof')?.name, at('right-roof')?.name];
  const roofs = info.roof_names?.map((name) => (name === leftRoof ? rightRoof! : name === rightRoof ? leftRoof! : name));
  return members.flatMap((m) => {
    const { role } = getDormerBundleInfo(m)!;
    const other = role.startsWith('left-') ? role.replace('left-', 'right-') : role.replace('right-', 'left-');
    const names = m === anchor ? { cheek_wall_names: info.cheek_wall_names && [...info.cheek_wall_names].reverse(), roof_names: roofs, roof_name: roofs?.[0] } : {};
    return m !== anchor && other === role ? [] : [{ ...m, extra_json: { ...m.extra_json, dormer_bundle: { ...(m.extra_json!.dormer_bundle as object), role: other, ...names } } } as Element];
  });
}

/** Each dormer's members by `dormerSidesAsDrawn`, for the dormers whose front wall `of` takes. */
export function dormersSidesAsDrawn(elements: readonly Element[], globalOrientationOffset: number, of: (anchor: Element) => boolean = () => true): { dormer: DormerBundleInfo; members: Element[] }[] {
  return elements.flatMap((anchor) => {
    const dormer = getDormerBundleInfo(anchor);
    if (dormer?.role !== 'front-wall-anchor' || !of(anchor)) return [];
    const host = elements.find((e) => e.name === dormer.host_element_name && e.zoneId === anchor.zoneId);
    const members = dormerSidesAsDrawn(elements.filter((e) => getDormerBundleInfo(e)?.bundle_id === dormer.bundle_id), host, globalOrientationOffset);
    return members.length ? [{ dormer, members }] : [];
  });
}

/** Opening a model: an earlier editor's mirror left a dormer's side walls on their old sides, so the next edit of it moved each to the other side. */
export function dormerSidesOnOpen(elements: readonly Element[], globalOrientationOffset: number): { lines: string[]; changed: Record<string, Element> } {
  const found = dormersSidesAsDrawn(elements, globalOrientationOffset);
  return {
    lines: found.map(({ dormer }) => `${dormer.bundle_name ?? dormer.host_element_name}: its left and right side walls now match the side each stands on. Each keeps its values.`),
    changed: Object.fromEntries(found.flatMap(({ members }) => members.map((m) => [m.id, m]))),
  };
}
