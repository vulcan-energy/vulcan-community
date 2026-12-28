// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { drawHemieBundle, getHemieBundle } from '../../lib/hemieBundles';
import { drawRoofPart, partRoofParameters } from '../../lib/roofPart';
import { partGlazingFollowUps, partGlazingGroup, partGlazingNote } from '../../lib/partGlazingGroups';
import { isSecurityRiskChosen } from '../../lib/windowSecurityRisk';
import type { Element } from '../../geometry/types';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

type Store = ReturnType<typeof createGeometryStore>;

const elements = (store: Store) => Object.values(store.getState().elementsById);
const windowOn = (store: Store, role: string) => {
  const wall = elements(store).find((e) => getHemieBundle(e)?.role === role && getHemieBundle(e)?.kind !== 'roof')!;
  return elements(store).find((e) => e.type === 'BuildingElementTransparent' && e.parent_element === wall.name)!;
};

/** A canted bay (or a conservatory with a hipped roof) on the south wall of a box, as the editor draws it. */
const house = (kind: 'bay' | 'conservatory', epc: boolean) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, ...(epc ? { schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never } : {}) });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
    width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const host = elements(store).find((e) => e.name === 'Wall (S)')!;
  const placed = drawHemieBundle(store.getState(), kind, host as never, kind === 'bay'
    ? { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, frontWindow: { width: 1, height: 1.2 }, leftWindow: { width: 0.4, height: 1.2 }, rightWindow: { width: 0.4, height: 1.2 } } as never
    : { centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }, undefined, epc);
  if ('problem' in placed) throw new Error(placed.problem);
  const partId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
  const parameters = partRoofParameters(elements(store), partId)!;
  const roof = drawRoofPart(store.getState(), kind === 'conservatory' ? { ...parameters, edges: undefined, shape: 'hipped' } as never : parameters);
  if ('problem' in roof) throw new Error(roof.problem);
  return store;
};

/** As the window's fields write them: a security risk with its mark. */
const set = (store: Store, window: Element, extra: Record<string, unknown>) =>
  store.getState().updateElement(window.id, { extra_json: { ...window.extra_json, ...extra }, ...('security_risk' in extra ? { _windowSecurityRiskUserOverride: true } : {}) });
const extra = (store: Store, window: Element) => store.getState().elementsById[window.id]!.extra_json ?? {};

describe('part glazing groups on an existing building (HEM:EPC)', () => {
  it('a change on one bay side window goes to the other side, not to the front', () => {
    const store = house('bay', true);
    const [left, right, front] = ['left-wall', 'right-wall', 'front-wall'].map((r) => windowOn(store, r));
    expect(partGlazingGroup(left!, elements(store))?.windows.map((w) => w.id).sort()).toEqual([left!.id, right!.id].sort());
    expect(partGlazingNote(left!, elements(store))).toBe(`Bay sides: HEM:EPC takes one opening type, security risk and close shading. A change here also changes '${right!.name}'.`);
    expect(partGlazingNote(front!, elements(store))).toBeNull();
    // Each window starts with no security risk of its own.
    const risk = left!.extra_json?.security_risk;
    set(store, left!, { security_risk: !risk, overhang: 'common roof', window_sections: [{ window_type: 'top third opening' }] });
    expect(extra(store, right!)).toMatchObject({ security_risk: !risk, overhang: 'common roof', window_sections: [{ window_type: 'top third opening' }] });
    expect(extra(store, front!).security_risk).toBe(risk);
    expect(extra(store, front!)).not.toHaveProperty('overhang');
    // A value taken off one side comes off the other.
    set(store, { ...left!, extra_json: extra(store, left!) }, { overhang: undefined });
    expect(extra(store, right!)).not.toHaveProperty('overhang');
  });

  it('the change and its follow-up are one undo step', () => {
    const store = house('bay', true);
    const [left, right] = ['left-wall', 'right-wall'].map((r) => windowOn(store, r));
    set(store, left!, { overhang: 'common roof' });
    expect(extra(store, right!)).toMatchObject({ overhang: 'common roof' });
    store.getState().undo();
    expect(extra(store, left!)).not.toHaveProperty('overhang');
    expect(extra(store, right!)).not.toHaveProperty('overhang');
  });

  it('a conservatory roof is one group, which takes only the opening type', () => {
    const store = house('conservatory', true);
    const lights = elements(store).filter((e) => e.type === 'BuildingElementTransparent' && partGlazingGroup(e, elements(store))?.label === 'conservatory roof');
    expect(lights.length).toBeGreaterThan(1);
    const risks = lights.map((light) => light.extra_json?.security_risk);
    set(store, lights[0]!, { window_sections: [{ window_type: 'half opening top' }], security_risk: !risks[0] });
    lights.slice(1).forEach((light, i) => {
      expect(extra(store, light)).toMatchObject({ window_sections: [{ window_type: 'half opening top' }] });
      expect(extra(store, light).security_risk).toBe(risks[i + 1]);
    });
  });

  it('a rooflight added to a conservatory roof keeps its own values', () => {
    const store = house('conservatory', true);
    const lights = elements(store).filter((e) => e.type === 'BuildingElementTransparent' && partGlazingGroup(e, elements(store))?.label === 'conservatory roof');
    set(store, lights[0]!, { window_sections: [{ window_type: 'half opening top' }] });
    const { id: _id, name: _name, ...copy } = store.getState().elementsById[lights[1]!.id]!;
    store.getState().addElements([{ ...copy, name: 'Hand light', extra_json: { window_sections: [{ window_type: 'closed' }] } }] as never);
    // Nothing is replaced without a word: the run names the difference and its fix.
    const added = elements(store).find((e) => e.name === 'Hand light')!;
    expect(added.extra_json?.window_sections).toEqual([{ window_type: 'closed' }]);
  });

  it('a security risk Vulcan derives again is not followed; one the assessor sets is', () => {
    const store = house('bay', true);
    const [left, right] = ['left-wall', 'right-wall'].map((r) => windowOn(store, r));
    const all = store.getState().elementsById;
    const risk = left!.extra_json?.security_risk;
    const changed = (override: boolean) => ({ ...all, [left!.id]: { ...left!, _windowSecurityRiskUserOverride: override, extra_json: { ...left!.extra_json, security_risk: !risk } } });
    expect(partGlazingFollowUps([left!.id], changed(false), all)).toEqual({});
    expect(partGlazingFollowUps([left!.id], changed(true), all)[right!.id]?.extra_json).toMatchObject({ security_risk: !risk });
  });

  it('a pick of the value a bay side already holds, and a pick taken back, go to the other side too', () => {
    const store = house('bay', true);
    const [left, right] = ['left-wall', 'right-wall'].map((r) => windowOn(store, r));
    const now = (window: Element) => store.getState().elementsById[window.id]!;
    const risk = true;
    expect([left!, right!].map(isSecurityRiskChosen)).toEqual([false, false]);
    set(store, left!, { security_risk: risk });
    expect([left!, right!].map((w) => [now(w).extra_json?.security_risk, isSecurityRiskChosen(now(w))])).toEqual([[risk, true], [risk, true]]);
    store.getState().updateElement(right!.id, { _windowSecurityRiskUserOverride: false } as never);
    expect([left!, right!].map((w) => [now(w).extra_json?.security_risk, isSecurityRiskChosen(now(w))])).toEqual([[undefined, false], [undefined, false]]);
  });

  it('off HEM:EPC existing buildings each window keeps its own values', () => {
    const store = house('bay', false);
    const [left, right] = ['left-wall', 'right-wall'].map((r) => windowOn(store, r));
    set(store, left!, { overhang: 'common roof' });
    expect(extra(store, right!)).not.toHaveProperty('overhang');
  });
});
