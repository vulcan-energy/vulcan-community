// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A room in the roof per building part: the editor finds the rooms `hemie.rs` `roof_rooms` finds,
// on the converter's fixtures as the editor saves them (`tests/fixtures/rooms_per_part`).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { roomInRoofLevel, roomsInRoof } from '../roomsInRoof';
import { drawRoofPart, roofOutline, roofParameters, roofPartFit, roomPartNote } from '../roofPart';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { getHemieBundle } from '../hemieBundles';
import { createGeometryStore } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import { registerFakeFabricPresets } from './fakeFabricPresets';

const dir = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part');
const elementsOf = (name: string) => parseCsvToGeometry(readFileSync(resolve(dir, name), 'utf8')).elements;
const rooms = (name: string) => roomsInRoof(elementsOf(name)).map((room) => ({ level: room.level, topFloor: room.topFloor, walls: room.walls.map((w) => w.name).sort() }));

describe('the rooms in the roof of a house with an extension', () => {
  it('a lower extension\'s roof part with Use set to Room in roof is a room of its own, off the top floor', () => {
    expect(rooms('extension_room.csv')).toEqual([
      { level: 1, topFloor: false, walls: ['Roof 2 Ext E gable', 'Roof 2 Ext N knee wall', 'Roof 2 Ext W gable'] },
    ]);
    // The top floor's own rule finds no room: the house's F2 is a storey.
    expect(roomInRoofLevel(elementsOf('extension_room.csv'))).toBeUndefined();
  });

  it('a roof part\'s room stays a room with knee walls of 1.8 m or higher, as HEMIE takes any knee wall height', () => {
    const tall = elementsOf('extension_room.csv').map((e) => (e.name === 'Roof 2 Ext N knee wall' ? { ...e, height: 2 } : e));
    expect(roomsInRoof(tall).map((room) => room.level)).toEqual([1]);
  });

  it('a top floor drawn by hand under heated slopes is a room in the roof, with slopes on knee walls of any height', () => {
    const model = elementsOf('main_and_extension_rooms.csv');
    const knee = model.find((e) => e.name.startsWith('Roof 1 Up') && e.name.endsWith('knee wall')) as Element & { height: number };
    const raise = 2.4 - knee.height;
    // The whole room drawn by hand, its knee walls, gables and slopes raised to a 2.4 m knee wall.
    const byHand = model.map((e) => {
      if (!e.name.startsWith('Roof 1')) return e;
      const { hemie_bundle: _tag, geometry_face, ...extra } = e.extra_json ?? {};
      const face = geometry_face as { top_profile?: Array<{ t: number; h: number }> } | undefined;
      if (e.coordinates.length > 2) return { ...e, extra_json: extra, base_height: (e as { base_height: number }).base_height + raise };
      const profile = face?.top_profile?.map((point) => ({ ...point, h: point.h + raise }));
      return { ...e, height: (e as { height: number }).height + raise, extra_json: { ...extra, ...(profile ? { geometry_face: { ...face, top_profile: profile } } : {}) } };
    });
    expect(roomInRoofLevel(byHand)).toBe(2);
  });

  it('a lower extension\'s room drawn by hand is a room off the top floor, and the storey\'s walls beside it are not its walls', () => {
    const byHand = elementsOf('extension_room.csv').map((e) => {
      if (!e.name.startsWith('Roof 2')) return e;
      const { hemie_bundle: _tag, ...extra } = e.extra_json ?? {};
      return { ...e, extra_json: extra };
    });
    expect(roomsInRoof(byHand).map((room) => ({ level: room.level, topFloor: room.topFloor, walls: room.walls.map((w) => w.name).sort() }))).toEqual([
      { level: 1, topFloor: false, walls: ['Roof 2 Ext E gable', 'Roof 2 Ext N knee wall', 'Roof 2 Ext W gable'] },
    ]);
    expect(roomInRoofLevel(byHand)).toBeUndefined();
  });

  it('a room on the house and one on the extension are one each', () => {
    const found = rooms('main_and_extension_rooms.csv');
    expect(found.map(({ level, topFloor }) => ({ level, topFloor }))).toEqual([{ level: 1, topFloor: false }, { level: 2, topFloor: true }]);
    expect(found[0]!.walls).toEqual(['Roof 2 Ext E gable', 'Roof 2 Ext N knee wall', 'Roof 2 Ext W gable']);
  });
});

describe('the roof part names the building part its room goes in', () => {
  const elements = elementsOf('extension_room.csv');
  const anchor = elements.find((e) => e.name === 'Roof 2')!;
  const zones = [{ id: anchor.zoneId!, name: 'Z' }];
  // The check's building parts, as the converter lists them: each element by its path.
  const parts = [
    { name: 'Main', elements: ['/Zone/Z/BuildingElement/Main S', '/Zone/Z/BuildingElement/Roof 1'] },
    { name: 'Extension 1', elements: ['/Zone/Z/BuildingElement/Ext N', '/Zone/Z/BuildingElement/Roof 2'] },
  ];

  it('in plain words, once the check has found the parts', () => {
    expect(roomPartNote(anchor, parts, zones, elements)).toBe('HEM:EPC takes this room in the roof as the room of building part \'Extension 1\'.');
    expect(roomPartNote(anchor, undefined, zones, elements)).toBeNull();
    expect(roomPartNote(anchor, parts.slice(0, 1), zones, elements)).toBeNull();
  });

  it('says nothing for a roof that is no room', () => {
    const loft = elements.find((e) => e.name === 'Roof 1')!;
    expect(roomPartNote(loft, parts, zones, elements)).toBeNull();
  });
});

// The converter refuses a lean-to room with no wall on its high side and names this fix
// (hemie_parts.rs a_lean_to_room_with_its_high_wall_deleted_is_refused). On the plan, abuts on that free edge is
// refused as the fit refuses it, and gable draws the wall.
describe('a lean-to room whose high edge is set to abuts on the plan', () => {
  const NOTHING_ABOVE = 'Nothing stands above Ext S, so the room has no wall on that side. Set Ext S to eaves, gable or half-hip.';
  const open = () => {
    registerFakeFabricPresets();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(resolve(dir, 'lean_to_alone.csv'), 'utf8'));
    return store;
  };
  const anchorOf = (store: ReturnType<typeof open>) => Object.values(store.getState().elementsById).find((e) => e.name === 'Roof 2')!;
  const highWall = (store: ReturnType<typeof open>) => Object.values(store.getState().elementsById).find((e) => e.name === 'Roof 2 Ext S gable') as (Element & { height?: number; base_height?: number }) | undefined;
  const set = (store: ReturnType<typeof open>, type: 'eaves' | 'gable' | 'half-hip' | 'abuts') => {
    const p = roofParameters(anchorOf(store))!;
    return drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, 'Ext S': type } }, anchorOf(store));
  };

  it('is refused with the fix, the wall stays, and gable keeps it drawn', () => {
    const store = open();
    const before = highWall(store)!;
    expect(set(store, 'abuts')).toEqual({ problem: NOTHING_ABOVE });
    expect(highWall(store)).toMatchObject({ coordinates: before.coordinates });
    const p = { ...roofParameters(anchorOf(store))!, edges: { ...roofParameters(anchorOf(store))!.edges, 'Ext S': 'abuts' as const } };
    const view = roofPartFit(Object.values(store.getState().elementsById), p, store.getState());
    expect(view).toMatchObject({ problem: NOTHING_ABOVE });
    // The fix as the assessor does it: set the edge to gable.
    expect('problem' in set(store, 'gable')).toBe(false);
    expect(highWall(store)).toMatchObject({ coordinates: before.coordinates, height: before.height, base_height: before.base_height });
    expect(roofPartFit(Object.values(store.getState().elementsById), roofParameters(anchorOf(store))!, store.getState())).not.toHaveProperty('problem');
  });

  it.each(['eaves', 'gable', 'half-hip'] as const)('each kind the message names clears the fault: %s', (type) => {
    const store = open();
    expect(set(store, type)).not.toHaveProperty('problem');
    // The one roof, as drawn again, fits.
    const elements = Object.values(store.getState().elementsById);
    const roofs = elements.flatMap((e) => roofParameters(e) ?? []);
    expect(roofs).toHaveLength(1);
    expect(roofPartFit(elements, roofs[0]!, store.getState())).not.toHaveProperty('problem');
  });

  it('a loft keeps abuts on a free edge', () => {
    const store = open();
    const p = roofParameters(anchorOf(store))!;
    const view = roofPartFit(Object.values(store.getState().elementsById), { ...p, use: 'loft', edges: { ...p.edges, 'Ext S': 'abuts' } }, store.getState());
    expect(view).not.toHaveProperty('problem');
  });

  // The state an earlier editor saved: abuts named on the free edge.
  const withAbutsNamed = (store: ReturnType<typeof open>) => {
    const anchor = anchorOf(store);
    const tag = getHemieBundle(anchor)!;
    const p = roofParameters(anchor)!;
    const saved: Record<string, Partial<Element>> = { [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, edges: { ...p.edges, 'Ext S': 'abuts' } } } } } };
    store.getState().updateElementsBulk(saved);
  };
  const issuesOf = (store: ReturnType<typeof open>) => {
    const { elementsById } = store.getState();
    return Object.values(elementsById).flatMap((e) => validateElementCore(e, { schemaPort: canonicalGeometrySchemaPort, elementsById }).issues.map((i) => i.message));
  };

  it('a saved model of the current writer with that state shows the problem as an error that stops the run', () => {
    const store = open();
    withAbutsNamed(store);
    store.getState().removeElement(highWall(store)!.id);
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    reopened.getState().loadFromCSV(store.getState().generateCSV());
    expect(issuesOf(reopened).join('|')).toContain(NOTHING_ABOVE);
  });

  it('a roof drawn as its own shapes keeps its walls as drawn: an abuts name on it is no problem', () => {
    const reopenedWith = (drawn: boolean) => {
      const store = open();
      const anchor = anchorOf(store);
      const tag = getHemieBundle(anchor)!;
      const p = roofParameters(anchor)!;
      const parameters = { ...p, ...(drawn ? { drawn: true as const } : {}), edges: { ...p.edges, 'Ext S': 'abuts' as const } };
      store.getState().updateElementsBulk({ [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters } } } });
      store.getState().removeElement(highWall(store)!.id);
      const reopened = createGeometryStore({ defaultDefaultsPath: null });
      reopened.getState().loadFromCSV(store.getState().generateCSV());
      return issuesOf(reopened).join('|');
    };
    expect(reopenedWith(false)).toContain(NOTHING_ABOVE);
    expect(reopenedWith(true)).not.toContain(NOTHING_ABOVE);
  });

  it('says roof, not room, for a vaulted ceiling', () => {
    const store = open();
    const p = roofParameters(anchorOf(store))!;
    const view = roofPartFit(Object.values(store.getState().elementsById), { ...p, use: 'vaulted', edges: { ...p.edges, 'Ext S': 'abuts' } }, store.getState());
    expect(view).toMatchObject({ problem: 'Nothing stands above Ext S, so the roof has no wall on that side. Set Ext S to eaves, gable or half-hip.' });
  });

  it('an abuts name on an edge the storey above has since covered is no problem, no notice, and the run goes', () => {
    const store = open();
    withAbutsNamed(store);
    const south = Object.values(store.getState().elementsById).find((e) => e.name === 'Ext S') as Element & { coordinates: Array<{ x: number; y: number; z: number }> };
    // The storey above is drawn over the edge after the chip was set.
    store.getState().addElement({ ...south, id: undefined, name: 'Upper S', coordinates: south.coordinates.map((c) => ({ ...c, z: 1 })), base_height: 2.8 } as never);
    const outline = roofOutline(Object.values(store.getState().elementsById), roofParameters(anchorOf(store))!);
    expect(outline && 'edges' in outline && outline.edges.find((e) => e.wall === 'Ext S')?.fixed).toBe('abuts');
    expect(issuesOf(store)).not.toContain(NOTHING_ABOVE);
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    const { warnings, notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
    expect([...warnings, ...notices].join('\n')).not.toContain('Nothing stands above');
    expect(issuesOf(reopened)).not.toContain(NOTHING_ABOVE);
  });
});
