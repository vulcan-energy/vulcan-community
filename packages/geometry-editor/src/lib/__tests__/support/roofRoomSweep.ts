// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof of a main part with a second part turned from it, over many plans: each stretch
// of the edge of the room's floor has one wall, each wall of the room is on that edge, and each outside
// knee wall has its length and height. The floor has the area the plan's measurements give. A set-in
// room's floor is where the roof, raised by the room's shift, is at least the knee wall height above it.
// One test file for each wall and place of the turned part (`sweepRoomBesideTurnedPart`): in one file they run too long under load.
import { describe, expect, it } from 'vitest';
import polygonClipping, { type Ring } from 'polygon-clipping';
import type { Element } from '../../../geometry/types';
import { createGeometryStore } from '../../../stores/geometryStore';
import { getHemieBundle } from '../../hemieBundles';
import { robustClipping, roofFaults, roofHeightAt } from '../../fitRoof';
import { faceOffPlane } from './roofFacePlane';
import { MAIN_FAULTS, MAIN_INSIDE, MAIN_LOFT_INSIDE } from './roofRoomSweepMainFaults';
import { drawRoofPart, roofFaultIssue, roofParameters, roofPartFit, roomSpan, type RoofParameters } from '../../roofPart';
import { roofPartSpaces } from '../../roofPartSpace';
import { registerFakeFabricPresets } from '../fakeFabricPresets';

registerFakeFabricPresets();

type Q = [number, number];
/** Turned `deg` about `o`. */
const turn = (deg: number, [ox, oy]: Q = [0, 0]) => ([x, y]: Q): Q => {
  const t = (deg * Math.PI) / 180;
  return [ox + x * Math.cos(t) - y * Math.sin(t), oy + x * Math.sin(t) + y * Math.cos(t)];
};
/** How far `p` is from the segment a→b (m). */
const off = (p: Q, a: Q, b: Q) => {
  const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2));
  return Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1]));
};
/** The area of polygons in plan (m²). */
const areaOf = (polys: Array<Ring[]>) => polys.reduce((sum, poly) => sum + poly.reduce((t, r, k) => t + (k ? -1 : 1) * Math.abs(r.reduce((u, q, i) => u + q[0] * r[(i + 1) % r.length]![1] - r[(i + 1) % r.length]![0] * q[1], 0)) / 2, 0), 0);
/** Whether `q` is in polygons with holes (even-odd over every ring). */
const inPolygons = (q: Q, polys: Array<Ring[]>) => polys.flat().reduce((c, r) => r.reduce((d, a, i) => {
  const b = r[(i + 1) % r.length]!;
  return (a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0] ? !d : d;
}, c), false);
const sides = (ring: Q[]) => ring.map((a, i): [Q, Q] => [a, ring[(i + 1) % ring.length]!]);
const parallel = ([a, b]: [Q, Q], [c, d]: [Q, Q], cos = 0.9) => Math.abs((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])) > cos * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(d[0] - c[0], d[1] - c[1]);
/** The length of a→b (m) whose points, read every two centimetres, meet `bad`. */
const lengthWhere = ([a, b]: [Q, Q], bad: (q: Q) => boolean) => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.ceil(len / 0.02);
  return (len / n) * Array.from({ length: n }, (_, i) => (i + 0.5) / n).filter((t) => bad([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])).length;
};

interface Plan {
  /** The main part, along its ridge and across it; the turned part, out from the main part and along its wall (m). */
  main: Q;
  part: Q;
  on: 'gable end' | 'eaves wall';
  at: 'start' | 'centre' | 'end';
  th: number;
  deg: number;
  /** A lean-to slopes down to Front and Part A, with gables elsewhere: under the whole roof only. */
  roof: 'gabled' | 'hipped' | 'half-hip' | 'lean-to';
  walls: 'common' | 'set-in';
  length: 'full' | 'shorter';
  /** The room under the whole roof, not one wing: only its floor is read, against the height rule. */
  whole?: boolean;
}

/** No one wing ends at the wall the room runs from, or its roof is too low for the room. */
const NO_ROOM = /^Room over names (?:West|East)|^The roof over this wing is too low for the room/;

/** The storey on a plan as saved: each wall's name and ends, to the centimetre, and each roof edge type that is not eaves. */
export function storeyOf({ main: [L, W], part: [D, w], on, at, th, deg, roof }: Pick<Plan, 'main' | 'part' | 'on' | 'at' | 'th' | 'deg' | 'roof'>) {
  const side = on === 'gable end' ? W : L;
  const along = at === 'start' ? 0 : at === 'centre' ? (side - w) / 2 : side - w;
  // The part turns about its first corner on the wall; turned the other way it runs back to meet the wall.
  const back = th < 0 ? w * Math.tan((-th * Math.PI) / 180) + 0.01 : 0;
  const [hinge, square]: [Q, number] = on === 'gable end' ? [[L, along], 0] : [[L - along, W], 90];
  const part = ([[-back, 0], [D, 0], [D, w], [-back, w]] as Q[]).map(turn(square + th, hinge));
  const main: Q[] = [[0, 0], [L, 0], [L, W], [0, W]];
  const joined = polygonClipping.union([[...main, main[0]!]] as [Ring], [[...part, part[0]!]] as [Ring]);
  const ring = joined[0]![0]!.slice(0, -1) as Q[];
  const names = ['Front', 'East', 'Rear', 'West', 'Part A', 'Part End', 'Part B', 'Part Back'];
  const used: Record<string, number> = {};
  const edges: Record<string, string> = {};
  const cm = (q: Q): Q => { const t = turn(deg)(q); return [Math.round(t[0] * 100) / 100, Math.round(t[1] * 100) / 100]; };
  const walls = sides(ring).map(([p, q]) => {
    const m: Q = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const base = names[[...sides(main), ...sides(part)].findIndex(([a, b]) => off(m, a, b) < 1e-6)]!;
    used[base] = (used[base] ?? 0) + 1;
    const name = used[base]! > 1 ? `${base} ${used[base]}` : base;
    if (roof === 'lean-to') edges[name] = /^(Front|Part A)/.test(name) ? 'eaves' : 'gable';
    else if (roof !== 'hipped' && /^(East|West|Part End)/.test(name)) edges[name] = roof === 'gabled' ? 'gable' : 'half-hip';
    return { name, a: cm(p), b: cm(q) };
  });
  return { main, part, walls, edges, back, square, hinge };
}

/** The storey's walls (`storeyOf`) as the elements the sweep draws on: 2.5 m high, on the ground. */
export function wallElements(walls: Array<{ name: string; a: Q; b: Q }>) {
  return walls.map(({ name, a, b }) => ({ name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 }));
}

/** The room runs from the end of the main part away from the turned one. */
const roomWingOf = ({ on, at }: Pick<Plan, 'on' | 'at'>) => (on === 'eaves wall' && at === 'end' ? 'East' : 'West');

/** The roof part with a room in it that the sweep draws on a plan, with the edge types `storeyOf` gives; `whole`: under the whole roof. */
export function roomParameters({ main: [L, W], on, at, deg, roof, walls, whole }: Pick<Plan, 'main' | 'on' | 'at' | 'deg' | 'roof' | 'walls'> & { whole?: boolean }, edges: Record<string, string>): RoofParameters {
  const roomWing = roomWingOf({ on, at });
  const inMain = turn(deg)([roomWing === 'West' ? 1 : L - 1, W / 2]);
  return {
    level: 0, at: { x: inMain[0], y: inMain[1] }, use: 'room', edges, ...(whole ? {} : { roomWing }), maxCeilingHeight: 2.1, kneeWallHeight: 0.6, ...(roof === 'half-hip' ? { halfHipHeight: 1.2 } : {}),
    ...(walls === 'set-in' ? { roomWalls: 'set-in', roomWidth: W - 1.2 } : { roomWalls: 'common' }),
  } as RoofParameters;
}

/** A loft roof part on a plan at `pitch`, with the edge types `storeyOf` gives: what the editor fits with no room. */
export function loftParameters({ main: [, W], deg, roof }: Pick<Plan, 'main' | 'deg' | 'roof'>, edges: Record<string, string>, pitch: number): RoofParameters {
  const inMain = turn(deg)([1, W / 2]);
  return { level: 0, at: { x: inMain[0], y: inMain[1] }, edges, pitchChoice: pitch, ...(roof === 'half-hip' ? { halfHipHeight: 1.2 } : {}) } as RoofParameters;
}

/** A store with the storey's walls (`storeyOf`). */
function storeWith(walls: ReturnType<typeof storeyOf>['walls']) {
  const store = createGeometryStore();
  store.getState().addElements(wallElements(walls) as never);
  return store;
}

/**
 * A pinned roof with eaves inside the house, drawn: the wall its row names set as the assessor sets it in the roof editor.
 * Null where the row then goes, else what is wrong.
 */
function namedFixFails(walls: ReturnType<typeof storeyOf>['walls'], p: RoofParameters): string | null {
  const store = storeWith(walls);
  const placed = drawRoofPart(store.getState(), p);
  if ('problem' in placed) return `not drawn: ${placed.problem}`;
  const anchor = () => Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
  const row = roofFaultIssue(anchor(), Object.values(store.getState().elementsById), store.getState());
  const [, wall, type] = /Set (.+) to (eaves|gable), or/.exec(row ?? '') ?? [];
  if (!wall) return `the row names no wall: ${row}`;
  const q = roofParameters(anchor())!;
  const fixed = drawRoofPart(store.getState(), { ...q, edges: { ...q.edges, [wall]: type }, outline: undefined } as RoofParameters, anchor());
  if ('problem' in fixed) return `${wall} set to ${type}: ${fixed.problem}`;
  const after = roofFaultIssue(anchor(), Object.values(store.getState().elementsById), store.getState());
  return after ? `${wall} set to ${type}: ${after}` : null;
}

/**
 * The faults (`roofFaults`) of the loft roof the editor fits on a plan at a pitch that main's lacks, and none drawn: its
 * eaves inside the house only where main has them (`MAIN_LOFT_INSIDE`), and there its row's fix clears them.
 */
function loftFaults(plan: Pick<Plan, 'main' | 'part' | 'on' | 'at' | 'th' | 'deg' | 'roof'>, pitch: number): string[] {
  const { walls, edges } = storeyOf(plan);
  const store = storeWith(walls);
  const p = loftParameters(plan, edges, pitch);
  const fit = roofPartFit(Object.values(store.getState().elementsById), p, store.getState());
  const key = `${plan.on} ${plan.at} ${plan.th} ${plan.main.join(',')} ${plan.part.join(',')} ${plan.deg} ${plan.roof} ${pitch}`;
  // Main fits a roof on each of these plans: none drawn is a fault main lacks.
  if ('problem' in fit || !fit.fit.fitted) return [`${key}: no roof (${'problem' in fit ? fit.problem : 'no fit kept'})`];
  const faults = roofFaults(fit.fit.fitted.input, fit.fit.fitted.fit).map((f) => f.kind);
  const fix = faults.includes('inside') && MAIN_LOFT_INSIDE.has(key) ? namedFixFails(walls, p) : null;
  return [...faults.filter((kind) => (kind !== 'inside' || !MAIN_LOFT_INSIDE.has(key)) && !MAIN_FAULTS.get(`loft ${key}`)?.includes(kind)), ...(fix ? [`named fix: ${fix}`] : [])].map((kind) => `${key}: ${kind}`);
}

/** What is wrong with the room drawn on a plan, 'no room' where Vulcan is right to draw none there, or null. */
function fault({ main: [L, W], part: [D, w], on, at, th, deg, roof, walls, length, whole }: Plan): string | null {
  const { main, part, walls: sideWalls, edges, back, square, hinge } = storeyOf({ main: [L, W], part: [D, w], on, at, th, deg, roof });
  const storey = wallElements(sideWalls);
  const store = createGeometryStore();
  store.getState().addElements(storey as never);
  const p = roomParameters({ main: [L, W], on, at, deg, roof, walls, whole }, edges);
  const before = roofPartFit(Object.values(store.getState().elementsById), p, store.getState());
  // Each face of the roof as fitted on its wall's plane, and none below where its slope starts, to the plan's precision.
  const fitted = 'problem' in before ? undefined : before.fit.fitted;
  // No fault main lacks: its eaves inside the house only where main has it (`MAIN_INSIDE`), and there its row's fix clears
  // it; a fault the check finds on main's roof too (`MAIN_FAULTS`).
  const key = `${whole ? 'WHOLE ' : ''}${on} ${at} ${th} ${L},${W} ${D},${w} ${deg} ${roof} ${walls} ${length}`;
  const kinds = !fitted ? [] : roofFaults(fitted.input, fitted.fit).map((x) => x.kind);
  // A pinned roof's row names a fix that clears it.
  const fix = kinds.includes('inside') && MAIN_INSIDE.has(key) ? namedFixFails(sideWalls, p) : null;
  const faults = [...kinds.filter((kind) => (kind !== 'inside' || !MAIN_INSIDE.has(key)) && !MAIN_FAULTS.get(key.replace(/ \S+$/, ''))?.includes(kind)), ...(fix ? [`named fix: ${fix}`] : [])];
  const offPlane = 'problem' in before ? [] : !fitted ? ['no fit kept'] : [...fitted.fit.faces.flatMap((f) => {
    const off = faceOffPlane(f, fitted.input);
    return off ? [`${before.outline.edges[f.edge]?.wall ?? f.edge}'s face: ${off}`] : [];
  }), ...faults.map((kind) => `roof fault ${kind}`)];
  // With no room drawn, only the roof's faces are read.
  const none = (problem?: string) => offPlane.join(', ') || (problem === undefined || NO_ROOM.test(problem) ? 'no room' : `not drawn: ${problem}`);
  const span = 'problem' in before ? before : roomSpan(before.outline, before.fit, p);
  if ('problem' in span) return none(span.problem);
  // A shorter room that leaves under 0.3 m of loft at an end is refused.
  if (length === 'shorter' && span.length * 0.4 < 0.61) return none();
  const placed = drawRoofPart(store.getState(), { ...p, ...(length === 'shorter' ? { roomLength: Math.round(span.length * 60) / 100 } : {}) });
  if ('problem' in placed) return none(placed.problem);
  const all = Object.values(store.getState().elementsById);
  // The room runs the main part's own length, whatever part is on its side, or its typed length.
  const onEaves = on === 'eaves wall';
  const typed = length === 'shorter' ? Math.round(span.length * 60) / 100 : Infinity;
  const area = roofPartSpaces(all)[0]!.floorArea;
  // The room's width across the main part: all of it with common walls, else the width typed.
  const across = walls === 'common' ? W : W - 1.2;
  // A full room with gable ends and common walls beside a part on the gable end has the floor of the main part's
  // plan, with the slivers beside it (`RoofSpan.plan`). Elsewhere the floor is bounded: the ridge of a main part cut beside a
  // turned part on the gable end turns a little, which moves a floor by up to 4%. A hip end takes the floor to its knee
  // line, at most the knee height over the tangent of the pitch in from each end; a half-hip end is a gable up to
  // 1.2 m, past the knee height, so its floor runs to the wall.
  const planArea = areaOf('plan' in span && span.plan ? polygonClipping.union(...(span.plan.map((r) => [[...r.map((q): Q => [q.x, q.y]), [r[0]!.x, r[0]!.y]]]) as [[Ring]])) : []);
  const exact = !onEaves && roof === 'gabled' && walls === 'common' && length === 'full' ? planArea : undefined;
  const most = Math.min(L, typed) * across * 1.04;
  const pitch = 'problem' in before ? 0 : Math.max(...before.fit.faces.map((f) => f.pitch));
  const inset = roof === 'hipped' ? (2 * 0.6) / Math.tan((pitch * Math.PI) / 180) : 0;
  const least = Math.max(0, Math.min(L, typed) * across - inset * across) * 0.96;
  const wrongFloor = exact !== undefined
    ? (Math.abs(area - exact) > Math.max(0.02, 0.005 * exact) ? `floor ${area} m² for ${exact.toFixed(2)} m²` : null)
    : area < least || area > most ? `floor ${area} m² for ${least.toFixed(2)} to ${most.toFixed(2)} m²` : null;
  const flat = (e: Element) => e.coordinates.map((q): Q => [q.x, q.y]);
  const room = all.filter((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length === 2).map((e) => flat(e) as [Q, Q]);
  const floor = roofPartSpaces(all)[0]!.plan.map((r) => sides(r.map((q): Q => [q.x, q.y])));
  // A set-in room's floor stops at the lines its width sets in from each eaves, to the centimetre the plan is rounded to.
  const line = (W - across) / 2 - 0.01;
  const band: Q[] = [[-100, line], [100, line], [100, W - line], [-100, W - line]];
  const plan = roofPartSpaces(all)[0]!.plan.map((r) => [[...r, r[0]!].map((q) => turn(-deg)([q.x, q.y]))] as [Ring]);
  // As the app joins pieces: the plan's rounding can leave rings plain clipping cannot join.
  const floorPlan = plan.length ? robustClipping('union', ...(plan as [[Ring]])) : [];
  // A square plan's set-in floor over the main part, away from the turned part and the junction in front of it, stops at the lines.
  const junction = ([[-back - line - 0.02, 0], [0, 0], [0, w], [-back - line - 0.02, w]] as Q[]).map(turn(square + th, hinge));
  const inMainPart = polygonClipping.difference(polygonClipping.intersection(floorPlan, [[...main, main[0]!]] as [Ring]), [[...part, part[0]!]] as [Ring], ...(on === 'eaves wall' ? [[[...junction, junction[0]!]] as [Ring]] : []));
  const pastSetIn = walls === 'set-in' && th === 0 && roof !== 'lean-to' && inMainPart.length ? areaOf(polygonClipping.difference(inMainPart, [[...band, band[0]!]])) : 0;
  // The height rule, from the fitted roof and the plan only: a set-in room's floor is where the roof, raised by the room's
  // shift, is at least the knee wall height above it. No floor stands lower; under the whole roof none higher is left out.
  // Read every 5 cm, off the centimetre grid the plan is rounded to and off a 45° line through it, and 1.5 cm of height either side of the knee wall top is not read.
  // The shift, from the fitted roof, not the app's formula: it raises the roof to the knee wall height at the set-in wall,
  // as far in from the main part's front eaves as the room is set in, at the pitch of the front slope. A lean-to has one
  // eaves wall: the room is set in from it alone.
  const hw = p.kneeWallHeight!;
  let [low, left] = [0, 0];
  if (walls === 'set-in' && !('problem' in before)) {
    const faces = before.fit.faces;
    const front = faces.find((f) => before.outline.edges[f.edge]!.wall === 'Front')!;
    const shift = hw - ((W - across) / (roof === 'lean-to' ? 1 : 2)) * Math.tan((front.pitch * Math.PI) / 180);
    const xs = faces.flatMap((f) => f.ring.map((q) => q.x)), ys = faces.flatMap((f) => f.ring.map((q) => q.y));
    const drawnFloor = floorPlan.map((poly) => poly.map((r) => r.map(turn(deg))));
    const G = 0.05;
    for (let x = Math.min(...xs) + 0.0213; x < Math.max(...xs); x += G) for (let y = Math.min(...ys) + 0.0371; y < Math.max(...ys); y += G) {
      const h = roofHeightAt(faces, { x, y }) + shift;
      const isFloor = inPolygons([x, y], drawnFloor);
      if (isFloor && h < hw - 0.015) low += G * G;
      if (whole && !isFloor && h > hw + 0.015) left += G * G;
    }
  }
  const height = [...(low > 0.03 ? [`${low.toFixed(2)} m² of floor under the knee wall height`] : []), ...(left > 0.03 ? [`${left.toFixed(2)} m² with headroom left out of the floor`] : [])];
  const edge = floor.flat().map((s) => ({ s, inner: floor.flat().filter((o) => o !== s && parallel(s, o)) }));
  let [open, twice, stray] = [0, 0, 0];
  for (const { s, inner } of edge) {
    // A stretch between two pieces of the floor is inside it, as is a slit a cut leaves in one.
    const count = (q: Q, near: number) => (inner.some(([a, b]) => off(q, a, b) < 0.005) ? 1 : room.filter((r) => parallel(s, r) && off(q, ...r) < near).length);
    // A wall stands within 1 cm of its stretch, and the plan's rounding adds half a centimetre. A stretch under 5 cm (a notch) is part of the wall beside it.
    const short = Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) < 0.05;
    open += lengthWhere(s, (q) => count(q, 0.015) === 0 && !(short && room.some((r) => off(q, ...r) < 0.05)));
    // Two walls that meet at a few degrees are within 1 cm of each other for some centimetres.
    twice += lengthWhere(s, (q) => count(q, 0.003) > 1);
  }
  for (const r of room) stray += lengthWhere(r, (q) => !edge.some(({ s }) => off(q, ...s) < 0.011));
  // On an eaves wall at the knee height: 0.6 m over the length of the floor's edge on it, and up to 15 cm past it where the roof leaves out a corner of the wall.
  const outside = all.filter((e) => /^knee:/.test(getHemieBundle(e)?.role ?? '') && !getHemieBundle(e)!.role.endsWith(':set-in'));
  // The roof's outline leaves out a wall under 0.3 m (`storeyOutline`), so the walls beside one run on to its line: they are not read.
  const tiny = (i: number) => storey[(i + storey.length) % storey.length]!.width < 0.3;
  const wrongKnee = storey.filter((w, i) => !edges[w.name] && !tiny(i - 1) && !tiny(i + 1) && !all.some((e) => getHemieBundle(e)?.role === `gable:${w.name}`)).flatMap((w) => {
    const [a, b] = flat(w as never);
    const length = edge.reduce((sum, { s }) => sum + (parallel(s, [a!, b!], 0.999) ? lengthWhere(s, (q) => off(q, a!, b!) < 0.011) : 0), 0);
    const is = outside.filter((e) => getHemieBundle(e)!.role === `knee:${w.name}`).reduce((sum, e) => sum + (e as unknown as { area: number }).area, 0);
    return is < 0.6 * length - 0.05 || is > 0.6 * (length + 0.15) ? [`${w.name} knee wall ${is.toFixed(2)} m² for ${(0.6 * length).toFixed(2)} m²`] : [];
  });
  const found = Object.entries({ open, twice, stray }).filter(([what, m]) => m > (what === 'twice' ? 0.1 : 0.03)).map(([what, m]) => `${what} ${m.toFixed(2)} m`);
  const past = pastSetIn > 0.02 ? [`floor ${pastSetIn.toFixed(2)} m² past the set-in lines`] : [];
  return [...offPlane, ...(whole ? [] : [...found, ...wrongKnee, ...(wrongFloor ? [wrongFloor] : [])]), ...past, ...height].join(', ') || null;
}

// Each end kind but mansard: a mansard with a room is drawn as its hipped fit (`fitAtPitch`).
// Each main part with a part as wide as, narrower and deeper than the fault needs.
const sizes: Array<[Q, Q]> = [[[8, 6.6], [2, 3]], [[10, 6.6], [3, 4]], [[8, 5], [4.5, 2]]];
// Half of the choices, each pair of two choices in as many plans as each other pair.
const half = [0, 1].flatMap((deg) => [0, 1, 2].flatMap((roof) => [0, 1].flatMap((walls) => [0, 1].map((length) => [deg, roof, walls, length] as const)))).filter((c) => c.reduce<number>((n, k) => n + k, 0) % 2 === 0);

/** One turn draws every size, roof and room: over 20 s with the full suite beside it (ms). */
const SWEEP_MS = 60_000;

/** The sweep over the plans with the turned part at one place on one wall of the main part: a file each, so each runs in a few seconds. */
export function sweepRoomBesideTurnedPart(on: Plan['on'], at: Plan['at']): void {
  const plans = [0, 1, 2, 3, 4, 5, 10, 15, 20, 30, 45, -20].map((th) => ({ at, th }));
  let [read, drawn] = [0, 0];
  describe(`a room beside a part turned from the main part, on the ${on}, at its ${at}`, () => {
    it.each(plans)('turned $th°: one wall on each stretch of the floor\'s edge', ({ at, th }) => {
      const faults = sizes.flatMap(([main, part]) => half.flatMap(([d, r, w, l]) => {
        const [deg, roof, walls, length] = [[0, 23][d]!, (['gabled', 'hipped', 'half-hip'] as const)[r], (['common', 'set-in'] as const)[w], (['full', 'shorter'] as const)[l]];
        const plan = { main, part, on, at, th, deg, roof, walls, length };
        const found = fault(plan);
        read += 1;
        if (found !== 'no room') drawn += 1;
        // A set-in room under the whole roof too: an L or a T, its part square or turned; and under a lean-to, which slopes one way.
        const wholeFound = walls === 'set-in' && length === 'full' ? fault({ ...plan, whole: true }) : null;
        const leanTo = walls === 'set-in' && length === 'full' && roof !== 'half-hip' ? fault({ ...plan, roof: 'lean-to', whole: true }) : null;
        return [
          ...(found && found !== 'no room' ? [`${main.join('×')} with ${part.join('×')}, plan at ${deg}°, ${roof}, ${walls} walls, ${length} room: ${found}`] : []),
          ...(wholeFound && wholeFound !== 'no room' ? [`${main.join('×')} with ${part.join('×')}, plan at ${deg}°, ${roof}, ${length} room under the whole roof: ${wholeFound}`] : []),
          ...(leanTo && leanTo !== 'no room' ? [`${main.join('×')} with ${part.join('×')}, plan at ${deg}°, lean-to, room under the whole roof: ${leanTo}`] : []),
        ];
      }));
      expect(faults).toEqual([]);
    }, SWEEP_MS);

    it.each(plans)('turned $th°: the loft roof has no fault main\'s lacks', ({ at, th }) => {
      const found = sizes.flatMap(([main, part]) => [0, 23].flatMap((deg) => (['gabled', 'hipped', 'half-hip'] as const)
        .flatMap((roof) => [30, 35, 40, 45].flatMap((pitch) => loftFaults({ main, part, on, at, th, deg, roof }, pitch)))));
      expect(found).toEqual([]);
    });

    it('the plans above have a room on more than 4 in 5', () => {
      expect(drawn / read).toBeGreaterThan(0.8);
    });
  });
}
