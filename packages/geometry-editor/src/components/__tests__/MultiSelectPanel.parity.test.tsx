// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** R6 parity fence: panel/store behavior, not a proposed descriptor helper. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { defineGeometryInspectorContributions, type GeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import type { Element, Lighting, ThermalBridgePoint } from '../../geometry/types';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

/** The stored element, as the type the test created it. */
const stored = <T extends Element>(store: GeometryStoreApi, id: string) => store.getState().elementsById[id] as T | undefined;

const schemaPort: GeometrySchemaPort = Object.freeze({
  availability: 'unavailable', preload: async () => undefined,
  getRootSchema: () => null, getElementSubschema: () => null,
  getBaseFieldsForElementType: () => [], getApplianceKeys: () => [],
  getStrictestIntegerKeysForElementType: () => new Set<string>(),
  getSchemaSubtypeForElementData: () => undefined, getConditionalRequiredFields: () => [],
  validateProperty: () => ({ valid: true }), findParameter: () => null,
});
// Non-assembly cases leave the unrelated catalogue effect pending; assembly cases inject their own port.
const pendingResource = new Promise<never>(() => undefined);
const resources: GeometryWorkspaceResourcePort = Object.freeze({
  availability: 'unavailable',
  readText: () => pendingResource,
  readFile: () => pendingResource,
  writeText: async () => { throw new Error('resource unavailable'); },
  writeBytes: async () => { throw new Error('resource unavailable'); },
  removeFile: async () => { throw new Error('resource unavailable'); },
  ensureDirectory: async () => { throw new Error('resource unavailable'); },
  exists: async () => false, list: async () => [],
});
const assemblyDocuments: Readonly<Record<string, string>> = Object.freeze({
  'input/assembly_library/materials.json': JSON.stringify({
    materialCategories: [],
    materials: [{
      id: 'test.board', name: 'Test board', shortName: 'test board',
      lambda_W_mK: 0.2, density_kg_m3: 800, specific_heat_J_kg_K: 1000,
    }],
  }),
  'input/assembly_library/cavity_resistances.json': JSON.stringify({ cavities: [] }),
  'input/assembly_library/assemblies.json': JSON.stringify({
    assemblies: [
      {
        id: 'test.wall', name: '', elementType: 'wall',
        layers: [{ kind: 'solid', materialId: 'test.board', thickness_m: 0.1 }],
      },
      {
        id: 'distractor.wall', name: 'Distractor assembly', elementType: 'wall',
        layers: [{ kind: 'solid', materialId: 'test.board', thickness_m: 0.2 }],
      },
    ],
  }),
});
const resolvedAssemblyResources: GeometryWorkspaceResourcePort = Object.freeze({
  ...resources,
  availability: 'available',
  readText: async (path: string) => {
    const document = assemblyDocuments[path];
    if (document === undefined) throw new Error(`unexpected assembly resource: ${path}`);
    return document;
  },
});
const rejectedAssemblyResources: GeometryWorkspaceResourcePort = Object.freeze({
  ...resources,
  availability: 'available',
  readText: async () => {
    throw new Error('assembly fixture unavailable');
  },
});
const coords = [{ x: 0, y: 0, z: 0 }];

function lighting(id: string, fields: Record<string, unknown> = {}): Element {
  return { id, type: 'Lighting', name: id, coordinates: coords, ...fields } as Element;
}
function thermalBridgePoint(id: string, heat_transfer_coeff = 4): Element {
  return {
    id, type: 'ThermalBridgePoint', name: id, coordinates: coords, zoneId: 'zone', heat_transfer_coeff,
  } as Element;
}
function transparentWindow(
  coordinates: Array<{ x: number; y: number; z: number }>,
): Element {
  return {
    id: 'window', type: 'BuildingElementTransparent', name: 'Window', zoneId: 'zone',
    coordinates, width: 10, height: 1, area: 10,
  } as Element;
}
function windowShading(id: string, fields: Record<string, unknown> = {}): Element {
  return {
    id, type: 'WindowShading', name: id, zoneId: 'zone',
    coordinates: [{ x: 5, y: 4, z: 7 }], shading_type: 'overhang',
    ...fields,
  } as Element;
}
function fabric(id: string): Element {
  return {
    id, type: 'BuildingElementOpaque', name: id,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }],
    width: 2, height: 2, area: 4, pitch: 90,
  } as Element;
}
function mount(
  elements: Element[],
  selectedElementIds = elements.map((element) => element.id),
  workspaceResourcePort: GeometryWorkspaceResourcePort = resources,
  inspectorContributions?: GeometryInspectorContributions,
) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.setState({
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    elementIds: elements.map((element) => element.id), selectedElementIds,
    zones: [{ id: 'zone', name: 'Zone', floorArea: 1, height: 2 }],
  });
  const view = render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={workspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel
          selectedElementIds={selectedElementIds}
          onDelete={vi.fn()}
          workspaceResourcePort={workspaceResourcePort}
          inspectorContributions={inspectorContributions}
        />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, ...view };
}
function input(name: string): HTMLInputElement {
  return screen.getByRole('textbox', { name }) as HTMLInputElement;
}
/** Types `value` into a bulk number field and leaves it, which applies it to the selection. */
function enter(field: HTMLInputElement, value: string): void {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}
function fieldLabels(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.multi-select-field-group .multi-select-row'))
    .map((row) => row.querySelector('.multi-select-row__label')?.textContent?.trim() ?? '');
}
function json(store: GeometryStoreApi, id: string): string {
  const element = store.getState().elementsById[id];
  if (!element) throw new Error(`missing ${id}`);
  return JSON.stringify(element);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('R6 MultiSelect parity fence — DOM, focus and keyboard', () => {
  it('shows the space heating that emitters name but the model lacks as missing, as one emitter does', () => {
    const { store } = mount([
      ...['a', 'b'].map((id) => ({ id, type: 'WetEmitter', name: id, zoneId: 'zone', coordinates: coords, subcategory: 'radiator', space_heat_system: 'Old circuit' }) as Element),
    ]);
    act(() => store.getState().addElement({ type: 'System', name: 'Heating', subcategory: 'SpaceHeatSystem', zoneId: 'zone', parent_element: null, coordinates: coords } as Omit<Element, 'id'>));
    const list = screen.getByRole('combobox', { name: 'Space heating' }) as HTMLSelectElement;
    expect(list.selectedOptions[0]!.textContent).toBe('Old circuit (missing)');
    expect((within(list).getByRole('option', { name: 'Old circuit (missing)' }) as HTMLOptionElement).disabled).toBe(true);
    fireEvent.change(list, { target: { value: 'Heating' } });
    expect(['a', 'b'].map((id) => (store.getState().elementsById[id] as { space_heat_system?: string }).space_heat_system)).toEqual(['Heating', 'Heating']);
  });

  it("opens a row's help where the element's own form has it, also when the row's key carries the emitter type", () => {
    const helped = () => Array.from(document.querySelectorAll('.multi-select-row__label .help-trigger')).map((node) => node.textContent);
    mount(['a', 'b'].map((id) => windowShading(id)));
    expect(helped()).toContain('Shading type');
    cleanup();
    mount(['a', 'b'].map((id) => ({ id, type: 'WetEmitter', name: id, zoneId: 'zone', coordinates: coords, subcategory: 'radiator' }) as Element));
    expect(helped()).toContain('Convective fraction');
    cleanup();
    mount(['a', 'b'].map((id) => ({ id, type: 'WaterPipework', name: id, zoneId: 'zone', coordinates: coords }) as Element));
    expect(helped()).toEqual(expect.arrayContaining(['Reflective pipe surface', 'Pipe contents']));
  });

  it('keeps window sill bounds and commits only valid drafts', () => {
    const window = transparentWindow([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]);
    const { store } = mount([window]);
    const before = json(store, window.id);
    const field = input('Sill (m)');
    for (const value of ['-1', '501']) {
      enter(field, value);
      expect(json(store, window.id)).toBe(before);
      expect(field).toHaveAttribute('aria-invalid', 'true');
    }
    enter(field, '1.5');
    expect(store.getState().elementsById[window.id]).toHaveProperty('base_height', 1.5);
  });

  it('applies a bulk number on blur only, and never a partial or unreadable one', () => {
    const { store } = mount([thermalBridgePoint('a', 4), thermalBridgePoint('b', 5)]);
    const before = ['a', 'b'].map((id) => json(store, id));
    const field = input('Heat transfer coefficient');
    fireEvent.focus(field);
    for (const value of ['1', '1,', '1,5']) {
      fireEvent.change(field, { target: { value } });
      expect(['a', 'b'].map((id) => json(store, id)), value).toEqual(before);
    }
    fireEvent.blur(field);
    expect(['a', 'b'].map((id) => json(store, id))).toEqual(before);
    expect(field).toHaveValue('1,5');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/^Enter a number/)).toBeInTheDocument();

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '1.5' } });
    expect(['a', 'b'].map((id) => json(store, id))).toEqual(before);
    fireEvent.blur(field);
    expect(['a', 'b'].map((id) => stored<ThermalBridgePoint>(store, id)?.heat_transfer_coeff)).toEqual([1.5, 1.5]);
  });

  it('applies a bulk number on Enter', () => {
    const { store } = mount([thermalBridgePoint('a', 4), thermalBridgePoint('b', 5)]);
    const field = input('Heat transfer coefficient');
    field.focus();
    fireEvent.change(field, { target: { value: '2.5' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(['a', 'b'].map((id) => stored<ThermalBridgePoint>(store, id)?.heat_transfer_coeff)).toEqual([2.5, 2.5]);
  });

  it('keeps tolerance and rotate actions disabled while their text is not a number', () => {
    mount([fabric('a'), fabric('b')]);
    fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
    const cases = [
      ['Snap and trim tolerance', 'Snap ends'],
      ['Right align tolerance', 'Right align'],
      ['Rotate angle', 'Rotate'],
    ] as const;
    // Off is `disabled`, or `aria-disabled` where the button stays reachable to say why (Snap Ends, Rotate).
    const off = (action: string) => screen.getByRole('button', { name: action }).matches(':disabled, [aria-disabled="true"]');
    for (const [field, action] of cases) {
      expect(off(action), action).toBe(false);
      fireEvent.change(input(field), { target: { value: 'abc' } });
      expect(off(action), action).toBe(true);
      expect(input(field)).toHaveAttribute('aria-invalid', 'true');
    }
  });

  it('keeps exact Lighting field visibility, order, labels, placeholders and bounds', () => {
    mount([
      lighting('direct', { efficacy: 90, count: 4, power: 8 }),
      lighting('nested', { bulbs: { led: { efficacy: 80, count: 2, power: 6 } } }),
    ]);
    expect(fieldLabels()).toEqual(['Efficacy', 'Number of lamps', 'Power']);
    expect(['Efficacy', 'Number of lamps', 'Power (W)'].map((name) => input(name).getAttribute('aria-label')))
      .toEqual(['Efficacy', 'Number of lamps', 'Power (W)']);
    expect(input('Efficacy')).toHaveAttribute('placeholder', '2 values');
    expect(input('Number of lamps')).toHaveAttribute('placeholder', '2 values');
    expect(input('Power (W)')).toHaveAttribute('placeholder', '2 values');
    // The limits are the schema's, checked by validateElement: a text field carries none.
    for (const name of ['Efficacy', 'Number of lamps', 'Power (W)']) expect(input(name)).not.toHaveAttribute('min');
    expect(input('Efficacy')).toHaveAttribute('inputmode', 'decimal');

    cleanup();
    mount([thermalBridgePoint('point')]);
    expect(fieldLabels()).toEqual(['Heat transfer coefficient']);
    expect(input('Heat transfer coefficient')).toHaveValue('4');
    expect(screen.queryByRole('textbox', { name: 'Efficacy' })).not.toBeInTheDocument();
  });

  it('preserves focus and Enter-to-blur behavior for a live field', async () => {
    const user = userEvent.setup();
    const { store } = mount([lighting('one', { efficacy: 90, count: 4, power: 8 })]);
    const efficacy = input('Efficacy');
    efficacy.focus();
    expect(document.activeElement).toBe(efficacy);
    await user.keyboard('110');
    await user.keyboard('{Enter}');
    expect(document.activeElement).not.toBe(efficacy);
    expect(stored<Lighting>(store, 'one')?.efficacy).toBe(110);
    expect(efficacy).toHaveValue('110');
  });

  it('keeps exact WindowShading labels, options, conditional fields and placeholders', () => {
    mount([
      transparentWindow([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]),
      windowShading('shade', { parent_element: 'Window', shading_type: 'object' }),
    ], ['shade']);

    expect(fieldLabels()).toEqual([
      'Linked window', 'Shading type', 'Distance', 'Height', 'Transparency',
    ]);
    expect(Array.from(screen.getByRole('combobox', { name: 'Linked window' }).querySelectorAll('option'))
      .map((option) => [option.value, option.textContent]))
      .toEqual([
        ['__placeholder__', 'Choose'], ['', 'None'], ['Window', 'Window'],
      ]);
    expect(Array.from(screen.getByRole('combobox', { name: 'Shading type' }).querySelectorAll('option'))
      .map((option) => [option.value, option.textContent]))
      .toEqual([
        ['__placeholder__', 'Choose'],
        ['object', 'Obstacle'], ['overhang', 'Overhang'], ['sidefinleft', 'Left side fin'],
        ['sidefinright', 'Right side fin'], ['reveal', 'Reveal'],
      ]);
    expect(input('Distance (m)')).toHaveAttribute('placeholder', 'Not stated');
    expect(input('Height (m)')).toHaveAttribute('placeholder', 'Not stated');
    expect(input('Transparency')).toHaveAttribute('placeholder', 'Not stated');
    expect(screen.queryByRole('textbox', { name: 'Depth (m)' })).not.toBeInTheDocument();

    cleanup();
    mount([windowShading('shade', { shading_type: 'overhang' })]);
    expect(fieldLabels()).toEqual(['Linked window', 'Shading type', 'Distance', 'Depth']);
    expect(input('Depth (m)')).toHaveAttribute('placeholder', 'Not stated');
    expect(screen.queryByRole('textbox', { name: 'Height (m)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Transparency' })).not.toBeInTheDocument();
  });
});

describe('R6 MultiSelect parity fence — model, bytes, persistence and history', () => {
  it('keeps three-point WindowShading parent projection and ordered per-element updates', () => {
    const parent = transparentWindow([
      { x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }, { x: 10, y: 5, z: 50 },
    ]);
    const { store } = mount([
      parent,
      windowShading('b', { coordinates: [{ x: -3, y: 4, z: 8 }] }),
      windowShading('a', { coordinates: [{ x: 14, y: 4, z: 9 }] }),
    ], ['b', 'a']);
    const originalUpdateElement = store.getState().updateElement;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    act(() => store.setState({ updateElement }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Linked window' }), {
      target: { value: 'Window' },
    });

    const aPatch = { parent_element: 'Window', coordinates: [{ x: 10, y: 0, z: 9 }] };
    const bPatch = { parent_element: 'Window', coordinates: [{ x: 0, y: 0, z: 8 }] };
    expect(updateElement).toHaveBeenCalledTimes(2);
    expect(updateElement).toHaveBeenNthCalledWith(1, 'a', aPatch, true);
    expect(updateElement).toHaveBeenNthCalledWith(2, 'b', bPatch, false);
    expect(Object.keys(updateElement.mock.calls[0]?.[1] ?? {})).toEqual(['parent_element', 'coordinates']);
    expect(JSON.stringify(updateElement.mock.calls.map((call) => call[1])))
      .toBe(JSON.stringify([aPatch, bPatch]));
  });

  it('keeps WindowShading subtype projection, undefined cleanup, key order and grouping', () => {
    const parent = transparentWindow([
      { x: 0, y: 0, z: 30 }, { x: 10, y: 0, z: 40 }, { x: 10, y: 5, z: 50 },
    ]);
    const { store } = mount([
      parent,
      windowShading('b', {
        parent_element: 'Window', shading_type: 'object', height: 2, transparency: 0.4,
        coordinates: [{ x: -3, y: 4, z: 8 }],
      }),
      windowShading('a', {
        parent_element: 'Window', shading_type: 'object', height: 3, transparency: 0.5,
        coordinates: [{ x: 14, y: 4, z: 9 }],
      }),
    ], ['b', 'a']);
    const originalUpdateElement = store.getState().updateElement;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    act(() => store.setState({ updateElement }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Shading type' }), {
      target: { value: 'overhang' },
    });

    const aPatch = {
      shading_type: 'overhang', height: undefined, transparency: undefined,
      coordinates: [{ x: 10, y: 0, z: 9 }],
    };
    const bPatch = {
      shading_type: 'overhang', height: undefined, transparency: undefined,
      coordinates: [{ x: 0, y: 0, z: 8 }],
    };
    expect(updateElement).toHaveBeenNthCalledWith(1, 'a', aPatch, true);
    expect(updateElement).toHaveBeenNthCalledWith(2, 'b', bPatch, false);
    expect(Object.keys(updateElement.mock.calls[0]?.[1] ?? {})).toEqual([
      'shading_type', 'height', 'transparency', 'coordinates',
    ]);
    expect(Object.prototype.hasOwnProperty.call(updateElement.mock.calls[0]?.[1], 'height')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(updateElement.mock.calls[0]?.[1], 'transparency')).toBe(true);
    expect(JSON.stringify(updateElement.mock.calls.map((call) => call[1])))
      .toBe(JSON.stringify([aPatch, bPatch]));
  });

  it.each([
    ['object linked-window guard', windowShading('shade', { shading_type: 'object' }), 'Linked window', 'Window', { parent_element: 'Window' }],
    ['missing point linked-window guard', windowShading('shade', { coordinates: [] }), 'Linked window', 'Window', { parent_element: 'Window' }],
    ['missing parent subtype guard', windowShading('shade', { parent_element: 'Missing', shading_type: 'object' }), 'Shading type', 'overhang', { shading_type: 'overhang', height: undefined, transparency: undefined }],
    ['object subtype guard', windowShading('shade', { shading_type: 'overhang', depth: 2 }), 'Shading type', 'object', { shading_type: 'object', depth: undefined }],
  ] as const)('keeps the %s free of coordinate changes', (_case, shading, label, value, expectedPatch) => {
    const { store } = mount([
      transparentWindow([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }]),
      shading,
    ], ['shade']);
    const originalUpdateElement = store.getState().updateElement;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    act(() => store.setState({ updateElement }));

    fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });

    expect(updateElement).toHaveBeenCalledExactlyOnceWith('shade', expectedPatch, false);
    expect(updateElement.mock.calls[0]?.[1]).not.toHaveProperty('coordinates');
  });

  it('keeps the single-target edit on updateElement with no skip flag', () => {
    const { store } = mount([lighting('single', { efficacy: 90, count: 4, power: 8 })]);
    const originalUpdateElement = store.getState().updateElement;
    const originalUpdateElementsBulk = store.getState().updateElementsBulk;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    const updateElementsBulk = vi.fn((...args: Parameters<typeof originalUpdateElementsBulk>) => originalUpdateElementsBulk(...args));
    act(() => store.setState({ updateElement, updateElementsBulk }));
    enter(input('Efficacy'), '110');
    expect(updateElementsBulk).not.toHaveBeenCalled();
    expect(updateElement).toHaveBeenCalledExactlyOnceWith('single', {
      efficacy: 110,
      count: 4,
      power: 8,
      bulbs: { led: { count: 4, power: 8, efficacy: 110 } },
      extra_json: { _lighting_entry_mode: 'detailed' },
    }, false);
    expect(Object.keys(updateElement.mock.calls[0]?.[1] ?? {})).toEqual([
      'efficacy', 'count', 'power', 'bulbs', 'extra_json',
    ]);
  });

  it('routes a two-target panel edit through ordered per-element updates', () => {
    const { store } = mount([
      lighting('b', { efficacy: 80, count: 2, power: 6 }),
      lighting('a', { efficacy: 90, count: 4, power: 8 }),
    ]);
    const originalUpdateElement = store.getState().updateElement;
    const original = store.getState().updateElementsBulk;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    const updateElementsBulk = vi.fn((...args: Parameters<typeof original>) => original(...args));
    act(() => store.setState({ updateElement, updateElementsBulk }));
    enter(input('Efficacy'), '110');
    expect(updateElementsBulk).not.toHaveBeenCalled();
    expect(updateElement).toHaveBeenCalledTimes(2);
    expect(updateElement.mock.calls.map((call) => [call[0], call[2]])).toEqual([
      ['a', true], ['b', false],
    ]);
    expect(stored<Lighting>(store, 'a')?.efficacy).toBe(110);
    expect(stored<Lighting>(store, 'b')?.efficacy).toBe(110);
  });

  it('keeps ThermalBridgePoint edits top-level and reloadable through CSV', () => {
    const { store } = mount([thermalBridgePoint('point', 4)]);
    const originalUpdateElement = store.getState().updateElement;
    const originalUpdateElementsBulk = store.getState().updateElementsBulk;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    const updateElementsBulk = vi.fn((...args: Parameters<typeof originalUpdateElementsBulk>) => originalUpdateElementsBulk(...args));
    act(() => store.setState({ updateElement, updateElementsBulk }));
    enter(input('Heat transfer coefficient'), '7.5');
    expect(updateElementsBulk).toHaveBeenCalledExactlyOnceWith({
      point: { heat_transfer_coeff: 7.5 },
    });
    expect(updateElement).toHaveBeenCalledExactlyOnceWith(
      'point', { heat_transfer_coeff: 7.5 }, false,
    );
    expect(stored<ThermalBridgePoint>(store, 'point')?.heat_transfer_coeff).toBe(7.5);
    expect(json(store, 'point')).toBe('{"id":"point","type":"ThermalBridgePoint","name":"point","coordinates":[{"x":0,"y":0,"z":0}],"zoneId":"zone","heat_transfer_coeff":7.5,"_v":1}');
    const csv = store.getState().generateCSV();
    expect(csv).toContain(',7.5,');
    const reloaded = createGeometryStore({ defaultDefaultsPath: null });
    reloaded.getState().loadFromCSV(csv);
    const roundTripped = Object.values(reloaded.getState().elementsById)
      .find((element) => element.name === 'point') as ThermalBridgePoint | undefined;
    expect(roundTripped?.type).toBe('ThermalBridgePoint');
    expect(roundTripped?.heat_transfer_coeff).toBe(7.5);
    expect(roundTripped).not.toHaveProperty('heat_transfer_coefficient');
  });

  it('routes a two-target ThermalBridgePoint edit through one bulk patch', () => {
    const { store } = mount([thermalBridgePoint('b', 5), thermalBridgePoint('a', 4)]);
    const originalUpdateElement = store.getState().updateElement;
    const originalUpdateElementsBulk = store.getState().updateElementsBulk;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    const updateElementsBulk = vi.fn((...args: Parameters<typeof originalUpdateElementsBulk>) => originalUpdateElementsBulk(...args));
    act(() => store.setState({ updateElement, updateElementsBulk }));
    enter(input('Heat transfer coefficient'), '7.5');
    expect(updateElementsBulk).toHaveBeenCalledOnce();
    expect(updateElement).toHaveBeenCalledTimes(2);
    expect(updateElement.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['a', { heat_transfer_coeff: 7.5 }, true],
      ['b', { heat_transfer_coeff: 7.5 }, false],
    ]);
    expect(updateElementsBulk.mock.calls[0]?.[0]).toEqual({
      a: { heat_transfer_coeff: 7.5 }, b: { heat_transfer_coeff: 7.5 },
    });
    expect(stored<ThermalBridgePoint>(store, 'a')?.heat_transfer_coeff).toBe(7.5);
    expect(stored<ThermalBridgePoint>(store, 'b')?.heat_transfer_coeff).toBe(7.5);
  });

  it('keeps exact Lighting patch own-properties, detailed-mode semantics and bytes', () => {
    const { store } = mount([
      lighting('direct', {
        efficacy: 90, count: 4, power: 8,
        extra_json: { retained: 'yes', _lighting_entry_mode: 'guided' },
      }),
      lighting('nested', {
        bulbs: { led: { efficacy: 70, count: 2, power: 6 } }, extra_json: { retained: 'nested' },
      }),
    ]);
    const originalUpdateElement = store.getState().updateElement;
    const originalUpdateElementsBulk = store.getState().updateElementsBulk;
    const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
    const updateElementsBulk = vi.fn((...args: Parameters<typeof originalUpdateElementsBulk>) => originalUpdateElementsBulk(...args));
    act(() => store.setState({ updateElement, updateElementsBulk }));
    enter(input('Efficacy'), '110');

    expect(updateElementsBulk).not.toHaveBeenCalled();
    expect(updateElement).toHaveBeenCalledTimes(2);
    const patches = updateElement.mock.calls.map((call) => call[1]);
    expect(patches).toHaveLength(2);
    for (const patch of patches) {
      expect(Object.keys(patch)).toEqual(['efficacy', 'count', 'power', 'bulbs', 'extra_json']);
      expect(Object.prototype.hasOwnProperty.call(patch, 'count')).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(patch, 'power')).toBe(true);
      expect((patch as { extra_json?: Record<string, unknown> }).extra_json?._lighting_entry_mode)
        .toBe('detailed');
    }
    expect(store.getState().elementsById.direct).toMatchObject({
      efficacy: 110, count: 4, power: 8,
      bulbs: { led: { count: 4, power: 8, efficacy: 110 } },
      extra_json: { retained: 'yes', _lighting_entry_mode: 'detailed' },
    });
    expect(store.getState().elementsById.nested).toMatchObject({
      efficacy: 110, count: 2, power: 6,
      bulbs: { led: { count: 2, power: 6, efficacy: 110 } },
      extra_json: { retained: 'nested', _lighting_entry_mode: 'detailed' },
    });
    expect(json(store, 'direct')).toBe('{"id":"direct","type":"Lighting","name":"direct","coordinates":[{"x":0,"y":0,"z":0}],"efficacy":110,"count":4,"power":8,"extra_json":{"retained":"yes","_lighting_entry_mode":"detailed"},"bulbs":{"led":{"count":4,"power":8,"efficacy":110}},"_v":1}');
    expect(json(store, 'nested')).toBe('{"id":"nested","type":"Lighting","name":"nested","coordinates":[{"x":0,"y":0,"z":0}],"bulbs":{"led":{"count":2,"power":6,"efficacy":110}},"extra_json":{"retained":"nested","_lighting_entry_mode":"detailed"},"efficacy":110,"count":2,"power":6,"_v":1}');
    enter(input('Number of lamps'), '5');
    expect(stored<Lighting>(store, 'direct')?.count).toBe(5);
    expect(store.getState().elementsById.direct?.extra_json?._lighting_entry_mode).toBe('detailed');
  });

  it('does not add detailed-mode metadata for a count-only edit, but does for power', () => {
    const countMount = mount([
      lighting('count-only', { efficacy: 90, count: 4, power: 8, extra_json: { retained: true } }),
    ]);
    enter(input('Number of lamps'), '5');
    expect(countMount.store.getState().elementsById['count-only']?.extra_json)
      .toEqual({ retained: true });

    cleanup();
    const powerMount = mount([
      lighting('power-only', { efficacy: 90, count: 4, power: 8, extra_json: { retained: true } }),
    ]);
    enter(input('Power (W)'), '9');
    expect(powerMount.store.getState().elementsById['power-only']?.extra_json)
      .toEqual({ retained: true, _lighting_entry_mode: 'detailed' });

    cleanup();
    const efficacyMount = mount([
      lighting('efficacy-only', { efficacy: 90, count: 4, power: 8, extra_json: { retained: true } }),
    ]);
    enter(input('Efficacy'), '100');
    expect(efficacyMount.store.getState().elementsById['efficacy-only']?.extra_json)
      .toEqual({ retained: true, _lighting_entry_mode: 'detailed' });
  });

  it('keeps exact Lighting count and power patches, nested siblings and bytes', () => {
    const countMount = mount([
      lighting('count', {
        efficacy: null, count: 4, power: undefined,
        bulbs: { led: { efficacy: 80, count: 2, power: 6 } },
        extra_json: { retained: 'count' },
      }),
    ]);
    const countOriginal = countMount.store.getState().updateElement;
    const countUpdate = vi.fn((...args: Parameters<typeof countOriginal>) => countOriginal(...args));
    act(() => countMount.store.setState({ updateElement: countUpdate }));
    enter(input('Number of lamps'), '5.4');
    expect(countUpdate).toHaveBeenCalledExactlyOnceWith('count', {
      count: 5,
      efficacy: 80,
      power: 6,
      bulbs: { led: { count: 5, power: 6, efficacy: 80 } },
    }, false);
    expect(Object.keys(countUpdate.mock.calls[0]?.[1] ?? {})).toEqual([
      'count', 'efficacy', 'power', 'bulbs',
    ]);
    expect(json(countMount.store, 'count')).toBe('{"id":"count","type":"Lighting","name":"count","coordinates":[{"x":0,"y":0,"z":0}],"efficacy":80,"count":5,"power":6,"bulbs":{"led":{"count":5,"power":6,"efficacy":80}},"extra_json":{"retained":"count"},"_v":1}');

    cleanup();
    const powerMount = mount([
      lighting('power', {
        efficacy: undefined, count: null, power: 8,
        bulbs: { led: { efficacy: 80, count: 2, power: 6 } },
        extra_json: { retained: 'power' }, zoneId: 'zone',
      }),
    ]);
    const powerOriginal = powerMount.store.getState().updateElement;
    const powerUpdate = vi.fn((...args: Parameters<typeof powerOriginal>) => powerOriginal(...args));
    act(() => powerMount.store.setState({ updateElement: powerUpdate }));
    enter(input('Power (W)'), '9');
    expect(powerUpdate).toHaveBeenCalledExactlyOnceWith('power', {
      power: 9,
      efficacy: 80,
      count: 2,
      bulbs: { led: { count: 2, power: 9, efficacy: 80 } },
      extra_json: { retained: 'power', _lighting_entry_mode: 'detailed' },
    }, false);
    expect(Object.keys(powerUpdate.mock.calls[0]?.[1] ?? {})).toEqual([
      'power', 'efficacy', 'count', 'bulbs', 'extra_json',
    ]);
    expect(json(powerMount.store, 'power')).toBe('{"id":"power","type":"Lighting","name":"power","coordinates":[{"x":0,"y":0,"z":0}],"efficacy":80,"count":2,"power":9,"bulbs":{"led":{"count":2,"power":9,"efficacy":80}},"extra_json":{"retained":"power","_lighting_entry_mode":"detailed"},"zoneId":"zone","_v":1}');

    const csv = powerMount.store.getState().generateCSV();
    const reloaded = createGeometryStore({ defaultDefaultsPath: null });
    reloaded.getState().loadFromCSV(csv);
    const roundTripped = Object.values(reloaded.getState().elementsById)
      .find((element) => element.name === 'power') as Lighting | undefined;
    expect(roundTripped).toMatchObject({ efficacy: 80, count: 2, power: 9 });
    expect(roundTripped?.bulbs).toBeUndefined();
    expect(roundTripped?.extra_json).toEqual({
      retained: 'power', _lighting_entry_mode: 'detailed',
    });
  });

  it('keeps reversed multi-target Lighting efficacy, count and power routes, patch bytes and CSV reloads', () => {
    const cases = [
      {
        field: 'Efficacy', raw: '110',
        aPatch: {
          efficacy: 110, count: 4, power: 8,
          bulbs: { led: { count: 4, power: 8, efficacy: 110 } },
          extra_json: { _lighting_entry_mode: 'detailed' },
        },
        bPatch: {
          efficacy: 110, count: 2, power: 6,
          bulbs: { led: { count: 2, power: 6, efficacy: 110 } },
          extra_json: { _lighting_entry_mode: 'detailed' },
        },
        aValues: { efficacy: 110, count: 4, power: 8 },
        bValues: { efficacy: 110, count: 2, power: 6 },
        metadata: { _lighting_entry_mode: 'detailed' },
      },
      {
        field: 'Number of lamps', raw: '5.4',
        aPatch: {
          count: 5, efficacy: 90, power: 8,
          bulbs: { led: { count: 5, power: 8, efficacy: 90 } },
        },
        bPatch: {
          count: 5, efficacy: 80, power: 6,
          bulbs: { led: { count: 5, power: 6, efficacy: 80 } },
        },
        aValues: { efficacy: 90, count: 5, power: 8 },
        bValues: { efficacy: 80, count: 5, power: 6 },
        metadata: undefined,
      },
      {
        field: 'Power (W)', raw: '9',
        aPatch: {
          power: 9, efficacy: 90, count: 4,
          bulbs: { led: { count: 4, power: 9, efficacy: 90 } },
          extra_json: { _lighting_entry_mode: 'detailed' },
        },
        bPatch: {
          power: 9, efficacy: 80, count: 2,
          bulbs: { led: { count: 2, power: 9, efficacy: 80 } },
          extra_json: { _lighting_entry_mode: 'detailed' },
        },
        aValues: { efficacy: 90, count: 4, power: 9 },
        bValues: { efficacy: 80, count: 2, power: 9 },
        metadata: { _lighting_entry_mode: 'detailed' },
      },
    ] as const;

    for (const testCase of cases) {
      cleanup();
      const { store } = mount([
        lighting('b', { efficacy: 80, count: 2, power: 6, zoneId: 'zone' }),
        lighting('a', { efficacy: 90, count: 4, power: 8, zoneId: 'zone' }),
      ]);
      const originalUpdateElement = store.getState().updateElement;
      const originalUpdateElementsBulk = store.getState().updateElementsBulk;
      const updateElement = vi.fn((...args: Parameters<typeof originalUpdateElement>) => originalUpdateElement(...args));
      const updateElementsBulk = vi.fn((...args: Parameters<typeof originalUpdateElementsBulk>) => originalUpdateElementsBulk(...args));
      act(() => store.setState({ updateElement, updateElementsBulk }));

      enter(input(testCase.field), testCase.raw);
      expect(updateElementsBulk, testCase.field).not.toHaveBeenCalled();
      expect(updateElement, testCase.field).toHaveBeenCalledTimes(2);
      expect(updateElement).toHaveBeenNthCalledWith(1, 'a', testCase.aPatch, true);
      expect(updateElement).toHaveBeenNthCalledWith(2, 'b', testCase.bPatch, false);
      expect(JSON.stringify(updateElement.mock.calls[0]?.[1])).toBe(JSON.stringify(testCase.aPatch));
      expect(JSON.stringify(updateElement.mock.calls[1]?.[1])).toBe(JSON.stringify(testCase.bPatch));
      expect(store.getState().elementsById.a).toMatchObject(testCase.aValues);
      expect(store.getState().elementsById.b).toMatchObject(testCase.bValues);

      const csv = store.getState().generateCSV();
      const reloaded = createGeometryStore({ defaultDefaultsPath: null });
      reloaded.getState().loadFromCSV(csv);
      for (const [id, values] of [['a', testCase.aValues], ['b', testCase.bValues]] as const) {
        const roundTripped = Object.values(reloaded.getState().elementsById)
          .find((element) => element.name === id) as Lighting | undefined;
        expect(roundTripped, `${testCase.field} ${id}`).toMatchObject(values);
        expect(roundTripped?.bulbs).toBeUndefined();
        expect(roundTripped?.extra_json).toEqual(testCase.metadata);
      }
    }
  });

  it('keeps live drafts isolated by field key', () => {
    mount([
      lighting('a', { efficacy: 90, count: 4, power: 8 }),
      lighting('b', { efficacy: 80, count: 2, power: 6 }),
    ]);
    fireEvent.focus(input('Efficacy'));
    fireEvent.change(input('Efficacy'), { target: { value: 'draft' } });
    expect(input('Efficacy')).toHaveValue('draft');
    expect(input('Power (W)')).toHaveValue('');
  });

  it('distinguishes null, undefined and omitted siblings and round-trips the persistence key', () => {
    const { store } = mount([
      lighting('null-siblings', {
        efficacy: 90, count: null, power: null, bulbs: {}, extra_json: { retained: true }, zoneId: 'zone',
      }),
      lighting('undefined-siblings', {
        efficacy: 90, count: undefined, power: undefined, bulbs: {}, extra_json: { retained: true }, zoneId: 'zone',
      }),
      lighting('omitted-siblings', { efficacy: 90, bulbs: {}, extra_json: { retained: true }, zoneId: 'zone' }),
    ]);
    enter(input('Efficacy'), '110');
    for (const id of ['null-siblings', 'undefined-siblings', 'omitted-siblings']) {
      const edited = stored<Lighting>(store, id);
      expect(edited).toBeDefined();
      expect(edited).not.toHaveProperty('count', null);
      expect(edited).not.toHaveProperty('power', null);
      expect(Object.prototype.hasOwnProperty.call(edited, 'count')).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(edited, 'power')).toBe(true);
      expect(edited?.count).toBeUndefined();
      expect(edited?.power).toBeUndefined();
    }
    const csv = store.getState().generateCSV();
    expect(csv).toContain('""_lighting_entry_mode"":""detailed""');
    const reloaded = createGeometryStore({ defaultDefaultsPath: null });
    reloaded.getState().loadFromCSV(csv);
    const roundTripped = Object.values(reloaded.getState().elementsById)
      .find((element) => element.name === 'null-siblings') as Lighting | undefined;
    expect(roundTripped?.extra_json).toMatchObject({ retained: true, _lighting_entry_mode: 'detailed' });
    const editedNull = store.getState().elementsById['null-siblings'];
    expect(roundTripped?.count).toBeUndefined();
    expect(roundTripped?.power).toBeUndefined();
    expect(JSON.stringify(roundTripped?.extra_json)).toBe(JSON.stringify(editedNull?.extra_json));
  });

  it.each([
    ['efficacy', 'Efficacy'],
    ['count', 'Number of lamps'],
    ['power', 'Power (W)'],
  ] as const)('keeps exact %s direct/LED precedence without incandescent fall-through', (field, label) => {
    const cases: Array<[
      string,
      number | null | undefined | 'omitted',
      number | null | undefined | 'omitted',
      string,
    ]> = [
      ['direct value', 120, 80, '120'],
      ['direct null', null, 80, '80'],
      ['direct own undefined', undefined, 80, '80'],
      ['direct omitted', 'omitted', 80, '80'],
      ['direct NaN', Number.NaN, 80, '80'],
      ['LED null', 'omitted', null, ''],
      ['LED own undefined', 'omitted', undefined, ''],
      ['LED omitted', 'omitted', 'omitted', ''],
      ['LED NaN', 'omitted', Number.NaN, ''],
    ];
    for (const [caseName, direct, led, expected] of cases) {
      cleanup();
      mount([lighting(`${field}-${caseName}`, {
        ...(direct === 'omitted' ? {} : { [field]: direct }),
        bulbs: {
          led: led === 'omitted' ? {} : { [field]: led },
          incandescent: { [field]: 60 },
        },
      })]);
      expect(input(label), caseName).toHaveValue(expected);
    }

    cleanup();
    mount([lighting(`${field}-incandescent-only`, {
      bulbs: { incandescent: { [field]: 60 } },
    })]);
    expect(input(label)).toHaveValue('60');
  });

  it('groups one multi-element edit into one undo step and restores both elements', () => {
    vi.useFakeTimers();
    const { store } = mount([
      // History entries are the saved CSV, so the fixture must be exportable.
      lighting('a', { efficacy: 90, count: 4, power: 8, zoneId: 'zone' }),
      lighting('b', { efficacy: 80, count: 2, power: 6, zoneId: 'zone' }),
    ]);
    act(() => store.getState().saveToHistory('fixture baseline'));
    enter(input('Efficacy'), '110');
    expect(store.getState().history).toHaveLength(1);
    act(() => vi.advanceTimersByTime(350));
    expect(store.getState().history).toHaveLength(2);
    expect(store.getState().canUndo).toBe(true);
    act(() => store.getState().undo());
    expect(stored<Lighting>(store, 'a')?.efficacy).toBe(90);
    expect(stored<Lighting>(store, 'b')?.efficacy).toBe(80);
  });
});

describe('host opening fields on several windows', () => {
  it('shows what they share, marks what differs, and writes each window in one undo step', () => {
    vi.useFakeTimers();
    const glazing = (id: string, extra_json: Record<string, unknown>) => ({
      id, type: 'BuildingElementTransparent', name: id, zoneId: 'zone', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      width: 1, height: 1, base_height: 1, area: 1, extra_json,
    }) as Element;
    const contributions = defineGeometryInspectorContributions({ openingFields: { render: ({ element, mixed, elements, multiple, onPatchExtraJson }) =>
      <button type="button" onClick={() => onPatchExtraJson((current, target) => ({ ...current, _opens: `for ${String(target?.id)}` }))}>
        {`${String(multiple)} ${elements?.length} ${JSON.stringify(element.extra_json)} ${mixed?.join(',')}`}
      </button> } });
    const { store } = mount([glazing('a', { _style: 'sash', _kind: 'window' }), glazing('b', { _style: 'sash', _kind: 'door' })],
      undefined, resources, contributions);
    act(() => store.getState().saveToHistory('fixture baseline'));
    fireEvent.click(screen.getByRole('button', { name: 'true 2 {"_style":"sash"} _kind' }));
    expect(store.getState().elementsById.a?.extra_json).toMatchObject({ _style: 'sash', _kind: 'window', _opens: 'for a' });
    expect(store.getState().elementsById.b?.extra_json).toMatchObject({ _style: 'sash', _kind: 'door', _opens: 'for b' });
    act(() => vi.advanceTimersByTime(350));
    expect(store.getState().history).toHaveLength(2);
    act(() => store.getState().undo());
    expect(store.getState().elementsById.a?.extra_json).not.toHaveProperty('_opens');
    expect(store.getState().elementsById.b?.extra_json).not.toHaveProperty('_opens');
  });
});

describe('R6 MultiSelect parity fence — assembly seam', () => {
  registerFakeAssemblyFabric();
  // The layers picker shows on Layers, as in the one-element form.
  const onLayers = async () => fireEvent.click(within(await screen.findByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'Layers' }));

  it('loads a host assembly and applies its exact envelope to every selected fabric element', async () => {
    const user = userEvent.setup();
    const { store } = mount(
      [
        { ...fabric('wall-a'), extra_json: { retained: 'a' } } as Element,
        { ...fabric('wall-b'), extra_json: { retained: 'b' } } as Element,
      ],
      undefined,
      resolvedAssemblyResources,
    );

    await onLayers();
    const trigger = await screen.findByRole('button', { name: 'Search assemblies' });
    expect(trigger).not.toBeDisabled();
    await user.click(trigger);
    expect(screen.getByRole('option', { name: /200mm test board/ })).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText('Filter');
    await waitFor(() => expect(screen.getByRole('listbox').parentElement).toHaveStyle({ pointerEvents: 'auto' }));
    await user.type(searchInput, '100mm');
    expect(screen.queryByRole('option', { name: /200mm test board/ })).not.toBeInTheDocument();
    const option = await screen.findByRole('option', { name: /100mm test board/ });
    await user.click(option);

    for (const [id, retained] of [['wall-a', 'a'], ['wall-b', 'b']] as const) {
      const extraJson = store.getState().elementsById[id]?.extra_json;
      const envelope = extraJson?.vulcan_assembly_v1 as { appliedAt?: unknown } | undefined;
      expect(envelope?.appliedAt).toEqual(expect.any(String));
      expect(new Date(envelope?.appliedAt as string).toISOString()).toBe(envelope?.appliedAt);
      expect(extraJson).toStrictEqual({
        retained,
        // Derived from the layers, not stored: the apply clears stored ones.
        u_value: undefined,
        thermal_resistance_construction: undefined,
        construction_basis: 'full',
        mass_distribution_class: 'D: Mass equally distributed',
        areal_heat_capacity: 'Light',
        wall_layers: undefined, // an existing wall's edited layers: the build-up replaces them
        vulcan_assembly_v1: {
          schemaVersion: 1,
          assemblyId: 'test.wall',
          assemblySnapshot: {
            elementMode: 'BuildingElementOpaque',
            pitchDegrees: 90,
            layers: [{
              kind: 'solid',
              materialId: 'test.board',
              thickness_m: 0.1,
              repeatingBridges: undefined,
              // The applied layer stores its material's properties, so the model carries them.
              lambda_W_mK: 0.2,
              density_kg_m3: 800,
              specific_heat_J_kg_K: 1000,
            }],
          },
          appliedAt: envelope?.appliedAt,
          massDistributionClass: 'D: Mass equally distributed',
          arealHeatCapacity_J_m2K: 80000,
          arealHeatCapacityWrittenToElement_J_m2K: 75000,
        },
      });
      const layers = (envelope as {
        assemblySnapshot?: { layers?: Array<Record<string, unknown>> };
      } | undefined)?.assemblySnapshot?.layers;
      expect(Object.prototype.hasOwnProperty.call(layers?.[0], 'repeatingBridges')).toBe(true);
    }
  });

  it('applies the picked layers to every selected wall in one undo step; each option shows its U', async () => {
    const walls = ['a', 'b', 'c', 'd'].map((id) => ({ ...fabric(`wall-${id}`), zoneId: 'zone' }) as Element);
    const { store } = mount(walls, undefined, resolvedAssemblyResources);
    act(() => store.getState().saveToHistory('fixture baseline'));
    await onLayers();
    expect(fieldLabels()).toContain('Layers');
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies' }));
    const option = screen.getByRole('option', { name: /100mm test board/ });
    expect(within(option).getByText('1.50')).toBeInTheDocument();
    fireEvent.click(option);
    for (const wall of walls) {
      expect(store.getState().elementsById[wall.id]?.extra_json).toMatchObject({ vulcan_assembly_v1: { assemblyId: 'test.wall' } });
    }
    expect(screen.getByRole('button', { name: '100mm test board' })).toBeInTheDocument();
    await waitFor(() => expect(store.getState().history).toHaveLength(2));
    act(() => store.getState().undo());
    for (const wall of walls) {
      expect(store.getState().elementsById[wall.id]?.extra_json?.vulcan_assembly_v1).toBeUndefined();
    }
  });

  it('offers a build-up that lacks a material with no U, and applies it with its layer', async () => {
    const { store } = mount([fabric('wall-a'), fabric('wall-b')], undefined, { ...resolvedAssemblyResources, readText: async (path: string) => (
      assemblyDocuments[path]!.replaceAll('"materialId":"test.board"', '"materialId":"user:mat:gone"')) });
    await onLayers();
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies' }));
    const option = screen.getByRole('option', { name: /100mm layer/ });
    expect(option).not.toHaveTextContent(/\d\.\d\d|Infinity/);
    fireEvent.click(option);
    for (const id of ['wall-a', 'wall-b']) {
      expect(store.getState().elementsById[id]?.extra_json).toMatchObject({ vulcan_assembly_v1: { assemblyId: 'test.wall', assemblySnapshot: { layers: [{ materialId: '' }] } } });
    }
  });

  it('Layers brings back the layers a typed U set aside, and a pick then applies to every wall', async () => {
    const typed = {
      ...fabric('typed'), zoneId: 'zone',
      extra_json: { u_value: 0.3, _vulcan_assembly_v1_overridden: {
        schemaVersion: 1, assemblyId: 'distractor.wall', appliedAt: '2026-11-18T00:00:00.000Z', thermalResistanceConstruction_m2K_W: 1,
      } },
    } as Element;
    const plain = { ...fabric('plain'), zoneId: 'zone' } as Element;
    const { store } = mount([typed, plain], undefined, resolvedAssemblyResources);
    await onLayers();
    const typedExtra = () => store.getState().elementsById.typed?.extra_json as Record<string, unknown>;
    expect(typedExtra().u_value).toBeUndefined();
    expect(typedExtra().vulcan_assembly_v1).toMatchObject({ assemblyId: 'distractor.wall' });
    expect(typedExtra()._vulcan_assembly_v1_overridden).toBeUndefined();
    fireEvent.click(await screen.findByRole('button', { name: '2 values' }));
    fireEvent.click(screen.getByRole('option', { name: /100mm test board/ }));
    expect(typedExtra().vulcan_assembly_v1).toMatchObject({ assemblyId: 'test.wall' });
    expect(store.getState().elementsById.plain?.extra_json).toMatchObject({ vulcan_assembly_v1: { assemblyId: 'test.wall' } });
  });

  it('a pick on new-build walls with a typed U applies the build-up: an explicit pick replaces the U', async () => {
    const typed = { ...fabric('typed'), zoneId: 'zone', extra_json: { u_value: 0.3 } } as Element;
    const { store } = mount([typed, { ...fabric('plain'), zoneId: 'zone' } as Element], undefined, resolvedAssemblyResources);
    await onLayers();
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies' }));
    fireEvent.click(screen.getByRole('option', { name: /100mm test board/ }));
    expect(store.getState().elementsById.typed?.extra_json).toMatchObject({ vulcan_assembly_v1: { assemblyId: 'test.wall' } });
    expect((store.getState().elementsById.typed?.extra_json as Record<string, unknown>).u_value).toBeUndefined();
    expect((store.getState().elementsById.typed?.extra_json as Record<string, unknown>)._vulcan_assembly_v1_overridden).toBeUndefined();
  });

  it('offers only layers that fit every selected element, and no picker when none fits', async () => {
    // Both are sloped surfaces: a 30° roof and a 70° mansard slope, which the wall library fits.
    const roof = { ...fabric('roof'), pitch: 30 } as Element;
    const mansard = { ...fabric('mansard'), pitch: 70 } as Element;
    mount([roof, mansard], undefined, resolvedAssemblyResources);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(fieldLabels()).not.toContain('Layers');
    expect(screen.queryByRole('button', { name: 'Search assemblies' })).not.toBeInTheDocument();
    expect(input('U-value')).toBeInTheDocument();
  });

  it('reads "2 values" when the selected elements carry different layers, and lists them by name', async () => {
    const withAssembly = (id: string, assemblyId: string) =>
      ({ ...fabric(id), extra_json: { vulcan_assembly_v1: {
        schemaVersion: 1, assemblyId, appliedAt: '2026-11-18T00:00:00.000Z', thermalResistanceConstruction_m2K_W: 0.5,
        assemblySnapshot: { elementMode: 'BuildingElementOpaque', pitchDegrees: 90, layers: [{ kind: 'solid', materialId: 'test.board', thickness_m: assemblyId === 'test.wall' ? 0.1 : 0.2 }] },
      } } }) as Element;
    const { store } = mount([withAssembly('a', 'test.wall'), withAssembly('b', 'distractor.wall')], undefined, resolvedAssemblyResources);
    expect(await screen.findByRole('button', { name: '2 values' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Layers' }));
    const rows = within(screen.getByRole('list', { name: 'Values of Layers' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual(['b200mm test boardUse for all', 'a100mm test boardUse for all']);
    fireEvent.click(within(rows[1]!).getByRole('button', { name: /^Use for all/ }));
    expect(['a', 'b'].map((id) => (store.getState().elementsById[id]?.extra_json as { vulcan_assembly_v1?: { assemblyId?: string } }).vulcan_assembly_v1?.assemblyId))
      .toEqual(['test.wall', 'test.wall']);
  });

  /** A wall with its own layers, as the element form writes them: 100 mm of board with studs unless given. */
  const ownLayers = (thickness_m: number, extra: Record<string, unknown> = {}) => ({
    ...extra,
    vulcan_assembly_v1: {
      schemaVersion: 1, assemblyId: 'calculator:layered', appliedAt: '2026-12-01T00:00:00.000Z',
      assemblySnapshot: { elementMode: 'BuildingElementOpaque', pitchDegrees: 90, layers: [{
        kind: 'solid', materialId: 'test.board', thickness_m, lambda_W_mK: 0.2, density_kg_m3: 800, specific_heat_J_kg_K: 1000,
        repeatingBridges: [{ id: 'studs', bridgeMaterialId: 'test.board', definition: { mode: 'framing_fraction', framingFraction: 0.15 }, lambda_W_mK: 0.2, density_kg_m3: 800, specific_heat_J_kg_K: 1000 }],
      }] },
      annexF_v1: { fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.002, invertedRoof: false, p_mm_per_day: 2.5, f_times_x: 0.04 },
    },
  });
  const rowsOf = (label: string) => within(screen.getByRole('list', { name: `Values of ${label}` })).getAllByRole('listitem');
  const layersOf = (store: GeometryStoreApi, id: string) => (store.getState().elementsById[id]?.extra_json as {
    vulcan_assembly_v1?: { assemblyId?: string; annexF_v1?: Record<string, unknown>; assemblySnapshot?: { layers?: { thickness_m?: number; repeatingBridges?: unknown[] }[] } };
  }).vulcan_assembly_v1;

  it('Use for all gives every wall the own layers beside it, with their studs, fasteners and heat capacity, in one undo step', async () => {
    const walls = [
      { ...fabric('own'), zoneId: 'zone', extra_json: ownLayers(0.1) }, { ...fabric('blank'), zoneId: 'zone', extra_json: {} }, { ...fabric('blank-2'), zoneId: 'zone', extra_json: {} },
      { ...fabric('typed'), zoneId: 'zone', extra_json: { u_value: 0.3, areal_heat_capacity: 'Heavy', mass_distribution_class: 'E: Mass concentrated at external side' } }, { ...fabric('other'), zoneId: 'zone', extra_json: ownLayers(0.2) },
    ] as Element[];
    const { store } = mount(walls, undefined, resolvedAssemblyResources);
    act(() => store.getState().saveToHistory('fixture baseline'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Thermal values from' }));
    // One line for each value. A line with no value has no "Use for all": the switch above it sets the method.
    expect(rowsOf('Thermal values from').map((row) => row.textContent)).toEqual([
      'blank, blank-2U-value: not stated', 'otherLayers: Own layersUse for all', 'ownLayers: Own layersUse for all', 'typedU-value: 0.3Use for all']);
    // The hint names each typed value that goes, also one that the layers replace; not what the other wall's own layers wrote.
    const use = within(rowsOf('Thermal values from')[2]!).getByRole('button', { name: /^Use for all/ });
    expect(use).toHaveAccessibleName('Use for all: Layers: Own layers. Clears U-value on 1 of 5, heat capacity per area on 1 of 5, mass distribution on 1 of 5.');
    fireEvent.click(use);
    expect(document.activeElement?.className).toBe('multi-select-panel');
    for (const { id } of walls) {
      expect(layersOf(store, id)).toMatchObject({
        assemblyId: 'calculator:layered', annexF_v1: { fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.002 },
        assemblySnapshot: { layers: [{ thickness_m: 0.1, repeatingBridges: [{ definition: { framingFraction: 0.15 } }] }] },
      });
    }
    for (const id of ['blank', 'typed', 'other']) {
      const extra = store.getState().elementsById[id]?.extra_json as Record<string, unknown>;
      expect(extra).toMatchObject({ areal_heat_capacity: 'Light', mass_distribution_class: 'D: Mass equally distributed' });
      expect(extra.u_value).toBeUndefined();
    }
    // The Layers row then names them, in words.
    expect(screen.getByRole('button', { name: 'Own layers' })).toBeInTheDocument();
    await waitFor(() => expect(store.getState().history).toHaveLength(2));
    act(() => store.getState().undo());
    expect(walls.map(({ id }) => layersOf(store, id)?.assemblySnapshot?.layers?.[0]?.thickness_m)).toEqual([0.1, undefined, undefined, undefined, 0.2]);
    expect((store.getState().elementsById.typed?.extra_json as Record<string, unknown>).u_value).toBe(0.3);
  });

  it('Use for all on a U-value gives the other walls that U-value', async () => {
    const { store } = mount([{ ...fabric('a'), extra_json: { u_value: 0.18 } }, { ...fabric('b'), extra_json: { u_value: 0.21 } },
      { ...fabric('own'), extra_json: ownLayers(0.1) }] as Element[], undefined, resolvedAssemblyResources);
    fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Thermal values from' }));
    fireEvent.click(screen.getByRole('button', { name: /^Use for all: U-value: 0\.21\./ }));
    expect(['a', 'b', 'own'].map((id) => (store.getState().elementsById[id]?.extra_json as Record<string, unknown>).u_value)).toEqual([0.21, 0.21, 0.21]);
    expect(layersOf(store, 'own')).toBeUndefined();
  });

  it('the Layers row tells own layers apart, and Use for all gives them to the others', async () => {
    const { store } = mount([{ ...fabric('a'), extra_json: ownLayers(0.1) }, { ...fabric('b'), extra_json: ownLayers(0.2) }] as Element[], undefined, resolvedAssemblyResources);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Layers' }));
    fireEvent.click(within(rowsOf('Layers').find((row) => row.textContent?.startsWith('b'))!).getByRole('button', { name: /^Use for all/ }));
    expect(['a', 'b'].map((id) => layersOf(store, id)?.assemblySnapshot?.layers?.[0]?.thickness_m)).toEqual([0.2, 0.2]);
  });

  it('Use for all on a mass distribution leaves out a wall whose layers give its own, and says so', async () => {
    const mass = 'D: Mass equally distributed';
    const { store } = mount([{ ...fabric('a'), extra_json: { u_value: 0.3, mass_distribution_class: 'E: Mass concentrated at external side' } }, { ...fabric('b'), extra_json: { u_value: 0.3 } },
      { ...fabric('own'), extra_json: { mass_distribution_class: mass, vulcan_assembly_v1: { ...ownLayers(0.1).vulcan_assembly_v1, massDistributionClass: mass } } }] as Element[], undefined, resolvedAssemblyResources);
    fireEvent.click(screen.getByRole('button', { name: /^Show the \d values of Mass distribution/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use for 2 of 3: E: External side. Leaves out own: its layers give its own.' }));
    expect((store.getState().elementsById.b?.extra_json as Record<string, unknown>).mass_distribution_class).toBe('E: Mass concentrated at external side');
    expect(layersOf(store, 'own')?.assemblySnapshot?.layers).toHaveLength(1);
    expect((store.getState().elementsById.own?.extra_json as Record<string, unknown>).mass_distribution_class).toBe(mass);
  });

  it('surfaces a host assembly load failure without hiding the fabric controls', async () => {
    mount([fabric('wall')], undefined, rejectedAssemblyResources);

    expect(input('U-value')).not.toBeDisabled();
    expect(input('U-value')).toHaveValue('');
    await onLayers();
    expect(await screen.findByText('The build-up library did not load: Vulcan could not read it. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Loading assemblies' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Mass distribution' }))
      .not.toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Heat capacity per area' }))
      .not.toBeDisabled();
  });

  it('keeps assembly controls host-neutral and hidden for non-fabric selections', () => {
    mount([lighting('light', { efficacy: 90, count: 4, power: 8 })]);
    expect(screen.queryByText('Layers')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Library' })).not.toBeInTheDocument();
    cleanup();
    mount([thermalBridgePoint('point')]);
    expect(screen.queryByText('Layers')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Library' })).not.toBeInTheDocument();
    cleanup();
    mount([fabric('wall')]);
    expect(screen.getByText('Layers')).toBeInTheDocument();
    // The Assembly picker applies to every selected element; no calculator for the first one alone.
    expect(screen.queryByRole('button', { name: 'Library' })).not.toBeInTheDocument();
  });
});

describe('the party wall lining row', () => {
  const REASON = 'Select only party walls whose cavity takes a lining: unfilled, or filled and unsealed.';
  const partyWall = (id: string, cavity?: string): Element => ({
    id, type: 'BuildingElementPartyWall', name: id, zoneId: 'zone',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }], width: 2, height: 2, area: 4, pitch: 90,
    extra_json: cavity ? { party_wall_cavity_type: cavity } : {},
  } as Element);

  it('is open while every selected party wall takes a lining, and disabled with the reason when one does not', () => {
    const lined = mount([partyWall('a', 'unfilled_sealed'), partyWall('b', 'filled_unsealed')]);
    expect(screen.getByRole('combobox', { name: 'Party wall lining type' })).toBeEnabled();
    expect(screen.queryByText(REASON)).toBeNull();
    lined.unmount();
    mount([partyWall('a', 'unfilled_sealed'), partyWall('b', 'solid')]);
    expect(screen.getByRole('combobox', { name: 'Party wall lining type' })).toBeDisabled();
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });
});
