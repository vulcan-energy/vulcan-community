// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

type Store = ReturnType<typeof createGeometryStore>;

const line = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1, z: 0 }, { x: x2, y: y2, z: 0 }];

/**
 * A 4 m × 8.9 m ground floor with walls on three sides and a party wall on the fourth, so the
 * drawing gives an exposed perimeter of 16.9 m. `statedPerimeter` is written as a file would
 * carry it: no marker saying who entered it.
 */
function openedModel(statedPerimeter?: number): Store {
  const builder = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  builder.getState().addZone({ name: 'Zone 1', floorArea: 35.6, height: 2.8, volume: 99.68 });
  const zoneId = builder.getState().zones[0]!.id;
  const wall = (name: string, coordinates: ReturnType<typeof line>) => ({
    type: 'BuildingElementOpaque' as const, name, zoneId, height: 2.8, pitch: 90, base_height: 0,
    parent_element: null, coordinates,
  });
  builder.getState().addElements([
    wall('Wall (S)', line(0, 0, 4, 0)),
    wall('Wall (N)', line(4, 8.9, 0, 8.9)),
    wall('Wall (W)', line(0, 8.9, 0, 0)),
    { type: 'BuildingElementPartyWall', name: 'Party Wall (E)', zoneId, height: 2.8, pitch: 90, coordinates: line(4, 0, 4, 8.9) },
    {
      type: 'BuildingElementGround', name: 'Floor', zoneId, floor_type: 'Slab_no_edge_insulation',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 8.9, z: 0 }, { x: 0, y: 8.9, z: 0 }],
    },
  ] as never);
  let csv = builder.getState().generateCSV({ allowUnresolvedMigration: true });
  if (statedPerimeter !== undefined) {
    csv = csv.replace(',16.9,Slab_no_edge_insulation', `,${statedPerimeter},Slab_no_edge_insulation`);
    expect(csv).toContain(`${statedPerimeter},Slab_no_edge_insulation`);
  }
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().loadFromCSV(csv);
  return store;
}

const idOf = (store: Store, name: string) =>
  store.getState().elementIds.find((id) => store.getState().elementsById[id]?.name === name)!;
const perimeterOf = (store: Store) =>
  (store.getState().elementsById[idOf(store, 'Floor')] as { perimeter?: number }).perimeter;

describe('ground perimeter follows the walls only on edits', () => {
  it('opening the model and selecting the floor write nothing', () => {
    const store = openedModel(25.8);
    expect(perimeterOf(store)).toBe(25.8);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);

    render(
      <GeometryEditorServicePortsProvider
        schemaPort={canonicalGeometrySchemaPort}
        workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
      >
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: idOf(store, 'Floor') } as never} setSelection={vi.fn()}
            useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );

    expect(perimeterOf(store)).toBe(25.8);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
  });

  it('a floor with no outside wall says so beside the field, until a wall round it is an outside wall', () => {
    const store = openedModel();
    const issue = () => {
      const { container, unmount } = render(
        <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
          <GeometryStoreProvider store={store}>
            <ElementCreator selection={{ type: 'element', id: idOf(store, 'Floor') } as never} setSelection={vi.fn()}
              useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
          </GeometryStoreProvider>
        </GeometryEditorServicePortsProvider>,
      );
      const shown = container.querySelectorAll('[title^="The exposed perimeter of the whole floor is 0 m, and HEM needs more than 0 m."]').length;
      unmount();
      return shown;
    };
    expect(issue()).toBe(0);
    const walls = ['Wall (S)', 'Wall (N)', 'Wall (W)'].map((name) => idOf(store, name));
    for (const id of walls) store.getState().updateElement(id, { type: 'BuildingElementPartyWall' } as never);
    expect(perimeterOf(store)).toBe(0);
    expect(issue()).toBe(1);
    store.getState().updateElement(walls[0]!, { type: 'BuildingElementOpaque' } as never);
    expect(perimeterOf(store)).toBe(4);
    expect(issue()).toBe(0);
  });

  it('a wall edit updates a perimeter that follows the drawing', () => {
    const store = openedModel();
    expect(perimeterOf(store)).toBe(16.9);
    store.getState().updateElement(idOf(store, 'Wall (S)'), { coordinates: line(2, 0, 4, 0) });
    expect(perimeterOf(store)).toBe(14.9);
  });

  it('a stated perimeter survives a wall edit', () => {
    const store = openedModel(25.8);
    store.getState().updateElement(idOf(store, 'Wall (S)'), { coordinates: line(2, 0, 4, 0) });
    expect(perimeterOf(store)).toBe(25.8);
  });

  it('undo restores the walls and the perimeter without a further write', () => {
    const store = openedModel();
    store.getState().updateElement(idOf(store, 'Wall (S)'), { coordinates: line(2, 0, 4, 0) });
    store.getState().saveToHistory('edit');
    store.getState().undo();
    expect(perimeterOf(store)).toBe(16.9);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
  });
});

describe('ground fabric edits in the store', () => {
  /** Two 4 m × 5 m floors in two zones on one storey: each shares the 40 m² storey total. */
  function twoZoneModel(): Store {
    const builder = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    builder.getState().addZone({ name: 'Front', floorArea: 20, height: 2.8, volume: 56 });
    builder.getState().addZone({ name: 'Back', floorArea: 20, height: 2.8, volume: 56 });
    const [front, back] = builder.getState().zones;
    const floor = (name: string, zoneId: string, y: number) => ({
      type: 'BuildingElementGround', name, zoneId, floor_type: 'Slab_no_edge_insulation',
      coordinates: [{ x: 0, y, z: 0 }, { x: 4, y, z: 0 }, { x: 4, y: y + 5, z: 0 }, { x: 0, y: y + 5, z: 0 }],
    });
    builder.getState().addElements([
      { type: 'BuildingElementOpaque', name: 'Front wall', zoneId: front!.id, height: 2.8, pitch: 90, base_height: 0,
        parent_element: null, coordinates: line(0, 0, 4, 0) },
      floor('Front floor', front!.id, 0),
      floor('Back floor', back!.id, 5),
    ] as never);
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().loadFromCSV(builder.getState().generateCSV({ allowUnresolvedMigration: true }));
    return store;
  }
  const totalOf = (store: Store, name: string) =>
    (store.getState().elementsById[idOf(store, name)] as { total_area?: number }).total_area;

  it('a wall edit and a floor type edit keep the shared multi-zone total area', () => {
    const store = twoZoneModel();
    expect(totalOf(store, 'Front floor')).toBe(40);
    store.getState().updateElement(idOf(store, 'Front wall'), { coordinates: line(1, 0, 4, 0) });
    expect(totalOf(store, 'Front floor')).toBe(40);
    store.getState().updateElement(idOf(store, 'Front floor'), { floor_type: 'Slab_edge_insulation' } as never);
    expect(totalOf(store, 'Front floor')).toBe(40);
  });

  it('suspended-floor defaults fill when floor types change across a selection', () => {
    const store = twoZoneModel();
    for (const name of ['Front floor', 'Back floor']) {
      store.getState().updateElement(idOf(store, name), { floor_type: 'Suspended_floor' } as never);
    }
    for (const name of ['Front floor', 'Back floor']) {
      const extra = store.getState().elementsById[idOf(store, name)]!.extra_json as Record<string, unknown>;
      expect(extra.height_upper_surface).toBe(0.15);
      expect(extra.area_per_perimeter_vent).toBeGreaterThan(0);
    }
  });

  it('a floor edit stores no U-value: the converter works it out from the drawing', () => {
    const store = openedModel();
    const id = idOf(store, 'Floor');
    store.getState().updateElement(id, { thickness_walls: 0.3, extra_json: { thermal_resistance_floor_construction: 0.2 } } as never);
    expect((store.getState().elementsById[id]!.extra_json as Record<string, unknown>).u_value).toBeUndefined();
  });

  it('a copy of a floor keeps a stated perimeter', () => {
    const store = openedModel(30);
    store.getState().duplicateElement(idOf(store, 'Floor'));
    const copy = Object.values(store.getState().elementsById)
      .find((element) => element.type === 'BuildingElementGround' && element.name !== 'Floor') as { perimeter?: number };
    // Unlinked, the copy's drawing gives its 25.8 m outline: the stated 30 m stays.
    expect(copy.perimeter).toBe(30);
  });
});

it('an older file with a blank suspended floor opens clean, and the export carries the defaults', () => {
  const builder = openedModel();
  builder.getState().updateElement(idOf(builder, 'Floor'), { floor_type: 'Suspended_floor' } as never);
  // As an older file has it: the floor type stated, its defaults blank.
  const csv = builder.getState().generateCSV({ allowUnresolvedMigration: true })
    .replace(/""height_upper_surface"":[^,}]*,?/, '')
    .replace(/""area_per_perimeter_vent"":[^,}]*,?/, '')
    .replace(/,""shield_fact_location"":""[A-Za-z]*""/, '');
  expect(csv).toContain('Suspended_floor');
  expect(csv).not.toContain('height_upper_surface');

  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().loadFromCSV(csv);
  const exported = store.getState().getDocumentCsv();
  expect(exported).toBe(store.getState().lastSavedCsv);
  expect(exported).toContain('""height_upper_surface"":0.15');
  expect(exported).toContain('""area_per_perimeter_vent""');
});

describe('suspended floors', () => {
  const extraOf = (store: Store) =>
    store.getState().elementsById[idOf(store, 'Floor')]!.extra_json as Record<string, unknown>;

  it('slab to suspended stores no U-value, and the perimeter keeps following the walls', () => {
    const store = openedModel();
    const id = idOf(store, 'Floor');
    store.getState().updateElement(id, {
      thickness_walls: 0.3,
      extra_json: { thermal_resistance_floor_construction: 0.2, thermal_transm_walls: 1.5 },
    } as never);
    store.getState().updateElement(id, { floor_type: 'Suspended_floor' } as never);
    expect(extraOf(store).u_value).toBeUndefined();
    store.getState().updateElement(idOf(store, 'Wall (S)'), { coordinates: line(2, 0, 4, 0) });
    expect(perimeterOf(store)).toBe(14.9);
    expect(extraOf(store).u_value).toBeUndefined();
  });

  /** The suspended floor as an older file or peer has it: defaults blank. */
  function blankSuspendedCsv(): string {
    const builder = openedModel();
    builder.getState().updateElement(idOf(builder, 'Floor'), { floor_type: 'Suspended_floor' } as never);
    return builder.getState().generateCSV({ allowUnresolvedMigration: true })
      .replace(/""height_upper_surface"":[^,}]*,?/, '')
      .replace(/""area_per_perimeter_vent"":[^,}]*,?/, '')
      .replace(/,?""shield_fact_location"":""[A-Za-z]*""/, '');
  }

  it('a restore from a CSV without the defaults fills them', () => {
    const store = openedModel();
    store.getState().replaceDocumentFromCsv(blankSuspendedCsv(), { currentFloorId: null, floors: store.getState().floors });
    expect(extraOf(store).height_upper_surface).toBe(0.15);
    expect(extraOf(store).area_per_perimeter_vent).toBeGreaterThan(0);
  });

  it('fills the shielding location when the target schema arrives after the load, leaving the model clean', () => {
    let notify = () => {};
    const port = {
      ...canonicalGeometrySchemaPort,
      availability: 'unavailable' as GeometrySchemaPort['availability'],
      // The target's suspended floor takes a shielding location.
      getElementSubschema: () => ({ properties: { shield_fact_location: { type: 'string' } } }),
      subscribe: (listener: () => void) => { notify = listener; return () => {}; },
    };
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    store.getState().loadFromCSV(blankSuspendedCsv());
    expect(extraOf(store).shield_fact_location).toBeUndefined();
    port.availability = 'available';
    notify();
    expect(extraOf(store).shield_fact_location).toBe('Average');
    // A default write: the model stays clean and the fill is no undo step of its own.
    store.getState().saveToHistory('probe');
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
    expect(store.getState().history).toHaveLength(1);
  });
});

describe('ground fields a target does not read', () => {
  const renderFloor = (port: GeometrySchemaPort) => {
    const store = openedModel();
    return render(
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: idOf(store, 'Floor') } as never} setSelection={vi.fn()}
            useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
  };

  it('shows the total area as the one field where it equals the area, and neither repeated nor lost where the target hides it', () => {
    const single = renderFloor(canonicalGeometrySchemaPort).container.textContent ?? '';
    expect(single).toContain('Total area');
    expect(single).toContain('Exposed perimeter');
    // The Area readout would repeat the number the Total area field shows as its placeholder.
    expect(single).not.toContain('Areafrom the drawing');
    const hiding = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hiddenFields: { BuildingElementGround: ['total_area', 'perimeter'] } }) };
    const text = renderFloor(hiding).container.textContent ?? '';
    expect(text).not.toContain('Total area');
    expect(text).not.toContain('Exposed perimeter');
    expect(text).toContain('Areafrom the drawing');
  });
});

it('a suspended floor saved with its walls weighed net of their openings follows a wall U-value edit after open', () => {
  const builder = openedModel();
  const zoneId = builder.getState().zones[0]!.id;
  builder.getState().addElements([{
    type: 'BuildingElementTransparent', name: 'Window', zoneId, parent_element: 'Wall (S)', pitch: 90,
    width: 2, height: 2, base_height: 0.5, coordinates: line(1, 0, 3, 0),
  }] as never);
  for (const [name, u] of [['Wall (S)', 0.3], ['Wall (N)', 0.6], ['Wall (W)', 0.6]] as const) {
    const wall = builder.getState().elementsById[idOf(builder, name)]!;
    builder.getState().updateElement(wall.id, { extra_json: { ...wall.extra_json, u_value: u } } as never);
  }
  builder.getState().updateElement(idOf(builder, 'Floor'), { floor_type: 'Suspended_floor' } as never);
  // As a build that weighed the walls net of openings saved it: (7.2 × 0.3 + 11.2 × 0.6 + 24.92 × 0.6) / 43.32.
  const csv = builder.getState().generateCSV({ allowUnresolvedMigration: true })
    .replace(/""thermal_transm_walls"":[\d.]+/, '""thermal_transm_walls"":0.55');
  expect(csv).toContain('""thermal_transm_walls"":0.55');
  expect(csv).not.toContain('_thermal_transm_walls_manual');

  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().loadFromCSV(csv);
  const north = store.getState().elementsById[idOf(store, 'Wall (N)')]!;
  store.getState().updateElement(north.id, { extra_json: { ...north.extra_json, u_value: 0.2 } } as never);
  // (7.2 × 0.3 + 11.2 × 0.2 + 24.92 × 0.6) / 43.32.
  expect((store.getState().elementsById[idOf(store, 'Floor')]!.extra_json as Record<string, unknown>).thermal_transm_walls).toBe(0.45);
});

describe('a suspended floor follows what its walls weigh', () => {
  const ttw = (store: Store) =>
    (store.getState().elementsById[idOf(store, 'Floor')]!.extra_json as Record<string, unknown>).thermal_transm_walls;
  const setWall = (store: Store, name: string, patch: Record<string, unknown>) => {
    const wall = store.getState().elementsById[idOf(store, name)]!;
    const { u_value, ...rest } = patch;
    store.getState().updateElement(wall.id, {
      ...rest,
      ...(u_value === undefined ? {} : { extra_json: { ...wall.extra_json, u_value } }),
    } as never);
  };
  const suspended = (walls: Record<string, Record<string, unknown>>) => {
    const store = openedModel();
    for (const [name, patch] of Object.entries(walls)) setWall(store, name, patch);
    store.getState().updateElement(idOf(store, 'Floor'), { floor_type: 'Suspended_floor' } as never);
    return store;
  };

  it('follows a window added to a wall, and then a wall U-value edit', () => {
    const store = suspended({ 'Wall (S)': { u_value: 0.3 }, 'Wall (N)': { u_value: 0.6 }, 'Wall (W)': { u_value: 0.6 } });
    // (11.2 × 0.3 + 11.2 × 0.6 + 24.92 × 0.6) / 47.32.
    expect(ttw(store)).toBe(0.53);
    store.getState().addElements([{
      type: 'BuildingElementTransparent', name: 'Window', zoneId: store.getState().zones[0]!.id, parent_element: 'Wall (S)',
      pitch: 90, width: 2, height: 2, base_height: 0.5, coordinates: line(1, 0, 3, 0),
    }] as never);
    // (7.2 × 0.3 + 11.2 × 0.6 + 24.92 × 0.6) / 43.32.
    expect(ttw(store)).toBe(0.55);
    setWall(store, 'Wall (N)', { u_value: 0.2 });
    // (7.2 × 0.3 + 11.2 × 0.2 + 24.92 × 0.6) / 43.32.
    expect(ttw(store)).toBe(0.45);
  });

  it('follows a storey height edit, and then a wall U-value edit', () => {
    // Wall (N) and Wall (W) take the storey's typed 2.8 m and follow its height; Wall (S) stops below it.
    const store = suspended({
      'Wall (S)': { u_value: 0.3, height: 2.4 }, 'Wall (N)': { u_value: 0.6, height: 3 }, 'Wall (W)': { u_value: 0.6, height: 3 },
    });
    const ground = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().addFloor('First floor', 2.8, false, 1);
    store.getState().updateFloor(ground.id, { height: 2.8, heightUserOverride: true });
    // (9.6 × 0.3 + 11.2 × 0.6 + 24.92 × 0.6) / 45.72.
    expect(ttw(store)).toBe(0.54);
    store.getState().updateFloor(ground.id, { height: 2.6 });
    // (9.6 × 0.3 + 10.4 × 0.6 + 23.14 × 0.6) / 43.14.
    expect(ttw(store)).toBe(0.53);
    setWall(store, 'Wall (N)', { u_value: 0.2 });
    // (9.6 × 0.3 + 10.4 × 0.2 + 23.14 × 0.6) / 43.14.
    expect(ttw(store)).toBe(0.44);
  });
});

// A park home's ground floor is a park home floor whatever its floor type (`hemie.rs` floor): HEM:EPC
// takes no other, so its type reads as text from Built form.
describe('a park home floor', () => {
  const show = (buildType: string, constructionBands: boolean) => {
    const store = openedModel();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, build_type: buildType } } as never);
    const schemaPort: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) as never };
    return render(
      <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: idOf(store, 'Floor') } as never} setSelection={vi.fn()}
            useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
  };

  it('reads Park home from Built form on an existing building', () => {
    const view = show('park home', true);
    expect(view.getByRole('status', { name: 'Floor type' })).toHaveTextContent('Park home');
    expect(view.getByText('from Built form')).toBeInTheDocument();
  });

  it('keeps the choice for a house and off an existing building', () => {
    for (const [buildType, bands] of [['house', true], ['park home', false]] as const) {
      const view = show(buildType, bands);
      expect(view.queryByRole('status', { name: 'Floor type' })).toBeNull();
      view.unmount();
    }
  });
});
