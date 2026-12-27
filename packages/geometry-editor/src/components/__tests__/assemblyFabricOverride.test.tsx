// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Applied assembly versus fabric value edits, through the two editing surfaces a user has:
 * the single-element Advanced Fields (ElementCreator passes its patch straight to
 * `updateElement`) and the multi-select construction rows.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import {
  canonicalGeometrySchemaPort,
  configureGeometrySchemaAssetSource,
  resetGeometrySchemaAssetsForTests,
} from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import { AdvancedFieldsEditor } from '../AdvancedFieldsEditor';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { dormerThermalOverrideAfterEdit } from '../../lib/dormerGeometry';
import { ASSEMBLY_SET_ASIDE_KEY, dropAssemblyEnvelopeOnFabricOverride, typedFabricOverride, WALL_LAYERS_SET_ASIDE_KEY } from '../../lib/assemblyAppliedUi';
import { inferThermalMethod } from '../../lib/thermalMethod';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({
    loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema),
  });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

const envelope = {
  schemaVersion: 1,
  assemblyId: 'wall-assembly',
  assemblySnapshot: {
    layers: [{ kind: 'solid', materialId: 'brick', thickness_m: 0.1 }],
    pitchDegrees: 90,
    elementMode: 'BuildingElementOpaque',
  },
  appliedAt: '2026-01-01T00:00:00.000Z',
};

function wall(): Element {
  return {
    id: 'wall', type: 'BuildingElementOpaque', name: 'Wall', zoneId: 'zone', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    width: 4, height: 2.4, area: 9.6, pitch: 90,
    // The layers give the U-value and resistance (derived, not stored).
    extra_json: { vulcan_assembly_v1: envelope },
  } as Element;
}

function storeWith(element: Element): GeometryStoreApi {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.setState({
    elementsById: { [element.id]: element }, elementIds: [element.id], selectedElementIds: [element.id],
    zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2.4 }],
  });
  return store;
}

function providers(store: GeometryStoreApi, children: React.ReactNode) {
  return (
    <GeometryEditorServicePortsProvider
      schemaPort={canonicalGeometrySchemaPort}
      workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    >
      <GeometryStoreProvider store={store}>{children}</GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
}

/** ElementCreator's `handleAdvancedFieldsChange` hands a non-system patch to `updateElement` unchanged. */
function SingleElementHarness({ store }: { store: GeometryStoreApi }) {
  const [, rerender] = React.useReducer((n: number) => n + 1, 0);
  const element = store.getState().elementsById.wall!;
  return (
    <AdvancedFieldsEditor
      elementType="BuildingElementOpaque"
      subtype="wall"
      currentData={element}
      onChange={(patch) => {
        store.getState().updateElement('wall', patch as Partial<Element>);
        rerender();
      }}
      collapsible={false}
      useFHSSchema
    />
  );
}

function extra(store: GeometryStoreApi): Record<string, unknown> {
  return store.getState().elementsById.wall!.extra_json as Record<string, unknown>;
}

function editSingleElementU(store: GeometryStoreApi, value: string) {
  const { container } = render(providers(store, <SingleElementHarness store={store} />));
  const row = container.querySelector<HTMLElement>('[data-field-key="u_value"]')!;
  fireEvent.change(within(row).getByRole('textbox'), { target: { value } });
}

function editMultiSelectU(store: GeometryStoreApi, value: string) {
  render(providers(store, <MultiSelectPanel selectedElementIds={['wall']} onDelete={vi.fn()} />));
  // The wall is on Layers: U-value first, as in the one-element form.
  fireEvent.click(within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'U-value' }));
  const field = screen.getByLabelText('U-value');
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

describe('assembly versus U-value edits', () => {
  it.each([
    ['single element', editSingleElementU],
    ['multi-select', editMultiSelectU],
  ])('%s: a U override sets the layers aside, out of the converter\'s reach', async (_surface, edit) => {
    const store = storeWith(wall());
    edit(store, '0.16');
    await waitFor(() => expect(extra(store).u_value).toBe(0.16));
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
    expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toEqual(envelope);
    // With R left behind the converter would drop the user's U (hem-target-core target_contracts).
    expect(extra(store).thermal_resistance_construction).toBeUndefined();
  });

  it('the U-value cleared brings the layers back; one typed at the layers\' value stays an override', () => {
    const store = storeWith(wall());
    const { updateElement } = store.getState();
    updateElement('wall', { extra_json: { ...extra(store), u_value: 0.3 } });
    updateElement('wall', { extra_json: { ...extra(store), u_value: undefined } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: envelope });
    expect(extra(store).u_value).toBeUndefined();
    expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
    updateElement('wall', { extra_json: { ...extra(store), u_value: 0.18 } });
    expect(extra(store)).toMatchObject({ u_value: 0.18, [ASSEMBLY_SET_ASIDE_KEY]: envelope });
  });

  const massEnvelope = { ...envelope, arealHeatCapacityWrittenToElement_J_m2K: 110000, massDistributionClass: 'I: Mass concentrated at internal side' };
  const massWall = () => ({ ...wall(), extra_json: {
    areal_heat_capacity: 'Medium',
    mass_distribution_class: 'I: Mass concentrated at internal side', vulcan_assembly_v1: massEnvelope,
  } } as Element);
  // The store's default target (HEM:FHS a7) takes a class, on the surface scale.
  const edited = { ...massEnvelope, arealHeatCapacityWrittenToElement_J_m2K: 175000 };

  it('a heat capacity or mass class the layers do not give is the element\'s own: an edit keeps the layers', () => {
    const store = storeWith({ ...wall(), extra_json: { vulcan_assembly_v1: envelope } } as Element);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), areal_heat_capacity: 'Light', mass_distribution_class: 'D: Mass equally distributed' } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: envelope, areal_heat_capacity: 'Light', mass_distribution_class: 'D: Mass equally distributed' });
    expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
    // A layer edit whose layers still give no heat capacity keeps it.
    const edited = { ...envelope, assemblySnapshot: { ...envelope.assemblySnapshot, layers: [{ kind: 'solid', materialId: 'brick', thickness_m: 0.2 }] } };
    store.getState().updateElement('wall', { extra_json: { ...extra(store), vulcan_assembly_v1: edited, areal_heat_capacity: undefined } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: edited, areal_heat_capacity: 'Light' });
  });

  it('a row edit while set aside moves the values that still follow the layers, not the typed one', () => {
    const store = storeWith(massWall());
    const { updateElement } = store.getState();
    updateElement('wall', { extra_json: { ...extra(store), areal_heat_capacity: 'Light' } });
    updateElement('wall', { extra_json: { ...extra(store), [ASSEMBLY_SET_ASIDE_KEY]: edited } });
    expect(extra(store)).toMatchObject({ areal_heat_capacity: 'Light', [ASSEMBLY_SET_ASIDE_KEY]: edited });
    // Under a typed U, the heat capacity and mass the layers give still follow them.
    const typed = storeWith(massWall());
    typed.getState().updateElement('wall', { extra_json: { ...extra(typed), u_value: 0.3 } });
    typed.getState().updateElement('wall', { extra_json: { ...extra(typed), [ASSEMBLY_SET_ASIDE_KEY]: edited } });
    expect(extra(typed)).toMatchObject({ u_value: 0.3, areal_heat_capacity: 'Heavy', [ASSEMBLY_SET_ASIDE_KEY]: edited });
    expect(extra(typed).thermal_resistance_construction).toBeUndefined();
  });

  it('"Use the layers" (a cleared U-value) brings back every value the layers give, whatever the others say', () => {
    for (const override of [{ areal_heat_capacity: 'Light' }, { thermal_resistance_construction: 4 }]) {
      const store = storeWith(massWall());
      const { updateElement } = store.getState();
      updateElement('wall', { extra_json: { ...extra(store), ...override } });
      updateElement('wall', { extra_json: { ...extra(store), u_value: 0.4, thermal_resistance_construction: 2 } });
      updateElement('wall', { extra_json: { ...extra(store), [ASSEMBLY_SET_ASIDE_KEY]: edited } });
      updateElement('wall', { extra_json: { ...extra(store), u_value: undefined } });
      expect(extra(store), JSON.stringify(override)).toMatchObject({
        areal_heat_capacity: 'Heavy', mass_distribution_class: 'I: Mass concentrated at internal side', vulcan_assembly_v1: edited,
      });
      // The typed resistance goes too: the layers derive it.
      expect(extra(store).thermal_resistance_construction).toBeUndefined();
      expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
    }
  });

  it('a heat capacity or mass class put back at the layers\' value keeps a typed U: it only sets that field', () => {
    const store = storeWith(massWall());
    const { updateElement } = store.getState();
    updateElement('wall', { extra_json: { ...extra(store), u_value: 0.3 } });
    updateElement('wall', { extra_json: { ...extra(store), mass_distribution_class: 'E: Mass concentrated at external side' } });
    updateElement('wall', { extra_json: { ...extra(store), mass_distribution_class: 'I: Mass concentrated at internal side' } });
    expect(extra(store)).toMatchObject({ u_value: 0.3, mass_distribution_class: 'I: Mass concentrated at internal side', [ASSEMBLY_SET_ASIDE_KEY]: massEnvelope });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
    // With U and R blank too, the same reset only sets that field: only clearing a stated U or R brings the layers back.
    const kappa = storeWith(massWall());
    kappa.getState().updateElement('wall', { extra_json: { ...extra(kappa), areal_heat_capacity: 'Light' } });
    kappa.getState().updateElement('wall', { extra_json: { ...extra(kappa), areal_heat_capacity: 'Medium' } });
    expect(extra(kappa)).toMatchObject({ areal_heat_capacity: 'Medium', [ASSEMBLY_SET_ASIDE_KEY]: massEnvelope });
    expect(extra(kappa).vulcan_assembly_v1).toBeUndefined();
  });

  it('layers or rows a switch set aside stay aside on any other edit: only a stated U or R cleared brings them back', () => {
    const store = storeWith({ ...wall(), extra_json: { [ASSEMBLY_SET_ASIDE_KEY]: massEnvelope } } as Element);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), mass_distribution_class: 'I: Mass concentrated at internal side' } });
    store.getState().updateElement('wall', { extra_json: { ...extra(store), colour: 'Dark' } });
    expect(extra(store)).toMatchObject({ [ASSEMBLY_SET_ASIDE_KEY]: massEnvelope, colour: 'Dark' });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
    const rows = [{ material: 'Brick', thickness_mm: 100 }];
    const existing = storeWith({ ...wall(), extra_json: { age_band: 'D', [WALL_LAYERS_SET_ASIDE_KEY]: rows } } as Element);
    existing.getState().updateElement('wall', { extra_json: { ...extra(existing), colour: 'Dark' } });
    expect(extra(existing)).toMatchObject({ [WALL_LAYERS_SET_ASIDE_KEY]: rows });
    expect(extra(existing).wall_layers).toBeUndefined();
  });

  it('a fresh build-up replaces layers set aside', () => {
    const store = storeWith(wall());
    const { updateElement } = store.getState();
    updateElement('wall', { extra_json: { ...extra(store), u_value: 0.3 } });
    const fresh = { ...envelope, assemblyId: 'other' };
    // An apply's patch: the build-up, and the stored U-value and resistance cleared.
    updateElement('wall', { extra_json: { ...extra(store), u_value: undefined, thermal_resistance_construction: undefined, vulcan_assembly_v1: fresh } });
    expect(extra(store).vulcan_assembly_v1).toEqual(fresh);
    expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
  });

  it('an R or whole-wall U override keeps the other values as entered values', () => {
    // A mass class the layers do not give is the element's own (the test above).
    const cases: Array<[string, Record<string, unknown>]> = [
      ['BuildingElementOpaque', { thermal_resistance_construction: 4 }],
      ['BuildingElementPartyWall', { u_value_whole_wall: 0.3 }],
    ];
    for (const [type, edit] of cases) {
      const kept = edit;
      const store = storeWith({ ...wall(), type } as Element);
      store.getState().updateElement('wall', { extra_json: { ...extra(store), ...edit } });
      expect(extra(store).vulcan_assembly_v1, type).toBeUndefined();
      expect(extra(store), type).toMatchObject(kept);
    }
  });

  it('a build-up applied to an element with a typed U (several selected) goes aside: the typed U still wins', () => {
    const typed = { ...wall(), extra_json: { u_value: 0.3 } } as Element;
    // Layers send their edits to the set-aside key while a typed value stands with no layers applied.
    expect(typedFabricOverride(typed)).toBe(true);
    expect(typedFabricOverride(wall())).toBe(false);
    expect(typedFabricOverride({ ...wall(), extra_json: {} } as Element)).toBe(false);
    expect(typedFabricOverride({ ...wall(), type: 'BuildingElementPartyWall', extra_json: { u_value_whole_wall: 0.5 } } as Element)).toBe(true);
    expect(typedFabricOverride({ ...wall(), type: 'BuildingElementGround', extra_json: { u_value: 0.2 } } as Element)).toBe(false);
    const store = storeWith(typed);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), [ASSEMBLY_SET_ASIDE_KEY]: envelope } });
    expect(extra(store)).toMatchObject({ u_value: 0.3, [ASSEMBLY_SET_ASIDE_KEY]: envelope });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
    // Clearing the typed U then brings the picked layers in, with every value they give.
    store.getState().updateElement('wall', { extra_json: { ...extra(store), u_value: undefined } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: envelope });
    expect(extra(store).u_value).toBeUndefined();
  });

  it('a party wall whose layers come back drops its whole-wall and interpreted U, so no stale U goes with the layers\' R', () => {
    const party = { ...wall(), type: 'BuildingElementPartyWall', extra_json: {
      u_value: 0.4, u_value_whole_wall: 0.2, u_value_interpretation: 'half_construction', u_value_interpreted_value: 0.4, [ASSEMBLY_SET_ASIDE_KEY]: envelope } } as Element;
    const store = storeWith(party);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), u_value: undefined } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: envelope });
    expect(extra(store).u_value).toBeUndefined();
    expect(extra(store).u_value_whole_wall).toBeUndefined();
    expect(extra(store).u_value_interpreted_value).toBeUndefined();
  });

  it('an existing wall\'s edited rows set aside under a typed U come back when the U is cleared', () => {
    const rows = [{ material: 'Brick', thickness_mm: 100 }];
    expect(dropAssemblyEnvelopeOnFabricOverride('BuildingElementOpaque', { u_value: 0.3, [WALL_LAYERS_SET_ASIDE_KEY]: rows },
      { [WALL_LAYERS_SET_ASIDE_KEY]: rows }, A7_AREAL_HEAT_CAPACITY_INPUT)).toEqual({ wall_layers: rows });
    // While the U stands they stay aside.
    const kept = { u_value: 0.35, [WALL_LAYERS_SET_ASIDE_KEY]: rows };
    expect(dropAssemblyEnvelopeOnFabricOverride('BuildingElementOpaque', { u_value: 0.3, [WALL_LAYERS_SET_ASIDE_KEY]: rows }, kept, A7_AREAL_HEAT_CAPACITY_INPUT)).toEqual(kept);
  });

  it('rows aside, then a build-up picked under the typed U: clearing the U brings the build-up, not the rows', () => {
    const rows = [{ material: 'Brick', thickness_mm: 100 }];
    const store = storeWith({ ...wall(), extra_json: { u_value: 0.3, [WALL_LAYERS_SET_ASIDE_KEY]: rows } } as Element);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), [ASSEMBLY_SET_ASIDE_KEY]: envelope } });
    expect(extra(store)[WALL_LAYERS_SET_ASIDE_KEY]).toBeUndefined();
    store.getState().updateElement('wall', { extra_json: { ...extra(store), u_value: undefined } });
    expect(extra(store)).toMatchObject({ vulcan_assembly_v1: envelope });
    expect(extra(store).wall_layers).toBeUndefined();
    expect(extra(store)[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
  });

  it('a wall with rows aside under a typed U reopens on U-value, the value the run takes, from its saved file', () => {
    const rows = [{ material: 'Brick', thickness_mm: 100 }];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone', floorArea: 16, height: 2.4, volume: 38.4 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElement({ name: 'Wall', type: 'BuildingElementOpaque', zoneId, pitch: 90, width: 4, height: 2.4,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: { u_value: 0.3, [WALL_LAYERS_SET_ASIDE_KEY]: rows } } as never);
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    reopened.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const element = Object.values(reopened.getState().elementsById).find((el) => el.name === 'Wall')!;
    expect(element.extra_json).toMatchObject({ u_value: 0.3, [WALL_LAYERS_SET_ASIDE_KEY]: rows });
    expect(inferThermalMethod(element, true)).toBe('u_value');
  });

  it('a party-wall half U override removes the assembly R, so the converter derives R from the U', () => {
    const store = storeWith({ ...wall(), type: 'BuildingElementPartyWall' } as Element);
    store.getState().updateElement('wall', {
      extra_json: { ...extra(store), u_value: 0.4, u_value_interpretation: 'half_construction', u_value_interpreted_value: 0.4 },
    });
    expect(extra(store).thermal_resistance_construction).toBeUndefined();
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
  });

  it('a non-fabric edit keeps the envelope', () => {
    const store = storeWith(wall());
    store.getState().updateElement('wall', { extra_json: { ...extra(store), solar_absorption_coeff: 0.4 } });
    expect(extra(store).vulcan_assembly_v1).toEqual(envelope);
  });

  it('a computed ground U does not clear the ground assembly', () => {
    const ground = {
      ...wall(), id: 'wall', type: 'BuildingElementGround',
      extra_json: { u_value: 0.2, thermal_resistance_floor_construction: 5, vulcan_assembly_v1: envelope },
    } as Element;
    const store = storeWith(ground);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), u_value: 0.15 } });
    expect(extra(store).vulcan_assembly_v1).toEqual(envelope);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), thermal_resistance_floor_construction: 4 } });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
  });

  it('changing construction_basis away from the assembly basis drops the envelope', () => {
    const halfEnvelope = { ...envelope, assemblySnapshot: { ...envelope.assemblySnapshot, elementMode: 'BuildingElementPartyWall' } };
    const store = storeWith({
      ...wall(), type: 'BuildingElementPartyWall',
      extra_json: { construction_basis: 'half', vulcan_assembly_v1: halfEnvelope },
    } as Element);
    store.getState().updateElement('wall', { extra_json: { ...extra(store), construction_basis: 'full' } });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
  });

  it('dormer: an unrelated edit compares against the representative values the section rendered', () => {
    const representative = { mass_distribution_class: 'D: Mass equally distributed', vulcan_assembly_v1: envelope };
    const next = dormerThermalOverrideAfterEdit('BuildingElementOpaque', undefined, representative, {
      ...representative, colour: 'Dark',
    }, A7_AREAL_HEAT_CAPACITY_INPUT);
    expect(next).toMatchObject({ vulcan_assembly_v1: envelope });
    expect(dormerThermalOverrideAfterEdit('BuildingElementOpaque', undefined, representative, {
      ...representative, u_value: 0.3,
    }, A7_AREAL_HEAT_CAPACITY_INPUT)).toEqual({ mass_distribution_class: 'D: Mass equally distributed', u_value: 0.3, [ASSEMBLY_SET_ASIDE_KEY]: envelope });
  });
});
