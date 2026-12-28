// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { createElement, type ChangeEvent, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWallSharedFormState } from '../../components/elementForms/wallShared';
import type { Element } from '../../geometry/types';
import { DEFAULT_DOOR_HEIGHT, DEFAULT_CEILING_HEIGHT } from '../../geometry/constants';
import { createGeometryStore, GeometryStoreProvider } from '../geometryStore';
import { HISTORY_CAPTURE_QUIET_MS } from '../geometryStore/slices/historySlice';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';
import {
  calculateDerivedBaseHeight,
  calculateDwellingDetailsSuggestion,
  calculateSuggestedVentilationHeight,
  getCumulativeBaseHeightsByFloorId,
  withEffectiveStoreyHeights,
} from '../../lib/zoneDerivation';
import { validateZone } from '../../geometry/validation/validateZone';
import { fakeFabricPresetRules, registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { setFabricPresetRules } from '../../lib/fabricPreset';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storeyCeilingHeight } from '../../lib/zoneDerivation';
import { setConverterFloorZoneSource } from '../../lib/converterFloorZone';
import { getHemieBundle } from '../../lib/hemieBundles';
import { roofOutlineChanged } from '../../lib/roofPart';
import { asOlderWriter } from '../../lib/__tests__/olderWriter';
import { findLinkedBasementGroundForLineElement } from '../../lib/basementGeometry';
import { FLOOR_STACK_WARNING_FIELD_KEY } from '../../geometry/validation/validateElement';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;

const settle = () => vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS + 10);
const byName = (store: Store, name: string): Element | undefined =>
  Object.values(store.getState().elementsById).find((el) => el.name === name);
const onFloor = (store: Store, z: number): Element[] =>
  Object.values(store.getState().elementsById).filter((el) => Math.floor(el.coordinates?.[0]?.z ?? NaN) === z);

const wall = (name: string, zoneId: string, z: number, x: number, extra: Record<string, unknown> = {}) => ({
  type: 'BuildingElementOpaque' as const, name, zoneId, height: 2.5, width: 4, area: 10,
  pitch: 90, base_height: z * 2.5, parent_element: null,
  coordinates: [{ x, y: 0, z }, { x: x + 4, y: 0, z }],
  ...extra,
});

/** A loaded two-storey house: F1 typed at 2.5 m with no floor zone, F2 with walls, a window, door, internal wall, emitter, light, vent, floor, ceiling, roof. */
function twoStoreys(): Store {
  const builder = createGeometryStore({ defaultDefaultsPath: null });
  builder.getState().seedHistory('load');
  builder.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 5, volume: 100 });
  const zoneId = builder.getState().zones[0]!.id;
  builder.getState().addElements([
    wall('Wall (S)', zoneId, 0, 0),
    wall('Wall (S) 1', zoneId, 1, 0),
    wall('Knee wall', zoneId, 1, 10, { height: 1.2, area: 4.8 }),
    wall('Door 1', zoneId, 1, 20, { is_external_door: true, height: 2.1, width: 1, area: 2.1 }),
    {
      type: 'BuildingElementAdjacentConditionedSpace', name: 'Internal Wall', zoneId, height: 2.5, width: 3, area: 7.5,
      pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 2, z: 1 }, { x: 3, y: 2, z: 1 }],
    },
    {
      type: 'BuildingElementAdjacentConditionedSpace', name: 'Internal Ceiling', zoneId, height: 4, width: 4, area: 16,
      pitch: 180, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }],
    },
    {
      type: 'BuildingElementOpaque', name: 'Roof', zoneId, height: 4, width: 4, area: 16, pitch: 40, base_height: 5,
      parent_element: null, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }],
    },
    {
      type: 'BuildingElementTransparent', name: 'Window 1', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90,
      base_height: 3.4, parent_element: 'Wall (S) 1', coordinates: [{ x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }],
    },
    { type: 'WetEmitter', name: 'Radiator 1', zoneId, subcategory: 'radiator', space_heat_system: 'Heating', unit_number: 1, parent_element: null, coordinates: [{ x: 1, y: 1, z: 1 }, { x: 2, y: 1, z: 1 }] },
    { type: 'Lighting', name: 'Light 1', zoneId, simplified_lighting: false, efficacy: 120, count: 2, power: 5, parent_element: null, coordinates: [{ x: 2, y: 2, z: 1 }] },
    { type: 'Vents', name: 'Vent 1', zoneId, mid_height_air_flow_path: 4.5, area_cm2: 25, parent_element: 'Wall (S) 1', coordinates: [{ x: 3, y: 0, z: 1 }] },
    { type: 'ThermalBridgePoint', name: 'TB 1', zoneId, heat_transfer_coeff: 0.1, parent_element: null, coordinates: [{ x: 0, y: 0, z: 1 }] },
  ] as never);
  const store = builder;
  const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
  // No floor zone: F2's floor is over Wall (S), and these tests move storeys, not the floor zone.
  store.getState().updateFloor(f1.id, { height: 2.5, heightUserOverride: true, floorZone: 0 });
  return store;
}

describe('storeys', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a wall drawn on a storey takes the storey height, so it opens without a height error', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const floorId = store.getState().ensureFloorForZ(0);
    store.getState().updateFloor(floorId, { height: 2.5, heightUserOverride: true });
    const id = store.getState().createPlaceholderElement('', 'BuildingElementOpaque');
    store.getState().updateElement(id, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }], pitch: 90 } as Partial<Element>);
    const drawn = store.getState().elementsById[id] as Element & { height: number; area: number };
    expect(drawn.height).toBe(2.5);
    expect(drawn.area).toBe(20);
  });

  it('a wall drawn in a new model, with no storey height yet, takes the default ceiling height, as the top storey', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const id = store.getState().createPlaceholderElement('', 'BuildingElementOpaque');
    store.getState().updateElement(id, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], pitch: 90 } as Partial<Element>);
    const drawn = store.getState().elementsById[id] as Element & { height: number; area: number };
    expect(drawn.height).toBe(DEFAULT_CEILING_HEIGHT);
    expect(drawn.area).toBe(5 * DEFAULT_CEILING_HEIGHT);
  });

  it('a door drawn on a wall takes the default door height, so it opens without a height error', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const id = store.getState().createPlaceholderElement('', 'BuildingElementOpaque');
    store.getState().updateElement(id, { coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }], pitch: 90, is_external_door: true } as Partial<Element>);
    expect((store.getState().elementsById[id] as Element & { height: number }).height).toBe(DEFAULT_DOOR_HEIGHT);
  });

  it('a pasted or imported door, a bay or conservatory part, or a door with a drawn outline takes no default height', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const line = [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
    store.getState().addElements([{ type: 'BuildingElementOpaque', name: 'Pasted door', zoneId: '', pitch: 90, is_external_door: true, parent_element: null, coordinates: line }] as never);
    expect(byName(store, 'Pasted door')).not.toHaveProperty('height');
    for (const extra_json of [{ geometry_face: { top_mode: 'flat' } }, { hemie_bundle: { kind: 'bay', bundle_id: 'b1', role: 'door' } }]) {
      const id = store.getState().createPlaceholderElement('', 'BuildingElementOpaque');
      store.getState().updateElement(id, { coordinates: line, pitch: 90, is_external_door: true, extra_json } as Partial<Element>);
      expect((store.getState().elementsById[id] as { height?: number }).height, JSON.stringify(extra_json)).not.toBe(DEFAULT_DOOR_HEIGHT);
    }
  });

  it('a storey height change moves the walls at the old height and the storeys above, one undo step', () => {
    const store = twoStoreys();
    settle();
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.7, heightUserOverride: true });
    settle();
    expect((byName(store, 'Wall (S)') as { height: number }).height).toBe(2.7);
    expect((byName(store, 'Wall (S)') as { area: number }).area).toBe(10.8);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.7);
    expect((byName(store, 'Wall (S) 1') as { height: number }).height).toBe(2.5);
    store.getState().undo();
    expect((byName(store, 'Wall (S)') as { height: number }).height).toBe(2.5);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.5);
  });

  it('a base typed for a storey whose base came from its walls moves its elements by the difference', () => {
    // An upper-floor flat saved before floors had a typed base: the third storey stands at 5.6 m by its walls alone.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Flat', floorArea: 20, height: 2.8, volume: 56 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      { ...wall('Wall (S)', zoneId, 2, 0), base_height: 5.6, height: 2.8 },
      { type: 'BuildingElementTransparent', name: 'Window', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90,
        base_height: 6.4, parent_element: 'Wall (S)', coordinates: [{ x: 1, y: 0, z: 2 }, { x: 2, y: 0, z: 2 }] },
    ] as never);
    const f3 = store.getState().floors.find((floor) => floor.zIndex === 2)!;
    store.getState().updateFloor(f3.id, { baseHeight: 5.9, baseHeightUserOverride: true });
    expect((byName(store, 'Wall (S)') as { base_height: number }).base_height).toBe(5.9);
    expect((byName(store, 'Window') as { base_height: number }).base_height).toBe(6.7);
  });

  it('a storey standing on its walls has their base for the floor picker and for what is drawn on it', () => {
    // An upper-floor flat: the third storey stands at 5.6 m by its walls alone, with nothing drawn below.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Flat', floorArea: 20, height: 2.8, volume: 56 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{ ...wall('Wall (S)', zoneId, 2, 0), base_height: 5.6, height: 2.8 }] as never);
    const { floors, elementsById } = store.getState();
    const elements = Object.values(elementsById);
    const f3 = floors.find((floor) => floor.zIndex === 2)!;
    expect(getCumulativeBaseHeightsByFloorId(floors, elements).get(f3.id)).toBe(5.6);
    expect(calculateDerivedBaseHeight(2, withEffectiveStoreyHeights(floors, elements))).toBe(5.6);
  });

  it('a storey height change with a floor zone moves the walls under the storey above and the storeys above by the change', () => {
    const store = twoStoreys();
    const f1 = () => store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1().id, { floorZone: 0.25 });
    settle();
    // F2's floor is over Wall (S): it takes the floor zone on the 2.5 m ceiling height, and F2 stands on it.
    expect((byName(store, 'Wall (S)') as { height: number }).height).toBe(2.75);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.75);
    store.getState().updateFloor(f1().id, { height: 2.7, heightUserOverride: true });
    settle();
    expect((byName(store, 'Wall (S)') as { height: number }).height).toBe(2.95);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.95);
    expect((byName(store, 'Window 1') as { base_height: number }).base_height).toBe(3.85);
    store.getState().undo();
    expect((byName(store, 'Wall (S)') as { height: number }).height).toBe(2.75);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.75);
  });

  it('a storey standing on its walls moves with a height typed below it, by the change', () => {
    const store = twoStoreys();
    const upper = onFloor(store, 1).filter((el) => typeof (el as { base_height?: unknown }).base_height === 'number');
    for (const el of upper) store.getState().updateElement(el.id, { base_height: (el as { base_height: number }).base_height + 0.5 } as Partial<Element>);
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.7, heightUserOverride: true });
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(3.2);
    expect((byName(store, 'Window 1') as { base_height: number }).base_height).toBe(4.1);
  });

  it('a cleared base takes the storey back to the floor stack', () => {
    const store = twoStoreys();
    const f2 = store.getState().floors.find((floor) => floor.zIndex === 1)!;
    store.getState().updateFloor(f2.id, { baseHeight: 3, baseHeightUserOverride: true });
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(3);
    store.getState().updateFloor(f2.id, { baseHeightUserOverride: false });
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.5);
    expect((byName(store, 'Window 1') as { base_height: number }).base_height).toBe(3.4);
  });

  it('a base typed for the ground storey moves the storeys above it', () => {
    const store = twoStoreys();
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { baseHeight: 0.3, baseHeightUserOverride: true });
    expect((byName(store, 'Wall (S)') as { base_height: number }).base_height).toBe(0.3);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.8);
    expect((byName(store, 'Window 1') as { base_height: number }).base_height).toBe(3.7);
  });

  it('a storey drawn above the ground becomes a basement: Heated basement, its depth, and minus the depth as the F1 base', () => {
    // The estimate's Basement row for a cellar it draws above the ground names these steps (property-estimate `cellar_message`).
    const store = twoStoreys();
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{
      type: 'BuildingElementGround', name: 'Floor', zoneId, floor_type: 'Slab_no_edge_insulation',
      area: 16, height: 4, width: 4, pitch: 180, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
    }] as never);
    settle();
    const findings = () => Object.values(store.getState().elementsById).flatMap((el) => {
      const v = store.getState().validateElement(el);
      // By element and field: a finding the fixture already has keeps its field, with other heights.
      return [...v.issues, ...(v.warnings ?? [])].map((f) => `${el.name}: ${f.fieldKey ?? ''}`);
    });
    const before = new Set(findings());
    // The form's commits: Floor type, then Basement floor depth (m); then the Base of F1 in the floor picker.
    const floor = byName(store, 'Floor')!;
    store.getState().updateElement(floor.id, { floor_type: 'Heated_basement' } as Partial<Element>);
    store.getState().updateElement(floor.id, { depth_basement_floor: 1.9 } as Partial<Element>);
    settle();
    const f1 = store.getState().floors.find((f) => f.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { baseHeight: -1.9, baseHeightUserOverride: true });
    settle();
    const elements = Object.values(store.getState().elementsById);
    // The wall stands on the basement floor, as its Base field's source gives it, and the storey above comes down with it.
    expect((byName(store, 'Wall (S)') as { base_height: number }).base_height).toBe(-1.9);
    expect(findLinkedBasementGroundForLineElement(byName(store, 'Wall (S)') as never, elements)?.targetBaseHeightM).toBe(-1.9);
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBeCloseTo(0.6, 9);
    expect((byName(store, 'Window 1') as { base_height: number }).base_height).toBeCloseTo(1.5, 9);
    expect((byName(store, 'Roof') as { base_height: number }).base_height).toBeCloseTo(3.1, 9);
    // No warning or issue the steps leave: none on the floor stack, and none the model did not have
    // before (the wall above the basement wall stands on it, not on the basement floor).
    const after = findings();
    expect(after.filter((f) => f.includes(FLOOR_STACK_WARNING_FIELD_KEY))).toEqual([]);
    expect(after.filter((f) => !before.has(f))).toEqual([]);
  });

  it('a typed base above does not move with the storey below', () => {
    const store = twoStoreys();
    const f2 = store.getState().floors.find((floor) => floor.zIndex === 1)!;
    store.getState().updateFloor(f2.id, { baseHeight: 2.5, baseHeightUserOverride: true });
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.7, heightUserOverride: true });
    expect((byName(store, 'Wall (S) 1') as { base_height: number }).base_height).toBe(2.5);
  });

  it('Copy of F2 copies walls, openings, internal walls, emitters, lights and vents in place onto F3, with its floor, as one undo step', () => {
    const store = twoStoreys();
    settle();
    const historyBefore = store.getState().historyIndex;
    store.getState().copyStorey(1, 2);
    settle();

    const copied = onFloor(store, 2);
    expect(copied.map((el) => el.name).sort()).toEqual([
      'Door 1 F3', 'Internal Floor F3', 'Internal Wall F3', 'Knee wall F3', 'Light 1 F3', 'Radiator 1 F3', 'Vent 1 F3', 'Wall (S) 1 F3', 'Window 1 F3',
    ]);
    const source = byName(store, 'Wall (S) 1')!;
    const copy = byName(store, 'Wall (S) 1 F3')! as Element & { base_height: number; height: number };
    expect(copy.coordinates.map(({ x, y }) => ({ x, y }))).toEqual(source.coordinates.map(({ x, y }) => ({ x, y })));
    // F3, its walls and its floor, is a storey over F2's walls, though they close no outline: they
    // take the 0.25 m floor zone on their 2.5 m, and F3 stands on them.
    expect((byName(store, 'Wall (S) 1') as { height: number }).height).toBe(2.75);
    expect(copy.base_height).toBe(5.25);
    expect(copy.height).toBe(2.5);
    expect(byName(store, 'Window 1 F3')!.parent_element).toBe('Wall (S) 1 F3');
    expect((byName(store, 'Window 1 F3') as { base_height: number }).base_height).toBe(6.15);
    expect(byName(store, 'Vent 1 F3')!.parent_element).toBe('Wall (S) 1 F3');
    expect((byName(store, 'Vent 1 F3') as { mid_height_air_flow_path: number }).mid_height_air_flow_path).toBe(7.25);
    expect(byName(store, 'Vent 1 F3')!.floorId).toBe(store.getState().floors.find((floor) => floor.zIndex === 2)!.id);
    expect((byName(store, 'Radiator 1 F3') as { space_heat_system?: string }).space_heat_system).toBe('Heating');
    expect(store.getState().currentFloorZ).toBe(2);

    expect(store.getState().historyIndex).toBe(historyBefore + 1);
    store.getState().undo();
    expect(onFloor(store, 2)).toEqual([]);
  });

  it('Copy storey leaves a conservatory\'s walls and the windows drawn in them: a conservatory is on the ground floor only', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    const conservatory = { hemie_bundle: { kind: 'conservatory', bundle_id: 'conservatory-1', role: 'front-wall', host_wall: 'Front' } };
    store.getState().addElements([
      { type: 'BuildingElementOpaque', name: 'Front', zoneId, height: 2.4, pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] },
      { type: 'BuildingElementOpaque', name: 'Conservatory front', zoneId, height: 2.4, pitch: 90, parent_element: null, extra_json: conservatory, coordinates: [{ x: 1, y: -0.6, z: 0 }, { x: 3, y: -0.6, z: 0 }] },
      { type: 'BuildingElementTransparent', name: 'Hand', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90, base_height: 0.9, parent_element: 'Conservatory front', coordinates: [{ x: 1.5, y: -0.6, z: 0 }, { x: 2.5, y: -0.6, z: 0 }] },
    ] as never);
    dismissUndoToast();
    const leftOut = store.getState().copyStorey(0, 1);
    expect(onFloor(store, 1).map((el) => el.name).sort()).toEqual(['Front F2']);
    // What it left out is said.
    expect(leftOut).toEqual(['Conservatory front', 'Hand']);
    expect(currentUndoToast()?.message).toBe('Copied F1 to F2. Conservatories stay on F1: a conservatory is on the ground floor only.');
  });

  it('Copy storey leaves a dormer\'s walls and windows and says so; with nothing else on the storey it adds no storey', () => {
    const build = (withFront: boolean) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
      const zoneId = store.getState().zones[0]!.id;
      const dormer = (role: string) => ({ dormer_bundle: { kind: 'dormer', bundle_id: 'd1', host_element_name: 'Roof', role } });
      store.getState().addElements([
        ...(withFront ? [{ type: 'BuildingElementOpaque', name: 'Front', zoneId, height: 2.4, pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] }] : []),
        { type: 'BuildingElementOpaque', name: 'Dormer front', zoneId, height: 1.2, pitch: 90, parent_element: null, extra_json: dormer('front-wall-anchor'), coordinates: [{ x: 1, y: 1, z: 0 }, { x: 3, y: 1, z: 0 }] },
        { type: 'BuildingElementTransparent', name: 'Dormer window', zoneId, height: 0.8, width: 1, area: 0.8, pitch: 90, base_height: 0.2, parent_element: 'Dormer front', extra_json: dormer('front-window'), coordinates: [{ x: 1.5, y: 1, z: 0 }, { x: 2.5, y: 1, z: 0 }] },
      ] as never);
      dismissUndoToast();
      return store;
    };
    const store = build(true);
    expect(store.getState().copyStorey(0, 1)).toEqual(['Dormer front', 'Dormer window']);
    expect(onFloor(store, 1).map((el) => el.name).sort()).toEqual(['Front F2']);
    expect(currentUndoToast()?.message).toBe('Copied F1 to F2. Dormers stay on F1: a dormer is part of the roof.');

    const empty = build(false);
    const floors = empty.getState().floors;
    const elements = empty.getState().elementsById;
    expect(empty.getState().copyStorey(0, 1)).toEqual([]);
    expect(empty.getState().floors).toEqual(floors);
    expect(empty.getState().elementsById).toEqual(elements);
    expect(empty.getState().currentFloorZ).toBe(0);
    expect(currentUndoToast()?.message).toBe('F1 has nothing Vulcan can copy: F2 is not added.');
  });

  it('an auto-named copy keeps its auto name, so a type change on the copy names it as on the source; a manual name takes the storey', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    // Drawn, so auto-named.
    const drawn = store.getState().createPlaceholderElement(zoneId, 'BuildingElementOpaque');
    store.getState().updateElement(drawn, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }], pitch: 90 } as Partial<Element>);
    const autoName = store.getState().elementsById[drawn]!.name;
    expect(autoName).toMatch(/^Wall \([EW]\)$/);
    store.getState().addElements([
      { type: 'BuildingElementOpaque', name: 'Front', zoneId, height: 2.4, pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] },
      { type: 'BuildingElementTransparent', name: 'Kept window', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90, base_height: 0.9, parent_element: autoName, coordinates: [{ x: 0, y: 1, z: 0 }, { x: 0, y: 2, z: 0 }] },
    ] as never);
    dismissUndoToast();
    store.getState().copyStorey(0, 1);
    // Copy storey moves only whole copies, so the move takes no other elements and says nothing.
    expect(currentUndoToast()?.message ?? '').not.toMatch(/^Moved/);
    expect(onFloor(store, 1).filter((el) => el.type === 'BuildingElementOpaque').map((el) => el.name).sort()).toEqual(['Front F2', `${autoName} 1`]);
    // The copied window stays on the copied wall through the rename.
    expect(byName(store, 'Kept window F2')!.parent_element).toBe(`${autoName} 1`);
    for (const z of [0, 1]) {
      const wall = onFloor(store, z).find((el) => el.name.startsWith('Wall'))!;
      store.getState().updateElement(wall.id, { type: 'BuildingElementPartyWall' } as Partial<Element>);
    }
    expect(onFloor(store, 0).filter((el) => el.type !== 'BuildingElementTransparent').map((el) => el.name).sort()).toEqual(['Front', 'Party Wall']);
    expect(onFloor(store, 1).filter((el) => el.type !== 'BuildingElementTransparent').map((el) => el.name).sort()).toEqual(['Front F2', 'Party Wall 1']);
  });

  it('Copy of F1 leaves the ground storey\'s external doors, which open to the ground; the walls and windows copy', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('Front', zoneId, 0, 0),
      wall('Door 1', zoneId, 0, 1, { is_external_door: true, height: 2.1, width: 1, area: 2.1, parent_element: 'Front' }),
      { type: 'BuildingElementTransparent', name: 'Window 1', zoneId, height: 1.2, width: 1, area: 1.2, pitch: 90, base_height: 0.9, parent_element: 'Front', coordinates: [{ x: 2.5, y: 0, z: 0 }, { x: 3.5, y: 0, z: 0 }] },
    ] as never);
    store.getState().copyStorey(0, 1);
    expect(onFloor(store, 1).map((el) => el.name).sort()).toEqual(['Front F2', 'Window 1 F2']);
  });

  it('with a basement, Copy of F1 still leaves the ground storey\'s front door', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('Basement wall', zoneId, -1, 0),
      wall('Front', zoneId, 0, 0),
      wall('Door 1', zoneId, 0, 1, { is_external_door: true, height: 2.1, width: 1, area: 2.1, parent_element: 'Front' }),
    ] as never);
    store.getState().copyStorey(0, 1);
    expect(onFloor(store, 1).map((el) => el.name).sort()).toEqual(['Front F2']);
  });

  it('a flat drawn on F3 is its own lowest storey: Copy of F3 leaves its entrance door', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('Front F3', zoneId, 2, 0),
      wall('Door 1', zoneId, 2, 1, { is_external_door: true, height: 2.1, width: 1, area: 2.1, parent_element: 'Front F3' }),
    ] as never);
    store.getState().copyStorey(2, 3);
    expect(onFloor(store, 3).map((el) => el.name).sort()).toEqual(['Front F4']);
  });

  it('Copy of F1 gives F2 its floor, so the zone, storey count and ventilation height count both storeys', () => {
    // A 5 x 9.5 m semi with 2.4 m ceilings. F2 is a storey over F1, so F1's walls take the
    // 0.25 m floor zone: 95 m², 47.5 x (2.65 + 2.4) = 239.88 m³ (the zone height rounds to 2.53 m),
    // two storeys, ventilation zone height 5.05 m.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
    const zoneId = store.getState().zones[0]!.id;
    const outline = [[0, 0], [5, 0], [5, 9.5], [0, 9.5]] as const;
    store.getState().addElements([
      ...outline.map(([x, y], i) => {
        const [x2, y2] = outline[(i + 1) % 4]!;
        return { type: 'BuildingElementOpaque', name: `Wall ${i}`, zoneId, height: 2.4, pitch: 90, parent_element: null, coordinates: [{ x, y, z: 0 }, { x: x2, y: y2, z: 0 }] };
      }),
      { type: 'BuildingElementGround', name: 'Ground Floor', zoneId, parent_element: null, coordinates: outline.map(([x, y]) => ({ x, y, z: 0 })) },
    ] as never);
    store.getState().copyStorey(0, 1);

    const floor = onFloor(store, 1).find((el) => el.coordinates.length > 2)!;
    expect(floor).toMatchObject({ type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, zoneId });
    const elements = Object.values(store.getState().elementsById);
    const zone = store.getState().zones[0]!;
    expect([zone.floorArea, zone.volume]).toEqual([95, 240.35]);
    expect(calculateDwellingDetailsSuggestion(elements).storeysInDwelling).toBe(2);
    expect(calculateSuggestedVentilationHeight(elements, store.getState().floors)).toBe(5.05);
    expect(validateZone(zone, { floors: [], complianceValidationEnabled: true, primaryFhsZoneId: zone.id, simplifiedThermalBridgingOffered: true, constructionBands: false }).issues.map((issue) => issue.message).join('\n')).not.toContain('no treated floor');
  });

  it('a duplicated floor counts in its zone at once, from the Duplicate button or a group duplicate', () => {
    for (const duplicate of ['one', 'group'] as const) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 0, volume: 0 });
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements([
        { type: 'BuildingElementOpaque', name: 'Wall', zoneId, height: 2.4, pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] },
        { type: 'BuildingElementOpaque', name: 'Exposed Floor', zoneId, pitch: 180, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] },
      ] as never);
      expect(store.getState().zones[0]!.floorArea, duplicate).toBe(20);
      const id = byName(store, 'Exposed Floor')!.id;
      if (duplicate === 'one') store.getState().duplicateElement(id);
      else store.getState().duplicateElements([id]);
      // The zone's floor area sums its floors (calculateDerivedFloorArea): 2 x 20 m².
      expect(store.getState().zones[0]!.floorArea, duplicate).toBe(40);
    }
  });
});

describe('storey heights on mixed storeys', () => {
  it('a typed storey height moves the walls most stand at, not the one stair wall', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addElements([
      wall('A', '', 0, 0, { height: 2.4, area: 9.6 }),
      wall('B', '', 0, 5, { height: 2.4, area: 9.6 }),
      wall('Stair', '', 0, 10, { height: 2.9, area: 11.6 }),
    ] as never);
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.5, heightUserOverride: true });
    expect([byName(store, 'A'), byName(store, 'B'), byName(store, 'Stair')].map((el) => (el as { height: number }).height))
      .toEqual([2.5, 2.5, 2.9]);
  });

  it('a later edit never refills a height the user blanked', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const floorId = store.getState().ensureFloorForZ(0);
    store.getState().updateFloor(floorId, { height: 2.5, heightUserOverride: true });
    const id = store.getState().createPlaceholderElement('', 'BuildingElementOpaque');
    store.getState().updateElement(id, { coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }], pitch: 90 } as Partial<Element>);
    store.getState().updateElement(id, { height: undefined } as Partial<Element>);
    store.getState().updateElement(id, { name: 'Renamed' } as Partial<Element>);
    expect((store.getState().elementsById[id] as { height?: number }).height).toBeUndefined();
  });
});

describe('a committed wall height fills the storey walls with none', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const heightOf = (store: Store, name: string) => (byName(store, name) as { height?: number }).height;
  const areaOf = (store: Store, name: string) => (byName(store, name) as { area?: number }).area;

  function drawn(): Store {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 5, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('A', zoneId, 0, 0),
      wall('B', zoneId, 0, 5),
      wall('Gable', zoneId, 0, 10, { height: 3.1, area: 12.4 }),
      wall('Upper', zoneId, 1, 0),
    ] as never);
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.5, heightUserOverride: true });
    // As a model opened with walls drawn and no height stated.
    store.setState((state) => ({
      elementsById: Object.fromEntries(Object.entries(state.elementsById).map(([id, el]) => [id,
        ['A', 'B', 'Upper'].includes(el.name) ? { ...el, height: undefined, area: 0 } as Element : el])),
    }));
    store.getState().seedHistory('load');
    return store;
  }

  function heightField(store: Store, name: string) {
    const id = byName(store, name)!.id;
    const wrapper = ({ children }: { children: ReactNode }) => createElement(GeometryStoreProvider, { store }, children);
    return renderHook(() => useWallSharedFormState({
      elementType: 'BuildingElementOpaque',
      selection: { type: 'element', id },
      isExistingElementSelection: () => true,
      getElementById: (elementId) => store.getState().elementsById[elementId],
      commitExistingElementDraft: (overrides) => store.getState().updateElement(id, overrides ?? {}),
      commitElementNumericField: () => () => {},
      selectedElementV: 0,
      updateElement: (elementId, updates) => store.getState().updateElement(elementId, updates),
      getGlobalOrientationOffset: () => 0,
      getCurrentOrientation: () => 0,
    }), { wrapper }).result;
  }
  const typed = (value: string) => ({ target: { value } }) as ChangeEvent<HTMLInputElement>;

  it('typing 2 then 2.7 then leaving the field fills 2.7 once; walls with a height and other storeys keep theirs; one undo step', () => {
    const store = drawn();
    const field = heightField(store, 'A');
    act(() => field.current.heightInput.handleInputChange(typed('2')));
    act(() => field.current.heightInput.handleInputChange(typed('2.7')));
    // Keystrokes write the typed wall only.
    expect(heightOf(store, 'A')).toBe(2.7);
    expect(heightOf(store, 'B')).toBeUndefined();
    act(() => field.current.heightInput.handleBlur());
    expect(heightOf(store, 'B')).toBe(2.7);
    expect(areaOf(store, 'B')).toBe(10.8);
    expect(heightOf(store, 'Gable')).toBe(3.1);
    expect(heightOf(store, 'Upper')).toBeUndefined();
    settle();
    store.getState().undo();
    expect(['A', 'B', 'Gable', 'Upper'].map((name) => heightOf(store, name) ?? 0)).toEqual([0, 0, 3.1, 0]);
  });

  it('the filled heights are stored: a later change to the first wall does not move them', () => {
    const store = drawn();
    const field = heightField(store, 'A');
    act(() => field.current.heightInput.handleInputChange(typed('2.7')));
    act(() => field.current.heightInput.handleBlur());
    act(() => field.current.heightInput.handleInputChange(typed('2.4')));
    act(() => field.current.heightInput.handleBlur());
    expect(heightOf(store, 'A')).toBe(2.4);
    expect(heightOf(store, 'B')).toBe(2.7);
  });

  it('a height typed in the floor picker fills its storey walls with none, one undo step', () => {
    const store = drawn();
    settle();
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 2.6, heightUserOverride: true });
    expect(['A', 'B', 'Gable', 'Upper'].map((name) => heightOf(store, name) ?? 0)).toEqual([2.6, 2.6, 3.1, 0]);
    settle();
    store.getState().undo();
    expect(['A', 'B', 'Gable', 'Upper'].map((name) => heightOf(store, name) ?? 0)).toEqual([0, 0, 3.1, 0]);
  });
});

// A floor zone lies over a wall only under a storey (its walls) or a room in the roof; a roof is not
// a floor. Roof planes sit on the level above the walls they cover, as a storey does.
describe('a storey added over another, or deleted, keeps the ceiling height below', () => {
  const bungalow = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.4, volume: 38.4 });
    const zoneId = store.getState().zones[0]!.id;
    const side = (name: string, a: [number, number], b: [number, number]) =>
      wall(name, zoneId, 0, 0, { height: 2.4, area: 9.6, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }] });
    store.getState().addElements([
      side('Wall (S)', [0, 0], [4, 0]), side('Wall (E)', [4, 0], [4, 4]), side('Wall (N)', [4, 4], [0, 4]), side('Wall (W)', [0, 4], [0, 0]),
      {
        type: 'BuildingElementGround', name: 'Ground Floor', zoneId, parent_element: null, pitch: 180,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
      },
    ] as never);
    return store;
  };
  const height = (store: Store, name: string) => (byName(store, name) as { height: number }).height;

  it('raises the walls under a copied storey by the floor zone, and lowers them when the storey goes', () => {
    const store = bungalow();
    store.getState().copyStorey(0, 1);
    expect(height(store, 'Wall (S)')).toBe(2.65);
    expect(height(store, 'Wall (S) F2')).toBe(2.4);
    store.getState().removeFloor(store.getState().floors.find((floor) => floor.zIndex === 1)!.id);
    expect(height(store, 'Wall (S)')).toBe(2.4);
  });

  it('a floor drawn with no storey on it leaves the ceiling height below; the storey drawn on it raises the walls by the floor zone', () => {
    const store = bungalow();
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{
      type: 'BuildingElementAdjacentConditionedSpace', name: 'F1 floor', zoneId, parent_element: null, pitch: 180, area: 16,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }],
    }] as never);
    const ceiling = () => storeyCeilingHeight(0, store.getState().floorsForZones(), Object.values(store.getState().elementsById));
    expect(height(store, 'Wall (S)')).toBe(2.4);
    expect(ceiling()).toBe(2.4);
    store.getState().addElements([{ ...wall('Wall (X)', zoneId, 0, 0, { coordinates: [{ x: 1, y: 0, z: 0 }, { x: 1, y: 4, z: 0 }] }), height: undefined, area: undefined }] as never);
    expect(height(store, 'Wall (X)')).toBe(2.4);
    store.getState().addElements([
      ['Wall (S) F2', [0, 0], [4, 0]], ['Wall (E) F2', [4, 0], [4, 4]], ['Wall (N) F2', [4, 4], [0, 4]], ['Wall (W) F2', [0, 4], [0, 0]],
    ].map(([name, a, b]) => wall(name as string, zoneId, 1, 0, {
      height: 2.4, area: 9.6, coordinates: [{ x: (a as number[])[0], y: (a as number[])[1], z: 1 }, { x: (b as number[])[0], y: (b as number[])[1], z: 1 }],
    })) as never);
    expect(['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'].map((name) => height(store, name))).toEqual([2.65, 2.65, 2.65, 2.65]);
    expect(ceiling()).toBe(2.4);
  });

  it('fitting a room in the roof keeps the ceiling height below, and moves the roof up with the walls; taking it off lowers them back', () => {
    const csv = readFileSync(resolve(__dirname, '../../geometry/__fixtures__/roofs/bungalow_rir_gable.csv'), 'utf8');
    const fitted = createGeometryStore({ defaultDefaultsPath: null });
    fitted.getState().loadFromCSV(csv);
    const roof = Object.values(fitted.getState().elementsById).filter((el) => el.name.startsWith('Roof 1 '));
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv.split('\n').filter((line) => !line.startsWith('Roof 1 ')).join('\n'));
    const walls = ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'];
    const ceiling = () => storeyCeilingHeight(0, store.getState().floorsForZones(), Object.values(store.getState().elementsById));
    const base = (name: string) => (byName(store, name) as { base_height: number }).base_height;
    expect(walls.map((name) => height(store, name))).toEqual([2.4, 2.4, 2.4, 2.4]);
    expect(ceiling()).toBe(2.4);
    // The roof as it is fitted on the walls as they stand.
    store.getState().addElements(roof.map((el) => {
      const draft: Partial<Element> = { ...el };
      delete draft.id;
      delete draft._v;
      return draft;
    }) as never);
    expect(walls.map((name) => height(store, name))).toEqual([2.65, 2.65, 2.65, 2.65]);
    expect(ceiling()).toBe(2.4);
    expect([base('Roof 1 Wall (S) knee wall'), base('Roof 1 Wall (E) gable'), base('Roof 1 Wall (S) slope'), base('Roof 1 Wall (S) slope over ceiling')])
      .toEqual([2.65, 2.65, 3.55, 5.05]);
    // Its eaves move with it: the roof is still fitted, not "Refit the roof: it no longer fits".
    const anchor = Object.values(store.getState().elementsById).find((el) => el.name.startsWith('Roof 1 ') && !!getHemieBundle(el)?.parameters)!;
    expect(roofOutlineChanged(anchor, Object.values(store.getState().elementsById))).toBe(false);
    store.getState().removeElements(Object.values(store.getState().elementsById).filter((el) => el.name.startsWith('Roof 1 ')).map((el) => el.id));
    expect(walls.map((name) => height(store, name))).toEqual([2.4, 2.4, 2.4, 2.4]);
    expect(ceiling()).toBe(2.4);
  });

  describe('a typed ceiling height stays when a storey or a room in the roof comes over it, or goes', () => {
    const typed = (store: Store, ceiling: number) => {
      const floor = store.getState().floors.find((f) => f.zIndex === 0)!;
      store.getState().updateFloor(floor.id, { height: ceiling, heightUserOverride: true });
    };
    const ceiling = (store: Store) => storeyCeilingHeight(0, store.getState().floorsForZones(), Object.values(store.getState().elementsById));
    const stackBase = (store: Store, z: number) => calculateDerivedBaseHeight(z, withEffectiveStoreyHeights(store.getState().floors, Object.values(store.getState().elementsById)));
    const walls = ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'];

    it('a copied storey', () => {
      const store = bungalow();
      typed(store, 2.6);
      expect(height(store, 'Wall (S)')).toBe(2.6);
      expect(ceiling(store)).toBe(2.6);
      store.getState().copyStorey(0, 1);
      expect(height(store, 'Wall (S)')).toBe(2.85);
      expect(ceiling(store)).toBe(2.6);
      // The copy stands on the walls below: no overlap.
      expect(stackBase(store, 1)).toBe(2.85);
      expect((byName(store, 'Wall (S) F2') as { base_height: number }).base_height).toBe(2.85);
      store.getState().removeFloor(store.getState().floors.find((floor) => floor.zIndex === 1)!.id);
      expect(height(store, 'Wall (S)')).toBe(2.6);
      expect(ceiling(store)).toBe(2.6);
    });

    it('a drawn storey', () => {
      const store = bungalow();
      const zoneId = store.getState().zones[0]!.id;
      typed(store, 2.6);
      store.getState().addElements([
        ['Wall (S) F2', [0, 0], [4, 0]], ['Wall (E) F2', [4, 0], [4, 4]], ['Wall (N) F2', [4, 4], [0, 4]], ['Wall (W) F2', [0, 4], [0, 0]],
      ].map(([name, a, b]) => wall(name as string, zoneId, 1, 0, {
        height: 2.4, area: 9.6, base_height: undefined, coordinates: [{ x: (a as number[])[0], y: (a as number[])[1], z: 1 }, { x: (b as number[])[0], y: (b as number[])[1], z: 1 }],
      })) as never);
      expect(walls.map((name) => height(store, name))).toEqual([2.85, 2.85, 2.85, 2.85]);
      expect(ceiling(store)).toBe(2.6);
      expect(stackBase(store, 1)).toBe(2.85);
      store.getState().removeElements(Object.values(store.getState().elementsById).filter((el) => el.name.endsWith(' F2')).map((el) => el.id));
      expect(walls.map((name) => height(store, name))).toEqual([2.6, 2.6, 2.6, 2.6]);
      expect(ceiling(store)).toBe(2.6);
    });

    it('a fitted room in the roof', () => {
      const csv = readFileSync(resolve(__dirname, '../../geometry/__fixtures__/roofs/bungalow_rir_gable.csv'), 'utf8');
      const fitted = createGeometryStore({ defaultDefaultsPath: null });
      fitted.getState().loadFromCSV(csv);
      const roof = Object.values(fitted.getState().elementsById).filter((el) => el.name.startsWith('Roof 1 '));
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().loadFromCSV(csv.split('\n').filter((line) => !line.startsWith('Roof 1 ')).join('\n'));
      typed(store, 2.5);
      expect(walls.map((name) => height(store, name))).toEqual([2.5, 2.5, 2.5, 2.5]);
      store.getState().addElements(roof.map((el) => {
        const draft: Partial<Element> = { ...el };
        delete draft.id;
        delete draft._v;
        return draft;
      }) as never);
      expect(walls.map((name) => height(store, name))).toEqual([2.75, 2.75, 2.75, 2.75]);
      expect(ceiling(store)).toBe(2.5);
      store.getState().removeElements(Object.values(store.getState().elementsById).filter((el) => el.name.startsWith('Roof 1 ')).map((el) => el.id));
      expect(walls.map((name) => height(store, name))).toEqual([2.5, 2.5, 2.5, 2.5]);
      expect(ceiling(store)).toBe(2.5);
    });

    describe('a file saved when a typed height was the storey height', () => {
      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());
      const floor0 = (store: Store) => store.getState().floors.find((f) => f.zIndex === 0)!;
      const marker = /^TypedHeightIsCeiling,TRUE/m;
      // As main saved it: a version 5 file whose typed F1 height is a storey (wall) height.
      const asMain = (store: Store, storeyHeight: number) => asOlderWriter(store.getState().generateCSV())
        .replace(/^FloorHeightOverride,0,[\d.]+/m, `FloorHeightOverride,0,${storeyHeight}`)
        .replace(/^VulcanCsvVersion,\d+/m, 'VulcanCsvVersion,5');
      const open = (csv: string) => {
        const store = createGeometryStore({ defaultDefaultsPath: null });
        const { notices } = store.getState().loadFromCSV(csv);
        return { store, notices: notices.join('\n') };
      };
      const twoStorey = (walls?: number) => {
        const store = bungalow();
        typed(store, 2.6);
        store.getState().copyStorey(0, 1);
        if (walls !== undefined) {
          store.setState((state) => ({ elementsById: Object.fromEntries(Object.entries(state.elementsById).map(([id, el]) =>
            [id, ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'].includes(el.name) ? { ...el, height: walls } as Element : el])) }));
        }
        return store;
      };

      it('(a) under a storey: the floor zone comes off, and the notice says so', () => {
        const { store, notices } = open(asMain(twoStorey(), 2.85));
        expect(floor0(store)).toMatchObject({ height: 2.6, heightUserOverride: true });
        expect(height(store, 'Wall (S)')).toBe(2.85);
        expect(ceiling(store)).toBe(2.6);
        expect(stackBase(store, 1)).toBe(2.85);
        expect(notices).toContain('F1 storey height changed from 2.85 m to a ceiling height of 2.6 m, because the floor picker now asks for the ceiling height, which leaves out the 0.25 m floor zone under the floor above');
      });

      it('(b) with no storey over it: the typed height is the ceiling height as it was', () => {
        const store = bungalow();
        typed(store, 2.6);
        const { store: opened, notices } = open(asMain(store, 2.6));
        expect(floor0(opened).height).toBe(2.6);
        expect(notices).not.toContain('storey height changed');
      });

      it('(c) walls that do not stand at the typed height: the floor zone still comes off', () => {
        const { store, notices } = open(asMain(twoStorey(2.7), 2.85));
        expect(floor0(store).height).toBe(2.6);
        expect(notices).toContain('F1 storey height changed from 2.85 m to a ceiling height of 2.6 m');
      });

      it('(e2) an old-version draft this editor wrote, its walls at the ceiling height, opens as it is', () => {
        // Opened, the old file's 2.85 m became a 2.6 m ceiling; the walls are then set to it.
        const { store: opened } = open(asMain(twoStorey(), 2.85));
        opened.setState((state) => ({ elementsById: Object.fromEntries(Object.entries(state.elementsById).map(([id, el]) =>
          [id, ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'].includes(el.name) ? { ...el, height: 2.6 } as Element : el])) }));
        // As an editor before version 7 saved it: it kept the version of the file.
        opened.setState({ sourceCsvVersion: 5 });
        const draft = opened.getState().generateCSV({ allowUnresolvedMigration: true });
        expect(draft).toMatch(/^VulcanCsvVersion,5/m);
        expect(draft).toMatch(/^FloorHeightOverride,0,2\.6\b/m);
        expect(draft).toMatch(marker);
        const again = open(draft);
        expect(floor0(again.store).height).toBe(2.6);
        expect(again.notices).not.toContain('storey height changed');
        // Without the mark or the writer stamp (an editor before both, or a hand edit), the same file is a storey height.
        expect(floor0(open(draft.replace(/^TypedHeightIsCeiling.*\n/m, '')).store).height).toBe(2.6);
        expect(floor0(open(asOlderWriter(draft.replace(/^TypedHeightIsCeiling.*\n/m, ''))).store).height).toBe(2.35);
      });

      it('saved again, as an old-version draft or as the current version, opens as it is', () => {
        const { store: opened } = open(asMain(twoStorey(), 2.85));
        opened.setState({ sourceCsvVersion: 5 });
        const draft = opened.getState().generateCSV({ allowUnresolvedMigration: true });
        opened.getState().requestCsvUpgrade();
        const saved = opened.getState().generateCSV();
        expect(saved).toMatch(/^VulcanCsvVersion,7/m);
        expect(saved).not.toMatch(marker);
        for (const csv of [draft, saved]) {
          const again = open(csv);
          expect(floor0(again.store).height).toBe(2.6);
          expect(again.notices).not.toContain('storey height changed');
        }
      });

      it('opened before the fabric preset rules, it takes the floor zone off all the same', () => {
        const old = asMain(twoStorey(), 2.85);
        setFabricPresetRules(null);
        try {
          const { store, notices } = open(old);
          expect(floor0(store).height).toBe(2.6);
          expect(notices).toContain('F1 storey height changed from 2.85 m to a ceiling height of 2.6 m');
        } finally {
          setFabricPresetRules(fakeFabricPresetRules);
        }
      });

      it('an undo after the open keeps the ceiling height', () => {
        const { store } = open(asMain(twoStorey(), 2.85));
        settle();
        store.getState().updateElement(byName(store, 'Wall (S) F2')!.id, { name: 'Upper front' });
        settle();
        store.getState().undo();
        expect(byName(store, 'Wall (S) F2')).toBeDefined();
        expect(floor0(store).height).toBe(2.6);
        store.getState().redo();
        expect(floor0(store).height).toBe(2.6);
      });

      it('an older revision put over the open model takes the floor zone off, and says so', () => {
        const store = twoStorey();
        store.getState().replaceDocumentFromCsv(asMain(twoStorey(), 2.85), { currentFloorId: store.getState().currentFloorId, floors: store.getState().floors });
        expect(floor0(store).height).toBe(2.6);
        expect(height(store, 'Wall (S)')).toBe(2.85);
        expect(store.getState().lateLoadNotice).toContain('F1 storey height changed from 2.85 m to a ceiling height of 2.6 m');
      });

      it('an undo while the rules are awaited leaves the wait for them', () => {
        const old = '{"name":"Part L 2021","family":"fhs","values":{"wall":{"u_value":0.26},"adjacent_wall":{"u_value":0.26},"roof":{"u_value":0.16},"door":{"u_value":1.6},"ground_floor":{"thermal_resistance_floor_construction":4.5},"window":{"u_value":1.6,"g_value":0.63}}}';
        const csv = asOlderWriter(twoStorey().getState().generateCSV()).replace(/^(Metadata[^\n]*\n)/, `$1FabricPreset,"${old.replace(/"/g, '""')}",,,,,,,,,,,,,\n`);
        setFabricPresetRules(null);
        let store: Store;
        try {
          store = open(csv).store;
          settle();
          store.getState().updateElement(byName(store, 'Wall (S) F2')!.id, { name: 'Upper front' });
          settle();
          store.getState().undo();
          expect(store.getState().fabricPreset?.name).toBe('Part L 2021');
        } finally {
          setFabricPresetRules(fakeFabricPresetRules);
        }
        expect(store.getState().fabricPreset?.name).toBe('AD L 2026 limiting values');
      });
    });

    it('a new floor zone keeps the typed ceiling and moves the walls under the storey', () => {
      const store = bungalow();
      typed(store, 2.6);
      store.getState().copyStorey(0, 1);
      const floor = store.getState().floors.find((f) => f.zIndex === 0)!;
      store.getState().updateFloor(floor.id, { floorZone: 0.3 });
      expect(store.getState().floors.find((f) => f.zIndex === 0)!.height).toBe(2.6);
      expect(height(store, 'Wall (S)')).toBe(2.9);
      expect(ceiling(store)).toBe(2.6);
    });
  });

  it('refuses a storey drawn over a storey while the floor zone cannot be read, and changes nothing', () => {
    const store = bungalow();
    const zoneId = store.getState().zones[0]!.id;
    const before = store.getState().elementsById;
    const history = store.getState().history;
    setConverterFloorZoneSource(null);
    try {
      // The add says nothing was added, and records no undo step.
      const added = store.getState().addElements([
        ['Wall (S) F2', [0, 0], [4, 0]], ['Wall (E) F2', [4, 0], [4, 4]], ['Wall (N) F2', [4, 4], [0, 4]], ['Wall (W) F2', [0, 4], [0, 0]],
      ].map(([name, a, b]) => wall(name as string, zoneId, 1, 0, {
        height: 2.4, area: 9.6, coordinates: [{ x: (a as number[])[0], y: (a as number[])[1], z: 1 }, { x: (b as number[])[0], y: (b as number[])[1], z: 1 }],
      })) as never);
      expect(added).toEqual([]);
      expect(store.getState().history).toBe(history);
      expect(store.getState().elementsById).toBe(before);
      expect(currentUndoToast()?.message).toMatch(/cannot read the floor zone/);
      const { zones, selectedElementIds, selection } = store.getState();
      store.getState().copyStorey(0, 1);
      expect(store.getState().elementsById).toBe(before);
      expect(store.getState()).toMatchObject({ zones, selectedElementIds, selection });
      expect(store.getState().zones).toBe(zones);
    } finally {
      setConverterFloorZoneSource(() => 0.25);
    }
  });

  it('refuses removing a storey\'s walls, or the storey, while the floor zone cannot be read: false, nothing changed, no undo step', () => {
    vi.useFakeTimers();
    const store = bungalow();
    store.getState().copyStorey(0, 1);
    settle();
    const upper = onFloor(store, 1).filter((el) => el.coordinates.length === 2).map((el) => el.id);
    expect(upper.length).toBeGreaterThan(0);
    const before = store.getState().elementsById;
    const history = store.getState().history;
    setConverterFloorZoneSource(null);
    try {
      expect(store.getState().removeElements(upper)).toBe(false);
      const floor = store.getState().floors.find((f) => f.zIndex === 1)!;
      expect(store.getState().removeFloor(floor.id)).toBe(false);
      settle();
      expect(store.getState().elementsById).toBe(before);
      expect(store.getState().history).toBe(history);
    } finally {
      setConverterFloorZoneSource(() => 0.25);
    }
    expect(store.getState().removeElements(upper)).toBe(true);
    vi.useRealTimers();
  });

  it('leaves a bungalow\'s walls under its fitted room in the roof as they stand, when the room\'s floor is drawn too', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(resolve(__dirname, '../../geometry/__fixtures__/roofs/bungalow_rir_gable.csv'), 'utf8'));
    const walls = ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'];
    expect(walls.map((name) => height(store, name))).toEqual([2.4, 2.4, 2.4, 2.4]);
    const zoneId = byName(store, 'Wall (S)')!.zoneId;
    store.getState().addElements([{
      name: 'Room floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId, parent_element: null, pitch: 180, area: 78.89,
      coordinates: [{ x: -6.34, y: -4.66, z: 1 }, { x: 4.74, y: -4.66, z: 1 }, { x: 4.74, y: 2.46, z: 1 }, { x: -6.34, y: 2.46, z: 1 }],
    }] as never);
    expect(walls.map((name) => height(store, name))).toEqual([2.4, 2.4, 2.4, 2.4]);
    // The room in the roof is over the storey, so its ceiling height leaves out the floor zone, as the converter's does.
    const elements = Object.values(store.getState().elementsById);
    expect(storeyCeilingHeight(0, store.getState().floorsForZones(), elements)).toBe(2.15);
  });

  it('leaves the walls under a roof drawn over them at the ceiling height', () => {
    const store = bungalow();
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{
      type: 'BuildingElementOpaque', name: 'Roof', zoneId, pitch: 35, width: 4, height: 4, area: 16, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 4, z: 1 }, { x: 0, y: 4, z: 1 }],
    }] as never);
    expect(height(store, 'Wall (S)')).toBe(2.4);
  });
});
