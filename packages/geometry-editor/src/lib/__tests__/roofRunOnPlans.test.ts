// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Lower extensions drawn in the store at any bearing, corners to the centimetre: each roof has one area, and one default
// pitch, at every bearing.
import { afterEach, describe, expect, it } from 'vitest';
import { getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { drawRoofPart, roofParameters, roofRefitOffered } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { LOWER_PLANS, planStore, turnedPlan, type LowerPlan } from './lowerPlans';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

type Store = ReturnType<typeof createGeometryStore>;
const all = (s: Store) => Object.values(s.getState().elementsById);
const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((sum, p, i) => {
  const q = ring[(i + 1) % ring.length]!;
  return sum + p.x * q.y - q.x * p.y;
}, 0)) / 2;

/** Each roof's plan area (m²), its closing walls' area (m²) and its main pitch; or why it is refused. */
const roofs = (plan: LowerPlan, bearing: number, digits: number, use: 'loft' | 'vaulted', pitches: number[] = []) => {
  const { els, at } = turnedPlan(plan, bearing, digits);
  const s = planStore(els);
  return plan.at.map((point, i) => {
    const drawn = drawRoofPart(s.getState(), { level: 0, at: at(point), pitchChoice: pitches[i], ...(use === 'vaulted' ? { use } : {}) });
    if ('problem' in drawn) return drawn.problem;
    const anchor = s.getState().elementsById[drawn.anchorId]!;
    const members = getHemieBundleMembers(all(s), getHemieBundle(anchor)!.bundle_id);
    const slopes = members.filter((m) => m.coordinates.length > 2) as Array<(typeof members)[number] & { pitch: number }>;
    expect(roofParameters(anchor)!.pitchChoice).toBe(pitches[i]);
    if (roofRefitOffered(anchor, all(s))) return 'offers Refit as drawn';
    return {
      plan: slopes.reduce((sum, m) => sum + planArea(m.coordinates), 0),
      walls: members.filter((m) => m.coordinates.length === 2).reduce((sum, m) => sum + ((m as { area?: number }).area ?? 0), 0),
      pitch: Math.max(...slopes.map((m) => m.pitch)),
    };
  });
};

describe('a lower roof in the store is one roof at every bearing', () => {
  it('by hand: the extension in the middle of the rear wall is its plan and a triangle behind the wall', () => {
    // 3.7 × 2.9 m; its 45° slopes pass the wall head 0.2 m up, so 3.3 m wide there, to a point 1.65 m behind it.
    const [, ext] = roofs(LOWER_PLANS.midExt, 0, 3, 'vaulted');
    expect(ext).toEqual({ plan: expect.closeTo(3.7 * 2.9 + (3.3 * 1.65) / 2, 2), walls: 0, pitch: 45 });
  });

  it('by hand: a side wall 0.1 m in from the end of the house keeps its two corners at every bearing', () => {
    // 5.3 × 3 m at 40°, its walls 0.4 m lower: its slopes pass the wall head 0.4 m up, and its ridge runs
    // back over the house's 35° rear slope to the point where the two are one height.
    const [half, low, high] = [2.65, Math.tan((35 * Math.PI) / 180), Math.tan((40 * Math.PI) / 180)];
    const plan = 5.3 * 3 + ((half - 0.4 / high) * (half * high - 0.4)) / low;
    for (let bearing = 0; bearing < 360; bearing += 11) {
      const [, ext] = roofs(LOWER_PLANS.stepExt, bearing, 2, 'vaulted', [35, 40]);
      expect([bearing, ext]).toEqual([bearing, { plan: expect.closeTo(plan, 0), walls: expect.any(Number), pitch: 40 }]);
    }
  });

  it('by hand: past the end of the house, the line of the wall an extension abuts is a gable end', () => {
    // 4.5 x 2 m at 12°, its walls 0.3 m lower: no slope of its own meets the house's, so it ends at the house walls.
    const rise = Math.tan((12 * Math.PI) / 180);
    const [gable, rear, wing] = [(1.5 * 1.5 * rise) / 2, 2.5 * (2 * rise - 0.3) + (0.5 * (3.5 * rise - 0.6)) / 2, (2 * rise - 0.3) ** 2 / rise / 2];
    expect(roofs(LOWER_PLANS.cornerPast, 0, 3, 'vaulted', [40, 12])[1]).toEqual({ plan: expect.closeTo(9, 1), walls: expect.closeTo(gable + rear + wing, 1), pitch: 12 });
  });

  it('by hand: a 2 m square in an inside corner of a T, at two bearings whose rounding leaves a crumb past the valley', () => {
    // At 23°, its walls 0.1 m lower, under 40° slopes: each of its slopes passes the wall head at `pass` from its eaves, and
    // runs back over the house slope to the end of the hip, `back` behind the corner both ways.
    const [low, high] = [Math.tan((23 * Math.PI) / 180), Math.tan((40 * Math.PI) / 180)];
    const back = (2 * low - 0.1) / (high - low);
    const pass = 0.1 / low;
    const els = LOWER_PLANS.cornerT.els.filter((e) => e.name.startsWith('h'));
    const points = [[7, 5], [9, 5], [9, 7], [7, 7]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    const walls = [1, 2].map((i) => ({ ...els[0]!, name: `e${i}`, height: 2.4, width: 2, coordinates: [points[i]!, points[i + 1]!] }));
    const plan: LowerPlan = { els: [...els, ...walls, { ...els.find((e) => e.name === 'hf')!, name: 'ef', coordinates: points }], at: [[2, 2], [8, 6]] };
    const want = { plan: expect.closeTo(4 + (2 - pass) * back, 1), walls: 0, pitch: 23 };
    expect([[312, 2], [351, 3]].map(([bearing, digits]) => roofs(plan, bearing!, digits!, 'vaulted', [40])[1])).toEqual([want, want]);
  });

  it('by hand: an extension whose walls stop up to 8 cm short of each other, or of the house, is the part they close', () => {
    // With no floors drawn: the walls alone close it, as they close the storey's outline. One end of one wall is moved.
    const short = (name: 'rearExt' | 'porch', wall: string, end: 0 | 1, dy: number): LowerPlan => ({
      at: LOWER_PLANS[name].at,
      els: LOWER_PLANS[name].els.filter((e) => e.coordinates.length === 2)
        .map((e) => (e.name === wall ? { ...e, coordinates: e.coordinates.map((q, i) => (i === end ? { ...q, y: q.y + dy } : q)) } : e)),
    });
    const plans = { rearExt: [8.2 * 5.3, 4.1 * 2.8 + 1.17], porch: [48, 3] };
    const wrong: string[] = [];
    for (const gap of [0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08]) {
      for (const [name, wall, end, dy] of [['rearExt', 'e1', 1, -gap], ['rearExt', 'e1', 0, gap], ['rearExt', 'e3', 1, gap], ['porch', 'p3', 0, -gap], ['porch', 'p1', 1, -gap]] as const) {
        for (const bearing of [0, 37, 74]) {
          roofs(short(name, wall, end, dy), bearing, 2, 'loft', [35, 20]).forEach((got, i) => {
            // A part's plan changes by less than the gap along the wall that was moved.
            if (typeof got === 'string' || Math.abs(got.plan - plans[name][i]!) > 0.3) wrong.push(`${gap} m, ${wall} end ${end} at ${bearing}°, roof ${i + 1}: ${JSON.stringify(got)}, not ${plans[name][i]}`);
          });
        }
      }
    }
    expect(wrong.slice(0, 12)).toEqual([]);
  });

  it.each(Object.keys(LOWER_PLANS) as Array<keyof typeof LOWER_PLANS>)('%s', (name) => {
    const plan = LOWER_PLANS[name];
    const wrong: string[] = [];
    for (const use of ['vaulted', 'loft'] as const) {
      const wanted = roofs(plan, 0, 6, use);
      for (let bearing = 0; bearing < 360; bearing += use === 'vaulted' && bearing < 90 ? 1 : 47) {
        roofs(plan, bearing, 2, use).forEach((got, i) => {
          const want = wanted[i]!;
          // Walls a centimetre longer or shorter change a roof's plan by up to 1 cm × their length.
          if (typeof want === 'string' || typeof got === 'string' || got.pitch !== want.pitch || Math.abs(got.plan - want.plan) > 0.3 || Math.abs(got.walls - want.walls) > 0.1) {
            wrong.push(`${use}, ${bearing}°, roof ${i + 1}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
          }
        });
      }
    }
    expect(wrong.slice(0, 12)).toEqual([]);
  }, 120_000);
});

describe('default pitches, by hand from the plans', () => {
  it.each([['fullExt', 1, 34], ['adjTwo', 2, 30], ['wrap', 1, 5], ['Lext', 1, 8]] as const)('%s, roof %i takes %i degrees', (name, k, pitch) => {
    expect(roofs(LOWER_PLANS[name], 0, 3, 'loft')[k]).toMatchObject({ pitch });
  });
});

describe('three heights in a row', () => {
  it('drawn lowest first, each roof follows the one it runs on into after an edit of the house roof', () => {
    const { els, at } = turnedPlan(LOWER_PLANS.tiers, 0, 3);
    const s = planStore(els);
    const ids = [2, 1, 0].map((k) => {
      const drawn = drawRoofPart(s.getState(), { level: 0, at: at(LOWER_PLANS.tiers.at[k]!), ...(k ? {} : { pitchChoice: 40 }) });
      if ('problem' in drawn) throw new Error(drawn.problem);
      return drawn.anchorId;
    });
    const house = s.getState().elementsById[ids[2]!]!;
    expect(drawRoofPart(s.getState(), { ...roofParameters(house)!, pitchChoice: 12 }, house)).not.toHaveProperty('problem');
    expect(ids.map((id) => roofRefitOffered(s.getState().elementsById[id]!, all(s)))).toEqual([false, false, false]);
  });
});

describe('the house roof set to Room, then back to Loft, with a lower roof beside it', () => {
  // The room raises the house walls by the floor zone (0.25 m), and Loft takes it off again.
  it.each(([2, 2.1, 2.2, 2.25, 2.3, 2.4] as const).flatMap((height) => ([['new', false], ['existing', true]] as const).map(([build, existing]) => [height, build, existing] as const)))(
    'extension walls %s m, a %s building: the lower roof stays over the extension, with no Refit', (height, _, existing) => {
      for (const [name, plan] of [['rearExt', 11.48], ['midExt', 10.73]] as const) {
        const { els, at } = turnedPlan(LOWER_PLANS[name], 0, 3);
        const s = planStore(els.map((e) => (e.height === undefined ? e : { ...e, height: e.name.startsWith('h') ? 2.5 : height })), existing);
        const ids = LOWER_PLANS[name].at.map((point) => {
          const drawn = drawRoofPart(s.getState(), { level: 0, at: at(point) });
          if ('problem' in drawn) throw new Error(drawn.problem);
          return drawn.anchorId;
        });
        const house = () => s.getState().elementsById[ids[0]!]!;
        /** The lower roof's members, their plan area (m²) in front of the house and behind its wall, and their heights. */
        const lower = () => {
          const members = getHemieBundleMembers(all(s), getHemieBundle(s.getState().elementsById[ids[1]!]!)!.bundle_id);
          const area = (runOn: boolean) => members.filter((m) => m.coordinates.length > 2 && !!(getHemieBundle(m) as { run_on?: true }).run_on === runOn).reduce((sum, m) => sum + planArea(m.coordinates), 0);
          expect(ids.map((id) => roofRefitOffered(s.getState().elementsById[id]!, all(s)))).toEqual([false, false]);
          expect(area(false)).toBeCloseTo(plan, 1);
          return { behind: area(true), shape: members.map((m) => [m.name, m.coordinates, (m as { base_height?: number }).base_height]) };
        };
        const set = (use: 'room' | 'loft') => {
          const steps = s.getState().historyIndex;
          const drawn = drawRoofPart(s.getState(), { ...roofParameters(house())!, use, ...(use === 'room' ? { kneeWallHeight: 1, maxCeilingHeight: 2.2 } : {}) }, house());
          if ('problem' in drawn) throw new Error(drawn.problem);
          ids[0] = drawn.anchorId;
          s.getState().saveToHistory('settled');
          expect(s.getState().historyIndex - steps).toBe(1);
        };
        const tops = () => all(s).filter((e) => /^h\d$/.test(e.name)).map((e) => (e as { height: number }).height);
        const loft = lower();
        set('room');
        expect(new Set(tops())).toEqual(new Set([2.75]));
        // A higher house slope meets the lower roof nearer its wall.
        expect(lower().behind).toBeLessThan(loft.behind);
        set('loft');
        expect(new Set(tops())).toEqual(new Set([2.5]));
        expect(lower()).toEqual(loft);
      }
    });
});

describe('Refit on a vaulted lower roof beside a house with gable ends', () => {
  it.each(Object.keys(LOWER_PLANS) as Array<keyof typeof LOWER_PLANS>)('%s: not offered as drawn, it follows an edit of the house roof, and a house roof moved by hand offers it', (name) => {
    const plan = LOWER_PLANS[name];
    const last = plan.els.filter((e) => /^h\d/.test(e.name)).length - 1;
    for (let bearing = 0; bearing < 360; bearing += 23) {
      const { els, at } = turnedPlan(plan, bearing, 2);
      const s = planStore(els);
      const drawn = plan.at.map((point, i) => drawRoofPart(s.getState(), { level: 0, at: at(point), ...(i ? { use: 'vaulted' } : { edges: { h1: 'gable', [`h${last}`]: 'gable' } }) }));
      const ids = drawn.flatMap((d) => ('problem' in d ? [] : [d.anchorId]));
      const offered = () => ids.map((id) => roofRefitOffered(s.getState().elementsById[id]!, all(s)));
      expect([bearing, offered()]).toEqual([bearing, ids.map(() => false)]);
      const house = s.getState().elementsById[ids[0]!]!;
      const edit = drawRoofPart(s.getState(), { ...roofParameters(house)!, pitchChoice: 40 }, house);
      if ('problem' in edit) throw new Error(`${bearing}°: ${edit.problem}`);
      // The roof's first slope, at some bearings another one now.
      ids[0] = edit.anchorId;
      expect([bearing, offered()]).toEqual([bearing, ids.map(() => false)]);
      // The house's slopes 0.1 m higher: the walls that close a lower roof over them change by 0.1 m × their length.
      const members = (id: string) => getHemieBundleMembers(all(s), getHemieBundle(s.getState().elementsById[id]!)!.bundle_id);
      const closed = ids.map((id, i) => i > 0 && members(id).some((m) => m.coordinates.length === 2));
      const slopes = new Set(members(ids[0]!).filter((m) => m.coordinates.length > 2).map((m) => m.id));
      s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id, slopes.has(id) ? { ...e, base_height: (e as { base_height: number }).base_height + 0.1 } as typeof e : e])) }));
      expect([bearing, offered().map((is, i) => is || !closed[i])]).toEqual([bearing, ids.map(() => true)]);
      expect([bearing, closed.includes(true)]).toEqual([bearing, !['wrap', 'Lext'].includes(name)]);
    }
  });
});
