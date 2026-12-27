// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Soft host-link for PV panels: detects which roof a panel sits on (in plan view) and
 * derives base_height / pitch / orientation360 from that host. The link is stored on the
 * panel as `_pvHostRoofId`; per-field `_*UserOverride` flags suppress auto-derivation when
 * the user has manually edited a field.
 */
import type { StackFloor } from './elementCanvasFloor';
import type { BuildingElementOpaque, BuildingElementTransparent, Element, OnSiteGeneration } from '../geometry/types';
import { roofWindowInPlane, type RoofPlane } from './fitRoof';
import { getHemieBundle, parseRoofRole } from './hemieBundles';
import { elementBaseElevationMForTb } from './geometry3dMapper';
import {
  applyCompassOrientationToSlopedPolygonCoords,
  orientation360SlopedFromFirstEdge,
  shortestSignedCompassDeltaDeg,
} from './openingSegmentOutward';
import { isRoofLikeOpaqueElement, isRoofPlane, outsidePlanes } from './roofElement';
import { roofTopPlane } from './roofTopElevationAtPlanM';
import { buildPvPanelRectangleCoords, getPvFootprintDimensionsFromPreset } from './pvPanelFootprint';
import { pointInsidePolygon } from './roofPartSpace';
import { ensureCounterClockwisePolygon } from './polygonWinding';
import { isOrientationPitchAxis } from './slopePitchAxis';

type Pt2 = { x: number; y: number };

import { isPointInPolygon2D as pointInPolygon2D } from './pointInPolygon';

import { pitchFacing } from '../geometry/constants';
export { pointInPolygon2D };

export function polygonAreaM2(ring: ReadonlyArray<Pt2>): number {
  const n = ring.length;
  if (n < 3) return 0;
  let s = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    s += ring[j]!.x * ring[i]!.y - ring[i]!.x * ring[j]!.y;
  }
  return Math.abs(s) * 0.5;
}

function polygonCentroid2D(ring: ReadonlyArray<Pt2>): Pt2 | null {
  const n = ring.length;
  if (n === 0) return null;
  let cx = 0;
  let cy = 0;
  for (const p of ring) {
    cx += p.x;
    cy += p.y;
  }
  return { x: cx / n, y: cy / n };
}

/** A roof plane (`isRoofPlane`: a part's slope made a window still holds its panels) that is sloped or reads as a roof: what `findHostRoofId` finds, on any storey. */
export function isRoofHost(el: Element): el is BuildingElementOpaque {
  if (!isRoofPlane(el)) return false;
  const coords = (el as BuildingElementOpaque).coordinates;
  if (!Array.isArray(coords) || coords.length < 3) return false;
  return isRoofLikeOpaqueElement(el);
}

/**
 * Smallest roof polygon (by plan-view area) whose footprint contains the panel's centroid.
 * Smallest-containing handles dormers nested inside a main roof. A room's slope under another part's loft is none (`outsidePlanes`).
 */
export function findHostRoofId(
  panel: Pick<OnSiteGeneration | BuildingElementTransparent, 'coordinates'>,
  elementsById: Record<string, Element>,
): string | null {
  const planRing = (panel.coordinates ?? []).map((c) => ({ x: c.x, y: c.y }));
  const centroid = polygonCentroid2D(planRing);
  if (!centroid) return null;

  let bestId: string | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  const under = Object.values(elementsById).filter((el) => isRoofHost(el) && pointInPolygon2D(centroid, el.coordinates));
  for (const el of outsidePlanes(under, getHemieBundle)) {
    const area = polygonAreaM2(el.coordinates);
    if (area > 0 && area < bestArea) {
      bestArea = area;
      bestId = el.id;
    }
  }
  return bestId;
}

/**
 * The change that puts a panel on the roof plane under its centre as the store places it: its corners written again, so the
 * store finds the host and derives the panel's pitch, facing and height from it. Its override flags go with it as they are:
 * a panel whose plane went is not a first attach, whose values the store would read as typed.
 */
export function panelPlacedAgain(panel: Element): Partial<Element> {
  const flags = panel as { _baseHeightUserOverride?: boolean; _pitchUserOverride?: boolean; _orientationUserOverride?: boolean };
  return {
    coordinates: panel.coordinates.map((q) => ({ ...q })),
    _baseHeightUserOverride: flags._baseHeightUserOverride ?? false,
    _pitchUserOverride: flags._pitchUserOverride ?? false,
    _orientationUserOverride: flags._orientationUserOverride ?? false,
  } as Partial<Element>;
}

/** The roof pieces that are the roof itself: a room in the roof cuts one face into these. */
const ROOF_SURFACE_KINDS: ReadonlySet<string> = new Set(['slope', 'over', 'void', 'loft']);

/** One face of a roof part: its bundle and its role without the kind or the `:<k>` count (`parseRoofRole`). */
function roofFaceKey(element: Element): string | null {
  const tag = getHemieBundle(element);
  const role = tag?.kind === 'roof' ? parseRoofRole(tag.role) : null;
  if (!tag || !role || !ROOF_SURFACE_KINDS.has(role.kind)) return null;
  return `${tag.bundle_id}\n${role.rest.replace(/:\d+$/, '')}`;
}

/** The pieces of one face face the same way: a stored bearing within this (°) of the host's. */
const SAME_FACE_BEARING_DEG = 1;

function bearingApart(a: number | undefined, b: number | undefined): number {
  if (typeof a !== 'number' || typeof b !== 'number') return Number.POSITIVE_INFINITY;
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
}

/**
 * The roof surface a panel or roof window on `host` stands on: the host and the other pieces the roof
 * owner cut from the same face (a room in the roof's void, room slope, slope over the ceiling and loft
 * ends: one roof part, one role, facing the same way). Just the host outside a roof part. The facing
 * also keeps apart planes an older open saved with a count in their role (`slope:<wall>:2`, now
 * `slope:<wall>:plane 2`, roofPart.ts `partRoofsOnOpen`). The foot and the check "Panel extends
 * beyond" read this surface; pitch and orientation stay the host's.
 */
export function hostSurface(host: BuildingElementOpaque, elementsById: Record<string, Element>): BuildingElementOpaque[] {
  const face = roofFaceKey(host);
  if (face === null) return [host];
  return [host, ...Object.values(elementsById).filter((element): element is BuildingElementOpaque =>
    element.id !== host.id && isRoofHost(element) && roofFaceKey(element) === face
    && bearingApart(element.orientation360, host.orientation360) <= SAME_FACE_BEARING_DEG)];
}

/**
 * The roof a panel hangs over when no roof holds its centre: the smallest roof with a panel corner on it.
 * `findHostRoofId` links a panel only by its centre, so a panel stretched past the roof's edge loses its host;
 * this names the roof it still covers, so the check "Panel extends beyond" can say so.
 */
export function findOverlappedRoofId(
  panel: Pick<OnSiteGeneration | BuildingElementTransparent, 'coordinates'>,
  elementsById: Record<string, Element>,
): string | null {
  const corners = (panel.coordinates ?? []).map((c) => ({ x: c.x, y: c.y }));
  let bestId: string | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const el of Object.values(elementsById)) {
    if (!isRoofHost(el)) continue;
    const ring = el.coordinates.map((c) => ({ x: c.x, y: c.y }));
    if (!corners.some((corner) => pointInPolygon2D(corner, ring))) continue;
    const area = polygonAreaM2(ring);
    if (area > 0 && area < bestArea) {
      bestArea = area;
      bestId = el.id;
    }
  }
  return bestId;
}

/**
 * The one owner of a drawn panel's convention: module footprint with its bottom (long) edge from A towards B_dir,
 * upslope to its left, orientation from that edge, and the footprint flags. The draw tool and "+ Element" both use it.
 */
export function drawnPvPatch(args: {
  A: Pt2;
  B_dir: Pt2;
  z: number;
  pitch: number;
  longM: number;
  shortM: number;
  globalOrientationOffset: number;
  presetExtraJson?: Record<string, unknown>;
}): Pick<OnSiteGeneration, 'coordinates' | 'pitch' | 'extra_json'> & { orientation360?: number } {
  const { A, B_dir, z, pitch, longM, shortM, globalOrientationOffset } = args;
  const coordinates = buildPvPanelRectangleCoords({
    A, B_dir, z, longM, shortM, flipUpslope: false, bottomIsLong: true, pitchDegrees: pitch,
  });
  const orientation360 = orientation360SlopedFromFirstEdge(A.x, A.y, B_dir.x, B_dir.y, globalOrientationOffset);
  return {
    coordinates,
    pitch,
    // A first edge with no direction gives no bearing: the element shows it is required.
    ...(orientation360 === null || orientation360 === undefined ? {} : { orientation360: Math.round(orientation360 * 100) / 100 }),
    extra_json: { ...(args.presetExtraJson ?? {}), _pv_footprint_flip: false, _pv_bottom_is_long: true },
  };
}

/**
 * Where a panel the editor adds ("+ Element") starts, as the draw tool places one: the module's size, its
 * bottom edge along the eaves of the largest sloped roof, at that roof's pitch and facing. With no sloped roof,
 * a flat panel on the largest flat roof; with no roof, at `near`. The store then links the host and derives its
 * base height, as for a drawn panel.
 */
export function defaultPvPlacement(
  elementsById: Record<string, Element>,
  near: { x: number; y: number; z: number },
  globalOrientationOffset: number,
): Pick<OnSiteGeneration, 'coordinates' | 'pitch' | 'orientation360' | 'extra_json'> {
  const { longM, shortM } = getPvFootprintDimensionsFromPreset(null);
  let sloped: BuildingElementOpaque | null = null;
  let slopedArea = 0;
  let flat: BuildingElementOpaque | null = null;
  let flatArea = 0;
  for (const el of Object.values(elementsById)) {
    if (!isRoofHost(el) || el.isPlaceholder) continue;
    const area = polygonAreaM2(el.coordinates);
    if (roofTopPlane(el, undefined, globalOrientationOffset)) {
      if (area > slopedArea) { sloped = el; slopedArea = area; }
    } else if (area > flatArea) { flat = el; flatArea = area; }
  }
  const roof = sloped ?? flat;
  const plane = sloped ? roofTopPlane(sloped, undefined, globalOrientationOffset) : null;
  if (!roof) {
    return drawnPvPatch({
      A: near, B_dir: { x: near.x + 1, y: near.y }, z: near.z, pitch: 0, longM, shortM, globalOrientationOffset,
    });
  }
  // The bottom edge runs along the eaves, upslope to its left. A flat roof has no slope: along x.
  const along = plane ? { x: plane.up.y, y: -plane.up.x } : { x: 1, y: 0 };
  const depth = plane ? shortM * Math.cos((plane.pitch * Math.PI) / 180) : shortM;
  const up = plane ? plane.up : { x: -along.y, y: along.x };
  const centre = pointInsidePolygon(roof.coordinates.map((c) => ({ x: c.x, y: c.y })));
  const A = {
    x: centre.x - along.x * (longM / 2) - up.x * (depth / 2),
    y: centre.y - along.y * (longM / 2) - up.y * (depth / 2),
  };
  return drawnPvPatch({
    A,
    B_dir: { x: A.x + along.x, y: A.y + along.y },
    z: roof.coordinates[0]?.z ?? near.z,
    pitch: plane?.pitch ?? 0,
    longM,
    shortM,
    globalOrientationOffset,
  });
}

/**
 * Where each point of `opening` falls on a two-point wall: its distance along the wall from the
 * wall's first point and its distance off the line (m). Null for a wall with no length.
 */
export function onWallLine(
  opening: { coordinates?: ReadonlyArray<{ x: number; y: number }> },
  wall: { coordinates?: ReadonlyArray<{ x: number; y: number }> },
): { length: number; points: Array<{ along: number; across: number }> } | null {
  const [a, b] = wall.coordinates ?? [];
  const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  if (!length) return null;
  const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
  return {
    length,
    points: (opening.coordinates ?? []).map((p) => ({
      along: (p.x - a.x) * ux + (p.y - a.y) * uy,
      across: Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux),
    })),
  };
}

/** Whether a two-point opening lies on its two-point host wall, end to end (within 1 cm). */
export function isOpeningWithinWallLine(
  opening: { coordinates?: ReadonlyArray<{ x: number; y: number }> },
  wall: { coordinates?: ReadonlyArray<{ x: number; y: number }> },
): boolean {
  const on = onWallLine(opening, wall);
  return !!on && on.points.every(({ along, across }) => along >= -0.01 && along <= on.length + 0.01 && across <= 0.05);
}

/** Plan distance (m) a panel corner may sit outside its roof: the 1 cm coordinates are rounded to. */
const ON_ROOF_TOLERANCE_M = 0.01;

function distanceToSegment2D(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether a plan point is on a roof ring, its edge included (within `ON_ROOF_TOLERANCE_M`). */
function onRing(p: Pt2, ring: ReadonlyArray<Pt2>): boolean {
  return ring.length >= 3 && (pointInPolygon2D(p, ring)
    || ring.some((a, i) => distanceToSegment2D(p, a, ring[(i + 1) % ring.length]!) <= ON_ROOF_TOLERANCE_M));
}

/**
 * Whether every corner of a panel (or rooflight) lies on its roof surface in plan (`hostSurface`: a
 * corner may be on any piece of the face). A corner on the roof's edge counts: a panel drawn against
 * the eaves, or up to a hip, sits on the boundary, and its coordinates are rounded to 1 cm.
 */
export function isPanelFullyOnRoof(
  panel: Pick<OnSiteGeneration | BuildingElementTransparent, 'coordinates'>,
  surface: ReadonlyArray<Pick<BuildingElementOpaque, 'coordinates'>>,
): boolean {
  const rings = surface.map((roof) => (roof.coordinates ?? []).map((c) => ({ x: c.x, y: c.y })));
  if (!rings.some((ring) => ring.length >= 3)) return false;
  return (panel.coordinates ?? []).every((c) => rings.some((ring) => onRing({ x: c.x, y: c.y }, ring)));
}

/**
 * The roof of another part of the house over an item on `host`: a room's slope runs on under it (`outsidePlanes`), and what
 * is on the slope there is not outside. Undefined where a corner and the middle of the item are under none.
 */
export function roofOver(item: { coordinates?: ReadonlyArray<Pt2> }, host: BuildingElementOpaque, elementsById: Record<string, Element>): Element | undefined {
  const [face, tag] = [roofFaceKey(host), getHemieBundle(host)];
  const middle = polygonCentroid2D(item.coordinates ?? []);
  if (face === null || !middle || !['slope', 'over'].includes(parseRoofRole(tag!.role)!.kind)) return undefined;
  const within = (p: Pt2, ring: ReadonlyArray<Pt2>) => pointInPolygon2D(p, ring)
    && ring.every((a, i) => distanceToSegment2D(p, a, ring[(i + 1) % ring.length]!) > ON_ROOF_TOLERANCE_M);
  return Object.values(elementsById).find((e) => getHemieBundle(e)?.bundle_id === tag!.bundle_id && parseRoofRole(getHemieBundle(e)!.role)?.kind === 'loft'
    && roofFaceKey(e) !== face && [middle, ...item.coordinates!].some((p) => within(p, e.coordinates ?? [])));
}

/**
 * The pitch a panel being drawn takes: its host roof's when it lands on a sloped roof, so its plan
 * footprint is the module's size on that slope; otherwise `fallbackPitch` (the preset's).
 */
export function pvDrawPitchDegrees(
  footprint: Pick<OnSiteGeneration, 'coordinates'>,
  elementsById: Record<string, Element>,
  fallbackPitch: number,
): number {
  const hostId = findHostRoofId(footprint, elementsById);
  const pitch = hostId ? (elementsById[hostId] as BuildingElementOpaque).pitch : undefined;
  return typeof pitch === 'number' && pitch > 0 && pitchFacing(pitch) === 'up' ? pitch : fallbackPitch;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The foot of `coordinates` on a sloped host's surface (`hostSurface`): each corner on the plane of
 * the piece that holds it (`roofWindowInPlane`, the roof owner's), the lowest of them. A corner on no
 * piece takes the host's plane, clamped at its foot line as the roof owner places a roof window.
 */
function footOnSurface(
  coordinates: ReadonlyArray<{ x: number; y: number }>,
  hostPlane: RoofPlane,
  host: BuildingElementOpaque,
  surface: ReadonlyArray<BuildingElementOpaque>,
  floors: StackFloor[] | undefined,
  globalOrientationOffset: number | undefined,
): number {
  const pieces = surface.flatMap((piece) => {
    const plane = piece === host ? hostPlane : roofTopPlane(piece, floors, globalOrientationOffset);
    return plane ? [{ plane, ring: piece.coordinates.map((c) => ({ x: c.x, y: c.y })) }] : [];
  });
  return Math.min(...coordinates.map((corner) => {
    const heights = pieces.filter(({ ring }) => onRing(corner, ring)).map(({ plane }) => roofWindowInPlane(plane, [corner]).foot);
    return heights.length ? Math.min(...heights) : roofWindowInPlane(hostPlane, [corner]).foot;
  }));
}

/**
 * Derive PV fields from a host roof:
 * - pitch / orientation360 inherited directly from the roof
 * - base_height = the panel's foot on the roof's surface (`hostSurface`, `footOnSurface`): the
 *   lowest point across its plan vertices (HEM: "distance from ground to lowest edge"). Flat
 *   roofs use the roof's base elevation directly.
 *
 * `floors` must already carry effective storey heights — callers run
 * `withEffectiveStoreyHeights(floors, elements)` first so wall-derived heights are baked in.
 */
export function deriveFromHostRoof(
  panel: Pick<OnSiteGeneration | BuildingElementTransparent, 'coordinates'>,
  roof: BuildingElementOpaque,
  elementsById: Record<string, Element>,
  floors: StackFloor[] | undefined,
  globalOrientationOffset?: number,
): { base_height?: number; pitch?: number; orientation360?: number } {
  const result: { base_height?: number; pitch?: number; orientation360?: number } = {};

  if (typeof roof.pitch === 'number' && Number.isFinite(roof.pitch)) {
    result.pitch = roof.pitch;
  }
  if (typeof roof.orientation360 === 'number' && Number.isFinite(roof.orientation360)) {
    result.orientation360 = roof.orientation360;
  }

  const ringPts = panel.coordinates ?? [];
  if (ringPts.length === 0) return result;

  const isSloped = typeof roof.pitch === 'number' && roof.pitch > 0 && pitchFacing(roof.pitch) === 'up';
  if (isSloped) {
    // Its foot on the roof's surface: a corner on another piece of the face stands on that piece.
    const plane = roofTopPlane(roof, floors, globalOrientationOffset);
    if (plane) {
      result.base_height = round2(footOnSurface(ringPts, plane, roof, hostSurface(roof, elementsById), floors, globalOrientationOffset));
    }
  } else {
    const baseEl =
      floors && floors.length > 0
        ? elementBaseElevationMForTb(roof, floors)
        : typeof roof.base_height === 'number' && Number.isFinite(roof.base_height)
          ? roof.base_height
          : undefined;
    if (typeof baseEl === 'number' && Number.isFinite(baseEl)) {
      result.base_height = round2(baseEl);
    }
  }
  return result;
}

type SlopeHost = Pick<BuildingElementOpaque, 'coordinates' | 'orientation360' | 'extra_json' | 'pitch' | 'type'>;

/** The facing of a sloped host: its typed bearing on an Orientation-axis roof, else its first (eaves) edge's. */
function hostSlopeBearing(roof: SlopeHost, globalOrientationOffset: number): number | null {
  const hostCoords = roof.coordinates ?? [];
  if (hostCoords.length < 2) return null;
  return isOrientationPitchAxis(roof as BuildingElementOpaque)
    ? (typeof roof.orientation360 === 'number' && Number.isFinite(roof.orientation360)
        ? roof.orientation360
        : null)
    : orientation360SlopedFromFirstEdge(
        hostCoords[0]!.x,
        hostCoords[0]!.y,
        hostCoords[1]!.x,
        hostCoords[1]!.y,
        globalOrientationOffset,
      );
}

/**
 * A PV panel being placed (the two-click tool's new panel) turns to face its roof. Never call it on
 * an element that exists: it turns the drawn shape about its centre (`hostedSlopedOpeningEavesFirst`
 * keeps it).
 */
export function alignHostedSlopedPanelToHostOrientation(
  panel: Pick<OnSiteGeneration | BuildingElementTransparent, 'coordinates'>,
  roof: SlopeHost,
  globalOrientationOffset = 0,
): Array<{ x: number; y: number; z: number }> | null {
  const desired = hostSlopeBearing(roof, globalOrientationOffset);
  if (desired === null) return null;
  return applyCompassOrientationToSlopedPolygonCoords(
    panel.coordinates as Array<{ x: number; y: number; z: number }>,
    desired,
    globalOrientationOffset,
  );
}

/**
 * A roof window's corners as drawn, in the sloped-polygon order every reader takes (3D, overheating,
 * size): anticlockwise, from its low edge, the edge that faces most nearly as its roof faces (of
 * those within 1° of it, the lowest, on a stepped outline). Only the order changes, never a corner,
 * so a window drawn from any corner, either way round, keeps its shape and size. Null when it is
 * already in that order.
 */
export function hostedSlopedOpeningEavesFirst(
  opening: Pick<BuildingElementTransparent, 'coordinates'>,
  roof: SlopeHost,
  globalOrientationOffset = 0,
): Array<{ x: number; y: number; z: number }> | null {
  const drawn = (opening.coordinates ?? []) as Array<{ x: number; y: number; z: number }>;
  const desired = hostSlopeBearing(roof, globalOrientationOffset);
  if (desired === null || drawn.length < 3) return null;
  const coords = ensureCounterClockwisePolygon(drawn);
  const edges = coords.map((a, index) => {
    const b = coords[(index + 1) % coords.length]!;
    const bearing = orientation360SlopedFromFirstEdge(a.x, a.y, b.x, b.y, globalOrientationOffset);
    return { index, off: bearing === null ? Infinity : Math.abs(shortestSignedCompassDeltaDeg(desired, bearing)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  });
  const best = Math.min(...edges.map((edge) => edge.off));
  if (!Number.isFinite(best)) return null;
  // Down the slope on plan: the roof's facing, with the site's north offset.
  const facing = ((desired + globalOrientationOffset) * Math.PI) / 180;
  const down = (point: { x: number; y: number }) => point.x * Math.sin(facing) + point.y * Math.cos(facing);
  const first = edges.filter((edge) => edge.off <= best + 1).reduce((low, edge) => (down(edge.mid) > down(low.mid) ? edge : low)).index;
  const ordered = [...coords.slice(first), ...coords.slice(0, first)];
  return ordered.every((corner, index) => corner === drawn[index]) ? null : ordered;
}

const PV_HOST_OVERRIDE_ANGLE_EPSILON_DEG = 0.5;
const PV_HOST_OVERRIDE_BASE_HEIGHT_EPSILON_M = 0.01;

/**
 * Infer per-field `_baseHeightUserOverride` / `_pitchUserOverride` / `_orientationUserOverride`
 * flags by comparing a panel's currently stored values against host-derived values. Only ever
 * sets a flag that is not already explicitly set (`undefined`) — an explicit `true`/`false` is
 * left untouched.
 *
 * Two callers, one rule: a previously-unhosted (non-placeholder) panel attaching to a roof for
 * the first time (stores/geometryStoreCore.ts `updateElement`'s `isFirstAttach` branch), and a panel
 * reloaded from CSV, which never carries these flags across save/load
 * (stores/geometryStore/slices/ioSlice.ts `loadFromCSV`). Both cases share the same question:
 * "does this stored value already match what the host would derive, or did a human type it?"
 */
export function inferPvHostOverrideFlags(
  panel: Pick<
    OnSiteGeneration,
    'base_height' | 'pitch' | 'orientation360' | '_baseHeightUserOverride' | '_pitchUserOverride' | '_orientationUserOverride'
  >,
  derived: { base_height?: number; pitch?: number; orientation360?: number },
): Partial<Pick<OnSiteGeneration, '_baseHeightUserOverride' | '_pitchUserOverride' | '_orientationUserOverride'>> {
  const flags: Partial<Pick<OnSiteGeneration, '_baseHeightUserOverride' | '_pitchUserOverride' | '_orientationUserOverride'>> = {};

  if (
    panel._baseHeightUserOverride === undefined &&
    typeof panel.base_height === 'number' &&
    typeof derived.base_height === 'number' &&
    Math.abs(panel.base_height - derived.base_height) > PV_HOST_OVERRIDE_BASE_HEIGHT_EPSILON_M
  ) {
    flags._baseHeightUserOverride = true;
  }
  if (
    panel._pitchUserOverride === undefined &&
    typeof panel.pitch === 'number' &&
    typeof derived.pitch === 'number' &&
    Math.abs(panel.pitch - derived.pitch) > PV_HOST_OVERRIDE_ANGLE_EPSILON_DEG
  ) {
    flags._pitchUserOverride = true;
  }
  if (
    panel._orientationUserOverride === undefined &&
    typeof panel.orientation360 === 'number' &&
    typeof derived.orientation360 === 'number' &&
    Math.abs(panel.orientation360 - derived.orientation360) > PV_HOST_OVERRIDE_ANGLE_EPSILON_DEG
  ) {
    flags._orientationUserOverride = true;
  }

  return flags;
}

/**
 * Build a partial OnSiteGeneration patch that applies derived values only for fields the user
 * has not manually overridden. Returns an empty object when no fields are due for update.
 */
export function buildHostDerivedPatch(
  panel: OnSiteGeneration,
  derived: { base_height?: number; pitch?: number; orientation360?: number },
): Partial<OnSiteGeneration> {
  const patch: Partial<OnSiteGeneration> = {};
  if (derived.base_height !== undefined && !panel._baseHeightUserOverride) {
    patch.base_height = derived.base_height;
  }
  if (derived.pitch !== undefined && !panel._pitchUserOverride) {
    patch.pitch = derived.pitch;
  }
  if (derived.orientation360 !== undefined && !panel._orientationUserOverride) {
    patch.orientation360 = derived.orientation360;
  }
  return patch;
}

/**
 * Apply host-roof fields to a transparent opening without override gating. A rooflight sits in the
 * roof plane, so its pitch, orientation and base height must continue to follow that plane; a PV
 * panel sits on the roof and may be independently tilted, which is why `buildHostDerivedPatch`
 * gates the same fields on authored override flags.
 */
export function buildTransparentHostDerivedPatch(
  opening: BuildingElementTransparent,
  derived: { base_height?: number; pitch?: number; orientation360?: number },
): Partial<BuildingElementTransparent> {
  const patch: Partial<BuildingElementTransparent> = {};
  if (derived.base_height !== undefined) {
    patch.base_height = derived.base_height;
  }
  if (derived.pitch !== undefined) {
    patch.pitch = derived.pitch;
  }
  if (derived.orientation360 !== undefined) {
    patch.orientation360 = derived.orientation360;
  }
  return patch;
}
