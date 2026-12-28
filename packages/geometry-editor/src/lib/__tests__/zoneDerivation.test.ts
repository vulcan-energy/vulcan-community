// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { createGeometryStore } from '../../stores/geometryStore';
import { setFabricPresetRules } from '../fabricPreset';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { networkPoint3 } from '../elementCanvasFloor';
import { exposedOpaqueCsvBaseHeight } from '../elementArea';
import type { Element, Floor } from '../../geometry/types';
import {
  placeWallsWithoutBase,
  storeyWallFoot,
  calculateDerivedHeight,
  calculateSuggestedVentilationHeight,
  calculateBaseHeightPatchForFloorStackChange,
  cascadeFloorStackChange,
  getCumulativeBaseHeightsByFloorId,
  getStrictStoreyHeight,
  storeyCeilingHeight,
  getMaxLineWallHeightOnFloor,
  calculateSharedGroundElementArea,
  withEffectiveStoreyHeights,
  deriveZoneProperties,
  clipToConvex,
} from '../zoneDerivation';
import polygonClipping, { type MultiPolygon, type Pair, type Polygon } from 'polygon-clipping';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LINE_WALL_TYPES = [
  'BuildingElementOpaque',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
] as const satisfies ReadonlyArray<Element['type']>;

describe('calculateDerivedHeight wall filtering', () => {
  it('excludes line-hosted external doors', () => {
    const elements = [
      {
        id: 'wall-with-door',
        name: 'Wall with door',
        type: 'BuildingElementOpaque',
        zoneId: 'zone-door-filter',
        height: 2.85,
        width: 4.67,
        pitch: 90,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4.67, y: 0, z: 0 }],
        parent_element: null,
      },
      {
        id: 'external-door',
        name: 'External door',
        type: 'BuildingElementOpaque',
        zoneId: 'zone-door-filter',
        height: 2,
        width: 1,
        pitch: 90,
        is_external_door: true,
        coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
        parent_element: 'Wall with door',
      },
    ] as unknown as Element[];

    expect(calculateDerivedHeight('zone-door-filter', elements, [])).toBe(2.85);
  });

  it.each(LINE_WALL_TYPES)('excludes non-vertical two-point %s elements', (type) => {
    const elements = [
      {
        id: 'vertical-wall',
        name: 'Vertical wall',
        type: 'BuildingElementOpaque',
        zoneId: 'zone-pitch-filter',
        height: 2.85,
        width: 4,
        pitch: 90,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
        parent_element: null,
      },
      {
        id: `pitched-${type}`,
        name: `Pitched ${type}`,
        type,
        zoneId: 'zone-pitch-filter',
        height: 2,
        width: 4,
        pitch: 30,
        coordinates: [{ x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }],
        parent_element: null,
      },
    ] as unknown as Element[];

    expect(calculateDerivedHeight('zone-pitch-filter', elements, [])).toBe(2.85);
  });
});

describe('calculateSharedGroundElementArea', () => {
  it('sums every split Ground Elements row for HEM total_area', () => {
    const grounds = [
      {
        id: 'ground-north',
        name: 'Ground north',
        type: 'BuildingElementGround',
        area: 59.41,
        coordinates: [{ x: 0, y: 0, z: 0 }],
      },
      {
        id: 'ground-south',
        name: 'Ground south',
        type: 'BuildingElementGround',
        area: 21.24,
        coordinates: [{ x: 0, y: 0, z: 2.5 }],
      },
    ] as unknown as Element[];

    expect(calculateSharedGroundElementArea(grounds)).toBe(80.65);
  });
});

describe('getMaxLineWallHeightOnFloor wall filtering', () => {
  it('uses only vertical fabric lines, excluding slopes, windows, and external doors', () => {
    const elements = [
      {
        id: 'vertical-wall',
        name: 'Vertical wall',
        type: 'BuildingElementOpaque',
        height: 2.85,
        width: 4,
        pitch: 90,
        is_external_door: false,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
        parent_element: null,
      },
      {
        id: 'pitched-wall',
        name: 'Pitched wall',
        type: 'BuildingElementOpaque',
        height: 8,
        width: 4,
        pitch: 30,
        coordinates: [{ x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }],
        parent_element: null,
      },
      {
        id: 'external-door',
        name: 'External door',
        type: 'BuildingElementOpaque',
        height: 4,
        width: 1,
        pitch: 90,
        is_external_door: true,
        coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
        parent_element: 'Vertical wall',
      },
      {
        id: 'window',
        name: 'Window',
        type: 'BuildingElementTransparent',
        height: 6,
        width: 2,
        pitch: 90,
        coordinates: [{ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
        parent_element: 'Vertical wall',
      },
    ] as unknown as Element[];

    expect(getMaxLineWallHeightOnFloor(0, elements)).toBe(2.85);
  });
});

describe('getStrictStoreyHeight source resolution', () => {
  it('does not inherit a height from another floor or a stored fallback', () => {
    const lowerFloor = { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false };
    const upperFloor = { id: 'floor-1', name: 'First', zIndex: 1, height: 2.4, isRoofSpace: false };
    const lowerWall = {
      id: 'lower-wall',
      name: 'Lower wall',
      type: 'BuildingElementOpaque',
      height: 2.4,
      width: 4,
      pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      parent_element: null,
    } as unknown as Element;

    expect(getStrictStoreyHeight(upperFloor, [lowerWall])).toBe(0);
    expect(getStrictStoreyHeight({ ...upperFloor, height: 3.1 }, [])).toBe(0);
    expect(getStrictStoreyHeight({ ...upperFloor, height: 3.1, heightUserOverride: true }, [])).toBe(3.1);
    expect(getStrictStoreyHeight(lowerFloor, [lowerWall])).toBe(2.4);
  });

  it('a top storey with walls at two heights takes the height most of their length stands at, as its ceiling height does', () => {
    const floor = { id: 'floor-0', name: 'Ground', zIndex: 0, height: 0, isRoofSpace: false };
    const at = (name: string, a: [number, number], b: [number, number], height: number) => ({
      id: name, name, type: 'BuildingElementOpaque', height, pitch: 90, parent_element: null,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    }) as unknown as Element;
    const walls = [at('Front', [0, 0], [8, 0], 2.4), at('East', [8, 0], [8, 5], 3), at('Rear', [8, 5], [0, 5], 2.4), at('West', [0, 5], [0, 0], 3)];
    expect(getStrictStoreyHeight(floor, walls)).toBe(2.4);
    expect(storeyCeilingHeight(0, [floor], walls)).toBe(2.4);
  });

  it('a file saved before override markers with its zone height from the tallest wall opens with that height derived, not typed', () => {
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 3, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    const at = (name: string, a: [number, number], b: [number, number], height: number) => ({
      name, type: 'BuildingElementOpaque', zoneId, height, width: Math.hypot(b[0] - a[0], b[1] - a[1]), pitch: 90, base_height: 0, parent_element: null,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    });
    store.getState().addElements([at('Front', [0, 0], [8, 0], 2.4), at('East', [8, 0], [8, 5], 3), at('Rear', [8, 5], [0, 5], 2.4), at('West', [0, 5], [0, 0], 3)] as never);
    // As a Vulcan before override markers saved it: no file version rows, and the zone height its tallest wall gave.
    const csv = store.getState().generateCSV()
      .replace(/^(VulcanCsvVersion|ProvenanceMarkers|VulcanWriter),.*\r?\n/gm, '')
      .replace(/^(Zone 1,Zone,)[^,]*,([^,]*),[^,]*,/m, (_m, head: string, area: string) => `${head}120,${area},3,`);
    expect(csv).toMatch(/^Zone 1,Zone,120,[^,]*,3,/m);
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(csv);
    const zone = opened.getState().zones[0]!;
    expect(zone._heightUserOverride).not.toBe(true);
    expect(zone.height).toBe(2.4);
  });

  it('keeps an upper base unresolved when an intervening floor has no strict height', () => {
    const modelFloors = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false },
      { id: 'floor-1', name: 'First', zIndex: 1, height: 3.1, isRoofSpace: false },
      { id: 'floor-2', name: 'Second', zIndex: 2, height: 2.4, isRoofSpace: false },
    ];
    const lowerWall = {
      id: 'lower-wall',
      name: 'Lower wall',
      type: 'BuildingElementOpaque',
      height: 2.4,
      width: 4,
      pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      parent_element: null,
    } as unknown as Element;

    const bases = getCumulativeBaseHeightsByFloorId(modelFloors, [lowerWall]);

    expect(bases.get('floor-0')).toBe(0);
    expect(bases.get('floor-1')).toBe(2.4);
    expect(bases.get('floor-2')).toBeNull();
  });

  it('uses an explicit floor base without changing the storey height below it', () => {
    const modelFloors = [
      {
        id: 'floor-0',
        name: 'Ground',
        zIndex: 0,
        height: 2.4,
        baseHeight: 0.3,
        baseHeightUserOverride: true,
        isRoofSpace: false,
      },
      { id: 'floor-1', name: 'First', zIndex: 1, height: 2.4, isRoofSpace: false },
    ];
    const lowerWall = {
      id: 'lower-wall',
      name: 'Lower wall',
      type: 'BuildingElementOpaque',
      height: 2.4,
      width: 4,
      pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      parent_element: null,
    } as unknown as Element;

    const bases = getCumulativeBaseHeightsByFloorId(modelFloors, [lowerWall]);

    expect(bases.get('floor-0')).toBe(0.3);
    expect(bases.get('floor-1')).toBe(2.7);
  });

  it('prefills existing floor bases from consistent authored vertical wall bases', () => {
    const modelFloors = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false },
      { id: 'floor-1', name: 'First', zIndex: 1, height: 2.4, isRoofSpace: false },
    ];
    const elements = [
      {
        id: 'lower-wall',
        name: 'Lower wall',
        type: 'BuildingElementOpaque',
        height: 2.4,
        width: 4,
        pitch: 90,
        base_height: 0.3,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
        parent_element: null,
      },
      {
        id: 'upper-wall',
        name: 'Upper wall',
        type: 'BuildingElementOpaque',
        height: 2.4,
        width: 4,
        pitch: 90,
        base_height: 2.7,
        coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }],
        parent_element: null,
      },
    ] as unknown as Element[];

    const bases = getCumulativeBaseHeightsByFloorId(modelFloors, elements);

    expect(bases.get('floor-0')).toBe(0.3);
    expect(bases.get('floor-1')).toBe(2.7);
  });

  it('prefills from adjacent-wall viewer bases but excludes windows, slopes, and doors', () => {
    const modelFloors = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false },
    ];
    const elements = [
      {
        id: 'party-wall',
        name: 'Party wall',
        type: 'BuildingElementPartyWall',
        height: 2.4,
        width: 4,
        pitch: 90,
        _base_height: 0.4,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      },
      {
        id: 'window',
        name: 'Window',
        type: 'BuildingElementTransparent',
        height: 2.4,
        width: 2,
        pitch: 90,
        base_height: 0.8,
        coordinates: [{ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }],
      },
      {
        id: 'sloped-wall',
        name: 'Sloped wall',
        type: 'BuildingElementOpaque',
        height: 2.4,
        width: 4,
        pitch: 30,
        base_height: 1.2,
        coordinates: [{ x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }],
      },
      {
        id: 'external-door',
        name: 'External door',
        type: 'BuildingElementOpaque',
        height: 2.4,
        width: 1,
        pitch: 90,
        is_external_door: true,
        base_height: 1.6,
        coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
      },
    ] as unknown as Element[];

    const bases = getCumulativeBaseHeightsByFloorId(modelFloors, elements);

    expect(bases.get('floor-0')).toBe(0.4);
  });

  it('cascades an explicit base edit onto authored ground-floor elevations', () => {
    const oldFloors = [
      { id: 'floor-0', name: 'Ground', zIndex: 0, height: 2.4, isRoofSpace: false },
    ];
    const newFloors = [
      {
        id: 'floor-0',
        name: 'Ground',
        zIndex: 0,
        height: 2.4,
        baseHeight: 0.3,
        baseHeightUserOverride: true,
        isRoofSpace: false,
      },
    ];
    const wall = {
      id: 'wall-0',
      name: 'Ground wall',
      type: 'BuildingElementOpaque',
      height: 2.4,
      width: 4,
      pitch: 90,
      base_height: 0,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      parent_element: null,
    } as unknown as Element;

    expect(calculateBaseHeightPatchForFloorStackChange(wall, withEffectiveStoreyHeights(oldFloors, [wall]), withEffectiveStoreyHeights(newFloors, [wall]))).toEqual({
      base_height: 0.3,
    });
  });
});

describe('storey base changes carry metre-z elements', () => {
  it('raising storey 0 lifts storey-1 ducts, a riser top and a terminal with their unit, leaves storey 0 alone, in one undo step', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const { addFloor, addElements } = store.getState();
      const f0 = addFloor('Ground', 2.5, false, 0);
      const f1 = addFloor('First', 2.5, false, 1);
      store.getState().updateFloor(f0, { heightUserOverride: true });
      const ids = addElements([
        { type: 'MechanicalVentilation', name: 'MV', vent_type: 'MVHR', floorId: f1, coordinates: [{ x: 0, y: 0, z: 1 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'Up', duct_type: 'supply', parent_element: 'MV', length: 3, floorId: f1,
          coordinates: [{ x: 0, y: 0, z: 2.5 }, { x: 3, y: 0, z: 2.5 }] },
        { type: 'MechanicalVentilationTerminal', name: 'T', terminal_type: 'intake', parent_element: 'MV', host_element: null,
          orientation360: 0, pitch: 90, floorId: f1, coordinates: [{ x: 5, y: 0, z: 4.9 }] },
        { type: 'MechanicalVentilationDuctwork', name: 'Down', duct_type: 'extract', parent_element: 'MV', length: 2, floorId: f0,
          coordinates: [{ x: 0, y: 1, z: 0 }, { x: 2, y: 1, z: 0 }] },
        // A riser on the first floor's membership from the ground slab up to the first floor.
        { type: 'MechanicalVentilationDuctwork', name: 'Riser', duct_type: 'extract', parent_element: 'MV', length: 2.5, floorId: f1,
          coordinates: [{ x: 2, y: 1, z: 0 }, { x: 2, y: 1, z: 2.5 }] },
      ] as never);
      vi.runAllTimers();
      const historyBefore = store.getState().historyIndex;
      store.getState().updateFloor(f0, { height: 2.8 });
      vi.runAllTimers();
      const byName = (name: string) => Object.values(store.getState().elementsById).find((el) => el.name === name)!;
      expect(byName('Up').coordinates.map((p) => p.z)).toEqual([2.8, 2.8]);
      expect(byName('T').coordinates[0]!.z).toBe(5.2);
      expect(byName('Down').coordinates.map((p) => p.z)).toEqual([0, 0]);
      expect(byName('Riser').coordinates.map((p) => p.z)).toEqual([0, 2.8]);
      expect((byName('Riser') as { length?: number }).length).toBe(2.8);
      expect((byName('Up') as { length?: number }).length).toBe(3);
      // Still connected to the unit, now at the first floor's new base.
      const state = store.getState();
      const effective = withEffectiveStoreyHeights(state.floors, Object.values(state.elementsById));
      expect(networkPoint3(byName('MV'), effective)!.z).toBe(2.8);
      expect(store.getState().historyIndex).toBe(historyBefore + 1);
      expect(ids).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('storey base changes: each source and each storey rule', () => {
  const setup = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { addFloor, addZone, addElements } = store.getState();
    const f0 = addFloor('Ground', 2.5, false, 0);
    const f1 = addFloor('First', 2.5, false, 1);
    addZone({ name: 'Zone', floorArea: 20, height: 5, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    const wall = (name: string, z: number, floorId: string, height = 2.5) => ({ type: 'BuildingElementOpaque', name, zoneId, height, width: 10,
      area: 25, pitch: 90, floorId, parent_element: null, coordinates: [{ x: -5, y: -5 + z, z }, { x: 5, y: -5 + z, z }] });
    addElements([
      wall('W0', 0, f0), wall('W1', 1, f1),
      { type: 'MechanicalVentilation', name: 'MV', vent_type: 'MVHR', floorId: f1, coordinates: [{ x: 0, y: 0, z: 1 }] },
      // Ground membership, up to the unit upstairs: its ceiling end belongs to the first floor.
      { type: 'MechanicalVentilationDuctwork', name: 'RiserG', duct_type: 'supply', parent_element: 'MV', length: 2.5, floorId: f0,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2.5 }] },
      { type: 'MechanicalVentilationDuctwork', name: 'Up', duct_type: 'supply', parent_element: 'MV', length: 3, floorId: f1,
        coordinates: [{ x: 0, y: 0, z: 2.5 }, { x: 3, y: 0, z: 2.5 }] },
      // No floor recorded: the first floor by its z band.
      { type: 'ThermalBridgePoint', name: 'TBP', zoneId, heat_transfer_coeff: 0.1, coordinates: [{ x: 1, y: 1, z: 3.5 }] },
    ] as never);
    vi.runAllTimers();
    return { store, f0, wall };
  };
  const zs = (store: ReturnType<typeof setup>['store'], name: string) =>
    Object.values(store.getState().elementsById).find((el) => el.name === name)!.coordinates.map((p) => p.z);

  it('a storey height edit carries a ground-membership riser top and a floorless TB point with the first floor', () => {
    vi.useFakeTimers();
    try {
      const { store, f0 } = setup();
      store.getState().updateFloor(f0, { height: 3.0, heightUserOverride: true });
      vi.runAllTimers();
      expect(zs(store, 'RiserG')).toEqual([0, 3]);
      expect(zs(store, 'Up')).toEqual([3, 3]);
      expect(zs(store, 'TBP')).toEqual([4]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a taller wall and a ground base override cascade too', () => {
    vi.useFakeTimers();
    try {
      const { store, f0 } = setup();
      const w0 = Object.values(store.getState().elementsById).find((el) => el.name === 'W0')!;
      store.getState().updateElement(w0.id, { height: 3.0 } as never);
      vi.runAllTimers();
      expect(zs(store, 'Up')).toEqual([3, 3]);
      store.getState().updateFloor(f0, { baseHeight: 0.5, baseHeightUserOverride: true });
      vi.runAllTimers();
      expect(zs(store, 'RiserG')).toEqual([0.5, 3.5]);
      expect(zs(store, 'Up')).toEqual([3.5, 3.5]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shifts elements added in the same batch as the change, or on load', () => {
    vi.useFakeTimers();
    try {
      const { store, f0, wall } = setup();
      store.getState().addElements([
        wall('W0b', 0, f0, 3.0),
        { type: 'MechanicalVentilationDuctwork', name: 'New', duct_type: 'supply', parent_element: 'MV', length: 3,
          floorId: store.getState().floors[1]!.id, coordinates: [{ x: 0, y: 0, z: 3 }, { x: 0, y: 3, z: 3 }] },
      ] as never);
      vi.runAllTimers();
      expect(zs(store, 'New')).toEqual([3, 3]);
      expect(zs(store, 'Up')).toEqual([3, 3]);
      const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
      const reloaded = createGeometryStore({ defaultDefaultsPath: null });
      reloaded.getState().loadFromCSV(csv);
      vi.runAllTimers();
      for (const name of ['New', 'Up', 'RiserG', 'TBP']) expect(zs(reloaded, name)).toEqual(zs(store, name));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a storey that first stands on walls in the change', () => {
  it('stays where its new walls stand, so what was on it keeps its place', () => {
    // A room in the roof drawn on open: the storey had no walls and stood on the tallest wall below
    // (3.23 m); its new knee and gable walls stand there too, while the storey below now takes its
    // height from the walls under the room (2.51 m). A panel on the storey stays at 3.23 m.
    const oldFloors = [
      { id: 'f0', name: '0', zIndex: 0, height: 3.08, isRoofSpace: false, wallBase: 0.15 },
      { id: 'f1', name: '1', zIndex: 1, height: 3.08, isRoofSpace: true, wallBase: undefined },
    ];
    const newFloors = [
      { ...oldFloors[0]!, height: 2.51 },
      { ...oldFloors[1]!, wallBase: 3.23 },
    ];
    const panel = { id: 'pv', name: 'PV 1', type: 'OnSiteGeneration', base_height: 3.23,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 3, z: 1 }] } as unknown as Element;
    expect(cascadeFloorStackChange(oldFloors, newFloors, [panel], new Set([1]))).toEqual([]);
    // Walls moved onto the storey (not new in the change) carry it with the stack below, and what is on it.
    expect(cascadeFloorStackChange(oldFloors, newFloors, [panel])).toEqual([{ elementId: 'pv', patch: { base_height: 2.66 } }]);
  });

  it('stays where its new walls stand when they stand off where the storey stood, so what was on it keeps its place', () => {
    // A room in the roof beside an extension 2 cm taller than its eaves: the storey stood on the
    // extension's walls (3.23 m), and its new knee walls stand on the eaves (3.21 m). A roof plane the
    // same change drew on the storey stays where the draw put it.
    const oldFloors = [
      { id: 'f0', name: '0', zIndex: 0, height: 3.08, isRoofSpace: false, wallBase: 0.15 },
      { id: 'f1', name: '1', zIndex: 1, height: 3.08, isRoofSpace: true, wallBase: undefined },
    ];
    const newFloors = [{ ...oldFloors[0]!, height: 3.06 }, { ...oldFloors[1]!, wallBase: 3.21 }];
    const plane = { id: 'roof', name: 'Roof 1', type: 'BuildingElementOpaque', pitch: 30, base_height: 3.22,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 3, z: 1 }] } as unknown as Element;
    expect(cascadeFloorStackChange(oldFloors, newFloors, [plane], new Set([1]))).toEqual([]);
  });

  it('moves what is on a storey above it with the move its new walls make', () => {
    // The first walls on storey 1 stand at 2.5 m, not on the 3.0 m walls below: the roof space above
    // it, with no walls of its own, comes down with them, and its roof plane goes from 5.4 m to 4.9 m.
    const oldFloors = [
      { id: 'f0', name: '0', zIndex: 0, height: 3, isRoofSpace: false, wallBase: 0 },
      { id: 'f1', name: '1', zIndex: 1, height: 2.4, isRoofSpace: false, wallBase: undefined },
      { id: 'f2', name: '2', zIndex: 2, height: 2.3, isRoofSpace: true, wallBase: undefined },
    ];
    const newFloors = [oldFloors[0]!, { ...oldFloors[1]!, wallBase: 2.5 }, oldFloors[2]!];
    const plane = { id: 'roof', name: 'Roof 1', type: 'BuildingElementOpaque', pitch: 30, base_height: 5.4,
      coordinates: [{ x: 0, y: 0, z: 2 }, { x: 4, y: 0, z: 2 }, { x: 4, y: 3, z: 2 }] } as unknown as Element;
    expect(cascadeFloorStackChange(oldFloors, newFloors, [plane], new Set([1]))).toEqual([{ elementId: 'roof', patch: { base_height: 4.9 } }]);
  });

  it('in the editor: the first walls drawn on an upper storey, off the stack, move nothing already on it', () => {
    // A split-level house: the front half's walls 2.5 m, the rear half's 3.0 m. The storey above has
    // no walls yet and stands on the tallest, at 3.0 m, with a panel the assessor set there. The first
    // walls drawn on it stand over the front half at 3.0 m, as typed, 0.5 m above the walls under them.
    // The storey below now takes its height from the walls under them (2.5 m), but the panel stays at
    // 3.0 m: the assessor put it there, and nothing they drew asks to move it. (Before the fix it
    // went down to 2.5 m with that height.)
    setFabricPresetRules(fakeFabricPresetRules);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addFloor('0', 0, false, 0);
    store.getState().addFloor('1', 0, false, 1);
    const line = (name: string, a: [number, number], b: [number, number], z: number, height: number, base: number) => ({
      name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, area: 1, pitch: 90, orientation360: 0, base_height: base,
    });
    store.getState().addElements([
      line('Front', [0, 0], [6, 0], 0, 2.5, 0), line('Front E', [6, 0], [6, 5], 0, 2.5, 0), line('Front W', [0, 5], [0, 0], 0, 2.5, 0),
      line('Rear E', [6, 5], [6, 10], 0, 3, 0), line('Rear', [6, 10], [0, 10], 0, 3, 0), line('Rear W', [0, 10], [0, 5], 0, 3, 0),
      { name: 'PV 1', type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', zoneId, parent_element: null,
        coordinates: [{ x: 1, y: 1, z: 1 }, { x: 5, y: 1, z: 1 }, { x: 5, y: 4, z: 1 }, { x: 1, y: 4, z: 1 }], width: 4, height: 3, pitch: 30, orientation360: 180, base_height: 3 },
    ] as never);
    const at = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name) as unknown as { base_height: number; height: number };
    store.getState().addElements([
      line('Upper E', [6, 0], [6, 5], 1, 2.4, 3), line('Upper N', [6, 5], [0, 5], 1, 2.4, 3), line('Upper W', [0, 5], [0, 0], 1, 2.4, 3), line('Upper S', [0, 0], [6, 0], 1, 2.4, 3),
    ] as never);
    expect(at('PV 1').base_height).toBe(3);
    expect(['Upper E', 'Upper N'].map((name) => at(name).base_height)).toEqual([3, 3]);
    expect(['Front', 'Rear'].map((name) => at(name).height)).toEqual([2.5, 3]);
    setFabricPresetRules(null);
  });
});

describe('calculateDerivedHeight area weighting', () => {
  const square = (id: string, side: number, z: number) => ({
    id, name: id, type: 'BuildingElementGround', zoneId: 'z',
    coordinates: [{ x: 0, y: 0, z }, { x: side, y: 0, z }, { x: side, y: side, z }, { x: 0, y: side, z }],
  }) as unknown as Element;
  const deck = (id: string, width: number, depth: number, z: number) => ({
    id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 180,
    coordinates: [{ x: 0, y: 0, z }, { x: width, y: 0, z }, { x: width, y: depth, z }, { x: 0, y: depth, z }],
  }) as unknown as Element;
  const wall = (id: string, height: number, z: number) => ({
    id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, height, width: 4,
    coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }],
  }) as unknown as Element;

  it('weights each storey by its treated floor area', () => {
    const elements = [square('g', 10, 0), deck('f', 10, 5, 1), wall('w0', 3, 0), wall('w1', 2.4, 1)];
    expect(calculateDerivedHeight('z', elements, [])).toBe(2.8);
  });

  it('ignores a level with walls but no treated floor', () => {
    const elements = [square('g', 10, 0), deck('f', 10, 5, 1), wall('w0', 3, 0), wall('w1', 2.4, 1), wall('gable', 1, 2)];
    expect(calculateDerivedHeight('z', elements, [])).toBe(2.8);
  });

  it('does not count overlapping floors twice in the weight', () => {
    const elements = [square('g', 10, 0), deck('f', 10, 10, 1), deck('f2', 10, 10, 1), wall('w0', 3, 0), wall('w1', 2.4, 1)];
    expect(calculateDerivedHeight('z', elements, [])).toBe(2.7);
  });

  it('does not read the old mean height in an older saved file as a typed height', () => {
    const csv = [
      'Zone,,,,,,,,,,,,,',
      'Name,Type,volume,floor_area,height,simplified thermal bridging',
      'Z,Zone,92.5,50,1.85,FALSE',
      '',
      'Exposed Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json',
      'W0,Z,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,0,0|4,0,0",',
      'Gable,Z,BuildingElementOpaque,4.8,90,4,1.2,0,2.5,FALSE,FALSE,,"0,0,1|4,0,1",',
      '',
      'Ground Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json',
      'Ground Floor,Z,BuildingElementGround,50,5,10,30,Slab_no_edge_insulation,,,0,,"0,0,0|5,0,0|5,10,0|0,10,0",',
    ].join('\n');
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const zone = store.getState().zones.find((candidate) => !candidate.isPlaceholder)!;
    expect(zone._heightUserOverride).toBeFalsy();
    expect(zone.height).toBe(2.5);
    expect(zone.volume).toBe(125);
  });

  it('falls back to the storey mean when no treated floor is modelled', () => {
    expect(calculateDerivedHeight('z', [wall('w0', 3, 0), wall('w1', 2.4, 1)], [])).toBe(2.7);
  });

  it('uses the storey height, so a short floating wall does not lower it', () => {
    const elements = [square('g', 10, 0), wall('w0', 2.4, 0), wall('upstand', 0.3, 0)];
    expect(calculateDerivedHeight('z', elements, [])).toBe(2.4);
  });

  it('uses a storey height typed in the floor picker', () => {
    const elements = [square('g', 10, 0), wall('w0', 2.4, 0)];
    const floors = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 2.6, heightUserOverride: true }] as Floor[];
    expect(calculateDerivedHeight('z', elements, floors)).toBe(2.6);
  });

  it('updates the zone height when a storey height is typed', () => {
    const csv = [
      'Zone,,,,,,,,,,,,,',
      'Name,Type,volume,floor_area,height,simplified thermal bridging',
      'Z,Zone,125,50,2.5,FALSE',
      '',
      'Exposed Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json',
      'W0,Z,BuildingElementOpaque,10,90,4,2.5,0,0,FALSE,FALSE,,"0,0,0|4,0,0",',
      '',
      'Ground Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json',
      'Ground Floor,Z,BuildingElementGround,50,5,10,30,Slab_no_edge_insulation,,,0,,"0,0,0|5,0,0|5,10,0|0,10,0",',
    ].join('\n');
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const ground = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(ground.id, { height: 2.8, heightUserOverride: true });
    const zone = store.getState().zones.find((candidate) => !candidate.isPlaceholder)!;
    expect(zone.height).toBe(2.8);
    expect(zone.volume).toBe(140);
  });

  it('suggests the ventilation zone height from heated storey heights', () => {
    // A 0.3 m upstand does not lower the ground storey; the loft gable level has no treated floor.
    const elements = [square('g', 10, 0), deck('f', 10, 5, 1), wall('w0', 2.4, 0), wall('upstand', 0.3, 0),
      wall('w1', 2.5, 1), wall('gable', 1, 2)];
    expect(calculateSuggestedVentilationHeight(elements, [])).toBe(4.9);
    const floors = [{ id: 'f1', name: 'First', zIndex: 1, height: 2.8, heightUserOverride: true, isRoofSpace: false }] as Floor[];
    expect(calculateSuggestedVentilationHeight(elements, floors)).toBe(5.2);
  });

  it('counts a storey between heated storeys even when its floor is not drawn', () => {
    const elements = [square('g', 10, 0), deck('f2', 10, 5, 2), wall('w0', 2.4, 0), wall('w1', 2.5, 1), wall('w2', 2.3, 2)];
    expect(calculateSuggestedVentilationHeight(elements, [])).toBe(7.2);
  });

  it('counts a storey height typed for a heated level without line walls', () => {
    const elements = [square('g', 10, 0), deck('f1', 10, 5, 1), wall('w0', 2.4, 0)];
    const floors = [{ id: 'f1', name: 'Roof room', zIndex: 1, height: 2.2, heightUserOverride: true, isRoofSpace: false }] as Floor[];
    expect(calculateSuggestedVentilationHeight(elements, floors)).toBe(4.6);
  });

  it('reads a saved ventilation zone height from the earlier suggestion as derived', () => {
    const csv = (ventHeight: number) => [
      'Metadata,,,,,,,,,,,,,',
      `AirPermeability_ventilation_zone_height,${ventHeight},,,,,,,,,,,,,`,
      '',
      'Zone,,,,,,,,,,,,,',
      'Name,Type,volume,floor_area,height,simplified thermal bridging',
      'Z,Zone,120,50,2.4,FALSE',
      '',
      'Exposed Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json',
      'W0,Z,BuildingElementOpaque,9.6,90,4,2.4,0,0,FALSE,FALSE,,"0,0,0|4,0,0",',
      'Upstand,Z,BuildingElementOpaque,1.2,90,4,0.3,0,2.1,FALSE,FALSE,,"0,5,0|4,5,0",',
      '',
      'Ground Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json',
      'Ground Floor,Z,BuildingElementGround,50,5,10,30,Slab_no_edge_insulation,,,0,,"0,0,0|5,0,0|5,10,0|0,10,0",',
    ].join('\n');
    const load = (ventHeight: number) => {
      const store = createGeometryStore();
      store.getState().loadFromCSV(csv(ventHeight));
      return store.getState().complianceSettings.AirPermeability_ventilation_zone_height;
    };
    expect(load(1.35)).toBeUndefined(); // earlier suggestion: (2.4 + 0.3) / 2
    expect(load(2.4)).toBeUndefined(); // current suggestion
    expect(load(3)).toBe(3); // typed
  });
});

/**
 * The audit's house (8 x 6 m, two storeys at 2.65 m) with a single-storey extension (4 x 3 m) on
 * its north side, drawn as one L-shaped ground floor and the house's first floor. The house's
 * west wall runs flush along the extension as one 9 m wall at the extension's height.
 */
describe('a storey whose parts stand at different heights', () => {
  type P = [number, number];
  let n = 0;
  const wall = (z: number, a: P, b: P, height: number): Element => ({
    id: `w${n++}`, name: `w${n}`, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, height,
    width: Math.hypot(b[0] - a[0], b[1] - a[1]),
    coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
  } as Element);
  const polygon = (type: Element['type'], z: number, pts: P[]): Element => ({
    id: `p${n++}`, name: `p${n}`, zoneId: 'z', type, pitch: 180,
    coordinates: pts.map(([x, y]) => ({ x, y, z })),
  } as Element);
  const ring = (z: number, pts: P[], heights: number[]) =>
    pts.map((p, i) => wall(z, p, pts[(i + 1) % pts.length]!, heights[i]!));
  const floors: Floor[] = [0, 1].map((zIndex) => ({ id: `f${zIndex}`, name: `F${zIndex}`, zIndex, height: 0, isRoofSpace: false }));
  const house: P[] = [[0, 0], [8, 0], [8, 6], [0, 6]];
  const outline: P[] = [[0, 0], [8, 0], [8, 6], [4, 6], [4, 9], [0, 9]];
  const model = (extensionHeight: number) => [
    ...ring(0, outline, [2.65, 2.65, 2.65, extensionHeight, extensionHeight, extensionHeight]),
    ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
    polygon('BuildingElementGround', 0, outline),
    polygon('BuildingElementAdjacentConditionedSpace', 1, house),
  ];
  const volume = (elements: Element[]) => {
    const height = calculateDerivedHeight('z', elements, floors);
    return Math.round(108 * height * 100) / 100;
  };

  it('puts the first floor on the walls that carry it, not a vaulted extension wall', () => {
    // Before: 3.2 m, the extension's walls.
    const elements = model(3.2);
    expect(getStrictStoreyHeight(floors[0]!, elements)).toBe(2.65);
    expect(getCumulativeBaseHeightsByFloorId(floors, elements).get('f1')).toBe(2.65);
  });

  it('takes the extension at its own height in the volume', () => {
    // By hand 48 x 2.65 x 2 + 12 x 3.2 = 292.8 m³ (before: 319.68 m³); the zone height rounds to
    // 2.71 m, so the volume is 108 x 2.71.
    expect(volume(model(3.2))).toBe(292.68);
    // A lower extension: by hand 48 x 5.3 + 12 x 2.4 = 283.2 m³ (before: 286.2 m³).
    expect(volume(model(2.4))).toBe(282.96);
  });

  it('leaves a storey of one height as it was', () => {
    expect(volume(model(2.65))).toBe(286.2);
  });

  it("does not take the house's wall on the line where the extension meets it", () => {
    // The extension's three walls (2.4 m) drawn against the house's north wall (2.65 m), each part
    // with its own floor. By hand 48 x 5.3 + 12 x 2.4 = 283.2 m³; with the house wall averaged in,
    // the extension stood at 2.47 m (284.04 m³).
    const extension: P[] = [[0, 6], [4, 6], [4, 9], [0, 9]];
    const elements = [
      ...ring(0, house, [2.65, 2.65, 2.65, 2.65]),
      wall(0, [4, 6], [4, 9], 2.4), wall(0, [4, 9], [0, 9], 2.4), wall(0, [0, 9], [0, 6], 2.4),
      ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
      polygon('BuildingElementGround', 0, house),
      polygon('BuildingElementGround', 0, extension),
      polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    ];
    expect(volume(elements)).toBe(282.96);
  });

  // Each part counts at its own walls' height: the zone height (area-weighted, rounded to 0.01 m)
  // gives the hand volume to within that rounding.
  const expectVolume = (elements: Element[], area: number, byHand: number) => {
    const height = calculateDerivedHeight('z', elements, floors);
    expect(Math.abs(area * height - byHand)).toBeLessThanOrEqual(area * 0.005);
  };
  const extension: P[] = [[0, 6], [4, 6], [4, 9], [0, 9]];
  const extensionWalls = (height: number) =>
    [wall(0, [4, 6], [4, 9], height), wall(0, [4, 9], [0, 9], height), wall(0, [0, 9], [0, 6], height)];
  const bungalow = (extensionHeight: number) => [
    ...ring(0, house, [2.4, 2.4, 2.4, 2.4]),
    ...extensionWalls(extensionHeight),
    polygon('BuildingElementGround', 0, house),
    polygon('BuildingElementGround', 0, extension),
  ];

  it('takes a lower extension beside a single-storey house at its own height', () => {
    // By hand 48 x 2.4 + 12 x 2.2 = 141.6 m³ (before: 60 x 2.4 = 144 m³).
    expectVolume(bungalow(2.2), 60, 141.6);
  });

  it('takes a vaulted extension beside a single-storey house at its own height, and the house at its own', () => {
    // By hand 48 x 2.4 + 12 x 3 = 151.2 m³ (before: 60 x 3 = 180 m³, the extension's walls).
    expectVolume(bungalow(3), 60, 151.2);
  });

  // A heated basement under the house, its south and west walls taken down to it (base -1.9, height 4.3, as Use leaves
  // them) and its other walls on the storey's base: the air down to the basement floor counts once, whether or not a
  // storey stands above.
  const onBasement = (z: number, a: P, b: P) => ({ ...wall(z, a, b, 4.3), base_height: -1.9 } as Element);
  const partBasement = (storeys: 1 | 2) => [
    onBasement(0, [0, 0], [8, 0]), { ...wall(0, [8, 0], [8, 6], 2.4), base_height: 0 } as Element,
    { ...wall(0, [8, 6], [4, 6], 2.4), base_height: 0 } as Element, onBasement(0, [0, 6], [0, 0]),
    ...extensionWalls(2.2).map((w) => ({ ...w, base_height: 0 } as Element)),
    { ...polygon('BuildingElementGround', 0, house), floor_type: 'Heated_basement', depth_basement_floor: 1.9 } as Element,
    polygon('BuildingElementGround', 0, extension),
    ...(storeys === 2 ? [...ring(1, house, [2.4, 2.4, 2.4, 2.4]), polygon('BuildingElementAdjacentConditionedSpace', 1, house)] : []),
  ];

  it('takes a part basement beside a single-storey extension at the depth to its floor, once', () => {
    // By hand 48 x (2.4 + 1.9) + 12 x 2.2 = 232.8 m³ (before: the 4.3 m walls weighted in, 215.6 m³).
    expectVolume(partBasement(1), 60, 232.8);
  });

  it('takes a part basement under a two-storey house at the depth to its floor, once', () => {
    // By hand 48 x (2.4 + 1.9) + 12 x 2.2 + 48 x 2.4 = 348 m³ (before: the depth left out, 256.8 m³).
    expectVolume(partBasement(2), 108, 348);
  });

  it.each([1, 4])('corrects the volume a CSV version %i file saved with the extension at the storey height, and says so on open', (version) => {
    const wallRow = (name: string, height: number, a: P, b: P) =>
      `${name},Z,BuildingElementOpaque,${height * Math.hypot(b[0] - a[0], b[1] - a[1])},90,${Math.hypot(b[0] - a[0], b[1] - a[1])},${height},${(Math.atan2(b[1] - a[1], a[0] - b[0]) * 180 / Math.PI + 360) % 360},0,FALSE,FALSE,,"${a[0]},${a[1]},0|${b[0]},${b[1]},0",`;
    const csv = (height: number, volume: number, typed = false) => [
      'Metadata,,', 'GlobalOrientationOffset,0,', `VulcanCsvVersion,${version}`, ...(typed ? ['_height_user_override,Z,TRUE'] : []), '',
      'Zone,,,,,,,,,,,,,',
      'Name,Type,volume,floor_area,height,simplified thermal bridging',
      `Z,Zone,${volume},60,${height},FALSE`,
      '',
      'Exposed Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json',
      wallRow('S', 2.4, [0, 0], [8, 0]), wallRow('E', 2.4, [8, 0], [8, 6]), wallRow('N', 2.4, [8, 6], [0, 6]), wallRow('W', 2.4, [0, 6], [0, 0]),
      wallRow('Ext E', 2.2, [4, 6], [4, 9]), wallRow('Ext N', 2.2, [4, 9], [0, 9]), wallRow('Ext W', 2.2, [0, 9], [0, 6]),
      '',
      'Ground Elements,,,,,,,,,,,,,',
      'Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,base_height,parent_element,coords,extra_json',
      'House,Z,BuildingElementGround,48,,,28,Slab_no_edge_insulation,,,0,,"0,0,0|8,0,0|8,6,0|0,6,0",',
      'Extension,Z,BuildingElementGround,12,,,10,Slab_no_edge_insulation,,,0,,"0,6,0|4,6,0|4,9,0|0,9,0",',
    ].join('\n');
    const store = createGeometryStore();
    const opened = store.getState().loadFromCSV(csv(2.4, 144));
    const zone = store.getState().zones.find((candidate) => !candidate.isPlaceholder)!;
    expect([zone.height, zone.volume, zone._heightUserOverride === true]).toEqual([2.36, 141.6, false]);
    expect(opened.notices.join('\n')).toContain('Z volume changed from 144 to 141.6, because its floor area and the mean height of its drawing give it.\nZ height changed from 2.4 to 2.36, because the floors and storey heights of its drawing give it.');
    // A height the user typed stays.
    if (version >= 3) {
      store.getState().loadFromCSV(csv(2.4, 144, true));
      expect(store.getState().zones.find((candidate) => !candidate.isPlaceholder)!.volume).toBe(144);
    }
  });

  it('takes each of two extensions that meet at its own height', () => {
    // A 3 x 3 m extension at 2.4 m beside a 5 x 3 m one at 3.2 m, both on the house's north wall.
    // By hand 48 x 5.3 + 9 x 2.4 + 15 x 3.2 = 324 m³ (before, the two as one part at their
    // walls' mean, 2.86 m: 322.8 m³).
    const elements = [
      ...ring(0, house, [2.65, 2.65, 2.65, 2.65]),
      wall(0, [0, 6], [0, 9], 2.4), wall(0, [0, 9], [3, 9], 2.4),
      wall(0, [3, 9], [8, 9], 3.2), wall(0, [8, 9], [8, 6], 3.2),
      ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
      polygon('BuildingElementGround', 0, house),
      polygon('BuildingElementGround', 0, [[0, 6], [3, 6], [3, 9], [0, 9]]),
      polygon('BuildingElementGround', 0, [[3, 6], [8, 6], [8, 9], [3, 9]]),
      polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    ];
    expectVolume(elements, 120, 324);
  });

  it('takes a bay at the height of its own walls', () => {
    // A 2 x 1 m box bay on the house's south wall with 2.2 m walls, under the first floor's
    // storey. By hand 48 x 5.3 + 2 x 2.2 = 258.8 m³ (before: 2 m² at 2.65 m, 259.7 m³).
    const bay = (el: Element, role: string) =>
      ({ ...el, extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'b', role } } }) as Element;
    const elements = [
      ...ring(0, house, [2.65, 2.65, 2.65, 2.65]),
      bay(wall(0, [3, 0], [3, -1], 2.2), 'left-wall'),
      bay(wall(0, [3, -1], [5, -1], 2.2), 'front-wall'),
      bay(wall(0, [5, -1], [5, 0], 2.2), 'right-wall'),
      bay(polygon('BuildingElementGround', 0, [[3, 0], [3, -1], [5, -1], [5, 0]]), 'floor'),
      ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
      polygon('BuildingElementGround', 0, house),
      polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    ];
    expectVolume(elements, 98, 258.8);
  });

  const tagged = (el: Element, tag: Record<string, unknown>) => ({ ...el, extra_json: { hemie_bundle: tag } }) as Element;
  const derive = (elements: Element[]) => deriveZoneProperties({ id: 'z', name: 'Z' } as never, elements, floors);

  it('counts the floor of a bay above the ground floor in the floor area and volume', () => {
    // A 2 x 1 m box bay on the south wall of each storey; the bundle draws a floor only on the
    // ground floor. By hand 98 + 2 = 100 m², and 48 x 5.3 + 2 x 2.65 + 2 x 2.4 = 264.5 m³
    // (before: 98 m² x 2.65 m = 259.7 m³, the upper bay left out).
    const bay = (id: string, z: number, height: number, floor: boolean) => {
      const tag = (role: string) => ({ kind: 'bay', bundle_id: id, role, ...(role === 'front-wall' ? { bundle_name: `Bay ${z}` } : {}) });
      return [
        tagged(wall(z, [3, 0], [3, -1], height), tag('left-wall')),
        tagged(wall(z, [3, -1], [5, -1], height), tag('front-wall')),
        tagged(wall(z, [5, -1], [5, 0], height), tag('right-wall')),
        ...(floor ? [tagged(polygon('BuildingElementGround', z, [[3, 0], [3, -1], [5, -1], [5, 0]]), tag('floor'))] : []),
      ];
    };
    const elements = [
      ...ring(0, house, [2.65, 2.65, 2.65, 2.65]),
      ...bay('b0', 0, 2.65, true),
      ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
      ...bay('b1', 1, 2.4, false),
      polygon('BuildingElementGround', 0, house),
      polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    ];
    const zone = derive(elements);
    expect(zone.floorArea).toBe(100);
    expect(zone._areaSource).toContain('Bay 1 floor (2 m²)');
    expectVolume(elements, 100, 264.5);
    // A floor drawn over the upper bay is the bay's floor, counted once.
    expect(derive([...elements, polygon('BuildingElementAdjacentConditionedSpace', 1, [[3, 0], [3, -1], [5, -1], [5, 0]])]).floorArea).toBe(100);
  });

  it('counts the floor of an upper bay with a side wall drawn the other way', () => {
    const tag = (role: string) => ({ kind: 'bay', bundle_id: 'b1', role });
    const elements = [
      ...ring(0, house, [2.65, 2.65, 2.65, 2.65]),
      ...ring(1, house, [2.65, 2.65, 2.65, 2.65]),
      tagged(wall(1, [3, 0], [3, -1], 2.65), tag('left-wall')),
      tagged(wall(1, [3, -1], [5, -1], 2.65), tag('front-wall')),
      // Flipped: it runs out from the host wall, as the left side does.
      tagged(wall(1, [5, 0], [5, -1], 2.65), tag('right-wall')),
      polygon('BuildingElementGround', 0, house),
      polygon('BuildingElementAdjacentConditionedSpace', 1, house),
    ];
    expect(derive(elements).floorArea).toBe(98);
  });

  it.each([
    // By hand 48 x 2.4 + 9 x 2.2 = 135 m³ (before: 57 x 2.4 = 136.8 m³).
    ['non-separated', 57, 135],
    // Out of the dwelling: neither its floor nor its walls count.
    ['separated', 48, 115.2],
  ])('takes a %s conservatory at the height of its own walls', (type, area, byHand) => {
    const tag = (role: string) => ({ kind: 'conservatory', bundle_id: 'c', role, conservatory_type: type });
    const elements = [
      ...ring(0, house, [2.4, 2.4, 2.4, 2.4]),
      tagged(wall(0, [5, 6], [5, 9], 2.2), tag('left-wall')),
      tagged(wall(0, [5, 9], [2, 9], 2.2), tag('front-wall')),
      tagged(wall(0, [2, 9], [2, 6], 2.2), tag('right-wall')),
      tagged(polygon('BuildingElementGround', 0, [[2, 6], [5, 6], [5, 9], [2, 9]]), tag('floor')),
      polygon('BuildingElementGround', 0, house),
    ];
    expect(derive(elements).floorArea).toBe(area);
    expectVolume(elements, area, byHand);
  });

  it('takes a lean-to conservatory at its walls\' mean height under the slope', () => {
    // Sides rise from 2.2 m at the front to 3 m at the house (saved at their 2.2 m eaves), so each
    // stands at 2.6 m: (3 x 2.6 x 2 + 3 x 2.2) / 9 = 2.467 m. By hand 48 x 2.4 + 9 x 2.467 = 137.4 m³
    // (at the eaves: 135 m³).
    const tag = (role: string) => ({ kind: 'conservatory', bundle_id: 'c', role, conservatory_type: 'non-separated' });
    const sloped = (el: Element, from: number, to: number) => ({
      ...el,
      extra_json: {
        ...el.extra_json,
        geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: from }, { t: 1, h: to }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] },
      },
    }) as Element;
    const elements = [
      ...ring(0, house, [2.4, 2.4, 2.4, 2.4]),
      sloped(tagged(wall(0, [5, 6], [5, 9], 2.2), tag('left-wall')), 3, 2.2),
      tagged(wall(0, [5, 9], [2, 9], 2.2), tag('front-wall')),
      sloped(tagged(wall(0, [2, 9], [2, 6], 2.2), tag('right-wall')), 2.2, 3),
      tagged(polygon('BuildingElementGround', 0, [[2, 6], [5, 6], [5, 9], [2, 9]]), tag('floor')),
      polygon('BuildingElementGround', 0, house),
    ];
    expectVolume(elements, 57, 137.4);
  });

  it('corrects the volume a saved model held with its conservatory at the storey height, and says so on open', () => {
    const csv = readFileSync(resolve(__dirname, '../../../../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv'), 'utf8');
    const store = createGeometryStore();
    const opened = store.getState().loadFromCSV(csv);
    expect(store.getState().zones.find((candidate) => !candidate.isPlaceholder)!.volume).toBe(217.05);
    expect(opened.notices.join('\n')).toContain('Zone 1 volume changed from 215.26 to 217.05, because its floor area and the mean height of its drawing give it.\nZone 1 height changed from 2.4 to 2.42, because the floors and storey heights of its drawing give it.');
    // A height the user typed stays.
    store.getState().loadFromCSV(csv.replace('VulcanCsvVersion,1,', 'VulcanCsvVersion,1,\n_height_user_override,Zone 1,TRUE'));
    expect(store.getState().zones.find((candidate) => !candidate.isPlaceholder)!.volume).toBe(215.26);
  });
});

describe('a wall with no stored base', () => {
  const floors = [
    { id: 'fb', name: 'Basement', zIndex: -1, height: 2.4, isRoofSpace: false },
    { id: 'f0', name: 'Ground', zIndex: 0, height: 2.5, isRoofSpace: false },
    { id: 'f1', name: 'First', zIndex: 1, height: 2.5, isRoofSpace: false },
  ] as Floor[];
  const wall = (z: number, base?: number, extra: Record<string, unknown> = {}) => ({
    id: `w${z}${base ?? ''}${extra.is_external_door ? 'd' : ''}`, name: `W${z}`, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90,
    height: z < 0 ? 2.4 : 2.5, width: 4, ...(base === undefined ? {} : { base_height: base }), ...extra,
    coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }],
  }) as unknown as Element;
  // The ground storey's walls give it a height, so the storeys over and under it resolve.
  const ground = wall(0, 0);
  const base = (el: Element | undefined) => (el as { base_height?: number } | undefined)?.base_height;

  it("stands at its storey's base, below ground too; its stored base wins", () => {
    const footOf = storeyWallFoot(floors, [ground, wall(1), wall(-1)]);
    expect(footOf(wall(1))).toBe(2.5);
    expect(footOf(wall(-1))).toBe(-2.4);
    expect(footOf(wall(1, 0.4))).toBe(0.4);
  });

  it('stands nowhere, not at 0, on a storey the stack cannot resolve or that is not in it', () => {
    // No wall and no typed height on the ground storey: nothing says where the first floor stands.
    const footOf = storeyWallFoot(floors, [wall(1)]);
    expect(footOf(wall(1))).toBeUndefined();
    expect(storeyWallFoot(floors, [ground])(wall(3))).toBeUndefined();
  });

  it('takes that base on open, a door too; one the stack cannot resolve stays blank, and is saved blank, not at 0', () => {
    const door = wall(1, undefined, { is_external_door: true });
    const [, up, down, upDoor] = placeWallsWithoutBase(floors, [ground, wall(1), wall(-1), door]);
    expect([base(up), base(down), base(upDoor)]).toEqual([2.5, -2.4, 2.5]);
    const [off] = placeWallsWithoutBase(floors, [wall(1)]);
    expect(base(off)).toBeUndefined();
    expect(exposedOpaqueCsvBaseHeight(off as never)).toBeUndefined();
  });
});

describe('clipToConvex', () => {
  const area = (m: MultiPolygon) => m.reduce((sum, poly) => sum + poly.reduce((a, ring, i) => {
    const s = Math.abs(ring.reduce((t, p, k) => { const q = ring[(k + 1) % ring.length]!; return t + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    return a + (i === 0 ? s : -s);
  }, 0), 0);
  // An L storey with a stair hole, and a convex footprint over part of it, at a bearing.
  const turned = (deg: number) => {
    const t = (deg * Math.PI) / 180;
    return ([x, y]: Pair): Pair => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
  };

  it.each([0, 23, 90])('gives the area polygon-clipping gives where it works (plan at %s°)', (deg) => {
    const turn = turned(deg);
    const storey: Polygon = [
      ([[0, 0], [8, 0], [8, 8], [5, 8], [5, 5], [0, 5]] as Pair[]).map(turn),
      ([[1, 1], [2, 1], [2, 2], [1, 2]] as Pair[]).map(turn),
    ];
    for (const hull of [[[0.5, 0.5], [6, 0.5], [7, 4], [1.5, 6]], [[3, -1], [9, -1], [9, 9], [3, 9]], [[-1, -1], [10, -1], [10, 10], [-1, 10]]] as Pair[][]) {
      const footprint = hull.map(turn);
      expect(area(clipToConvex(storey, footprint))).toBeCloseTo(area(polygonClipping.intersection(storey, [footprint])), 6);
    }
  });

  it('makes no floor of a sliver along the footprint\'s edge', () => {
    expect(clipToConvex([[[0, 0], [8, 0], [8, 5], [0, 5]]], [[8 - 1e-6, -1], [12, -1], [12, 6], [8 - 1e-6, 6]])).toEqual([]);
  });
});

describe('a zone whose walls are all deleted', () => {
  it('loses the area and volume its drawing gave, and keeps an area typed with no drawing', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      const f0 = store.getState().addFloor('Ground', 2.5, false, 0);
      store.getState().addZone({ name: 'Zone 1', floorArea: 0, height: 2.5 });
      const zoneId = store.getState().zones[0]!.id;
      const corners = [[0, 0], [10, 0], [10, 5], [0, 5]];
      store.getState().addElements(corners.map(([x, y], i) => {
        const [nx, ny] = corners[(i + 1) % 4]!;
        return { type: 'BuildingElementOpaque', name: `W${i}`, zoneId, floorId: f0, height: 2.5, pitch: 90, parent_element: null,
          width: Math.hypot(nx! - x!, ny! - y!), area: 2.5 * Math.hypot(nx! - x!, ny! - y!), coordinates: [{ x, y, z: 0 }, { x: nx, y: ny, z: 0 }] };
      }).concat([{ type: 'BuildingElementGround', name: 'Floor', zoneId, floorId: f0, pitch: 180, area: 50, parent_element: null,
        coordinates: corners.map(([x, y]) => ({ x, y, z: 0 })) } as never]) as never);
      vi.runAllTimers();
      expect(store.getState().zones[0]!.floorArea).toBe(50);
      store.getState().removeElements(Object.keys(store.getState().elementsById));
      vi.runAllTimers();
      expect(store.getState().zones[0]).toMatchObject({ floorArea: 0, volume: undefined });

      const typed = createGeometryStore({ defaultDefaultsPath: null });
      typed.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 3, volume: 120 });
      typed.getState().addElements([{ type: 'ThermalBridgePoint', name: 'TBP', zoneId: typed.getState().zones[0]!.id, heat_transfer_coeff: 0.1, coordinates: [{ x: 1, y: 1, z: 0 }] }] as never);
      typed.getState().removeElements(Object.keys(typed.getState().elementsById));
      vi.runAllTimers();
      expect(typed.getState().zones[0]).toMatchObject({ floorArea: 40, volume: 120 });
    } finally {
      vi.useRealTimers();
    }
  });
});
