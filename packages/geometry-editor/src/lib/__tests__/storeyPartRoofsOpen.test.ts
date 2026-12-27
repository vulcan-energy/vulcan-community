// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Models an earlier version saved with one roof over a storey with walls at two heights, opened: a roof over each part,
// for every plan with lower parts, at bearings and with corners stored to the centimetre (`storeyPartRoofsOnOpen`).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { drawRoofPart, roofParameters, roofRefitOffered, roofToolTarget, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { LOWER_PLANS, planStore, savedWithOneRoof } from './lowerPlans';
import { asOlderWriter } from './olderWriter';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

type Store = ReturnType<typeof createGeometryStore>;
const all = (s: Store) => Object.values(s.getState().elementsById);
const roofs = (s: Store) => all(s).filter((e) => roofParameters(e));
const named = (s: Store, name: string) => roofs(s).find((e) => getHemieBundle(e)!.bundle_name === name)!;
const saved = (s: Store) => s.getState().generateCSV({ allowUnresolvedMigration: true });
const opened = (csv: string) => {
  const s = createGeometryStore();
  const { notices, warnings } = s.getState().loadFromCSV(csv);
  return { s, text: [...notices, ...warnings].join('\n') };
};

describe('a model with one roof over walls of two heights opens with a roof over each part', () => {
  it.each(Object.keys(LOWER_PLANS).flatMap((name) => ([[0, 3], [37, 2], [81, 2]] as const).map(([bearing, digits]) => [name as keyof typeof LOWER_PLANS, bearing, digits] as const)))('%s at %i degrees, corners to %i decimals', (name, bearing, digits) => {
    const { csv, points } = savedWithOneRoof(name, bearing, digits);
    const { s, text } = opened(csv);
    const others = points.slice(1).map((_, i) => `Roof ${i + 2}`);
    expect(text).toContain(`Vulcan fitted Roof 1 again over one part of its storey, and drew ${others.join(' and ')} over the ${others.length > 1 ? 'other parts' : 'other part'}: an earlier version fitted one roof over walls of two heights.`);
    const steepest = (roof: string) => Math.max(...getHemieBundleMembers(all(s), getHemieBundle(named(s, roof))!.bundle_id).map((m) => (m.coordinates.length > 2 ? (m as { pitch: number }).pitch : 0)));
    // Every saved roof had the default pitch, 45°.
    for (const other of others) expect(text.includes(`${other} has a pitch of ${steepest(other)}°. The saved roof had 45°.`)).toBe(steepest(other) !== 45);
    expect(text).not.toContain('could not');
    expect(roofs(s)).toHaveLength(points.length);
    for (const at of points) expect(roofToolTarget(all(s), 0, at)).toMatchObject({ taken: true });
    for (const roof of roofs(s)) expect([roof.name, roofRefitOffered(roof, all(s)), roofParameters(roof)!.pitchChoice]).toEqual([roof.name, false, undefined]);
    const again = opened(saved(s));
    expect(again.text).not.toMatch(/Roof \d/);
    expect(roofs(again.s)).toHaveLength(points.length);
  });

  it('a room in the roof stays over its own part, and the other part takes a loft', () => {
    const { s, text } = opened(savedWithOneRoof('rearExt', 0, 3, { use: 'room', kneeWallHeight: 1.2, maxCeilingHeight: 2.4 }).csv);
    expect(text).toContain('drew Roof 2 over the other part');
    expect(roofParameters(named(s, 'Roof 1'))).toMatchObject({ use: 'room', outline: expect.any(Array) });
    expect(roofParameters(named(s, 'Roof 1'))!.outline).toHaveLength(4);
    expect(roofParameters(named(s, 'Roof 2'))!.use).toBeUndefined();
    for (const roof of roofs(s)) expect(roofRefitOffered(roof, all(s))).toBe(false);
  });

  it('a typed pitch too steep for the lower part keeps the saved roof, and the steps the notice names draw both roofs', () => {
    const { csv, points } = savedWithOneRoof('fullExt', 0, 3, { pitchChoice: 60 });
    const { s, text } = opened(csv);
    expect(text).toContain('Vulcan could not draw Roof 1 over each part of its storey, so the roof keeps its saved planes. Refit Roof 1. Then click the Roof tool on each part of the storey that has no roof.');
    expect(roofs(s)).toHaveLength(1);
    const one = named(s, 'Roof 1');
    // Refit is on the screen (`roofRefitOffered`), and draws the roof again with no saved outline.
    expect(roofRefitOffered(one, all(s))).toBe(true);
    expect(drawRoofPart(s.getState(), { ...roofParameters(one)!, outline: undefined }, one)).toHaveProperty('anchorId');
    expect(roofToolTarget(all(s), 0, points[1]!)).toMatchObject({ taken: false });
    expect(drawRoofPart(s.getState(), { level: 0, at: points[1]! })).toHaveProperty('anchorId');
    expect(roofs(s)).toHaveLength(2);
    expect(roofParameters(named(s, 'Roof 1'))!.pitchChoice).toBe(60);
    for (const roof of roofs(s)) expect(roofRefitOffered(roof, all(s))).toBe(false);
  });

  it('a part that has a roof already is left to the user, with the same steps', () => {
    const { csv, points } = savedWithOneRoof('rearExt', 0, 3);
    const s = opened(csv).s;
    // The saved outline of Roof 1 put back over both parts, beside Roof 2.
    const ring = [[0, 0], [8.2, 0], [8.2, 8.1], [4.1, 8.1], [4.1, 5.3], [0, 5.3]].map(([x, y]) => ({ x: x! + 1.234, y: y! - 2.345 }));
    const one = named(s, 'Roof 1');
    const tag = getHemieBundle(one)!;
    s.setState((st) => ({ elementsById: { ...st.elementsById, [one.id]: { ...one, extra_json: { ...one.extra_json, hemie_bundle: { ...tag, parameters: { ...roofParameters(one)!, outline: ring } } } } as typeof one } }));
    const { s: kept, text } = opened(asOlderWriter(saved(s)));
    expect(text).toContain('Refit Roof 1.');
    expect(roofs(kept)).toHaveLength(2);
    const roof = named(kept, 'Roof 1');
    expect(drawRoofPart(kept.getState(), { ...roofParameters(roof)!, outline: undefined }, roof)).toHaveProperty('anchorId');
    expect(roofToolTarget(all(kept), 0, points[1]!)).toMatchObject({ taken: true });
    for (const each of roofs(kept)) expect(roofRefitOffered(each, all(kept))).toBe(false);
  });
});

describe('a room in the roof on the house, and a lower extension', () => {
  it.each([['rearExt'], ['fullExt'], ['twoExt']] as const)('%s: the room stays over the house, and each lower part takes its own roof', (name) => {
    const plan = LOWER_PLANS[name];
    const s = planStore(plan.els);
    const draw = (k: number, parameters: Partial<RoofParameters> = {}) => drawRoofPart(s.getState(), { level: 0, at: { x: plan.at[k]![0], y: plan.at[k]![1] }, ...parameters });
    expect(draw(0, { use: 'room', kneeWallHeight: 1.2, maxCeilingHeight: 2.4 })).toHaveProperty('anchorId');
    for (let k = 1; k < plan.at.length; k += 1) expect(draw(k)).toHaveProperty('anchorId');
    expect(roofs(s).map((roof) => [roofParameters(roof)!.eaves, roofRefitOffered(roof, all(s))])).toEqual([[2.65, false], [2.2, false], [2.1, false]].slice(0, plan.at.length));
  });
});

describe('a room in the roof over one wing of an L, with a floor drawn under each wing', () => {
  it('opens with its roof as saved and nothing to refit, twice', () => {
    const s = opened(readFileSync(resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/floor_over/bungalow_rir_wing_floors.csv'), 'utf8'));
    expect(s.text).not.toContain('Refit');
    const [roof] = roofs(s.s);
    expect(roofRefitOffered(roof!, all(s.s))).toBe(false);
    expect(drawRoofPart(s.s.getState(), { ...roofParameters(roof!)!, outline: undefined }, roof)).toHaveProperty('anchorId');
    const again = opened(saved(s.s));
    expect(again.text).not.toMatch(/Roof \d/);
    expect(roofRefitOffered(roofs(again.s)[0]!, all(again.s))).toBe(false);
  });
});
