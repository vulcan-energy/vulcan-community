// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fhs from '../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../geometry/types';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { isSecurityRiskChosen } from '../../lib/windowSecurityRisk';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { DirectAdvancedFields } from '../DirectAdvancedFields';
import { defineGeometryInspectorContributions, type GeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { ElementCreator } from '../ElementCreator';
import { buildSemiDetachedWithDormer } from '../../geometry/__fixtures__/semiDetachedWithDormer';
import { WindowPartListControl } from '../jsonformsRenderers';

afterEach(cleanup);

const physicalItems = {
  type: 'object',
  required: ['free_area_height', 'mid_height', 'max_window_open_area'],
  properties: {
    free_area_height: { type: 'number', minimum: 0, maximum: 100 },
    mid_height: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
    max_window_open_area: { type: 'number', minimum: 0, maximum: 100 },
  },
};
const legacyItems = {
  type: 'object',
  required: ['mid_height_air_flow_path'],
  properties: { mid_height_air_flow_path: { type: 'number', minimum: 0, maximum: 100 } },
};
const listSchema = (items: unknown) => ({ properties: { window_part_list: { type: 'array', items } } });
const port = (items: unknown): GeometrySchemaPort => ({
  ...unavailableGeometrySchemaPort,
  availability: 'available',
  getRootSchema: () => listSchema(items),
  getElementSubschema: () => listSchema(items),
  getSchemaSubtypeForElementData: () => undefined,
  getConditionalRequiredFields: () => [],
  validateProperty: () => ({ valid: true }),
  findParameter: () => null,
});

const part = (mid: number) => ({ free_area_height: 0.5, mid_height: mid, max_window_open_area: 0.4 });
const windowElement = (extra?: Record<string, unknown>, overrides: Partial<BuildingElementTransparent> = {}) => ({
  id: 'window-1',
  name: 'Window',
  type: 'BuildingElementTransparent',
  zoneId: 'zone-1',
  floorId: '0',
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
  width: 1,
  height: 1,
  area: 1,
  pitch: 90,
  base_height: 1,
  frame_area_fraction: 0.2,
  free_area_height: 0.95,
  mid_height: 1.65,
  max_window_open_area: 0.8,
  extra_json: extra,
  ...overrides,
}) as unknown as BuildingElementTransparent;

function mount(element: Element, items: unknown, onChange = vi.fn(), selected = true) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  act(() => store.setState({
    selection: selected ? { type: 'element', id: element.id } : null,
    elementsById: { [element.id]: element },
    elementIds: [element.id],
  }));
  const data = (element.extra_json ?? {}) as Record<string, unknown>;
  render(
    <GeometryEditorServicePortsProvider schemaPort={port(items)} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <DirectAdvancedFields
          schema={listSchema(items)}
          data={data}
          config={{ elementType: 'BuildingElementTransparent', schemaPort: port(items) }}
          layout={{ type: 'Control', scope: '#/properties/window_part_list', label: 'Window Part List' }}
          onDataChange={onChange}
        />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const stored = (store: ReturnType<typeof createGeometryStore>) =>
  store.getState().elementsById['window-1'] as BuildingElementTransparent;

describe('window_part_list on physical-opening targets', () => {
  it('shows a table with row-level issues for two or more parts when no window is selected', () => {
    mount(windowElement({ window_part_list: [part(1.2), { free_area_height: 0.5, mid_height: 2 }] }), physicalItems, vi.fn(), false);
    expect(screen.getByRole('table', { name: /window parts/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Part 2 needs open area');
    expect(screen.queryByText('Presets')).toBeNull();
  });

  it('moves the remaining part\'s host keys onto the window when a table removal leaves one part', () => {
    const onChange = vi.fn();
    mount(windowElement({ keep: 1, window_part_list: [part(1.2), { ...part(2), _host_style: 'top_hung' }] }), physicalItems, onChange, false);
    fireEvent.click(screen.getByRole('button', { name: /Remove .* 1$/ }));
    expect(onChange).toHaveBeenLastCalledWith({ keep: 1, window_part_list: [{ mid_height_air_flow_path: 2 }], _host_style: 'top_hung' });
  });

  it('leaves a selected window\'s openings to its main form', () => {
    mount(windowElement({ window_part_list: [part(1.2), part(2)] }), physicalItems);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add openable part' })).toBeNull();
  });

  it('offers one explicit repair for a conflicting legacy list', () => {
    const store = mount(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.3 }, { mid_height_air_flow_path: 2 }] }), physicalItems);
    expect(screen.getByRole('alert')).toHaveTextContent('different heights');
    fireEvent.click(screen.getByRole('button', { name: 'Convert to a single opening' }));
    expect(stored(store).extra_json).toMatchObject({ window_part_list: [{ mid_height_air_flow_path: 1.65 }] });
  });
});

describe('window_part_list on a7 with physical parts', () => {
  it('shows parts read-only with one conversion that says what is lost', () => {
    const element = windowElement({ window_part_list: [part(1.2), part(2)] });
    const store = createGeometryStore({ defaultDefaultsPath: null });
    act(() => store.setState({
      selection: { type: 'element', id: 'window-1' },
      elementsById: { 'window-1': element },
      elementIds: ['window-1'],
    }));
    const handleChange = vi.fn();
    render(
      <GeometryEditorServicePortsProvider schemaPort={port(legacyItems)} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <WindowPartListControl
            data={[part(1.2), part(2)]}
            handleChange={handleChange}
            path="window_part_list"
            propKey="window_part_list"
            label="Window Part List"
            schema={{ type: 'array', items: legacyItems }}
            uischema={{ type: 'Control', scope: '#/properties/window_part_list' }}
            config={{ elementType: 'BuildingElementTransparent', schemaPort: port(legacyItems) }}
            enabled
            errors=""
          />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.getByText(/Part 2: free height 0.5 m, mid height 2 m/)).toBeInTheDocument();
    expect(screen.getByText(/1 other part is removed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add window part' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to a single opening' }));
    expect(stored(store)).toMatchObject(part(1.2));
    expect(stored(store).extra_json).toMatchObject({ window_part_list: [{ mid_height_air_flow_path: 1.2 }] });
    expect(handleChange).not.toHaveBeenCalled();
  });
});

describe('WindowPartListControl with physical parts present', () => {
  it('does not apply a stale base-height delta after Convert', () => {
    const element = windowElement({ window_part_list: [part(1.2)] });
    const store = createGeometryStore({ defaultDefaultsPath: null });
    act(() => store.setState({
      selection: { type: 'element', id: 'window-1' },
      elementsById: { 'window-1': element },
      elementIds: ['window-1'],
    }));
    const handleChange = vi.fn();
    const ui = (data: unknown) => (
      <GeometryEditorServicePortsProvider schemaPort={port(legacyItems)} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <WindowPartListControl
            data={data}
            handleChange={handleChange}
            path="window_part_list"
            propKey="window_part_list"
            label="Window Part List"
            schema={{ type: 'array', items: legacyItems }}
            uischema={{ type: 'Control', scope: '#/properties/window_part_list' }}
            config={{ elementType: 'BuildingElementTransparent', schemaPort: port(legacyItems) }}
            enabled
            errors=""
          />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const { rerender } = render(ui([part(1.2)]));
    act(() => store.getState().updateElement('window-1', { base_height: 2 } as Partial<Element>));
    rerender(ui([part(1.2)]));
    fireEvent.click(screen.getByRole('button', { name: 'Convert to a single opening' }));
    rerender(ui((stored(store).extra_json as Record<string, unknown>).window_part_list));
    expect(handleChange).not.toHaveBeenCalled();
  });
});

describe('validateElement window rules', () => {
  const messages = (element: BuildingElementTransparent, schemaPort: GeometrySchemaPort) =>
    validateElementCore(element, {
      schemaPort,
      elementsById: { [element.id]: element },
      complianceValidationEnabled: true,
    }).issues.filter((issue) => /Height|Open Area|part|openings/i.test(issue.message)).map((issue) => issue.message.replace('Window (BuildingElementTransparent): ', ''));
  const blankColumns = { free_area_height: undefined, mid_height: undefined, max_window_open_area: undefined };

  it('accepts new-style parts with blank columns on a8/a9', () => {
    expect(messages(windowElement({ window_part_list: [part(1.2)] }, blankColumns as never), port(physicalItems))).toEqual([]);
  });

  it('keeps blank columns in force with no schema', () => {
    expect(messages(windowElement(undefined, blankColumns as never), unavailableGeometrySchemaPort)).toEqual([
      'Enter the free area height.',
      'Enter the open area.',
    ]);
  });

  it('asks nothing about openings on construction bands, where the window states its opening type', () => {
    const bands: GeometrySchemaPort = { ...port(physicalItems), targetRules: () => ({ constructionBands: true }) };
    expect(messages(windowElement({ window_part_list: [part(1.2), { free_area_height: 0.5, mid_height: 2 }] }), bands)).toEqual([]);
  });

  it('flags physical parts on a7 but lets a7 run divisions with different heights', () => {
    expect(messages(windowElement({ window_part_list: [part(1.2)] }), port(legacyItems))[0]).toContain('Convert the window parts to a single opening');
    const divisions = { window_part_list: [{ mid_height_air_flow_path: 1.3 }, { mid_height_air_flow_path: 2 }] };
    expect(messages(windowElement(divisions), port(legacyItems))).toEqual([]);
    expect(messages(windowElement(divisions), port(physicalItems))[0]).toContain('different heights');
  });

  it.each([
    ['zero open area', undefined, { max_window_open_area: 0 }],
    ['an empty list', { window_part_list: [] }, {}],
  ])('allows a closed window on a8/a9: %s', (_name, extra, overrides) => {
    expect(messages(windowElement(extra, overrides), port(physicalItems))).toEqual([]);
  });

  it('calls a blank free height required, not zero, beside an old automatic zero area', () => {
    expect(messages(windowElement(undefined, { free_area_height: undefined, max_window_open_area: 0 } as never), port(physicalItems)))
      .toEqual(['Enter the free area height.']);
  });

  it('keeps a7 required-value errors on a closed or zero window', () => {
    expect(messages(windowElement(undefined, { free_area_height: 0, mid_height: 0, max_window_open_area: 0 }), port(legacyItems))).toEqual([
      'Free area height must be more than 0.',
      'Mid height must be more than 0.',
      'Open area must be more than 0.',
    ]);
    expect(messages(windowElement({ window_part_list: [] }, { free_area_height: 0, mid_height: 1, max_window_open_area: 0.4 }), port(legacyItems)))
      .toEqual(['Free area height must be more than 0.']);
  });

  it('keeps zero free height flagged on a7 and accepted on a8/a9', () => {
    const zeroFree = { free_area_height: 0, mid_height: 1, max_window_open_area: 0.4 };
    expect(messages(windowElement(undefined, zeroFree), port(legacyItems))).toEqual(['Free area height must be more than 0.']);
    expect(messages(windowElement(undefined, { ...zeroFree, mid_height: 1.5 }), port(physicalItems))).toEqual([]);
  });

  describe('a9 checks made before the run', () => {
    const opening = (values: Record<string, number>) => ({ free_area_height: 0.5, mid_height: 1.5, max_window_open_area: 0.4, ...values });

    it('compares summed open area with height x width, not the stored area', () => {
      expect(messages(windowElement(undefined, { area: 9, ...opening({ max_window_open_area: 1.2 }) }), port(physicalItems))[0])
        .toBe('The open area is more than the window area (height × width, 1 m²). Enter 1 m² or less.');
      expect(messages(windowElement({ window_part_list: [opening({ max_window_open_area: 0.5 }), opening({ max_window_open_area: 0.5 })] }), port(physicalItems))).toEqual([]);
      expect(messages(windowElement({ window_part_list: [opening({ max_window_open_area: 0.6 }), opening({ max_window_open_area: 0.6 })] }), port(physicalItems))[0])
        .toBe('The open areas of the openings are more than the window area (height × width, 1 m²). Make their total 1 m² or less.');
    });

    // Every target: an open area larger than its window is not one a window can have, and a saved one is not changed on open (windowOpenAreasOnOpen).
    it('refuses an open area above the window on a7 too', () => {
      expect(messages(windowElement(undefined, opening({ max_window_open_area: 1.2 })), port(legacyItems)))
        .toEqual(['The open area is more than the window area (height × width, 1 m²). Enter 1 m² or less.']);
      // The limit named is rounded down, so entering it passes: 1.5 × 1.25 m (1.875 m²) names 1.87 m², not 1.88 m².
      expect(messages(windowElement(undefined, { width: 1.5, height: 1.25, area: 1.875, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1.5, y: 0, z: 0 }], ...opening({ max_window_open_area: 1.9 }) }), port(legacyItems)))
        .toEqual(['The open area is more than the window area (height × width, 1.87 m²). Enter 1.87 m² or less.']);
    });

    it('rejects a free height above the window height', () => {
      expect(messages(windowElement(undefined, opening({ free_area_height: 1.1 })), port(physicalItems))[0]).toContain('Free area height');
      expect(messages(windowElement({ window_part_list: [opening({}), opening({ free_area_height: 1.1 })] }), port(physicalItems))[0]).toContain('Part 2');
      expect(messages(windowElement(undefined, opening({ free_area_height: 1 })), port(physicalItems))).toEqual([]);
    });

    it('rejects a mid height outside the glazed span, ground-relative in the editor', () => {
      expect(messages(windowElement(undefined, opening({ mid_height: 2.1 })), port(physicalItems))[0]).toContain('Mid height');
      expect(messages(windowElement({ window_part_list: [opening({ mid_height: 0.9 })] }), port(physicalItems))[0]).toContain('Mid height');
      expect(messages(windowElement(undefined, opening({ mid_height: 1 })), port(physicalItems))).toEqual([]);
      expect(messages(windowElement(undefined, opening({ mid_height: 2 })), port(physicalItems))).toEqual([]);
    });

    it('on a roof window, takes the head as height x sin(pitch) above the sill, as the converter does', () => {
      // 1 m up a 30° slope rises 0.5 m: the window spans 1 m to 1.5 m above ground.
      const roof = (mid: number) => windowElement(undefined, { pitch: 30, ...opening({ mid_height: mid, free_area_height: 0.4 }) });
      expect(messages(roof(1.8), port(physicalItems))[0]).toContain('Mid height');
      expect(messages(roof(1.25), port(physicalItems))).toEqual([]);
    });
  });
});

describe('main-form window opening inputs', () => {
  // The part of the FHS schema this test edits: the window branch of a building element's allOf.
  type WindowBranch = { then?: { properties: { window_part_list?: { items: unknown }; [key: string]: unknown }; required: string[] } };
  type SchemaRoot = { properties: { Zone: { additionalProperties: { properties: { BuildingElement: { additionalProperties: { allOf: WindowBranch[] } } } } } } };
  const physicalRoot = () => {
    const root = structuredClone(fhs) as SchemaRoot;
    const windowRule = root.properties.Zone.additionalProperties.properties.BuildingElement.additionalProperties.allOf
      .find((entry) => entry.then?.properties?.window_part_list)!.then!;
    windowRule.properties.window_part_list!.items = physicalItems;
    for (const key of ['free_area_height', 'mid_height', 'max_window_open_area']) delete windowRule.properties[key];
    windowRule.required = windowRule.required.filter((key: string) => !['free_area_height', 'mid_height', 'max_window_open_area'].includes(key));
    return root;
  };

  beforeAll(async () => {
    configureGeometrySchemaAssetSource({ loadText: async () => JSON.stringify(physicalRoot()) });
    await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
    // ElementCreator lazy-loads these two. Loading them here keeps the cold import out of the
    // first findBy's 1 s wait, which a loaded machine can exceed.
    await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
  });
  afterAll(resetGeometrySchemaAssetsForTests);

  function renderForm(element: Element, schemaPort: GeometrySchemaPort = canonicalGeometrySchemaPort, inspectorContributions?: GeometryInspectorContributions, others: Element[] = [], setSelection = vi.fn()) {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
    store.setState({
      elementsById: Object.fromEntries([element, ...others].map((el) => [el.id, el])),
      elementIds: [element.id, ...others.map((el) => el.id)],
      zones: [{ id: 'zone-1', name: 'Zone', floorArea: 1, height: 2 }],
      // Selected, as in the app: the advanced fields read the selected window (PhysicalWindowPartsField).
      selection: { type: 'element', id: element.id },
    });
    render(
      <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: element.id } as never} setSelection={setSelection} useCard={false}
            inspectorContributions={inspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    return store;
  }

  describe('Part that opens', () => {
    const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
    const follows = { mid_height: 1.5, free_area_height: 0.3, max_window_open_area: 0.3 };

    it('reads Whole on a file without the key, and opening the window writes nothing', () => {
      const element = windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.5 }] }, follows);
      const store = renderForm(element);
      expect(pressed('Whole')).toBe('true');
      expect(stored(store)).toEqual(element);
    });

    it('reads Top from the key, and opening the window writes nothing', () => {
      const element = windowElement({ _vulcan_ui_opening_part: 'top', window_part_list: [{ mid_height_air_flow_path: 1.85 }] }, { ...follows, mid_height: 1.85 });
      const store = renderForm(element);
      expect(pressed('Top')).toBe('true');
      expect(stored(store)).toEqual(element);
    });

    it('single opening: Top moves a following mid height to head − free height ÷ 2, Whole moves it back', async () => {
      const store = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.5 }] }, follows));
      fireEvent.click(screen.getByRole('button', { name: 'Top' }));
      expect(stored(store)).toMatchObject({ mid_height: 1.85, extra_json: { _vulcan_ui_opening_part: 'top', window_part_list: [{ mid_height_air_flow_path: 1.85 }] } });
      expect(screen.getByText(/^Mid height/).closest('.field-line')).toHaveTextContent('Mid heightfrom the drawing');
      fireEvent.click(screen.getByRole('button', { name: 'Whole' }));
      expect(stored(store)).toMatchObject({ mid_height: 1.5, extra_json: { window_part_list: [{ mid_height_air_flow_path: 1.5 }] } });
      expect(stored(store).extra_json).not.toHaveProperty('_vulcan_ui_opening_part');
    });

    it('one-row part list: Bottom writes the one opening with its mid height at sill + free height ÷ 2', () => {
      const store = renderForm(windowElement({ window_part_list: [follows] },
        { free_area_height: undefined, mid_height: undefined, max_window_open_area: undefined }));
      fireEvent.click(screen.getByRole('button', { name: 'Bottom' }));
      expect(stored(store)).toMatchObject({ ...follows, mid_height: 1.15,
        extra_json: { _vulcan_ui_opening_part: 'bottom', window_part_list: [{ mid_height_air_flow_path: 1.15 }] } });
    });

    it('keeps a typed mid height and offers the part\'s value instead', async () => {
      const store = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.65 }] }, { free_area_height: 0.3 }));
      fireEvent.click(screen.getByRole('button', { name: 'Top' }));
      expect(stored(store)).toMatchObject({ mid_height: 1.65, extra_json: { _vulcan_ui_opening_part: 'top' } });
      expect(screen.getByRole('button', { name: /Mid height: use the drawing, 1\.85 m/ })).toBeInTheDocument();
    });

    it('a7: a list that follows the mid height moves with it; one that does not stays', () => {
      // The full schema with an a7 window part list: parts are airflow divisions, not openings.
      const a7: GeometrySchemaPort = {
        ...canonicalGeometrySchemaPort,
        getElementSubschema: (mode, type, subtype) => (type === 'BuildingElementTransparent'
          ? listSchema(legacyItems) : canonicalGeometrySchemaPort.getElementSubschema(mode, type, subtype)),
      } as GeometrySchemaPort;
      const store = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.5 }] }, follows), a7);
      fireEvent.click(screen.getByRole('button', { name: 'Top' }));
      expect(stored(store)).toMatchObject({ mid_height: 1.85, extra_json: { _vulcan_ui_opening_part: 'top', window_part_list: [{ mid_height_air_flow_path: 1.85 }] } });
      cleanup();
      const own = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.2 }] }, follows), a7);
      fireEvent.click(screen.getByRole('button', { name: 'Bottom' }));
      expect(stored(own)).toMatchObject({ mid_height: 1.15, extra_json: { window_part_list: [{ mid_height_air_flow_path: 1.2 }] } });
    });

    it('is not offered for several parts: each has its own mid height', () => {
      renderForm(windowElement({ window_part_list: [part(1.2), part(2)] }));
      expect(screen.queryByRole('group', { name: 'Part that opens' })).toBeNull();
    });
  });

  it('shows the three inputs when the schema moved them into the parts: free area height, and its derived values as lines, with no More', async () => {
    renderForm(windowElement());
    await act(async () => {});
    expect([/^Free area height/, /^Mid height/, /^Open area/].map((name) => screen.getByText(name).closest('.field-line') !== null)).toEqual([false, true, true]);
    expect(screen.queryByText('More')).toBeNull();
  });

  it('shows two or more parts as rows, each with How it opens; a blank open area with no choice shows —', () => {
    renderForm(windowElement({ window_part_list: [part(1.2), { free_area_height: 0.5, mid_height: 2 }] }));
    expect(screen.queryByText(/^Free area height \(m\)/)).toBeNull();
    expect(screen.getByText('Opening 2')).toBeInTheDocument();
    expect(screen.getByLabelText('Mid height', { selector: '#window-opening-1-mid_height' })).toHaveValue('2');
    // The converter's message ("Choose how the window opens, or type its open area.") lands on the field; the editor
    // does not say it twice.
    expect(screen.getByLabelText('Open area', { selector: '#window-opening-1-max_window_open_area' })).toHaveAttribute('placeholder', '—');
    expect(document.querySelector('[data-field-key="window_part_list.1._vulcan_overheating_opening_style"]')).not.toBeNull();
  });

  it('edits a part in its row', () => {
    const store = renderForm(windowElement({ window_part_list: [part(1.2), part(2)] }));
    const input = screen.getByLabelText('Open area', { selector: '#window-opening-1-max_window_open_area' });
    fireEvent.change(input, { target: { value: '0.35' } });
    fireEvent.blur(input);
    expect(stored(store).extra_json).toMatchObject({ window_part_list: [part(1.2), { ...part(2), max_window_open_area: 0.35 }] });
  });

  it('adds a second opening from the main form', () => {
    const store = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.65 }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Add openable part' }));
    expect(stored(store).extra_json).toMatchObject({
      window_part_list: [{ free_area_height: 0.95, mid_height: 1.65, max_window_open_area: 0.8 }, {}],
    });
  });

  it('moves the host\'s opening keys onto part 1 when a second opening is added', () => {
    const host = defineGeometryInspectorContributions({ openingPartFields: { render: () => null, openingKeys: ['_host_style'] } });
    const store = renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.65 }], _host_style: 'side_hung', _host_kind: 'w' }),
      canonicalGeometrySchemaPort, host);
    fireEvent.click(screen.getByRole('button', { name: 'Add openable part' }));
    expect(stored(store).extra_json).toMatchObject({ _host_kind: 'w',
      window_part_list: [{ free_area_height: 0.95, mid_height: 1.65, max_window_open_area: 0.8, _host_style: 'side_hung' }, {}] });
    expect(stored(store).extra_json).not.toHaveProperty('_host_style');
  });

  it('writes the normal form when a removal leaves one part', () => {
    const store = renderForm(windowElement({ window_part_list: [part(1.2), part(2)] }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove opening 1' }));
    const result = stored(store);
    expect(result).toMatchObject(part(2));
    expect(result.extra_json).toMatchObject({ window_part_list: [{ mid_height_air_flow_path: 2 }] });
  });

  const hostOpening = defineGeometryInspectorContributions({ openingFields: { render: () => <div data-testid="host-opening" /> } });
  const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it.each([
    ['one opening', undefined],
    ['several parts', { window_part_list: [part(1.2), part(2)] }],
  ])('shows the host opening fields once, right after Opening and Security risk: %s', (_name, extra) => {
    renderForm(windowElement(extra), canonicalGeometrySchemaPort, hostOpening);
    const host = screen.getByTestId('host-opening');
    expect(after(screen.getByText('Add openable part'), host)).toBe(true);
    expect(after(screen.getByLabelText('Security risk'), host)).toBe(true);
    // Overheating comes last: the window's own inputs above it do not read as overheating inputs.
    expect(after(screen.getByText('Frame area fraction'), host)).toBe(true);
  });

  it('shows the host part fields in each part row and saves them on that part', () => {
    const hostParts = defineGeometryInspectorContributions({ openingPartFields: { render: ({ partIndex, onPatchPart }) => (
      <button type="button" onClick={() => onPatchPart((current) => ({ ...current, _host_style: `style ${partIndex + 1}` }))}>
        Host part {partIndex + 1}</button>) } });
    const store = renderForm(windowElement({ window_part_list: [part(1.2), part(2)] }), canonicalGeometrySchemaPort, hostParts);
    expect(after(screen.getByText('Opening 2'), screen.getByText('Host part 2'))).toBe(true);
    expect(after(screen.getByText('Host part 1'), screen.getByText('Opening 2'))).toBe(true);
    fireEvent.click(screen.getByText('Host part 2'));
    expect(stored(store).extra_json).toMatchObject({ window_part_list: [part(1.2), { ...part(2), _host_style: 'style 2' }] });
    expect(screen.getByLabelText('Mid height', { selector: '#window-opening-1-mid_height' }).closest('[data-host-field-key]'))
      .toHaveAttribute('data-host-field-key', 'window_part_list.1.mid_height');
  });

  it('asks for Security risk as Yes or No, says what each means, and saves the same boolean', () => {
    const store = renderForm(windowElement({ security_risk: false }));
    const answer = screen.getByRole('group', { name: 'Security risk' });
    expect(within(answer).getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(answer).getByRole('button', { name: 'Yes' })).toHaveAccessibleDescription('Cannot be left open at night');
    fireEvent.click(within(answer).getByRole('button', { name: 'Yes' }));
    expect((stored(store).extra_json as Record<string, unknown>).security_risk).toBe(true);
  });

  it('shows the security risk the run takes when the user chose none, and a click is the user\'s choice', () => {
    // A flat above the ground floor: the converter gives No (`hemie_security.rs`), the field's default.
    const derived = { weatherCurves: [], derived: [
      { path: '/Window Elements/Window', field: 'security_risk', value: false, from: 'an upper floor' },
    ] };
    const answer = () => screen.getByRole('group', { name: 'Security risk' });
    let store = renderForm(windowElement({ security_risk: true }));
    act(() => store.setState({ targetValidation: { hemVersion: 'epc', items: [], systemDefaults: derived } }));
    expect(within(answer()).getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Default for an upper floor.')).toBeTruthy();
    // Yes is the value stored already; the click still records the user's choice, which the run then takes.
    fireEvent.click(within(answer()).getByRole('button', { name: 'Yes' }));
    expect(stored(store)).toMatchObject({ _windowSecurityRiskUserOverride: true, extra_json: { security_risk: true } });
    expect(within(answer()).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Cannot be left open at night.')).toBeTruthy();
    cleanup();
    // A click on the value shown keeps it as the user's choice.
    store = renderForm(windowElement({ security_risk: true }));
    act(() => store.setState({ targetValidation: { hemVersion: 'epc', items: [], systemDefaults: derived } }));
    fireEvent.click(within(answer()).getByRole('button', { name: 'No' }));
    expect(stored(store)).toMatchObject({ _windowSecurityRiskUserOverride: true, extra_json: { security_risk: false } });
    expect(screen.getByText('Can be left open at night.')).toBeTruthy();
    // The choice goes back to the default by the chip that names it.
    fireEvent.click(screen.getByRole('button', { name: 'Security risk: use an upper floor: No' }));
    expect(stored(store)._windowSecurityRiskUserOverride).toBe(false);
    expect(stored(store).extra_json).not.toHaveProperty('security_risk');
    expect(screen.getByText('Default for an upper floor.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Security risk: / })).toBeNull();
  });

  it('shows the Security risk of a dormer window with its source under its Window part, and keeps a choice', () => {
    const { elements, floors, dormerNames } = buildSemiDetachedWithDormer();
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.setState({ elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id), floors });
    const byName = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: byName(dormerNames.frontWall).id } as never} setSelection={vi.fn()} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Window' }));
    act(() => store.setState({ targetValidation: { hemVersion: 'epc', items: [], systemDefaults: { weatherCurves: [], derived: [
      { path: `/Window Elements/${dormerNames.window}`, field: 'security_risk', value: false, from: 'an upper floor' },
    ] } } }));
    const answer = within(screen.getByRole('group', { name: 'Security risk' }));
    expect(answer.getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Default for an upper floor.')).toBeTruthy();
    fireEvent.click(answer.getByRole('button', { name: 'Yes' }));
    expect(byName(dormerNames.window)).toMatchObject({ _windowSecurityRiskUserOverride: true, extra_json: { security_risk: true } });
    // The choice goes back to the default, on the dormer's window and in the values its next draw takes.
    fireEvent.click(screen.getByRole('button', { name: /^Security risk: / }));
    expect(isSecurityRiskChosen(byName(dormerNames.window))).toBe(false);
    expect(byName(dormerNames.window).extra_json).not.toHaveProperty('security_risk');
    expect(answer.getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('on construction bands: host opening fields after Opening type, and no openable parts', () => {
    const bands: GeometrySchemaPort = {
      ...canonicalGeometrySchemaPort,
      // As HEM:EPC's rules give an existing building: the window's own openings are unread.
      targetRules: () => ({ constructionBands: true, hiddenFields: { BuildingElementTransparent: ['window_part_list', 'free_area_height', 'mid_height', 'max_window_open_area'] } }) as never,
    };
    renderForm(windowElement({ window_part_list: [part(1.2), part(2)] }), bands, hostOpening);
    expect(after(screen.getByText('Add glazing section'), screen.getByTestId('host-opening'))).toBe(true);
    expect(screen.queryByText('Add openable part')).toBeNull();
    expect(screen.queryByText('Opening 1')).toBeNull();
  });

  it('offers Add openable part on a closed window', () => {
    renderForm(windowElement({ window_part_list: [] }));
    expect(screen.getByRole('button', { name: 'Add openable part' })).toBeInTheDocument();
  });

  it('marks a window Fixed and opens it again with Part that opens', () => {
    const store = renderForm(windowElement(undefined, { free_area_height: 0.5, mid_height: 1.5, max_window_open_area: 0.5 }));
    fireEvent.click(screen.getByRole('button', { name: 'Fixed' }));
    expect(stored(store).extra_json?.window_part_list).toEqual([]);
    expect(screen.getByRole('button', { name: 'Fixed' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Whole' }));
    expect(stored(store).extra_json?.window_part_list).toBeUndefined();
    expect(stored(store).free_area_height).toBe(0.5);
  });

  it('does not change a window when it is selected', async () => {
    const element = windowElement(undefined, { free_area_height: 0.5, mid_height: undefined, max_window_open_area: 0 } as never);
    const store = renderForm(element);
    await act(async () => {});
    expect(stored(store).max_window_open_area).toBe(0);
    expect(stored(store).mid_height).toBeUndefined();
  });

  it('does not read input rounding as a geometry change on selection', async () => {
    const store = renderForm(windowElement(undefined, {
      width: 3.004, height: 2.1, free_area_height: 2.004, max_window_open_area: 6.02, base_height: 1.004, mid_height: 2.054,
    }));
    await act(async () => {});
    expect(stored(store).max_window_open_area).toBe(6.02);
    expect(stored(store).mid_height).toBe(2.054);
  });

  it('keeps an explicit zero area when free height changes', () => {
    const store = renderForm(windowElement(undefined, { free_area_height: 0.5, max_window_open_area: 0 }));
    act(() => store.getState().updateElement('window-1', { free_area_height: 0.6 } as Partial<Element>));
    expect(stored(store).max_window_open_area).toBe(0);
  });

  it('never writes an open area when the free height is first entered: a blank one is the table value', () => {
    const store = renderForm(windowElement(undefined, { free_area_height: undefined, max_window_open_area: undefined } as never));
    act(() => store.getState().updateElement('window-1', { free_area_height: 0.6 } as Partial<Element>));
    expect(stored(store).max_window_open_area).toBeUndefined();
  });

  /** Whether `a` comes before `b` in the panel. */
  const before = (a: Element | HTMLElement, b: HTMLElement) =>
    !!((a as HTMLElement).compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const legend = () => [...document.querySelectorAll('.wall-shape-legend span')].map((span) => span.textContent);

  it('heads the size group with Shape · Rectangle, opens the shape rows in place, and shows no Area line for a plain rectangle', () => {
    renderForm(windowElement());
    const shape = screen.getByRole('button', { name: 'Shape: Rectangle' });
    expect(shape).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('wall-shape-top')).toBeNull();
    expect(screen.queryByRole('status', { name: 'Area' })).toBeNull();
    fireEvent.click(shape);
    expect(screen.getByRole('button', { name: 'Shape: Rectangle' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('wall-shape-top')).toBeInTheDocument();
  });

  it('keeps Width, Height and Sill in one order under Shape, open or closed, with the shape rows after them', () => {
    renderForm(windowElement());
    const order = () => {
      const shape = screen.getByRole('button', { name: /^Shape: / });
      const width = screen.getByRole('textbox', { name: 'Width' });
      const height = screen.getByLabelText('Height', { selector: 'input' });
      const sill = screen.getByLabelText('Sill', { selector: 'input' });
      return before(shape, width) && before(width, height) && before(height, sill);
    };
    expect(order()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Shape: Rectangle' }));
    expect(order()).toBe(true);
    expect(before(screen.getByLabelText('Sill', { selector: 'input' }), screen.getByTestId('wall-shape-top'))).toBe(true);
    // The flat top is the Height field: the Top row adds no second height input.
    expect(screen.getAllByLabelText('Height', { selector: 'input' })).toHaveLength(1);
    expect(screen.queryByLabelText('Top height above base (m)')).toBeNull();
    // A window with no wall is drawn and named as a window, on its sill.
    expect(legend()).toEqual(['Window', 'Sill']);
  });

  it('draws a window in its wall: the wall faint, the window named, its sill line labelled', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    renderForm(windowElement(undefined, { parent_element: 'Wall (S)' } as never), undefined, undefined, [wall]);
    fireEvent.click(screen.getByRole('button', { name: 'Shape: Rectangle' }));
    expect(screen.getByRole('img', { name: 'Window in its wall, seen face-on' })).toBeInTheDocument();
    expect(legend()).toEqual(['Window', 'Wall', 'Sill']);
    expect(screen.getByText('Top (m above sill)')).toBeInTheDocument();
  });

  it('shows and takes the sill above the wall\'s foot on an upper floor; base_height stays above the ground', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '2', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 2 }, { x: 3, y: 0, z: 2 }], width: 4, height: 2.8, area: 11.2, pitch: 90, base_height: 5.6,
    } as unknown as Element;
    const store = renderForm(windowElement(undefined, { parent_element: 'Wall (S)', base_height: 6.4, coordinates: [{ x: 0, y: 0, z: 2 }, { x: 1, y: 0, z: 2 }] } as never),
      undefined, undefined, [wall]);
    const sill = () => screen.getByLabelText('Sill', { selector: 'input' }) as HTMLInputElement;
    expect(Number(sill().value)).toBe(0.8);
    fireEvent.change(sill(), { target: { value: '0.9' } });
    fireEvent.blur(sill());
    expect(stored(store).base_height).toBe(6.5);
  });

  it('gives a door the same size group: Shape, then Width and Height in one row, drawn as a door in its wall', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    const door = {
      id: 'door-1', name: 'Door', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: 'Wall (S)', is_external_door: true,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], width: 1, height: 2, area: 2, pitch: 90, base_height: 0,
    } as unknown as Element;
    renderForm(door, undefined, undefined, [wall]);
    const shape = screen.getByRole('button', { name: 'Shape: Rectangle' });
    const width = screen.getByRole('textbox', { name: 'Width' });
    const height = screen.getByLabelText('Height', { selector: 'input' });
    expect(before(shape, width) && before(width, height)).toBe(true);
    expect(width.closest('[data-opening-size-row]')).toBe(height.closest('[data-opening-size-row]'));
    fireEvent.click(shape);
    expect(legend()).toEqual(['Door', 'Wall', 'Base']);
  });

  it('a window with no wall shows where to put it, and its own orientation and pitch, open under On', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    renderForm(windowElement(), undefined, undefined, [wall]);
    const link = document.querySelector('[data-window-wall-link]') as HTMLElement;
    // Nothing to open (the label's help aside): the wall picker, then the window's orientation and pitch, before its size.
    expect(link.querySelector('[aria-expanded]:not(.help-trigger)')).toBeNull();
    expect(screen.getByRole('option', { name: 'Put on a wall or roof' })).toBeInTheDocument();
    const orientation = screen.getByText(/^Orientation/);
    const pitch = screen.getByText(/^Pitch/);
    const width = screen.getByRole('textbox', { name: 'Width' });
    expect(before(link, orientation) && before(orientation, width) && before(pitch, width)).toBe(true);
  });

  it('a window in a wall keeps the picker closed behind On, and shows no orientation of its own', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    renderForm(windowElement(undefined, { parent_element: 'Wall (S)' } as never), undefined, undefined, [wall]);
    expect(screen.getByRole('button', { name: 'Move to another wall or roof' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/^Orientation/)).toBeNull();
  });

  it('opens the list of other walls on one click of the arrow, and offers no door as a host', () => {
    const wall = (id: string, name: string, extra?: Record<string, unknown>) => ({
      id, name, type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0, ...extra,
    }) as unknown as Element;
    const door = wall('door-1', 'Front door', { parent_element: 'Wall (S)', is_external_door: true, width: 1, height: 2, area: 2 });
    const showPicker = vi.fn();
    const original = HTMLSelectElement.prototype.showPicker;
    HTMLSelectElement.prototype.showPicker = showPicker;
    try {
      renderForm(windowElement(undefined, { parent_element: 'Wall (S)' } as never), undefined, undefined, [wall('wall-1', 'Wall (S)'), wall('wall-2', 'Wall (E)'), door]);
      fireEvent.click(screen.getByRole('button', { name: 'Move to another wall or roof' }));
      const list = screen.getByRole('combobox', { name: 'On' });
      expect(showPicker).toHaveBeenCalledTimes(1);
      expect(list).toHaveFocus();
      const names = within(list).getAllByRole('option').map((option) => option.textContent);
      expect(names).toContain('Wall (E)');
      expect(names).not.toContain('Front door');
    } finally {
      HTMLSelectElement.prototype.showPicker = original;
    }
  });

  it('moves the window to a slope: On, the shape and the drawing agree, and a slope too small says why and moves nothing', () => {
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    const slope = (id: string, name: string, size: number) => ({
      ...wall, id, name, pitch: 45, base_height: 2.5, orientation360: 180, width: size, height: size * Math.SQRT2, area: size * size * Math.SQRT2,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: size, y: 0, z: 0 }, { x: size, y: size, z: 0 }, { x: 0, y: size, z: 0 }],
    }) as unknown as Element;
    const store = renderForm(windowElement(undefined, { parent_element: 'Wall (S)' } as never), undefined, undefined, [wall, slope('slope-1', 'Slope', 4), slope('slope-2', 'Small slope', 0.5)]);
    const move = (to: string) => {
      const arrow = screen.getByRole('button', { name: 'Move to another wall or roof' });
      if (arrow.getAttribute('aria-expanded') === 'false') fireEvent.click(arrow);
      fireEvent.change(screen.getByRole('combobox', { name: 'On' }), { target: { value: to } });
    };
    const link = () => document.querySelector('[data-window-wall-link]') as HTMLElement;
    const before = stored(store);
    move('Small slope');
    expect(within(link()).getByRole('alert')).toHaveTextContent("'Small slope' has no clear space for 'Window' (1 m × 1 m). Make 'Window' smaller, or choose another wall or roof.");
    expect(stored(store)).toBe(before);
    // The list stays open for another choice, and the message goes with the move.
    move('Slope');
    expect(within(link()).queryByRole('alert')).toBeNull();
    expect(link()).toHaveTextContent('Slope · faces S · pitch 45°');
    expect(screen.getByRole('combobox', { name: 'Shape' })).toHaveDisplayValue('Slope');
    expect(stored(store)).toMatchObject({ parent_element: 'Slope', pitch: 45, width: 1, height: 1 });
    // On the slope: 1 m wide in the middle of 4 m, and 1 × cos 45° = 0.707 m deep in the middle of 4 m.
    expect(stored(store).coordinates.map((p) => [p.x, p.y])).toEqual([[1.5, 1.6464], [2.5, 1.6464], [2.5, 2.3536], [1.5, 2.3536]].map((q) => q.map((v) => expect.closeTo(v, 3))));
  });

  describe('front door', () => {
    const bands: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) as never };
    const wall = {
      id: 'wall-1', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: -1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, base_height: 0,
    } as unknown as Element;
    const door = (id: string, extra?: Record<string, unknown>) => ({
      id, name: `Door ${id}`, type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: 'Wall (S)', is_external_door: true,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], width: 1, height: 2, area: 2, pitch: 90, base_height: 0, extra_json: extra,
    }) as unknown as Element;

    const group = (name: string) => screen.getByRole('group', { name });
    const pick = (name: string, option: 'Yes' | 'No') => fireEvent.click(within(group(name)).getByRole('button', { name: option }));
    const pressed = (name: string) => within(group(name)).getAllByRole('button').find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent;

    it('pairs Door and Front door right after the size, and moves the mark in one step', () => {
      // A stale mark on an element that is no longer a door goes too.
      const old = { ...door('c', { is_front_door: true }), is_external_door: false } as unknown as Element;
      const store = renderForm(door('b'), bands, undefined, [wall, door('a', { is_front_door: true }), old]);
      const kind = screen.getByRole('status', { name: 'Door' });
      expect(before(screen.getByLabelText('Height', { selector: 'input' }), kind)).toBe(true);
      expect(kind.closest('[data-door-fields]')).toBe(group('Front door').closest('[data-door-fields]'));
      expect(kind).toHaveTextContent('External door');
      expect(pressed('Front door')).toBe('No');
      act(() => store.getState().seedHistory('start'));
      pick('Front door', 'Yes');
      expect(store.getState().elementsById.b!.extra_json).toEqual({ is_front_door: true });
      expect(store.getState().elementsById.a!.extra_json).toEqual({});
      expect(store.getState().elementsById.c!.extra_json).toEqual({});
      act(() => store.getState().undo());
      expect(store.getState().elementsById.a!.extra_json).toEqual({ is_front_door: true });
    });

    it('names the door that is the front door, and its link selects it', () => {
      const setSelection = vi.fn();
      renderForm(door('b'), bands, undefined, [wall, door('a', { is_front_door: true })], setSelection);
      expect(screen.getByText(/^Front door:/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Door a' }));
      expect(setSelection).toHaveBeenCalledWith({ type: 'element', id: 'a' });
    });

    it('a door in no wall made a wall drops its front-door mark with it', () => {
      const free = { ...door('b', { is_front_door: true }), parent_element: null } as unknown as Element;
      const store = renderForm(free, bands, undefined, [wall, door('a')]);
      pick('Door', 'No');
      expect((store.getState().elementsById.b as BuildingElementOpaque).is_external_door).toBe(false);
      expect(store.getState().elementsById.b!.extra_json).toEqual({});
    });

    it('reads Yes on the only door, which is the front door without a mark', () => {
      renderForm(door('a'), bands, undefined, [wall]);
      expect(screen.queryByRole('group', { name: 'Front door' })).toBeNull();
      expect(screen.getByRole('status', { name: 'Front door' })).toHaveTextContent('Yes');
      expect(screen.getByText('the only door')).toBeInTheDocument();
    });

    it('asks nothing outside construction bands', () => {
      renderForm(door('a'), undefined, undefined, [wall, door('b')]);
      expect(screen.queryByText('Front door')).toBeNull();
      expect(screen.getByRole('status', { name: 'Door' })).toHaveTextContent('External door');
    });
  });

  it('a shaped outline reads as a summary, stays closed until asked, and its height is set in the outline', () => {
    const face = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 1 }, { t: 0.5, h: 1.3 }, { t: 1, h: 1 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] };
    renderForm(windowElement({ geometry_face: face }, { height: 1.3 }));
    expect(screen.getByRole('button', { name: 'Shape: Custom top' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('wall-shape-top')).toBeNull();
    // The outline sets the height and the area, so both read as text, not inputs.
    expect(screen.getByRole('status', { name: 'Height' })).toHaveTextContent('1.3m');
    expect(screen.queryByLabelText('Height', { selector: 'input' })).toBeNull();
    expect(screen.getByRole('status', { name: 'Width' })).toHaveTextContent('1m');
    expect(screen.queryByRole('textbox', { name: 'Width' })).toBeNull();
  });

  it('a wall fitted under a roof that changed says so on its closed Shape button', () => {
    const wall = {
      id: 'wall-1', name: 'Gable', type: 'BuildingElementOpaque', zoneId: 'zone-1', floorId: '0', parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], width: 4, height: 3, area: 10, pitch: 90, base_height: 0,
      extra_json: { geometry_face: { kind: 'profiled-line-face', top_mode: 'roof', top_profile: [{ t: 0, h: 2 }, { t: 0.5, h: 3 }, { t: 1, h: 2 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } },
    } as unknown as Element;
    renderForm(wall);
    expect(screen.getByRole('button', { name: 'Shape: Top under roof · roof changed' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', { name: 'Width' })).toBeNull();
  });

  it('Edit all N windows selects every window of its kind, keeping this one to come back to', () => {
    const rooflight = windowElement(undefined, { id: 'roof-1', name: 'Rooflight', coordinates: [{ x: 0, y: 0, z: 3 }, { x: 1, y: 0, z: 3 }, { x: 1, y: 1, z: 3 }, { x: 0, y: 1, z: 3 }] } as never);
    const door = { ...windowElement(undefined, { id: 'door-1', name: 'Door' } as never), type: 'BuildingElementOpaque', is_external_door: true } as unknown as Element;
    const upstairs = windowElement(undefined, { id: 'w-up', name: 'Window up', base_height: 3.5, width: 2 } as never);
    const setSelection = vi.fn();
    const store = renderForm(windowElement(), undefined, undefined, [rooflight, door, upstairs], setSelection);
    fireEvent.click(screen.getByRole('button', { name: 'Edit all 2 windows' }));
    expect(store.getState().selectedElementIds).toEqual(['window-1', 'w-up']);
    expect(setSelection).toHaveBeenCalledWith({ type: 'element', id: 'window-1', editAll: true });
  });

  it('offers no Edit all for the only window of its kind', () => {
    renderForm(windowElement());
    expect(screen.queryByRole('button', { name: /^Edit all/ })).toBeNull();
  });

  describe('apply an edit to the windows like this one', () => {
    const sibling = (id: string, over: Partial<BuildingElementTransparent> = {}) => windowElement(undefined, { id, name: `Window ${id}`, ...over } as never);
    const heightOf = (store: ReturnType<typeof createGeometryStore>, id: string) => (store.getState().elementsById[id] as BuildingElementTransparent).height;
    const typeHeight = (value: string) => {
      fireEvent.change(screen.getByLabelText('Height', { selector: 'input' }), { target: { value } });
      fireEvent.blur(screen.getByLabelText('Height', { selector: 'input' }));
    };

    it('offers nothing until a value changes, and has no Same as line', () => {
      renderForm(windowElement(), undefined, undefined, [sibling('w2'), sibling('w3')]);
      expect(screen.queryByText(/Same as/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    });

    it('after an edit, Apply copies only that value to the windows that matched, as one undo step', async () => {
      const store = renderForm(windowElement(), undefined, undefined, [sibling('w2', { base_height: 1 }), sibling('w3'), sibling('wide', { width: 2 })]);
      act(() => store.getState().seedHistory('start'));
      typeHeight('1.3');
      await act(async () => {});
      expect(heightOf(store, 'window-1')).toBe(1.3);
      expect(screen.getByText('Height 1.3 m · Apply to the 2 other windows like this one')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
      expect(heightOf(store, 'w2')).toBe(1.3);
      expect(heightOf(store, 'w3')).toBe(1.3);
      expect(heightOf(store, 'wide')).toBe(1);
      expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
      act(() => store.getState().undo());
      expect(heightOf(store, 'w2')).toBe(1);
      expect(heightOf(store, 'w3')).toBe(1);
      expect(heightOf(store, 'window-1')).toBe(1.3);
    });

    it('recounts when a matching window is deleted, and clears on undo of the edit', async () => {
      const store = renderForm(windowElement(), undefined, undefined, [sibling('w2'), sibling('w3')]);
      act(() => store.getState().seedHistory('start'));
      typeHeight('1.3');
      await act(async () => {});
      act(() => store.getState().removeElement('w3'));
      expect(screen.getByText('Height 1.3 m · Apply to the other window like this one')).toBeInTheDocument();
      act(() => { store.getState().saveToHistory('delete'); });
      act(() => { store.getState().undo(); store.getState().undo(); });
      expect(heightOf(store, 'window-1')).toBe(1);
      expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    });

    it('names several changes; a window that matched none is offered nothing', async () => {
      renderForm(windowElement(), undefined, undefined, [sibling('w2'), sibling('w3')]);
      typeHeight('1.3');
      fireEvent.change(screen.getByLabelText('Sill', { selector: 'input' }), { target: { value: '0.8' } });
      fireEvent.blur(screen.getByLabelText('Sill', { selector: 'input' }));
      await act(async () => {});
      expect(screen.getByText('Height and sill · Apply to 2 other windows')).toBeInTheDocument();
      cleanup();
      renderForm(windowElement(), undefined, undefined, [sibling('w2', { width: 2 })]);
      typeHeight('1.3');
      await act(async () => {});
      expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    });
  });

  it('shows the run value and does not sync over a single physical part', async () => {
    renderForm(windowElement({ window_part_list: [{ free_area_height: 0.5, mid_height: 1.5, max_window_open_area: 0.5 }] }, { free_area_height: 0.5, mid_height: 1.5, max_window_open_area: 0.5 }));
    await act(async () => {});
    // Width, height and sill share one row: each input is named.
    fireEvent.change(screen.getByLabelText('Height', { selector: 'input' }), { target: { value: '1.4' } });
    await act(async () => {});
    expect(screen.getByLabelText('Mid height', { selector: 'input' })).toHaveValue('1.5');
  });

  it('says that entering a mid height collapses conflicting legacy parts', () => {
    renderForm(windowElement({ window_part_list: [{ mid_height_air_flow_path: 1.3 }, { mid_height_air_flow_path: 2 }] }));
    expect(screen.getByText(/replaces the parts with one opening/)).toBeInTheDocument();
  });

  it('shows no blocking message for a closed window on a8/a9', () => {
    renderForm(windowElement({ window_part_list: [] }));
    expect(screen.queryByText(/cannot run/)).toBeNull();
    expect(screen.queryByText(/stays closed/)).toBeNull();
  });

  it('does not derive open area while free height is blank', () => {
    const store = renderForm(windowElement(undefined, { free_area_height: undefined, max_window_open_area: undefined } as never));
    expect(stored(store).max_window_open_area).toBeUndefined();
    act(() => store.getState().updateElement('window-1', { width: 2 } as Partial<Element>));
    expect(stored(store).max_window_open_area).toBeUndefined();
  });
});
