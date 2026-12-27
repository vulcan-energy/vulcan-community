// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import { normalizeProfilePoints, interpolateProfileHeight } from './profileLineFace';
import { isRoofLikeOpaqueElement } from './roofElement';
import { isPointInPolygon2D } from './pointInPolygon';
import { roofWindowInPlane, type RoofPlane } from './fitRoof';
import { roomsOverStorey } from './roomsInRoof';
import { edgeWallsTop } from './wallBelow';
import { getHemieBundle } from './hemieBundles';
import { deriveRoofCutout, effectiveFloorsOf, elementsOf } from './roofCutouts';
import { getElementColor } from './shapeUtils';
import { isOpaqueExternalDoorLineElement, isUnheatedPitchedRoofPlanAreaElement } from './elementArea';
import { getUnheatedPitchedRoofCeilingElevationM } from './unheatedPitchedRoofCeiling';
import { GLASS_OPACITY } from './elementCanvasFloor3dMaterial';
import {
  getElementCanvasFloorZValue,
  isElementOnActiveCanvasFloor,
  physicalZUsesFloorId,
} from './elementCanvasFloor';
import { inferThermalBridgeLineModeFromCoordinates, THERMAL_BRIDGE_PLAN_LEN_EPS_M } from './thermalBridgeLinearGeometry';
import type { BuildingElementGround, BuildingElementOpaque, BuildingElementTransparent, Element as GeometryElement, Element, Floor } from '../geometry/types';
import type { WindowVentilation3D } from './geometry3dPrimitivesTypes';
import {
  buildContextShadingSectorPrism,
  TREE_SHADING_COLOR,
  buildWindowShadingOrientedBoxes,
} from './shading3dFromElements';
import { contextShadingIsTree } from './contextShadingGeometry';
import { sanitizeClosedPolygonRing } from './polygonWinding';
import { createParentElementLookup } from './elementNameRemap';
import { groundSlabPolygonEdgesXY, nonBasementGroundSurfaceElevationM } from './suspendedFloorGeometry';
import {
  basementFloorSurfaceElevationM,
  basementGroundElementSurfaceElevationM,
  isBasementGroundElement,
  readUnheatedBasementWallHeightAboveGroundM,
} from './basementGeometry';
import { isOrientationPitchAxis, slopedPolygonPlaneBasis } from './slopePitchAxis';
import { calculateDerivedBaseHeight, isVerticalLineWall, storeyFloorZone, storeyOverRuns, storeyUnderFloorAbove, withEffectiveStoreyHeights } from './zoneDerivation';
import { getMechanicalVentilationDuctworkRoleStyle } from './mvhrRoles';
import { readRootCssVar } from './cssVars';
import type {
  Geometry3DPrimitive,
  PlanarFacePrimitive,
  PointMarkerPrimitive,
  PolygonPrismPrimitive,
  PolygonSlopedPrimitive,
  ThermalBridgeSlopedLinePrimitive,
  ThermalBridgeVerticalLinePrimitive,
  WallSegmentPrimitive,
} from './geometry3dPrimitivesTypes';
import { classifyWindowOpenings, type WindowOpeningSource } from './windowOpenings';

import { DEFAULT_CEILING_HEIGHT, pitchFacing } from '../geometry/constants';
export type {
  Geometry3DPrimitive,
  PointMarkerPrimitive,
} from './geometry3dPrimitivesTypes';

interface BuildGeometry3DPrimitivesOptions {
  elementsById: Record<string, Element>;
  elementIds: string[];
  floors: Floor[];
  currentFloorZ?: number;
  globalOrientationOffset?: number;
}

const WINDOW_DEFAULT_HEIGHT_M = 1.2;
/** Opaque wall segments — thin in 3D preview so openings (and TB cylinders) read clearly without CSG */
const WALL_DEFAULT_THICKNESS_M = 0.05;
/** Slightly thicker than {@link WALL_DEFAULT_THICKNESS_M} so opening boxes aren’t buried inside grey wall */
const OPENING_LINE_THICKNESS_M = 0.15;
const GROUND_DEFAULT_THICKNESS_M = 0.05;
const PLANAR_ELEMENT_THICKNESS_M = 0.08;
/** Glass in a flat roof is drawn over the roof's slab, or the slab hides it. */
const FLAT_ROOF_GLASS_TOP_M = PLANAR_ELEMENT_THICKNESS_M + 0.02;
const BASEMENT_CONTEXT_BELOW_GROUND_OPACITY = 0.2;
const BASEMENT_CONTEXT_ABOVE_GROUND_OPACITY = 0.14;
const BASEMENT_CONTEXT_MIN_HEIGHT_M = 0.05;
/** Linear thermal bridges: vertical extent of lintel/sill strips in elevation (narrow band, not a deep slab). */
const THERMAL_LINEAR_HEIGHT_M = 0.05;
/** CSV “service” / non-envelope lines (ducts, pipework, shading links, …) */
const SERVICE_LINE_HEIGHT_M = 0.4;
const SERVICE_LINE_THICKNESS_M = 0.045;
const SERVICE_POLYGON_SLAB_M = 0.1;
const POINT_MARKER_RADIUS_THERMAL_M = 0.14;
const POINT_MARKER_RADIUS_SERVICE_M = 0.11;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function pickWindowVentilation3D(element: Element): WindowVentilation3D | undefined {
  if (element.type !== 'BuildingElementTransparent') return undefined;
  const t = element as BuildingElementTransparent;
  const out: WindowVentilation3D = {};
  // One opening draws what the run uses. Several parts have no single rectangle, so stay on the columns.
  const openings = classifyWindowOpenings(t as unknown as WindowOpeningSource);
  const opening = openings.kind === 'rows' && openings.rows.length === 1 ? openings.rows[0] : undefined;
  const maxOpenArea = opening?.max_window_open_area ?? t.max_window_open_area;
  const freeAreaHeight = opening?.free_area_height ?? t.free_area_height;
  if (isFiniteNumber(maxOpenArea)) out.max_window_open_area = maxOpenArea;
  if (isFiniteNumber(freeAreaHeight)) out.free_area_height = freeAreaHeight;
  if (isFiniteNumber(t.frame_area_fraction)) out.frame_area_fraction = t.frame_area_fraction;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Cumulative slab elevations per floor zIndex. `floors` must already carry *effective* storey
 * heights (run {@link withEffectiveStoreyHeights} first if the caller has access to elements).
 */
function getFloorElevations(floors: StackFloor[]): Map<number, number> {
  const byZ = new Map<number, number>();
  for (const floor of floors) {
    byZ.set(floor.zIndex, calculateDerivedBaseHeight(floor.zIndex, floors));
  }
  if (!byZ.has(0)) byZ.set(0, 0);
  return byZ;
}

type FloorZLookup = readonly Pick<Floor, 'id' | 'zIndex'>[];

function getFloorZLookup(floors: FloorZLookup): FloorZLookup {
  return floors;
}

function getElementFloorZ(element: Element, floorZLookup?: FloorZLookup): number {
  return getElementCanvasFloorZValue(element, floorZLookup) ?? 0;
}

/** Optional viewer elevation (m above ground, absolute) — merged CSV `base_height` → `_base_height`; not sent to HEM. */
function readViewerBaseElevationM(element: Element): number | undefined {
  if (element.type === 'Vents' || element.type === 'MechanicalVentilation') {
    return undefined;
  }
  const e = element as { _base_height?: unknown; base_height?: unknown };
  if (isFiniteNumber(e._base_height)) {
    return e._base_height;
  }
  if (
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    element.type === 'BuildingElementPartyWall'
  ) {
    if (isFiniteNumber(e.base_height)) {
      return e.base_height;
    }
  }
  return undefined;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readMechanicalVentilationMidHeightM(element: Element): number | undefined {
  if (element.type !== 'MechanicalVentilation') return undefined;
  const extra = readRecord((element as { extra_json?: unknown }).extra_json);
  if (!extra) return undefined;
  if (isFiniteNumber(extra.mid_height_air_flow_path)) return extra.mid_height_air_flow_path;
  const exhaust = readRecord(extra.position_exhaust);
  if (exhaust && isFiniteNumber(exhaust.mid_height_air_flow_path)) {
    return exhaust.mid_height_air_flow_path;
  }
  return undefined;
}

function readDefaultViewerBaseElevationM(element: Element): number | undefined {
  if (element.type === 'Vents' || element.type === 'MechanicalVentilationTerminal') {
    const midHeight = (element as { mid_height_air_flow_path?: unknown }).mid_height_air_flow_path;
    if (isFiniteNumber(midHeight)) return midHeight;
  }
  return readMechanicalVentilationMidHeightM(element);
}

function isCoordinateZStoreyIndex(value: number, floorZ: number): boolean {
  return Math.abs(value - Math.round(value)) < 1e-6 && Math.round(value) === floorZ;
}

function shouldUseHorizontalServiceLineEndpointZ(z0: number, z1: number, floorZ: number): boolean {
  return !(
    Math.abs(z0 - z1) < 1e-6 &&
    isCoordinateZStoreyIndex(z0, floorZ) &&
    isCoordinateZStoreyIndex(z1, floorZ)
  );
}

function isSchemaBaseHeightElement(element: Element): boolean {
  return (
    element.type === 'BuildingElementOpaque' ||
    element.type === 'BuildingElementTransparent' ||
    element.type === 'OnSiteGeneration'
  );
}

/**
 * Bottom edge elevation (m above ground). For opaque/transparent/PV, HEM `base_height` is absolute when set.
 * Vents / mechanical ventilation use their domain mid-height fields when set. Other elements use optional
 * `_base_height` / legacy adjacent `base_height` when set; otherwise the cumulative slab bottom for the
 * storey from {@link getElementFloorZ} (`floorId` first, else coord z index).
 */
function getElementBaseElevation(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup?: FloorZLookup,
): number {
  const floorZ = getElementFloorZ(element, floorZLookup);
  const rawBaseHeight = (element as { base_height?: unknown }).base_height;
  if (isSchemaBaseHeightElement(element) && isFiniteNumber(rawBaseHeight)) {
    return rawBaseHeight;
  }
  const defaultViewer = readDefaultViewerBaseElevationM(element);
  if (defaultViewer !== undefined) return defaultViewer;
  const viewer = readViewerBaseElevationM(element);
  if (viewer !== undefined) return viewer;
  return floorElevations.get(floorZ) ?? 0;
}

/** Elevation of the top of the storey for this floor index (floor plate + floor.height). */
function getTopOfStoreyElevationM(
  floorZ: number,
  floors: StackFloor[],
  floorElevations: Map<number, number>,
): number {
  const bottom = floorElevations.get(floorZ) ?? 0;
  const floorDef = floors.find((f) => f.zIndex === floorZ);
  // eslint-disable-next-line no-restricted-syntax -- a storey not in the stack has no height, as calculateDerivedBaseHeight counts it; a 3D roof only.
  return bottom + (floorDef?.height ?? 0);
}

function isRoofLikePlanarOpaque(element: Element, planarByZ: boolean): boolean {
  return planarByZ && isRoofLikeOpaqueElement(element);
}

function isPitchSlopedSurface(element: Element): boolean {
  const pitch = (element as { pitch?: unknown }).pitch;
  return isFiniteNumber(pitch) && pitch > 0 && pitchFacing(pitch) === 'up';
}

/**
 * Horizontal roof polygons often carry base_height=0 in CSV while walls use the same placeholder
 * for "bottom of this floor". For 3D, the flat deck should sit at the top of that storey.
 *
 * Any **planar** pitched opaque (0° < pitch < 90°) uses the storey **floor slab** when `base_height` is
 * missing or placeholder `0`.
 * Flat roof-like decks still use {@link getTopOfStoreyElevationM} when placeholder (CSV convention).
 */
function getOpaquePolygonBaseElevationM(
  element: Element,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  planarByZ: boolean,
  floorZLookup?: FloorZLookup,
): number {
  const floorZ = getElementFloorZ(element, floorZLookup);
  const rawBaseHeight = (element as { base_height?: unknown }).base_height;
  const unset = !isFiniteNumber(rawBaseHeight) || rawBaseHeight === 0;

  if (planarByZ && isPitchSlopedSurface(element) && unset) {
    return floorElevations.get(floorZ) ?? 0;
  }

  if (isRoofLikePlanarOpaque(element, planarByZ)) {
    if (unset) {
      return getTopOfStoreyElevationM(floorZ, floors, floorElevations);
    }
    return rawBaseHeight as number;
  }
  return getElementBaseElevation(element, floorElevations, floorZLookup);
}

function getElementHeight(element: Element): number {
  const typedHeight = (element as { height?: unknown }).height;
  if (isFiniteNumber(typedHeight) && typedHeight > 0) return typedHeight;
  if (element.type === 'BuildingElementTransparent') return WINDOW_DEFAULT_HEIGHT_M;
  if (element.type === 'BuildingElementGround') return GROUND_DEFAULT_THICKNESS_M;
  return DEFAULT_CEILING_HEIGHT;
}

function isWallLikeElementType(element: Element): boolean {
  return (
    element.type === 'BuildingElementOpaque' ||
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    element.type === 'BuildingElementPartyWall'
  );
}

function usesFallbackWallHeight(element: Element): boolean {
  const typedHeight = (element as { height?: unknown }).height;
  return isWallLikeElementType(element) && !(isFiniteNumber(typedHeight) && typedHeight > 0);
}

/** Base elevation at eaves for polygon footprint (same rules as prism). */
function getPolygonBaseElevationFor3D(
  element: Element,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  planarByZ: boolean,
  floorZLookup?: FloorZLookup,
): number {
  if (element.type === 'BuildingElementGround') {
    const nonBasementSurfaceM = nonBasementGroundSurfaceElevationM(element);
    if (nonBasementSurfaceM !== null) {
      return element.floor_type === 'Suspended_floor'
        ? nonBasementSurfaceM - GROUND_DEFAULT_THICKNESS_M
        : nonBasementSurfaceM;
    }
    const basementSurfaceM = basementGroundElementSurfaceElevationM(element);
    if (basementSurfaceM !== null) {
      return basementSurfaceM - GROUND_DEFAULT_THICKNESS_M;
    }
    return floorElevations.get(getElementFloorZ(element, floorZLookup)) ?? 0;
  }
  if (element.type === 'BuildingElementOpaque') {
    return getOpaquePolygonBaseElevationM(element, floorElevations, floors, planarByZ, floorZLookup);
  }
  if (element.type === 'BuildingElementTransparent') {
    const rawBh = (element as { base_height?: unknown }).base_height;
    const unset = !isFiniteNumber(rawBh) || rawBh === 0;
    if (planarByZ && isPitchSlopedSurface(element) && unset) {
      return floorElevations.get(getElementFloorZ(element, floorZLookup)) ?? 0;
    }
  }
  return getElementBaseElevation(element, floorElevations, floorZLookup);
}

/** A stored base the draw path wrote: the storey's own level, to the centimetre. */
const atLevel = (value: number, level: number | undefined) => level !== undefined && Math.abs(value - level) < 0.005;

/**
 * The 3D view only: a floor drawn at its storey's base draws at the top of the walls under its
 * edges, and a flat roof or ceiling drawn at its storey's top (or, on the storey over its walls, at
 * that storey's base) at the top of the walls along its edges (`edgeWallsTop`: a lower extension's). The draw path wrote
 * that level; a base typed to another value stays. It stores nothing and changes no HEM value.
 */
function roomLevelFor3D(
  element: Element,
  points: Array<[number, number]>,
  drawn: number,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  allElements: Element[],
): number {
  const pitch = (element as { pitch?: unknown }).pitch;
  const ring = points.map(([x, y]) => ({ x, y }));
  const z = getElementFloorZ(element, floorZLookup);
  if (pitch === 180) {
    return (atLevel(drawn, floorElevations.get(z)) ? edgeWallsTop(ring, z - 1, allElements) : undefined) ?? drawn;
  }
  if (pitch !== 0 || !isRoofLikeOpaqueElement(element)) return drawn;
  const top = atLevel(drawn, getTopOfStoreyElevationM(z, floors, floorElevations)) ? edgeWallsTop(ring, z, allElements)
    : z >= 1 && atLevel(drawn, floorElevations.get(z)) ? edgeWallsTop(ring, z - 1, allElements) : undefined;
  return top ?? drawn;
}

function tryMapPolygonSlopedPrimitive(
  element: Element,
  points: Array<[number, number]>,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  planarByZ: boolean,
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): PolygonSlopedPrimitive | null {
  if (element.type === 'BuildingElementGround') return null;
  if (!isPitchSlopedSurface(element)) return null;
  const orientationAxis = isOrientationPitchAxis(element);
  if (orientationAxis && !Number.isFinite(globalOrientationOffset)) return null;
  const basis = slopedPolygonPlaneBasis(
    points,
    orientationAxis ? 'orientation' : 'bottom-edge',
    (element as { orientation360?: number }).orientation360 ?? 0,
    globalOrientationOffset ?? 0,
  );
  if (!basis) return null;
  const pitch = (element as { pitch: number }).pitch;
  const baseElevationM = getPolygonBaseElevationFor3D(element, floorElevations, floors, planarByZ, floorZLookup);
  const color = getColorForElement3D(element);
  const opening = isOpeningElement(element);

  return {
    kind: 'polygon-sloped',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    points,
    baseElevationM,
    pitchDeg: pitch,
    hingeAnchorXY: basis.anchorXY,
    pitchAxis: orientationAxis ? 'orientation' : 'bottom-edge',
    inwardNormal2D: basis.upslope2D,
    thicknessM: PLANAR_ELEMENT_THICKNESS_M,
    color,
    isOpening: opening,
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    opacity: isUnheatedPitchedRoofPlanAreaElement(element as GeometryElement) ? 0.3 : undefined,
    isRoofPlane: isRoofPlaneElement(element),
  };
}

function getElementPlanPolygonPoints(element: Element): Array<[number, number]> {
  if (!Array.isArray(element.coordinates) || element.coordinates.length < 3) return [];
  return sanitizeClosedPolygonRing(
    element.coordinates
      .filter((coord) => isFiniteNumber(coord.x) && isFiniteNumber(coord.y))
      .map((coord) => [coord.x, coord.y] as [number, number]),
  );
}

function mapUnheatedPitchedRoofCeilingFace(
  element: Element,
  points: Array<[number, number]>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  allElements: Element[],
  currentFloorZ?: number,
): PlanarFacePrimitive | null {
  if (!isUnheatedPitchedRoofPlanAreaElement(element as GeometryElement)) return null;
  if (points.length < 3) return null;

  const baseElevationM = getUnheatedPitchedRoofCeilingElevationM(
    element as BuildingElementOpaque,
    allElements as GeometryElement[],
    floors,
  ).value;
  return {
    kind: 'planar-face',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    color: getColorForElement3D(element),
    points: points.map(([x, y]) => [x, baseElevationM, y] as [number, number, number]),
    isOpening: false,
  };
}

/** Walls that close a loft: external, party and sheltered walls, not internal ones. */
const LOFT_WALL_TYPES: ReadonlyArray<Element['type']> = ['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'];
/** How far a slope's edge may run past the wall under it: an eaves or verge overhang. */
const MAX_OVERHANG_M = 0.6;

/**
 * The walls that close a loft or a roof void under an unheated slope, which HEM counts as outside
 * the envelope (its slope and ceiling are HEM's unheated pitched roof), so they are no element: drawn
 * only (`closesLoft`). Under each edge of the slope, over a storey wall below it (or within an
 * overhang of it), the wall rises from the loft's ceiling or its own top, whichever is higher, to the
 * slope: under the eaves where a room in the roof raises them, and at a gable, half-hip or party gable
 * end up to the roof's profile. Beside a room in the roof (`besideRoomInRoof`) it rises from the storey's
 * ceiling, a floor zone lower. Any other wall that stops under the loft's ceiling shows its gap. Each takes the colour of the wall below and the slope's id, so a click
 * selects the roof. Not drawn where a wall already stands on that line above the ceiling (a room's own
 * gable, the storey above a lean-to), where another roof beyond the edge rises as high (the house a
 * lean-to abuts), nor for a bay roof's piece over the loft, which its own closures close.
 * ponytail: scans every wall and roof for each loft slope; index them by line if models grow large.
 */
function mapLoftWalls(
  element: Element,
  slope: PolygonSlopedPrimitive,
  ceilingElevationM: number,
  allElements: Element[],
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
): Array<WallSegmentPrimitive | PlanarFacePrimitive> {
  if (getHemieBundle(element)?.run_on) return [];
  const [ax, ay] = slope.hingeAnchorXY;
  const [nx, ny] = slope.inwardNormal2D;
  const tan = Math.tan((slope.pitchDeg * Math.PI) / 180);
  const elevation = ([x, y]: [number, number]) => slope.baseElevationM + Math.max(0, (x - ax) * nx + (y - ay) * ny) * tan;
  // A wall with no height closes nothing.
  const walls = allElements.filter((e) => isVerticalLineWall(e) && LOFT_WALL_TYPES.includes(e.type) && typeof (e as { height?: unknown }).height === 'number');
  // Where the storey is open to an extension no wall is under the edge: the edge of the extension's flat roof stands in for one.
  const flats = allElements.filter((e) => (e as { pitch?: unknown }).pitch === 0 && (e.coordinates?.length ?? 0) >= 3 && isRoofPlaneElement(e))
    .flatMap((e) => e.coordinates.map((p, i) => ({
      ...e, pitch: 90, height: 0, extra_json: undefined,
      coordinates: [p, e.coordinates[(i + 1) % e.coordinates.length]!].map((q) => ({ ...q, z: q.z - 1 })),
    }) as Element));
  const top = (w: Element) => getElementBaseElevation(w, floorElevations, floorZLookup) + (w as { height: number }).height;
  // The levels of a wall's top along it: one height, or its shape's own (a wall partly under a room steps down beside it).
  const levels = (w: Element): Array<{ t0: number; t1: number; z: number }> => {
    const face = w.extra_json?.geometry_face as { kind?: unknown; top_profile?: unknown } | undefined;
    const profile = face?.kind === 'profiled-line-face' ? normalizeProfilePoints(face.top_profile) : null;
    const base = getElementBaseElevation(w, floorElevations, floorZLookup);
    const flat = profile?.slice(1).flatMap((q, i) => (q.t - profile[i]!.t > 1e-3 ? [{ t0: profile[i]!.t, t1: q.t, h0: profile[i]!.h, h1: q.h }] : []));
    // A sloped top follows a roof: its mean height, as a wall of one height.
    if (!flat?.length || flat.some((s) => Math.abs(s.h1 - s.h0) > 0.01)) return [{ t0: 0, t1: 1, z: top(w) }];
    return flat.map((s) => ({ t0: s.t0, t1: s.t1, z: base + s.h0 }));
  };
  // Whether a storey wall at `t` along it is beside a room in the roof, under this loft: a room of the same roof has its floor
  // level with the loft's, and the room is not over the wall there (a wall under the room carries the floor zone itself).
  const besideRoomInRoof = (w: Element, z: number, t: number, loftFloorM: number): boolean =>
    roomsOverStorey(allElements).some((room) => room.level === z + 1
      && room.walls.some((wall) => getHemieBundle(wall)?.bundle_id === getHemieBundle(element)?.bundle_id
        && Math.abs(getElementBaseElevation(wall, floorElevations, floorZLookup) - loftFloorM) <= 0.02))
    && !storeyOverRuns(w, allElements).some(([t0, t1]) => t >= t0 && t <= t1);
  const ring = slope.points.map(([x, y]) => ({ x, y }));
  // The top of another roof at a plan point, or null where none is over it.
  const roofs = allElements.filter((e) => e.id !== element.id && (e.coordinates?.length ?? 0) >= 3 && isRoofPlaneElement(e));
  const roofTopAt = (pt: [number, number]): number | null => roofs.reduce<number | null>((best, e) => {
    if (!isPointInPolygon2D({ x: pt[0], y: pt[1] }, e.coordinates)) return best;
    const prim = mapPolygonElementToPrism(e, floorElevations, floors, floorZLookup, globalOrientationOffset, allElements);
    if (!prim) return best;
    const z = prim.kind === 'polygon-sloped'
      ? prim.baseElevationM + Math.max(0, (pt[0] - prim.hingeAnchorXY[0]) * prim.inwardNormal2D[0] + (pt[1] - prim.hingeAnchorXY[1]) * prim.inwardNormal2D[1]) * Math.tan((prim.pitchDeg * Math.PI) / 180)
      : prim.baseElevationM + prim.heightM;
    return best === null || z > best ? z : best;
  }, null);
  const out: Array<WallSegmentPrimitive | PlanarFacePrimitive> = [];
  slope.points.forEach((a, i) => {
    const b = slope.points[(i + 1) % slope.points.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.01) return;
    const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // Into the slope from this edge.
    const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const [ix, iy] = isPointInPolygon2D({ x: mid[0] - uy * 0.01, y: mid[1] + ux * 0.01 }, ring) ? [-uy, ux] : [uy, -ux];
    // A wall on a line along the edge, at most an overhang in under it: its offset in and the part
    // of the edge [t0, t1] it runs under.
    const under = (w: Element, [p, q] = w.coordinates): { d: number; t0: number; t1: number } | null => {
      const [dp, dq] = [(p.x - a[0]) * ix + (p.y - a[1]) * iy, (q.x - a[0]) * ix + (q.y - a[1]) * iy];
      if (Math.abs(dp - dq) > 0.05 || dp < -0.05 || dp > MAX_OVERHANG_M) return null;
      const [tp, tq] = [((p.x - a[0]) * ux + (p.y - a[1]) * uy) / len, ((q.x - a[0]) * ux + (q.y - a[1]) * uy) / len];
      const [t0, t1] = [Math.max(0, Math.min(tp, tq)), Math.min(1, Math.max(tp, tq))];
      return t1 - t0 > 0.01 / len ? { d: Math.max(0, dp), t0, t1 } : null;
    };
    const onEdge = (lines: Element[]) => lines.flatMap((w) => {
      const at = under(w);
      return at ? [{ w, ...at, z: getElementFloorZ(w, floorZLookup) }] : [];
    });
    const overlaps = (c: { t0: number; t1: number }, t0: number, t1: number) => c.t0 < t1 - 1e-6 && c.t1 > t0 + 1e-6;
    const onLine = onEdge(walls);
    // A flat roof's edge stands in only where no wall of its storey is.
    const below = [...onLine, ...onEdge(flats).filter((f) => !onLine.some((c) => c.z === f.z && overlaps(c, f.t0, f.t1)))].filter((c) => c.z < slope.floorZ);
    const storey = Math.max(...below.map((c) => c.z));
    // Walls already standing above the ceiling on this line close it there.
    const closed = onLine.filter((c) => c.z >= slope.floorZ && top(c.w) > ceilingElevationM + 0.01);
    const storeyWalls = below.filter((c) => c.z === storey);
    const pieces = storeyWalls.flatMap(({ w, z }) => levels(w).flatMap((level) => {
      const [p, q] = w.coordinates;
      const along = (t: number) => ({ ...p, x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      const at = under(w, [along(level.t0), along(level.t1)]);
      if (!at) return [];
      const zone = storeyFloorZone(z, floors);
      const inFloorZone = zone !== undefined && level.z < ceilingElevationM - 0.01 && level.z >= ceilingElevationM - zone - 0.01;
      const closes = inFloorZone && besideRoomInRoof(w, z, (level.t0 + level.t1) / 2, ceilingElevationM);
      return [{ w, ...at, bottom: closes ? level.z : Math.max(ceilingElevationM, level.z) }];
    }));
    for (const { w, d, t0, t1, bottom } of pieces) {
      if (closed.some((c) => Math.abs(c.d - d) < 0.05 && overlaps(c, t0, t1))) continue;
      // Only the wall nearest the edge rises, not one set in behind it (a bay, a set-in wall).
      // ponytail: drops the whole set-in wall if any of it is behind a nearer one; clip by t-range if partial overlaps matter.
      if (storeyWalls.some((c) => c.d < d - 0.05 && overlaps(c, t0, t1))) continue;
      const at = (t: number, off: number): [number, number] => [a[0] + t * (b[0] - a[0]) + ix * off, a[1] + t * (b[1] - a[1]) + iy * off];
      let [p, q] = [at(t0, d), at(t1, d)];
      let [zp, zq] = [elevation(p), elevation(q)];
      if (Math.max(zp, zq) <= bottom + 0.01) continue;
      // Another roof beyond the edge as high as this wall would rise: the wall is the one between them.
      // ponytail: probes the middle of the wall only; split the range at the other roof's outline if one
      // roof rises over part of a long gable.
      const beyond = roofTopAt(at((t0 + t1) / 2, -0.1));
      if (beyond !== null && beyond >= Math.max(zp, zq) - 0.01) continue;
      // Where the slope is below the bottom, the wall starts where the slope crosses it.
      if (zp < bottom) [p, zp] = [[p[0] + ((q[0] - p[0]) * (bottom - zp)) / (zq - zp), p[1] + ((q[1] - p[1]) * (bottom - zp)) / (zq - zp)], bottom];
      if (zq < bottom) [q, zq] = [[q[0] + ((p[0] - q[0]) * (bottom - zq)) / (zp - zq), q[1] + ((p[1] - q[1]) * (bottom - zq)) / (zp - zq)], bottom];
      const shared = { elementId: element.id, elementType: w.type, floorZ: slope.floorZ, isCurrentFloor: slope.isCurrentFloor, color: getColorForElement3D(w), isOpening: false, closesLoft: true as const };
      if (Math.abs(zp - zq) < 0.01) {
        // Under the eaves: a wall of one height.
        out.push({ ...shared, kind: 'wall-segment', start: p, end: q, baseElevationM: bottom, heightM: zp - bottom, thicknessM: WALL_DEFAULT_THICKNESS_M });
        continue;
      }
      // Under a rising edge: up to the roof's profile.
      const face: Array<[number, number, number]> = [[p[0], bottom, p[1]], [q[0], bottom, q[1]]];
      if (zq > bottom + 0.01) face.push([q[0], zq, q[1]]);
      if (zp > bottom + 0.01) face.push([p[0], zp, p[1]]);
      out.push({ ...shared, kind: 'planar-face', points: face, thicknessM: WALL_DEFAULT_THICKNESS_M });
    }
  });
  return out;
}

function isPlanarAtSingleZ(element: Element): boolean {
  if (!Array.isArray(element.coordinates) || element.coordinates.length < 3) return false;
  const zValues = element.coordinates
    .map((coord) => coord?.z)
    .filter((z): z is number => isFiniteNumber(z));
  if (zValues.length < 3) return false;
  const first = zValues[0];
  return zValues.every((z) => Math.abs(z - first) < 1e-6);
}

/**
 * Which 3D faces draw as roof: every member of a roof part (its glazing too: a conservatory's glazed roof), and
 * a roof plane (`isRoofPlane`, through `isRoofLikeOpaqueElement`) that is no opening. A window in a house roof is an opening.
 */
function isRoofPlaneElement(element: Element): boolean {
  if (getHemieBundle(element)?.kind === 'roof') return true;
  return !isOpeningElement(element) && isRoofLikeOpaqueElement(element);
}

function isOpeningElement(element: Element): boolean {
  if (element.type === 'BuildingElementTransparent') return true;
  if (isOpaqueExternalDoorLineElement(element as GeometryElement)) {
    return true;
  }
  return false;
}

/** A window's glazing is glass; a door keeps its own opacity; anything else is solid. */
function openingOpacity(element: Element): number | undefined {
  if (!isOpeningElement(element)) return undefined;
  return element.type === 'BuildingElementTransparent' ? GLASS_OPACITY : 0.75;
}

function getColorForElement3D(element: Element): string {
  if (element.type === 'BuildingElementGround') return readRootCssVar('--canvas-element-ground-stroke', '#2ea043');
  if (element.type === 'BuildingElementTransparent') {
    return readRootCssVar('--canvas-3d-window-edge', readRootCssVar('--canvas-element-window-stroke', '#55b6ff'));
  }
  if (element.type === 'BuildingElementOpaque') {
    if (isOpaqueExternalDoorLineElement(element as GeometryElement)) {
      return readRootCssVar('--canvas-3d-door-edge', readRootCssVar('--canvas-element-door-stroke', '#ff8c42'));
    }
    return readRootCssVar(
      '--canvas-element-external-wall-stroke',
      readRootCssVar('--canvas-element-wall-stroke', '#c6d2dc'),
    );
  }
  if (element.type === 'BuildingElementAdjacentConditionedSpace') {
    return readRootCssVar(
      '--canvas-element-internal-wall-stroke',
      readRootCssVar('--canvas-element-adjacent-stroke', '#8bd3ff'),
    );
  }
  if (element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple') {
    return readRootCssVar(
      '--canvas-element-adjacent-unconditioned-stroke',
      readRootCssVar('--canvas-element-adjacent-stroke', '#fbbf24'),
    );
  }
  if (element.type === 'BuildingElementPartyWall') {
    return readRootCssVar(
      '--canvas-element-party-wall-stroke',
      readRootCssVar('--canvas-element-adjacent-stroke', '#c084fc'),
    );
  }
  if (element.type === 'ThermalBridgeLinear' || element.type === 'ThermalBridgePoint') {
    return readRootCssVar('--canvas-element-thermal-bridge-stroke', '#ea580c');
  }
  // Non-envelope CSV rows (lighting, ducts, PV, systems, …)
  switch (element.type) {
    case 'WindowShading':
      return readRootCssVar('--canvas-element-shading-stroke', '#F4C430');
    case 'Lighting':
      return readRootCssVar('--canvas-element-lighting-stroke', '#FFB347');
    case 'MechanicalVentilationDuctwork':
      return getMechanicalVentilationDuctworkRoleStyle(element).stroke;
    case 'WaterPipework':
      return readRootCssVar('--canvas-element-pipework-stroke', '#38BDF8');
    case 'WetEmitter':
      return readRootCssVar('--canvas-element-emitter-stroke', '#60A5FA');
    case 'Appliance':
      return readRootCssVar('--canvas-element-appliance-stroke', '#CBD5E1');
    case 'HotWaterDemand':
      return readRootCssVar('--canvas-element-hot-water-stroke', '#FB7185');
    case 'ContextShading':
      if (contextShadingIsTree(element)) return TREE_SHADING_COLOR;
      return readRootCssVar('--canvas-element-context-stroke', '#64748b');
    case 'Vents':
      return readRootCssVar('--canvas-element-vent-stroke', '#22D3EE');
    case 'MechanicalVentilation':
      return readRootCssVar('--canvas-element-mechanical-ventilation-stroke', '#2DD4BF');
    case 'OnSiteGeneration':
      return readRootCssVar('--canvas-element-onsite-generation-stroke', '#FACC15');
    case 'ElectricBattery':
      return readRootCssVar('--canvas-element-battery-stroke', '#A78BFA');
    case 'System':
      return readRootCssVar('--canvas-element-system-stroke', '#FB923C');
    default:
      return getElementColor(element, false).stroke || '#888888';
  }
}

function buildBasementGroundContextFaces(
  element: BuildingElementGround,
  floorZLookup: FloorZLookup,
  floors: StackFloor[],
  currentFloorZ?: number,
): PlanarFacePrimitive[] {
  if (!isBasementGroundElement(element)) return [];
  const surfaceM = basementFloorSurfaceElevationM(element);
  if (surfaceM === null || surfaceM >= -BASEMENT_CONTEXT_MIN_HEIGHT_M) return [];

  const edges = groundSlabPolygonEdgesXY(element);
  if (edges.length === 0) return [];

  const floorZ = getElementFloorZ(element, floorZLookup);
  const isCurrentFloor = isElementOnActiveCanvasFloor(element, currentFloorZ, floors);
  const base = {
    kind: 'planar-face' as const,
    elementId: element.id,
    elementType: element.type,
    floorZ,
    isCurrentFloor,
    isOpening: false,
  };
  const belowColor = readRootCssVar('--canvas-3d-basement-wall-below', getColorForElement3D(element));
  const aboveColor = readRootCssVar(
    '--canvas-3d-basement-wall-above',
    readRootCssVar('--canvas-element-adjacent-unconditioned-stroke', getColorForElement3D(element)),
  );

  const faces: PlanarFacePrimitive[] = edges.map(([[ax, ay], [bx, by]]) => ({
    ...base,
    color: belowColor,
    opacity: BASEMENT_CONTEXT_BELOW_GROUND_OPACITY,
    points: [
      [ax, surfaceM, ay],
      [bx, surfaceM, by],
      [bx, 0, by],
      [ax, 0, ay],
    ],
  }));

  const aboveGroundM = readUnheatedBasementWallHeightAboveGroundM(element);
  if (aboveGroundM !== null && aboveGroundM >= BASEMENT_CONTEXT_MIN_HEIGHT_M) {
    for (const [[ax, ay], [bx, by]] of edges) {
      faces.push({
        ...base,
        color: aboveColor,
        opacity: BASEMENT_CONTEXT_ABOVE_GROUND_OPACITY,
        points: [
          [ax, 0, ay],
          [bx, 0, by],
          [bx, aboveGroundM, by],
          [ax, aboveGroundM, ay],
        ],
      });
    }
  }

  return faces;
}

function mapGeometryFaceToPlanarFace(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  currentFloorZ?: number,
  floors?: StackFloor[],
): PlanarFacePrimitive | null {
  const rawGeometry = element.extra_json?.geometry_face;
  if (!rawGeometry || typeof rawGeometry !== 'object') return null;

  const geometry = rawGeometry as Record<string, unknown>;
  const floorZ = getElementFloorZ(element, floorZLookup);
  const isCurrentFloor = isElementOnActiveCanvasFloor(element, currentFloorZ, floors);
  const color = getColorForElement3D(element);
  const isOpening = isOpeningElement(element);

  if (geometry.kind === 'profiled-line-face') {
    if (!element.coordinates || element.coordinates.length !== 2) return null;
    const topProfile = normalizeProfilePoints(geometry.top_profile);
    const bottomProfile = normalizeProfilePoints(geometry.bottom_profile);
    if (!topProfile || !bottomProfile) return null;

    const [start, end] = element.coordinates;
    const breakpoints = Array.from(
      new Set([...topProfile.map((point) => point.t), ...bottomProfile.map((point) => point.t)]),
    ).sort((left, right) => left - right);
    if (breakpoints.length < 2) return null;

    const baseElevationM = getElementBaseElevation(element, floorElevations, floorZLookup);
    const toPoint = (t: number, h: number): [number, number, number] => [
      start.x + (end.x - start.x) * t,
      baseElevationM + h,
      start.y + (end.y - start.y) * t,
    ];

    const topPoints = breakpoints.map((t) => toPoint(t, interpolateProfileHeight(topProfile, t)));
    const bottomPoints = breakpoints
      .map((t) => toPoint(t, interpolateProfileHeight(bottomProfile, t)))
      .reverse();

    return {
      kind: 'planar-face',
      elementId: element.id,
      elementType: element.type,
      floorZ,
      isCurrentFloor,
      color,
      points: [...topPoints, ...bottomPoints],
      isOpening,
      opacity: openingOpacity(element),
      // Opaque profiled-top walls (and gable-dormer front walls, which share this branch) render
      // as solid wall-thickness prisms. Profiled openings must protrude beyond their host wall's
      // prism — the same openings-thicker-than-walls rule line elements use (no CSG cutouts) —
      // or the wall front face would occlude a coplanar zero-thickness window entirely.
      thicknessM: isOpening ? OPENING_LINE_THICKNESS_M : WALL_DEFAULT_THICKNESS_M,
    };
  }

  if (geometry.kind === 'planar-face-3d' && Array.isArray(geometry.points)) {
    const points = geometry.points
      .filter(
        (point): point is { x: number; y: number; z: number } =>
          !!point &&
          typeof point === 'object' &&
          isFiniteNumber((point as Record<string, unknown>).x) &&
          isFiniteNumber((point as Record<string, unknown>).y) &&
          isFiniteNumber((point as Record<string, unknown>).z),
      )
      .map((point) => [point.x, point.z, point.y] as [number, number, number]);
    if (points.length < 3) return null;
    if (isOpening && points.every((point) => Math.abs(point[1] - points[0]![1]) < 1e-3)) {
      for (const point of points) point[1] += FLAT_ROOF_GLASS_TOP_M;
    }

    return {
      kind: 'planar-face',
      elementId: element.id,
      elementType: element.type,
      floorZ,
      isCurrentFloor,
      color,
      points,
      isOpening,
      opacity: openingOpacity(element),
      isRoofPlane: isRoofPlaneElement(element),
    };
  }

  return null;
}

function mapLineElementToWall(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  currentFloorZ?: number,
  floors?: StackFloor[],
): WallSegmentPrimitive | null {
  if (!element.coordinates || element.coordinates.length !== 2) return null;
  const [a, b] = element.coordinates;
  if (!a || !b) return null;
  if (!isFiniteNumber(a.x) || !isFiniteNumber(a.y) || !isFiniteNumber(b.x) || !isFiniteNumber(b.y)) return null;

  const heightM = getElementHeight(element);
  if (heightM <= 0) return null;

  const color = getColorForElement3D(element);
  const opening = isOpeningElement(element);
  const thicknessM = opening ? OPENING_LINE_THICKNESS_M : WALL_DEFAULT_THICKNESS_M;

  return {
    kind: 'wall-segment',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    start: [a.x, a.y],
    end: [b.x, b.y],
    baseElevationM: getElementBaseElevation(element, floorElevations, floorZLookup),
    heightM,
    thicknessM,
    color,
    isOpening: opening,
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    usesFallbackHeight: !opening && usesFallbackWallHeight(element),
    windowVentilation: pickWindowVentilation3D(element),
  };
}

/** The plane of the roof a window is in, as the roof draws it: the window lies in it. */
function hostRoofPlane(
  window: Element,
  allElements: Element[],
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): PolygonSlopedPrimitive | null {
  const host = window.parent_element ? createParentElementLookup(allElements)(window) : undefined;
  const points = host ? getElementPlanPolygonPoints(host) : [];
  return host && points.length >= 3
    ? tryMapPolygonSlopedPrimitive(host, points, floorElevations, floors, isPlanarAtSingleZ(host), floorZLookup, globalOrientationOffset, currentFloorZ)
    : null;
}

/** The flat roof a window is in, as the roof draws it. */
function hostFlatRoof(
  window: Element,
  allElements: Element[],
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): PolygonPrismPrimitive | null {
  const host = window.parent_element ? createParentElementLookup(allElements)(window) : undefined;
  if (!host || host.id === window.id || host.type !== 'BuildingElementOpaque' || host.pitch !== 0) return null;
  const roof = mapPolygonElementToPrism(host, floorElevations, floors, floorZLookup, globalOrientationOffset, allElements, currentFloorZ);
  return roof?.kind === 'polygon-prism' ? roof : null;
}

/** A flat roof as the plane a window drawn as the line p→q lies in: the window goes to the side of its line where the roof is. */
function flatRoofPlane(roof: PolygonPrismPrimitive, [p, q]: Element['coordinates'], height: number): RoofPlane | null {
  const length = Math.hypot(q!.x - p!.x, q!.y - p!.y);
  if (length < 1e-6) return null;
  const ring = roof.points.map(([x, y]) => ({ x, y }));
  const left = { x: -(q!.y - p!.y) / length, y: (q!.x - p!.x) / length };
  const right = { x: -left.x, y: -left.y };
  const over = (up: { x: number; y: number }, by: number) => isPointInPolygon2D({ x: (p!.x + q!.x) / 2 + up.x * by, y: (p!.y + q!.y) / 2 + up.y * by }, ring);
  const up = [left, right].find((side) => over(side, height - 0.01)) ?? [left, right].find((side) => over(side, 0.01)) ?? left;
  return { foot: { x: p!.x, y: p!.y }, up, base: roof.baseElevationM, pitch: 0 };
}

/**
 * A roof window drawn as its foot edge, with no face of its own (a conservatory's roof glazing from an earlier
 * version): it lies in its roof's plane, its height up the slope (`roofWindowInPlane`), and does not stand upright.
 * It takes its roof's pitch, as its row in the file and HEM do, whatever its own says.
 */
function mapRoofWindowDrawnAsLine(
  element: Element,
  allElements: Element[],
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): PlanarFacePrimitive | null {
  if (element.type !== 'BuildingElementTransparent') return null;
  const roof = hostRoofPlane(element, allElements, floorElevations, floors, floorZLookup, globalOrientationOffset, currentFloorZ);
  const flat = roof ? null : hostFlatRoof(element, allElements, floorElevations, floors, floorZLookup, globalOrientationOffset, currentFloorZ);
  const height = getElementHeight(element);
  const plane: RoofPlane | null = roof
    ? { foot: { x: roof.hingeAnchorXY[0], y: roof.hingeAnchorXY[1] }, up: { x: roof.inwardNormal2D[0], y: roof.inwardNormal2D[1] }, base: roof.baseElevationM, pitch: roof.pitchDeg }
    : flat && flatRoofPlane(flat, element.coordinates, height);
  if (!plane) return null;
  const { face } = roofWindowInPlane(plane, element.coordinates, height);
  return face ? mapGeometryFaceToPlanarFace({ ...element, extra_json: { ...element.extra_json, geometry_face: face } }, floorElevations, floorZLookup, currentFloorZ, floors) : null;
}

function mapPolygonElementToPrism(
  element: Element,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  allElements: Element[],
  currentFloorZ?: number,
): PolygonPrismPrimitive | PolygonSlopedPrimitive | null {
  if (!element.coordinates || element.coordinates.length < 3) return null;
  const points = sanitizeClosedPolygonRing(
    element.coordinates
      .filter((coord) => isFiniteNumber(coord.x) && isFiniteNumber(coord.y))
      .map((coord) => [coord.x, coord.y] as [number, number]),
  );
  if (points.length < 3) return null;

  const planarByZ = isPlanarAtSingleZ(element);
  const sloped = tryMapPolygonSlopedPrimitive(element, points, floorElevations, floors, planarByZ, floorZLookup, globalOrientationOffset, currentFloorZ);
  if (sloped && element.type === 'BuildingElementTransparent') {
    // Its own first edge would tilt a window turned on the roof off it.
    const roof = hostRoofPlane(element, allElements, floorElevations, floors, floorZLookup, globalOrientationOffset, currentFloorZ);
    if (roof) {
      return { ...sloped, baseElevationM: roof.baseElevationM, pitchDeg: roof.pitchDeg, hingeAnchorXY: roof.hingeAnchorXY,
        pitchAxis: roof.pitchAxis, inwardNormal2D: roof.inwardNormal2D };
    }
  }
  if (sloped) return sloped;
  const flatGlass = element.type === 'BuildingElementTransparent' && element.pitch === 0;
  const flatHost = flatGlass ? hostFlatRoof(element, allElements, floorElevations, floors, floorZLookup, globalOrientationOffset, currentFloorZ) : null;

  let heightM = getElementHeight(element);
  let baseElevationM = planarByZ
    ? roomLevelFor3D(element, points, getPolygonBaseElevationFor3D(element, floorElevations, floors, planarByZ, floorZLookup), floorElevations, floors, floorZLookup, allElements)
    : getPolygonBaseElevationFor3D(element, floorElevations, floors, planarByZ, floorZLookup);
  const zone = planarByZ ? floorZoneUnder(element, floors, floorZLookup, allElements) : undefined;
  if (element.type === 'BuildingElementGround') {
    heightM = GROUND_DEFAULT_THICKNESS_M;
  } else if (zone !== undefined) {
    // A floor between storeys is the floor zone thick: its top is the floor, its bottom the
    // ceiling of the storey below, so the room below stands at its ceiling height.
    heightM = zone;
    baseElevationM -= zone;
  } else if (flatGlass) {
    heightM = FLAT_ROOF_GLASS_TOP_M;
    baseElevationM = flatHost?.baseElevationM ?? baseElevationM;
  } else if (planarByZ && isPlanarPolygonElementType(element)) {
    // Roof/floor-like polygons should render as slabs, not tall volumetric blocks.
    heightM = PLANAR_ELEMENT_THICKNESS_M;
  }
  if (heightM <= 0) return null;

  const color = getColorForElement3D(element);
  const opening = isOpeningElement(element);

  return {
    kind: 'polygon-prism',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    points,
    baseElevationM,
    heightM,
    color,
    isOpening: opening,
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    usesFallbackHeight: !opening && usesFallbackWallHeight(element),
    windowVentilation: pickWindowVentilation3D(element),
  };
}

/**
 * The floor zone a floor between storeys stands in: a floor (pitch 180) to heated or unheated
 * space over a storey that has a storey or a room in the roof over it (`storeyUnderFloorAbove`).
 * Undefined for any other element (a ground floor, a roof, an exposed floor, a floor with no
 * storey below it) and until the host has the converter's rules. `floors` are
 * `floorsWithEffectiveZones`.
 */
function floorZoneUnder(element: Element, floors: readonly Floor[], floorZLookup: FloorZLookup, elements: Element[]): number | undefined {
  if (element.type !== 'BuildingElementAdjacentConditionedSpace' && element.type !== 'BuildingElementAdjacentUnconditionedSpace_Simple') return undefined;
  if ((element as { pitch?: unknown }).pitch !== 180) return undefined;
  const below = getElementFloorZ(element, floorZLookup) - 1;
  if (!floors.some((floor) => floor.zIndex === below) || !storeyUnderFloorAbove(below, elements)) return undefined;
  const zone = storeyFloorZone(below, floors);
  return zone !== undefined && zone > 0 ? zone : undefined;
}

function isPlanarPolygonElementType(element: Element): boolean {
  if (element.type === 'BuildingElementOpaque') return true;
  if (
    element.type === 'BuildingElementAdjacentConditionedSpace' ||
    element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    element.type === 'BuildingElementPartyWall'
  ) {
    return true;
  }
  return false;
}

function mapPointMarkerPrimitive(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  currentFloorZ: number | undefined,
  radiusM: number,
  floors?: StackFloor[],
): PointMarkerPrimitive | null {
  const c = element.coordinates?.[0];
  if (!c || !isFiniteNumber(c.x) || !isFiniteNumber(c.y)) return null;

  return {
    kind: 'point-marker',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    position: [c.x, c.y],
    baseElevationM:
      element.type === 'ThermalBridgePoint' && isFiniteNumber(c.z)
        ? c.z
        : getElementBaseElevation(element, floorElevations, floorZLookup),
    radiusM,
    color: getColorForElement3D(element),
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    element,
    markerLabel: element.type === 'MechanicalVentilationTerminal'
      ? ((element as { terminal_type?: unknown }).terminal_type === 'exhaust' ? 'OUT' : 'IN')
      : undefined,
  };
}

function mapThermalBridgeLinearToWall(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  currentFloorZ?: number,
  floors?: StackFloor[],
): Geometry3DPrimitive[] {
  if (!element.coordinates || element.coordinates.length !== 2) return [];
  const [a, b] = element.coordinates;
  if (!a || !b) return [];
  if (!isFiniteNumber(a.x) || !isFiniteNumber(a.y) || !isFiniteNumber(b.x) || !isFiniteNumber(b.y)) return [];

  const rawBaseHeight = (element as { base_height?: unknown }).base_height;
  const z0 = a.z;
  const z1 = b.z;
  const hasZ = isFiniteNumber(z0) && isFiniteNumber(z1);

  const planLen = Math.hypot(b.x - a.x, b.y - a.y);

  if (planLen < THERMAL_BRIDGE_PLAN_LEN_EPS_M) {
    if (!hasZ) return [];
    const zLo = Math.min(z0 as number, z1 as number);
    const zHi = Math.max(z0 as number, z1 as number);
    if (zHi - zLo < 1e-6) return [];
    const vertical: ThermalBridgeVerticalLinePrimitive = {
      kind: 'thermal-bridge-vertical-line',
      elementId: element.id,
      elementType: 'ThermalBridgeLinear',
      floorZ: getElementFloorZ(element, floorZLookup),
      xy: [a.x, a.y],
      zBottomM: zLo,
      zTopM: zHi,
      color: getColorForElement3D(element),
      isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    };
    return [vertical];
  }

  if (inferThermalBridgeLineModeFromCoordinates(element.coordinates) === 'slope' && hasZ) {
    const sloped: ThermalBridgeSlopedLinePrimitive = {
      kind: 'thermal-bridge-sloped-line',
      elementId: element.id,
      elementType: 'ThermalBridgeLinear',
      floorZ: getElementFloorZ(element, floorZLookup),
      start: [a.x, z0 as number, a.y],
      end: [b.x, z1 as number, b.y],
      color: getColorForElement3D(element),
      isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    };
    return [sloped];
  }

  // Horizontal run: coordinate Z carries opening elevation in the canvas. Schema / merges often set
  // base_height to 0 as a placeholder — that must not override finite Z (would snap 3D to ground).
  // Explicit non-zero base_height still wins for CSV-style rows that only set base_height.
  let baseElevationM: number;
  const explicitNonZeroBase =
    isFiniteNumber(rawBaseHeight) && (rawBaseHeight as number) !== 0;
  if (explicitNonZeroBase) {
    baseElevationM = rawBaseHeight as number;
  } else if (hasZ) {
    const zc = ((z0 as number) + (z1 as number)) / 2;
    baseElevationM = zc - THERMAL_LINEAR_HEIGHT_M / 2;
  } else if (isFiniteNumber(rawBaseHeight)) {
    baseElevationM = rawBaseHeight as number;
  } else {
    baseElevationM = getElementBaseElevation(element, floorElevations, floorZLookup);
  }

  const wall: WallSegmentPrimitive = {
    kind: 'wall-segment',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    start: [a.x, a.y],
    end: [b.x, b.y],
    baseElevationM,
    heightM: THERMAL_LINEAR_HEIGHT_M,
    /** Match opening line thickness so TB reads through the wall plane in 3D. */
    thicknessM: OPENING_LINE_THICKNESS_M,
    color: getColorForElement3D(element),
    isOpening: false,
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
    renderAboveWallPlane: true,
  };
  return [wall];
}

function mapServiceLineToPrimitives(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  currentFloorZ?: number,
  floors?: StackFloor[],
): Geometry3DPrimitive[] {
  if (!element.coordinates || element.coordinates.length !== 2) return [];
  const [a, b] = element.coordinates;
  if (!a || !b) return [];
  if (!isFiniteNumber(a.x) || !isFiniteNumber(a.y) || !isFiniteNumber(b.x) || !isFiniteNumber(b.y)) return [];

  const z0 = a.z;
  const z1 = b.z;
  const hasZ = isFiniteNumber(z0) && isFiniteNumber(z1);
  const planLen = Math.hypot(b.x - a.x, b.y - a.y);
  const floorZ = getElementFloorZ(element, floorZLookup);
  const color = getColorForElement3D(element);
  const isCurrentFloor = isElementOnActiveCanvasFloor(element, currentFloorZ, floors);

  if (planLen < THERMAL_BRIDGE_PLAN_LEN_EPS_M) {
    if (!hasZ) return [];
    const zLo = Math.min(z0 as number, z1 as number);
    const zHi = Math.max(z0 as number, z1 as number);
    if (zHi - zLo < 1e-6) return [];
    return [
      {
        kind: 'thermal-bridge-vertical-line',
        elementId: element.id,
        elementType: element.type,
        floorZ,
        xy: [a.x, a.y],
        zBottomM: zLo,
        zTopM: zHi,
        color,
        isCurrentFloor,
      },
    ];
  }

  if (inferThermalBridgeLineModeFromCoordinates(element.coordinates) === 'slope' && hasZ) {
    return [
      {
        kind: 'thermal-bridge-sloped-line',
        elementId: element.id,
        elementType: element.type,
        floorZ,
        start: [a.x, z0 as number, a.y],
        end: [b.x, z1 as number, b.y],
        color,
        isCurrentFloor,
      },
    ];
  }

  let baseElevationM: number;
  const viewerBaseElevationM = readViewerBaseElevationM(element);
  if (viewerBaseElevationM !== undefined) {
    baseElevationM = viewerBaseElevationM;
  } else if (hasZ && shouldUseHorizontalServiceLineEndpointZ(z0 as number, z1 as number, floorZ)) {
    baseElevationM = ((z0 as number) + (z1 as number)) / 2 - SERVICE_LINE_HEIGHT_M / 2;
  } else {
    baseElevationM = getElementBaseElevation(element, floorElevations, floorZLookup);
  }

  return [{
    kind: 'wall-segment',
    elementId: element.id,
    elementType: element.type,
    floorZ,
    start: [a.x, a.y],
    end: [b.x, b.y],
    baseElevationM,
    heightM: SERVICE_LINE_HEIGHT_M,
    thicknessM: SERVICE_LINE_THICKNESS_M,
    color,
    isOpening: false,
    isCurrentFloor,
  }];
}

function mapServicePolygonToPrism(
  element: Element,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): PolygonPrismPrimitive | PolygonSlopedPrimitive | null {
  if (!element.coordinates || element.coordinates.length < 3) return null;
  const points = sanitizeClosedPolygonRing(
    element.coordinates
      .filter((coord) => isFiniteNumber(coord.x) && isFiniteNumber(coord.y))
      .map((coord) => [coord.x, coord.y] as [number, number]),
  );
  if (points.length < 3) return null;

  const planarByZ = isPlanarAtSingleZ(element);
  const sloped = tryMapPolygonSlopedPrimitive(element, points, floorElevations, floors, planarByZ, floorZLookup, globalOrientationOffset, currentFloorZ);
  if (sloped) return sloped;

  return {
    kind: 'polygon-prism',
    elementId: element.id,
    elementType: element.type,
    floorZ: getElementFloorZ(element, floorZLookup),
    points,
    baseElevationM: getElementBaseElevation(element, floorElevations, floorZLookup),
    heightM: SERVICE_POLYGON_SLAB_M,
    color: getColorForElement3D(element),
    isOpening: false,
    isCurrentFloor: isElementOnActiveCanvasFloor(element, currentFloorZ, floors),
  };
}

/** Remaining CSV element types: infer from coordinate count */
function mapNonEnvelopeElementToPrimitives(
  element: Element,
  floorElevations: Map<number, number>,
  floorZLookup: FloorZLookup,
  _floors: StackFloor[],
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): Geometry3DPrimitive[] {
  const n = element.coordinates?.length ?? 0;
  if (n === 0) return [];

  if (n === 1) {
    const p = mapPointMarkerPrimitive(
      element,
      floorElevations,
      floorZLookup,
      currentFloorZ,
      POINT_MARKER_RADIUS_SERVICE_M,
      _floors,
    );
    return p ? [p] : [];
  }
  if (n === 2) {
    return mapServiceLineToPrimitives(element, floorElevations, floorZLookup, currentFloorZ, _floors);
  }
  const p = mapServicePolygonToPrism(element, floorElevations, _floors, floorZLookup, globalOrientationOffset, currentFloorZ);
  return p ? [p] : [];
}

function mapElementTo3DPrimitives(
  element: Element,
  elementsById: Record<string, Element>,
  floorElevations: Map<number, number>,
  floors: StackFloor[],
  floorZLookup: FloorZLookup,
  allElements: Element[],
  globalOrientationOffset: number | undefined,
  currentFloorZ?: number,
): Geometry3DPrimitive[] {
  const t = element.type;

  const geometryFace = mapGeometryFaceToPlanarFace(element, floorElevations, floorZLookup, currentFloorZ, floors);
  if (geometryFace) {
    if (isUnheatedPitchedRoofPlanAreaElement(element as GeometryElement)) {
      const planPoints = getElementPlanPolygonPoints(element);
      const ceilingFace = mapUnheatedPitchedRoofCeilingFace(
        element,
        planPoints,
        floors,
        floorZLookup,
        allElements,
        currentFloorZ,
      );
      const translucentRoofFace = { ...geometryFace, opacity: 0.3 };
      return ceilingFace ? [ceilingFace, translucentRoofFace] : [translucentRoofFace];
    }
    return [geometryFace];
  }

  if (t === 'WindowShading') {
    const boxes = buildWindowShadingOrientedBoxes(
      element as Element & { type: 'WindowShading' },
      elementsById,
      floorElevations,
      (targetElement, targetFloorElevations) => getElementBaseElevation(targetElement, targetFloorElevations, floorZLookup),
      (targetElement) => getElementFloorZ(targetElement, floorZLookup),
      (targetElement, targetCurrentFloorZ) =>
        isElementOnActiveCanvasFloor(targetElement, targetCurrentFloorZ, floors),
      currentFloorZ,
      getColorForElement3D(element),
    );
    if (boxes?.length) return boxes;
    return mapNonEnvelopeElementToPrimitives(element, floorElevations, floorZLookup, floors, globalOrientationOffset, currentFloorZ);
  }

  if (t === 'ContextShading') {
    const prism = buildContextShadingSectorPrism(
      element as Element & { type: 'ContextShading' },
      elementsById,
      (targetElement) => getElementFloorZ(targetElement, floorZLookup),
      (targetElement, targetCurrentFloorZ) =>
        isElementOnActiveCanvasFloor(targetElement, targetCurrentFloorZ, floors),
      currentFloorZ,
      getColorForElement3D(element),
      globalOrientationOffset ?? 0,
    );
    if (prism) return [prism];
    return mapNonEnvelopeElementToPrimitives(element, floorElevations, floorZLookup, floors, globalOrientationOffset, currentFloorZ);
  }

  const coordsLength = element.coordinates?.length ?? 0;
  if (coordsLength === 0) return [];

  // Core envelope (walls, windows, floors, roofs)
  if (t === 'BuildingElementGround' || t === 'BuildingElementOpaque' || t === 'BuildingElementTransparent') {
    if (coordsLength === 2) {
      const inRoof = mapRoofWindowDrawnAsLine(element, allElements, floorElevations, floors, floorZLookup, globalOrientationOffset, currentFloorZ);
      if (inRoof) return [inRoof];
      const p = mapLineElementToWall(element, floorElevations, floorZLookup, currentFloorZ, floors);
      return p ? [p] : [];
    }
    if (coordsLength >= 3) {
      const p = mapPolygonElementToPrism(element, floorElevations, floors, floorZLookup, globalOrientationOffset, allElements, currentFloorZ);
      if (!p) return [];
      if (t === 'BuildingElementGround') {
        return [
          p,
          ...buildBasementGroundContextFaces(element as BuildingElementGround, floorZLookup, floors, currentFloorZ),
        ];
      }
      if (t === 'BuildingElementOpaque') {
        const cutout = deriveRoofCutout(element, allElements, floors, globalOrientationOffset);
        // The part of the roof under walls standing on it is inside the dwelling: not drawn. Where
        // that cut fails the roof is drawn whole, and its `cannotDraw` warning says so.
        if (cutout?.surface) p.surface = cutout.surface;
      }
      if (p.kind === 'polygon-sloped') {
        const ceilingFace = mapUnheatedPitchedRoofCeilingFace(
          element,
          p.points,
          floors,
          floorZLookup,
          allElements,
          currentFloorZ,
        );
        if (!ceilingFace) return [p];
        return [ceilingFace, p, ...mapLoftWalls(element, p, ceilingFace.points[0]![1], allElements, floorElevations, floors, floorZLookup, globalOrientationOffset)];
      }
      return [p];
    }
    return [];
  }

  // Party / adjacent boundaries — same geometry rules as opaque walls
  if (t === 'BuildingElementAdjacentConditionedSpace' || t === 'BuildingElementAdjacentUnconditionedSpace_Simple' || t === 'BuildingElementPartyWall') {
    if (coordsLength === 2) {
      const p = mapLineElementToWall(element, floorElevations, floorZLookup, currentFloorZ, floors);
      return p ? [p] : [];
    }
    if (coordsLength >= 3) {
      const p = mapPolygonElementToPrism(element, floorElevations, floors, floorZLookup, globalOrientationOffset, allElements, currentFloorZ);
      return p ? [p] : [];
    }
    return [];
  }

  if (t === 'ThermalBridgeLinear') {
    return mapThermalBridgeLinearToWall(element, floorElevations, floorZLookup, currentFloorZ, floors);
  }

  if (t === 'ThermalBridgePoint') {
    const p = mapPointMarkerPrimitive(
      element,
      floorElevations,
      floorZLookup,
      currentFloorZ,
      POINT_MARKER_RADIUS_THERMAL_M,
      floors,
    );
    return p ? [p] : [];
  }

  // All other CSV / store types (lighting, ducts, PV, systems, …)
  return mapNonEnvelopeElementToPrimitives(element, floorElevations, floorZLookup, floors, globalOrientationOffset, currentFloorZ);
}

export function buildGeometry3DPrimitives({
  elementsById,
  elementIds,
  floors,
  currentFloorZ,
  globalOrientationOffset,
}: BuildGeometry3DPrimitivesOptions): Geometry3DPrimitive[] {
  // Bake wall-derived + user-override storey heights into the floors array once, then thread
  // the effective floors through the renderer. Without this, models authored under the new
  // ensureFloorForZ (height=0) would render every storey at zero elevation.
  const allElements = elementsOf(elementsById);
  const effFloors = effectiveFloorsOf(floors, allElements);
  const floorElevations = getFloorElevations(effFloors);
  const floorZLookup = getFloorZLookup(effFloors);
  const primitives: Geometry3DPrimitive[] = [];

  for (const elementId of elementIds) {
    const element = elementsById[elementId];
    if (!element) continue;
    primitives.push(...mapElementTo3DPrimitives(element, elementsById, floorElevations, effFloors, floorZLookup, allElements, globalOrientationOffset, currentFloorZ));
  }

  return primitives;
}

/**
 * Absolute bottom elevation (m above model ground) for façade TB — same rules as {@link getElementBaseElevation}
 * (adjacent types use floor slab only).
 */
/**
 * Element base elevation for TB classification. `floors` must already carry effective storey
 * heights — callers run `withEffectiveStoreyHeights(floors, elements)` once at the top of their
 * proposer to bake in wall-derived heights and user overrides.
 */
export function elementBaseElevationMForTb(element: Element, floors: StackFloor[]): number {
  const floorElevations = getFloorElevations(floors);
  const floorZLookup = getFloorZLookup(floors);
  return getElementBaseElevation(element, floorElevations, floorZLookup);
}

/**
 * Bottom elevation of an opaque polygon (a flat roof deck) as the 3D preview places it: a roof-like
 * polygon with `base_height` 0 or unset sits at the top of its storey. `floors` must already carry
 * effective storey heights.
 */
export function opaquePolygonBaseElevationMForTb(element: Element, floors: StackFloor[]): number {
  return getOpaquePolygonBaseElevationM(element, getFloorElevations(floors), floors, isPlanarAtSingleZ(element), getFloorZLookup(floors));
}

/** Storey index (0 = ground) for TB classification. Doesn't need effective storey
 * heights since it only consults floor zIndex / id, not height.
 *
 * For fabric elements an explicit `floorId` outranks coordinate `z` — restoring the
 * pre-boundary-move `getElementFloorZ` semantics the TB proposers were written
 * against. Duplicate-storey hosts (the R4 ridge dedupe case: one physical ridge
 * drawn on two floors) share identical coordinates and are distinguishable only by
 * `floorId`, so the canvas resolution — which ignores `floorId` for fabric and
 * reads `coordinates[0].z` — cannot break that tie. Service/TB types stay on the
 * canvas path, which already honours `extra_json.floor_id` then `floorId` for them.
 */
export function elementFloorZIndexForTb(element: Element, floors: readonly Floor[]): number {
  if (!physicalZUsesFloorId(element)) {
    const floorId = element.floorId?.trim();
    if (floorId) {
      const match = floors.find((f) => f.id === floorId);
      if (match) return match.zIndex;
      const numeric = Number(floorId);
      if (Number.isFinite(numeric)) return Math.floor(numeric);
    }
  }
  const floorZLookup = getFloorZLookup(floors);
  return getElementFloorZ(element, floorZLookup);
}

/**
 * Cumulative slab elevation (m) at the bottom of the given storey index. `floors` must already
 * carry effective storey heights (run `withEffectiveStoreyHeights` first).
 */
export function slabElevationMForFloorZ(floorZ: number, floors: StackFloor[]): number {
  const floorElevations = getFloorElevations(floors);
  return floorElevations.get(floorZ) ?? 0;
}

/**
 * Eaves / bottom elevation for an opaque polygon host — **identical** to sloped / roof prisms in the 3D
 * preview ({@link tryMapPolygonSlopedPrimitive}, {@link getOpaquePolygonBaseElevationM}). Dormer geometry
 * must use this so cutouts and `geometry_face` heights match the host surface for the same `base_height`,
 * roof-like, and `floorId` rules.
 */
export function getOpaqueHostBaseElevationAlignedWith3D(
  host: BuildingElementOpaque,
  floors: Floor[],
  elements: Element[] = [],
): number {
  const eff = withEffectiveStoreyHeights(floors, elements);
  const floorElevations = getFloorElevations(eff);
  const floorZLookup = getFloorZLookup(eff);
  const planarByZ = isPlanarAtSingleZ(host);
  return getOpaquePolygonBaseElevationM(host, floorElevations, eff, planarByZ, floorZLookup);
}
