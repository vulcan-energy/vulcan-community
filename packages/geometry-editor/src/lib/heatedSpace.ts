// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The heated space of a home with heated roof slopes that no roof part holds: drawn by hand, or left by Detach. The one rule:
// a zone's volume is the space over its lowest floors up to the roof drawn over each point (a cold loft is a ceiling at its
// roof's foot, a flat roof is over the highest floor there, and it ends the space under any slope that starts below it, but a
// ceiling ends where a slope passes under it). A place under a floor that an outside wall parts from the floor of the storey
// between is outdoors from that storey up (`outdoorsAt`). No wall ends the space under a slope: a cold loft behind a wall and a
// heated room are one drawing, so the walls that a heated roof goes on past are listed for the assessor to settle (`past`), as is
// a slope left too low when only its edge was moved to such a wall (`low`), and a slope with no wall up to it at the edge of the home (`open`).
// The home's top is the highest point of that space over floor wider than a slip of the drawing.
// `measureZoneDrawing` reads it for each zone with floors under such a slope; every other zone keeps its storeys' heights. A room
// in the roof, a roof part's or one that Detach left, keeps the space that `roofPartSpaces` gives it. The plan is cut into the pieces that have
// the same floors and the same roof over them, so each volume is exact.

import geometryTolerances from '../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
import type { MultiPolygon, Pair, Polygon, Ring } from 'polygon-clipping';
import { pitchFacing, roundToTwoDecimals } from '../geometry/constants';
import type { BuildingElementOpaque, Element, Floor } from '../geometry/types';
import { calculateDerivedBaseHeight, FLOOR_STACK_TOLERANCE_M } from './elementCanvasFloor';
import { getHemieBundle } from './hemieBundles';
import { interpolateProfileHeight, lineFaceEdgesAtPoint, readProfiledLineFace } from './profileLineFace';
import { roofPartSpaces } from './roofPartSpace';
import { roofTopPlane } from './roofTopElevationAtPlanM';
import { isOrientationPitchAxis } from './slopePitchAxis';
import { getUnheatedPitchedRoofCeilingElevationM } from './unheatedPitchedRoofCeiling';
import {
  authoredWallBase, elementFloorIndex, getCumulativeBaseHeightsByFloorId, getTreatedFloorElements, isFinitePlan, isStoreyHeightWall, isUnheatedRoof, isVerticalLineWall,
  mostCommonByLength, multiPolygonArea, planRing, standsOnSlope, withEffectiveStoreyHeights, withoutRoofRoomFloors, zoneCut, type ZoneCuts,
} from './zoneDerivation';

type Line = readonly [Pair, Pair];
/** A height above ground (m) over the plan: `x * dx + y * dy + at0`. */
type Plane = Readonly<{ dx: number; dy: number; at0: number }>;
type HeatedFloor = Readonly<{ plan: MultiPolygon; level: number; zoneId: string | undefined; base: number; height: number; room?: true }>;
/** A slope or a flat ceiling. `hand`: a heated slope that no roof part holds. `foot`: the height a slope starts at. */
type Cover = Plane & Readonly<{ el: Element; plan: MultiPolygon; slope: boolean; hand: boolean; foot: number }>;
/** A piece of the plan with the floors over one another there, from the lowest. `outdoors`: the height from which it is outdoors, up to the next floor. */
type FloorPiece = Readonly<{ polygon: Polygon; floors: readonly HeatedFloor[]; outdoors?: number }>;
/** One with what ends its space. */
type Piece = FloorPiece & Readonly<{ roof: Plane; cover?: Cover }>;

/** `height`: where the roof falls away past the walls, as past knee walls, its height at them (m above ground), if it is the same at each and they reach it: else it can be a base height typed before the edge was moved. Past an end wall it runs on level. */
export type WallsUnderRoof = Readonly<{ walls: readonly Element[]; height?: number }>;
/** A slope lower than what it should meet: the wall at its foot, or the slope that rises to the same ridge. `by`: how much (m). `base`: the base height that takes it there. */
export type LowSlope = Readonly<{ meets: Element; by: number; base: number }>;

export type HeatedSpace = Readonly<{
  /** The zones with floor under heated slopes drawn by hand, wider than a slip of the drawing: the space over each one's floors (m³), and the names of such slopes that end it. */
  zones: ReadonlyMap<string | undefined, Readonly<{ volume: number; slopes: readonly string[] }>>;
  /** The highest point of the home's heated space (m above ground). */
  top: number;
  /** The walls of each storey to outside or to unheated space that a heated slope drawn by hand goes on past, over a loft or a room: a place that a wall further out closes, and no eave or verge. */
  past: ReadonlyMap<number, WallsUnderRoof>;
  /** The heated slopes drawn by hand that are too low, by id: none that goes on past such a wall. */
  low: ReadonlyMap<string, LowSlope>;
  /** The heated slopes drawn by hand with no wall up to them along an end or a high side, for each such place, and the wall that stops short there, if any: none of `past` or `low`. */
  open: ReadonlyArray<Readonly<{ slope: Element; wall?: Element }>>;
}>;

/** How far apart (m) one point can be on two outlines, each with its corners to the millimetre: two halves of the millimetre's diagonal. */
const TOUCH_M = 0.0015;
/** A drawing's slip: a strip, a floor or a gap no wider than `LEAST_M`, and roof edges no more than `JOIN_M` apart in plan or in height. */
const { outline_tol_m: LEAST_M, roof_edge_join_m: JOIN_M, roof_line_tol_m: ROOF_LINE_TOL_M } = geometryTolerances;
const flatAt = (at0: number): Plane => ({ dx: 0, dy: 0, at0 });
const heightAt = ({ dx, dy, at0 }: Plane, [x, y]: Pair): number => x * dx + y * dy + at0;
/** Whether a flat ceiling is over a floor, or over the foot of a slope: within the storey tolerance it is at it. */
const isAbove = (ceiling: number, at: number): boolean => roundToTwoDecimals(ceiling - at) > FLOOR_STACK_TOLERANCE_M;
const side = ([ax, ay]: Pair, [bx, by]: Pair, [x, y]: Pair): number => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
const pitchOf = (el: Element): number | undefined => (el as { pitch?: number }).pitch;
const isUp = (el: Element): boolean => { const pitch = pitchOf(el); return pitch !== undefined && pitch > 0 && pitchFacing(pitch) === 'up'; };

const COVER_TYPES: ReadonlySet<string> = new Set(['BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementPartyWall']);
/** A drawn slope or flat ceiling: not a window on a roof, which is in its roof's plane, nor a piece that HEM never gets (`run_on`). */
const isCover = (el: Element): boolean => COVER_TYPES.has(el.type) && !el.isPlaceholder && (el.coordinates?.length ?? 0) >= 3 && isFinitePlan(el)
  && (pitchOf(el) === 0 || isUp(el)) && !(el.type === 'BuildingElementTransparent' && el.parent_element) && getHemieBundle(el)?.run_on !== 'loft';

/** A heated roof slope that no roof part or dormer holds. */
export const isHandDrawnSlope = (el: Element): boolean => isCover(el) && isUp(el) && !getHemieBundle(el) && !el.extra_json?.dormer_bundle
  && (el.type === 'BuildingElementTransparent' || (el.type === 'BuildingElementOpaque' && (el as BuildingElementOpaque).is_unheated_pitched_roof === false));

const signedArea = (ring: Ring): number => ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]!; return sum + x * v - u * y; }, 0) / 2;
const edgesOf = (polygon: Polygon): Array<[Pair, Pair]> => polygon.flatMap((ring) => ring.map((p, i): [Pair, Pair] => [p, ring[(i + 1) % ring.length]!]));
/** Whether a piece is wider than `width`: its area is more than that of a strip so wide along half its outline. */
const isWider = (polygon: Polygon, width: number): boolean => multiPolygonArea([polygon]) > (width / 2) * edgesOf(polygon).reduce((sum, [p, q]) => sum + Math.hypot(q[0] - p[0], q[1] - p[1]), 0);
/** Whether a piece is more than a slip of the drawing: wider than `outline_tol_m`, however long. */
const isWide = (polygon: Polygon): boolean => isWider(polygon, LEAST_M);
/** Whether a line parts two outlines that do not overlap or only touch: an edge of one with that one on its inner side and the other on its outer side. */
function apart(a: Ring, b: Ring): boolean {
  const parted = (own: Ring, other: Ring) => {
    const turn = signedArea(own) < 0 ? -1 : 1;
    return own.some((p, i) => {
      const q = own[(i + 1) % own.length]!;
      const touch = TOUCH_M * Math.hypot(q[0] - p[0], q[1] - p[1]);
      return touch > 0 && other.every((r) => turn * side(p, q, r) <= touch) && own.every((r) => turn * side(p, q, r) >= -touch);
    });
  };
  return parted(a, b) || parted(b, a);
}
/** Whether every corner of `a` is in the outline `b`, which has no hole and turns one way only, but for the plan's millimetre. */
function within(a: Polygon, b: Polygon): boolean {
  const [ring, ...holes] = b as [Ring, ...Ring[]];
  if (holes.length) return false;
  const turn = signedArea(ring) < 0 ? -1 : 1;
  return ring.every((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const touch = TOUCH_M * Math.hypot(q[0] - p[0], q[1] - p[1]);
    return [...a[0]!, ...ring].every((r) => turn * side(p, q, r) >= -touch);
  });
}

/**
 * The outlines of a drawing with each edge through every corner that is on it, but for the plan's millimetre: two outlines
 * that meet share the same points, so no thin gap or overlap is left between them in a turned drawing.
 */
function meetingOutlines(rings: readonly Ring[]): (ring: Ring) => Ring {
  const mm = (value: number) => Math.round(value * 1000);
  const known = new Map<string, Pair>();
  const cornerAt = ([x, y]: Pair): Pair => {
    for (const i of [0, -1, 1]) for (const j of [0, -1, 1]) { const at = known.get(`${mm(x) + i},${mm(y) + j}`); if (at) return at; }
    known.set(`${mm(x)},${mm(y)}`, [x, y]);
    return [x, y];
  };
  rings.forEach((ring) => ring.forEach(cornerAt));
  const corners = [...known.values()];
  return (ring) => ring.map(cornerAt).flatMap((a, i, all) => {
    const b = all[(i + 1) % all.length]!;
    if (a === b) return [];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(dx, dy);
    const on = corners.flatMap((corner) => {
      if (corner === a || corner === b || Math.abs(side(a, b, corner)) > TOUCH_M * length) return [];
      const t = ((corner[0] - a[0]) * dx + (corner[1] - a[1]) * dy) / (length * length);
      return t > 0 && t < 1 ? [{ corner, t }] : [];
    });
    return [a, ...on.sort((p, q) => p.t - q.t).map(({ corner }) => corner)];
  });
}

/** The cuts of one derivation, over the floors and roofs whose outlines are `rings`. A piece no wider than the plan's millimetre is rounding, not a piece. */
function cutter(rings: readonly Ring[], cuts: ZoneCuts | undefined) {
  const meeting = meetingOutlines(rings);
  const whole = (plan: MultiPolygon) => plan.filter((polygon) => isWider(polygon, TOUCH_M));
  const each = (plan: MultiPolygon, by: MultiPolygon, cut: (polygon: Polygon, near: MultiPolygon) => MultiPolygon) =>
    plan.flatMap((polygon) => cut(polygon, by.filter((other) => !apart(polygon[0]!, other[0]!))));
  const both = (plan: MultiPolygon, by: MultiPolygon): MultiPolygon => each(plan, by, (polygon, near) => (!near.length ? []
    : near.some((other) => within(polygon, other)) ? [polygon] : whole(zoneCut('intersection', () => [], cuts, polygon, near))));
  const less = (plan: MultiPolygon, by: MultiPolygon): MultiPolygon => each(plan, by, (polygon, near) => (!near.length ? [polygon]
    : near.some((other) => within(polygon, other)) ? [] : whole(zoneCut('difference', () => [polygon], cuts, polygon, ...near))));
  /** The part of `plan` where `a` is higher than `b`; `tie`: where the two are level too. */
  const whereHigher = (plan: MultiPolygon, a: Plane, b: Plane, tie: boolean): MultiPolygon => plan.flatMap((polygon) => {
    const gap: Plane = { dx: a.dx - b.dx, dy: a.dy - b.dy, at0: a.at0 - b.at0 };
    const ring = polygon[0]!;
    const gaps = ring.map((corner) => heightAt(gap, corner));
    if (gaps.every((value) => Math.abs(value) < 1e-6)) return tie ? [polygon] : [];
    if (gaps.every((value) => value > -1e-6)) return [polygon];
    if (gaps.every((value) => value < 1e-6)) return [];
    // The side of the line where the two meet, past the whole of the piece.
    const steep = Math.hypot(gap.dx, gap.dy);
    const [ux, uy] = [gap.dx / steep, gap.dy / steep];
    const [x, y] = [ring[0]![0] - (gaps[0]! / steep) * ux, ring[0]![1] - (gaps[0]! / steep) * uy];
    const size = 2 * ring.reduce((far, [u, v]) => Math.max(far, Math.hypot(u - x, v - y)), 0);
    const corner = (along: number, up: number): Pair => [x - along * uy + up * ux, y + along * ux + up * uy];
    return both([polygon], [[[corner(-size, 0), corner(size, 0), corner(size, size), corner(-size, size)]]]);
  });
  /** An element's outline. One that is not convex can cross itself: a union with itself takes the crossing out. */
  const outline = (drawn: Ring): MultiPolygon => {
    const ring = meeting(drawn);
    return whole(ring.length < 3 || within([ring], [ring]) ? [[ring]] : zoneCut('union', () => [], cuts, [ring]));
  };
  return { both, less, whereHigher, outline };
}
type Cutter = ReturnType<typeof cutter>;

/** The volume (m³) between height `base` and `plane` over a piece, where the plane is higher: each triangle's area by the mean height of its corners. */
function volumeOver(plane: Plane, base: number, polygon: Polygon): number {
  return polygon.reduce((total, ring, index) => {
    const above: Array<readonly [number, number, number]> = [];
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      const [from, to] = [heightAt(plane, p) - base, heightAt(plane, q) - base];
      if (from >= 0) above.push([p[0], p[1], from]);
      if (from * to < 0) { const t = from / (from - to); above.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), 0]); }
    });
    let volume = 0;
    for (let i = 2; i < above.length; i += 1) {
      const [[ax, ay, a], [bx, by, b], [cx, cy, c]] = [above[0]!, above[i - 1]!, above[i]!];
      volume += (((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2) * ((a + b + c) / 3);
    }
    return total + (index ? -1 : 1) * volume * Math.sign(signedArea(ring));
  }, 0);
}

function nearestOn([x, y]: Pair, [[ax, ay], [bx, by]]: Line): Pair {
  const [dx, dy] = [bx - ax, by - ay];
  const size = dx * dx + dy * dy;
  const t = size ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / size)) : 0;
  return [ax + t * dx, ay + t * dy];
}
const distanceToLine = (at: Pair, a: Pair, b: Pair): number => { const [x, y] = nearestOn(at, [a, b]); return Math.hypot(at[0] - x, at[1] - y); };
const holds = (ring: Ring, [x, y]: Pair): boolean => ring.reduce((odd, [ax, ay], i) => {
  const [bx, by] = ring[(i + 1) % ring.length]!;
  return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !odd : odd;
}, false);

const isIn = ([ring, ...holes]: Polygon, point: Pair): boolean => holds(ring!, point) && !holes.some((hole) => holds(hole, point));

/**
 * The level (m above ground) of each heated floor but a room in the roof's, with the walls that are its own: the one owner of
 * a floor's level. Each wall is that of the floor of its storey that is nearest to it (of each, where two are as near). A floor
 * is at the base typed for its storey, else at the base of most of its walls by length, else where its storey starts: at the
 * top of the storey below (`calculateDerivedBaseHeight`), or with no storey below drawn, at the foot of the slopes over it. A
 * dormer's wall, or another that stands on a slope (`standsOnSlope`), says nothing of a floor.
 */
export function floorLevels(elements: Element[], floors: Floor[], offset?: number, cuts?: ZoneCuts): Array<{ el: Element; level: number; ring: Ring; walls: Element[]; base: number }> {
  const onSlope = standsOnSlope(elements, offset);
  const standing = elements.filter((el) => !isVerticalLineWall(el) || !onSlope(el));
  const drawn = getTreatedFloorElements(withoutRoofRoomFloors(elements, cuts), cuts).flatMap((el) => {
    const level = elementFloorIndex(el);
    return level === null || !isFinitePlan(el) ? [] : [{ el, level, ring: planRing(el), walls: [] as Element[] }];
  });
  for (const wall of elements) {
    if (!isVerticalLineWall(wall) || !isFinitePlan(wall)) continue;
    const [a, b] = planRing(wall) as [Pair, Pair];
    const middle: Pair = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const near = drawn.filter(({ level }) => level === elementFloorIndex(wall)).map((floor) => ({
      floor, away: holds(floor.ring, middle) ? 0 : Math.round(1000 * Math.min(...floor.ring.map((p, i) => distanceToLine(middle, p, floor.ring[(i + 1) % floor.ring.length]!)))),
    }));
    const least = Math.min(...near.map(({ away }) => away));
    for (const { floor, away } of near) if (away === least) floor.walls.push(wall);
  }
  const stack = withEffectiveStoreyHeights(floors, standing);
  const bases = getCumulativeBaseHeightsByFloorId(floors, standing);
  const storeyStart = (level: number, ring: Ring): number => {
    const storey = stack.find((floor) => floor.zIndex === level);
    const feet = storey && bases.get(storey.id) !== null ? [] : elements.flatMap((el) => (isCover(el) && isUp(el) && planRing(el).some((corner) => holds(ring, corner)) ? authoredWallBase(el) ?? [] : []));
    return feet.length ? Math.min(...feet) : calculateDerivedBaseHeight(level, stack);
  };
  return drawn.map((floor) => {
    const typed = floors.find(({ zIndex, baseHeightUserOverride, baseHeight }) => zIndex === floor.level && baseHeightUserOverride === true && Number.isFinite(baseHeight))?.baseHeight;
    return { ...floor, base: typed ?? mostOf(floor.walls.filter((wall) => !onSlope(wall)), authoredWallBase) ?? storeyStart(floor.level, floor.ring) };
  });
}

/** The value of most of the walls, by length; none where no wall has one. */
function mostOf(walls: Element[], of: (wall: Element) => number | undefined): number | undefined {
  const values = walls.flatMap((wall) => {
    const [value, [a, b]] = [of(wall), wall.coordinates];
    return value === undefined || !Number.isFinite(value) ? [] : [{ value, length: Math.hypot(b!.x - a!.x, b!.y - a!.y) }];
  });
  return values.length ? mostCommonByLength(values) : undefined;
}

/**
 * The home's heated floors, the floor of each room in the roof included. With no roof over a floor, the space is as high as
 * most of its walls, or as its storey where it has none.
 */
function heatedFloors(elements: Element[], floors: Floor[], offset: number | undefined, { outline }: Cutter, cuts?: ZoneCuts): HeatedFloor[] {
  const stack = withEffectiveStoreyHeights(floors, elements);
  const storeyHeight = (level: number) => stack.find((floor) => floor.zIndex === level)?.height;
  return [
    ...floorLevels(elements, floors, offset, cuts).map(({ el, level, ring, walls, base }): HeatedFloor => ({
      plan: outline(ring), level, zoneId: el.zoneId, base,
      height: mostOf(walls.filter(isStoreyHeightWall), (wall) => (wall as { height?: number }).height) ?? storeyHeight(level) ?? 0,
    })),
    ...roofPartSpaces(elements).filter(({ use }) => use === 'room').flatMap(({ plan, level, zoneId, floor, top }) => plan.map((ring): HeatedFloor => (
      { plan: outline(ring.map(({ x, y }): Pair => [x, y])), level, zoneId, base: floor, height: top - floor, room: true }))),
  ];
}

function roofCovers(elements: Element[], floors: Floor[], offset: number | undefined, { outline }: Cutter, cuts?: ZoneCuts): Cover[] {
  const stack = withEffectiveStoreyHeights(floors, elements);
  const walkedOn = new Set(getTreatedFloorElements(elements, cuts));
  return elements.flatMap((el): Cover[] => {
    if (!isCover(el) || walkedOn.has(el)) return [];
    const cover = { el, plan: outline(planRing(el)), hand: isHandDrawnSlope(el) };
    const flat = (at: number | undefined): Cover[] => (at === undefined ? [] : [{ ...cover, ...flatAt(at), slope: false, foot: at }]);
    const needsTurn = isOrientationPitchAxis(el) && offset === undefined;
    const sloped = (): (Plane & { foot: number }) | null => {
      const plane = roofTopPlane(el as BuildingElementOpaque, stack, offset);
      if (!plane) return null;
      const rise = Math.tan((plane.pitch * Math.PI) / 180);
      const [dx, dy] = [plane.up.x * rise, plane.up.y * rise];
      return { dx, dy, at0: plane.base - plane.foot.x * dx - plane.foot.y * dy, foot: plane.base };
    };
    if (isUnheatedRoof(el)) return flat(getUnheatedPitchedRoofCeilingElevationM(el as BuildingElementOpaque, elements, stack).value);
    if (pitchOf(el) === 0) return flat(authoredWallBase(el));
    if (needsTurn) throw new Error(`The slope '${el.name}' needs the drawing's turn from north.`);
    const plane = sloped();
    return plane ? [{ ...cover, ...plane, slope: true }] : [];
  });
}

/** The plan in pieces, each with the floors over one another there, from the lowest. */
function floorPieces(floors: readonly HeatedFloor[], { both, less }: Cutter): FloorPiece[] {
  return floors.reduce<Array<{ polygon: Polygon; floors: HeatedFloor[] }>>((pieces, floor) => {
    let left = floor.plan;
    const next = pieces.flatMap((piece) => {
      const shared = both([piece.polygon], floor.plan);
      if (!shared.length) return [piece];
      left = less(left, [piece.polygon]);
      return [...shared.map((polygon) => ({ polygon, floors: [...piece.floors, floor] })), ...less([piece.polygon], floor.plan).map((polygon) => ({ ...piece, polygon }))];
    });
    return [...next, ...left.map((polygon) => ({ polygon, floors: [floor] }))];
  }, []).map((piece) => ({ ...piece, floors: piece.floors.sort((a, b) => a.base - b.base || a.level - b.level) }));
}

/**
 * A piece cut by the roof over it: the lowest flat ceiling over its highest floor that no lantern is on (a slope within its
 * outline that starts at it or higher), then the highest slope, then no roof. An outside flat roof over a slope is a dormer's. A ceiling is under the roof, so it ends where
 * every slope there is lower.
 */
function underRoofs(piece: FloorPiece, covers: readonly Cover[], { both, less, whereHigher }: Cutter): Piece[] {
  const { polygon, floors } = piece;
  const highest = floors[floors.length - 1]!;
  const over = covers.flatMap((cover) => {
    const shared = both([polygon], cover.plan);
    return shared.some((part) => part[0]!.some((corner) => (cover.slope ? roundToTwoDecimals(heightAt(cover, corner)) > roundToTwoDecimals(floors[0]!.base) : isAbove(cover.foot, highest.base)))) ? [cover] : [];
  });
  const slopes = over.filter(({ slope }) => slope);
  const pieces: Piece[] = [];
  let left: MultiPolygon = [polygon];
  const take = (plan: MultiPolygon, cover: Cover) => pieces.push(...plan.map((part): Piece => ({ ...piece, polygon: part, roof: cover, cover })));
  for (const flat of over.filter(({ slope }) => !slope).sort((a, b) => a.foot - b.foot)) {
    const lanterns = slopes.filter(({ foot, plan }) => !isAbove(flat.foot, foot) && !less(plan, flat.plan).some(isWide));
    let under = lanterns.reduce((plan, { plan: lantern }) => less(plan, lantern), both(left, flat.plan));
    if (flat.el.type !== 'BuildingElementOpaque') {
      const higher = slopes.reduce((plan, slope) => less(plan, whereHigher(both(plan, slope.plan), slope, flat, true)), under);
      under = less(under, slopes.flatMap((slope) => both(higher, slope.plan)));
    }
    take(under, flat);
    left = less(left, under);
  }
  slopes.forEach((slope, i) => take(slopes.reduce((plan, other, j) => (i === j ? plan : less(plan, whereHigher(both(plan, other.plan), other, slope, j < i))), both(left, slope.plan)), slope));
  const open = slopes.reduce((plan, { plan: slope }) => less(plan, slope), left);
  return [...pieces, ...open.map((part): Piece => ({ ...piece, polygon: part, roof: flatAt(highest.base + highest.height) }))];
}

/**
 * The pieces on each side of a line, just past a slip of the drawing from it (`LEAST_M`), for each stretch of the line along
 * which they are the same: the stretch's middle and length, the way from the line to the first of the two, and a point in each.
 */
function besideLine<T extends FloorPiece>([a, b]: Line, pieces: readonly T[]): Array<{ at: Pair; length: number; out: Pair; sides: [T | undefined, T | undefined]; points: [Pair, Pair] }> {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(length > LEAST_M)) return [];
  const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const off = LEAST_M + TOUCH_M;
  const place = ([x, y]: Pair) => ({ t: (x - a[0]) * ux + (y - a[1]) * uy, n: (y - a[1]) * ux - (x - a[0]) * uy });
  const near = pieces.filter(({ polygon: [ring] }) => {
    const places = ring!.map(place);
    return places.some(({ t }) => t > 0) && places.some(({ t }) => t < length) && places.some(({ n }) => n > -off) && places.some(({ n }) => n < off);
  });
  const cuts = near.flatMap(({ polygon }) => edgesOf(polygon).flatMap((edge) => {
    const [p, q] = edge.map(place) as [ReturnType<typeof place>, ReturnType<typeof place>];
    return [off, -off].flatMap((n) => ((p.n > n) !== (q.n > n) ? [p.t + ((n - p.n) / (q.n - p.n)) * (q.t - p.t)] : []));
  })).filter((t) => t > 0 && t < length).sort((p, q) => p - q);
  return [0, ...cuts].flatMap((from, i) => {
    const to = cuts[i] ?? length;
    if (!(to - from > TOUCH_M)) return [];
    const at: Pair = [a[0] + ((from + to) / 2) * ux, a[1] + ((from + to) / 2) * uy];
    const points = [1, -1].map((way): Pair => [at[0] - way * off * uy, at[1] + way * off * ux]) as [Pair, Pair];
    const [one, two] = points.map((point) => near.find(({ polygon }) => isIn(polygon, point)));
    return [{ at, length: to - from, out: [-uy, ux] as Pair, sides: [one, two] as [T | undefined, T | undefined], points }];
  });
}
const lineOf = (wall: Element): Line => planRing(wall) as [Pair, Pair];
const floorOf = (piece: FloorPiece | undefined, level: number): HeatedFloor | undefined => piece?.floors.find((floor) => floor.level === level);

/**
 * The pieces, with the height from which each is outdoors: a balcony, under a floor, that an outside wall of the storey between
 * parts from that storey's floor. A hall open to the storey over it has no such wall.
 */
function outdoorsAt(pieces: readonly FloorPiece[], walls: readonly Element[]): FloorPiece[] {
  const skips = (piece: FloorPiece | undefined, base: number) => !!piece && piece.floors.some((floor, i) => floor.base < base && (piece.floors[i + 1]?.base ?? -Infinity) > base);
  if (!pieces.some((piece) => pieces.some(({ floors }) => floors.some(({ base }) => skips(piece, base))))) return [...pieces];
  const outdoors = new Map<FloorPiece, number>();
  for (const wall of walls) {
    const level = elementFloorIndex(wall)!;
    for (const { length, sides } of besideLine(lineOf(wall), pieces)) for (const [piece, other] of [sides, [...sides].reverse()]) {
      const floor = floorOf(other, level);
      if (piece && floor && length > LEAST_M && !floorOf(piece, level) && skips(piece, floor.base)) outdoors.set(piece, Math.min(floor.base, outdoors.get(piece) ?? Infinity));
    }
  }
  return pieces.map((piece) => (outdoors.has(piece) ? { ...piece, outdoors: outdoors.get(piece) } : piece));
}

/** The deepest eave (m) that a home has. */
const DEEPEST_EAVE_M = 0.85;
/** Whether a slope falls the way `out`, more than it does across it. */
const fallsTo = ({ dx, dy }: Plane, [x, y]: Pair): boolean => -(dx * x + dy * y) > Math.abs(dx * y - dy * x);
const meanOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** How far over its foot (m) a wall's bottom edge is at a point on it: a cheek's follows the slope it stands on. */
function bottomAt(wall: Element, [x, y]: Pair): number {
  const [a, b] = lineOf(wall);
  return interpolateProfileHeight(readProfiledLineFace(wall.extra_json)?.bottom_profile ?? [], Math.hypot(x - a[0], y - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1]));
}

/** Whether slope `to` starts where `from` ends at a point, going the way `[x, y]`, at the same height: one roof, as at a hip or a change of pitch. */
function runsOnto(from: Cover, to: Cover, at: Pair, [x, y]: Pair): boolean {
  const off = LEAST_M + TOUCH_M;
  const [before, after]: [Pair, Pair] = [[at[0] - off * x, at[1] - off * y], [at[0] + off * x, at[1] + off * y]];
  return isOver(to, after) && !isOver(to, before) && Math.abs(heightAt(from, at) - heightAt(to, at)) <= Math.max(JOIN_M, LEAST_M * Math.hypot(from.dx - to.dx, from.dy - to.dy));
}
const isOver = ({ plan }: Cover, point: Pair): boolean => plan.some((polygon) => isIn(polygon, point));

/** How far (m) along the way `[x, y]` from a point a line crosses, if it does; `spare`: how far past its ends it still does. */
function crossingAt([[ax, ay], [bx, by]]: Line, from: Pair, [x, y]: Pair, spare: number): number | undefined {
  const across = ([u, v]: Pair) => (v - from[1]) * x - (u - from[0]) * y;
  const [a, b] = [across([ax, ay]), across([bx, by])];
  if (Math.abs(a - b) <= spare || Math.min(a, b) > spare || Math.max(a, b) < -spare) return undefined;
  const t = Math.max(0, Math.min(1, a / (a - b)));
  return (ax + t * (bx - ax) - from[0]) * x + (ay + t * (by - ay) - from[1]) * y;
}

/**
 * Whether a wall further out closes the place behind a wall: straight out from `at`, under the same heated roof (`roof`, and each
 * slope it runs onto), or at its edge. An eave or a verge ends with no such wall. `reach`: the wall counts only where its top
 * comes up to the slope, somewhere along it. A full-width extension has no wall there: its roof (`covers`), level with the slope's
 * edge, closes a place too deep to be an eave.
 */
function isClosed(roof: Cover, at: Pair, way: Pair, covers: readonly Cover[], outer: readonly Element[], reach: boolean): boolean {
  const seen: Cover[] = [];
  let from = LEAST_M + TOUCH_M;
  for (let slope: Cover | undefined = roof; slope;) {
    const under: Cover = slope;
    seen.push(under);
    const edge = Math.min(...under.plan.flatMap(edgesOf).flatMap((line) => crossingAt(line, at, way, 0) ?? []).filter((t) => t > from));
    if (!(edge < Infinity)) return false;
    if (outer.some((wall) => {
      const t = crossingAt(lineOf(wall), at, way, LEAST_M);
      if (t === undefined || t <= from || t > edge + ROOF_LINE_TOL_M + TOUCH_M) return false;
      const top = (authoredWallBase(wall) ?? Infinity) + ((wall as { height?: number }).height ?? Infinity);
      return !reach || top >= Math.max(under.foot, Math.min(...lineOf(wall).map((end) => heightAt(under, end)))) - ROOF_LINE_TOL_M - TOUCH_M;
    })) return true;
    const end: Pair = [at[0] + edge * way[0], at[1] + edge * way[1]];
    slope = covers.find((next) => next.hand && !seen.includes(next) && runsOnto(under, next, end, way));
    const past: Pair = [end[0] + (LEAST_M + TOUCH_M) * way[0], end[1] + (LEAST_M + TOUCH_M) * way[1]];
    if (!slope && edge > DEEPEST_EAVE_M && covers.some((roof) => !seen.includes(roof) && isOver(roof, past) && Math.abs(heightAt(roof, end) - heightAt(under, end)) <= ROOF_LINE_TOL_M)) return true;
    from = edge;
  }
  return false;
}

/**
 * The walls to outside or to unheated space, by storey, that a heated roof drawn by hand goes on past, over a loft or a room: a
 * place with no floor at the wall's foot or over it that a wall further out closes (`isClosed`). The plan alone does not tell a loft
 * from an eave over a bay as deep as the eave: both have a wall at the roof's edge, and can have a roof of their own. So where another
 * roof is over the place and the slope rests on the wall, the outer wall closes the place only if it comes up to the slope.
 * `slopes`: each such slope.
 */
function wallsUnderRoof(pieces: readonly Piece[], covers: readonly Cover[], walls: readonly Element[], outer: readonly Element[]): { past: Map<number, WallsUnderRoof>; slopes: Set<Element> } {
  const found = new Map<number, { walls: Element[]; heights: number[] }>();
  const slopes = new Set<Element>();
  const hand = covers.filter((cover) => cover.hand);
  const corners = [...outer, ...hand.map(({ el }) => el)].flatMap(planRing);
  for (const wall of walls) {
    const level = elementFloorIndex(wall)!;
    const foot = authoredWallBase(wall) ?? -Infinity;
    const top = foot + ((wall as { height?: number }).height ?? Infinity);
    const goesOn = { level: 0, down: 0 };
    const under = new Set<Element>();
    const heights: number[] = [];
    for (const { at: middle, length: whole, out, sides, points } of besideLine(lineOf(wall), pieces)) for (const [past, room, inside, sign] of [[...sides, points[1], 1], [sides[1], sides[0], points[0], -1]] as const) {
      const over = room?.cover;
      if (!past || !over || !(over.hand || (over.el.type === 'BuildingElementOpaque' && !over.slope && !isUnheatedRoof(over.el)))
        || past.floors.some((floor) => floor.base > foot + JOIN_M || (floor.level === level && !isAbove(foot, floor.base)))) continue;
      const way: Pair = [sign * out[0], sign * out[1]];
      // The stretch in parts, each with the same walls and slopes straight out from it.
      const along = ([x, y]: Pair) => (x - middle[0]) * out[1] - (y - middle[1]) * out[0];
      const cuts = [-whole / 2, ...corners.map(along).filter((t) => Math.abs(t) < whole / 2).sort((a, b) => a - b), whole / 2];
      for (const [i, to] of cuts.entries()) {
        const [centre, length] = i ? [(cuts[i - 1]! + to) / 2, to - cuts[i - 1]!] : [0, 0];
        if (length <= TOUCH_M) continue;
        const at: Pair = [middle[0] + centre * out[1], middle[1] - centre * out[0]];
        const beside: Pair = [inside[0] + at[0] - middle[0], inside[1] + at[1] - middle[1]];
        const beyond: Pair = [2 * at[0] - beside[0], 2 * at[1] - beside[1]];
        // The slope that goes on: over both sides, also under a dormer's roof, or the next one down from the room's (a mansard). One that starts
        // at the wall and runs level with the room's is a roof that was ended at the wall, as a side extension's is.
        const roof = hand.find((cover) => {
          if (!isOver(cover, beyond) || heightAt(cover, at) <= foot + bottomAt(wall, at) + JOIN_M) return false;
          const falls = fallsTo(cover, way);
          const rests = !falls || !!wall.extra_json?.geometry_face || Math.abs(top - heightAt(cover, at)) <= ROOF_LINE_TOL_M;
          return (isOver(cover, beside) ? heightAt(cover, at) <= heightAt(over, at) : over.hand && falls && runsOnto(over, cover, at, way))
            && isClosed(cover, at, way, covers, outer, rests && past.cover !== cover);
        });
        if (!roof) continue;
        const falls = fallsTo(roof, way);
        goesOn[falls ? 'down' : 'level'] += length;
        if (falls) heights.push(top >= heightAt(roof, at) - LEAST_M ? heightAt(roof, at) : Infinity);
        under.add(roof.el);
        if (over.hand) under.add(over.el);
      }
    }
    if (goesOn.level + goesOn.down <= LEAST_M) continue;
    under.forEach((el) => slopes.add(el));
    const storey = found.get(level) ?? { walls: [], heights: [] };
    found.set(level, { walls: [...storey.walls, wall], heights: goesOn.down > goesOn.level ? [...storey.heights, ...heights] : storey.heights });
  }
  return { slopes, past: new Map([...found].map(([level, { walls: under, heights }]) => [level, {
    walls: under, ...(heights.length && Math.max(...heights) < Infinity && Math.max(...heights) - Math.min(...heights) <= JOIN_M ? { height: roundToTwoDecimals(meanOf(heights)) } : {}),
  }])) };
}

/**
 * The heated slopes drawn by hand that are too low, but for those of `except`: one that starts below the top of the wall at its
 * foot, or whose top edge is below the slope that rises to it from the other side (a ridge) with no wall between. Its edge was
 * moved and its base height was not. A slope whose top edge is below the foot of the next is a roof of its own, as a lean-to's.
 * Of two such places, the one that raises it least; the wall, where they are level.
 */
function lowSlopes(pieces: readonly Piece[], covers: readonly Cover[], walls: readonly Element[], lines: readonly Line[], except: ReadonlySet<Element>): Map<string, LowSlope> {
  const low = new Map<string, LowSlope>();
  const add = ({ el, foot }: Cover, meets: Element, by: number) => {
    if (by > LEAST_M && !except.has(el) && by < (low.get(el.id)?.by ?? Infinity) - JOIN_M) low.set(el.id, { meets, by: roundToTwoDecimals(by), base: roundToTwoDecimals(foot + by) });
  };
  for (const wall of walls) {
    const [level, base, height] = [elementFloorIndex(wall)!, authoredWallBase(wall), (wall as { height?: number }).height];
    if (base === undefined || !Number.isFinite(height) || wall.extra_json?.geometry_face) continue;
    for (const { at, length, out, sides } of besideLine(lineOf(wall), pieces)) for (const [past, room, way] of [[...sides, 1], [sides[1], sides[0], -1]] as const) {
      const slope = room?.cover;
      if (length > LEAST_M && slope?.hand && past?.cover !== slope && floorOf(room, level) && !floorOf(past, level) && fallsTo(slope, [way * out[0], way * out[1]])
        && base <= heightAt(slope, at) + JOIN_M) add(slope, wall, base + height! - heightAt(slope, at));
    }
  }
  for (const slope of covers.filter(({ hand }) => hand)) for (const edge of slope.plan.flatMap(edgesOf)) {
    for (const { at, length, out, sides } of besideLine(edge, pieces)) for (const [other, own, way] of [[...sides, 1], [sides[1], sides[0], -1]] as const) {
      if (length > LEAST_M && own?.cover === slope && other?.cover?.hand && other.cover !== slope && fallsTo(slope, [-way * out[0], -way * out[1]]) && fallsTo(other.cover, [way * out[0], way * out[1]])
        && !lines.some(([a, b]) => distanceToLine(at, a, b) <= LEAST_M)) add(slope, other.cover.el, heightAt(other.cover, at) - heightAt(slope, at));
    }
  }
  return low;
}

/** The least open end (m2) worth a word: the end of an eaves space 1.2 m high behind a partition is 0.7 m2. */
const LEAST_OPEN_END_M2 = 1;
/**
 * Where the space under a heated slope drawn by hand, but for those of `except`, is open at the edge of the home: along an end or a high
 * side, the walls and glazing drawn there (`lines`) stop short of the slope by more than a line's slip on average. Not where the gaps
 * over the whole of one wall come to no more than the limit: a gable drawn as a plain wall of its mean height closes it. The step between two heated parts of the home is not read.
 */
function openEnds(pieces: readonly Piece[], lines: readonly Element[], except: ReadonlySet<Element>): Array<{ slope: Element; wall?: Element }> {
  const ends = pieces.flatMap(({ polygon, cover, floors }) => (!cover?.hand || except.has(cover.el) || !isWide(polygon) ? []
    : edgesOf(polygon).flatMap((edge) => besideLine(edge, pieces)).flatMap(({ at, length, out, sides: [one, two] }) => {
      const way = one ? -1 : 1;
      if ((one && two) || fallsTo(cover, [way * out[0], way * out[1]])) return [];
      const highest = (point: Pair) => lines.filter((line) => distanceToLine(point, ...lineOf(line)) <= ROOF_LINE_TOL_M + TOUCH_M).reduce<{ wall?: Element; top: number }>((best, wall) => {
        const top = (authoredWallBase(wall) ?? Infinity) + lineFaceEdgesAtPoint(wall, { x: point[0], y: point[1] }).top;
        return top >= best.top ? { wall, top } : best;
      }, { top: floors[floors.length - 1]!.base });
      const parts = Math.ceil(length / LEAST_M);
      const gap = meanOf(Array.from({ length: parts }, (_, i) => {
        const along = ((i + 0.5) / parts - 0.5) * length;
        const point: Pair = [at[0] + along * out[1], at[1] - along * out[0]];
        return heightAt(cover, point) - highest(point).top;
      }));
      return [{ slope: cover.el, wall: highest(at).wall, gap, area: gap * length }];
    })));
  const under = (wall?: Element) => ends.reduce((sum, end) => sum + (end.wall === wall ? end.area : 0), 0);
  return ends.filter(({ gap, area, wall }) => gap > ROOF_LINE_TOL_M && area > LEAST_OPEN_END_M2 && (!wall || under(wall) > LEAST_OPEN_END_M2));
}

/** A wall to outside or to unheated space: not a wall to another heated space, nor a party wall. */
const isOutsideWall = (el: Element): boolean => isVerticalLineWall(el) && isFinitePlan(el) && (el.type === 'BuildingElementOpaque' || el.type === 'BuildingElementAdjacentUnconditionedSpace_Simple');

let last: { elements: Element[]; storeys: Floor[]; offset: number | undefined; space: HeatedSpace; failed: boolean } | undefined;
const sameItems = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * The heated space of a home with heated slopes drawn by hand; null for a home with none. `offset`: the drawing's turn from
 * north. The last answer is kept: the zones, the ventilation height and the checks ask for the same drawing after each edit.
 */
export function heatedSpace(elements: Element[], storeys: Floor[], offset?: number, cuts?: ZoneCuts): HeatedSpace | null {
  if (!elements.some(isHandDrawnSlope)) return null;
  if (!last || last.offset !== offset || !sameItems(last.elements, elements) || !sameItems(last.storeys, storeys)) {
    const own: ZoneCuts = { failed: false };
    const space = measureSpace(elements, storeys, offset, own);
    last = { elements: [...elements], storeys: [...storeys], offset, space, failed: own.failed };
  }
  if (cuts && last.failed) cuts.failed = true;
  return last.space;
}

function measureSpace(elements: Element[], storeys: Floor[], offset: number | undefined, cuts: ZoneCuts): HeatedSpace {
  const rooms = roofPartSpaces(elements).filter(({ use }) => use === 'room');
  const roomPlans = rooms.flatMap(({ plan }) => plan.map((ring) => ring.map(({ x, y }): Pair => [x, y])));
  const cut = cutter([...elements.filter((el) => (el.type === 'BuildingElementGround' || COVER_TYPES.has(el.type)) && (el.coordinates?.length ?? 0) >= 3 && isFinitePlan(el)).map(planRing), ...roomPlans], cuts);
  const floors = heatedFloors(elements, storeys, offset, cut, cuts);
  const covers = roofCovers(elements, storeys, offset, cut, cuts);
  // A room in the roof holds the space that its own slopes give (`roofPartSpaces`), and ends the space under it.
  const walls = elements.filter((el) => isOutsideWall(el) && elementFloorIndex(el) !== null);
  const onFloors = outdoorsAt(floorPieces(floors, cut), walls).map(({ floors: over, ...piece }) => {
    const at = over.findIndex(({ room }) => room);
    return { ...piece, floors: at < 0 ? over : over.slice(0, at), room: over[at] };
  });
  // The zones with a floor under a slope drawn by hand: that of the highest floor under it.
  const under = new Set<string | undefined>();
  for (const { polygon, floors: over, room } of onFloors) if (!room) for (const slope of covers.filter(({ hand }) => hand)) for (const shared of cut.both([polygon], slope.plan)) {
    const highest = over.filter(({ base }) => shared[0]!.some((corner) => heightAt(slope, corner) > base)).pop();
    if (highest && isWide(shared)) under.add(highest.zoneId);
  }
  const pieces = onFloors.flatMap(({ room, ...piece }): Piece[] => (!room ? underRoofs(piece, covers, cut)
    : piece.floors.length ? [{ ...piece, roof: flatAt(room.base) }] : []));
  const zones = new Map<string | undefined, { volume: number; slopes: Set<string> }>();
  let top = -Infinity;
  const tops: Array<{ polygon: Polygon; roof: Plane; to: number }> = [];
  const zoneOf = (id: string | undefined) => {
    const zone = zones.get(id) ?? { volume: 0, slopes: new Set<string>() };
    zones.set(id, zone);
    return zone;
  };
  for (const room of rooms) {
    zoneOf(room.zoneId).volume += room.volume;
    top = Math.max(top, room.top);
  }
  for (const { polygon, floors: over, roof, cover, outdoors } of pieces) {
    const highest = Math.max(...polygon[0]!.map((corner) => heightAt(roof, corner)));
    over.forEach(({ zoneId, base }, i) => {
      const next = over[i + 1];
      const zone = zoneOf(zoneId);
      // The space over a floor ends at the next floor over it, where it is outdoors, or at the roof.
      const end = Math.min(next?.base ?? Infinity, outdoors !== undefined && outdoors > base ? outdoors : Infinity);
      zone.volume += volumeOver(roof, base, polygon) - (end < Infinity ? volumeOver(roof, end, polygon) : 0);
      if (highest > base) tops.push({ polygon, roof, to: Math.min(end, highest) });
      // The floor that the slope is the roof of: the highest under it.
      if (cover?.hand && end === Infinity && base < highest && !(next && next.base < highest)) zone.slopes.add(cover.el.name);
    });
  }
  // A higher piece raises the top where more than a slip of the drawing is over it: not a gap at the edge of a ceiling or of a roof.
  for (const { polygon, roof, to } of tops.sort((a, b) => a.to - b.to)) if (to > top && (to <= top + LEAST_M || cut.whereHigher([polygon], roof, flatAt(top), false).some(isWide))) top = to;
  // A dormer's wall stands on the slope: it parts nothing under it.
  const onSlope = standsOnSlope(elements, offset);
  const { past, slopes } = wallsUnderRoof(pieces, covers, walls.filter((wall) => !onSlope(wall)), elements.filter((el) => isVerticalLineWall(el) && isFinitePlan(el) && !onSlope(el)));
  const low = lowSlopes(pieces, covers, walls, elements.filter((el) => el.coordinates?.length === 2 && isFinitePlan(el)).map(lineOf), slopes);
  const open = openEnds(pieces, elements.filter((el) => COVER_TYPES.has(el.type) && el.coordinates?.length === 2 && isFinitePlan(el)), new Set([...slopes, ...elements.filter(({ id }) => low.has(id))]));
  return { zones: new Map([...zones].filter(([id]) => under.has(id)).map(([id, { volume, slopes }]) => [id, { volume, slopes: [...slopes] }])), top, past, low, open };
}
