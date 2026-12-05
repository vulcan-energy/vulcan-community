// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { compactElementMessage } from '../../geometry/validation/types';
import { fieldRowNode } from '../../lib/fieldKey';

type Store = ReturnType<typeof createGeometryStore>;

const line = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1, z: 0 }, { x: x2, y: y2, z: 0 }];
const square = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }];

function model(elements: readonly Record<string, unknown>[]): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(elements.map((element) => ({ zoneId, ...element })) as never);
  return store;
}

const idOf = (store: Store, name: string) =>
  store.getState().elementIds.find((id) => store.getState().elementsById[id]?.name === name)!;

function open(store: Store, name: string) {
  return render(
    <GeometryEditorServicePortsProvider
      schemaPort={canonicalGeometrySchemaPort}
      workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    >
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: idOf(store, name) } as never} setSelection={vi.fn()}
          useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

/** The row the form shows a field in, as the forms mark it (the lookup Select and the field messages use). */
const fieldRow = (container: HTMLElement, fieldKey: string) => fieldRowNode(container, fieldKey);

// The walls round the floor, so its corners meet walls (no warning beside the errors under test).
const walls = [line(0, 0, 4, 0), line(4, 0, 4, 4), line(4, 4, 0, 4), line(0, 4, 0, 0)].map((coordinates, i) => ({
  type: 'BuildingElementOpaque', name: `Wall ${i + 1}`, coordinates, height: 2.5, pitch: 90,
}));
const groundFloor = (fields: Record<string, unknown> = {}) => ({
  type: 'BuildingElementGround', name: 'Floor', coordinates: square, total_area: 16, perimeter: 16, ...fields,
});
/** The live target check's missing-field items on the floor, as the converter reports them. */
const liveCheck = (store: Store, fields: readonly string[]) => act(() => store.setState({ targetValidation: { hemVersion: 'v', items: fields.map((field) => ({
  code: 'E026', path: '/Zone/Zone 1/BuildingElement/Floor', keyword: 'required', message: `"${field}" is a required property`, source: 'schema',
})) } } as never));

/** The messages the form shows: under fields and under the header row. */
const messages = (container: HTMLElement) =>
  [...container.querySelectorAll('.field-issue-message, .standard-input-error-text, .standard-dropdown-error-text')].map((node) => node.textContent).join(' | ');

describe('a ground floor without a floor type', () => {
  it('asks for the floor type and the wall thickness at their fields, and for nothing a floor type brings', async () => {
    const store = model([groundFloor()]);
    // The converter asks for the wall thickness (every floor type takes it) and, now, no basement input.
    liveCheck(store, ['floor_type', 'thickness_walls', 'thickness_walls']);
    const { container } = open(store, 'Floor');

    await waitFor(() => expect(fieldRow(container, 'floor_type')?.textContent).toContain('Choose the floor type.'));
    // Every floor type takes the wall thickness, so the form shows it now: its message is at the field, once, with no
    // second line under it saying the same.
    expect(fieldRow(container, 'thickness_walls')?.textContent).toContain('Enter the wall thickness.');
    // Two schema rules ask for it: it shows once.
    expect(container.textContent!.split('Enter the wall thickness.').length - 1).toBe(1);
    expect(container.textContent).not.toContain('so enter it');
    // A basement's depth and wall resistance wait for the floor type.
    expect(messages(container)).not.toMatch(/basement|is required/i);
  });

  it('shows the live check\'s message once when it reports a field twice', async () => {
    const store = model([groundFloor({ floor_type: 'Heated_basement', thickness_walls: 0.3 })]);
    const path = '/Zone/Zone 1/BuildingElement/Floor';
    const required = (field: string) => ({ code: 'E026', path, keyword: 'required', message: `"${field}" is a required property`, source: 'schema' });
    act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [required('depth_basement_floor'), required('depth_basement_floor')] } } as never));
    const { container } = open(store, 'Floor');

    await waitFor(() => expect(fieldRow(container, 'depth_basement_floor')?.textContent).toContain('Enter the basement floor depth.'));
    expect(container.textContent!.split('Enter the basement floor depth.').length - 1).toBe(1);
  });
});

describe('the issue count badges beside the name', () => {
  it('count errors and warnings apart; a badge selects the first field with that severity', async () => {
    const store = model([...walls, groundFloor()]);
    act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [
      { code: 'E026', path: '/Zone/Zone 1/BuildingElement/Floor', keyword: 'required', message: '"thickness_walls" is a required property', source: 'schema' },
      { code: 'W_X', path: '/Zone/Zone 1/BuildingElement/Floor/perimeter', message: 'Check the perimeter.', source: 'build', severity: 'warning' },
    ] } } as never));
    const { container } = open(store, 'Floor');

    const errors = await screen.findByRole('button', { name: /^2 errors to fix/ });
    const warnings = screen.getByRole('button', { name: /^1 warning to check/ });
    // In the header, beside the name, in the Elements panel's badge style.
    expect(errors.closest('.element-editor-header')).not.toBeNull();
    expect(errors).toHaveClass('elements-panel__status-chip--critical');
    expect(warnings).toHaveClass('elements-panel__status-chip--warning');
    expect(errors.textContent).toBe('2');
    // No list to open: the messages are under their fields.
    expect(container.querySelector('.validation-summary')).toBeNull();

    fireEvent.click(errors);
    expect(fieldRow(container, 'floor_type')!.contains(document.activeElement)).toBe(true);
    expect(fieldRow(container, 'floor_type')).toHaveAttribute('data-signposted');
    fireEvent.click(warnings);
    expect(fieldRow(container, 'perimeter')!.contains(document.activeElement)).toBe(true);
  });

  it('one issue shows as a badge too', async () => {
    const store = model([...walls, groundFloor({ thickness_walls: 0.3 })]);
    await act(async () => { open(store, 'Floor'); });
    expect(await screen.findByRole('button', { name: /^1 error to fix/ })).toHaveTextContent('1');
    expect(screen.queryByRole('button', { name: /warning/ })).toBeNull();
  });
});

describe('a field with two issues', () => {
  it('shows both messages, error first, and the badges count what is shown', async () => {
    const store = model([...walls, groundFloor({ thickness_walls: 0.3, floor_type: 'Slab_no_edge_insulation' })]);
    act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [
      { code: 'W_X', path: '/Zone/Zone 1/BuildingElement/Floor/perimeter', message: 'Check the perimeter.', source: 'build', severity: 'warning' },
      { code: 'E_X', path: '/Zone/Zone 1/BuildingElement/Floor/perimeter', message: 'The perimeter is too short.', source: 'build' },
    ] } } as never));
    const { container } = open(store, 'Floor');

    await waitFor(() => expect(fieldRow(container, 'perimeter')!.querySelectorAll('.field-issue-message')).toHaveLength(2));
    const [first, second] = [...fieldRow(container, 'perimeter')!.querySelectorAll('.field-issue-message')];
    expect(first).toHaveClass('field-issue-message--error');
    expect(second).toHaveClass('field-issue-message--warning');
    expect(screen.getByRole('button', { name: /^1 error to fix/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^1 warning to check/ })).toBeTruthy();
    // The control is outlined (its mark) and names both messages.
    const input = fieldRow(container, 'perimeter')!.querySelector('input')!;
    expect(input).toHaveAttribute('data-field-issue', 'error');
    expect(input.getAttribute('aria-describedby')).toContain(first!.id);
    expect(input.getAttribute('aria-describedby')).toContain(second!.id);
  });
});

describe('a control that shows its own error', () => {
  it('keeps it, and the row\'s other messages show under it and are named by the control', async () => {
    const store = model([{ type: 'BuildingElementPartyWall', name: 'Party', coordinates: line(0, 0, 4, 0), height: 2.5, pitch: 90,
      extra_json: { party_wall_cavity_type: 'Bogus' } }]);
    act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [
      { code: 'W_X', path: '/Zone/Zone 1/BuildingElement/Party/party_wall_cavity_type', message: 'Check the cavity type.', source: 'build', severity: 'warning' },
    ] } } as never));
    const { container } = open(store, 'Party');

    const row = await waitFor(() => {
      const node = fieldRow(container, 'party_wall_cavity_type')!;
      expect(node.querySelector('.standard-dropdown-error-text')?.textContent).toBe('Choose a cavity type supported by this model.');
      return node;
    });
    await waitFor(() => expect(row.querySelector('.field-issue-message--warning')?.textContent).toContain('Check the cavity type.'));
    const select = row.querySelector('select')!;
    expect(select.getAttribute('aria-describedby')).toContain(row.querySelector('.field-issue-message')!.id);
    expect(screen.getByRole('button', { name: /^1 warning to check/ })).toBeTruthy();
  });
});

describe('a control that React replaces', () => {
  it('takes the mark over: the new control is outlined and named', async () => {
    const store = model([...walls, groundFloor({ thickness_walls: 0.3 })]);
    const { container } = open(store, 'Floor');
    const row = await waitFor(() => {
      const node = fieldRow(container, 'floor_type')!;
      expect(node.querySelector('select')).toHaveAttribute('data-field-issue', 'error');
      return node;
    });
    const old = row.querySelector('select')!;
    const replacement = old.cloneNode(true) as HTMLSelectElement;
    ['data-field-issue', 'aria-describedby', 'aria-invalid', 'data-field-issue-invalid'].forEach((name) => replacement.removeAttribute(name));
    act(() => { old.replaceWith(replacement); });
    await waitFor(() => expect(replacement).toHaveAttribute('data-field-issue', 'error'));
    expect(replacement).toHaveAttribute('aria-invalid', 'true');
    expect(replacement.getAttribute('aria-describedby')).toContain(row.querySelector('.field-issue-message')!.id);
  });
});

describe('a field message', () => {
  it('is red for an error and amber for a warning, with its icon, names itself to a screen reader, and clears at once', async () => {
    const store = model([...walls, groundFloor({ thickness_walls: 0.3 })]);
    act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [
      { code: 'W_X', path: '/Zone/Zone 1/BuildingElement/Floor/perimeter', message: 'Check the perimeter.', source: 'build', severity: 'warning' },
    ] } } as never));
    const { container } = open(store, 'Floor');

    const error = await waitFor(() => fieldRow(container, 'floor_type')!.querySelector('.field-issue-message')!);
    expect(error).toHaveClass('field-issue-message--error');
    expect(error.querySelector('svg')).not.toBeNull();
    const warning = await waitFor(() => fieldRow(container, 'perimeter')!.querySelector('.field-issue-message')!);
    expect(warning).toHaveClass('field-issue-message--warning');
    // The control reads as invalid (an error only) and is described by its message.
    const select = fieldRow(container, 'floor_type')!.querySelector('select')!;
    await waitFor(() => expect(select).toHaveAttribute('aria-invalid', 'true'));
    expect(select.getAttribute('aria-describedby')).toContain(error.id);
    const perimeter = fieldRow(container, 'perimeter')!.querySelector('input')!;
    expect(perimeter.getAttribute('aria-invalid')).not.toBe('true');
    expect(perimeter.getAttribute('aria-describedby')).toContain(warning.id);

    // Fixed: the message, the outline's message and the screen reader's flag go at once.
    act(() => store.getState().updateElement(idOf(store, 'Floor'), { floor_type: 'Slab_no_edge_insulation' } as never));
    await waitFor(() => expect(fieldRow(container, 'floor_type')!.querySelector('.field-issue-message')).toBeNull());
    expect(select).not.toHaveAttribute('aria-invalid', 'true');
    expect(select.getAttribute('aria-describedby') ?? '').not.toContain(error.id);
  });
});

describe('the header row', () => {
  it('shows its fields\' messages in the list under it, styled as field messages, not in the row', async () => {
    const store = model([...walls, groundFloor({ thickness_walls: 0.3, floor_type: 'Slab_no_edge_insulation' })]);
    const { container } = open(store, 'Floor');
    const id = idOf(store, 'Floor');
    // The user clears the name. The store refuses a blank name (a saved row with no name does not
    // open), so the form keeps the blank draft, shows why, and writes nothing.
    const name = fieldRow(container, 'name')!.querySelector('input')!;
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.blur(name);
    await waitFor(() => expect(container.querySelector('[data-rowless-issues]')?.textContent).toContain('Enter a name for the element.'));
    expect(store.getState().elementsById[id]!.name).toBe('Floor');
    expect(container.querySelector('[data-rowless-issues] .field-issue-message--error')).not.toBeNull();
    // The name's control is still outlined and names its message.
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(name).toHaveAttribute('data-field-issue', 'error');
    expect(name.getAttribute('aria-describedby')).toContain(container.querySelector('[data-rowless-issues] .field-issue-message')!.id);
    expect(container.querySelector('.element-editor-header .field-issue-message, .element-editor-meta-row .field-issue-message')).toBeNull();
  });
});

/** Keys an issue names that are the drawing, not a form field. */
const DRAWING_KEYS = new Set(['coordinates', 'floor_stack']);

/**
 * Every element type: each issue on a field has that field's row, with its message (UI_Conventions §5). A field under
 * More has no row until More opens: its message is in the list under the header row.
 */
describe('each issue shows at its field', () => {
  const cases: Array<[string, Record<string, unknown>[], string[]?]> = [
    ['Floor', [groundFloor()]],
    ['Wall', [{ type: 'BuildingElementOpaque', name: 'Wall', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Window', [
      { type: 'BuildingElementOpaque', name: 'Host', coordinates: line(0, 0, 4, 0), height: 2.5, pitch: 90 },
      { type: 'BuildingElementTransparent', name: 'Window', coordinates: line(1, 0, 2, 0), pitch: 90 },
    ], ['mid_height', 'max_window_open_area']],
    ['Party', [{ type: 'BuildingElementPartyWall', name: 'Party', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Adjacent', [{ type: 'BuildingElementAdjacentConditionedSpace', name: 'Adjacent', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Shade', [{ type: 'ContextShading', name: 'Shade', coordinates: line(0, -5, 4, -5), start_angle: 0, end_angle: 90, distance: 5 }]],
    ['Unheated', [{ type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Unheated', coordinates: line(0, 0, 4, 0), pitch: 90 }], ['thermal_resistance_unconditioned_space']],
    ['Bridge', [{ type: 'ThermalBridgeLinear', name: 'Bridge', coordinates: line(0, 0, 4, 0), length: 4 }]],
    ['Point', [{ type: 'ThermalBridgePoint', name: 'Point', coordinates: [{ x: 1, y: 1, z: 0 }] }]],
    ['Duct', [{ type: 'MechanicalVentilationDuctwork', name: 'Duct', coordinates: line(0, 0, 2, 0) }]],
    ['Light', [{ type: 'Lighting', name: 'Light', coordinates: [{ x: 1, y: 1, z: 0 }], count: 0 }]],
  ];

  it.each(cases)('%s', async (name, elements, underMore = []) => {
    const store = model(elements);
    const { container } = open(store, name);
    const element = store.getState().elementsById[idOf(store, name)]!;
    const { issues } = store.getState().validateElement(element, store.getState().elementsById);
    await waitFor(() => {
      const shown = issues.filter((issue) => issue.fieldKey && fieldRow(container, issue.fieldKey)
        && !fieldRow(container, issue.fieldKey)!.closest('.element-editor-header, .element-editor-meta-row'));
      expect(shown.length).toBeGreaterThan(0);
      // Every issue on a field has that field's row, except the drawing's own keys, which the canvas shows.
      const rowless = issues.filter((issue) => issue.fieldKey && !DRAWING_KEYS.has(issue.fieldKey) && !underMore.includes(issue.fieldKey) && !fieldRow(container, issue.fieldKey));
      expect(rowless.map((issue) => `${issue.fieldKey}: ${issue.message}`)).toEqual([]);
      // A field under the closed More: its message is under the header row.
      for (const key of underMore) {
        const issue = issues.find((other) => other.fieldKey === key)!;
        expect(container.querySelector('[data-rowless-issues]')?.textContent).toContain(compactElementMessage(issue.message, element));
      }
      for (const issue of shown) {
        const row = fieldRow(container, issue.fieldKey!)!;
        // A field shows one message: its first error.
        const first = issues.find((other) => other.fieldKey && fieldRow(container, other.fieldKey) === row)!;
        expect(row.textContent, `${issue.fieldKey}: ${issue.message}`).toContain(compactElementMessage(first.message, element));
      }
    });
  });
});
