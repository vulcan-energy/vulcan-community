// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { useStore } from 'zustand';
import { ElementCreator } from '../ElementCreator';
import type { BuildingElementGround, Element, Lighting } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR } from '../../lib/overrideProvenance';

function renderLighting(element: Element) {
  return renderElement(element);
}

function renderElement(
  element: Element,
  relatedElements: Element[] = [],
  beforeRender?: (store: ReturnType<typeof createGeometryStore>) => void,
  selectionType: 'element' | 'global' = 'element',
  setSelection = vi.fn(),
  inspectorContributions = emptyGeometryInspectorContributions,
) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const elements = [...relatedElements, element];
  store.setState({
    elementsById: Object.fromEntries(elements.map((candidate) => [candidate.id, candidate])),
    elementIds: elements.map((candidate) => candidate.id),
    zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2 }],
  });
  beforeRender?.(store);
  render(
    <GeometryEditorServicePortsProvider
      schemaPort={unavailableGeometrySchemaPort}
      workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    >
      <GeometryStoreProvider store={store}>
        <ElementCreator
          selection={{ type: selectionType, id: element.id } as never}
          setSelection={setSelection}
          useCard={false}
          inspectorContributions={inspectorContributions}
        />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

describe('global element geometry controls', () => {
  it('keeps shape and floor controls available for global geometry', () => {
    const appliance = {
      id: 'appliance',
      type: 'Appliance',
      name: 'Appliance',
      coordinates: [{ x: 1, y: 2, z: 0 }],
    } as Element;
    const store = renderElement(
      appliance,
      [],
      (geometryStore) => geometryStore.setState({
        floors: [
          { id: 'floor-0', name: 'Ground floor', zIndex: 0, height: 2.4, isRoofSpace: false },
          { id: 'floor-1', name: 'First floor', zIndex: 1, height: 2.4, isRoofSpace: false },
        ],
      }),
      'global',
    );

    expect(document.querySelector('.element-editor-meta-control--shape select')).toBeInstanceOf(HTMLSelectElement);
    const floorSelect = document.querySelector('.element-editor-meta-control--floor select');
    expect(floorSelect).toBeInstanceOf(HTMLSelectElement);

    fireEvent.change(floorSelect as HTMLSelectElement, { target: { value: '1' } });

    expect(store.getState().elementsById.appliance?.coordinates).toEqual([{ x: 1, y: 2, z: 1 }]);
  });

  it('persists global type changes and reclassifies the selection', () => {
    const setSelection = vi.fn();
    const store = renderElement(
      {
        id: 'appliance',
        type: 'Appliance',
        name: 'Appliance',
        coordinates: [{ x: 1, y: 2, z: 0 }],
      } as Element,
      [],
      undefined,
      'global',
      setSelection,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Element type' }));
    fireEvent.click(screen.getByRole('option', { name: /Electrical storage/i }));

    expect(store.getState().elementsById.appliance?.type).toBe('ElectricBattery');
    expect(setSelection).toHaveBeenCalledWith({ type: 'global', id: 'appliance' });
  });
});

function windowElement(
  coordinates: Array<{ x: number; y: number; z: number }>,
): Element {
  return {
    id: 'window', type: 'BuildingElementTransparent', name: 'Window', zoneId: 'zone',
    coordinates, width: 10, height: 1, area: 10,
  } as Element;
}

function windowShading(fields: Record<string, unknown> = {}): Element {
  return {
    id: 'shade', type: 'WindowShading', name: 'Shade', zoneId: 'zone',
    coordinates: [{ x: 5, y: 4, z: 7 }], shading_type: 'overhang',
    ...fields,
  } as Element;
}

function dropdownAfterLabel(label: string): HTMLSelectElement {
  const labelText = screen.getByText(label);
  const labelContainer = labelText.closest('.element-label');
  const dropdown = labelContainer?.nextElementSibling?.querySelector('select');
  expect(dropdown).toBeInstanceOf(HTMLSelectElement);
  return dropdown as HTMLSelectElement;
}

function spyOnUpdates(store: ReturnType<typeof createGeometryStore>) {
  const original = store.getState().updateElement;
  const updateElement = vi.fn((...args: Parameters<typeof original>) => original(...args));
  act(() => store.setState({ updateElement }));
  return updateElement;
}

afterEach(cleanup);

describe('R6 ElementCreator Lighting commit fence', () => {
  it.each([
    ['Efficacy', 'efficacy', 0],
    ['Efficacy', 'efficacy', -1],
    ['Number of lamps', 'count', 0],
    ['Number of lamps', 'count', -1],
    ['Power', 'power', 0],
    ['Power', 'power', -1],
  ] as const)('keeps %s (%s) = %s omitted while preserving detailed siblings', (label, property, value) => {
    const store = renderLighting({
      id: 'light', type: 'Lighting', name: 'light', zoneId: 'zone',
      coordinates: [{ x: 0, y: 0, z: 0 }], efficacy: 90, count: 4, power: 8,
    } as Element);
    const fieldLabel = screen.getByText(label);
    const fieldInput = (fieldLabel.closest('.field-label-row') ?? fieldLabel.closest('.element-label'))?.nextElementSibling?.querySelector('input');
    expect(fieldInput).toBeInstanceOf(HTMLInputElement);
    fireEvent.change(fieldInput as HTMLInputElement, { target: { value: String(value) } });
    const edited = store.getState().elementsById.light as Lighting | undefined;
    expect(edited?.[property]).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(edited, property)).toBe(true);
    expect(edited).toMatchObject({
      efficacy: property === 'efficacy' ? undefined : 90,
      count: property === 'count' ? undefined : 4,
      power: property === 'power' ? undefined : 8,
      bulbs: {
        led: {
          efficacy: property === 'efficacy' ? undefined : 90,
          count: property === 'count' ? undefined : 4,
          power: property === 'power' ? undefined : 8,
        },
      },
    });
    const led = edited?.bulbs?.led;
    expect(Object.keys(led ?? {})).toEqual(['count', 'power', 'efficacy']);
    for (const key of ['count', 'power', 'efficacy']) {
      expect(Object.prototype.hasOwnProperty.call(led, key)).toBe(true);
    }
  });
});

describe('R6 ElementCreator WindowShading projection fence', () => {
  // The link gives the shading its window's storey (z 30), so the projection that follows holds it too.
  it.each([
    ['interior', { x: 5, y: 4, z: 7 }, [{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }], { x: 5, y: 0, z: 30 }],
    ['before start', { x: -3, y: 4, z: 8 }, [{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }], { x: 0, y: 0, z: 30 }],
    ['after end', { x: 14, y: 4, z: 9 }, [{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }], { x: 10, y: 0, z: 30 }],
    ['degenerate parent', { x: 14, y: 4, z: 10 }, [{ x: 2, y: 3, z: 30 }, { x: 2, y: 3, z: 40 }], { x: 2, y: 3, z: 30 }],
  ] as const)('keeps the linked-window %s projection and its two separate updates', (_case, point, parentCoordinates, expected) => {
    const store = renderElement(
      windowShading({ coordinates: [point] }),
      [windowElement([...parentCoordinates])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Linked window'), { target: { value: 'Window' } });

    expect(updateElement).toHaveBeenCalledTimes(2);
    expect(updateElement).toHaveBeenNthCalledWith(1, 'shade', { parent_element: 'Window' });
    expect(updateElement).toHaveBeenNthCalledWith(2, 'shade', { coordinates: [expected] });
    expect(JSON.stringify(updateElement.mock.calls.map((call) => call[1])))
      .toBe(JSON.stringify([{ parent_element: 'Window' }, { coordinates: [expected] }]));
  });

  it.each([
    ['object subtype', windowShading({ shading_type: 'object' }), windowElement([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }])],
    ['three-point parent', windowShading(), windowElement([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 5, z: 0 }])],
  ] as const)('keeps linked-window %s as a parent-only update', (_case, shading, parent) => {
    const store = renderElement(shading, [parent]);
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Linked window'), { target: { value: 'Window' } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', { parent_element: 'Window' });
  });

  // A shading row the file holds with no point (the converter places it by its window) stays undrawn
  // when linked: the edit invents no point to project, as reopening the file would give none.
  it('links an undrawn shading as a parent-only update and invents no point', () => {
    const store = renderElement(
      windowShading({ coordinates: [] }),
      [windowElement([{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Linked window'), { target: { value: 'Window' } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', { parent_element: 'Window' });
    expect(store.getState().elementsById.shade).toMatchObject({ parent_element: 'Window', coordinates: [] });
  });

  it('keeps clearing the linked window as one parent-only update', () => {
    const store = renderElement(
      windowShading({ parent_element: 'Window' }),
      [windowElement([{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Linked window'), { target: { value: '' } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', { parent_element: '' });
  });

  it('keeps constrained subtype projection combined with the type update and preserves patch bytes', () => {
    const store = renderElement(
      windowShading({ shading_type: 'object', parent_element: 'Window' }),
      [windowElement([{ x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Shading type'), { target: { value: 'overhang' } });

    const patch = { coordinates: [{ x: 5, y: 0, z: 7 }], shading_type: 'overhang' };
    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', patch);
    expect(Object.keys(updateElement.mock.calls[0]?.[1] ?? {})).toEqual(['coordinates', 'shading_type']);
    expect(JSON.stringify(updateElement.mock.calls[0]?.[1])).toBe(JSON.stringify(patch));
  });

  it.each([
    ['object', 'object', { shading_type: 'object' }],
    ['empty', '', { shading_type: undefined }],
    ['missing parent', 'overhang', { shading_type: 'overhang' }],
  ] as const)('keeps the %s subtype route free of a coordinate patch', (_case, nextType, expectedPatch) => {
    const store = renderElement(windowShading({
      shading_type: nextType === 'object' ? 'overhang' : 'object',
      parent_element: _case === 'missing parent' ? 'Missing' : 'Window',
    }), [windowElement([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }])]);
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Shading type'), { target: { value: nextType } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', expectedPatch);
  });

  it('does not project a subtype change onto a three-coordinate parent', () => {
    const store = renderElement(
      windowShading({ shading_type: 'object', parent_element: 'Window' }),
      [windowElement([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 5, z: 0 }])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Shading type'), { target: { value: 'overhang' } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', { shading_type: 'overhang' });
  });

  it('does not project a constrained subtype change without a point', () => {
    const store = renderElement(
      windowShading({ coordinates: [], shading_type: 'object', parent_element: 'Window' }),
      [windowElement([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }])],
    );
    const updateElement = spyOnUpdates(store);

    fireEvent.change(dropdownAfterLabel('Shading type'), { target: { value: 'overhang' } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', { shading_type: 'overhang' });
  });
});

describe('BuildingElementGround selection stability', () => {
  it('settles one-zone line objects with the storey\'s total area', () => {
    const west = {
      id: 'ground-west',
      type: 'BuildingElementGround',
      parent_element: null,
      name: 'West ground floor',
      zoneId: 'zone',
      floorId: '0',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 5, y: 0, z: 0 },
      ],
      width: 5,
      height: 2,
      area: 10,
      total_area: 10,
      perimeter: 5,
      thickness_walls: 0.3,
      floor_type: 'Slab_no_edge_insulation',
      extra_json: {
        _ground_line_height_m: 2,
        thermal_resistance_floor_construction: 4.2,
      },
    } as Element;
    const east = {
      ...west,
      id: 'ground-east',
      name: 'East ground floor',
      coordinates: [
        { x: 5, y: 0, z: 0 },
        { x: 8, y: 0, z: 0 },
      ],
      width: 3,
      area: 6,
      total_area: 10,
      perimeter: 3,
    } as Element;

    const updates: Array<[string, Partial<Element>, Partial<Element> | undefined]> = [];
    const store = renderElement(west, [east], (groundStore) => {
      const originalUpdate = groundStore.getState().updateElement;
      groundStore.setState({
        updateElement: (id, patch, skipAutoSave) => {
          originalUpdate(id, patch, skipAutoSave);
          const current = groundStore.getState().elementsById[id] as BuildingElementGround | undefined;
          updates.push([id, patch, current && {
            area: current.area,
            total_area: current.total_area,
            perimeter: current.perimeter,
            _v: current._v,
          } as Partial<Element>]);
          if (updates.length > 30) {
            throw new Error(`ground update loop: ${JSON.stringify(updates.slice(-6))}`);
          }
        },
      });
    });

    expect(store.getState().elementsById['ground-west']).toMatchObject({
      area: 10,
      total_area: 16,
    });
    expect(updates.length).toBeLessThan(10);
  });

  it('offers the storey height back on a wall typed taller than its storey', () => {
    const wall = {
      id: 'wall', type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId: 'zone', floorId: '0',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      width: 4, height: 3, area: 12, pitch: 90, orientation360: 180, base_height: 0,
    } as Element;
    const other = { ...wall, id: 'other', name: 'Wall (N)', height: 2.4, area: 9.6,
      coordinates: [{ x: 0, y: 3, z: 0 }, { x: 4, y: 3, z: 0 }] } as Element;
    renderElement(wall, [other], (store) => store.setState({ floors: [{ id: '0', name: 'Ground', zIndex: 0, height: 2.4, heightUserOverride: true, isRoofSpace: false }] as never }));

    expect(screen.getByRole('button', { name: /Height: use storey height, 2.4 m/ })).toHaveTextContent('Use storey height: 2.4 m');
  });

  it('marks a differing total as manual, warns, and resets to the automatic value', () => {
    const ground = {
      id: 'ground',
      type: 'BuildingElementGround',
      parent_element: null,
      name: 'Ground floor',
      zoneId: 'zone',
      floorId: '0',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 5, y: 0, z: 0 },
      ],
      width: 5,
      height: 2,
      area: 10,
      total_area: 10,
      perimeter: 5,
      thickness_walls: 0.3,
      floor_type: 'Slab_no_edge_insulation',
      extra_json: { _ground_line_height_m: 2 },
    } as Element;
    const store = renderElement(ground);
    const fieldLabel = screen.getByText('Total area');
    const fieldInput = (fieldLabel.closest('.field-label-row') ?? fieldLabel.closest('.element-label'))?.nextElementSibling?.querySelector('input');
    expect(fieldInput).toBeInstanceOf(HTMLInputElement);

    fireEvent.change(fieldInput as HTMLInputElement, { target: { value: '12' } });

    expect(store.getState().elementsById.ground).toMatchObject({
      total_area: 12,
      [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: true,
    });
    expect(screen.getByText(/Use the drawing: 10 m²/, { selector: 'button' })).toBeTruthy();

    act(() => {
      store.getState().updateElement('ground', { perimeter: 4 });
    });

    expect(store.getState().elementsById.ground).toMatchObject({
      total_area: 12,
      [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: true,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Total area: use the drawing, 10 m²' }));

    expect(store.getState().elementsById.ground).toMatchObject({
      total_area: 10,
      [GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.flag]: false,
    });
  });
});



describe('generic inspector element fields contribution', () => {
  it('renders for declared element types and patches extra_json through the store while preserving unrelated keys', () => {
    const window = {
      id: 'window', type: 'BuildingElementTransparent', name: 'Window', zoneId: 'zone', parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }], width: 1, height: 1, area: 1,
      extra_json: { retained: { source: 'csv' } },
    } as Element;
    const renderContribution = vi.fn(({ element, onPatchExtraJson }: {
      element: unknown;
      onPatchExtraJson: (update: (current: Record<string, unknown>) => Record<string, unknown>) => void;
    }) => {
      const selected = element as Element;
      return <button type="button" onClick={() => onPatchExtraJson((current) => ({ ...current, _host_marker: 'set' }))}>
        Set generic field for {selected.name}
      </button>;
    });
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({
      elementsById: { window }, elementIds: ['window'],
      zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2 }],
    });
    render(
      <GeometryEditorServicePortsProvider
        schemaPort={unavailableGeometrySchemaPort}
        workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
      >
        <GeometryStoreProvider store={store}>
          <ElementCreator
            selection={{ type: 'element', id: 'window' }}
            setSelection={vi.fn()}
            useCard={false}
            inspectorContributions={{
              ...emptyGeometryInspectorContributions,
              elementFields: {
                elementTypes: ['BuildingElementTransparent'],
                render: renderContribution,
              },
            }}
          />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Set generic field for Window' }));

    expect(renderContribution).toHaveBeenLastCalledWith(expect.objectContaining({
      element: expect.objectContaining({ id: 'window', name: 'Window' }),
    }), undefined);
    expect(store.getState().elementsById.window?.extra_json).toEqual({
      retained: { source: 'csv' },
      _host_marker: 'set',
    });
    const csv = store.getState().generateCSV();
    const reloadedStore = createGeometryStore({ defaultDefaultsPath: null });
    reloadedStore.getState().loadFromCSV(csv);
    const roundTripped = Object.values(reloadedStore.getState().elementsById)
      .find((element) => element.name === 'Window');
    expect(roundTripped?.extra_json).toEqual({
      retained: { source: 'csv' },
      _host_marker: 'set',
    });
  });

  it('does not render the host field contribution for undeclared element types', () => {
    const opaque = {
      id: 'wall', type: 'BuildingElementOpaque', name: 'Wall', zoneId: 'zone',
      coordinates: [{ x: 0, y: 0, z: 0 }], width: 1, height: 1, area: 1,
      extra_json: {},
    } as Element;
    const renderContribution = vi.fn(() => <button type="button">Host field</button>);
    renderElement(opaque, [], undefined, 'element', vi.fn(), {
      ...emptyGeometryInspectorContributions,
      elementFields: {
        elementTypes: ['BuildingElementTransparent'],
        render: renderContribution,
      },
    });
    expect(renderContribution).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Host field' })).not.toBeInTheDocument();
  });
});

describe('SpaceHeatSystem heat source creation', () => {
  it.each(['WetDistribution', 'WarmAir'])('creates and links a source for %s through preset changes', async (type) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const system = {
      id: 'heating', type: 'System', name: 'Heating', subcategory: 'SpaceHeatSystem', parent_element: null,
      zoneId: 'zone', floorId: 'floor-1', coordinates: [{ x: 2, y: 3, z: 1 }],
      extra_json: { SpaceHeatSystem: { circuit: { type, HeatSource: { temp_flow_limit_upper: 65 } } } },
    } as Element;
    store.setState({
      elementsById: { heating: system, ...(type === 'WarmAir' ? { existing: {
        id: 'existing', type: 'System', subcategory: 'HeatSourceWet', name: 'Existing plant', parent_element: null,
        coordinates: [{ x: 0, y: 0, z: 1 }], extra_json: { HeatSourceWet: { first: {}, 'Heat source': {} } },
      } as Element } : {}) }, elementIds: type === 'WarmAir' ? ['heating', 'existing'] : ['heating'],
      zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2 }],
      floors: [{ id: 'floor-1', name: 'First floor', zIndex: 1, height: 2.4, isRoofSpace: false }],
      selection: { type: 'element', id: 'heating' },
    });
    const resources = {
      ...unavailableGeometryWorkspaceResourcePort,
      availability: 'available' as const,
      list: async () => ['boiler.json', 'hp.json'],
      readText: async (path: string) => JSON.stringify(path.endsWith('manifest.json') ? {} : {
        HeatSourceWet: path.endsWith('boiler.json') ? { boiler: { type: 'Boiler', rated_power: 24 } } : { hp: { type: 'HeatPump', source_type: 'OutsideAir' } },
      }),
    };
    function Harness() {
      const selection = useStore(store, (state) => state.selection);
      return <ElementCreator selection={selection} setSelection={store.getState().setSelection} workspaceResourcePort={resources} inspectorContributions={{
        ...emptyGeometryInspectorContributions,
        productCatalogue: {
          hasAppliedSystemData: () => false,
          renderAdvancedHotWaterAction: () => null,
          renderSystemSource: ({ onApply }) => <><button onClick={() => onApply({
            subcategory: 'HeatSourceWet', extraJson: { HeatSourceWet: { product: { type: 'Boiler' } }, _pcdb: { id: 'test' } },
          })}>Apply product</button><button onClick={() => onApply({
            subcategory: 'HeatSourceWet', extraJson: { HeatSourceWet: { replacement: { type: 'Boiler' } } },
          })}>Replace product</button></>,
        },
      }} useCard={false} />;
    }
    render(<GeometryEditorServicePortsProvider schemaPort={unavailableGeometrySchemaPort} workspaceResourcePort={resources}>
      <GeometryStoreProvider store={store}><Harness /></GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>);
    const option = screen.getByRole('option', { name: 'Create heat source' });
    fireEvent.change(option.closest('select')!, { target: { value: (option as HTMLOptionElement).value } });
    await waitFor(() => expect(store.getState().selection?.id).not.toBe('heating'));
    const sourceId = store.getState().selection!.id;
    const source = store.getState().elementsById[sourceId];
    // Its key is its own from the start, and every later preset and product keeps it, so the link holds.
    const key = type === 'WarmAir' ? 'Heat source 2' : 'Heat source';
    const keys = () => Object.keys(store.getState().elementsById[sourceId].extra_json!.HeatSourceWet as object);
    expect(keys()).toEqual([key]);
    expect(source).toMatchObject({ type: 'System', subcategory: 'HeatSourceWet', zoneId: 'zone', floorId: 'floor-1' });
    const heatSource = () => store.getState().elementsById.heating.extra_json!.SpaceHeatSystem as Record<string, { HeatSource: { name: string; temp_flow_limit_upper: number } }>;
    expect(heatSource().circuit.HeatSource).toEqual({ name: key, temp_flow_limit_upper: 65 });
    expect(system.extra_json).toEqual({ SpaceHeatSystem: { circuit: { type, HeatSource: { temp_flow_limit_upper: 65 } } } });
    await screen.findByRole('option', { name: 'Boiler' });
    fireEvent.change(dropdownAfterLabel('Preset'), { target: { value: 'boiler' } });
    const holds = (words: string) => waitFor(() => {
      expect(JSON.stringify(store.getState().elementsById[sourceId].extra_json)).toContain(words);
      expect(keys()).toEqual([key]);
      expect(heatSource().circuit.HeatSource).toEqual({ name: key, temp_flow_limit_upper: 65 });
    });
    await holds('"rated_power":24');
    fireEvent.change(dropdownAfterLabel('Preset'), { target: { value: 'hp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await holds('"type":"HeatPump"');
    fireEvent.change(dropdownAfterLabel('Preset'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await holds(`"HeatSourceWet":{"${key}":{}}`);
    fireEvent.change(dropdownAfterLabel('Preset'), { target: { value: 'boiler' } });
    await holds('"rated_power":24');
    fireEvent.click(screen.getByRole('button', { name: 'PCDB' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply product' }));
    await holds('"_pcdb":{"id":"test"}');
    act(() => store.getState().setSelection({ type: 'element', id: 'heating' }));
    expect(screen.getByRole('option', { name: 'Create heat source' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(store.getState().selection?.id).toBe(sourceId);
    fireEvent.click(await screen.findByRole('button', { name: 'Replace product' }));
    await holds('"type":"Boiler"');
  });
});

describe('System source on a HEM Database products target', () => {
  it('shows no sample or PCDB source for a system without a product slot', () => {
    const port = { ...unavailableGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true }) };
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const cylinder = {
      id: 'hw', type: 'System', name: 'Cylinder', subcategory: 'HotWaterSource', zoneId: 'zone', parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 1 }], extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank' } } },
    } as Element;
    store.setState({
      elementsById: { hw: cylinder }, elementIds: ['hw'],
      zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2 }],
    });
    render(
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: 'hw' } as never} setSelection={vi.fn()} useCard={false}
            inspectorContributions={{ ...emptyGeometryInspectorContributions, productCatalogue: {
              hasAppliedSystemData: () => false, renderAdvancedHotWaterAction: () => null, renderSystemSource: () => null,
            } }} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.queryByRole('button', { name: 'PCDB' })).toBeNull();
    expect(screen.queryByText('Preset')).toBeNull();
    expect(screen.getByText('Category')).toBeTruthy();
  });
});

describe('changing a wall type', () => {
  it('shows the wall in the new type\'s fields: its base height and height stay', () => {
    const store = renderElement({
      id: 'wall', type: 'BuildingElementOpaque', name: 'Wall (E)', zoneId: 'zone', pitch: 90, height: 2.45, base_height: 2.6,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }],
    } as unknown as Element);
    expect(screen.getByDisplayValue('2.6')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Element type' }));
    fireEvent.click(screen.getByRole('option', { name: /Party wall/i }));
    expect(store.getState().elementsById.wall).toMatchObject({ type: 'BuildingElementPartyWall', base_height: 2.6 });
    expect(screen.getByDisplayValue('2.6')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2.45')).toBeInTheDocument();
  });
});
