// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof that runs on into the roof behind it (`intoHouseRoof`) is the same roof at any bearing of
// the plan: one area, for an extension and a bay, over a loft and over a vaulted ceiling.
import { describe, expect, it } from 'vitest';
import { fitRoofPart, type RoofParameters, type StoreyOutline } from '../roofPart';

type P = { x: number; y: number };
const area = (ring: P[]) => Math.abs(ring.reduce((sum, p, i) => {
  const q = ring[(i + 1) % ring.length]!;
  return sum + p.x * q.y - q.x * p.y;
}, 0)) / 2;

/** The plan turned `bearing` degrees about a point off its corners; corners to `step` m (0: exact). */
const turned = (bearing: number, step: number) => {
  const r = (bearing * Math.PI) / 180;
  const mm = (v: number) => (step ? Math.round(v / step) * step : v);
  return ([x, y]: [number, number]): P => ({ x: mm(3 + x * Math.cos(r) - y * Math.sin(r)), y: mm(-1 + x * Math.sin(r) + y * Math.cos(r)) });
};

interface House { ring: Array<[number, number]>; up: [number, number] }
/** A hipped 45° roof over x 0 to 8, y 0 to 5. */
const HIPPED: House[] = [
  { ring: [[0, 0], [8, 0], [5.5, 2.5], [2.5, 2.5]], up: [0, 1] },
  { ring: [[8, 0], [8, 5], [5.5, 2.5]], up: [-1, 0] },
  { ring: [[8, 5], [0, 5], [2.5, 2.5], [5.5, 2.5]], up: [0, -1] },
  { ring: [[0, 5], [0, 0], [2.5, 2.5]], up: [1, 0] },
];

const outline = (ring: Array<[number, number]>, abuts: number[], rise: number, cold: boolean, at: (q: [number, number]) => P, part?: 'bay', house: House[] = HIPPED, pitch = 45): StoreyOutline => ({
  eaves: 2.5 - rise,
  ...(part ? { part } : { lower: true as const }),
  edges: ring.map((q, i) => ({ a: at(q), b: at(ring[(i + 1) % ring.length]!), wall: `W${i}`, fixed: abuts.includes(i) ? 'abuts' as const : null })),
  houseRoof: house.map(({ ring: slope, up }) => {
    // The way up from a point 1 km off, so its rounding turns nothing.
    const [foot, head] = [at(slope[0]!), at([slope[0]![0] + 1000 * up[0], slope[0]![1] + 1000 * up[1]])];
    return { ring: slope.map(at), foot, up: { x: (head.x - foot.x) / 1000, y: (head.y - foot.y) / 1000 }, base: rise, pitch, cold };
  }),
});

/** The plan area of a roof's slopes, and the area (m²) of the walls that close it. */
const measured = (o: StoreyOutline, p: Partial<RoofParameters>) => {
  const fit = fitRoofPart(o, { level: 0, at: { x: 0, y: 0 }, ...p } as RoofParameters);
  if ('problem' in fit) return fit.problem;
  const walls = (fit.closures ?? []).map((c) => {
    const mean = (pr: Array<{ t: number; h: number }>) => pr.slice(1).reduce((sum, q, i) => sum + ((q.t - pr[i]!.t) * (q.h + pr[i]!.h)) / 2, 0);
    return Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) * (mean(c.top) - mean(c.bottom));
  });
  return { plan: fit.faces.reduce((sum, f) => sum + area(f.ring), 0), walls: walls.reduce((sum, w) => sum + w, 0) };
};

/** One area at every bearing, 0 to 89 degrees, with corners to the centimetre, to the millimetre and exact. */
const sweep = (make: (at: (q: [number, number]) => P) => StoreyOutline, p: Partial<RoofParameters>, plan: number, walls: number) => {
  const wrong: string[] = [];
  for (const step of [0.01, 0.001, 0]) {
    // Corners to the centimetre change an area by up to 1 cm times the length of its edges.
    const off = step === 0.01 ? 0.25 : 0.03;
    for (let bearing = 0; bearing < 90; bearing += 1) {
      const got = measured(make(turned(bearing, step)), p);
      if (typeof got === 'string' || Math.abs(got.plan - plan) > off || Math.abs(got.walls - walls) > (step === 0.01 ? 0.1 : 0.02)) {
        wrong.push(`${bearing}°${step ? ` to ${step} m` : ' exact'}: ${typeof got === 'string' ? got : `${got.plan.toFixed(2)} m², walls ${got.walls.toFixed(2)} m²`}`);
      }
    }
  }
  expect(wrong).toEqual([]);
};

// An extension 4 × 3 m, its walls 0.3 m lower, hipped at 45°. Its ridge stands 2.0 m over its eaves,
// so it passes the house's wall heads 0.3 m up its slopes and runs on over x 4.3 to 7.7, narrowing
// to a point where the house roof reaches its ridge: 3.4 × 1.7 / 2 = 2.89 m² behind the wall line.
const EXTENSION: Array<[number, number]> = [[4, 5], [8, 5], [8, 8], [4, 8]];
// A bay 4 × 2 m level with the house's walls, hipped at 45°: 4 × 2 / 2 = 4 m² behind the wall line.
const T35 = Math.tan((35 * Math.PI) / 180);
const BAY: Array<[number, number]> = [[2, 5], [6, 5], [6, 7], [2, 7]];

describe('a roof that runs on into the roof behind it has one area at every bearing', () => {
  it.each([
    // A loft roof: no wall stands between two lofts.
    ['an extension, loft', {}, true, 0],
    // A vaulted ceiling beside a loft: the wall to the loft is the trapezium 3.4 and 0 m wide, 1.7 m high.
    ['an extension, vaulted, beside a loft', { use: 'vaulted' as const }, true, 2.89],
    ['an extension, vaulted, beside a vaulted ceiling', { use: 'vaulted' as const }, false, 0],
  ])('%s', (_name, p, cold, walls) => {
    sweep((at) => outline(EXTENSION, [0], 0.3, cold, at), p, 12 + 2.89, walls);
  });

  it('an extension with a mansard roof, vaulted, beside a loft', () => {
    // 45° up to 0.5 m, then 10°: its height h over the eaves, s in from a side, is s, then 0.5 + 0.176 (s − 0.5).
    // Over the wall head, h − 0.3 from s = 0.3 to 2.0 on each side: 2 × (0.02 + 0.30 + 0.20) = 1.04 m², the area of
    // the wall to the loft and, at 45°, of the roof behind the line.
    const over = 2 * (0.02 + 0.3 + (Math.tan((10 * Math.PI) / 180) * 1.5 ** 2) / 2);
    sweep((at) => outline(EXTENSION, [0], 0.3, true, at), { use: 'vaulted', mansard: true, breakHeight: 0.5, upperPitch: 10 }, 12 + over, over);
  });

  it('a bay with a mansard roof with a flat top, beside a loft: the wall goes up to the flat too', () => {
    // 45° up to 0.5 m, then flat: 0.5 m over 3 m and a triangle at each side.
    const over = 0.5 * 3 + 0.5 * 0.5;
    sweep((at) => outline(BAY, [0], 0, true, at, 'bay'), { pitchChoice: 45, mansard: true, breakHeight: 0.5, upperPitch: 0 }, 8 + over, over);
  });

  it('an extension between gable ends that would meet the house roof 0.13 m past its ridge is closed at the wall line', () => {
    // 3 × 2 m at 25°, its walls 0.2 m lower, against a 35° roof 6 m deep: 0.73 m over the wall head, it would meet the
    // 35° slope 0.73 / (0.70 − 0.47) = 3.13 m behind it, and the ridge is 3 m behind it.
    const gabled: House[] = [{ ring: [[0, 0], [9, 0], [9, 3], [0, 3]], up: [0, 1] }, { ring: [[9, 6], [0, 6], [0, 3], [9, 3]], up: [0, -1] }];
    sweep((at) => outline([[3, 6], [6, 6], [6, 8], [3, 8]], [0], 0.2, false, at, undefined, gabled, 35),
      { use: 'vaulted', pitchChoice: 25, edges: { W1: 'gable', W3: 'gable' } }, 6, 3 * (2 * Math.tan((25 * Math.PI) / 180) - 0.2));
  });

  it.each([
    ['beside a loft', true, 2.4 * 0.8 * T35],
    // Beside a warm slope, the two sides: each a triangle from the wall line's head to where the roofs meet.
    ['beside a vaulted ceiling', false, 0.8 * T35 * ((0.8 * T35) / (1 - T35))],
  ])('a bay with a mono roof between gable ends, %s', (_name, cold, walls) => {
    // 0.8 m deep at 35°, so 0.56 m over the wall head; it meets the 45° slope 0.56 / (1 − 0.70) = 1.87 m behind it.
    sweep((at) => outline([[2.8, 5], [5.2, 5], [5.2, 5.8], [2.8, 5.8]], [0], 0, cold, at, 'bay'),
      { pitchChoice: 35, edges: { W1: 'gable', W3: 'gable' } }, 2.4 * 0.8 + 2.4 * ((0.8 * T35) / (1 - T35)), walls);
  });

  it.each([['beside a loft', true, 4], ['beside a vaulted ceiling', false, 0]])('a bay, %s', (_name, cold, walls) => {
    sweep((at) => outline(BAY, [0], 0, cold, at, 'bay'), { pitchChoice: 45 }, 8 + 4, walls);
  });

  // A bay at the end of the house, hipped at the house's own 45°: its end slope and the house's hip end are one plane, and
  // the house's is the roof there. The bay is 4 × 2 m and runs on over the house's side slope alone: 4 × 2 / 2 = 4 m².
  // One 2 mm short of the end leaves a strip 2 mm wide along the whole hip.
  it.each([
    ['level with the end', 8, true, 4],
    ['level with the end, beside a vaulted ceiling', 8, false, 0],
    ['2 mm short of the end', 7.998, true, 4],
    ['2 mm short of the end, beside a vaulted ceiling', 7.998, false, 0],
  ])('a bay %s of a hipped house', (_name, end, cold, walls) => {
    sweep((at) => outline([[4, 5], [end, 5], [end, 7], [4, 7]], [0], 0, cold, at, 'bay'), { pitchChoice: 45 }, 8 + 4, walls);
  });

  it('a wide, shallow bay level with the end of a hipped house', () => {
    // 4.5 × 0.9 m: its front slope goes on up behind the wall line, so it runs on over 4.5 × 2.25 / 2 m².
    sweep((at) => outline([[3.5, 5], [8, 5], [8, 5.9], [3.5, 5.9]], [0], 0, false, at, 'bay'), { pitchChoice: 45 }, 4.5 * 0.9 + 4.5 ** 2 / 4, 0);
  });

  it('an extension in the middle of the rear wall, as steep as the house: both its slopes run on', () => {
    // 5 × 4 m, hipped at 45°, its walls 0.5 m lower: 4 m wide over the wall head, to a point 2 m behind it.
    sweep((at) => outline([[1.5, 5], [6.5, 5], [6.5, 9], [1.5, 9]], [0], 0.5, false, at), { use: 'vaulted' }, 20 + (4 * 2) / 2, 0);
  });

  it('a bay level with a hipped end that is steeper: no strip along the eaves of the hip end', () => {
    // 2 × 0.6 m at 30°, hipped, on a house at 35°: behind the wall line its ends rise at 30° to 1 m in, and the house
    // slope reaches them at 35°: a triangle 2 m wide and tan 30° / tan 35° deep. The bay is below the hip end beside it.
    sweep((at) => outline([[6, 5], [8, 5], [8, 5.6], [6, 5.6]], [0], 0, false, at, 'bay', HIPPED, 35), { pitchChoice: 30 }, 1.2 + Math.tan(Math.PI / 6) / T35, 0);
  });

  it('a bay with gable ends, level with the gable end of the house: a wall at each side', () => {
    // As the mono bay above, 2.4 m wide at the end of a house with gable ends.
    const gabled: House[] = [{ ring: [[0, 0], [8, 0], [8, 2.5], [0, 2.5]], up: [0, 1] }, { ring: [[8, 5], [0, 5], [0, 2.5], [8, 2.5]], up: [0, -1] }];
    sweep((at) => outline([[5.6, 5], [8, 5], [8, 5.8], [5.6, 5.8]], [0], 0, false, at, 'bay', gabled),
      { pitchChoice: 35, edges: { W1: 'gable', W3: 'gable' } }, 2.4 * 0.8 + 2.4 * ((0.8 * T35) / (1 - T35)), 0.8 * T35 * ((0.8 * T35) / (1 - T35)));
  });

  it.each([
    // 45°, level with the house at its side: it meets the rear slope along the hip, 2 m back.
    ['2 × 4 m at the corner, one gable side', [[0, 5], [2, 5], [2, 9], [0, 9]], 0, 45, { W1: 'gable' }, 8 + (2 * 2) / 2],
    // 30°, 2 m up the slope and 0.3 m lower: 0.85 m over the wall head, so it meets the 45° slope 2.02 m back, at the hip's side.
    ['4 × 2 m between gable sides, 2 m in from the end', [[2, 5], [6, 5], [6, 7], [2, 7]], 0.3, 30, { W1: 'gable', W3: 'gable' }, 8 + (4 * (2 * Math.tan(Math.PI / 6) - 0.3)) / (1 - Math.tan(Math.PI / 6))],
  ] as const)('an extension whose run-on stops at a hip, %s: it runs on at every bearing', (_name, ring, rise, pitchChoice, edges, plan) => {
    const wrong: string[] = [];
    for (let bearing = 0; bearing < 90; bearing += 1) {
      const got = measured(outline(ring.map(([x, y]) => [x, y]), [0], rise, false, turned(bearing, 0.01)), { use: 'vaulted', pitchChoice, edges });
      if (typeof got === 'string' || Math.abs(got.plan - plan) > 0.25) wrong.push(`${bearing}°: ${JSON.stringify(got)}, not ${plan.toFixed(2)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a bay steeper than the hipped house it stands at the end of: its slopes join the house roof at every bearing', () => {
    // 2 × 0.6 m at 35° at the end of a house 10 × 7 m hipped at 30°. Two of its slopes meet on the wall line.
    const house: House[] = [
      { ring: [[0, 0], [10, 0], [6.5, 3.5], [3.5, 3.5]], up: [0, 1] }, { ring: [[10, 0], [10, 7], [6.5, 3.5]], up: [-1, 0] },
      { ring: [[10, 7], [0, 7], [3.5, 3.5], [6.5, 3.5]], up: [0, -1] }, { ring: [[0, 7], [0, 0], [3.5, 3.5]], up: [1, 0] },
    ];
    const draw = (bearing: number, step: number) => measured(outline([[0, 7], [2, 7], [2, 7.6], [0, 7.6]], [0], 0, false, turned(bearing, step), 'bay', house, 30), { pitchChoice: 35 });
    const { plan } = draw(0, 0) as { plan: number };
    for (let bearing = 0; bearing < 360; bearing += 1) expect([bearing, draw(bearing, 0.001)]).toEqual([bearing, { plan: expect.closeTo(plan, 1), walls: expect.closeTo(0, 1) }]);
  });

  it('a ridge that only just passes over a hip of the house is one roof, or refused by name: never one with a slope missing', () => {
    // A house 9 × 6 m hipped at 30°. An extension 5 m wide at its corner, its walls 0.3 m lower, its ridge 2.5 m in.
    const house: House[] = [
      { ring: [[0, 0], [9, 0], [6, 3], [3, 3]], up: [0, 1] }, { ring: [[9, 0], [9, 6], [6, 3]], up: [-1, 0] },
      { ring: [[9, 6], [0, 6], [3, 3], [6, 3]], up: [0, -1] }, { ring: [[0, 6], [0, 0], [3, 3]], up: [1, 0] },
    ];
    /** The pitch whose ridge stands `over` m over the hip end there. */
    const pitchOver = (over: number) => (Math.atan((over + 0.3 + 2.5 * Math.tan(Math.PI / 6)) / 2.5) * 180) / Math.PI;
    const draw = (bearing: number, pitchChoice: number) => measured(outline([[0, 6], [5, 6], [5, 8], [0, 8]], [0], 0.3, false, turned(bearing, 0.001), undefined, house, 30),
      { use: 'vaulted', edges: { W2: 'gable' }, pitchChoice });
    const wrong: string[] = [];
    for (let bearing = 0; bearing < 90; bearing += 1) {
      // 7 mm over: it stops at the hip. Each slope runs on over a triangle from 0.3 m up it to the ridge line:
      // (2.5 − 0.3 / tan) × 1.45 / tan 30° / 2 = 2.60 m².
      const level = draw(bearing, pitchOver(0.007));
      if (typeof level === 'string' || Math.abs(level.plan - (10 + 2 * 2.6)) > 0.05) wrong.push(`${bearing}°, 7 mm: ${JSON.stringify(level)}`);
      // 3 cm over, the limit: it stops at the hip, or passes it on both its slopes, to the far side of the house.
      const limit = draw(bearing, pitchOver(0.03));
      if (typeof limit === 'string' ? limit !== 'Vulcan cannot join The roof to the roof behind it. Give The roof a lower pitch.'
        : ![10 + 2 * 2.66, 10 + 4 * 2.66].some((plan) => Math.abs(limit.plan - plan) < 0.3)) wrong.push(`${bearing}°, 3 cm: ${JSON.stringify(limit)}`);
      // The fix the refusal names draws the roof.
      if (typeof draw(bearing, 34) === 'string') wrong.push(`${bearing}° at 34°`);
    }
    expect(wrong).toEqual([]);
  });
});
