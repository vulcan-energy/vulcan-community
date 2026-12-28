// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof runs the length of its own building part, whatever joins that part's sides (RdSAP 10: the
// room's own measured length and width; another part's roof is no deduction). `roofRoomSweep.ts` reads the same floor
// beside one turned part, by the walls of the room; here the parts are square to the house, at any place on its sides, and
// what stands on a slope that runs on under another part's roof is read as the assessor meets it.
import { beforeAll, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { dormerHostAt } from '../dormerGeometry';
import { withWriterRow } from '../../geometry/io/openFixes';
import { detachPart, getHemieBundle } from '../hemieBundles';
import { roofProfileAlong, type RoofFit } from '../fitRoof';
import { findHostRoofId } from '../pvHostDerivation';
import { drawnRoofFaults, drawRoofPart, fittedRoofAnchors, roofFaultIssueOf, roofParameters, roofPartFit, roofArms, roofRoom, roofWingLabels, roofWings, roomOverChoices, slopesOneWayOf, spanPoint, wingWall, type RoofParameters } from '../roofPart';
import { roofPartSpaces } from '../roofPartSpace';
import { currentUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

/** A part on the back (`N`) or front (`S`) wall: from `a` along it, `w` wide, `d` deep. */
interface Part { side: 'N' | 'S'; a: number; w: number; d: number }
const point = (x: number, y: number) => ({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });

/** The outline of an L × W house with parts on its sides, none on a corner, turned `deg`; `gables`: its end walls and the parts' outer walls. */
function house(L: number, W: number, parts: Part[], deg = 0) {
  const corners: Array<{ x: number; y: number }> = [];
  const gables: string[] = [];
  const side = (which: Part['side']) => parts.filter((p) => p.side === which).sort((p, q) => p.a - q.a);
  corners.push({ x: 0, y: 0 });
  for (const { a, w, d } of side('S')) {
    gables.push(`W${corners.length + 1}`);
    corners.push({ x: a, y: 0 }, { x: a, y: -d }, { x: a + w, y: -d }, { x: a + w, y: 0 });
  }
  gables.push(`W${corners.length}`);
  corners.push({ x: L, y: 0 }, { x: L, y: W });
  for (const { a, w, d } of side('N').reverse()) {
    gables.push(`W${corners.length + 1}`);
    corners.push({ x: a + w, y: W }, { x: a + w, y: W + d }, { x: a, y: W + d }, { x: a, y: W });
  }
  gables.push(`W${corners.length}`);
  corners.push({ x: 0, y: W });
  const t = (deg * Math.PI) / 180;
  return { ring: corners.map(({ x, y }) => point(x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t))), gables };
}

/** The plan's walls, and the roof with a room the fit gives over them. */
function fitOver(plan: ReturnType<typeof house> & { inside?: { x: number; y: number } }, room: Partial<RoofParameters> = {}) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(plan.ring.map((a, i) => {
    const b = plan.ring[(i + 1) % plan.ring.length]!;
    return { name: `W${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ ...a, z: 0 }, { ...b, z: 0 }], width: Math.hypot(b.x - a.x, b.y - a.y), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 } as unknown as Omit<Element, 'id'>;
  }));
  const middle = { x: (plan.ring[0]!.x + plan.ring[plan.ring.length - 1]!.x) / 2, y: (plan.ring[0]!.y + plan.ring[plan.ring.length - 1]!.y) / 2 };
  const p = { level: 0, at: plan.inside ?? { x: middle.x + 0.1, y: middle.y + 0.1 }, use: 'room', edges: Object.fromEntries(plan.gables.map((w) => [w, 'gable'])), kneeWallHeight: 0.6, maxCeilingHeight: 2.1, ...room } as RoofParameters;
  const view = roofPartFit(Object.values(store.getState().elementsById), p, store.getState());
  if ('problem' in view) throw new Error(view.problem);
  return { store, p, view };
}
/** The room of width `width` drawn over the part `L` long and `W` wide. */
function drawOver(plan: Parameters<typeof fitOver>[0], L: number, W: number, room: Partial<RoofParameters>) {
  const { store, p, view } = fitOver(plan, room);
  const wings = roofWings(view.fit);
  const wing = wings.find((w) => Math.abs(w.length - L) < 0.05 && Math.abs(w.w - W) < 0.05);
  if (!wing) throw new Error(`No part is ${L} m by ${W} m: ${wings.map((w) => `${w.length.toFixed(2)} by ${w.w.toFixed(2)}`).join(', ')}`);
  const drawn = drawRoofPart(store.getState(), { ...p, roomWing: wingWall(view.outline, wings, wing)! });
  if ('problem' in drawn) throw new Error(drawn.problem);
  return store;
}
const elementsOf = (store: ReturnType<typeof drawOver>) => Object.values(store.getState().elementsById);
/** The faults of the roof with its planes as the assessor's own: its cover too, each plane once. */
const faultsAsDrawn = (store: ReturnType<typeof drawOver>) => {
  const anchor = fittedRoofAnchors(elementsOf(store))[0]!;
  const drawn = { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor), drawn: true } } } } as unknown as Element;
  return [...drawnRoofFaults({ ...store.getState().elementsById, [anchor.id]: drawn }, store.getState()).values()].flat();
};
/** What stops the run or warns about the shape and place of the roof's planes and walls, as the editor lists it. */
const roofSaid = (store: ReturnType<typeof drawOver>) => elementsOf(store).flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message))
  .filter((m) => /Change the roof planes|over the same area|rises past|inside the house|footprint|standing on|Top points/.test(m));
/** The planes and walls of the roof HEM takes, by name with their area: not one the converter leaves out (`run_on` 'loft'). */
const roofForHem = (store: ReturnType<typeof drawOver>) => elementsOf(store).filter((e) => e.name.startsWith('Roof 1 ') && getHemieBundle(e)?.run_on !== 'loft')
  .map((e) => [e.name, (e as { area?: number }).area, (e as { pitch?: number }).pitch, (e as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof]).sort();
const floorOf = (store: ReturnType<typeof drawOver>) => roofPartSpaces(elementsOf(store))[0]!.floorArea;

describe('a room runs the length of its own part', () => {
  // The same plans each run: a linear congruential generator.
  let seed = 7;
  const next = (lo: number, hi: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.round((lo + (seed / 2147483648) * (hi - lo)) * 100) / 100;
  };
  const plans = Array.from({ length: 24 }, (_, k) => {
    const [L, W] = [next(8, 13), next(5, 7)];
    // Narrower than the house, so the house is the body whichever way its roof is cut.
    const part = (side: Part['side']): Part => {
      const w = next(2, 0.85 * W);
      return { side, a: next(0.4, L - w - 0.4), w, d: next(1.5, 4) };
    };
    const parts = k % 3 === 0 ? [part('N'), part('S')] : [part('N')];
    return { L, W, parts, deg: k % 2 ? next(0, 90) : 0, with: parts.map(({ side, a, w, d }) => `${w} × ${d} m on ${side} at ${a}`).join(' and ') };
  });
  it.each(plans)('$L × $W m at $deg°, $with', ({ L, W, parts, deg }) => {
    const width = Math.round((W - 1.6) * 100) / 100;
    const store = drawOver(house(L, W, parts, deg), L, W, { roomWalls: 'set-in', roomWidth: width });
    // The outline's corners are to the centimetre: 1 cm of length and width.
    expect(Math.abs(floorOf(store) - L * width)).toBeLessThanOrEqual((L + width) * 0.01);
    const anchor = fittedRoofAnchors(elementsOf(store))[0]!;
    expect(roofFaultIssueOf(anchor, store.getState().elementsById, store.getState())).toBeFalsy();
    expect(faultsAsDrawn(store)).toEqual([]);
    // Saved and opened again it is the same roof, with no notice.
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(store.getState().getDocumentCsv()).notices.filter((n) => n.includes('Roof 1'))).toEqual([]);
    expect(floorOf(again)).toBeCloseTo(floorOf(store), 2);
  });

  it('a front slope that comes over the room\'s back slope at two places is drawn once at each', () => {
    // 11.67 × 7.36 m, turned: a 6.39 m wide part at one end of its back, and a hipped 3.99 m wide one at the other.
    const ring = [[0, 0], [7.36, 9.06], [0, 15.04], [-2.52, 11.94], [-0.87, 10.6], [-1.69, 9.6], [-5.48, 12.68], [-9.5, 7.71]].map(([x, y]) => point(x!, y!));
    const store = drawOver({ ring, gables: ['W1', 'W6', 'W7'] }, 11.67, 7.36, { roomWalls: 'set-in', roomWidth: 6.36, kneeWallHeight: 0.3 });
    const plans = elementsOf(store).filter((e) => getHemieBundle(e)?.run_on === 'loft').map((e) => JSON.stringify(e.coordinates));
    expect(new Set(plans).size).toBe(plans.length);
    expect(faultsAsDrawn(store)).toEqual([]);
  });
});

// 10 × 6 m with a 4 × 3 m part on its back, at its end (an L) and in the middle (a T).
const L = { ring: [[0, 0], [10, 0], [10, 9], [6, 9], [6, 6], [0, 6]].map(([x, y]) => point(x!, y!)), gables: ['W1', 'W2', 'W5'] };
const T = house(10, 6, [{ side: 'N', a: 3, w: 4, d: 3 }]);
const SET_IN = { roomWalls: 'set-in', roomWidth: 4.4 } as const;

describe('a roof with a room under another part\'s loft, once detached', () => {
  it.each([['L', L], ['T', T]])('an %s: no fault, and HEM takes the planes and walls it took', (_, plan) => {
    const store = drawOver(plan, 10, 6, SET_IN);
    expect(floorOf(store)).toBeCloseTo(44, 1);
    const [before, all] = [roofForHem(store), elementsOf(store)];
    const covering = all.filter((e) => getHemieBundle(e)?.run_on === 'loft').map((e) => e.name);
    expect(covering.length).toBeGreaterThan(0);
    const roof = all.filter((e) => getHemieBundle(e)).length;
    detachPart(store, fittedRoofAnchors(all)[0]!);
    expect(elementsOf(store).filter((e) => getHemieBundle(e))).toEqual([]);
    expect(roofSaid(store)).toEqual([]);
    expect(roofForHem(store)).toEqual(before);
    expect(currentUndoToast()!.message).toBe(`Detached 'Roof 1'. It is now ${roof - covering.length} separate elements. Vulcan deleted ${covering.map((name) => `'${name}'`).join(' and ')}: HEM takes the room's slope below.`);
    // One step: Undo puts the roof back with the piece that went.
    store.getState().undo();
    expect(elementsOf(store).filter((e) => getHemieBundle(e)?.run_on === 'loft').map((e) => e.name).sort()).toEqual([...covering].sort());
  });
});

it('what stands on the piece that Detach deletes: a panel takes the plane under it, and a roof window is named', () => {
  const store = drawOver(T, 10, 6, SET_IN);
  const all = elementsOf(store);
  const plane = (name: string) => elementsOf(store).find((e) => e.name === name)! as Element & { pitch: number; orientation360: number };
  const piece = plane(all.find((e) => getHemieBundle(e)?.run_on === 'loft')!.name);
  const middle = { x: piece.coordinates.reduce((sum, q) => sum + q.x, 0) / piece.coordinates.length, y: piece.coordinates.reduce((sum, q) => sum + q.y, 0) / piece.coordinates.length };
  const coordinates = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: middle.x + x! * 0.2, y: middle.y + y! * 0.2, z: 1 }));
  const zoneId = store.getState().zones[0]!.id;
  const on = { zoneId, parent_element: null, width: 0.4, height: 0.4, base_height: 0 };
  const [panelId] = store.getState().addElements([{ ...on, name: 'PV 1', type: 'OnSiteGeneration', coordinates, pitch: 1, orientation360: 1 } as unknown as Omit<Element, 'id'>]);
  store.getState().updateElement(panelId!, { coordinates, _pitchUserOverride: false, _orientationUserOverride: false, _baseHeightUserOverride: false } as Partial<Element>);
  const [windowId] = store.getState().addElements([{ ...on, name: 'Roof window 1', type: 'BuildingElementTransparent', parent_element: piece.name, coordinates, pitch: piece.pitch, orientation360: piece.orientation360 } as unknown as Omit<Element, 'id'>]);
  const now = (id: string | undefined) => store.getState().elementsById[id!]! as Element & { _pvHostRoofId?: string; pitch: number; orientation360: number };
  expect(now(panelId)._pvHostRoofId).toBe(piece.id);

  detachPart(store, fittedRoofAnchors(all)[0]!);
  const host = store.getState().elementsById[now(panelId)._pvHostRoofId!]! as Element & { pitch: number; orientation360: number };
  expect(host.name).toMatch(/^Roof 1 W\d+ slope$/);
  expect([now(panelId).pitch, now(panelId).orientation360]).toEqual([host.pitch, host.orientation360]);
  expect(now(windowId).parent_element).toBeNull();
  const said = currentUndoToast()!.message;
  expect(said).toContain(` 'PV 1' is now on '${host.name}'.`);
  expect(said).toContain(" 'Roof window 1' is on no roof now. Place it again.");
  store.getState().undo();
  expect(store.getState().elementsById[now(panelId)._pvHostRoofId!]?.name).toBe(piece.name);
  expect(now(windowId).parent_element).toBe(piece.name);
});

it('a part with a gable on one flank: no wall stands on the room\'s slope under that part\'s loft', () => {
  // 9.83 × 4.86 m, hipped, with a 2.12 × 2.29 m part on its back; the part's roof is a lean-to with its high side over W3.
  const plan = house(9.83, 4.86, [{ side: 'N', a: 3.7, w: 2.12, d: 2.29 }]);
  const store = drawOver({ ...plan, gables: ['W3', 'W4'] }, 9.83, 4.86, { roomWalls: 'set-in', roomWidth: 4.06, kneeWallHeight: 0.3, maxCeilingHeight: 2.4 });
  expect(elementsOf(store).filter((e) => getHemieBundle(e)?.role.startsWith('cheek:'))).toEqual([]);
  expect(roofSaid(store).filter((m) => /footprint/.test(m))).toEqual([]);
});

describe('Room over offers each end of a wing beside the part on its side', () => {
  // 11 × 6 m with a 4 × 3 m part in the middle of its back.
  const plan = house(11, 6, [{ side: 'N', a: 3.5, w: 4, d: 3 }]);
  const room = { use: 'room', at: { x: 0.1, y: 0.1 }, level: 0, edges: Object.fromEntries(plan.gables.map((w) => [w, 'gable'])), kneeWallHeight: 0.6, maxCeilingHeight: 2.1, ...SET_IN } as RoofParameters;
  const choicesOf = (store: ReturnType<typeof drawOver>) => {
    const view = roofPartFit(elementsOf(store), room, store.getState());
    if ('problem' in view) throw new Error(view.problem);
    return roomOverChoices(view.outline, view.fit, 0);
  };
  const xs = (store: ReturnType<typeof drawOver>) => {
    const x = roofPartSpaces(elementsOf(store))[0]!.plan.flat().map((q) => q.x);
    return [Math.min(...x), Math.max(...x)];
  };
  const eastArm = (more: Partial<RoofParameters> = {}) => {
    const store = drawOver(plan, 11, 6, SET_IN);
    const choice = choicesOf(store).find((c) => c.label === 'Main wing, east end')!;
    const anchor = fittedRoofAnchors(elementsOf(store))[0]!;
    const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...choice.set, ...more }, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
    return store;
  };

  it('each under its own label, and the room is as long as that end', () => {
    const store = eastArm();
    expect(choicesOf(store).map((c) => c.label)).toEqual(['Whole roof', 'Main wing', 'North wing', 'Main wing, west end', 'Main wing, east end']);
    expect(xs(store)).toEqual([7.5, 11]);
    expect(floorOf(store)).toBeCloseTo(3.5 * 4.4, 2);
    expect(roofSaid(store)).toEqual([]);
  });

  // An earlier editor offered the arms only, each by the wall that names the whole wing now.
  const savedBefore = (store: ReturnType<typeof drawOver>) => {
    const again = createGeometryStore({ defaultDefaultsPath: null });
    const csv = store.getState().getDocumentCsv();
    expect(csv).toContain('""roomArm"":true');
    const notices = again.getState().loadFromCSV(withWriterRow(csv, 31).replace(',""roomArm"":true', '')).notices.filter((n) => n.includes('Roof 1'));
    return { again, notices };
  };

  it('a room saved over one end with a typed length keeps its place and its length on open', () => {
    const store = eastArm({ roomLength: 2.2 });
    expect(xs(store)).toEqual([8.15, 10.35]);
    const { again, notices } = savedBefore(store);
    expect(xs(again)).toEqual([8.15, 10.35]);
    expect(notices).toEqual([]);
  });

  it('two parts side by side have plain, different labels', () => {
    // A 10 × 6 m house with a 4 × 1.5 m part along the end of its back.
    const ring = [[0, 0], [10, 0], [10, 7.5], [6, 7.5], [6, 6], [0, 6]].map(([x, y]) => point(x!, y!));
    const store = drawOver({ ring, gables: ['W1', 'W5'] }, 10, 6, SET_IN);
    const view = roofPartFit(elementsOf(store), { ...room, edges: { W1: 'gable', W5: 'gable' } }, store.getState());
    if ('problem' in view) throw new Error(view.problem);
    expect(roofWingLabels(roofWings(view.fit), 0)).toEqual(['Main wing', 'North wing']);
  });
});

// An earlier editor offered the free stretches of a wing only. Where a wing has two or more, the saved one is the assessor's
// choice; where it has one (an L), there was no choice, and the room was cut short at the part beside it.
describe('opening a model never moves a room off the place the assessor chose', () => {
  // 11 × 6 m with 3 × 3 m parts on its sides; the outline's own gables.
  const part = (side: Part['side'], a: number): Part => ({ side, a, w: 3, d: 3 });
  const middle = [part('N', 4.5)];
  // A part at a corner, by its corners: the house's end wall runs on along it.
  const corner = (points: number[][], gables: string[]) => ({ ring: points.map(([x, y]) => point(x!, y!)), gables });
  const plans = {
    T: house(11, 6, middle),
    cross: house(11, 6, [part('N', 4.5), part('S', 3)]),
    'two on one side': house(11, 6, [part('N', 1.5), part('N', 6.5)]),
    L: corner([[0, 0], [11, 0], [11, 9], [8, 9], [8, 6], [0, 6]], ['W1', 'W2', 'W5']),
    Z: corner([[0, 0], [0, -3], [3, -3], [3, 0], [11, 0], [11, 9], [8, 9], [8, 6], [0, 6]], ['W1', 'W4', 'W5', 'W8', 'W0']),
    U: corner([[0, 0], [11, 0], [11, 9], [8, 9], [8, 6], [3, 6], [3, 9], [0, 9]], ['W1', 'W2', 'W6', 'W7']),
  };
  // The stretches the earlier editor offered as wings: its cut (`RoofFit.wings`), each wing less the later ones on its sides.
  const offered = (rings: RoofFit['wings'], ridges: RoofFit['wingRidges']) => rings.flatMap((ring, k) => {
    const ridge = ridges[k];
    if (!ridge) return [];
    const length = Math.hypot(ridge.b.x - ridge.a.x, ridge.b.y - ridge.a.y);
    const ax = { x: (ridge.b.x - ridge.a.x) / length, y: (ridge.b.y - ridge.a.y) / length };
    const range = (r: typeof ring, x: number, y: number) => { const at = r.map((q) => q.x * x + q.y * y); return [Math.min(...at), Math.max(...at)] as const; };
    const [[lo, hi], [c0, c1]] = [range(ring, ax.x, ax.y), range(ring, -ax.y, ax.x)];
    const beside = rings.slice(k + 1).map((o) => [range(o, ax.x, ax.y), range(o, -ax.y, ax.x)] as const)
      .filter(([[a, b], [d0, d1]]) => Math.min(b, hi) - Math.max(a, lo) > 0.3 && (Math.abs(d0 - c1) < 0.03 || Math.abs(d1 - c0) < 0.03)).map(([along]) => along);
    let free = [[lo, hi]];
    for (const [a, b] of beside) free = free.flatMap(([x, y]) => [[x!, Math.min(y!, a)], [Math.max(x!, b), y!]].filter(([u, v]) => v! - u! > 0.01));
    free = free.filter(([x, y]) => y! - x! > 0.35);
    return free.length > 1 ? free.map(([x, y]) => ({ ends: [x!, y!].map((at) => ({ x: ax.x * at - ax.y * ((c0 + c1) / 2), y: ax.y * at + ax.x * ((c0 + c1) / 2) })) })) : [];
  });
  /** The plan with a part on its east end wall, from `a` along it. */
  const withEnd = ({ ring, gables }: ReturnType<typeof house>, L: number, a: number, w: number, d: number) => {
    const e = ring.findIndex((q) => q.x === L && q.y === 0);
    const at = (k: number) => `W${k}`;
    return {
      ring: [...ring.slice(0, e + 1), point(L, a), point(L + d, a), point(L + d, a + w), point(L, a + w), ...ring.slice(e + 1)],
      gables: [...gables.map((g) => Number(g.slice(1))).filter((k) => k !== e).map((k) => at(k > e ? k + 4 : k)), at(e), at(e + 2), at(e + 4)],
    };
  };
  it.each([1, 2, 3])('every place the earlier editor offered on a wing with two or more is a choice, on plans with %s parts on the main one', (count) => {
    let [seed, read] = [count, 0];
    const next = (lo: number, hi: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.round((lo + (seed / 2147483648) * (hi - lo)) * 100) / 100; };
    const lost: string[] = [];
    for (let n = 0; n < 40; n += 1) {
      const [L, W] = [next(9, 15), next(4.5, 7)];
      const parts: Part[] = [];
      for (let j = 0; j < Math.max(1, count - 1); j += 1) {
        const w = next(2.5, L / 2 - 1.5);
        const [side, a] = [(['N', 'S'] as const)[j]!, next(0.4, L - w - 0.4)];
        parts.push({ side, a, w, d: next(1.5, 5) });
      }
      const deg = next(0, 1) < 0.5 ? 0 : next(0, 90);
      const own = house(L, W, parts);
      const plan = placed(count > 1 ? withEnd(own, L, next(0.4, 1.2), next(2, W - 1.6), next(1.5, 4)) : own, next(0, 1) < 0.5, deg);
      const { view } = fitOver(plan);
      const spans = roofWings(view.fit).flatMap((wing) => [wing, ...roofArms(wing)]);
      const ends = spans.map((s) => [s.lo, s.lo + s.length].map((at) => spanPoint(s, at, (s.across![0] + s.across![1]) / 2)));
      for (const place of offered(view.fit.wings, view.fit.wingRidges)) {
        read += 1;
        if (!ends.some((e) => place.ends.every((q) => e.some((o) => Math.hypot(o.x - q.x, o.y - q.y) < 0.06)))) lost.push(JSON.stringify({ L, W, parts, deg, place }));
      }
    }
    expect(lost).toEqual([]);
    expect(read).toBeGreaterThan(40);
  });

  // The 10 × 6 m main part joins one side of the 10 m wing and a small part the other: the earlier editor offered the
  // wing's north end (12 m²) and south end (9 m²).
  it.each([['north', 12], ['south', 9]])('a room on the %s end of a wing between a larger and a smaller part keeps its place', (end, area) => {
    const plan = { ...corner([[0, 0], [10, 0], [10, 3], [14, 3], [14, 6], [10, 6], [10, 10], [7, 10], [7, 6], [0, 6]], ['W1', 'W3', 'W6', 'W9']), inside: { x: 8, y: 8 } };
    const { store, p, view } = fitOver(plan);
    const choice = roomOverChoices(view.outline, view.fit, 0).find((c) => c.label.endsWith(`, ${end} end`))!;
    const drawn = drawRoofPart(store.getState(), { ...p, ...choice.set });
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(floorOf(store)).toBeCloseTo(area, 1);
    const first = open(withWriterRow(store.getState().getDocumentCsv(), 31).replace(',""roomArm"":true', ''));
    expect(floorOf(first.store)).toBeCloseTo(area, 1);
    expect(open(first.store.getState().getDocumentCsv()).notices).toEqual([]);
  });

  // The other parts' roofs over the south end slope three ways: the room is under its own wing's two slopes.
  // Its south end is a hip: the room is 0.6 m shorter there, 2.4 × 1.8 m.
  it.each([['north', 7.2], ['south', 4.32]])('a room set in on the %s end of that wing is as wide as given, under two slopes', (end, area) => {
    const plan = { ...corner([[0, 0], [10, 0], [10, 3], [14, 3], [14, 6], [10, 6], [10, 10], [7, 10], [7, 6], [0, 6]], ['W1', 'W3', 'W6', 'W9']), inside: { x: 8, y: 8 } };
    const { store, p, view } = fitOver(plan, { roomWalls: 'set-in', roomWidth: 1.8 });
    const choice = roomOverChoices(view.outline, view.fit, 0).find((c) => c.label.endsWith(`, ${end} end`))!;
    const drawn = drawRoofPart(store.getState(), { ...p, ...choice.set });
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(floorOf(store)).toBeCloseTo(area, 1);
    expect(getHemieBundle(fittedRoofAnchors(elementsOf(store))[0]!)?.room_slopes).toBe('dual');
    expect(faultsAsDrawn(store)).toEqual([]);
    const again = open(store.getState().getDocumentCsv());
    expect(floorOf(again.store)).toBeCloseTo(area, 1);
    expect(again.notices).toEqual([]);
  });

  // Read another way: the height of the wing's own roof along lines across it, which falls to both sides of a peak or not.
  it.each([1, 2, 3])('a room over a wing or an end of one slopes two ways where its own roof falls to both sides, on plans with %s parts', (count) => {
    let [seed, two] = [40 + count, 0];
    const next = (lo: number, hi: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.round((lo + (seed / 2147483648) * (hi - lo)) * 100) / 100; };
    const wrong: string[] = [];
    for (let n = 0; n < 36 / count; n += 1) {
      const [L, W] = [next(8, 14), next(4, 9)];
      const parts: Part[] = [];
      for (let j = 0; j < Math.max(1, count - 1); j += 1) {
        const w = next(2, L / 2 - 1);
        parts.push({ side: (['N', 'S'] as const)[j]!, a: next(0.4, L - w - 0.4), w, d: next(1, 6) });
      }
      const own = house(L, W, parts);
      const drawn = count > 1 ? withEnd(own, L, next(0.4, 1), next(1.6, W - 1.4), next(1, 5)) : own;
      const plan = placed({ ...drawn, gables: drawn.gables.filter(() => next(0, 1) < 0.5) }, next(0, 1) < 0.5, next(0, 1) < 0.5 ? 0 : next(0, 90));
      const { p, view } = fitOver(plan, { roomLength: undefined });
      const wings = roofWings(view.fit);
      for (const c of roomOverChoices(view.outline, view.fit, 0)) {
        const room = roofRoom(view.outline, { ...p, ...c.set }, view.fit);
        if (!room || 'problem' in room || !room.span.own) continue;
        const { span } = room;
        const falls = [0.1, 0.3, 0.5, 0.7, 0.9].some((t) => {
          const [a, b] = span.across!.map((c, k) => spanPoint(span, span.lo + span.length * t, c + (k ? -0.06 : 0.06)));
          const heights = roofProfileAlong(span.own!, a!, b!).map((q) => q.h);
          return Math.max(...heights) > Math.max(heights[0]!, heights[heights.length - 1]!) + 0.1;
        });
        if (falls) two += 1;
        if (room.mono === falls) wrong.push(JSON.stringify({ L, W, parts, gables: plan.gables, over: c.label, wings: wings.length, mono: room.mono }));
      }
    }
    expect(wrong).toEqual([]);
    expect(two).toBeGreaterThan(20);
  });

  it('the ridge slope of a wing is the one with the most area that falls across it', () => {
    const way = (deg: number, area: number) => ({ way: { x: Math.sin((deg * Math.PI) / 180), y: Math.cos((deg * Math.PI) / 180) }, area });
    const across = { x: 0, y: 1 };
    // A large hip at the end of two side slopes; a lean-to with a hip at each end.
    expect(slopesOneWayOf([way(90, 30), way(0, 12), way(180, 12)], across)).toBe(false);
    expect(slopesOneWayOf([way(90, 30), way(0, 12), way(270, 30)], across)).toBe(true);
    // A turned part's two slopes, with a small piece that falls nearer across.
    expect(slopesOneWayOf([way(129, 12.1), way(309, 9.8), way(40, 1.1)], across)).toBe(false);
  });

  /** The free stretches of the 11 m wing. */
  const ends = { T: 2, cross: 2, 'two on one side': 3, L: 1, Z: 1, U: 1 };
  /** The plan mirrored left to right, then turned. */
  const placed = ({ ring, gables }: ReturnType<typeof house>, mirrored: boolean, deg: number) => {
    const t = (deg * Math.PI) / 180;
    const to = ({ x, y }: { x: number; y: number }) => ({ x: (mirrored ? -x : x) * Math.cos(t) - y * Math.sin(t), y: (mirrored ? -x : x) * Math.sin(t) + y * Math.cos(t) });
    const turned = ring.map(to).map(({ x, y }) => point(x, y));
    return {
      ring: mirrored ? turned.reverse() : turned, inside: to({ x: 5, y: 2.9 }),
      gables: mirrored ? gables.map((w) => `W${(2 * ring.length - 2 - Number(w.slice(1))) % ring.length}`) : gables,
    };
  };
  const planOf = (store: ReturnType<typeof drawOver>) => roofPartSpaces(elementsOf(store))[0]!.plan.flat();
  const open = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    return { store, notices: store.getState().loadFromCSV(csv).notices.filter((n) => n.includes('Roof 1')) };
  };
  const cases = (Object.keys(plans) as Array<keyof typeof plans>).flatMap((name) => [false, true].flatMap((mirrored) => [0, 37].flatMap((deg) => [undefined, 0.8].map((roomLength) => ({ name, mirrored, deg, roomLength })))));
  it.each(cases)('$name, mirrored $mirrored, turned $deg°, typed length $roomLength', ({ name, mirrored, deg, roomLength }) => {
    const plan = placed(plans[name], mirrored, deg);
    const start = drawOver(plan, 11, 6, SET_IN);
    const view = roofPartFit(elementsOf(start), roofParameters(fittedRoofAnchors(elementsOf(start))[0]!)!, start.getState());
    if ('problem' in view) throw new Error(view.problem);
    const arms = roomOverChoices(view.outline, view.fit, 0).filter((c) => c.set.roomArm);
    expect(arms).toHaveLength(ends[name]);
    for (const { label, set } of arms) {
      const store = drawOver(plan, 11, 6, SET_IN);
      const anchor = fittedRoofAnchors(elementsOf(store))[0]!;
      const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...set, roomLength }, anchor);
      if ('problem' in drawn) throw new Error(`${label}: ${drawn.problem}`);
      const first = open(withWriterRow(store.getState().getDocumentCsv(), 31).replace(',""roomArm"":true', ''));
      const [was, is] = [floorOf(store), floorOf(first.store)];
      if (ends[name] > 1 || roomLength !== undefined) {
        expect(Math.abs(is - was), label).toBeLessThan(0.02);
        const [before, after] = [planOf(store), planOf(first.store)];
        for (const q of before) expect(Math.min(...after.map((r) => Math.hypot(q.x - r.x, q.y - r.y))), label).toBeLessThan(0.02);
      } else {
        // The whole wing: 11 m by the room's 4.4 m.
        expect(Math.abs(is - 11 * 4.4)).toBeLessThan(0.2);
        expect(first.notices.join('\n')).toContain(`floor area changed from ${Math.round(was * 100) / 100} m² to ${Math.round(is * 100) / 100} m²`);
      }
      const second = open(first.store.getState().getDocumentCsv());
      expect(second.notices).toEqual([]);
      expect(floorOf(second.store)).toBeCloseTo(is, 6);
    }
  });
});

// By hand: 10 × 6.6 m with a 6.6 m wide part, 4 m deep, on its back. The room is 5 m wide between knee walls 0.6 m high
// at 0.8 m from the eaves, and rises 1.5 m to the ridge at 2.1 m over 2.5 m: 30.96°.
describe('the slope that runs on under the other part\'s roof', () => {
  const W = 6.6;
  let store: ReturnType<typeof drawOver>;
  let back: Element;
  const role = (e: Element | undefined) => getHemieBundle(e)?.role ?? '';
  const lofts = () => elementsOf(store).filter((e) => role(e).startsWith('loft:'));
  beforeAll(() => {
    store = drawOver(house(10, W, [{ side: 'N', a: 1.7, w: W, d: 4 }]), 10, W, { roomWalls: 'set-in', roomWidth: 5 });
    back = elementsOf(store).find((e) => role(e).startsWith('slope:') && e.coordinates.some((q) => q.y > 5))!;
  });
  // The middle of the house's back slope, under the part's ridge.
  const under = { x: 5, y: 5 };
  const square = (at: { x: number; y: number }, half = 0.2) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: at.x + x! * half, y: at.y + y! * half, z: 1 }));

  it('is one whole plane, and the loft over it is left out of the run', () => {
    expect(floorOf(store)).toBeCloseTo(50, 1);
    // 10 m by the 2.5 m from the knee wall to the ridge, up the slope.
    expect((back as { area?: number }).area).toBeCloseTo((10 * 2.5) / Math.cos((30.96 * Math.PI) / 180), 1);
    const plan = (e: Element) => Math.abs(e.coordinates.reduce((sum, q, i) => sum + q.x * e.coordinates[(i + 1) % e.coordinates.length]!.y - e.coordinates[(i + 1) % e.coordinates.length]!.x * q.y, 0)) / 2;
    // The part's roof runs 3.3 m into the house to its ridge; past the knee wall line that is a triangle 2.5 m deep and
    // 5 m wide, 6.25 m²: heat goes through the room's slope there, so the loft over it is not sent as well.
    const out = lofts().filter((e) => getHemieBundle(e)!.run_on === 'loft');
    expect(out.reduce((sum, e) => sum + plan(e), 0)).toBeCloseTo(6.25, 1);
  });

  it('a window, a panel and a dormer placed there go on the roof the assessor sees', () => {
    const elements = store.getState().elementsById;
    expect(role(elements[findHostRoofId({ coordinates: square(under) }, elements)!])).toMatch(/^loft:/);
    expect(role(elements[findHostRoofId({ coordinates: square({ x: 1, y: 5 }) }, elements)!])).toBe(role(back));
    // The loft holds no dormer, so none goes there.
    expect(dormerHostAt([back, ...lofts()], under)).toBeNull();
    expect(dormerHostAt([back, ...lofts()], { x: 1, y: 5 })).toEqual({ host: back });
  });

  it('a roof window put on the room\'s slope there stops the run, and moving it to the open slope clears it', () => {
    const model = createGeometryStore({ defaultDefaultsPath: null });
    model.getState().loadFromCSV(store.getState().getDocumentCsv());
    model.getState().addElements([{ name: 'Roof window 1', type: 'BuildingElementTransparent', zoneId: model.getState().zones[0]!.id, parent_element: back.name, coordinates: square(under), pitch: 30.96, orientation360: 0, width: 0.4, height: 0.4, base_height: 4 } as unknown as Omit<Element, 'id'>]);
    const light = () => Object.values(model.getState().elementsById).find((e) => e.name === 'Roof window 1')!;
    const said = () => model.getState().validateElement(light()).issues.filter((i) => i.fieldKey === 'coordinates').map((i) => i.message);
    expect(said()).toEqual([expect.stringMatching(/: 'Roof window 1' is under 'Roof 1 W\d+ slope over the loft( \d)?'\. Move 'Roof window 1' to a part of 'Roof 1 W\d+ slope' with no other roof above\.$/)]);
    model.getState().updateElement(light().id, { coordinates: square({ x: 1, y: 5 }) } as Partial<Element>);
    expect(light().parent_element).toBe(back.name);
    expect(said()).toEqual([]);
  });

  it('saved as drawn, its planes have no fault', () => {
    expect(faultsAsDrawn(store)).toEqual([]);
  });
});
