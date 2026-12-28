// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const choice = { _vulcan_ui_opening_part: 'top', _vulcan_overheating_opening_style: 'side_hung', _vulcan_overheating_opening_angle: 30, _vulcan_width_fraction: 0.5 };
const window = (id: string, x: number, extra: Record<string, unknown>) => ({
  id, name: id, type: 'BuildingElementTransparent', zoneId: 'z', width: 1.2, height: 1.3, base_height: 0.9, pitch: 90,
  free_area_height: 1.1, mid_height: 1.65, frame_area_fraction: 0.25,
  coordinates: [{ x, y: 0, z: 0 }, { x: x + 1.2, y: 0, z: 0 }], extra_json: extra,
}) as unknown as Element;

it("copies a window's opening choice with its window parts, and offers How it opens for every window", () => {
  const elements = [window('W1', 0, choice), window('W2', 3, {})];
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const ids = elements.map((e) => e.id);
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: ids, selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect(screen.getAllByLabelText('How it opens').length).toBeGreaterThan(0);
  const parts = screen.getByText('Window part list').closest('details')!;
  parts.open = true;
  fireEvent(parts, new Event('toggle'));
  fireEvent.click(screen.getByRole('button', { name: /^Use for all: copy window parts from W1 to/ }));
  expect(store.getState().elementsById.W2!.extra_json).toMatchObject(choice);
});

it('offers Security risk only for windows that take one: a conservatory roof glazing takes none', () => {
  // On the conservatory's roof, as the part draws it.
  const roof = { id: 'CR', name: 'C roof', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], pitch: 20, extra_json: { hemie_bundle: { kind: 'conservatory', bundle_id: 'c1', role: 'roof', host_wall: 'W' } } } as unknown as Element;
  const roofGlazing = (id: string, x: number) => ({ ...window(id, x, { hemie_bundle: { kind: 'conservatory', bundle_id: 'c1', role: 'roof-glazing', host_wall: 'W' } }), parent_element: 'C roof' }) as Element;
  const panel = (elements: Element[]) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const ids = elements.map((e) => e.id);
    const all = [...elements, roof];
    store.setState({ elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id), selectedElementIds: ids, defaultsLoading: false } as never);
    const view = render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    return { store, view };
  };
  // W2 holds Yes as the value the store filled: setting Yes here is still the user's choice, which HEM:EPC takes.
  const { store, view } = panel([window('W1', 0, {}), window('W2', 6, { security_risk: true }), roofGlazing('R1', 3)]);
  fireEvent.change(screen.getByRole('combobox', { name: 'Security risk' }), { target: { value: 'true' } });
  expect(store.getState().elementsById.W1!.extra_json).toMatchObject({ security_risk: true });
  expect(store.getState().elementsById.W2).toMatchObject({ _windowSecurityRiskUserOverride: true, extra_json: { security_risk: true } });
  expect(store.getState().elementsById.R1!.extra_json).not.toHaveProperty('security_risk');
  view.unmount();
  // A flat above the ground floor: the run takes No for both windows the user has not chosen, though
  // the editor stored Yes for their storey; the panel shows what the run takes.
  const flat = panel([window('F1', 0, { security_risk: true }), window('F2', 3, { security_risk: true })]);
  act(() => flat.store.setState({ targetValidation: { hemVersion: 'epc', items: [], systemDefaults: { weatherCurves: [], derived: ['F1', 'F2'].map((name) => (
    { path: `/Window Elements/${name}`, field: 'security_risk', value: false, from: 'an upper floor' })) } } }));
  const risk = () => screen.getByRole('combobox', { name: 'Security risk' });
  expect(risk()).toHaveValue('false');
  // A choice goes back to the default by the chip that names it, as the fields beside it.
  fireEvent.change(risk(), { target: { value: 'true' } });
  expect(risk()).toHaveValue('true');
  fireEvent.click(screen.getByRole('button', { name: /^Security risk: / }));
  expect(risk()).toHaveValue('false');
  for (const id of ['F1', 'F2']) expect(flat.store.getState().elementsById[id]!.extra_json).not.toHaveProperty('security_risk');
  flat.view.unmount();
  panel([roofGlazing('R1', 0), roofGlazing('R2', 3)]);
  expect(screen.queryByRole('combobox', { name: 'Security risk' })).toBeNull();
});

it('on an existing building, offers close shading only for windows that take it and names the bay windows a change also changes', () => {
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as typeof canonicalGeometrySchemaPort;
  const tagged = (id: string, x: number, host: string) => ({ ...window(id, x, {}), parent_element: host }) as Element;
  const wall = (name: string, role: string) => ({
    id: name, name, type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], width: 1, height: 2.4, pitch: 90,
    extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'b1', role, host_wall: 'W' } },
  }) as unknown as Element;
  const roof = { id: 'CR', name: 'C roof', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [], pitch: 20, extra_json: { hemie_bundle: { kind: 'conservatory', bundle_id: 'c1', role: 'roof', host_wall: 'W' } } } as unknown as Element;
  const elements = [wall('Bay left', 'left-wall'), wall('Bay right', 'right-wall'), roof, tagged('L', 0, 'Bay left'), tagged('R', 3, 'Bay right'), tagged('Light', 6, 'C roof'), tagged('Light 2', 9, 'C roof')];
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epcPort });
  const ids = ['L', 'Light'];
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Overhang' }), { target: { value: 'common roof' } });
  expect(store.getState().elementsById.L!.extra_json).toMatchObject({ overhang: 'common roof' });
  // The other bay side follows; the conservatory roof's glazing takes no close shading.
  expect(store.getState().elementsById.R!.extra_json).toMatchObject({ overhang: 'common roof' });
  expect(store.getState().elementsById.Light!.extra_json).not.toHaveProperty('overhang');
  // One line per group, each with only the values that group shares.
  expect(screen.getByText("Bay sides: HEM:EPC takes one opening type, security risk and close shading. A change here also changes 'R'.")).toBeTruthy();
  expect(screen.getByText("Conservatory roof: HEM:EPC takes one opening type. A change here also changes 'Light 2'.")).toBeTruthy();
});

/** The panel of an existing building's windows, each with these sections, selected in the order given. */
const sectionsPanel = (sections: Record<string, unknown[] | undefined>, ids = Object.keys(sections)) => {
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as typeof canonicalGeometrySchemaPort;
  const elements = Object.entries(sections).map(([id, window_sections], i) => window(id, i * 3, window_sections ? { window_sections } : {}));
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epcPort });
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), selectedElementIds: ids, defaultsLoading: false } as never);
  const view = render(
    <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { view, sectionsOf: (id: string) => store.getState().elementsById[id]!.extra_json?.window_sections };
};

it.each([[2, ['W1', 'W2', 'W3']], [2, ['W3', 'W2', 'W1']], [3, ['W1', 'W2', 'W3']], [3, ['W3', 'W2', 'W1']]] as const)(
  'keeps setting the windows it started with when a section is added, beside a window of %i sections, selected as %j', (count, order) => {
    const own = Array.from({ length: count }, () => ({ window_type: 'closed' }));
    const { sectionsOf } = sectionsPanel({ W1: own, W2: [{ window_type: 'closed' }], W3: undefined }, [...order]);
    fireEvent.click(screen.getByRole('button', { name: 'Add glazing section' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Section 2 opening type' }), { target: { value: 'full opening' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Section 1 opening type' }), { target: { value: 'sliding window' } });
    for (const id of ['W2', 'W3']) expect(sectionsOf(id)).toEqual([{ window_type: 'sliding window' }, { window_type: 'full opening' }]);
    expect(sectionsOf('W1')).toEqual(own);
    expect(screen.getByText('This does not change 1 window. Select it to set its opening type.')).toBeTruthy();
  });

it('on an existing building, sets the glazing sections of several windows, and a change to one value keeps the others that differ', () => {
  const panel = sectionsPanel;
  // A fixed pane beside a casement, on both windows at once.
  const plain = panel({ W1: undefined, W2: undefined });
  fireEvent.change(screen.getByRole('combobox', { name: 'Opening type' }), { target: { value: 'full opening' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add glazing section' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Section 2 opening type' }), { target: { value: 'closed' } });
  for (const id of ['W1', 'W2']) expect(plain.sectionsOf(id)).toEqual([{ window_type: 'full opening' }, { window_type: 'closed' }]);
  plain.view.unmount();
  // Two that differ: the panel says so and changes nothing until a value is set.
  const [a, b] = [[{ window_type: 'full opening', width_fraction: 0.3 }, { window_type: 'closed' }], [{ window_type: 'closed', width_fraction: 0.6 }, { window_type: 'closed' }]];
  const differ = panel({ W1: a, W2: b });
  expect(screen.getByRole('combobox', { name: 'Section 1 opening type' })).toHaveDisplayValue('2 values');
  expect([differ.sectionsOf('W1'), differ.sectionsOf('W2')]).toEqual([a, b]);
  fireEvent.change(screen.getByRole('combobox', { name: 'Section 1 opening type' }), { target: { value: 'top third opening' } });
  expect(differ.sectionsOf('W1')).toEqual([{ window_type: 'top third opening', width_fraction: 0.3 }, { window_type: 'closed' }]);
  expect(differ.sectionsOf('W2')).toEqual([{ window_type: 'top third opening', width_fraction: 0.6 }, { window_type: 'closed' }]);
  differ.view.unmount();
  // Of windows with other numbers of sections, those with one are set and the others are counted. The field shows no
  // one value for them all, before and after.
  const uneven = panel({ W1: a, W2: undefined, W3: undefined });
  expect(screen.getByRole('combobox', { name: 'Opening type' })).toHaveDisplayValue('2 values');
  fireEvent.change(screen.getByRole('combobox', { name: 'Opening type' }), { target: { value: 'closed' } });
  expect([uneven.sectionsOf('W1'), uneven.sectionsOf('W2'), uneven.sectionsOf('W3')]).toEqual([a, [{ window_type: 'closed' }], [{ window_type: 'closed' }]]);
  expect(screen.getByRole('combobox', { name: 'Opening type' })).toHaveDisplayValue('2 values');
  expect(screen.getByText('This does not change 1 window. Select it to set its opening type.')).toBeTruthy();
});
it('with the opening type of 1 window of 3 not set, the field reads as other fields that differ do', () => {
  sectionsPanel({ W1: [{ window_type: 'full opening' }], W2: [{ window_type: 'full opening' }], W3: undefined });
  expect(screen.getByRole('combobox', { name: 'Opening type' })).toHaveDisplayValue('2 values');
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Opening type' }));
  const list = screen.getByRole('list', { name: 'Values of Opening type' });
  expect([...list.querySelectorAll('.multi-select-values__value')].map((node) => node.textContent)).toEqual(['Hinged, full height', 'Not stated']);
});

/** Each section's width as the form reads: the typed or grey value, and what its row says of its source. */
const widths = () => screen.getAllByRole('textbox', { name: "Share of the window's width" }).map((input) => [
  (input as HTMLInputElement).value || (input as HTMLInputElement).placeholder,
  input.closest('.standard-input-container')!.querySelector('.field-label-row__source')?.textContent ?? '',
]);
const sectionsAt = (...shares: (number | undefined)[]) => shares.map((width_fraction) => ({ window_type: 'closed', ...(width_fraction !== undefined && { width_fraction }) }));

// HEM:EPC gives the sections with no width an equal share of what the others leave (`hemie.rs` `section_errors`).
it.each([
  ['none stated', [undefined, undefined, undefined], [['33.3', 'equal share'], ['33.3', 'equal share'], ['33.3', 'equal share']]],
  ['one left blank', [0.4, undefined], [['40', ''], ['60', 'the rest']]],
  ['two left blank', [0.4, undefined, undefined], [['40', ''], ['30', 'equal share of the rest'], ['30', 'equal share of the rest']]],
  ['nothing left', [0.7, 0.5, undefined], [['70', ''], ['50', ''], ['—', '']]],
] as const)('shows the width a blank glazing section takes: %s', (_, shares, shown) => {
  sectionsPanel({ W1: sectionsAt(...shares), W2: sectionsAt(...shares) });
  expect(widths()).toEqual(shown);
});

it('lists the width each window gives a blank glazing section where they differ, with no Use for all: a blank follows its own window', () => {
  sectionsPanel({ W1: sectionsAt(0.4, undefined), W2: sectionsAt(0.5, undefined) });
  expect(widths()[1]![0]).toBe('2 values');
  fireEvent.click(screen.getByRole('button', { name: 'Show the 2 values of Section 2 share of the window\'s width' }));
  const list = screen.getByRole('list', { name: 'Values of Section 2 share of the window\'s width' });
  expect([...list.querySelectorAll('.multi-select-values__value')].map((node) => node.textContent)).toEqual(['50%, the rest', '60%, the rest']);
  expect(list.querySelector('.multi-select-values__use')).toBeNull();
});
