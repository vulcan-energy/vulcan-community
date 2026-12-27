// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Homes with heated slopes drawn by hand, each as an assessor draws it, with its values worked out by hand. A house of
// 10 x 6 m with 2.5 m storeys and slopes at 45 degrees unless its name says otherwise: the ridge is 3 m above the eaves,
// so the space under the slopes is 60 x 3 / 2 = 90 m3.

import { profiledFaceMeanHeight } from '../../profileLineFace';

type P = [number, number];
/** An element as the editor adds it, without its zone. */
export type Spec = Record<string, unknown> & { name: string; coordinates: Array<{ x: number; y: number; z: number }> };

const ring = (points: P[], z: number) => points.map(([x, y]) => ({ x, y, z }));
export const rect = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** `height`: a square wall's, or that of a profiled one (`top`) at its highest, which the editor holds at its mean height. */
export const wall = (name: string, a: P, b: P, z: number, base: number, height: number, top?: P[]): Spec => ({
  name, type: 'BuildingElementOpaque', pitch: 90, orientation360: (Math.atan2(b[1] - a[1], a[0] - b[0]) * 180 / Math.PI + 360) % 360,
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: top ? Math.round(profiledFaceMeanHeight(top.map(([t, h]) => ({ t, h }))) * 100) / 100 : height, base_height: base, u_value: 0.3, is_external_door: false, coordinates: ring([a, b], z),
  extra_json: top ? { geometry_face: { kind: 'profiled-line-face', top_profile: top.map(([t, h]) => ({ t, h })), bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } : {},
});
export const box = (p: string, plan: P[], z: number, base: number, height: number) => plan.map((a, i) => wall(`${p}${i}`, a, plan[(i + 1) % plan.length]!, z, base, height));
export const slope = (name: string, plan: P[], z: number, base: number, more: Record<string, unknown> = {}): Spec => ({
  name, type: 'BuildingElementOpaque', pitch: 45, is_unheated_pitched_roof: false, width: 10, height: 3 * Math.SQRT2, orientation360: 0, base_height: base, u_value: 0.2, coordinates: ring(plan, z), extra_json: {}, ...more,
});
const S: P[] = rect(0, 0, 10, 3);
const N: P[] = [[10, 6], [0, 6], [0, 3], [10, 3]];
export const slopes = (z: number, base: number, more?: Record<string, unknown>) => [slope('S', S, z, base, more), slope('N', N, z, base, more)];
export const gables = (knee: number, z = 1, base = 2.5) => [wall('gable W', [0, 6], [0, 0], z, base, knee + 3, [[0, knee], [0.5, knee + 3], [1, knee]]), wall('gable E', [10, 0], [10, 6], z, base, knee + 3, [[0, knee], [0.5, knee + 3], [1, knee]])];
export const ground = (name: string, plan: P[], area: number): Spec => ({ name, type: 'BuildingElementGround', pitch: 180, area, floor_type: 'Slab_no_edge_insulation', coordinates: ring(plan, 0) });
export const floorAt = (name: string, plan: P[], z: number, area: number): Spec => ({ name, type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, area, u_value: 1, coordinates: ring(plan, z) });
export const flat = (name: string, plan: P[], base: number): Spec => ({ ...slope(name, plan, 1, base), pitch: 0, is_unheated_pitched_roof: undefined });
export const HOUSE = rect(0, 0, 10, 6);
export const storey = [...box('W', HOUSE, 0, 0, 2.5), ground('Ground', HOUSE, 60)];
export const second = [...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', HOUSE, 1, 60)];
/** Knee walls `s` m in from the eaves under slopes that run to the eaves, with the gables between them. */
const setIn = (s: number) => [wall('knee S', [0, s], [10, s], 1, 2.5, s), wall('knee N', [10, 6 - s], [0, 6 - s], 1, 2.5, s),
  wall('gable W', [0, 6 - s], [0, s], 1, 2.5, 3, [[0, s], [0.5, 3], [1, s]]), wall('gable E', [10, s], [10, 6 - s], 1, 2.5, 3, [[0, s], [0.5, 3], [1, s]])];
/** Knee walls `k` m high on the house walls, the slopes raised on them. */
const raised = (k: number) => [wall('knee S', [0, 0], [10, 0], 1, 2.5, k), wall('knee N', [10, 6], [0, 6], 1, 2.5, k), ...slopes(1, 2.5 + k), ...gables(k)];

const S1: P[] = [[0, 0], [10, 0], [10, 6], [0, 6]];
const hip = () => [slope('HS', [[0, 0], [10, 0], [7, 3], [3, 3]], 1, 2.5), slope('HN', [[10, 6], [0, 6], [3, 3], [7, 3]], 1, 2.5), slope('HW', [[0, 6], [0, 0], [3, 3]], 1, 2.5), slope('HE', [[10, 0], [10, 6], [7, 3]], 1, 2.5)];
const attic = floorAt('Attic', HOUSE, 1, 60);
const loft = floorAt('Loft', HOUSE, 2, 60);
const cold = { is_unheated_pitched_roof: true };
const setInFloor = (s: number) => floorAt('Attic', rect(0, s, 10, 6 - s), 1, 10 * (6 - 2 * s));
/** A single-storey extension with a vaulted lean-to roof on the house's south wall, x0 to x1 and `d` m deep. */
const lean = (x0: number, x1: number, deg = 20, d = 5, over = 0): Spec[] => [wall('E0', [x0, -d], [x1, -d], 0, 0, 2.5), wall('E1', [x1, -d], [x1, 0], 0, 0, 2.5), wall('E3', [x0, 0], [x0, -d], 0, 0, 2.5), ground('E ground', rect(x0, -d, x1, 0), (x1 - x0) * d),
  slope('Lean', [[x0, -d], [x1, -d], [x1, over], [x0, over]], 1, 2.5, { pitch: deg, height: (d + over) / Math.cos((deg * Math.PI) / 180) })];
/** Its space: the plan times 2.5 m, and half the rise over it. */
const leanV = (x0: number, x1: number, deg = 20, d = 5) => (x1 - x0) * d * (2.5 + (d * Math.tan((deg * Math.PI) / 180)) / 2);

const EIGHT = rect(0, 0, 10, 8);
const cat: Spec[] = [...box('W', EIGHT, 0, 0, 2.5), ground('Ground', EIGHT, 80), floorAt('First floor', EIGHT, 1, 80),
  wall('U front', [0, 0], [10, 0], 1, 2.5, 2.5), wall('U knee', [10, 8], [0, 8], 1, 2.5, 0.5),
  wall('U W', [0, 8], [0, 0], 1, 2.5, 2.5, [[0, 0.5], [0.25, 2.5], [1, 2.5]]), wall('U E', [10, 0], [10, 8], 1, 2.5, 2.5, [[0, 2.5], [0.75, 2.5], [1, 0.5]]),
  slope('S', rect(0, 0, 10, 3), 1, 5), slope('N', [[10, 8], [0, 8], [0, 3], [10, 3]], 1, 3, { height: 5 * Math.SQRT2 })];
const gallery: Spec[] = [...storey, ...slopes(1, 2.5), ...gables(0), wall('knee S', [0, 1.2], [5, 1.2], 1, 2.5, 1.2), wall('knee N', [5, 4.8], [0, 4.8], 1, 2.5, 1.2), floorAt('Attic', rect(0, 1.2, 5, 4.8), 1, 18)];
const extension = [wall('E0', [3, -5], [7, -5], 0, 0, 2.5), wall('E1', [7, -5], [7, 0], 0, 0, 2.5), wall('E3', [3, 0], [3, -5], 0, 0, 2.5)];
const coldHouse: Spec[] = [...storey, ...second, ...slopes(2, 5, cold)];
const loftRoom: Spec[] = [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5), loft];
const lantern = [slope('LS', [[4, 2.5], [6, 2.5], [5.5, 3], [4.5, 3]], 1, 2.5, { height: 0.5 * Math.SQRT2 }), slope('LN', [[6, 3.5], [4, 3.5], [4.5, 3], [5.5, 3]], 1, 2.5, { height: 0.5 * Math.SQRT2 }),
  slope('LW', [[4, 3.5], [4, 2.5], [4.5, 3]], 1, 2.5, { height: 0.5 * Math.SQRT2 }), slope('LE', [[6, 2.5], [6, 3.5], [5.5, 3]], 1, 2.5, { height: 0.5 * Math.SQRT2 })];
const hipRoom = (s: number) => {
  const plan = rect(s, s, 10 - s, 6 - s);
  const [long, wide, rise] = [10 - 2 * s, 6 - 2 * s, 3 - s];
  // The room is its knee walls' height over its floor, and the hipped roof over them.
  return { plan, area: long * wide, volume: s * long * wide + (rise * wide * (2 * long + (long - wide))) / 6 };
};
const deepAttic: Spec[] = [...box('W', EIGHT, 0, 0, 2.5), ground('Ground', EIGHT, 80), floorAt('Attic', EIGHT, 1, 80)];
const MANSARD_FOOT = 2.2 / Math.tan((70 * Math.PI) / 180);
const mansardLow = (name: string, plan: P[]) => slope(name, plan, 1, 2.5, { pitch: 70, height: 2.2 / Math.sin((70 * Math.PI) / 180) });
const top31 = { pitch: 31, height: (4 - MANSARD_FOOT) / Math.cos((31 * Math.PI) / 180) };
const CHALET = rect(0, 0, 10, 5);
const at35 = { pitch: 35, height: 2.5 / Math.cos((35 * Math.PI) / 180) };
const chalet: Spec[] = [...box('W', CHALET, 0, 0, 3.5), ground('Ground', CHALET, 50), slope('S', rect(0, 0, 10, 2.5), 1, 3.5, at35), slope('N', [[10, 5], [0, 5], [0, 2.5], [10, 2.5]], 1, 3.5, at35)];
const NINE = rect(0, 0, 10, 9);
const kitchen = (type: string): Spec[] => [...box('W', NINE, 0, 0, 2), ground('Ground', NINE, 90), floorAt('First floor', HOUSE, 1, 60), ...box('U', HOUSE, 1, 2, 3).filter((w) => !/[13]/.test(w.name)).map((w) => (w.name === 'U2' ? { ...w, type } : w)),
  // Its ends go up to the slopes: over F2 to 8 m, and over the kitchen from 5 m to its eaves.
  wall('U1', [10, 0], [10, 6], 1, 2, 6, [[0, 3], [0.5, 6], [1, 3]]), wall('U3', [0, 6], [0, 0], 1, 2, 6, [[0, 3], [0.5, 6], [1, 3]]), wall('K1', [10, 6], [10, 9], 1, 2, 3, [[0, 3], [1, 0]]), wall('K3', [0, 9], [0, 6], 1, 2, 3, [[0, 0], [1, 3]]), slope('S', S, 1, 5), slope('N', [[10, 9], [0, 9], [0, 3], [10, 3]], 1, 2, { height: 6 * Math.SQRT2 })];
const flatHome: Spec[] = [...box('U', HOUSE, 1, 2.5, 2.5), floorAt('Flat floor', HOUSE, 1, 60), ...slopes(2, 5), ...gables(0, 2, 5)];
const wing: Spec[] = [wall('G0', [3, -4], [7, -4], 0, 0, 4.5, [[0, 2.5], [0.5, 4.5], [1, 2.5]]), wall('G1', [7, -4], [7, 0], 0, 0, 2.5), wall('G3', [3, 0], [3, -4], 0, 0, 2.5), ground('Wing ground', rect(3, -4, 7, 0), 16),
  slope('Wing W', [[3, -4], [3, 0], [5, 2], [5, -4]], 1, 2.5), slope('Wing E', [[7, 0], [7, -4], [5, -4], [5, 2]], 1, 2.5)];
const mainCut = slope('S', [[0, 0], [3, 0], [5, 2], [7, 0], [10, 0], [10, 3], [0, 3]], 1, 2.5);
const mainN = slopes(1, 2.5)[1]!;
const holed: P[] = [[0, 0], [10, 0], [10, 6], [0, 6], [0, 4], [1, 4], [1, 1], [0, 1]];
const twoZones: Spec[] = [...box('W', HOUSE, 0, 0, 2.5), ground('Ground', rect(0, 0, 5, 6), 30), ground('Ground Z2', rect(5, 0, 10, 6), 30), ...slopes(1, 2.5), ...gables(0), floorAt('Attic', rect(0, 0, 5, 6), 1, 30)];
const EAST = /Z2|W1$/;
const UPSTAIRS = /^(U\d|First floor|Loft|S|N|gable .)$/;
const dormer: Spec[] = [...storey, ...slopes(1, 2.5), ...gables(0), attic, flat('Dr', rect(1, 3.2, 9, 5.7), 5.3)];
const dormerBack = (base: number): Spec[] => [...storey, ...slopes(1, 2.5), ...gables(0), attic, flat('Dr', rect(4, 1, 6, 2.1), 4.6),
  wall('Front', [4, 1], [6, 1], 1, base, 1.1), wall('Cheek W', [4, 2.1], [4, 1], 1, base, 0.55), wall('Cheek E', [6, 1], [6, 2.1], 1, base, 0.55)];
const third: Spec[] = [...box('T', HOUSE, 2, 5, 2.5), floorAt('Second floor', HOUSE, 2, 60)];
const INNER = rect(0.3, 0.3, 9.7, 5.7);
const twoPieces = [slope('S1', rect(0, 0, 5, 3), 1, 2.5), slope('S2', rect(5, 0, 10, 3), 1, 2.5), slope('N1', [[10, 6], [5, 6], [5, 3], [10, 3]], 1, 2.5), slope('N2', [[5, 6], [0, 6], [0, 3], [5, 3]], 1, 2.5)];
const piece = (a: number, b: number, name: string) => floorAt(name, rect(a, 1.2, b, 4.8), 1, (b - a) * 3.6);
const endWall = (flip: boolean): Spec[] => [...storey, ...slopes(1, 2.5), ...gables(0), flip ? wall('end', [6, 0], [6, 6], 1, 2.5, 3, [[0, 0], [0.5, 3], [1, 0]]) : wall('end', [6, 6], [6, 0], 1, 2.5, 3, [[0, 0], [0.5, 3], [1, 0]]), floorAt('Attic', rect(0, 0, 6, 6), 1, 36)];
const deepTwo: Spec[] = [...box('W', EIGHT, 0, 0, 2.5), ground('Ground', EIGHT, 80), ...box('U', EIGHT, 1, 2.5, 2.5), floorAt('First floor', EIGHT, 1, 80), wall('knee S', [0, 1], [10, 1], 2, 5, 1), wall('knee N', [10, 7], [0, 7], 2, 5, 1), floorAt('Loft', rect(0, 1, 10, 7), 2, 60)];
const wingFloor: P[] = [[0, 0], [3, 0], [3, -4], [7, -4], [7, 0], [10, 0], [10, 6], [0, 6]];

const lowCatslide: Spec[] = [...box('W', NINE, 0, 0, 2.4).map((w) => (w.name === 'W2' ? { ...w, height: 1.8 } : w)), ground('Ground', NINE, 90), floorAt('First floor', HOUSE, 1, 60),
  ...box('U', HOUSE, 1, 2.4, 2.4).map((w) => (w.name === 'U2' ? { ...w, type: 'BuildingElementAdjacentConditionedSpace' } : w)), slope('S', S, 1, 4.8), slope('N', [[10, 9], [0, 9], [0, 3], [10, 3]], 1, 1.8, { height: 6 * Math.SQRT2 })];

/** Values: a zone's floor area (m2) and volume (m3) each, then the ventilation zone height (m). */
export type Values = Readonly<{ zones: ReadonlyArray<readonly [number, number]>; height: number }>;
const one = (area: number, volume: number, height: number): Values => ({ zones: [[area, volume]], height });

export type Home = Readonly<{
  name: string;
  /** Worked out by hand. */
  truth: Values;
  specs: readonly Spec[];
  /** The elements of the second zone, by name. */
  zone2?: RegExp;
  /** What Vulcan gives where that is not the truth, and why. */
  known?: Readonly<{ gives: Values; why: string }>;
}>;

// --- A split level: the east half is one storey, 1.25 m up, under a vault.
const [WEST, EAST_HALF] = [rect(0, 0, 5, 6), rect(5, 0, 10, 6)];
const splitLevel = (z: number, floor: Spec): Spec[] => [...box('W', WEST, 0, 0, 2.5), ground('Ground W', WEST, 30), ...box('U', WEST, 1, 2.5, 2.5), floorAt('First floor W', WEST, 1, 30), flat('Roof W', WEST, 5),
  ...box('E', EAST_HALF, z, 1.25, 2.5).filter((e) => e.name !== 'E3'), floor, slope('S', rect(5, 0, 10, 3), 1, 3.75), slope('N', [[10, 6], [5, 6], [5, 3], [10, 3]], 1, 3.75)];
/** A cold bungalow with a vaulted extension of 5 x 6 m whose slab is `step` m off the house's. */
const steppedExtension = (step: number, floor: Record<string, unknown> = {}): Spec[] => [...storey, ...slopes(1, 2.5, cold).map((e) => ({ ...e, name: `cold ${e.name}` })), ...box('E', rect(10, 0, 15, 6), 0, step, 2.5).filter((e) => e.name !== 'E3'),
  { ...ground('Ground E', rect(10, 0, 15, 6), 30), ...floor }, slope('S', rect(10, 0, 15, 3), 1, 2.5 + step), slope('N', [[15, 6], [10, 6], [10, 3], [15, 3]], 1, 2.5 + step)];
// --- An L: the house, and a wing of 4 x 5 m on its north side whose ridge is 1 m lower.
const L_PLAN: P[] = [[0, 0], [10, 0], [10, 6], [4, 6], [4, 11], [0, 11]];
const lHome = [...box('W', L_PLAN, 0, 0, 2.5), ground('Ground', L_PLAN, 80), slope('S', S, 1, 2.5), slope('N', [[10, 6], [4, 6], [2, 4], [0, 6], [0, 3], [10, 3]], 1, 2.5),
  slope('Wing W', [[0, 11], [0, 6], [2, 4], [2, 11]], 1, 2.5), slope('Wing E', [[4, 6], [4, 11], [2, 11], [2, 4]], 1, 2.5)];
const lRoom: P[] = [[0, 1], [10, 1], [10, 5], [3, 5], [3, 11], [1, 11], [1, 5], [0, 5]];
const twoStoreys: Spec[] = [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5)];
/** Knee walls 1 m in on a bungalow, drawn `h` m high. */
const kneesDrawn = (h: number): Spec[] => [...storey, ...slopes(1, 2.5), ...gables(0), setInFloor(1), wall('knee S', [0, 1], [10, 1], 1, 2.5, h), wall('knee N', [10, 5], [0, 5], 1, 2.5, h)];
const partVault = [slope('S', rect(0, 0, 6, 3), 1, 2.5), slope('N', [[6, 6], [0, 6], [0, 3], [6, 3]], 1, 2.5)];
const TERRACE = rect(2, 1, 8, 5);
const setBack: Spec[] = [...storey, ...second, ...third, ...box('A', TERRACE, 3, 7.5, 1.5), floorAt('Attic', TERRACE, 3, 24), slope('S', rect(2, 1, 8, 3), 3, 9, { height: 2 * Math.SQRT2 }), slope('N', [[8, 5], [2, 5], [2, 3], [8, 3]], 3, 9, { height: 2 * Math.SQRT2 })];
const ashlar = (s: number) => [wall('knee S', [0, s], [10, s], 1, 2.5, s), wall('knee N', [10, 6 - s], [0, 6 - s], 1, 2.5, s)].map((e) => ({ ...e, type: 'BuildingElementAdjacentConditionedSpace' }));

const porch = [wall('P0', [4, -1.5], [6, -1.5], 0, 0, 2.2), wall('P1', [6, -1.5], [6, 0], 0, 0, 2.2), wall('P3', [4, 0], [4, -1.5], 0, 0, 2.2), ground('Porch floor', rect(4, -1.5, 6, 0), 3),
  slope('Porch roof', rect(4, -1.5, 6, 0), 0, 2.2, { pitch: 30, height: 1.5 / Math.cos(Math.PI / 6) })];
/** The split level with each floor drawn `d` m in from the walls. */
const splitIn = (d: number): Pick<Home, 'truth' | 'specs'> => {
  const [long, wide] = [5 - 2 * d, 6 - 2 * d];
  const [west, east] = [rect(d, d, 5 - d, 6 - d), rect(5 + d, d, 10 - d, 6 - d)];
  return {
    // Two storeys of 2.5 m, and 2.5 m with a vault that rises from d to 3 m each side of its ridge.
    truth: one(3 * long * wide, long * wide * 5 + long * 2 * (2.5 * (3 - d) + (9 - d * d) / 2), 6.75),
    specs: splitLevel(0, ground('Ground E', east, long * wide)).map((e) => (/^(Ground W|First floor W)$/.test(e.name) ? { ...e, area: long * wide, coordinates: west.map(([x, y]) => ({ x, y, z: e.coordinates[0]!.z })) } : e)),
  };
};
/** Knee walls `s` m in, under slopes to the eaves, with the attic's floor `gap` m short of them. */
const kneesShort = (s: number, gap: number): Spec[] => [...storey, ...slopes(1, 2.5), ...gables(0), wall('knee S', [0, s], [10, s], 1, 2.5, s), wall('knee N', [10, 6 - s], [0, 6 - s], 1, 2.5, s), floorAt('Attic', rect(0, s + gap, 10, 6 - s - gap), 1, 10 * (6 - 2 * s - 2 * gap))];

/** An attic with knee walls `s` m in, beside a wing of 5 x 3 m whose floors are at 0 and `low`: its walls are 1.5 m high upstairs, under a vault that rises 1.5. */
const besideLowWing = (low: number): Pick<Home, 'truth' | 'specs'> => {
  const plan = rect(10, 1.5, 15, 4.5);
  return { truth: one(126, 240 - 14.4 + 15 * (low + 2.25), 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(1.2), setInFloor(1.2), ...box('X', plan, 0, 0, low), ground('Wing ground', plan, 15),
    ...box('Y', plan, 1, low, 1.5), floorAt('Wing floor', plan, 1, 15), slope('Wing S', rect(10, 1.5, 15, 3), 1, low + 1.5, { height: 1.5 * Math.SQRT2 }), slope('Wing N', [[15, 4.5], [10, 4.5], [10, 3], [15, 3]], 1, low + 1.5, { height: 1.5 * Math.SQRT2 })] };
};
/** An attic with knee walls `s` m in, beside a wing of 5 x 4 m, two storeys high under a flat roof: wider than the attic's room. */
const besideWideWing = (s: number, type: string): Pick<Home, 'truth' | 'specs'> => {
  const plan = rect(10, 1, 15, 5);
  return { truth: one(60 + 10 * (6 - 2 * s) + 40, 240 - 10 * s * s + 100, 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(s).map((e) => (e.name === 'gable E' ? { ...e, type } : e)), setInFloor(s),
    ...box('X', plan, 0, 0, 2.5), ground('Wing ground', plan, 20), ...box('Y', plan, 1, 2.5, 2.5).filter((e) => e.name !== 'Y3'), floorAt('Wing floor', plan, 1, 20), flat('Wing roof', plan, 5)] };
};
const TWELVE = rect(0, 0, 12, 6);
const steep = (name: string, plan: P[]) => slope(name, plan, 1, 2.5, { pitch: 60, height: 8 });
const kneePair = (name: string, x0: number, x1: number, y0: number, y1: number, z: number, base: number, h: number) => [wall(`${name} S`, [x0, y0], [x1, y0], z, base, h), wall(`${name} N`, [x1, y1], [x0, y1], z, base, h)];

/** An extension of 5 m by `d`, `storeys` high under a vault at 45 degrees, on the house's east wall, `back` m off its south line. */
const vaulted = (d: number, back: number, storeys = 1): Spec[] => {
  const [plan, base, run] = [rect(10, back, 15, back + d), 2.5 * storeys, { height: (d / 2) * Math.SQRT2 }];
  return [...box('X', plan, 0, 0, 2.5), ground('X ground', plan, 5 * d), ...(storeys > 1 ? [...box('XU', plan, 1, 2.5, 2.5), floorAt('X first floor', plan, 1, 5 * d)] : []),
    slope('X S', rect(10, back, 15, back + d / 2), storeys, base, run), slope('X N', [[15, back + d], [10, back + d], [10, back + d / 2], [15, back + d / 2]], storeys, base, run)];
};
const vaultedV = (d: number) => 5 * d * (2.5 + d / 4);

const WRONG_DRAWING = 'the drawing is wrong';

export const HANDDRAWN_HOMES: readonly Home[] = [
  // --- An attic and its floor. 60 x 2.5 + 90 = 240.
  ...[1, 0, 2].map((z): Home => ({ name: `plain attic, slopes on storey ${z}`, truth: one(120, 240, 5.5), specs: [...storey, ...slopes(z, 2.5), ...gables(0), attic] })),
  { name: 'bungalow with a vaulted ceiling and gables', truth: one(60, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0)] },
  // A hip of 10 x 6 rises 3: 3 x 6 x (2 x 10 + 4) / 6 = 72.
  { name: 'hipped vault, no gables', truth: one(60, 222, 5.5), specs: [...storey, ...hip()] },
  // Knee walls s in from the eaves close off voids: the room is 90 less two wedges of 10 x s x s / 2.
  ...[0.5, 1.2, 1.9, 2.4].flatMap((s): Home[] => [
    { name: `knee walls set in ${s}, floor to the walls`, truth: one(60 + 10 * (6 - 2 * s), 240 - 10 * s * s, 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(s), setInFloor(s)] },
    { name: `knee walls set in ${s}, floor to the eaves`, truth: one(60 + 10 * (6 - 2 * s), 240 - 10 * s * s, 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(s), attic],
      known: { gives: one(120, 240, 5.5), why: `${WRONG_DRAWING}: the floor is on both sides of the knee walls` } },
    { name: `knee walls ${s} high on the house walls`, truth: one(120, 240 + 60 * s, 5.5 + s), specs: [...storey, ...raised(s), attic] },
  ]),
  // 240 + 60 x 1, and the dormer's roof at 5 over a slope that is at 3.5 to 5: 2 x 1.5 x 0.75 = 2.25.
  { name: 'box dormer, a flat roof of 2 x 1.5 over the slope', truth: one(120, 302.25, 6.5), specs: [...storey, ...raised(1), attic, flat('Dr', rect(4, 0, 6, 1.5), 5)] },
  // The roof's section is 3 x 3 / 2 to the ridge and 5 x 5 / 2 to the low eaves, less the 2 x 2 / 2 that is under F3: (80 x 2.5) + 10 x (3 x 2.5 + 5 x 0.5 + 4.5 + 12.5) = 470.
  { name: 'catslide over F2, loft floor over the front 6 m', truth: one(220, 470, 8), specs: [...cat, floorAt('Loft', HOUSE, 2, 60)] },
  { name: 'catslide, loft floor drawn past the slope', truth: one(220, 470, 8), specs: [...cat, floorAt('Loft', EIGHT, 2, 80)], known: { gives: one(240, 470, 8), why: `${WRONG_DRAWING}: 20 m2 of the loft floor is above the roof; its volume is right` } },
  { name: 'catslide, vaulted over F2', truth: one(160, 470, 8), specs: cat },
  // The strip of 1 x 1 / 2 behind the loft's knee wall is a loft.
  { name: 'catslide, loft knee wall of 1 m, floor to it', truth: one(210, 465, 8), specs: [...cat, floorAt('Loft', rect(0, 0, 10, 5), 2, 50), wall('loft knee', [10, 5], [0, 5], 2, 5, 1)] },
  // 240 less two voids of 5 x 1.2 x 1.2 / 2.
  { name: 'gallery, the attic over half behind knee walls', truth: one(78, 232.8, 5.5), specs: gallery },
  { name: 'gallery, the ends of the voids drawn', truth: one(78, 232.8, 5.5), specs: [...gallery, wall('void end S', [5, 0], [5, 1.2], 1, 2.5, 1.2, [[0, 0], [1, 1.2]]), wall('void end N', [5, 4.8], [5, 6], 1, 2.5, 1.2, [[0, 1.2], [1, 0]])] },
  // --- A lean-to beside a taller house is no void.
  { name: 'lean-to kitchen beside a two-storey house', truth: one(140, 300 + leanV(3, 7), 5), specs: [...coldHouse, ...lean(3, 7)] },
  { name: 'lean-to kitchen, one ground floor under the house and it', truth: one(140, 300 + leanV(3, 7), 5), specs: [...box('W', HOUSE, 0, 0, 2.5), ground('Ground', [[0, 0], [3, 0], [3, -5], [7, -5], [7, 0], [10, 0], [10, 6], [0, 6]], 80), ...second, ...slopes(2, 5, cold), ...extension, lean(3, 7)[4]!] },
  { name: 'two storeys, vaulted, slopes on storey 2', truth: one(120, 390, 8), specs: [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5)] },
  { name: 'two storeys, vaulted, slopes on storey 1', truth: one(120, 390, 8), specs: [...storey, ...second, ...slopes(1, 5), ...gables(0, 2, 5)] },
  { name: 'two storeys and a loft room, slopes on storey 1', truth: one(180, 390, 8), specs: [...storey, ...second, ...slopes(1, 5), ...gables(0, 2, 5), loft] },
  { name: 'two storeys and a loft room, slopes on storey 2', truth: one(180, 390, 8), specs: loftRoom },
  { name: 'mezzanine over half', truth: one(90, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Mezzanine', rect(0, 0, 5, 6), 1, 30)] },
  { name: 'half attic along the ridge', truth: one(90, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Half', rect(0, 0, 10, 3), 1, 30)] },
  { name: 'bungalow, the attic floor on F3 by mistake', truth: one(120, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Attic', HOUSE, 2, 60)] },
  { name: 'two storeys, the loft floor on F2 by mistake', truth: one(180, 390, 8), specs: [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5), floorAt('Loft', HOUSE, 1, 60)] },
  { name: 'stair hole of 1 x 3 in the attic floor', truth: one(117, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Attic', holed, 1, 57)] },
  { name: 'stair hole of 2 x 3 in the attic floor', truth: one(114, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Attic', [[0, 0], [10, 0], [10, 6], [0, 6], [0, 4], [2, 4], [2, 1], [0, 1]], 1, 54)] },
  // --- Two zones.
  { name: 'two zones, an attic floor in each', truth: { zones: [[60, 120], [60, 120]], height: 5.5 }, specs: [...twoZones, floorAt('Attic Z2', rect(5, 0, 10, 6), 1, 30)], zone2: EAST },
  { name: 'two zones, a room over one and a vault over the other', truth: { zones: [[60, 120], [30, 120]], height: 5.5 }, specs: twoZones, zone2: EAST },
  { name: 'zones divided on the stairs, loft room', truth: { zones: [[60, 150], [120, 240]], height: 8 }, specs: loftRoom, zone2: UPSTAIRS },
  // The stairwell's air, 3 x (2.5 to the roof 7.167 on average) = 14, is over the lower zone's floor.
  { name: 'zones divided on the stairs, stair hole of 1 x 3 in F2 and F3', truth: { zones: [[60, 164], [114, 226]], height: 8 }, specs: [...storey, ...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', holed, 1, 57), ...slopes(2, 5), ...gables(0, 2, 5), floorAt('Loft', holed, 2, 57)], zone2: UPSTAIRS },
  { name: 'zones divided on the stairs, vaulted over F2', truth: { zones: [[60, 150], [60, 240]], height: 8 }, specs: [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5)], zone2: UPSTAIRS },
  // --- Other roofs.
  // A hipped lantern of 2 x 1 rises 0.5: 0.5 x 1 x (2 x 2 + 1) / 6 = 0.4167.
  { name: 'lantern, the flat roof drawn round it', truth: one(60, 150.42, 3), specs: [...storey, flat('F1', rect(0, 0, 10, 2.5), 2.5), flat('F2', rect(0, 3.5, 10, 6), 2.5), flat('F3', rect(0, 2.5, 4, 3.5), 2.5), flat('F4', rect(6, 2.5, 10, 3.5), 2.5), ...lantern] },
  { name: 'lantern, the flat roof drawn under it', truth: one(60, 150.42, 3), specs: [...storey, flat('F1', S1, 2.5), ...lantern] },
  { name: 'lean-to vault at 15 degrees', truth: one(60, 150 + (60 * 6 * Math.tan(Math.PI / 12)) / 2, 4.11), specs: [...storey, slope('Lean', HOUSE, 1, 2.5, { pitch: 15, height: 6 / Math.cos(Math.PI / 12) })] },
  { name: 'barn, 1.5 m eaves', truth: one(60, 180, 4.5), specs: [...box('W', HOUSE, 0, 0, 1.5), ground('Ground', HOUSE, 60), ...slopes(1, 1.5), ...gables(0, 1, 1.5)] },
  ...[1.2, 1.9].map((s): Home => { const { plan, area, volume } = hipRoom(s);
    return { name: `hip, knee walls set in ${s} all round`, truth: one(60 + area, 150 + volume, 5.5), specs: [...storey, ...hip(), ...box('knee', plan, 1, 2.5, s), floorAt('Attic', plan, 1, area)] }; }),
  { name: 'attic floor in two pieces with a gap of 0.1', truth: one(95.64, 225.6, 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(1.2), piece(0, 4.95, 'A'), piece(5.05, 10, 'B')] },
  { name: 'attic floor in three pieces', truth: one(96, 225.6, 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(1.2), piece(0, 4, 'A'), piece(4, 6, 'B'), piece(6, 10, 'C')] },
  { name: 'each slope in two pieces', truth: one(96, 225.6, 5.5), specs: [...storey, ...twoPieces, ...setIn(1.2), setInFloor(1.2)] },
  { name: 'a slope in pieces of 3 and 7 m', truth: one(96, 225.6, 5.5), specs: [...storey, slope('S1', rect(0, 0, 3, 3), 1, 2.5), slope('S2', rect(3, 0, 10, 3), 1, 2.5), mainN, ...setIn(1.2), setInFloor(1.2)] },
  // 36 x 1.5 = 54 over the 6 m of attic; the rest is a loft.
  ...[false, true].map((flip): Home => ({ name: `attic of 6 m, an end wall to the loft (${flip ? 'drawn north' : 'drawn south'})`, truth: one(96, 204, 5.5), specs: endWall(flip) })),
  // The dormer's roof is 2.8 over the floor, where the slope is 0.3 to 2.8: 8 x 2.5 x 2.5 / 2 = 25.
  { name: 'rear dormer of 8 m, its flat roof over the whole slope', truth: one(120, 265, 5.5), specs: dormer },
  { name: 'rear dormer of 8 m, its front and cheeks from the floor', truth: one(120, 265, 5.5), specs: [...dormer, wall('Dormer front', [9, 5.7], [1, 5.7], 1, 2.5, 2.8), wall('Cheek W', [1, 5.7], [1, 3.2], 1, 2.5, 2.8), wall('Cheek E', [9, 3.2], [9, 5.7], 1, 2.5, 2.8)] },
  { name: 'rear dormer of 8 m, its flat roof with a fall of 2 degrees', truth: one(120, 265 - (20 * 2.5 * Math.tan(Math.PI / 90)) / 2, 5.5), specs: [...dormer.slice(0, -1), slope('Dr', [[9, 5.7], [1, 5.7], [1, 3.2], [9, 3.2]], 1, 5.3 - 2.5 * Math.tan(Math.PI / 90), { pitch: 2 })] },
  { name: 'flat ceiling of 1 m under the ridge, drawn as an outside roof', truth: one(120, 237.5, 5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), attic, flat('Ceiling', rect(0, 2.5, 10, 3.5), 5)] },
  // 10 x 5.5 / 2 x 2.75, the slopes cut at the floor.
  { name: 'attic floor 0.25 over the foot of the slopes', truth: one(120, 225.625, 5.5), specs: [...storey, ...slopes(1, 2.5), wall('gable W', [0, 5.75], [0, 0.25], 1, 2.75, 2.75, [[0, 0], [0.5, 2.75], [1, 0]]), wall('gable E', [10, 0.25], [10, 5.75], 1, 2.75, 2.75, [[0, 0], [0.5, 2.75], [1, 0]]), attic],
    known: { gives: one(120, 240, 5.5), why: 'the 0.25 m between the ceiling of a storey and the floor over it counts' } },
  { name: 'all floors to the inner face, 0.3 in', truth: one(101.52, 210.65, 5.5), specs: [...box('W', HOUSE, 0, 0, 2.5), ground('Ground', INNER, 50.76), ...slopes(1, 2.5), ...gables(0), floorAt('Attic', INNER, 1, 50.76)] },
  { name: 'slopes drawn 0.3 short of the walls', truth: one(120, 240, 5.5), specs: [...storey, slope('S', rect(0.3, 0.3, 9.7, 3), 1, 2.5), slope('N', [[9.7, 5.7], [0.3, 5.7], [0.3, 3], [9.7, 3]], 1, 2.5), ...gables(0), attic],
    known: { gives: one(120, 232.39, 5.2), why: 'the slopes start 0.3 m in and end 0.3 m lower, and the 9 m2 of each floor with no slope over it keeps its storey\'s height' } },
  { name: 'chalet, 3.5 m walls and 35 degrees, vaulted', truth: one(50, 218.76, 5.25), specs: chalet },
  { name: 'chalet, an attic floor on its walls', truth: one(100, 218.76, 5.25), specs: [...chalet, floorAt('Attic', CHALET, 1, 50)] },
  { name: 'cottage, 1.7 m eaves, vaulted', truth: one(60, 192, 4.7), specs: [...box('W', HOUSE, 0, 0, 1.7), ground('Ground', HOUSE, 60), ...slopes(1, 1.7)] },
  { name: 'mansard, 8 m deep', truth: one(160, 419.88, 6.62), specs: [...deepAttic, mansardLow('S low', rect(0, 0, 10, MANSARD_FOOT)), mansardLow('N low', [[10, 8], [0, 8], [0, 8 - MANSARD_FOOT], [10, 8 - MANSARD_FOOT]]), slope('S top', rect(0, MANSARD_FOOT, 10, 4), 1, 4.7, top31), slope('N top', [[10, 8 - MANSARD_FOOT], [0, 8 - MANSARD_FOOT], [0, 4], [10, 4]], 1, 4.7, top31)] },
  // 200 + 160 less two hip ends of 2 x 4 x 2 / 6.
  { name: 'half-hips, 8 m deep', truth: one(160, 354.67, 6.5), specs: [...deepAttic, slope('S', [[0, 0], [10, 0], [10, 2], [8, 4], [2, 4], [0, 2]], 1, 2.5), slope('N', [[10, 8], [0, 8], [0, 6], [2, 4], [8, 4], [10, 6]], 1, 2.5), slope('Hip W', [[0, 6], [0, 2], [2, 4]], 1, 4.5), slope('Hip E', [[10, 2], [10, 6], [8, 4]], 1, 4.5),
    wall('gable W', [0, 8], [0, 0], 1, 2.5, 2, [[0, 0], [0.25, 2], [0.75, 2], [1, 0]]), wall('gable E', [10, 0], [10, 8], 1, 2.5, 2, [[0, 0], [0.25, 2], [0.75, 2], [1, 0]])] },
  { name: 'ground floor drawn across an integral garage, cold loft', truth: one(42, 105, 2.5), specs: [...storey, { ...wall('Garage wall', [7, 0], [7, 6], 0, 0, 2.5), type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }, ...slopes(1, 2.5, cold)], known: { gives: one(60, 150, 2.5), why: `${WRONG_DRAWING}: the floor is on both sides of the garage wall; no heated slope, so as before` } },
  { name: 'a slope drawn from its ridge', truth: one(96, 225.6, 5.5), specs: [...storey, slope('S', [[10, 3], [0, 3], [0, 0], [10, 0]], 1, 2.5), mainN, ...setIn(1.2), setInFloor(1.2)] },
  // The kitchen, 30 x 2 + 30 x 1.5, runs up to the slope at the wall over it: 10 x 3 x 2 + 10 x 3 x 3 / 2 = 105; the house 120 + 180 + 90.
  { name: 'catslide over a vaulted kitchen, the wall over it External', truth: one(150, 495, 8), specs: kitchen('BuildingElementOpaque') },
  { name: 'catslide over a vaulted kitchen, the wall over it Internal', truth: one(150, 495, 8), specs: kitchen('BuildingElementAdjacentConditionedSpace') },
  { name: 'flat over a shop, vaulted', truth: one(60, 240, 5.5), specs: flatHome },
  { name: 'flat over a shop, loft room', truth: one(120, 240, 5.5), specs: [...flatHome, loft] },
  // 76 x 2.5 + 90 + the wing's 16 x 1 and its run into the main roof, 4 x 2 x 2 / 6 = 2.667.
  { name: 'cross gables, vaulted, the main slope cut at the valleys', truth: one(76, 298.67, 5.5), specs: [...storey, ...wing, mainCut, mainN, ...gables(0)] },
  { name: 'cross gables, vaulted, the main slope whole under the wing\'s roof', truth: one(76, 298.67, 5.5), specs: [...storey, ...wing, slope('S', S, 1, 2.5), mainN, ...gables(0)] },
  { name: 'cross gables, an attic floor over the house and the wing', truth: one(152, 298.67, 5.5), specs: [...storey, ...wing, mainCut, mainN, ...gables(0), floorAt('Attic', wingFloor, 1, 76)] },
  { name: 'porch of 2 x 1.5 under a lean-to of 30 degrees, cold loft', truth: one(123, 300 + 3 * 2.2 + (2 * 1.5 * 1.5 * Math.tan(Math.PI / 6)) / 2, 5), specs: [...coldHouse,
    wall('P0', [4, -1.5], [6, -1.5], 0, 0, 2.2), wall('P1', [6, -1.5], [6, 0], 0, 0, 2.2), wall('P3', [4, 0], [4, -1.5], 0, 0, 2.2), ground('Porch floor', rect(4, -1.5, 6, 0), 3), slope('Porch roof', rect(4, -1.5, 6, 0), 0, 2.2, { pitch: 30, height: 1.5 / Math.cos(Math.PI / 6) })] },
  { name: 'two storeys, a stair hole in F2 only', truth: one(177, 390, 8), specs: [...storey, ...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', holed, 1, 57), ...slopes(2, 5), ...gables(0, 2, 5), loft] },
  { name: '9 m deep, an attic floor', truth: one(180, 427.5, 7), specs: [...box('W', NINE, 0, 0, 2.5), ground('Ground', NINE, 90), floorAt('Attic', NINE, 1, 90), slope('S', rect(0, 0, 10, 4.5), 1, 2.5, { height: 4.5 * Math.SQRT2 }), slope('N', [[10, 9], [0, 9], [0, 4.5], [10, 4.5]], 1, 2.5, { height: 4.5 * Math.SQRT2 })] },

  // --- A lean-to on the eaves wall of a heated roof: two roofs meet at that wall, so it is no knee wall.
  ...[[3, 7], [2, 8], [0, 10]].flatMap(([a, b]): Home[] => [
    { name: `loft room, vaulted lean-to kitchen x ${a} to ${b}`, truth: one(180 + 5 * (b! - a!), 390 + leanV(a!, b!), 8), specs: [...loftRoom, ...lean(a!, b!)] },
    { name: `chalet with 1.2 m knee walls, the same kitchen x ${a} to ${b}`, truth: one(120 + 5 * (b! - a!), 312 + leanV(a!, b!), 6.7), specs: [...storey, ...raised(1.2), attic, ...lean(a!, b!)] },
    // The kitchen of 4 m is the lean-to kitchen above.
    ...(a === 3 ? [] : [{ name: `cold loft, the same kitchen x ${a} to ${b}`, truth: one(120 + 5 * (b! - a!), 300 + leanV(a!, b!), 5), specs: [...coldHouse, ...lean(a!, b!)] }]),
  ]),
  { name: 'loft room, a lean-to 3 m deep at 30 degrees across the house', truth: one(210, 390 + leanV(0, 10, 30, 3), 8), specs: [...loftRoom, ...lean(0, 10, 30, 3)] },
  { name: 'loft room, a lean-to kitchen, the wall over it in three pieces', truth: one(200, 390 + leanV(3, 7), 8), specs: [...loftRoom.flatMap((e) => (e.name === 'U0' ? [wall('U0a', [0, 0], [3, 0], 1, 2.5, 2.5), wall('U0b', [3, 0], [7, 0], 1, 2.5, 2.5), wall('U0c', [7, 0], [10, 0], 1, 2.5, 2.5)] : [e])), ...lean(3, 7)] },
  { name: 'vaulted over F2, a vaulted lean-to kitchen', truth: one(140, 390 + leanV(3, 7), 8), specs: [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5), ...lean(3, 7)] },
  { name: 'loft room, eaves 0.3 out over an extension with a flat ceiling', truth: one(200, 440, 8), specs: [...storey, ...second, slope('S', rect(0, -0.3, 10, 3), 2, 4.7), slope('N', [[10, 6.3], [0, 6.3], [0, 3], [10, 3]], 2, 4.7), ...gables(0, 2, 5), loft, ...lean(3, 7).slice(0, 4), flat('E roof', rect(3, -5, 7, 0), 2.5)] },
  { name: 'loft room, an extension with a flat ceiling at 3 m', truth: one(200, 450, 8), specs: [...loftRoom, ...extension.map((e) => ({ ...e, height: 3 })), ground('E ground', rect(3, -5, 7, 0), 20), flat('E roof', rect(3, -5, 7, 0), 3)] },
  // The dormer's roof is 2.1 over the floor, where the slope is 1 to 2.1: 2 x 1.1 x 1.1 / 2 = 1.21.
  ...[2.5, 3.5].map((base): Home => ({ name: `dormer 1 m up the slope, its walls from ${base}`, truth: one(120, 241.21, 5.5), specs: dormerBack(base) })),
  ...[0, 0.02, 0.05].map((over): Home => ({ name: `three storeys, cold loft, a lean-to drawn ${over} into the house`, truth: one(200, 450 + leanV(3, 7), 7.5), specs: [...storey, ...second, ...third, ...slopes(3, 7.5, cold), ...lean(3, 7, 20, 5, over)] })),
  { name: 'bungalow, a room in the roof over x 4 to 10, a vault over the rest', truth: one(96, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), floorAt('Attic', rect(4, 0, 10, 6), 1, 36)] },
  { name: 'bungalow vault and lean-to kitchen, one ground floor', truth: one(80, 240 + leanV(3, 7), 5.5), specs: [...box('W', HOUSE, 0, 0, 2.5), ...extension, ground('Ground', [[0, 0], [3, 0], [3, -5], [7, -5], [7, 0], [10, 0], [10, 6], [0, 6]], 80), ...slopes(1, 2.5), ...gables(0), lean(3, 7)[4]!] },
  // 24 x 4 + 36 x 2.5.
  { name: 'bungalow, a vault over x 0 to 4, a cold loft over the rest', truth: one(60, 186, 5.5), specs: [...storey, slope('S', rect(0, 0, 4, 3), 1, 2.5), slope('N', [[4, 6], [0, 6], [0, 3], [4, 3]], 1, 2.5), slope('CS', rect(4, 0, 10, 3), 1, 2.5, cold), slope('CN', [[10, 6], [4, 6], [4, 3], [10, 3]], 1, 2.5, cold), wall('gable W', [0, 6], [0, 0], 1, 2.5, 3, [[0, 0], [0.5, 3], [1, 0]])] },
  // 400 + 10 x (6 x 2.4 - 1.4 x 1.4).
  { name: 'loft conversion, slopes from the knee walls to an Unheated collar', truth: one(220, 524.4, 7.4), specs: [...deepTwo, slope('S', rect(0, 1, 10, 2.4), 2, 6, { height: 1.4 * Math.SQRT2 }), slope('N', [[10, 7], [0, 7], [0, 5.6], [10, 5.6]], 2, 6, { height: 1.4 * Math.SQRT2 }), { ...floorAt('Collar', rect(0, 2.4, 10, 5.6), 2, 32), type: 'BuildingElementAdjacentUnconditionedSpace_Simple', pitch: 0, base_height: 7.4 }] },
  { name: 'loft conversion, slopes to the ridge, the collar an outside flat roof', truth: one(220, 524.4, 7.4), specs: [...deepTwo, slope('S', rect(0, 0, 10, 4), 2, 5, { height: 4 * Math.SQRT2 }), slope('N', [[10, 8], [0, 8], [0, 4], [10, 4]], 2, 5, { height: 4 * Math.SQRT2 }), flat('Collar', rect(0, 2.4, 10, 5.6), 7.4)] },
  { name: 'dog-leg stair hole in the loft floor', truth: one(175.18, 390, 8), specs: [...storey, ...second, ...slopes(2, 5), ...gables(0, 2, 5), floorAt('Loft', [[0, 0], [10, 0], [10, 6], [6, 6], [6, 1.8], [4, 1.8], [4, 4.2], [5.99, 4.2], [5.99, 6], [0, 6]], 2, 55.18)] },
  { name: 'barn, 4 m walls, a mezzanine over half', truth: one(90, 330, 7), specs: [...box('W', HOUSE, 0, 0, 4), ground('Ground', HOUSE, 60), ...slopes(1, 4), ...gables(0, 1, 4), floorAt('Mezz', rect(0, 0, 5, 6), 1, 30)] },
  { name: 'hall two storeys high, F2 over half, cold loft', truth: one(90, 300, 5), specs: [...storey, ...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', rect(0, 0, 5, 6), 1, 30), ...slopes(2, 5, cold)], known: { gives: one(90, 225, 5), why: 'no heated slope, so as before: the hall counts one storey' } },
  { name: 'hall 4.5 m high, cold loft', truth: one(60, 270, 4.5), specs: [...box('W', HOUSE, 0, 0, 4.5), ground('Ground', HOUSE, 60), ...slopes(1, 4.5, cold)] },
  { name: 'chapel flat on F2, 4 m walls, a mezzanine over half', truth: one(90, 330, 7), specs: [...box('U', HOUSE, 1, 2.5, 4), floorAt('Flat floor', HOUSE, 1, 60), floorAt('Mezz', rect(0, 0, 5, 6), 2, 30), ...slopes(2, 6.5), ...gables(0, 2, 6.5)] },
  // 300 + 20 x (1 + 1), and the ridge at 2.5 + 1 + 2.
  { name: 'room over a garage beside a two-storey house', truth: one(140, 340, 5.5), specs: [...coldHouse, { ...floorAt('Over garage', rect(10, 0, 15, 4), 1, 20), type: 'BuildingElementAdjacentUnconditionedSpace_Simple' },
    wall('GS', [10, 0], [15, 0], 1, 2.5, 1), wall('GN', [15, 4], [10, 4], 1, 2.5, 1), wall('GE', [15, 0], [15, 4], 1, 2.5, 3, [[0, 1], [0.5, 3], [1, 1]]), slope('Gs', rect(10, 0, 15, 2), 1, 3.5), slope('Gn', [[15, 4], [10, 4], [10, 2], [15, 2]], 1, 3.5)] },
  { name: 'loft room, the slope runs on over an unheated garage', truth: one(180, 390, 8), specs: [...storey, ...second, slope('S', S, 1, 5), slope('N', [[10, 8.5], [0, 8.5], [0, 3], [10, 3]], 1, 2.5, { height: 5.5 * Math.SQRT2 }), loft] },
  { name: 'orangery under a glazed lean-to roof', truth: one(80, 150 + leanV(3, 7), 4.32), specs: [...storey, ...slopes(1, 2.5, cold), ...lean(3, 7).map((e) => (e.name === 'Lean' ? { ...e, type: 'BuildingElementTransparent' } : e))] },

  // --- Split levels and stepped slabs: a floor stands where its own walls do. 60 x 2.5 + 30 x (2.5 + 1.5).
  { name: 'split level, half the house 1.25 m up and vaulted', truth: one(90, 270, 6.75), specs: splitLevel(0, ground('Ground E', EAST_HALF, 30)) },
  { name: 'split level, the raised half drawn on F2', truth: one(90, 270, 6.75), specs: splitLevel(1, { ...floorAt('Ground E', EAST_HALF, 1, 30), type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }) },
  ...[-0.45, -0.3, -0.15, 0.3].map((step): Home => ({ name: `vaulted extension, its slab ${step} from the house's`, truth: one(90, 270, 5.5 + step), specs: steppedExtension(step) })),
  { name: 'vaulted extension on a suspended floor of 0.3', truth: one(90, 270, 5.8), specs: steppedExtension(0.3, { floor_type: 'Suspended_floor', height_upper_surface: 0.3 }) },
  // --- An L. The house's 90, the wing's 20 x 1, and its run into the house's roof, 4 x 2 x 2 / 6.
  { name: 'L plan, two ridges, vaulted', truth: one(80, 312.67, 5.5), specs: lHome },
  { name: 'L plan, an attic floor', truth: one(160, 312.67, 5.5), specs: [...lHome, floorAt('Attic', L_PLAN, 1, 80)] },
  // The room is 40 x 2 + 12 x 1.5 + 1 / 3 at the valley.
  { name: 'L plan, knee walls 1 m in', truth: one(132, 298.33, 5.5), specs: [...lHome, floorAt('Attic', lRoom, 1, 52),
    wall('knee S', [0, 1], [10, 1], 1, 2.5, 1), wall('knee N', [10, 5], [3, 5], 1, 2.5, 1), wall('knee E', [3, 5], [3, 11], 1, 2.5, 1), wall('knee W', [1, 11], [1, 5], 1, 2.5, 1), wall('knee NW', [1, 5], [0, 5], 1, 2.5, 1)] },
  // --- Dormers. Each roof of 2 x 2 at 2.5 m over the floor, where the slope is 0.5 to 2.5, adds 4.
  { name: 'loft room, a dormer on each side', truth: one(180, 398, 8), specs: [...twoStoreys, loft, flat('D1', rect(2, 0.5, 4, 2.5), 7.5), flat('D2', rect(6, 3.5, 8, 5.5), 7.5)] },
  { name: 'the same, knee walls 0.5 in', truth: one(170, 395.5, 8), specs: [...twoStoreys, floorAt('Loft', rect(0, 0.5, 10, 5.5), 2, 50), wall('knee S', [0, 0.5], [10, 0.5], 2, 5, 0.5), wall('knee N', [10, 5.5], [0, 5.5], 2, 5, 0.5), flat('D1', rect(2, 0.5, 4, 2.5), 7.5), flat('D2', rect(6, 3.5, 8, 5.5), 7.5)] },
  // 390 less the voids 2 x 10 x 1 / 2, and two dormers of 2 x 1.5 x 1.5 / 2.
  { name: 'knee walls 1 m in, dormer fronts on their line', truth: one(160, 384.5, 8), specs: [...twoStoreys, floorAt('Loft', rect(0, 1, 10, 5), 2, 40),
    wall('knee S1', [0, 1], [2, 1], 2, 5, 1), wall('front S', [2, 1], [4, 1], 2, 5, 2.5), wall('knee S2', [4, 1], [10, 1], 2, 5, 1), wall('knee N1', [10, 5], [6, 5], 2, 5, 1), wall('front N', [6, 5], [4, 5], 2, 5, 2.5), wall('knee N2', [4, 5], [0, 5], 2, 5, 1),
    flat('D1', rect(2, 1, 4, 2.5), 7.5), flat('D2', rect(4, 3.5, 6, 5), 7.5)] },
  ...[1, 1.2, 2.5].map((h): Home => ({ name: `knee walls 1 m in, drawn ${h} high`, truth: one(100, 230, 5.5), specs: kneesDrawn(h) })),
  { name: 'semi, knee walls 1 m in, a party gable', truth: one(100, 230, 5.5), specs: kneesDrawn(1).map((e) => (e.name === 'gable E' ? { ...e, type: 'BuildingElementPartyWall' } : e)) },
  // --- Other shapes. 450, and 24 x (1.5 + 1).
  { name: 'three storeys, an attic set back behind a flat roof', truth: one(204, 510, 11), specs: [...setBack, flat('Terrace', HOUSE, 7.5)] },
  { name: 'the same, the flat roof not drawn', truth: one(204, 510, 11), specs: setBack },
  // The hall, 30 x (5 + 1.5), is over the lower zone's floor.
  { name: 'zones divided on the stairs, F2 over half', truth: { zones: [[60, 270], [30, 120]], height: 8 }, specs: [...storey, ...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', WEST, 1, 30), ...slopes(2, 5), ...gables(0, 2, 5)], zone2: UPSTAIRS },
  // 36 x 4 + 24 x 2.5.
  { name: 'a vault over x 0 to 6, a flat roof over the rest', truth: one(60, 204, 5.5), specs: [...storey, ...partVault, flat('F', rect(6, 0, 10, 6), 2.5)] },
  { name: 'the same, the flat roof not drawn', truth: one(60, 204, 5.5), specs: [...storey, ...partVault] },
  { name: 'a vault on 4 m walls beside a flat roof at 2.5, one floor', truth: one(60, 258, 7), specs: [wall('a', [0, 0], [6, 0], 0, 0, 4), wall('b', [6, 0], [10, 0], 0, 0, 2.5), wall('c', [10, 0], [10, 6], 0, 0, 2.5), wall('d', [10, 6], [6, 6], 0, 0, 2.5), wall('e', [6, 6], [0, 6], 0, 0, 4), wall('f', [0, 6], [0, 0], 0, 0, 4), ground('Ground', HOUSE, 60),
    ...partVault.map((e) => ({ ...e, base_height: 4 })), flat('F', rect(6, 0, 10, 6), 2.5)] },
  { name: 'Internal walls 1 m in, the floor to the eaves', truth: one(120, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), attic, ...ashlar(1)] },
  // The space behind an Internal wall is heated.
  { name: 'Internal walls 1.2 m in, the floor to them', truth: one(96, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), setInFloor(1.2), ...ashlar(1.2)] },
  { name: 'floor to the lines of two knee walls, one of them drawn', truth: one(96, 225.6, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), setInFloor(1.2), wall('knee S', [0, 1.2], [10, 1.2], 1, 2.5, 1.2)] },
  { name: 'floor to the lines of two knee walls, neither drawn', truth: one(96, 225.6, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), setInFloor(1.2)], known: { gives: one(96, 240, 5.5), why: 'no wall is drawn between the strips and the room, so they are open to it' } },
  ...[0.1, 0.3].map((d): Home => ({ name: `loft floor ${d} in all round`, truth: one(120 + (10 - 2 * d) * (6 - 2 * d), 390, 8), specs: [...twoStoreys, floorAt('Loft', rect(d, d, 10 - d, 6 - d), 2, (10 - 2 * d) * (6 - 2 * d))] })),
  // 240, and the bay 1.6 x (1.7 + 0.4).
  { name: 'attic, the slope runs down over a bay of 2 x 0.8', truth: one(121.6, 243.36, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), attic, wall('b1', [4, 0], [4, -0.8], 0, 0, 1.7), wall('b2', [4, -0.8], [6, -0.8], 0, 0, 1.7), wall('b3', [6, -0.8], [6, 0], 0, 0, 1.7), ground('Bay', rect(4, -0.8, 6, 0), 1.6), slope('Bay slope', rect(4, -0.8, 6, 0), 1, 1.7, { height: 0.8 * Math.SQRT2 })] },
  { name: 'lean-to vault at 8 degrees', truth: one(60, 150 + (60 * 6 * Math.tan((8 * Math.PI) / 180)) / 2, 3.34), specs: [...storey, slope('Lean', HOUSE, 1, 2.5, { pitch: 8, height: 6 / Math.cos((8 * Math.PI) / 180) })] },
  { name: 'rear dormer of 8 m, its flat roof drawn 0.5 m past the slope', truth: one(120, 265, 5.5), specs: [...dormer.slice(0, -1), flat('Dr', rect(1, 2.7, 9, 5.7), 5.3)], known: { gives: one(120, 264.72, 5.5), why: 'where the flat roof is under the other slope it is that part\'s ceiling' } },
  // --- The homes of the third review.
  // 300, the porch's 3 x 2.2 and 2 x 1.5 x 1.5 tan 30 / 2.
  { name: 'two storeys, F2 walls but no F2 floor, cold loft, a vaulted porch', truth: one(63, 300 + 3 * 2.2 + (2 * 1.5 * 1.5 * Math.tan(Math.PI / 6)) / 2, 5), specs: [...storey, ...box('U', HOUSE, 1, 2.5, 2.5), ...slopes(2, 5, cold), ...porch] },
  ...[0.15, 0.3].map((d): Home => ({ name: `split level, the floors ${d} in from the walls`, ...splitIn(d) })),
  // 150, and the hip's 90 less two hip ends of 6 x 3 x 3 / 6.
  { name: 'hipped attic, no knee walls, a dormer front from 3.5 m on the edge', truth: one(120, 222, 5.5), specs: [...storey, ...hip(), attic, wall('Dormer front', [4, 0], [6, 0], 1, 3.5, 1)] },
  ...[0.05, 0.07, 0.1].map((gap): Home => ({ name: `knee walls 1.75 in, the floor ${gap} short of them`, truth: one(60 + 10 * (2.5 - 2 * gap), 240 - 10 * 1.75 * 1.75, 5.5), specs: kneesShort(1.75, gap) })),
  { name: 'floor to the lines of two knee walls 1.8 in, neither drawn', truth: one(84, 240 - 10 * 1.8 * 1.8, 5.5), specs: kneesShort(1.8, 0).filter((e) => !e.name.startsWith('knee')), known: { gives: one(84, 240, 5.5), why: 'no wall is drawn between the strips and the room, so they are open to it' } },
  ...[2.6, 2.7].map((at): Home => ({ name: `an outside flat roof whole under a vault, at ${at}`, truth: one(60, 60 * at, at), specs: [...storey, ...slopes(1, 2.5), ...gables(0), flat('F', HOUSE, at)] })),
  { name: 'lean-to vault at 8 degrees, its walls drawn up to the roof', truth: one(60, 150 + (60 * 6 * Math.tan((8 * Math.PI) / 180)) / 2, 3.34), specs: [wall('a', [0, 0], [10, 0], 0, 0, 2.5), wall('b', [10, 0], [10, 6], 0, 0, 2.92), wall('c', [10, 6], [0, 6], 0, 0, 3.34), wall('d', [0, 6], [0, 0], 0, 0, 2.92), ground('Ground', HOUSE, 60), slope('Lean', HOUSE, 1, 2.5, { pitch: 8, height: 6 / Math.cos((8 * Math.PI) / 180) })] },
  // --- The homes of the first review of the code. Storeys of 2.4 m.
  // The front 3 m is 4.8 high and rises 3; the catslide falls from 7.8 to 1.8 over 6 m: 10 x (18.9 + 28.8).
  ...[[], [{ ...floorAt('Ground ceiling', HOUSE, 0, 60), pitch: 0, base_height: 2.4 }]].map((ceiling): Home => ({ name: `catslide to 1.8 m eaves over a vaulted kitchen, ${ceiling.length ? 'a ceiling drawn under F2' : 'no ceiling drawn'}`, truth: one(150, 477, 7.8), specs: [...lowCatslide, ...ceiling] })),
  // Three storeys of 60 x 2.4 and the roof's 90, less the balcony's 10 x s x 2.4.
  ...[1, 1.5, 2].map((s): Home => ({ name: `three storeys, F2 set in ${s} behind a balcony under F3`, truth: one(180 - 10 * s, 522 - 24 * s, 10.2), specs: [...box('W', HOUSE, 0, 0, 2.4), ground('Ground', HOUSE, 60),
    ...box('U', rect(0, s, 10, 6), 1, 2.4, 2.4), floorAt('First floor', rect(0, s, 10, 6), 1, 60 - 10 * s), ...box('T', HOUSE, 2, 4.8, 2.4), floorAt('Second floor', HOUSE, 2, 60), ...slopes(3, 7.2), ...gables(0, 3, 7.2)] })),
  { name: 'chalet, its attic floor drawn 0.01 past the walls', truth: one(100, 218.76, 5.25), specs: [...chalet, floorAt('Attic', rect(0, 0.01, 10, 5.01), 1, 50)],
    known: { gives: one(100, 219.11, 5.25), why: 'the 0.1 m2 of the floor with no roof over it is as high as its storey, 3.5 m' } },
  // --- The homes of the second review of the code. A void ends at the base of the floor its slope is over.
  // The house's 240 less two voids of 10 x 1.2 x 1.2 / 2, and the wing's 15 x (2.1 + 1.5 + 0.75).
  ...[2.1, 2].map((low): Home => ({ name: `knee walls 1.2 in, beside a wing whose upper floor is at ${low}`, ...besideLowWing(low) })),
  ...[1.2, 1.8].flatMap((s) => ['BuildingElementOpaque', 'BuildingElementAdjacentConditionedSpace'].map((type): Home => (
    { name: `knee walls ${s} in, beside a wing wider than the room, the gable ${type === 'BuildingElementOpaque' ? 'External' : 'Internal'}`, ...besideWideWing(s, type) }))),
  // --- Worked out before they were run.
  // 72 x 2.5 + 12 x 9 = 288, less two voids each side of 6 x 1 x 1 / 2 = 3, and of 6 x 1 x (0.5 + 1 / 2) = 6 where the floor is 0.5 m lower.
  { name: 'one roof over attics at 2.5 and 2 m, knee walls 1 m in', truth: one(120, 270, 5.5), specs: [...box('W', rect(0, 0, 6, 6), 0, 0, 2.5), ...box('E', rect(6, 0, 12, 6), 0, 0, 2), ground('Ground', TWELVE, 72),
    slope('S', rect(0, 0, 12, 3), 1, 2.5), slope('N', [[12, 6], [0, 6], [0, 3], [12, 3]], 1, 2.5), floorAt('Attic W', rect(0, 1, 6, 5), 1, 24), floorAt('Attic E', rect(6, 1, 12, 5), 1, 24), ...kneePair('knee W', 0, 6, 1, 5, 1, 2.5, 1), ...kneePair('knee E', 6, 12, 1, 5, 1, 2, 1.5)] },
  // 150, and the room between the ends of the ridge, 4 x 6 x 3 / 2. The hips behind its end walls are lofts.
  { name: 'hipped roof, a room between end walls at the ends of the ridge', truth: one(84, 186, 5.5), specs: [...storey, ...hip(), floorAt('Attic', rect(3, 0, 7, 6), 1, 24),
    wall('end W', [3, 6], [3, 0], 1, 2.5, 3, [[0, 0], [0.5, 3], [1, 0]]), wall('end E', [7, 0], [7, 6], 1, 2.5, 3, [[0, 0], [0.5, 3], [1, 0]])] },
  // The mansard's 419.88 less its two steep slopes' voids of 10 x 0.8007 x 2.2 / 2; the floor is 10 x (8 - 1.6015).
  { name: 'mansard, knee walls where the slopes change', truth: one(143.99, 402.27, 6.62), specs: [...deepAttic.filter((e) => e.name !== 'Attic'), mansardLow('S low', rect(0, 0, 10, MANSARD_FOOT)), mansardLow('N low', [[10, 8], [0, 8], [0, 8 - MANSARD_FOOT], [10, 8 - MANSARD_FOOT]]),
    slope('S top', rect(0, MANSARD_FOOT, 10, 4), 1, 4.7, top31), slope('N top', [[10, 8 - MANSARD_FOOT], [0, 8 - MANSARD_FOOT], [0, 4], [10, 4]], 1, 4.7, top31), floorAt('Attic', rect(0, MANSARD_FOOT, 10, 8 - MANSARD_FOOT), 1, 63.99), ...kneePair('knee', 0, 10, MANSARD_FOOT, 8 - MANSARD_FOOT, 1, 2.5, 2.2)] },
  // 240 less the 10 x 1 x 0.5 / 2 over the ceiling and the void of 10 x 1 x 1 / 2. The hall is open to the gallery under the ceiling.
  { name: 'gallery on one side of the ridge, its knee wall 1 m in, a flat ceiling under the ridge', truth: one(75, 232.5, 5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), flat('Ceiling', rect(0, 2.5, 10, 3.5), 5), floorAt('Gallery', rect(0, 1, 10, 2.5), 1, 15), wall('knee S', [0, 1], [10, 1], 1, 2.5, 1)] },
  // The cross gables' 298.67 less voids 1.2 m deep, 10 m long on the north and 3 + 3 m on the south: 16 x 0.72.
  { name: 'cross gables, knee walls 1.2 m in with returns to the wing\'s room', truth: one(132.8, 287.15, 5.5), specs: [...storey, ...wing, mainCut, mainN, ...gables(0), floorAt('Attic', rect(0, 1.2, 10, 4.8), 1, 36), floorAt('Wing attic', rect(3, -4, 7, 1.2), 1, 20.8),
    wall('knee N', [10, 4.8], [0, 4.8], 1, 2.5, 1.2), wall('knee SW', [0, 1.2], [3, 1.2], 1, 2.5, 1.2), wall('knee SE', [7, 1.2], [10, 1.2], 1, 2.5, 1.2), wall('return W', [3, 1.2], [3, 0], 1, 2.5, 1.2, [[0, 1.2], [1, 0]]), wall('return E', [7, 0], [7, 1.2], 1, 2.5, 1.2, [[0, 0], [1, 1.2]])] },
  // 200 + 10 x 8 x 6.928 / 2 = 477.13. The voids: 2 x 10 x 1 x 1.732 / 2 behind F2's knee walls, 2 x 10 x 0.5566 x 0.9641 / 2 behind F3's.
  { name: 'A-frame at 60 degrees, knee walls 1 m in on F2 and 2 m in on F3', truth: one(180, 454.44, 9.43), specs: [...box('W', EIGHT, 0, 0, 2.5), ground('Ground', EIGHT, 80), steep('S', rect(0, 0, 10, 4)), steep('N', [[10, 8], [0, 8], [0, 4], [10, 4]]),
    floorAt('First floor', rect(0, 1, 10, 7), 1, 60), ...kneePair('F2 knee', 0, 10, 1, 7, 1, 2.5, 1.73), floorAt('Second floor', rect(0, 2, 10, 6), 2, 40), ...kneePair('F3 knee', 0, 10, 2, 6, 2, 5, 0.96)] },
  // 150 + 10 x (6 x 2.2 - 2.2 x 2.2): under the ceiling the slopes cut the sides off.
  { name: 'attic, an Unheated flat ceiling 2.2 m over its floor, drawn whole through the slopes', truth: one(120, 233.6, 4.7), specs: [...storey, attic, ...slopes(1, 2.5), { ...flat('Ceiling', HOUSE, 4.7), type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }] },
  // The attic house's 240, and beside its External gable a vaulted extension 5 m long and d deep, its own slopes drawn: 5 d (2.5 + d / 4).
  ...[[5, 0], [5, 0.05], [5, 0.06], [6, 0], [6, 0.03], [6, 0.05]].map(([d, back]): Home => ({ name: `attic, a vaulted extension ${d} m deep, ${back} back`, truth: one(120 + 5 * d!, 240 + vaultedV(d!), 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), attic, ...vaulted(d!, back!)] })),
  ...[5, 6].map((d): Home => ({ name: `attic with knee walls 1.2 in, a vaulted extension ${d} m deep`, truth: one(96 + 5 * d, 225.6 + vaultedV(d), 5.5), specs: [...storey, ...slopes(1, 2.5), ...setIn(1.2), setInFloor(1.2), ...vaulted(d, 0)] })),
  { name: 'two storeys and a loft room, a vaulted extension on both', truth: one(230, 390 + 25 * 6.25, 8), specs: [...twoStoreys, loft, ...vaulted(5, 0, 2)] },
  // --- A small slip of the drawing changes a value by no more than the slip.
  ...[0.05, 0.051, 0.09, 0.3].map((over): Home => ({ name: `cold loft, a lean-to of 10 m drawn ${over} into the house`, truth: one(170, 300 + leanV(0, 10), 5), specs: [...coldHouse, ...lean(0, 10, 20, 5, over)] })),
  ...[2.49, 2.51, 2.54].map((at): Home => ({ name: `attic, the ceiling under its floor drawn at ${at}`, truth: one(120, 240, 5.5), specs: [...storey, ...slopes(1, 2.5), ...gables(0), attic, flat('Ceiling', HOUSE, at)] })),
  // The strip past the wall has no roof, so it is as high as its storey: 10 x 0.051 x 3.5. The home's top stays the ridge's.
  { name: 'chalet, its attic floor drawn 0.051 past the walls', truth: one(100, 218.76, 5.25), specs: [...chalet, floorAt('Attic', rect(0, 0.051, 10, 5.051), 1, 50)],
    known: { gives: one(100, 220.54, 5.25), why: 'the 0.5 m2 of the floor with no roof over it is as high as its storey, 3.5 m' } },
];

/**
 * The homes with an outside wall under a heated slope that goes on past it, by the volume (m3) with the space behind the wall:
 * the hand value and its voids or lofts, by the same sums. The zone holds that volume until the assessor does what the notice says.
 */
export const VOLUME_BEHIND_WALLS: ReadonlyMap<string, number> = new Map<string, number>(([
  [240, ['knee walls set in 0.5, floor to the walls', 'knee walls set in 1.2, floor to the walls', 'knee walls set in 1.9, floor to the walls', 'knee walls set in 2.4, floor to the walls', 'gallery, the attic over half behind knee walls', 'gallery, the ends of the voids drawn', 'attic floor in two pieces with a gap of 0.1', 'attic floor in three pieces', 'each slope in two pieces', 'a slope in pieces of 3 and 7 m', 'attic of 6 m, an end wall to the loft (drawn south)', 'attic of 6 m, an end wall to the loft (drawn north)', 'a slope drawn from its ridge', 'knee walls 1 m in, drawn 1 high', 'knee walls 1 m in, drawn 1.2 high', 'knee walls 1 m in, drawn 2.5 high', 'semi, knee walls 1 m in, a party gable', 'floor to the lines of two knee walls, one of them drawn', 'knee walls 1.75 in, the floor 0.05 short of them', 'knee walls 1.75 in, the floor 0.07 short of them', 'knee walls 1.75 in, the floor 0.1 short of them']],
  [470, ['catslide, loft knee wall of 1 m, floor to it']],
  [222, ['hip, knee walls set in 1.2 all round', 'hip, knee walls set in 1.9 all round', 'hipped roof, a room between end walls at the ends of the ridge']],
  [495, ['catslide over a vaulted kitchen, the wall over it External']],
  [534.4, ['loft conversion, slopes to the ridge, the collar an outside flat roof']],
  [312.67, ['L plan, knee walls 1 m in']],
  [398, ['the same, knee walls 0.5 in']],
  [394.5, ['knee walls 1 m in, dormer fronts on their line']],
  [305.25, ['knee walls 1.2 in, beside a wing whose upper floor is at 2.1']],
  [303.75, ['knee walls 1.2 in, beside a wing whose upper floor is at 2']],
  [340, ['knee walls 1.2 in, beside a wing wider than the room, the gable External', 'knee walls 1.2 in, beside a wing wider than the room, the gable Internal', 'knee walls 1.8 in, beside a wing wider than the room, the gable External', 'knee walls 1.8 in, beside a wing wider than the room, the gable Internal']],
  [288, ['one roof over attics at 2.5 and 2 m, knee walls 1 m in']],
  [419.87, ['mansard, knee walls where the slopes change']],
  [237.5, ['gallery on one side of the ridge, its knee wall 1 m in, a flat ceiling under the ridge']],
  [298.67, ['cross gables, knee walls 1.2 m in with returns to the wing\'s room']],
  [477.13, ['A-frame at 60 degrees, knee walls 1 m in on F2 and 2 m in on F3']],
  [333.75, ['attic with knee walls 1.2 in, a vaulted extension 5 m deep']],
  [360, ['attic with knee walls 1.2 in, a vaulted extension 6 m deep']],
] satisfies Array<[number, string[]]>).flatMap(([volume, names]) => names.map((name): [string, number] => [name, volume])));

/** What Vulcan gives a home: its hand values, its known others, or the volume with the space behind its outside walls. */
export const expectedValues = ({ name, truth, known }: Home): Values => {
  const behind = VOLUME_BEHIND_WALLS.get(name);
  return behind === undefined ? known?.gives ?? truth : { ...truth, zones: [[truth.zones[0]![0], behind]] };
};
