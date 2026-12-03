// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  normalizeProfilePoints,
  interpolateProfileHeight,
  readProfiledLineFace,
  wallFaceBreakpoints,
  wallFaceProblem,
  exportedBaseHeightForWallFace,
  lineFaceEnvelope,
  type ProfilePoint,
} from './profileLineFace';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../geometry/constants';
import { deriveRoofCutout, effectiveFloorsOf, elementsOf, modelMayHaveRoofCutouts } from './roofCutouts';
import { calculatePolygonArea } from './polygonSync';
import { planarPolygonArea3D } from './planarPolygonArea';
import { isVulcanUiPartyFloorElement } from './assemblyMaterialFabric';
import { getElementShape } from './shapeUtils';
import {
  calculateDerivedBaseHeight,
  calculateDerivedWindowMidHeight,
  elementFloorIndex,
  getTreatedFloorElements,
  isVerticalLineWall,
} from './zoneDerivation';
import { isPointInPolygon2D } from './pointInPolygon';
import { elementBaseElevationMForTb } from './geometry3dMapper';
import { getHemieBundle } from './hemieBundles';
import { windowOpeningFreeHeight, windowOpeningPart, type WindowOpeningSource } from './windowOpenings';
import {
  deriveSlopedElementDimensions,
  getSlopedPolygonSurfaceArea,
} from './slopedElementDimensions';
import type {
  Element,
  ElementType,
  Floor,
  BuildingElementOpaque,
  BuildingElementTransparent,
  BuildingElementAdjacentConditionedSpace,
  BuildingElementAdjacentUnconditionedSpace_Simple,
  BuildingElementPartyWall,
} from '../geometry/types';

type FaceExportGeometry = {
  width: number;
  grossArea: number;
  equivalentHeight: number;
  equivalentBaseHeight: number;
};

type PlanarFace3DPoint = {
  x: number;
  y: number;
  z: number;
};

type PolygonPoint3D = {
  x: number;
  y: number;
  z: number;
};

type AreaBasedElement =
  | BuildingElementOpaque
  | BuildingElementTransparent
  | BuildingElementAdjacentConditionedSpace
  | BuildingElementAdjacentUnconditionedSpace_Simple
  | BuildingElementPartyWall;

// The "adjacent-like" trio (slice-6 brief decision 4). Until slice-6 STAGE 6,
// this constant/type/guard were duplicated verbatim in four places —
// ElementCreator.tsx, elementForms/wallShared.tsx,
// elementForms/adjacentLikeElement.tsx, and elementForms/contextShading.tsx —
// each with a header comment explaining that a module cannot import
// ElementCreator.tsx's copy without creating an orchestrator<->module import
// cycle. This file already has zero imports from components/ and is already
// a dependency of the orchestrator and of adjacentLikeElement.tsx
// (getElementGrossArea) and buildingElementOpaque.tsx, so it's cycle-free for
// every consumer; the four duplicates now import from here instead.
export const ADJACENT_LIKE_ELEMENT_TYPES: ElementType[] = [
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
];

export type AdjacentLikeElement =
  | BuildingElementAdjacentConditionedSpace
  | BuildingElementAdjacentUnconditionedSpace_Simple
  | BuildingElementPartyWall;

export function isAdjacentLikeElement(element: Element): element is AdjacentLikeElement {
  return (
    element.type === 'BuildingElementAdjacentConditionedSpace'
    || element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple'
    || element.type === 'BuildingElementPartyWall'
  );
}

export const HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG = 60;

/** Opaque/transparent carry base_height; adjacent-space types do not in the type system. */
function getAreaBasedBaseHeight(element: AreaBasedElement): number {
  if (element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent') {
    return element.base_height ?? 0;
  }
  return 0;
}

/** For planar faces: use typed base_height when finite; otherwise lowest vertex z. */
function baseHeightForPlanarFace(element: AreaBasedElement, fallbackMinZ: number): number {
  if (element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent') {
    const bh = element.base_height;
    if (isFiniteNumber(bh)) return bh;
  }
  return fallbackMinZ;
}

const isAreaBasedBuildingElement = (
  element: Element
): element is BuildingElementOpaque | BuildingElementTransparent | BuildingElementAdjacentConditionedSpace | BuildingElementAdjacentUnconditionedSpace_Simple | BuildingElementPartyWall =>
  element.type === 'BuildingElementOpaque'
  || element.type === 'BuildingElementTransparent'
  || element.type === 'BuildingElementAdjacentConditionedSpace'
  || element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple'
  || element.type === 'BuildingElementPartyWall';

export const isUnheatedPitchedRoofPlanAreaElement = (
  element: Element,
): element is BuildingElementOpaque =>
  element.type === 'BuildingElementOpaque'
  && element.is_unheated_pitched_roof === true
  && getElementShape(element) === 'sloped-polygon'
  && element.coordinates.length >= 3
  && typeof element.pitch === 'number'
  && Number.isFinite(element.pitch)
  && element.pitch < HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG;

export const getUnheatedPitchedRoofPlanArea = (
  element: BuildingElementOpaque,
): number => roundToTwoDecimals(calculatePolygonArea(element.coordinates));

export const isOpaqueExternalDoorLineElement = (
  element: Element,
): element is BuildingElementOpaque => {
  if (element.type !== 'BuildingElementOpaque' || element.is_external_door !== true) return false;
  const coordinates = Array.isArray(element.coordinates) ? element.coordinates : [];
  const hasEquivalentRectangle =
    coordinates.length === 0 &&
    typeof element.width === 'number' &&
    Number.isFinite(element.width) &&
    element.width > 0 &&
    typeof element.height === 'number' &&
    Number.isFinite(element.height) &&
    element.height > 0;
  if (getElementShape(element) !== 'line' && !hasEquivalentRectangle) return false;
  const pitch = element.pitch;
  return typeof pitch !== 'number' || !Number.isFinite(pitch) || isVerticalPitch(pitch);
};

const parsePolygonPoints = (raw: unknown): PolygonPoint3D[] => {
  if (!Array.isArray(raw)) return [];

  return raw.filter(
    (point): point is PolygonPoint3D =>
      !!point &&
      typeof point === 'object' &&
      isFiniteNumber((point as Record<string, unknown>).x) &&
      isFiniteNumber((point as Record<string, unknown>).y) &&
      isFiniteNumber((point as Record<string, unknown>).z),
  );
};

const getDormerNettingAreaOverride = (
  parentElement: BuildingElementOpaque,
  childElement: Element,
  globalOrientationOffset?: number,
): number | null => {
  const dormerBundle = childElement.extra_json?.dormer_bundle;
  if (!dormerBundle || typeof dormerBundle !== 'object') return null;

  const bundle = dormerBundle as Record<string, unknown>;
  if (isFiniteNumber(bundle.host_cutout_surface_area) && bundle.host_cutout_surface_area >= 0) {
    return roundToTwoDecimals(bundle.host_cutout_surface_area);
  }

  const cutoutPolygon = parsePolygonPoints(bundle.cutout_polygon);
  if (cutoutPolygon.length < 3) return null;

  const area = getSlopedPolygonSurfaceArea(cutoutPolygon, parentElement, globalOrientationOffset);
  return area === null ? null : roundToTwoDecimals(area);
};

const getParentNettingAreaOverride = (
  parentElement: BuildingElementOpaque,
  childElement: Element,
  globalOrientationOffset?: number,
): number | null => {
  const dormerOverride = getDormerNettingAreaOverride(parentElement, childElement, globalOrientationOffset);
  if (dormerOverride !== null) return dormerOverride;

  const rawValue = childElement.extra_json?.parent_netting_area;
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue < 0) {
    return null;
  }

  return roundToTwoDecimals(rawValue);
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const getLineWidth = (element: { coordinates: Array<{ x: number; y: number; z: number }> }): number => {
  const [start, end] = element.coordinates;
  return Math.hypot(end.x - start.x, end.y - start.y);
};

export const internalAdjacentConditionedAreaMultiplier = (element: AreaBasedElement): 1 | 2 => {
  if (element.type !== 'BuildingElementAdjacentConditionedSpace') return 1;
  if (isVulcanUiPartyFloorElement(element)) return 1;

  const shape = getElementShape(element);
  if (shape === 'line' || shape === 'polygon' || shape === 'sloped-polygon') return 2;
  return 1;
};


const getProfiledLineFaceGeometry = (
  element: AreaBasedElement,
): FaceExportGeometry | null => {
  if (element.coordinates.length !== 2) return null;
  const face = readProfiledLineFace(element.extra_json);
  if (!face) return null;

  const width = getLineWidth(element);
  if (width < 1e-9) return null;
  const foot = getAreaBasedBaseHeight(element);
  // An invalid face has no area: report 0 (validation names the problem) rather than
  // computing a folded polygon or falling back to width × height.
  if (wallFaceProblem(face.top_profile, face.bottom_profile, width)) {
    return { width: roundToTwoDecimals(width), grossArea: 0, equivalentHeight: 0, equivalentBaseHeight: roundToTwoDecimals(foot) };
  }
  const topProfile = normalizeProfilePoints(face.top_profile)!;
  const bottomProfile = normalizeProfilePoints(face.bottom_profile)!;
  const breakpoints = wallFaceBreakpoints(topProfile, bottomProfile);

  const topPolyline = breakpoints.map((t) => ({ t, h: interpolateProfileHeight(topProfile, t) }));
  const bottomPolyline = breakpoints.map((t) => ({ t, h: interpolateProfileHeight(bottomProfile, t) }));
  const polygon = [...topPolyline, ...[...bottomPolyline].reverse()];

  let signedAreaTwice = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    signedAreaTwice += current.t * next.h - next.t * current.h;
  }
  // t runs 0..1, so the polygon area in (t, h) is the average height.
  const averageHeight = Math.abs(signedAreaTwice / 2);

  return {
    width: roundToTwoDecimals(width),
    grossArea: roundToTwoDecimals(width * averageHeight),
    equivalentHeight: roundToTwoDecimals(averageHeight),
    equivalentBaseHeight: exportedBaseHeightForWallFace(foot, face),
  };
};

const getPlanarFace3DGeometry = (
  element: AreaBasedElement,
): FaceExportGeometry | null => {
  const rawGeometry = element.extra_json?.geometry_face;
  if (!rawGeometry || typeof rawGeometry !== 'object') return null;

  const geometry = rawGeometry as Record<string, unknown>;
  if (geometry.kind !== 'planar-face-3d' || !Array.isArray(geometry.points)) return null;

  const points = geometry.points.filter(
    (point): point is PlanarFace3DPoint =>
      !!point &&
      typeof point === 'object' &&
      isFiniteNumber((point as Record<string, unknown>).x) &&
      isFiniteNumber((point as Record<string, unknown>).y) &&
      isFiniteNumber((point as Record<string, unknown>).z),
  );
  if (points.length < 3) return null;

  const grossArea = planarPolygonArea3D(points);

  const width = roundToTwoDecimals(element.width || 0);
  // A roof window lying on its slope goes out at its stored height, as a window drawn as a line
  // does: its free area height and open area are stated against that height.
  const equivalentHeight = element.type === 'BuildingElementTransparent' && element.height
    ? element.height
    : roundToTwoDecimals(element.height || (width > 0 ? grossArea / width : 0));

  const minVertexZ = Math.min(...points.map((point) => point.z));
  return {
    width,
    grossArea: roundToTwoDecimals(element.area || grossArea),
    equivalentHeight,
    equivalentBaseHeight: roundToTwoDecimals(baseHeightForPlanarFace(element, minVertexZ)),
  };
};

const getAreaBasedFaceGeometry = (
  element: AreaBasedElement,
): FaceExportGeometry | null => {
  return getProfiledLineFaceGeometry(element) ?? getPlanarFace3DGeometry(element);
};

export const getAreaBasedElementExportGeometry = (
  element: AreaBasedElement,
  globalOrientationOffset?: number,
): { width: number; height: number; baseHeight: number } => {
  const faceGeometry = getAreaBasedFaceGeometry(element);
  if (faceGeometry) {
    return {
      width: faceGeometry.width,
      height: faceGeometry.equivalentHeight,
      baseHeight: faceGeometry.equivalentBaseHeight,
    };
  }

  // Stored height and base height go out as stored; a width measured from coordinates is rounded.
  if (element.coordinates.length === 2) {
    return {
      width: roundToTwoDecimals(getLineWidth(element)),
      height: element.height || 0,
      baseHeight: getAreaBasedBaseHeight(element),
    };
  }

  const slopedDimensions = deriveSlopedElementDimensions(element, globalOrientationOffset);
  if (slopedDimensions) {
    const widthUserOverride = (element as { _widthUserOverride?: boolean })._widthUserOverride === true;
    const heightUserOverride = (element as { _heightUserOverride?: boolean })._heightUserOverride === true;
    return {
      width: widthUserOverride ? element.width || 0 : slopedDimensions.width,
      height: heightUserOverride ? element.height || 0 : slopedDimensions.height,
      baseHeight: getAreaBasedBaseHeight(element),
    };
  }

  return {
    width: element.width || 0,
    height: element.height || 0,
    baseHeight: getAreaBasedBaseHeight(element),
  };
};

/** The base_height an Exposed Elements row writes for an opaque element; undefined for a blank cell. */
export function exposedOpaqueCsvBaseHeight(element: BuildingElementOpaque): number | undefined {
  const geometry = getAreaBasedElementExportGeometry(element);
  return geometry.height > 0 || geometry.width > 0 || isFiniteNumber(element.base_height) ? geometry.baseHeight : undefined;
}

export const getOpaqueElementExportGeometry = (
  element: BuildingElementOpaque,
  globalOrientationOffset?: number,
) => getAreaBasedElementExportGeometry(element, globalOrientationOffset);

/** Mid-height in Vulcan's editor coordinates: centre of the equivalent rectangle above ground. */
export const getTransparentExportMidHeight = (element: BuildingElementTransparent, globalOrientationOffset?: number): number => {
  const { baseHeight, height } = getAreaBasedElementExportGeometry(element, globalOrientationOffset);
  const part = windowOpeningPart(element as unknown as WindowOpeningSource);
  return calculateDerivedWindowMidHeight(baseHeight, height, part, windowOpeningFreeHeight(element as unknown as WindowOpeningSource),
    element.pitch);
};

export const getElementGrossArea = (element: Element, globalOrientationOffset?: number): number => {
  if (isAreaBasedBuildingElement(element)) {
    const shape = getElementShape(element);
    const factor = internalAdjacentConditionedAreaMultiplier(element);

    if (isUnheatedPitchedRoofPlanAreaElement(element)) {
      return roundToTwoDecimals(getUnheatedPitchedRoofPlanArea(element) * factor);
    }

    const faceGeometry = getAreaBasedFaceGeometry(element);
    if (faceGeometry) {
      return roundToTwoDecimals(faceGeometry.grossArea * factor);
    }

    if (shape === 'sloped-polygon' && element.coordinates.length >= 3) {
      const surfaceArea = getSlopedPolygonSurfaceArea(element.coordinates, element, globalOrientationOffset)
        ?? calculatePolygonArea(element.coordinates);
      return roundToTwoDecimals(surfaceArea * factor);
    }

    if (shape === 'polygon' && element.coordinates.length >= 3) {
      const base = calculatePolygonArea(element.coordinates);
      return roundToTwoDecimals(base * factor);
    }

    if (shape === 'line' && element.coordinates.length === 2) {
      return roundToTwoDecimals(getLineWidth(element) * (element.height || 0) * factor);
    }

    return roundToTwoDecimals((element.width || 0) * (element.height || 0) * factor);
  }

  if (element.type === 'BuildingElementGround') {
    if (element.coordinates.length >= 3) {
      return roundToTwoDecimals(calculatePolygonArea(element.coordinates));
    }
    return roundToTwoDecimals(element.area || 0);
  }

  if (element.type === 'WetEmitter') {
    return roundToTwoDecimals(element.area || 0);
  }

  if (element.type === 'ThermalBridgeLinear') {
    return roundToTwoDecimals(element.length || 0);
  }

  if (element.type === 'ThermalBridgePoint') {
    return roundToTwoDecimals(element.heat_transfer_coeff || 0);
  }

  return 0;
};

/** True when the element's extra_json stores its face in 3D or as a profile (`geometry_face`). */
export const hasStoredGeometryFace = (element: Element): boolean => {
  const extra = (element as { extra_json?: unknown }).extra_json;
  return !!extra && typeof extra === 'object' && !Array.isArray(extra)
    && !!(extra as Record<string, unknown>).geometry_face && typeof (extra as Record<string, unknown>).geometry_face === 'object';
};

/**
 * The one area a drawn fabric element (a line or an outline) stores: its gross area, as save and
 * HEM take it. Opening a model and editing an outline both store it. Null when the stored area
 * governs: a face stored in 3D or as a profile, a line with no height, or an outline with no area
 * in plan (a face drawn upright).
 */
export const getDrawnStoredArea = (element: Element, globalOrientationOffset?: number): number | null => {
  if (!isAreaBasedBuildingElement(element) || hasStoredGeometryFace(element)) return null;
  const shape = getElementShape(element);
  if (shape === 'line') {
    // A blank height (a draft being typed) keeps the stored area.
    return typeof element.height === 'number' && Number.isFinite(element.height)
      ? getElementGrossArea(element, globalOrientationOffset)
      : null;
  }
  if (shape !== 'polygon' && shape !== 'sloped-polygon') return null;
  if (calculatePolygonArea(element.coordinates) < 1e-9) return null;
  return getElementGrossArea(element, globalOrientationOffset);
};

const childrenByHost = new WeakMap<Record<string, Element>, Map<string, Element[]>>();
/**
 * The elements hosted by `host` (same zone, `parent_element` its name), indexed once per model
 * record: the store replaces the record on every change, so a wall's openings cost no full scan.
 */
const childrenOf = (host: Element, elementsById: Record<string, Element>): readonly Element[] => {
  let index = childrenByHost.get(elementsById);
  if (!index) {
    index = new Map();
    for (const child of elementsOf(elementsById)) {
      if (!child.parent_element) continue;
      const key = `${child.zoneId}\u0000${child.parent_element}`;
      const list = index.get(key);
      if (list) list.push(child);
      else index.set(key, [child]);
    }
    childrenByHost.set(elementsById, index);
  }
  return index.get(`${host.zoneId}\u0000${host.name}`) ?? [];
};

/**
 * The part of a roof covered by walls standing on it (see roofCutouts.ts), as surface area in the
 * roof's own measure: plan area for a flat roof or an unheated pitched roof exported as its
 * ceiling, sloped area otherwise. That ceiling is the roof's plan outline (its gross area), which
 * the cut-out is clipped to, so the cover never exceeds it. Null when no closed footprint covers
 * the roof.
 */
export const getRoofCover = (
  roof: Element,
  elementsById: Record<string, Element>,
  floors: Floor[],
  globalOrientationOffset?: number,
): { area: number; coverNames: string[] } | null => {
  if (roof.type !== 'BuildingElementOpaque') return null;
  const pitch = roof.pitch;
  if (typeof pitch !== 'number' || !(pitch >= 0 && pitchFacing(pitch) === 'up')) return null;
  const elements = elementsOf(elementsById);
  if (!modelMayHaveRoofCutouts(elements)) return null;
  const cutout = deriveRoofCutout(roof, elements, effectiveFloorsOf(floors, elements), globalOrientationOffset);
  if (!cutout || cutout.coverNames.length === 0) return null;
  const area = isUnheatedPitchedRoofPlanAreaElement(roof)
    ? cutout.planArea
    : cutout.planArea / Math.cos((pitch * Math.PI) / 180);
  return { area: roundToTwoDecimals(area), coverNames: cutout.coverNames };
};

export const getOpaqueOpeningArea = (
  element: BuildingElementOpaque,
  elementsById: Record<string, Element>,
  floors: Floor[],
  globalOrientationOffset?: number,
): number => {
  const openingArea = childrenOf(element, elementsById).reduce((sum, child) => {
    const parentNettingAreaOverride = getParentNettingAreaOverride(element, child, globalOrientationOffset);
    if (parentNettingAreaOverride !== null) return sum + parentNettingAreaOverride;
    if (child.type === 'BuildingElementTransparent' || isOpaqueExternalDoorLineElement(child)) {
      return sum + getElementGrossArea(child, globalOrientationOffset);
    }
    return sum;
  }, 0);

  const cover = getRoofCover(element, elementsById, floors, globalOrientationOffset)?.area ?? 0;
  return roundToTwoDecimals(openingArea + cover);
};

/** A wall above its storey's ceiling: it stops this much above its foot (m), and how much area is above. */
export type WallAboveStoreyCeiling = {
  /** Height above the wall's foot of the slab of the storey above. */
  ceilingAboveFootM: number;
  /** Area of the wall face above that slab, where the storey above stands over the wall (m²). */
  areaAboveM2: number;
  /** The part of `areaAboveM2` that is the wall's own openings (m²). */
  openingAreaAboveM2: number;
  /** zIndex of the storey the wall runs into. */
  storeyAboveZ: number;
  /** Stretches of the wall (t, 0..1 from its first point) that the storey above stands over. */
  under: Array<[number, number]>;
};

/**
 * UI-only extra_json keys (never sent to HEM): the height a wall is drawn at, and the `height`
 * written to the CSV when that stops at the storey above (`getWallAboveStoreyCeiling`). On load
 * the drawn height comes back while the CSV `height` is still the one written.
 */
export const WALL_DRAWN_HEIGHT_EXTRA_JSON_KEY = '_drawn_height';
export const WALL_EXPORTED_HEIGHT_EXTRA_JSON_KEY = '_exported_height';

/** A wall may overshoot the slab above by this much (drawing tolerance) before it runs into it. */
export const WALL_ABOVE_STOREY_CEILING_TOLERANCE_M = 0.05;

/** Plan distance within which a wall stands under an upper floor's edge or an upper wall (m). */
const UNDER_STOREY_PLAN_TOL_M = 0.1;

const STOREY_CLIPPED_WALL_TYPES: ReadonlySet<string> = new Set([
  'BuildingElementOpaque',
  'BuildingElementPartyWall',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
]);

/** A bay, conservatory or dormer part: its heights follow its bundle, not the storey it is drawn on. */
const isStoreyBundlePart = (element: Element): boolean =>
  getHemieBundle(element) !== null
  || (element.extra_json as Record<string, unknown> | undefined)?.dormer_bundle !== undefined;

const isStoreyWall = (element: Element): boolean =>
  !element.isPlaceholder && isVerticalLineWall(element) && !isStoreyBundlePart(element);

/** ∫ max(0, top − max(bottom, c)) dt over [t0, t1], for edges that are straight between their points. */
function faceHeightAbove(top: ProfilePoint[], bottom: ProfilePoint[], c: number, t0: number, t1: number): number {
  const ts = new Set([t0, t1, ...wallFaceBreakpoints(top, bottom).filter((t) => t > t0 && t < t1)]);
  const sorted = [...ts].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    for (const edge of [top, bottom]) {
      const d0 = interpolateProfileHeight(edge, a) - c;
      const d1 = interpolateProfileHeight(edge, b) - c;
      if (d0 * d1 < 0) ts.add(a + ((b - a) * d0) / (d0 - d1));
    }
  }
  const all = [...ts].sort((a, b) => a - b);
  const g = (t: number) => Math.max(0, interpolateProfileHeight(top, t) - Math.max(interpolateProfileHeight(bottom, t), c));
  let sum = 0;
  for (let i = 0; i < all.length - 1; i += 1) sum += ((g(all[i]!) + g(all[i + 1]!)) / 2) * (all[i + 1]! - all[i]!);
  return sum;
}

type PlanXY = { x: number; y: number };

/** Distance from `p` to the segment a–b square to it; Infinity when `p` is not beside the segment (past an end). */
function distanceBesideSegment(p: PlanXY, a: PlanXY, b: PlanXY): number {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len2 = ex * ex + ey * ey;
  if (len2 < 1e-18) return Infinity;
  const u = ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2;
  if (u <= 1e-6 || u >= 1 - 1e-6) return Infinity;
  return Math.hypot(p.x - a.x - ex * u, p.y - a.y - ey * u);
}

/**
 * The stretches of a storey wall (t, 0..1) that the storey above stands over: inside or along the
 * outline of a treated floor of that storey, or under one of its walls. A single-storey extension
 * beside the house, or a double-height hall under a void, has none.
 * Follow-up: share the treated-floor outlines with zoneDerivation's storey-height rule once both land.
 */
function wallStretchesUnderStorey(wall: Element, elements: Element[], storeyAboveZ: number): Array<[number, number]> {
  const a = wall.coordinates[0]!;
  const b = wall.coordinates[1]!;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-9) return [];
  const rings: PlanXY[][] = [];
  for (const floor of getTreatedFloorElements(elements)) {
    if (elementFloorIndex(floor) === storeyAboveZ && (floor.coordinates?.length ?? 0) >= 3) {
      rings.push(floor.coordinates.map((p) => ({ x: p.x, y: p.y })));
    }
  }
  const upperWalls = elements.filter((other) =>
    isStoreyWall(other) && Math.floor(other.coordinates[0]?.z ?? Number.NaN) === storeyAboveZ);
  const at = (t: number): PlanXY => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const project = (p: PlanXY) => Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length)));
  const ts = new Set<number>([0, 1]);
  for (const ring of rings) ring.forEach((p) => ts.add(project(p)));
  for (const ring of rings) {
    // Where the wall line crosses a ring edge.
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]!;
      const q = ring[(i + 1) % ring.length]!;
      const den = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x);
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p.x - a.x) * (q.y - p.y) - (p.y - a.y) * (q.x - p.x)) / den;
      if (t > 0 && t < 1) ts.add(t);
    }
  }
  for (const other of upperWalls) other.coordinates.forEach((p) => ts.add(project(p)));
  const covered = (p: PlanXY) =>
    rings.some((ring) => isPointInPolygon2D(p, ring)
      || ring.some((q, i) => distanceBesideSegment(p, q, ring[(i + 1) % ring.length]!) <= UNDER_STOREY_PLAN_TOL_M))
    || upperWalls.some((other) => distanceBesideSegment(p, other.coordinates[0]!, other.coordinates[1]!) <= UNDER_STOREY_PLAN_TOL_M);
  const sorted = [...ts].sort((x, y) => x - y);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const t0 = sorted[i]!;
    const t1 = sorted[i + 1]!;
    if ((t1 - t0) * length < 0.01 || !covered(at((t0 + t1) / 2))) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - t0) < 1e-9) last[1] = t1;
    else out.push([t0, t1]);
  }
  return out;
}

/** The t-span (0..1) of an opening along its wall, from its plan line. */
function openingSpanOnWall(opening: Element, wall: Element): [number, number] | null {
  const a = wall.coordinates[0]!;
  const b = wall.coordinates[1]!;
  const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const c = opening.coordinates;
  if (len2 < 1e-12 || !c || c.length < 2) return null;
  const t = (p: PlanXY) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len2;
  const ts = c.map(t);
  return [Math.max(0, Math.min(...ts)), Math.min(1, Math.max(...ts))];
}

const overlapLength = (span: [number, number], under: Array<[number, number]>): number =>
  under.reduce((sum, [u0, u1]) => sum + Math.max(0, Math.min(span[1], u1) - Math.max(span[0], u0)), 0);

const isWallOpening = (child: Element, wall: Element): boolean =>
  child.zoneId === wall.zoneId && child.parent_element === wall.name
  && (child.type === 'BuildingElementTransparent' || isOpaqueExternalDoorLineElement(child));

/**
 * The part of a storey's wall that runs above the slab of the storey over it, along the stretch
 * that storey stands over (its floor outline or its walls): that part is the upper storey's wall,
 * so this wall does not count it. Null when the wall stays within its storey, when nothing of the
 * storey above stands over it (a single-storey extension, a double-height hall), or on the top
 * storey (a gable or a vaulted ceiling there is the dwelling's own wall). `floors` are the raw
 * floors; effective storey heights are applied here.
 */
export const getWallAboveStoreyCeiling = (
  element: Element,
  elementsById: Record<string, Element>,
  floors: Floor[],
): WallAboveStoreyCeiling | null => {
  if (!STOREY_CLIPPED_WALL_TYPES.has(element.type) || !isStoreyWall(element) || floors.length === 0) return null;
  const z = element.coordinates[0]?.z;
  if (typeof z !== 'number' || !Number.isFinite(z)) return null;
  const storeyAboveZ = Math.floor(z) + 1;
  if (!floors.some((floor) => floor.zIndex === storeyAboveZ)) return null;
  const elements = elementsOf(elementsById);
  const effective = effectiveFloorsOf(floors, elements);
  const foot = elementBaseElevationMForTb(element, effective);
  const ceilingAboveFootM = calculateDerivedBaseHeight(storeyAboveZ, effective) - foot;
  if (!(ceilingAboveFootM > 0)) return null;
  if (lineFaceEnvelope(element).top <= ceilingAboveFootM + WALL_ABOVE_STOREY_CEILING_TOLERANCE_M) return null;
  const under = wallStretchesUnderStorey(element, elements, storeyAboveZ);
  if (under.length === 0) return null;
  const width = getLineWidth(element);
  const face = readProfiledLineFace(element.extra_json);
  const top = (face && normalizeProfilePoints(face.top_profile)) || [{ t: 0, h: lineFaceEnvelope(element).top }, { t: 1, h: lineFaceEnvelope(element).top }];
  const bottom = (face && normalizeProfilePoints(face.bottom_profile)) || [{ t: 0, h: 0 }, { t: 1, h: 0 }];
  const heightAbove = under.reduce((sum, [t0, t1]) => sum + faceHeightAbove(top, bottom, ceilingAboveFootM, t0, t1), 0);
  const areaAboveM2 = roundToTwoDecimals(width * heightAbove);
  if (!(areaAboveM2 > 0)) return null;
  // Openings in that band are this wall's openings above the slab: the wall nets only their part below.
  const openingAreaAboveM2 = roundToTwoDecimals(elements.reduce((sum, child) => {
    if (!isWallOpening(child, element)) return sum;
    const span = openingSpanOnWall(child, element);
    const base = (child as { base_height?: unknown }).base_height;
    const height = (child as { height?: unknown }).height;
    if (!span || typeof height !== 'number' || !(height > 0)) return sum;
    const sill = (typeof base === 'number' && Number.isFinite(base) ? base : 0) - foot;
    return sum + overlapLength(span, under) * width * Math.max(0, sill + height - Math.max(sill, ceilingAboveFootM));
  }, 0));
  return { ceilingAboveFootM: roundToTwoDecimals(ceilingAboveFootM), areaAboveM2, openingAreaAboveM2, storeyAboveZ, under };
};

/**
 * An opening drawn wholly above its wall's storey, in the storey over it
 * (`getWallAboveStoreyCeiling`): it belongs in that storey's wall. Null otherwise.
 */
export const getOpeningAboveStoreyCeiling = (
  opening: Element,
  elementsById: Record<string, Element>,
  floors: Floor[],
): { storeyAboveZ: number; wallName: string } | null => {
  if (opening.type !== 'BuildingElementTransparent' && !isOpaqueExternalDoorLineElement(opening)) return null;
  const wall = elementsOf(elementsById).find((other) => isWallOpening(opening, other) && other.coordinates?.length === 2);
  if (!wall) return null;
  const above = getWallAboveStoreyCeiling(wall, elementsById, floors);
  const span = above && openingSpanOnWall(opening, wall);
  if (!above || !span || overlapLength(span, above.under) < (span[1] - span[0]) - 1e-6) return null;
  const effective = effectiveFloorsOf(floors, elementsOf(elementsById));
  const base = (opening as { base_height?: unknown }).base_height;
  const sill = (typeof base === 'number' && Number.isFinite(base) ? base : 0) - elementBaseElevationMForTb(wall, effective);
  return sill >= above.ceilingAboveFootM - WALL_ABOVE_STOREY_CEILING_TOLERANCE_M
    ? { storeyAboveZ: above.storeyAboveZ, wallName: wall.name }
    : null;
};

/** Area of a party or sheltered wall's doors, which are part of that wall (HEM:EPC hosts them there). */
const getNonExposedWallDoorArea = (
  element: Element,
  elementsById: Record<string, Element>,
  globalOrientationOffset?: number,
): number => childrenOf(element, elementsById).reduce((sum, child) =>
  isOpaqueExternalDoorLineElement(child)
    ? sum + getElementGrossArea(child, globalOrientationOffset)
    : sum, 0);

export const getElementEffectiveArea = (
  element: Element,
  elementsById: Record<string, Element>,
  floors: Floor[],
  globalOrientationOffset?: number,
): number => {
  const grossArea = getElementGrossArea(element, globalOrientationOffset);
  // The wall above the storey's ceiling, less its openings there (they are netted below as a whole).
  const above = getWallAboveStoreyCeiling(element, elementsById, floors);
  const aboveCeiling = above ? above.areaAboveM2 - above.openingAreaAboveM2 : 0;

  if (element.type === 'BuildingElementOpaque') {
    return roundToTwoDecimals(Math.max(0, grossArea - aboveCeiling - getOpaqueOpeningArea(element, elementsById, floors, globalOrientationOffset)));
  }
  if (element.type === 'BuildingElementPartyWall' || element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple') {
    return roundToTwoDecimals(Math.max(0, grossArea - aboveCeiling - getNonExposedWallDoorArea(element, elementsById, globalOrientationOffset)));
  }

  return grossArea;
};
