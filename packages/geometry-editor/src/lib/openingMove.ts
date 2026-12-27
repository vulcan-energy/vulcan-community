// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { pitchFacing, roundFloatNoise, roundToFourDecimals, roundToTwoDecimals } from '../geometry/constants';
import { resolveBuildingElementPitch } from '../geometry/derivePitchFromGeometry';
import { THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS, thermalBridgeSourceHostIds } from '../geometry/thermalBridge/tbLinkage';
import type { BuildingElementOpaque, BuildingElementTransparent, Element, Floor, ThermalBridgeLinear } from '../geometry/types';
import { ventInWindow } from '../geometry/validation/partF/placement';
import { getDormerBundleInfo } from './dormerGeometry';
import { mergeThermalBridgeExtraJsonFloorId } from './elementCanvasFloor';
import { createElementNameLookup, createParentElementLookup } from './elementNameRemap';
import { elementBaseElevationMForTb } from './geometry3dMapper';
import { isMvhrTerminalHost } from './mvhrDuctwork';
import { segmentTangentAndOpeningOutwardModelXY } from './openingSegmentOutward';
import { openNoticeLine } from './openNoticeLine';
import { baseForHeightOnWall, getParentOrientation360, heightOnWall, isFanHost, projectLinearChildOntoParentSegment } from './parentOrientation';
import { lineFaceEnvelope, lineFaceOutline, openingInWallFace } from './profileLineFace';
import { OPENING_OVERLAP_TOL_M, openingsOnWall } from './openingsOnWall';
import { deriveFromHostRoof, findHostRoofId, hostSurface, isOpeningWithinWallLine, isPanelFullyOnRoof, roofOver } from './pvHostDerivation';
import { deriveRoofCutout } from './roofCutouts';
import { inwardNormal2DForSlopedRoof } from './roofTopElevationAtPlanM';
import { psiTable37ForCode } from './simplifiedFabricMap';
import { DOOR_HOST_TYPES } from './snapUtils';
import { SLOPE_PITCH_AXIS_EXTRA_JSON_KEY } from './slopePitchAxis';
import { syncThermalBridgeLinearLengthFromCoordinates } from './thermalBridgeLinearGeometry';
import { ModelRulesPending } from './windowOpenArea';
import { deriveTransparentOpeningDerivedValues, followedOpeningPartOf, resolveWindowBaseHeight } from './transparentOpeningDerivedFields';
import { changeWithUndo } from './undoToast';
import { windowRise, withEffectiveStoreyHeights } from './zoneDerivation';
import type { GeometryStoreApi } from '../stores/geometryStore';

type P = { x: number; y: number };
type Model = Readonly<{ elementsById: Record<string, Element>; floors: Floor[]; globalOrientationOffset: number; followedElementsById?: () => Record<string, Element> }>;
/** A corner of an opening on its own surface: metres across it, and metres up it. */
type OnSurface = { across: number; up: number };

const PLACE_STEP_M = 0.1;
const MAX_STEPS = 60;
const SAME_M = 0.01;
const ON_SURFACE_M = 0.05;

/** Values from `from` to `to`, both ends in, about `PLACE_STEP_M` apart; none where `to` is below `from`. */
function stepsBetween(from: number, to: number): number[] {
  if (to < from - 1e-6) return [];
  const n = Math.min(MAX_STEPS, Math.max(1, Math.ceil((to - from) / PLACE_STEP_M)));
  return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
}

/** The plan axes of a surface drawn as a shape: across it, and up it (for a flat one, square to its first edge). */
function planAxes(shape: Element, offset: number): { across: P; up: P } | null {
  const [a, b] = shape.coordinates;
  const pitch = resolveBuildingElementPitch(shape);
  const sloped = pitch !== undefined && pitch > 0 && pitchFacing(pitch) === 'up';
  const inward = sloped ? inwardNormal2DForSlopedRoof({ ...shape, pitch } as BuildingElementOpaque, offset) : null;
  const length = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  if (!inward && !(length > 0)) return null;
  const up = inward ? { x: inward[0], y: inward[1] } : { x: -(b!.y - a!.y) / length, y: (b!.x - a!.x) / length };
  return { across: { x: up.y, y: -up.x }, up };
}

const cosPitch = (element: Element): number => Math.cos(((resolveBuildingElementPitch(element) ?? 0) * Math.PI) / 180);

/** The opening's outline at its true size, from its lowest left corner. */
function outlineOnSurface(opening: Element, offset: number): OnSurface[] | null {
  const { width, height } = opening as { width?: number; height?: number };
  let points: OnSurface[];
  if (opening.coordinates.length === 2) {
    if (!(typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0)) return null;
    points = (lineFaceOutline(opening as never) ?? [{ t: 0, h: 0 }, { t: 1, h: 0 }, { t: 1, h: height }, { t: 0, h: height }])
      .map(({ t, h }) => ({ across: t * width, up: h }));
  } else {
    const axes = planAxes(opening, offset);
    const cos = cosPitch(opening);
    if (!axes || !(cos > 1e-6)) return null;
    points = opening.coordinates.map((q) => ({ across: q.x * axes.across.x + q.y * axes.across.y, up: (q.x * axes.up.x + q.y * axes.up.y) / cos }));
  }
  const left = Math.min(...points.map((q) => q.across));
  const low = Math.min(...points.map((q) => q.up));
  return points.map((q) => ({ across: q.across - left, up: q.up - low }));
}

const spanOf = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) });

type Span = { min: number; max: number };
/** A rectangle on a host: a stretch across it (along a wall) and one up it. */
type Box = { across: Span; up: Span };

/**
 * The clear place on a host nearest `wanted`, for an opening of `size`: at the height it has where one is clear along
 * it, else at the nearest height that has one. `taken`: what is on the host already. `at` gives the opening at a place, or
 * null where the host's own shape does not hold it. Null when there is no clear place.
 */
function clearPlace<T>({ room, size, wanted, taken, at }: {
  room: Box; size: OnSurface; wanted: OnSurface; taken: readonly Box[]; at: (place: OnSurface) => T | null;
}): T | null {
  // Against each thing on the host too, so a gap as wide as the opening is found.
  const places = (axis: keyof Box) => {
    const last = room[axis].max - size[axis];
    return [wanted[axis], ...stepsBetween(room[axis].min, last), ...taken.flatMap((o) => [o[axis].min - size[axis], o[axis].max])]
      .filter((v) => v >= room[axis].min - SAME_M && v <= last + SAME_M)
      .sort((a, b) => Math.abs(a - wanted[axis]) - Math.abs(b - wanted[axis]));
  };
  const apart = (a: Span, from: number, length: number) => Math.min(a.max, from + length) - Math.max(a.min, from) <= OPENING_OVERLAP_TOL_M;
  const across = places('across');
  for (const up of places('up')) {
    const beside = taken.filter((o) => !apart(o.up, up, size.up));
    for (const along of across) {
      if (beside.some((o) => !apart(o.across, along, size.across))) continue;
      const found = at({ across: along, up });
      if (found !== null) return found;
    }
  }
  return null;
}

/** What is on a roof already, in plan: windows (one drawn as a line runs up the slope from it), solar panels, dormers, and what other walls that stand on it enclose. */
function onRoofAlready(roof: BuildingElementOpaque, opening: Element, axes: { across: P; up: P }, model: Model): P[][] {
  const surface = hostSurface(roof, model.elementsById);
  const [ids, names] = [new Set(surface.map((piece) => piece.id)), new Set(surface.map((piece) => piece.name))];
  const elements = Object.values(model.elementsById);
  const floors = withEffectiveStoreyHeights(model.floors, elements);
  return [
    ...elements.flatMap((e): P[][] => {
      if (e.id === opening.id || !((e.coordinates?.length ?? 0) >= 2)) return [];
      if (names.has(getDormerBundleInfo(e)?.host_element_name ?? '')) return e.zoneId === roof.zoneId ? [e.coordinates] : [];
      if (e.type === 'OnSiteGeneration') return e.coordinates.length >= 3 && ids.has(findHostRoofId(e, model.elementsById) ?? '') ? [e.coordinates] : [];
      if (e.type !== 'BuildingElementTransparent' || e.zoneId !== roof.zoneId || !names.has(e.parent_element ?? '')) return [];
      const { height } = e as { height?: number };
      // With a height still to enter, only its line is known.
      if (e.coordinates.length !== 2 || !height) return [e.coordinates];
      const run = height * cosPitch(roof);
      return [[...e.coordinates, ...e.coordinates.map((q) => ({ x: q.x + axes.up.x * run, y: q.y + axes.up.y * run }))]];
    }),
    ...surface.flatMap((piece) => deriveRoofCutout(piece, elements, floors, model.globalOrientationOffset)?.polygons ?? [])
      .map(([ring]) => ring!.map(([x, y]) => ({ x, y }))),
  ];
}

/** The opening on a roof: its own size and shape on the roof's plane, at the clear place nearest the roof's middle. */
function onRoof(outline: OnSurface[], opening: Element, roof: BuildingElementOpaque, model: Model): P[] | null {
  const axes = planAxes(roof, model.globalOrientationOffset);
  if (!axes) return null;
  const cos = cosPitch(roof);
  const inPlan = (points: readonly P[]): Box => ({
    across: spanOf(points.map((q) => q.x * axes.across.x + q.y * axes.across.y)),
    up: spanOf(points.map((q) => q.x * axes.up.x + q.y * axes.up.y)),
  });
  const size = { across: Math.max(...outline.map((q) => q.across)), up: Math.max(...outline.map((q) => q.up)) * cos };
  const room = inPlan(roof.coordinates);
  const surface = hostSurface(roof, model.elementsById);
  return clearPlace({
    room, size,
    wanted: { across: (room.across.min + room.across.max - size.across) / 2, up: (room.up.min + room.up.max - size.up) / 2 },
    taken: onRoofAlready(roof, opening, axes, model).map(inPlan),
    at: (place) => {
      const coordinates = outline.map((q) => {
        const [across, up] = [place.across + q.across, place.up + q.up * cos];
        return { x: roundToFourDecimals(across * axes.across.x + up * axes.up.x), y: roundToFourDecimals(across * axes.across.y + up * axes.up.y) };
      });
      return isPanelFullyOnRoof({ coordinates } as never, surface) && !roofOver({ coordinates }, roof, model.elementsById) ? coordinates : null;
    },
  });
}

/** The opening on a wall, at the clear place nearest the one it has: at the height it has on its wall, else at the nearest that fits. Null when it fits nowhere. */
function onWall(line: Element, wall: Element, model: Model): Partial<Element> | null {
  const projected = projectLinearChildOntoParentSegment(line, wall);
  if (!projected) return null;
  const placed = { ...line, parent_element: wall.name, coordinates: projected.map((q) => ({ ...q, z: wall.coordinates[0]!.z })) } as Element;
  if (!isOpeningWithinWallLine(placed, wall)) return null;
  const sill = heightOnWall(line, model);
  const wallTop = lineFaceEnvelope(wall as never).top;
  const height = (line as { height?: number }).height!;
  // A wall or an opening with a height still to enter: its form asks for it, and only the line is checked.
  if (sill === undefined || !(wallTop > 0) || !(height > 0)) return { coordinates: placed.coordinates };
  const wallFoot = elementBaseElevationMForTb(wall, withEffectiveStoreyHeights(model.floors, Object.values(model.elementsById)));
  const [a, b] = wall.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const [p, q] = placed.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
  const start = (p.x - a.x) * u.x + (p.y - a.y) * u.y;
  return clearPlace({
    room: { across: { min: 0, max: length }, up: { min: 0, max: wallTop } },
    size: { across: Math.hypot(q.x - p.x, q.y - p.y), up: height },
    wanted: { across: start, up: sill },
    taken: openingsOnWall(wall, model.elementsById, model.floors).filter((o) => o.id !== line.id)
      .map((o) => ({ across: { min: o.from, max: o.to }, up: { min: o.bottom, max: o.top } })),
    at: (place) => {
      const by = place.across - start;
      const coordinates = placed.coordinates.map((c) => ({ ...c, x: roundToFourDecimals(c.x + u.x * by), y: roundToFourDecimals(c.y + u.y * by) }));
      const next = { ...placed, coordinates } as Element;
      const base_height = baseForHeightOnWall(next, place.up, model);
      return openingInWallFace(next as never, wall as never, base_height, wallFoot) ? { coordinates, base_height } as Partial<Element> : null;
    },
  });
}

/** The extra_json with no face or slope direction of the host it leaves. */
function withoutHostShape(opening: Element, keys: readonly string[]): Partial<Element> {
  const extra = { ...(opening.extra_json ?? {}) };
  const held = keys.filter((key) => key in extra);
  if (held.length === 0) return {};
  for (const key of held) delete extra[key];
  return { extra_json: Object.keys(extra).length > 0 ? extra : undefined } as Partial<Element>;
}

/**
 * A window or door put on another wall or roof: where it stands there, at the size it has, so its place, its
 * form and its host agree. On a wall it is a line in the wall's face; on a roof, a shape in the roof's plane
 * (the store then gives it the roof's pitch, facing and height). `problem` says why it cannot go there, and
 * the caller then changes nothing.
 */
export function openingOnHost(opening: Element, host: Element, model: Model): { patch: Partial<Element> } | { problem: string } {
  const { width, height } = opening as { width?: number; height?: number };
  const size = typeof width === 'number' && typeof height === 'number' ? ` (${width} m × ${height} m)` : '';
  const noRoom = { problem: `'${host.name}' has no clear space for '${opening.name}'${size}. Make '${opening.name}' smaller, or choose another ${opening.type === 'BuildingElementTransparent' ? 'wall or roof' : 'wall'}.` };
  const line = opening.coordinates?.length === 2;
  if (host.coordinates?.length === 2) {
    if (line) {
      const patch = onWall(opening, host, model);
      const face = (opening.extra_json?.geometry_face as { kind?: unknown } | undefined)?.kind;
      return patch ? { patch: { ...patch, ...(face === 'planar-face-3d' ? withoutHostShape(opening, ['geometry_face']) : {}) } as Partial<Element> } : noRoom;
    }
    const outline = outlineOnSurface(opening, model.globalOrientationOffset);
    if (!outline) return noRoom;
    const w = roundToFourDecimals(Math.max(...outline.map((q) => q.across)));
    const h = roundToFourDecimals(Math.max(...outline.map((q) => q.up)));
    const near = (v: number, to: number) => Math.abs(v - to) <= SAME_M;
    if (outline.length !== 4 || !outline.every((q) => (near(q.across, 0) || near(q.across, w)) && (near(q.up, 0) || near(q.up, h)))) {
      return { problem: `'${opening.name}' is not a rectangle, so it cannot go in '${host.name}'. Draw a new window in the wall.` };
    }
    const [wide, high] = [w, h].map((v) => Math.round(v * 100) / 100) as [number, number];
    const middle = { x: spanMiddle(opening.coordinates.map((q) => q.x)), y: spanMiddle(opening.coordinates.map((q) => q.y)) };
    const upright = {
      ...opening, ...withoutHostShape(opening, ['geometry_face', SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]), width: wide, height: high, pitch: 90,
      coordinates: [-wide / 2, wide / 2].map((by) => ({ x: middle.x + by, y: middle.y, z: opening.coordinates[0]!.z })),
    } as Element;
    const patch = onWall(upright, host, model);
    return patch ? { patch: {
      ...patch, width: wide, height: high, area: Math.round(wide * high * 100) / 100, pitch: 90, _widthUserOverride: false, _heightUserOverride: false,
      ...withoutHostShape(opening, ['geometry_face', SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]),
    } as Partial<Element> } : noRoom;
  }
  const pitch = resolveBuildingElementPitch(host);
  if (!isFanHost(host) || host.type !== 'BuildingElementOpaque' || pitch === undefined) {
    return { problem: `'${host.name}' is not a wall or a roof. Choose a wall or a roof for '${opening.name}'.` };
  }
  const outline = outlineOnSurface(opening, model.globalOrientationOffset);
  const place = outline && onRoof(outline, opening, host, model);
  if (!place) return noRoom;
  const coordinates = place.map((q) => ({ ...q, z: host.coordinates[0]!.z }));
  const { base_height } = deriveFromHostRoof({ coordinates }, host, model.elementsById,
    withEffectiveStoreyHeights(model.floors, Object.values(model.elementsById)), model.globalOrientationOffset);
  return { patch: {
    coordinates,
    pitch,
    // Stated, so the height the window had on its old host's storey is not carried to this one.
    ...(base_height === undefined ? {} : { base_height }),
    ...withoutHostShape(opening, ['geometry_face', SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]),
  } as Partial<Element> };
}

/** Where a window or door stands in plan: a point by its share across and up it, and how far out of its line it is (m). */
type PlanOf = { of: (p: P) => { t: number; u?: number; out: number }; at: (t: number, u: number, out: number) => P };

function planOf(opening: Element, offset: number): PlanOf | null {
  const [a, b] = [opening.coordinates[0]!, opening.coordinates[1]!];
  if (opening.coordinates.length === 2) {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = Math.hypot(dx, dy);
    if (!(length > SAME_M)) return null;
    const { openingOutward: [ox, oy] } = segmentTangentAndOpeningOutwardModelXY(a.x, a.y, b.x, b.y);
    return {
      of: (p) => ({ t: ((p.x - a.x) * dx + (p.y - a.y) * dy) / length ** 2, out: (p.x - a.x) * ox + (p.y - a.y) * oy }),
      at: (t, _u, out) => ({ x: a.x + t * dx + out * ox, y: a.y + t * dy + out * oy }),
    };
  }
  const axes = planAxes(opening, offset);
  if (!axes) return null;
  const [across, up] = [axes.across, axes.up].map((axis) => spanOf(opening.coordinates.map((q) => q.x * axis.x + q.y * axis.y))) as [Span, Span];
  const [wide, deep] = [across.max - across.min, up.max - up.min];
  if (!(wide > SAME_M && deep > SAME_M)) return null;
  return {
    of: (p) => {
      const u = (p.x * axes.up.x + p.y * axes.up.y - up.min) / deep;
      return { t: (p.x * axes.across.x + p.y * axes.across.y - across.min) / wide, u, out: (0.5 - u) * deep };
    },
    at: (t, u, out) => {
      const [along, high] = [across.min + t * wide, up.min + u * deep - out];
      return { x: along * axes.across.x + high * axes.up.x, y: along * axes.across.y + high * axes.up.y };
    },
  };
}

/** The junctions round an opening in a wall, as they are in a roof, and back. */
const JUNCTION_IN_ROOF: Readonly<Record<string, string>> = { E1: 'R1', E2: 'R1', E3: 'R2', E4: 'R3' };
const JUNCTION_IN_WALL: Readonly<Record<string, string>> = { R1: 'E1', R2: 'E3', R3: 'E4' };

/** What is attached to an opening: its vents, shading and MVHR terminals, and the thermal bridges round it. */
function attachedTo(opening: Element, elementsById: Record<string, Element>): Element[] {
  const elements = Object.values(elementsById);
  const parentOf = createParentElementLookup(elements);
  const terminalHost = createElementNameLookup(elements.filter(isMvhrTerminalHost));
  return elements.filter((e) => {
    if (e.type === 'Vents' || e.type === 'WindowShading') return parentOf(e)?.id === opening.id;
    if (e.type === 'MechanicalVentilationTerminal') return !!e.host_element && terminalHost(e.host_element)?.id === opening.id;
    return (e.type === 'ThermalBridgeLinear' || e.type === 'ThermalBridgePoint')
      && (parentOf(e)?.id === opening.id || thermalBridgeSourceHostIds(e, THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS).includes(opening.id));
  });
}

/**
 * A window or door that moves to another host takes with it everything that is derived from its place, and everything
 * attached to it. The one owner, for each way a host changes: the store's `updateElement` and the open fix.
 *
 * `before` is the model before the move; `after` holds the opening in its new place (points, base, pitch). Each height in
 * the opening (its middle, its opening parts, a vent, the ends of a thermal bridge) keeps its share of the way up it, so a
 * typed one stays where it is in the window; one that Vulcan worked out is worked out again. In plan each attached element
 * keeps its share across. Sizes, areas, the frame and a shading object's own dimensions do not depend on the place and
 * stay. `stated`: what the edit itself gives, which wins. Returns the elements that change.
 */
export function takenWithOpening(before: Model, after: Record<string, Element>, id: string, stated: Partial<Element> = {}): Record<string, Element> {
  const [was, now] = [before.elementsById[id], after[id]] as [Element, Element];
  const floors = withEffectiveStoreyHeights(before.floors, Object.values(before.elementsById));
  const [bottomWas, bottomNow] = [was, now].map((e) => resolveWindowBaseHeight(e as BuildingElementTransparent, floors)) as [number, number];
  const [riseWas, riseNow] = [was, now].map((e) => {
    const { height, pitch } = e as { height?: number; pitch?: number };
    return typeof height === 'number' ? height * windowRise(pitch) : NaN;
  }) as [number, number];
  // The same rise, or a height still to enter: each height moves as its foot does.
  const upright = !(Math.abs(riseWas - riseNow) >= 1e-6);
  // In a flat roof an opening has no rise: a height there is read from its place in plan (`u`), else the middle.
  const share = (h: number, u = 0.5) => (riseWas > SAME_M ? (h - bottomWas) / riseWas : u);
  const heightAt = (h: number, u?: number) => (upright ? h + (bottomNow - bottomWas) : roundToFourDecimals(bottomNow + share(h, u) * riseNow));
  /** The height a value goes to: as typed where the move does not change it. */
  const movedHeight = (h: number, u?: number, round = roundToTwoDecimals) => { const to = heightAt(h, u); return to === h ? h : round(to); };
  const same = (a: unknown, b: unknown) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 0.005;
  /** The height Vulcan gives now, for one at the height it gave (`was`); undefined for a height of its own, or where nothing moves it. */
  const follows = (h: number, gave: number | undefined, gives: number | undefined) => (same(h, gave) && !(gives === gave && heightAt(h) === h) ? gives : undefined);
  const changed: Record<string, Element> = {};
  const write = (child: Element, patch: object) => { changed[child.id] = { ...after[child.id]!, ...patch, _v: (after[child.id]!._v ?? 0) + 1 } as Element; };
  // The storey move writes a plot height on a vent or shading that has none.
  const plotHeight = (child: Element) => ((child as { _base_height?: number })._base_height === undefined ? { _base_height: undefined } : {});

  let opening = now;
  if (was.type === 'BuildingElementTransparent' && now.type === 'BuildingElementTransparent') {
    const openingPart = followedOpeningPartOf(now, before.followedElementsById?.()[id]);
    const derived = (window: BuildingElementTransparent) => {
      try {
        return deriveTransparentOpeningDerivedValues(window, {}, { effectiveFloors: floors, openingPart }).midHeight;
      } catch (error) {
        // The converter's rule has not loaded yet: the height keeps its share.
        if (error instanceof ModelRulesPending) return undefined;
        throw error;
      }
    };
    const mid = 'mid_height' in stated && stated.mid_height !== was.mid_height ? now.mid_height
      : was.mid_height === undefined ? derived(now)
        : follows(was.mid_height, derived(was), derived(now)) ?? movedHeight(was.mid_height);
    const parts = was.extra_json?.window_part_list;
    const partsStated = stated.extra_json !== undefined && JSON.stringify(stated.extra_json.window_part_list) !== JSON.stringify(parts);
    const partHeight = (h: unknown, round: (value: number) => number) => (typeof h !== 'number' ? h : same(h, was.mid_height) && mid !== undefined ? mid : movedHeight(h, undefined, round));
    const movedParts = Array.isArray(parts) && !partsStated ? parts.map((part: Record<string, unknown>) => (part && typeof part === 'object' ? {
      ...part,
      ...('mid_height' in part ? { mid_height: partHeight(part.mid_height, roundFloatNoise) } : {}),
      ...('mid_height_air_flow_path' in part ? { mid_height_air_flow_path: partHeight(part.mid_height_air_flow_path, roundToTwoDecimals) } : {}),
    } : part)) : undefined;
    write(now, { ...(mid === undefined ? {} : { mid_height: mid }), ...(movedParts ? { extra_json: { ...now.extra_json, window_part_list: movedParts } } : {}) });
    opening = changed[id]!;
  }

  const [planWas, planNow] = [planOf(was, before.globalOrientationOffset), planOf(now, before.globalOrientationOffset)];
  if (!planWas || !planNow) return changed;
  const [lineWas, lineNow] = [was, now].map((e) => e.coordinates.length === 2);
  const storey = now.coordinates[0]!.z;
  /** Where a point of an attached element goes in plan; `u`: how far up the opening it is. */
  const place = (p: P, u: number, keepsOut = false) => {
    const from = planWas.of(p);
    // Between a wall and a roof, what stands out from the window's line stands down the slope from its middle.
    const { x, y } = keepsOut && lineWas !== lineNow ? planNow.at(from.t, 0.5, from.out)
      : planNow.at(from.t, from.u ?? u, lineWas && lineNow ? from.out : 0);
    return { x: roundToFourDecimals(x), y: roundToFourDecimals(y) };
  };
  const clamped = (u: number) => Math.min(1, Math.max(0, u));

  for (const child of attachedTo(was, before.elementsById)) {
    const points = child.coordinates ?? [];
    if (child.type === 'WindowShading') {
      write(child, { coordinates: points.map((p) => ({ ...place(p, 0.5, true), z: storey })), floorId: now.floorId, ...plotHeight(child) });
    } else if (child.type === 'Vents') {
      const height = child.mid_height_air_flow_path;
      // At the height Vulcan gives a vent in the window, it takes the one Vulcan gives it there now.
      const gave = was.type === 'BuildingElementTransparent' ? ventInWindow(was).mid_height_air_flow_path : undefined;
      const given = same(height, gave);
      write(child, {
        coordinates: points.map((p) => ({ ...place(p, given || typeof height !== 'number' ? 0.5 : clamped(share(height))), z: storey })), floorId: now.floorId, ...plotHeight(child),
        ...(typeof height !== 'number' ? {} : { mid_height_air_flow_path: (given ? follows(height, gave, ventInWindow(opening as BuildingElementTransparent).mid_height_air_flow_path) : undefined) ?? movedHeight(height, points[0] && planWas.of(points[0]).u) }),
      });
    } else {
      // Drawn at its height in metres.
      const coordinates = points.map((p) => ({ ...place(p, clamped(share(p.z))), z: movedHeight(p.z, planWas.of(p).u, roundToFourDecimals) }));
      if (child.type === 'MechanicalVentilationTerminal') {
        write(child, { coordinates, floorId: now.floorId, ...(typeof child.mid_height_air_flow_path === 'number' && coordinates[0] && coordinates[0].z !== points[0]!.z ? { mid_height_air_flow_path: roundToTwoDecimals(coordinates[0].z) } : {}) });
        continue;
      }
      const extra = mergeThermalBridgeExtraJsonFloorId(after[child.id]!, storey);
      const patch: Partial<ThermalBridgeLinear> = { coordinates, floorId: now.floorId, extra_json: extra };
      if (child.type === 'ThermalBridgeLinear') {
        // A length that did not come from the line is the user's own.
        if (child.length === syncThermalBridgeLinearLengthFromCoordinates(child)) patch.length = syncThermalBridgeLinearLengthFromCoordinates({ ...child, coordinates });
        // A lintel is a wall's junction: in a roof it is a window head. One with a ψ of its own stays as the assessor gave it.
        const junction = String(extra.junction_type);
        const other = lineWas === lineNow ? undefined : (lineNow ? JUNCTION_IN_WALL : JUNCTION_IN_ROOF)[junction];
        if (other && child.linear_thermal_transmittance === psiTable37ForCode(junction)) {
          patch.extra_json = { ...extra, junction_type: other };
          patch.linear_thermal_transmittance = psiTable37ForCode(other);
        }
      }
      write(child, patch);
    }
  }
  return changed;
}

/**
 * Puts a window or door on another wall or roof (`openingOnHost`) in one undo step. Returns why it cannot, and
 * then changes nothing. Where its height on the wall had to change to fit, the undo notice says so.
 */
export function moveOpeningToHost(store: GeometryStoreApi, id: string, host: Element): string | null {
  const state = store.getState();
  const opening = state.elementsById[id];
  if (!opening) return null;
  const moved = openingOnHost(opening, host, state);
  if ('problem' in moved) return moved.problem;
  const move = () => store.getState().updateElement(id, { ...moved.patch, parent_element: host.name } as Partial<Element>);
  const next = { ...opening, ...moved.patch, parent_element: host.name } as Element;
  const [was, now] = [heightOnWall(opening, state), heightOnWall(next, state)];
  if (host.coordinates.length === 2 && opening.coordinates.length === 2 && was !== undefined && now !== undefined && Math.abs(was - now) > 0.005) {
    changeWithUndo(store, `${opening.type === 'BuildingElementTransparent' ? 'Sill' : 'Base'} of '${opening.name}' changed from ${was} m to ${now} m to fit '${host.name}'.`, move);
  } else move();
  return null;
}

/**
 * The wall an earlier editor left a roof's window on: its line is on the wall's line and it stands in the wall's face. A
 * rooflight drawn as a line on the roof, where the roof meets a taller wall, is on that line too, but at the roof's surface: none.
 */
function wallLeftOn(window: Element, roof: BuildingElementOpaque, model: Model): Element | undefined {
  const { base_height: sill, height } = window as { base_height?: number; height?: number };
  if (sill === undefined || !((height ?? 0) > 0)) return undefined;
  const elements = Object.values(model.elementsById);
  const floors = withEffectiveStoreyHeights(model.floors, elements);
  const surface = deriveFromHostRoof(window as never, roof, model.elementsById, floors, model.globalOrientationOffset).base_height;
  if (surface !== undefined && Math.abs(sill - surface) <= ON_SURFACE_M && isPanelFullyOnRoof(window as never, hostSurface(roof, model.elementsById))) return undefined;
  return elements.find((wall) => wall.zoneId === window.zoneId && wall.coordinates?.length === 2 && DOOR_HOST_TYPES.has(wall.type)
    && !(wall as { is_external_door?: boolean }).is_external_door
    && isOpeningWithinWallLine(window, wall) && openingInWallFace(window as never, wall as never, sill, elementBaseElevationMForTb(wall, floors)));
}

/**
 * Opening a model: a window an earlier editor moved to a roof from its On row took the roof's name, pitch and facing,
 * but its line stayed on the wall it came from, and its height with it. It takes its place in the roof, as a move puts
 * it there now. Only a window still on such a wall (`wallLeftOn`) moves: any other line in a roof is as the assessor
 * drew it. One with no room in the roof goes back to that wall. A part's own glazing is a line in its slope, with its face
 * (`roofWindowInPlane`), and stays.
 */
export function windowsLeftOffRoofOnOpen(state: Model): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const window of Object.values(state.elementsById)) {
    if (window.type !== 'BuildingElementTransparent' || window.coordinates?.length !== 2 || !window.parent_element) continue;
    if (window.extra_json?.hemie_bundle || window.extra_json?.dormer_bundle || (window.extra_json?.geometry_face as { kind?: unknown } | undefined)?.kind === 'planar-face-3d') continue;
    const roof = Object.values(state.elementsById).find((e) => e.name === window.parent_element && e.zoneId === window.zoneId);
    if (!roof || roof.coordinates?.length === 2 || !isFanHost(roof)) continue;
    const wall = wallLeftOn(window, roof as BuildingElementOpaque, state);
    if (!wall) continue;
    const before = { ...state, elementsById: { ...state.elementsById, ...changed, [window.id]: { ...window, pitch: undefined, orientation360: undefined } as Element } };
    const moved = openingOnHost(window, roof, before);
    // With no room in the roof it stays in the wall it is drawn in, as a move that cannot be made leaves it now.
    const next = ('problem' in moved ? { ...before.elementsById[window.id], parent_element: wall.name }
      : { ...window, ...moved.patch, floorId: roof.floorId ?? window.floorId, orientation360: getParentOrientation360(roof, state.globalOrientationOffset) }) as Element;
    Object.assign(changed, 'problem' in moved ? { [window.id]: next }
      : takenWithOpening(before, { ...before.elementsById, [window.id]: next }, window.id));
    lines.push('problem' in moved
      ? openNoticeLine({ what: window.name, after: `in wall '${wall.name}'`, why: `roof '${roof.name}' has no clear space for it: make it smaller and move it to the roof, or choose another wall or roof` })
      : openNoticeLine({ what: window.name, after: `drawn in roof '${roof.name}'`, why: `an earlier version left it drawn in wall '${wall.name}' when it moved to the roof` }));
  }
  return { lines, changed };
}

function spanMiddle(values: number[]): number {
  const { min, max } = spanOf(values);
  return (min + max) / 2;
}
