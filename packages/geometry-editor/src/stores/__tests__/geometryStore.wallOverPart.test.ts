// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The wall over and beside a bay or conservatory: its top is the wall's clear height (2.4 m), plus the floor zone (0.25 m)
// exactly where a storey is over it. `clearHeight.test.ts` checks a wall with no part on it.

import { beforeEach, describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { withWriterRow } from '../../geometry/io/openFixes';
import { setConverterFloorZoneSource } from '../../lib/converterFloorZone';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleParameters, type HemieBundleKind, type HemieBundleParameters } from '../../lib/hemieBundles';
import { lineFaceEdgesAt, profiledFaceMeanHeight, readProfiledLineFace, wallFaceProblem } from '../../lib/profileLineFace';
import { drawRoofPart, partRoofParameters } from '../../lib/roofPart';
import { deletionSet } from '../../lib/deletionSet';
import { wallBelowIssue } from '../../lib/wallBelow';
import { createGeometryStore, type GeometryStoreApi } from '../geometryStore';

registerFakeFabricPresets();
beforeEach(() => setConverterFloorZoneSource(() => 0.25));

type XY = [number, number];
type Span = [number, number];
interface Home { bearing: number; reversed: boolean }
const all = (s: GeometryStoreApi) => Object.values(s.getState().elementsById);
const plan = ({ bearing }: Home) => {
  const [c, n] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
  return ([x, y]: XY, z: number) => ({ x: Math.round((x * c - y * n) * 1000) / 1000, y: Math.round((x * n + y * c) * 1000) / 1000, z });
};
const ring = (at: ReturnType<typeof plan>, name: string, [x0, x1]: Span, z: number, base: number, zoneId: string, reversed = false) => {
  const corners: XY[] = [[x0, 0], [x1, 0], [x1, 6], [x0, 6]];
  return corners.map((p, i) => {
    const line = [at(p, z), at(corners[(i + 1) % 4]!, z)];
    const width = Math.hypot(line[1]!.x - line[0]!.x, line[1]!.y - line[0]!.y);
    return { name: `${name} ${'SENW'[i]}`, zoneId, type: 'BuildingElementOpaque', pitch: 90, parent_element: null, coordinates: reversed ? line.reverse() : line, width, height: 2.4, area: width * 2.4, base_height: base };
  });
};
/** An 8 x 6 m ground storey with a 2.4 m ceiling; its south wall drawn from the west or, `reversed`, from the east. */
function house(home: Home, south: Partial<Element> = {}): GeometryStoreApi {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 2.4, volume: 115.2 });
  const walls = ring(plan(home), 'G', [0, 8], 0, 0, s.getState().zones[0]!.id, home.reversed);
  s.getState().addElements([{ ...walls[0]!, ...south }, ...walls.slice(1)] as never);
  return s;
}
/** Draws a storey over the ground storey from x0 to x1, on the walls as they stand: at the ceiling height. */
const room = (s: GeometryStoreApi, home: Home, span: Span) => {
  s.getState().addElements(ring(plan(home), 'U', span, 1, 2.4, s.getState().zones[0]!.id) as never);
};
type Part = { kind: 'bay' | 'conservatory'; roof?: 'flat' | 'dual'; wallHeight?: number };
const ok = <T extends object>(out: T) => { if ('problem' in out) throw new Error(String(out.problem)); return out as Exclude<T, { problem: string }>; };
const front = (s: GeometryStoreApi) => all(s).find((e) => getHemieBundle(e)?.role === 'front-wall')!;
/** Where x0..x1 is along the south wall, from its first point. */
const alongWall = (home: Home, [x0, x1]: Span): Span => (home.reversed ? [8 - x1, 8 - x0] : [x0, x1]);
function part(s: GeometryStoreApi, home: Home, { kind, roof, wallHeight = 1.8 }: Part, span: Span) {
  const wall = all(s).find((e) => e.name === 'G S') as BuildingElementOpaque;
  const [from, to] = alongWall(home, span);
  // The wall faces out to the right of its direction, so a reversed one is drawn with its part inside: the plan is the same.
  const parameters = kind === 'bay'
    ? { centre: (from + to) / 2, openingWidth: to - from, depth: 0.6, wallHeight, frontWindow: {} }
    : { footprint: [{ along: from, out: 0 }, { along: from, out: 3 }, { along: to, out: 3 }, { along: to, out: 0 }], conservatoryType: 'non-separated', wallHeight, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 };
  ok(drawHemieBundle(s.getState(), kind as HemieBundleKind, wall, parameters as HemieBundleParameters));
  if (!roof) return;
  const added = partRoofParameters(all(s), getHemieBundle(front(s))!.bundle_id)!;
  // A dual roof's ridge runs out from the wall over the middle of the part.
  const flip = (type: string) => (type === 'gable' ? 'eaves' as const : 'gable' as const);
  ok(drawRoofPart(s.getState(), roof === 'flat' ? { ...added, flat: true } : { ...added, pitchChoice: 20, edges: Object.fromEntries(Object.entries(added.edges!).map(([w, t]) => [w, flip(t)])) }));
}
const redraw = (s: GeometryStoreApi, change: object = {}) => {
  const anchor = front(s);
  ok(drawHemieBundle(s.getState(), getHemieBundle(anchor)!.kind as HemieBundleKind, hemieBundleHost(anchor, all(s))!, { ...hemieBundleParameters(anchor, all(s))!, ...change } as HemieBundleParameters, anchor));
};
const pieces = (s: GeometryStoreApi) => all(s).filter((e) => getHostSplit(e) || e.name === 'G S') as BuildingElementOpaque[];
/** The wall's outside faces, as [x from, x to, foot, top] with a run for each level top, in the plan's own x; and the area of each piece. */
function faces(s: GeometryStoreApi, home: Home) {
  const o = plan(home)([0, 0], 0);
  const e = plan(home)([1, 0], 0);
  const x = (p: { x: number; y: number }) => (p.x - o.x) * (e.x - o.x) + (p.y - o.y) * (e.y - o.y);
  return pieces(s).filter((w) => Math.abs(x(w.coordinates[0]!) - x(w.coordinates[1]!)) > 0.01).map((w) => ({
    strip: getHostSplit(w)?.piece === 'strip',
    span: w.coordinates.map(x).sort((a, b) => a - b) as unknown as Span,
    area: w.area,
    at: (t: number) => {
      const [a, b] = w.coordinates.map(x) as [number, number];
      const { top, bottom } = lineFaceEdgesAt(w, (t - a) / (b - a));
      return { top: w.base_height! + top, foot: w.base_height! + bottom };
    },
  })).sort((p, q) => p.span[0] - q.span[0]);
}
/** Every face of the wall has the clear height, and the floor zone where `over` is over it, at each 0.1 m; its area is that of its face. */
function check(s: GeometryStoreApi, home: Home, over: Span | null, label: string) {
  for (const face of faces(s, home)) {
    let area = 0;
    const N = 200;
    const [a, b] = face.span;
    for (let i = 0; i < N; i += 1) {
      const at = a + ((i + 0.5) / N) * (b - a);
      const { top, foot } = face.at(at);
      area += ((top - foot) * (b - a)) / N;
      if (over && over.some((edge) => Math.abs(edge - at) < 0.03)) continue;
      expect([label, at.toFixed(2), top.toFixed(3)]).toEqual([label, at.toFixed(2), (over && at > over[0] && at < over[1] ? 2.65 : 2.4).toFixed(3)]);
    }
    expect(Math.abs(face.area - area), label).toBeLessThan(0.03);
  }
}
const strip = (s: GeometryStoreApi, home: Home) => faces(s, home).filter((f) => f.strip).reduce((sum, f) => sum + f.area, 0);
const reopen = (s: GeometryStoreApi) => {
  const next = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = next.getState().loadFromCSV(s.getState().generateCSV({ allowUnresolvedMigration: true }));
  expect(notices.filter((line) => /G S|Conservatory 1|Bay 1/.test(line) && !/needs a check/.test(line))).toEqual([]);
  return next;
};
/** Every wall of the home by name: where it is, to the millimetre, its size and its shape. */
const walls = (s: GeometryStoreApi) => Object.fromEntries((all(s) as BuildingElementOpaque[]).filter((e) => e.coordinates.length === 2 && !getHemieBundle(e)).map((e) => [e.name, {
  id: e.id, at: e.coordinates.map((p) => [p.x, p.y].map((v) => Math.round(v * 1000) / 1000 + 0)), size: [e.width, e.height, e.area, e.base_height], face: e.extra_json?.geometry_face, split: getHostSplit(e)?.piece,
}]));
/** `draw` changes no wall. */
const unchanged = (s: GeometryStoreApi, draw: () => void) => {
  const before = walls(s);
  draw();
  expect(walls(s)).toEqual(before);
};

/** Each wall of the room above: its base, and the base its warning asks for. */
const upper = (s: GeometryStoreApi) => Object.fromEntries((all(s) as BuildingElementOpaque[]).filter((e) => e.name.startsWith('U ')).map((e) => [e.name, [e.base_height, wallBelowIssue(e, all(s))]]));
const UPPER = Object.fromEntries('SENW'.split('').map((side) => [`U ${side}`, [2.65, undefined]]));

const HOMES: Home[] = [{ bearing: 0, reversed: false }, { bearing: 0, reversed: true }, { bearing: 37, reversed: false }, { bearing: 37, reversed: true }];
// The conservatory's 1.8 m eaves: the strip is its width by 0.6 m, and by 0.25 m more under the room. Both by hand.
const TAN20 = Math.tan((20 * Math.PI) / 180);
const CASES: Array<[string, Span, Span, number, Part?]> = [
  ['the room exactly over it', [2, 5], [2, 5], 3 * 0.85],
  ['the room ends at its side', [2, 5], [0, 2], 3 * 0.6],
  ['the whole wall, half under the room', [0, 8], [4, 8], 8 * 0.6 + 4 * 0.25],
  ['the room over a part of it', [2, 5], [4, 8], 3 * 0.6 + 0.25],
  ['at the first end', [0, 3], [2, 8], 3 * 0.6 + 0.25],
  ['at the last end', [5, 8], [0, 6], 3 * 0.6 + 0.25],
  ['the whole house under a storey', [2, 5], [0, 8], 3 * 0.85],
  ['the whole wall and the whole house', [0, 8], [0, 8], 8 * 0.85],
  ['a bay under a part of the room', [2, 5], [4, 8], 3 * 0.6 + 0.25, { kind: 'bay' }],
  ['a bay exactly under the room', [2, 5], [2, 5], 3 * 0.85, { kind: 'bay' }],
  // The ridge is 1.5 tan 20° = 0.546 m over the eaves: the strip's foot rises to 2.35 m and falls again.
  ['a sloped roof', [2, 5], [4, 8], 3 * 0.6 - (3 * 1.5 * TAN20) / 2 + 0.25, { kind: 'conservatory', roof: 'dual' }],
  // From 2 m eaves the ridge is at 2.55 m, over the ceiling and under the room's floor: a strip at each side of the ridge,
  // 0.4 m high at the eaves, and one strip where the room is over all of it.
  ['two strips, one under a part of the room', [2, 5], [4.4, 8], (0.4 * 0.4) / TAN20 + 0.6 * 0.25, { kind: 'conservatory', roof: 'dual', wallHeight: 2 }],
  ['two strips that the room over them joins', [2, 5], [2, 5], 3 * 0.65 - (3 * 1.5 * TAN20) / 2, { kind: 'conservatory', roof: 'dual', wallHeight: 2 }],
  ['no strip but under the room', [2, 5], [2, 5], 3 * 0.15, { kind: 'conservatory', roof: 'flat', wallHeight: 2.5 }],
];
const all4 = CASES.flatMap(([name, at, over, area, drawn = { kind: 'conservatory', roof: 'flat' }]) => HOMES.map((home) => ({ name, at, over, area, drawn: drawn as Part, home, title: `${name}, ${home.bearing}°${home.reversed ? ', reversed' : ''}` })));

describe.each(all4)('$title', ({ at, over, area, home, drawn }) => {
  it.each(['part first', 'room first'])('%s: the wall over and beside a part keeps its clear height, and takes the floor zone under the room only', (order) => {
    let s = house(home);
    if (order === 'part first') { part(s, home, drawn, at); room(s, home, over); } else { room(s, home, over); part(s, home, drawn, at); }
    const right = (label: string) => {
      check(s, home, over, label);
      expect(strip(s, home), label).toBeCloseTo(area, 1);
      expect(upper(s), label).toEqual(UPPER);
    };
    right('drawn');
    unchanged(s, () => redraw(s));
    const eaves = drawn.wallHeight ?? 1.8;
    redraw(s, { wallHeight: eaves - 0.1 });
    if (drawn.roof !== 'dual' && eaves < 2.4) expect(strip(s, home)).toBeCloseTo(area + 0.1 * (at[1] - at[0]), 1);
    redraw(s, { wallHeight: eaves });
    right('edited and back');
    s = reopen(s);
    right('opened');
    unchanged(s, () => redraw(s));
    s.getState().mirrorSelectedElements([...s.getState().elementIds], 'left-right');
    unchanged(s, () => redraw(s));
    s.getState().mirrorSelectedElements([...s.getState().elementIds], 'left-right');
    right('mirrored and back');
    const bare = reopen(s);
    bare.getState().removeElements(all(bare).filter((e) => e.name.startsWith('U ')).map((e) => e.id));
    check(bare, home, null, 'room deleted');
    unchanged(bare, () => redraw(bare));
    s.getState().removeElements(deletionSet(s.getState().elementsById, [front(s).id]).ids);
    check(s, home, over, 'part deleted');
    expect(faces(s, home)).toHaveLength(1);
  });
});

describe('a gable wall', () => {
  const gable = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.4 }, { t: 0.5, h: 4.4 }, { t: 1, h: 2.4 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] };
  // 8 m wide, 2.4 m at the eaves, 4.4 m at the apex: 0.5 m up for each metre along.
  it.each<[string, Span]>([['in the middle', [3, 5]], ['at its first end', [0, 3]], ['over all of it', [0, 8]]])('keeps its shape beside and over a conservatory %s, and drawn again', (_name, at) => {
    for (const home of HOMES) {
      const s = house(home, { height: 3.4, area: 27.2, extra_json: { geometry_face: gable } } as never);
      const right = () => {
        for (const face of faces(s, home)) {
          for (const x of [0.25, 0.5, 0.75].map((t) => face.span[0] + t * (face.span[1] - face.span[0]))) expect(face.at(x).top).toBeCloseTo(2.4 + 0.5 * Math.min(x, 8 - x), 2);
        }
        // The whole gable less 1.8 m under the conservatory's roof.
        expect(faces(s, home).reduce((sum, f) => sum + f.area, 0)).toBeCloseTo(27.2 - 1.8 * (at[1] - at[0]), 1);
      };
      part(s, home, { kind: 'conservatory', roof: 'flat' }, at);
      right();
      unchanged(s, () => redraw(s));
      right();
      s.getState().mirrorSelectedElements([...s.getState().elementIds], 'left-right');
      unchanged(s, () => redraw(s));
      s.getState().mirrorSelectedElements([...s.getState().elementIds], 'left-right');
      right();
      s.getState().removeElements(deletionSet(s.getState().elementsById, [front(s).id]).ids);
      expect(all(s).find((e) => e.name === 'G S')).toMatchObject({ height: 3.4, area: 27.2, extra_json: { geometry_face: gable } });
    }
  });
});

it('a bay that ends 1.5 mm from the end of its wall leaves no piece of wall there', () => {
  const s = house(HOMES[0]!);
  part(s, HOMES[0]!, { kind: 'bay' }, [4.9985, 7.9985]);
  expect(faces(s, HOMES[0]!).map((f) => f.strip)).toEqual([false, true]);
  expect(pieces(s)).toHaveLength(2);
  unchanged(s, () => redraw(s));
});

it.each(['part first', 'room first'])('a typed floor zone of 0.35 m is the one the wall over a part takes, and a redraw keeps it: %s', (order) => {
  const home = HOMES[0]!;
  const s = house(home);
  s.getState().updateFloor(s.getState().floors.find((f) => f.zIndex === 0)!.id, { floorZone: 0.35 });
  if (order === 'part first') { part(s, home, { kind: 'conservatory', roof: 'flat' }, [2, 5]); room(s, home, [4, 8]); } else { room(s, home, [4, 8]); part(s, home, { kind: 'conservatory', roof: 'flat' }, [2, 5]); }
  // 3 m by 0.6 m, and 1 m of it under the room by 0.35 m more.
  expect(strip(s, home)).toBeCloseTo(3 * 0.6 + 0.35, 2);
  unchanged(s, () => redraw(s));
  s.getState().removeElements(deletionSet(s.getState().elementsById, [front(s).id]).ids);
  expect(faces(s, home).map((f) => [f.at(3.9).top, f.at(4.1).top])).toEqual([[2.4, 2.75]]);
});

describe('a home with a part, edited whole', () => {
  // A plan turned to any angle is saved to the millimetre, so pieces of one wall are not exactly in one line.
  const BEARINGS = Array.from({ length: 24 }, (_, i) => 15 * i + 10);
  const ids = (s: GeometryStoreApi) => [...s.getState().elementIds];

  it.each<[string, Part, Span]>([['a bay', { kind: 'bay' }, [2, 5]], ['a dual-roof conservatory over all of the wall', { kind: 'conservatory', roof: 'dual' }, [0, 8]]])('Trim and Snap change no wall of a home with %s that is drawn true', (_name, drawn, at) => {
    for (const bearing of BEARINGS) {
      const home = { bearing, reversed: false };
      const s = house(home);
      part(s, home, drawn, at);
      const before = walls(s);
      for (const command of ['trimSelectedElements', 'snapSelectedElements'] as const) {
        for (const tolerance of [0.02, 0.1]) {
          s.getState()[command](ids(s), tolerance);
          const now = walls(s);
          expect(Object.keys(now)).toEqual(Object.keys(before));
          // Snap may take an end to the meeting of two lines, a millimetre off.
          for (const [name, { at: ends }] of Object.entries(now)) ends.forEach((p, i) => p.forEach((v, j) => expect(Math.abs(v - before[name]!.at[i]![j]!), `${command} ${tolerance} ${bearing}° ${name}`).toBeLessThan(0.0025)));
        }
      }
    }
  });

  it.each<[string, Part, Span, Span]>([['the whole wall', { kind: 'conservatory', roof: 'flat' }, [0, 8], [4, 8]], ['the middle of it', { kind: 'conservatory', roof: 'flat' }, [2, 5], [4, 8]], ['two strips', { kind: 'conservatory', roof: 'dual', wallHeight: 2 }, [2, 5], [4.4, 8]]])('every wall turns, mirrors and moves again with the selection: a part on %s', (_name, drawn, at, over) => {
    for (const home of HOMES) {
      const s = house(home);
      part(s, home, drawn, at);
      room(s, home, over);
      s.getState().setSelectedElementIds(ids(s));
      const before = walls(s);
      const every = [...ids(s)].sort();
      const again = (command: () => void, times: number) => { for (let i = 0; i < times; i += 1) { command(); expect([...s.getState().selectedElementIds].sort()).toEqual(every); expect(ids(s).sort()).toEqual(every); } };
      again(() => s.getState().rotateSelectedElements([...s.getState().selectedElementIds], 90), 4);
      check(s, home, over, 'turned');
      again(() => s.getState().mirrorSelectedElements([...s.getState().selectedElementIds], 'left-right'), 2);
      again(() => s.getState().moveSelectedElements([...s.getState().selectedElementIds], 1, 0), 1);
      again(() => s.getState().moveSelectedElements([...s.getState().selectedElementIds], -1, 0), 1);
      check(s, home, over, 'back');
      for (const [name, wall] of Object.entries(walls(s))) wall.at.forEach((p, i) => p.forEach((v, j) => expect(Math.abs(v - before[name]!.at[i]![j]!), name).toBeLessThan(0.006)));
    }
  });

  it('a typed ceiling height keeps the step of a wall that a floor is over in part, and the floor zone under that floor', () => {
    for (const home of HOMES) {
      for (const drawn of [null, { kind: 'conservatory', roof: 'flat' }] as Array<Part | null>) {
        const s = house(home);
        if (drawn) part(s, home, drawn, [2, 5]);
        room(s, home, [2, 5]);
        s.getState().updateFloor(s.getState().floors.find((f) => f.zIndex === 0)!.id, { height: 2.6, heightUserOverride: true });
        for (const face of faces(s, home)) {
          const at = (x: number) => face.at(x).top;
          for (const x of [1, 3.5, 7].filter((v) => v > face.span[0] && v < face.span[1])) expect(at(x), `${x}`).toBeCloseTo(x === 3.5 ? 2.85 : 2.6, 2);
        }
        expect(upper(s)).toEqual(Object.fromEntries(Object.keys(UPPER).map((name) => [name, [2.85, undefined]])));
      }
    }
  });
});

describe('a storey whose walls are not on the walls below at every point', () => {
  const outline = (s: GeometryStoreApi, home: Home, name: string, corners: XY[], z: number, base: number) => {
    const at = plan(home);
    s.getState().addElements(corners.map((p, i) => {
      const line = [at(p, z), at(corners[(i + 1) % corners.length]!, z)];
      const width = Math.hypot(line[1]!.x - line[0]!.x, line[1]!.y - line[0]!.y);
      return { name: `${name} ${i}`, zoneId: s.getState().zones[0]!.id, type: 'BuildingElementOpaque', pitch: 90, parent_element: null, coordinates: line, width, height: 2.4, area: width * 2.4, base_height: base };
    }) as never);
  };
  const named = (s: GeometryStoreApi, name: string) => (all(s) as BuildingElementOpaque[]).filter((e) => e.name.startsWith(`${name} `));

  it.each([0.02, 0.09, 0.15, 0.3])('a jog of %s m under the same jog has the floor zone', (jog) => {
    for (const home of HOMES) {
      const s = createGeometryStore({ defaultDefaultsPath: null });
      s.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 2.4, volume: 115.2 });
      const corners: XY[] = [[0, 0], [4, 0], [4, jog], [8, jog], [8, 6], [0, 6]];
      outline(s, home, 'G', corners, 0, 0);
      outline(s, home, 'U', corners, 1, 2.4);
      expect(named(s, 'G').map((e) => e.height)).toEqual(corners.map(() => 2.65));
      expect(named(s, 'U').map((e) => e.base_height)).toEqual(corners.map(() => 2.65));
      s.getState().removeElements(named(s, 'U').map((e) => e.id));
      expect(named(s, 'G').map((e) => e.height)).toEqual(corners.map(() => 2.4));
    }
  });

  it('the end of a wall 0.08 m past a bay has the floor zone', () => {
    for (const home of HOMES) {
      const s = house(home);
      part(s, home, { kind: 'bay' }, [5, 7.92]);
      room(s, home, [0, 8]);
      expect(pieces(s).filter((w) => getHostSplit(w)?.piece !== 'strip' && w.width! > 0.01).map((w) => w.height)).toEqual([2.65, 2.65]);
    }
  });

  it('a part over all but 0.1 m of each end of a wall leaves the storey above where it is', () => {
    for (const home of HOMES) {
      const s = house(home);
      // On the south and west walls; 0.2 m inside the others.
      const at = plan(home);
      const corners: XY[] = [[0, 0], [7.8, 0], [7.8, 5.8], [0, 5.8]];
      s.getState().addElements(ring(at, 'U', [0, 8], 1, 2.4, s.getState().zones[0]!.id).map((w, i) => {
        const line = [at(corners[i]!, 1), at(corners[(i + 1) % 4]!, 1)];
        const width = Math.hypot(line[1]!.x - line[0]!.x, line[1]!.y - line[0]!.y);
        return { ...w, coordinates: line, width, area: width * 2.4 };
      }) as never);
      const bases = () => (all(s) as BuildingElementOpaque[]).filter((e) => e.name.startsWith('U ')).map((e) => e.base_height);
      expect(bases()).toEqual([2.65, 2.65, 2.65, 2.65]);
      part(s, home, { kind: 'conservatory' }, [0.1, 7.9]);
      expect(bases()).toEqual([2.65, 2.65, 2.65, 2.65]);
    }
  });

  it('the end of a wall past a part and past the storey above has no floor zone', () => {
    for (const home of HOMES) {
      const s = house(home);
      room(s, home, [2, 7.82]);
      part(s, home, { kind: 'conservatory', roof: 'flat' }, [0.1, 7.9]);
      const end = () => faces(s, home).at(-1)!.at(7.95).top;
      expect(end()).toBeCloseTo(2.4, 3);
      s.getState().removeElements(all(s).filter((e) => e.name.startsWith('U ')).map((e) => e.id));
      expect(end()).toBeCloseTo(2.4, 3);
    }
  });

  it.each([0.05, 0.12, 0.2, 0.3])('every wall of a storey with one side %s m inside the wall below has one base', (inset) => {
    for (const home of HOMES) {
      const s = house(home);
      room(s, home, [inset, 8]);
      expect((all(s) as BuildingElementOpaque[]).filter((e) => e.name.startsWith('U ')).map((e) => e.base_height)).toEqual([2.65, 2.65, 2.65, 2.65]);
    }
  });
});

// As the address estimate writes a home: the part at the ceiling height, the walls at it too, and the room in the roof as its
// measurements. The open draws the room, which gives the walls the floor zone.
describe('a room in the roof that the open draws from its measurements', () => {
  const PARTS: Array<[string, Part, Span]> = [
    ['a flat roof', { kind: 'conservatory', roof: 'flat', wallHeight: 2.4 }, [2, 5]], ['a flat roof, to the end of the wall', { kind: 'conservatory', roof: 'flat', wallHeight: 2.4 }, [0, 5]],
    ['a flat roof, on the whole wall', { kind: 'conservatory', roof: 'flat', wallHeight: 2.4 }, [0, 8]], ['no roof', { kind: 'conservatory', wallHeight: 2.4 }, [2, 5]],
    ['a pitched roof', { kind: 'conservatory', roof: 'dual', wallHeight: 1.6 }, [2, 5]], ['a bay', { kind: 'bay', wallHeight: 2.4 }, [2, 5]],
  ];
  const estimate = (home: Home, drawn: Part | null, at: Span, separated = false) => {
    const s = house(home);
    if (drawn) part(s, home, drawn, at);
    if (separated) redraw(s, { conservatoryType: 'separated' });
    const { x, y } = plan(home)([4, 3], 0);
    ok(drawRoofPart(s.getState(), { level: 0, at: { x, y }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, pitchChoice: 40 } as never));
    const live = open(s);
    // The file: no plane of the room's roof, no floor zone on the walls and no wall over the part that it would make.
    const anchor = all(s).find((e) => getHemieBundle(e)?.kind === 'roof' && !getHemieBundle(e)!.part && getHemieBundle(e)!.parameters)!;
    const bundle = getHemieBundle(anchor)!.bundle_id;
    const eaves = drawn?.roof !== 'dual';
    const keep = all(s).filter((e) => e.id === anchor.id || !(getHemieBundle(e)?.bundle_id === bundle || (eaves && getHostSplit(e)?.piece === 'strip')));
    s.getState().writeAs('derived', () => s.setState({ elementIds: keep.map((e) => e.id), elementsById: Object.fromEntries(keep.map((e) => {
      if (e.id === anchor.id) return [e.id, { ...e, coordinates: [] } as Element];
      const wall = e as BuildingElementOpaque;
      if (!/^G [SENW]/.test(e.name)) return [e.id, e];
      const height = Math.round((wall.height - 0.25) * 1000) / 1000;
      return [e.id, { ...e, height, area: height * wall.width! } as Element];
    })) }));
    return { live, opened: open(s) };
  };
  const open = (s: GeometryStoreApi) => {
    const next = createGeometryStore({ defaultDefaultsPath: null });
    const { notices, warnings } = next.getState().loadFromCSV(s.getState().generateCSV({ allowUnresolvedMigration: true }).replace(/^VulcanWriter,.*\n/m, ''));
    return { s: next, notices, warnings };
  };

  it.each(PARTS.flatMap(([title, drawn, at]) => HOMES.map((home) => ({ title: `${title}, ${home.bearing}°${home.reversed ? ', reversed' : ''}`, drawn, at, home }))))('draws the wall over the part, as the editor does, and says so: $title', ({ drawn, at, home }) => {
    const { live, opened } = estimate(home, drawn, at);
    check(opened.s, home, [0, 8], 'opened');
    expect(strip(opened.s, home)).toBeGreaterThan(0.5);
    expect(strip(opened.s, home)).toBeCloseTo(strip(live.s, home), 1);
    if (drawn.roof !== 'dual') expect(opened.notices.join(' ')).toMatch(/drew Roof 1 from its measurements and raised the walls.* and drew G S over the (conservatory|bay)/);
    expect(opened.warnings).toEqual([]);
    expect(reopen(opened.s)).toBeTruthy();
    unchanged(opened.s, () => redraw(opened.s));
  });

  it('draws no wall over a separated conservatory, whose wall stays whole', () => {
    for (const home of HOMES) {
      const { opened } = estimate(home, { kind: 'conservatory', roof: 'flat', wallHeight: 2.4 }, [2, 5], true);
      check(opened.s, home, [0, 8], 'opened');
      expect(faces(opened.s, home)).toHaveLength(1);
      expect(opened.notices.join(' ')).not.toContain('over the conservatory');
    }
  });
});

// Writer 41 and before gave each piece of the split wall one top, or a slope from the one height to the other.
describe('a model an earlier version saved', () => {
  const CLEAR = 2.4;
  const UNDER = 2.65;
  /** Gives each piece the top from `first` to `last` (m over the wall's foot), and drops a wall over the part whose foot is above that. */
  const spoil = (s: GeometryStoreApi, [first, last]: [number, number], takes: (e: Element) => boolean = () => true) => {
    const { elementsById, elementIds } = s.getState();
    const next = { ...elementsById };
    for (const w of pieces(s).filter(takes)) {
      const foot = w.base_height!;
      const bottom = readProfiledLineFace(w.extra_json)?.bottom_profile ?? [{ t: 0, h: 0 }, { t: 1, h: 0 }];
      if (Math.min(first, last) - foot <= Math.max(...bottom.map((q) => q.h))) { delete next[w.id]; continue; }
      const { geometry_face: _, ...extra } = w.extra_json as Record<string, unknown>;
      const level = first === last && bottom.every((q) => q.h === 0);
      const top = [{ t: 0, h: first - foot }, { t: 1, h: last - foot }];
      const height = profiledFaceMeanHeight(top, bottom);
      next[w.id] = { ...w, height, area: height * w.width!, extra_json: level ? extra : { ...extra, geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom } } } as unknown as Element;
    }
    // As a file holds it: the editor does not follow it.
    s.getState().writeAs('derived', () => s.setState({ elementsById: next, elementIds: elementIds.filter((id) => next[id]) }));
  };
  const open = (s: GeometryStoreApi, writer: number) => {
    const next = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = next.getState().loadFromCSV(withWriterRow(s.getState().generateCSV({ allowUnresolvedMigration: true }), writer));
    return { s: next, lines: notices.flatMap((n) => n.split('\n')).filter((line) => /[GUT] S/.test(line) && !/orientation|needs a check/.test(line)) };
  };
  const wrong = (s: GeometryStoreApi, home: Home, over: Span) => { try { check(s, home, over, ''); return false; } catch { return true; } };
  const drawnRight = (home: Home, over: Span, at: Span, drawn: Part) => {
    const s = house(home);
    room(s, home, over);
    part(s, home, drawn, at);
    return open(s, 42).s;
  };
  const strips = (e: Element) => getHostSplit(e)?.piece === 'strip';
  /** Each element that differs from `s` as saved once `opened`, with the fields that do; a wall's height, area, base and face are one field, `height`. */
  const changes = (s: GeometryStoreApi, opened: GeometryStoreApi) => {
    const fields = (x: GeometryStoreApi) => new Map(all(x).map((e) => {
      const { id: _id, _v, zoneId: _zone, floorId: _floor, height, area, base_height, extra_json, ...rest } = e as Element & Record<string, unknown>;
      const { geometry_face, ...extra } = (extra_json ?? {}) as Record<string, unknown>;
      const wall = e.coordinates.length === 2 && !e.parent_element;
      return [e.name, { ...rest, ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [`extra ${key}`, value])), height: { height, area, base_height, geometry_face }, ...(wall ? {} : { opening: [height, area, base_height, geometry_face] }) } as Record<string, unknown>];
    }));
    const [was, now] = [fields(open(s, 42).s), fields(opened)];
    return Object.fromEntries([...new Set([...was.keys(), ...now.keys()])].flatMap((name) => {
      const [a, b] = [was.get(name), now.get(name)];
      if (!a || !b) return [[name, [a ? 'gone' : 'added']]];
      const differ = Object.keys({ ...a, ...b }).filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
      return differ.length ? [[name, differ]] : [];
    })) as Record<string, string[]>;
  };
  /** What an open may do: a wall's height, and the wall over the part. */
  const onlyHeights = (changed: Record<string, string[]>) => Object.entries(changed).filter(([name, fields]) => fields.join() !== 'height' && !(fields.join() === 'added' && / over the (bay|conservatory)/.test(name)));

  it.each(all4)('has the right wall over and beside the part once opened, each wall listed once: $title', ({ at, over, area, home, drawn }) => {
    const spoils: Array<[string, [number, number], ((e: Element) => boolean)?]> = [
      ['no floor zone', [CLEAR, CLEAR]], ['the floor zone on every piece', [UNDER, UNDER]], ['no floor zone over the part', [CLEAR, CLEAR], strips],
      ['the floor zone over the part', [UNDER, UNDER], strips], ['a slope up over the part', [CLEAR, UNDER], strips], ['a slope down over the part', [UNDER, CLEAR], strips],
    ];
    for (const [label, tops, takes] of spoils) {
      const s = drawnRight(home, over, at, drawn);
      const right = walls(s);
      spoil(s, tops, takes);
      const { s: opened, lines } = open(s, 41);
      const whole = ([from, to]: Span) => from === 0 && to === 8;
      if (whole(over) && tops[1] === CLEAR && tops[0] === CLEAR && (!takes || whole(at))) {
        // One level top at the ceiling height, that should be level: the file does not say who set it.
        expect(lines, label).toEqual([]);
        check(opened, home, null, label);
        continue;
      }
      expect(onlyHeights(changes(s, opened)), label).toEqual([]);
      const mean = (name: string, from: typeof right) => from[name]?.size[1] ?? 0;
      if (Object.keys(right).some((name) => !walls(s)[name]) && !Object.keys(walls(s)).some((name) => mean(name, right) > mean(name, walls(s)) + 0.005)) {
        // The file has no wall over the part and no wall is higher now: the assessor may have deleted it.
        expect(strip(opened, home), label).toBeCloseTo(strip(s, home), 1);
        continue;
      }
      check(opened, home, over, label);
      expect(strip(opened, home), label).toBeCloseTo(area, 1);
      // Each wall that was wrong has one line, and a right one none.
      const was = walls(s);
      const names = lines.map((line) => line.replace(/ (height |area |\([\d.]+ m²).*/, ''));
      expect(new Set(names).size, `${label}: ${lines.join('; ')}`).toBe(names.length);
      if (wrong(s, home, over)) expect(names.length, label).toBeGreaterThan(0);
      for (const [name, { size, face }] of Object.entries(right)) {
        if (was[name] && JSON.stringify([size[1], face]) === JSON.stringify([was[name]!.size[1], was[name]!.face])) expect(names, label).not.toContain(name);
      }
      expect(open(opened, 41).lines, label).toEqual([]);
      // The open keeps the saved walls to the millimetre they were saved at, so a later draw may move an end by one.
      const drawnNames = Object.keys(walls(opened));
      redraw(opened);
      expect(Object.keys(walls(opened)), label).toEqual(drawnNames);
      check(opened, home, over, label);
    }
  });

  it('changes no more than the heights and the wall over the part: what the assessor set, moved or deleted stays', () => {
    for (const home of HOMES) {
      for (const drawn of [{ kind: 'bay', wallHeight: 2.4 }, { kind: 'conservatory', wallHeight: 2.4 }] as Part[]) {
        for (const noEnd of [false, true]) {
          // The storey goes 1 m past the part, so the open makes the other end higher there.
          const s = drawnRight(home, home.reversed ? [1, 5] : [2, 6], [2, 5], drawn);
          spoil(s, [CLEAR, CLEAR]);
          const role = (e: Element) => getHemieBundle(e)?.role ?? '';
          const isEnd = (e: Element) => !!getHostSplit(e) && !getHostSplit(e)!.host;
          const window = all(s).find((e) => /^(front|left)-(window|glazing)$/.test(role(e)))!;
          const side = all(s).find((e) => role(e) === 'right-wall')!;
          const gone = all(s).filter((e) => e.id === side.id || e.parent_element === side.name || (noEnd && isEnd(e))).map((e) => e.id);
          const moved = (e: Element, by: number) => {
            const [a, b] = e.coordinates as [Element['coordinates'][number], Element['coordinates'][number]];
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            return e.coordinates.map((q) => ({ ...q, x: q.x + ((b.x - a.x) / length) * by, y: q.y + ((b.y - a.y) / length) * by }));
          };
          const edits: Array<[(e: Element) => boolean, (e: Element) => Partial<Element>]> = [
            [isEnd, (e) => ({ coordinates: moved(e, 0.2), extra_json: { ...e.extra_json, thermal_resistance_construction: 3.33 } })],
            [(e) => e.id === window.id, (e) => ({ base_height: 1, coordinates: moved(e, 0.05) }) as Partial<Element>],
            [(e) => role(e) === 'partition', (e) => ({ extra_json: { ...e.extra_json, thermal_resistance_construction: 1.11 } })],
          ];
          s.getState().writeAs('derived', () => s.setState((now) => ({
            elementsById: Object.fromEntries(Object.entries(now.elementsById).filter(([id]) => !gone.includes(id)).map(([id, e]) => [id, edits.reduce((el, [takes, edit]) => (takes(e) ? { ...el, ...edit(e) } as Element : el), e)])),
            elementIds: now.elementIds.filter((id) => !gone.includes(id)),
          })));
          const { s: opened } = open(s, 41);
          const over = `G S over the ${drawn.kind}`;
          // With the other end deleted, no wall is higher now, and no wall over the part is added.
          const end = pieces(s).find(isEnd)?.name;
          expect(changes(s, opened)).toEqual(end ? { [end]: ['height'], [over]: ['added'] } : {});
          expect(strip(opened, home)).toBeCloseTo(end ? 0.75 : 0, 2);
          const next = createGeometryStore({ defaultDefaultsPath: null });
          const { notices } = next.getState().loadFromCSV(withWriterRow(s.getState().generateCSV({ allowUnresolvedMigration: true }), 41));
          const saved = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(withWriterRow(s.getState().generateCSV({ allowUnresolvedMigration: true }), 42)).notices;
          expect(notices.flatMap((n) => n.split('\n')).filter((line) => !saved.join('\n').includes(line) && !line.startsWith('Opening the model updated'))).toEqual(end ? [expect.stringContaining(`${end} height`), expect.stringContaining(`${over} (0.75 m²) is added`)] : []);
        }
      }
    }
  });

  it('a wall lowered to under the top of the part\'s roof keeps a face that Vulcan can draw', () => {
    for (const home of HOMES) {
      // As an earlier editor saved it: the floor zone on every piece, with the storey over 0 to 3 m only.
      const s = drawnRight(home, [0, 8], [2, 5], { kind: 'conservatory', roof: 'dual', wallHeight: 2 });
      const over = ring(plan(home), 'U', [0, 3], 1, UNDER, s.getState().zones[0]!.id).map((e) => ({ ...e, id: e.name }) as unknown as Element);
      s.getState().writeAs('derived', () => s.setState((now) => {
        const kept = now.elementIds.filter((id) => !now.elementsById[id]!.name.startsWith('U '));
        return { elementsById: Object.fromEntries([...kept.map((id) => now.elementsById[id]!).map((e) => (/^G [EN]$/.test(e.name) ? { ...e, height: CLEAR, area: (e as BuildingElementOpaque).width! * CLEAR } as Element : e)), ...over].map((e) => [e.id, e])), elementIds: [...kept, ...over.map((e) => e.id)] };
      }));
      const { s: opened, lines } = open(s, 41);
      expect(onlyHeights(changes(s, opened))).toEqual([]);
      expect(lines.some((line) => line.startsWith('G S over the conservatory height'))).toBe(true);
      for (const e of pieces(opened).filter(strips)) {
        const face = readProfiledLineFace(e.extra_json);
        expect(face && wallFaceProblem(face.top_profile, face.bottom_profile, 1), e.name).toBeNull();
        expect((e as BuildingElementOpaque).area, e.name).toBeGreaterThan(0);
      }
      for (const name of Object.keys(changes(s, opened))) expect(lines.some((line) => line.startsWith(name)), name).toBe(true);
    }
  });

  it('a wall drawn again gives its other end its own type and construction', () => {
    for (const home of HOMES) {
      for (const type of ['BuildingElementOpaque', 'BuildingElementPartyWall'] as const) {
        const s = house(home);
        part(s, home, { kind: 'bay' }, [2, 5]);
        const end = all(s).find((e) => getHostSplit(e)?.piece === 'end')!;
        const host = all(s).find((e) => getHostSplit(e)?.host)!;
        s.getState().writeAs('derived', () => s.setState((now) => ({ elementsById: { ...now.elementsById,
          [end.id]: { ...end, type, extra_json: { ...end.extra_json, thermal_resistance_construction: 3.33 } } as Element,
          [host.id]: { ...host, extra_json: { ...host.extra_json, thermal_resistance_construction: 2.5 } } as Element } })));
        redraw(s, { openingWidth: 2.6 });
        expect(s.getState().elementsById[end.id]).toMatchObject({ type: 'BuildingElementOpaque', extra_json: { thermal_resistance_construction: 2.5 } });
      }
    }
  });

  it('leaves out a wall over a part that the assessor deleted, where the open makes no wall higher', () => {
    for (const home of HOMES) {
      for (const drawn of [{ kind: 'bay' }, { kind: 'conservatory', roof: 'flat' }] as Part[]) {
        const s = drawnRight(home, [0, 8], [2, 5], drawn);
        const gone = pieces(s).filter(strips).map((e) => e.id);
        expect(gone).toHaveLength(1);
        s.getState().writeAs('derived', () => s.setState((now) => ({
          elementsById: Object.fromEntries(Object.entries(now.elementsById).filter(([id]) => !gone.includes(id))), elementIds: now.elementIds.filter((id) => !gone.includes(id)),
        })));
        const { s: opened, lines } = open(s, 41);
        expect(changes(s, opened)).toEqual({});
        expect(lines).toEqual([]);
      }
    }
  });

  it('keeps a height or a top that the assessor set, and all of them in a file this version saved', () => {
    for (const home of HOMES) {
      for (const tops of [[2.5, 2.5], [2.4, 3], [3, 2.65]] as Array<[number, number]>) {
        for (const takes of [strips, (e: Element) => getHostSplit(e)!.piece === 'end']) {
          const s = drawnRight(home, [4, 8], [2, 5], { kind: 'conservatory', roof: 'flat' });
          spoil(s, tops, takes);
          const { s: opened, lines } = open(s, 41);
          expect(lines).toEqual([]);
          expect(walls(reopen(opened))).toEqual(Object.fromEntries(Object.entries(walls(opened)).map(([name, wall]) => [name, { ...wall, id: expect.any(String) }])));
          expect(faces(opened, home).map((f) => f.at((f.span[0] + f.span[1]) / 2).top)).toEqual(faces(s, home).map((f) => expect.closeTo(f.at((f.span[0] + f.span[1]) / 2).top, 2)));
        }
      }
      const s = drawnRight(home, [4, 8], [2, 5], { kind: 'conservatory', roof: 'flat' });
      spoil(s, [UNDER, UNDER], strips);
      expect(open(s, 42).lines).toEqual([]);
      // No floor is over the wall: the file does not say whether the assessor made it 2.65 m high.
      const bare = house(home);
      part(bare, home, { kind: 'conservatory', roof: 'flat' }, [2, 5]);
      spoil(bare, [UNDER, UNDER]);
      expect(open(bare, 41).lines).toEqual([]);
    }
  });

  it('keeps a level wall that should be level: the file does not say who set its height', () => {
    for (const home of HOMES) {
      // One wall, or a wall split for a part, at the ceiling height under a storey over all of it.
      for (const drawn of [null, { kind: 'conservatory', roof: 'flat' }] as Array<Part | null>) {
        const s = house(home);
        room(s, home, [0, 8]);
        if (drawn) part(s, home, drawn, [2, 5]);
        const typed = open(s, 42).s;
        spoil(typed, [CLEAR, CLEAR]);
        const { s: opened, lines } = open(typed, 41);
        expect(lines).toEqual([]);
        expect(faces(opened, home).map((f) => f.at((f.span[0] + f.span[1]) / 2).top)).toEqual(faces(typed, home).map(() => expect.closeTo(CLEAR, 3)));
      }
    }
  });

  it('keeps the floor zone under a storey with one corner 0.1 m inside the walls below', () => {
    for (const home of HOMES) {
      const s = house(home);
      room(s, home, [0, 8]);
      const at = plan(home);
      const corner = at([0, 0], 1);
      const inside = at([0.1, 0.1], 1);
      s.getState().writeAs('derived', () => s.setState((now) => ({ elementsById: Object.fromEntries(Object.entries(now.elementsById).map(([id, e]) => [id, e.name.startsWith('U ')
        ? { ...e, coordinates: e.coordinates.map((p) => (Math.hypot(p.x - corner.x, p.y - corner.y) < 0.01 ? inside : p)) } as Element : e])) })));
      const heights = (x: GeometryStoreApi) => Object.fromEntries((all(x) as BuildingElementOpaque[]).filter((e) => /^[GU] /.test(e.name)).map((e) => [e.name, [e.height, e.base_height, e.extra_json?.geometry_face]]));
      expect(heights(s)).toMatchObject({ 'G S': [UNDER, 0, undefined], 'G W': [UNDER, 0, undefined] });
      const { s: opened, lines } = open(s, 41);
      expect(heights(opened)).toEqual(heights(s));
      expect(lines).toEqual([]);
      // The editor's own rule gives the same.
      for (const name of ['G S', 'G W']) opened.getState().applyStoreyWallShape(all(opened).find((e) => e.name === name)!.id);
      expect(heights(opened)).toEqual(heights(s));
    }
  });

  it('changes no wall that no part splits, and none beside a storey that stands at the ceiling height', () => {
    for (const home of HOMES) {
      for (const drawn of [null, { kind: 'conservatory', roof: 'flat' }] as Array<Part | null>) {
        const s = house(home);
        if (drawn) part(s, home, drawn, [2, 5]);
        const over = ring(plan(home), 'U', [1, 7], 1, CLEAR, s.getState().zones[0]!.id);
        s.getState().writeAs('derived', () => s.setState((now) => ({
          elementsById: { ...now.elementsById, ...Object.fromEntries(over.map((e) => [e.name, { ...e, id: e.name } as unknown as Element])) }, elementIds: [...now.elementIds, ...over.map((e) => e.name)],
        })));
        const { s: opened, lines } = open(s, 41);
        expect(lines).toEqual([]);
        check(opened, home, null, 'opened');
      }
    }
  });

  it('says nothing of a wall of no length, which HEM does not see', () => {
    for (const home of HOMES) {
      const s = drawnRight(home, [4, 8], [0, 8], { kind: 'conservatory', roof: 'flat' });
      spoil(s, [CLEAR, CLEAR]);
      const { s: opened, lines } = open(s, 41);
      check(opened, home, [4, 8], 'opened');
      expect(lines).toEqual([expect.stringContaining('G S over the conservatory height')]);
    }
  });

  it('the wall between two over the part that the floor above joins, beside them as saved', () => {
    for (const home of HOMES) {
      const s = open(house(home), 42).s;
      part(s, home, { kind: 'conservatory', roof: 'dual', wallHeight: 2 }, [2, 5]);
      expect(pieces(s).filter(strips)).toHaveLength(2);
      const over = ring(plan(home), 'U', [2, 5], 1, UNDER, s.getState().zones[0]!.id);
      s.getState().writeAs('derived', () => s.setState((now) => ({
        elementsById: { ...now.elementsById, ...Object.fromEntries(over.map((e) => [e.name, { ...e, id: e.name } as unknown as Element])) }, elementIds: [...now.elementIds, ...over.map((e) => e.name)],
      })));
      const { s: opened, lines } = open(s, 41);
      check(opened, home, [2, 5], 'joined');
      expect(onlyHeights(changes(s, opened))).toEqual([]);
      expect(pieces(opened).filter(strips)).toHaveLength(3);
      expect(lines.filter((line) => line.startsWith('G S'))).toEqual([expect.stringContaining('G S over the conservatory height'), expect.stringContaining('G S over the conservatory (2) height'), expect.stringMatching(/^G S over the conservatory \(3\) .* is added/)]);
      expect(open(opened, 41).lines).toEqual([]);
    }
  });

  it('takes a wall that stood on it up with it', () => {
    for (const home of HOMES) {
      const s = drawnRight(home, [2, 5], [2, 5], { kind: 'conservatory', roof: 'flat' });
      spoil(s, [CLEAR, CLEAR]);
      const upper = all(s).find((e) => e.name === 'U S')!;
      s.getState().writeAs('derived', () => s.setState((now) => ({ elementsById: { ...now.elementsById, [upper.id]: { ...upper, base_height: CLEAR } as Element } })));
      const { s: opened, lines } = open(s, 41);
      expect(all(opened).find((e) => e.name === 'U S')).toMatchObject({ base_height: UNDER });
      expect(lines.filter((line) => line.startsWith('U S'))).toEqual([expect.stringContaining('U S base height changed from 2.4 m to 2.65 m, because the wall under it now has the floor zone')]);
    }
  });

  it('on the storey above the ground storey', () => {
    for (const home of HOMES) {
      const s = house(home);
      room(s, home, [0, 8]);
      const at = plan(home);
      const top = ring(at, 'T', [4, 8], 2, 5.05, s.getState().zones[0]!.id);
      s.getState().addElements(top as never);
      const host = all(s).find((e) => e.name === 'U S') as BuildingElementOpaque;
      ok(drawHemieBundle(s.getState(), 'bay', host, { centre: 6, openingWidth: 3, depth: 0.6, wallHeight: 1.8, frontWindow: {} } as never, undefined, false));
      const now = () => Object.fromEntries((all(s) as BuildingElementOpaque[]).filter((e) => /^[UT] S/.test(e.name)).map((e) => [e.name, [e.height, e.base_height]]));
      const right = now();
      const over = pieces(s).find(strips)!;
      const { elementsById } = s.getState();
      const low = over.height! - 0.25;
      s.getState().writeAs('derived', () => s.setState({ elementsById: { ...elementsById, [over.id]: { ...over, height: low, area: low * over.width! } as Element } }));
      const { s: opened, lines } = open(s, 41);
      expect(Object.fromEntries((all(opened) as BuildingElementOpaque[]).filter((e) => /^[UT] S/.test(e.name)).map((e) => [e.name, [e.height, e.base_height]]))).toEqual(right);
      expect(lines).toEqual([expect.stringContaining(`${over.name} height changed from`)]);
    }
  });
});
