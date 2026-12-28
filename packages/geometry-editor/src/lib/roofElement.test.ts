// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../geometry/types';
import { proposeAutoThermalBridges } from '../geometry/thermalBridge/autoThermalBridgePipeline';
import { createGeometryStore } from '../stores/geometryStore';
import { createDefaultNamingPreferences } from '../stores/namingStore';
import { isFlatRoofDeckLineForTb } from './roofCutouts';
import { isRoofLikeOpaqueElement, isSlopedPitchedRoofElementForEavesGable } from './roofElement';

const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, '../geometry/__fixtures__', name), 'utf8');
const dormerCsv = fixture('roofs/bungalow_rir_dormer.csv');
const flatCsv = fixture('two_storey_sheltered_north.csv');

describe('isRoofLikeOpaqueElement', () => {
  it('treats sloped opaques named with "roof" as roof fabric', () => {
    const o: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'r',
      name: 'Pitched Roof (S) 1',
      zoneId: 'z1',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
      ],
      width: 1,
      height: 1,
      area: 1,
      pitch: 30,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    expect(isRoofLikeOpaqueElement(o)).toBe(true);
  });

  it('does not treat vertical (pitch 90°) "… Dormer …" walls as roof despite "roof" in the name', () => {
    const w: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'w',
      name: 'Pitched Roof (S) 1 Dormer Front Wall',
      zoneId: 'z1',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 2, y: 0, z: 0 },
      ],
      width: 2,
      height: 0.8,
      area: 1.6,
      pitch: 90,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    expect(isRoofLikeOpaqueElement(w)).toBe(false);
  });
});

describe('a roof is known by its kind, never by its name', () => {
  const plan = [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y]) => ({ x: x!, y: y!, z: 1 }));
  const kind = (fields: object) => {
    const e = { id: 'e', name: 'Annexe', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: plan, ...fields } as unknown as BuildingElementOpaque;
    return isFlatRoofDeckLineForTb(e) ? 'flat' : isSlopedPitchedRoofElementForEavesGable(e) ? 'pitched' : isRoofLikeOpaqueElement(e) ? 'roof' : 'none';
  };
  it.each([
    ['a flat roof', { pitch: 0 }, 'flat'],
    ['a flat roof with a blank name', { pitch: 0, name: '' }, 'flat'],
    ['a balcony over a heated room', { pitch: 0, name: 'Balcony' }, 'flat'],
    ['a warm slope', { pitch: 35 }, 'pitched'],
    ['a slope over a cold loft', { pitch: 35, is_unheated_pitched_roof: true }, 'pitched'],
    ['a ceiling under a loft', { pitch: 0, name: 'Roof', type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }, 'none'],
    ['a ceiling under a heated room', { pitch: 0, name: 'Roof', type: 'BuildingElementAdjacentConditionedSpace' }, 'none'],
    ['a floor over outside air', { pitch: 180, name: 'Roof' }, 'none'],
    ['a hatch in a flat roof', { pitch: 0, name: 'Roof hatch', is_external_door: true }, 'none'],
    ['a leaning wall', { pitch: 80, coordinates: plan.slice(0, 2) }, 'none'],
  ])('%s', (_what, fields, expected) => expect(kind(fields)).toBe(expected));

  const open = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    return store;
  };
  const elements = (store: ReturnType<typeof open>): Element[] => Object.values(store.getState().elementsById);
  const junctions = (store: ReturnType<typeof open>) => proposeAutoThermalBridges(elements(store), store.getState().floors, store.getState().globalOrientationOffset)
    .map((p) => `${p.junctionCode} ${p.suggestedLengthM}`).sort();
  const roofs = (store: ReturnType<typeof open>) => elements(store).filter((e) => e.type === 'BuildingElementOpaque' && ((e as BuildingElementOpaque).pitch ?? 90) < 90);

  // The file has a roof drawn by the Roof tool and a dormer by the Dormer tool; the other is a flat roof drawn by hand.
  it.each([['a roof part with a dormer', dormerCsv], ['a flat roof drawn by hand', flatCsv]])('%s keeps its junctions and areas when it is renamed', (_what, csv) => {
    const store = open(csv);
    const [before, areas] = [junctions(store), roofs(store).map((e) => (e as BuildingElementOpaque).area)];
    roofs(store).forEach((e, i) => store.getState().updateElement(e.id, { name: `Annexe ${i}` }));
    expect(roofs(store).some((e) => /roof/i.test(e.name))).toBe(false);
    expect(junctions(store)).toEqual(before);
    expect(roofs(store).map((e) => (e as BuildingElementOpaque).area)).toEqual(areas);
  });

  it('a new label for flat roofs in the naming settings changes no junction', () => {
    const store = open(flatCsv);
    const before = junctions(store);
    // 8 + 8 + 6 + 6 m of flat roof edge, less the 6 m on the party wall, which is P4.
    expect(before.filter((j) => j.startsWith('E14'))).toEqual(['E14 6', 'E14 8', 'E14 8']);
    const roof = roofs(store)[0]!;
    const preferences = createDefaultNamingPreferences();
    preferences.rules.flatRoof = { ...preferences.rules.flatRoof, label: 'Deck' };
    store.getState().setNamingPreferences(preferences);
    store.getState().removeElement(roof.id);
    store.getState().addElement({ ...roof, id: undefined, name: undefined, extra_json: {} } as never);
    expect(roofs(store).map((e) => e.name)).toEqual([expect.stringContaining('Deck')]);
    expect(junctions(store)).toEqual(before);
  });

  it('a saved model whose flat roof has another name opens as it was saved, and the next search finds its roof edges', () => {
    const renamed = open(flatCsv.replace('Flat Roof,', 'Annexe,'));
    expect(junctions(renamed)).toEqual(junctions(open(flatCsv)));
    const saved = renamed.getState().getDocumentCsv();
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(saved).notices).toEqual([]);
    expect(elements(again).filter((e) => e.type === 'ThermalBridgeLinear')).toEqual([]);
  });

  it('a saved flat roof with another name, whole under the room on it, opens at its outside area and the notice says so', () => {
    const wall = (name: string, a: [number, number], b: [number, number]) => `${name},Zone 1,BuildingElementOpaque,${2.5 * Math.hypot(b[0] - a[0], b[1] - a[1])},90,${Math.hypot(b[0] - a[0], b[1] - a[1])},2.5,,5.4,FALSE,FALSE,,"${a.join(',')},2|${b.join(',')},2",{}`;
    const room = [wall('R S', [0, 0], [3, 0]), wall('R E', [3, 0], [3, 4]), wall('R N', [3, 4], [0, 4]), wall('R W', [0, 4], [0, 0])].join('\n');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(flatCsv.replace('Flat Roof,', `${room}\nAnnexe,`));
    // 8 × 6 m of roof, less the 3 × 4 m room.
    expect(store.getState().getDocumentCsv()).toContain('\nAnnexe,Zone 1,BuildingElementOpaque,36,0,');
    expect(notices.join('\n')).toContain('Annexe area changed from 48.00 to 36, because the drawing gives a different value.');
  });
});
