// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof draw writes all its members or none: each has its own name, a name a member the draw takes away held is free,
// and a fault part-way leaves the model and its undo steps as they were.
import { afterEach, describe, expect, it } from 'vitest';
import { getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { drawRoofPart, roofParameters, roofPartPreview, roofRefitOffered } from '../roofPart';
import { dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { LOWER_PLANS, planStore, turnedPlan } from './lowerPlans';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

/** A house with a loft roof, and a loft roof over the extension in its inside corner. */
const corner = (name: 'cornerL' | 'cornerT') => {
  const { els, at } = turnedPlan(LOWER_PLANS[name], 0, 3);
  const s = planStore(els);
  const [, ext] = LOWER_PLANS[name].at.map((point) => drawRoofPart(s.getState(), { level: 0, at: at(point) }));
  if ('problem' in ext!) throw new Error(ext.problem);
  const roof = () => s.getState().elementsById[ext!.anchorId]!;
  const members = () => getHemieBundleMembers(Object.values(s.getState().elementsById), getHemieBundle(roof())!.bundle_id);
  return { s, roof, members, vaulted: () => ({ ...roofParameters(roof())!, use: 'vaulted' as const }) };
};

describe('a roof draw is all or nothing', () => {
  it('an extension in the corner of an L, set to Vaulted: a wall to the loft on each house wall, each with its name, and they keep them', () => {
    const { s, roof, members, vaulted } = corner('cornerL');
    expect(drawRoofPart(s.getState(), vaulted(), roof())).toHaveProperty('anchorId');
    const walls = () => members().filter((m) => m.coordinates.length === 2).map((m) => m.name);
    expect(walls()).toEqual(['Roof 2 wall to the loft', 'Roof 2 wall to the loft 2']);
    expect(roofRefitOffered(roof(), Object.values(s.getState().elementsById))).toBe(false);
    expect(drawRoofPart(s.getState(), { ...vaulted(), pitchChoice: 15 }, roof())).toHaveProperty('anchorId');
    expect(walls()).toEqual(['Roof 2 wall to the loft', 'Roof 2 wall to the loft 2']);
  });

  it('a name held by a member the draw takes away is free: the slope of the flat roof takes it, and each name stays unique', () => {
    const { s, roof, members, vaulted } = corner('cornerT');
    drawRoofPart(s.getState(), vaulted(), roof());
    // A wall to the loft, which a flat roof has none of, with the name the flat roof's slope takes (as the preview gives it).
    const flat = { ...vaulted(), flat: true, pitchChoice: 0 };
    const taken = roofPartPreview(s.getState(), flat, roof())!.elements.find((e) => / flat$/.test(e.name))!.name;
    const wall = members().find((m) => m.coordinates.length === 2)!;
    s.getState().updateElement(wall.id, { name: taken });
    const drawn = drawRoofPart(s.getState(), flat, roof());
    if ('problem' in drawn) throw new Error(drawn.problem);
    const all = Object.values(s.getState().elementsById);
    expect(getHemieBundleMembers(all, getHemieBundle(s.getState().elementsById[drawn.anchorId]!)!.bundle_id).map((m) => m.name)).toEqual([taken]);
    const names = all.filter((e) => e.zoneId === wall.zoneId).map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('a fault part-way leaves the model and its undo steps as they were', () => {
    const { s, roof, vaulted } = corner('cornerL');
    const { elementsById, history, historyIndex, provenance } = s.getState();
    const broken = { ...s.getState(), addElements: () => { throw new TypeError('boom'); } };
    expect(() => drawRoofPart(broken, vaulted(), roof())).toThrow('boom');
    expect(s.getState()).toMatchObject({ elementsById, history, historyIndex, provenance });
    expect(drawRoofPart(s.getState(), vaulted(), roof())).toHaveProperty('anchorId');
  });
});
