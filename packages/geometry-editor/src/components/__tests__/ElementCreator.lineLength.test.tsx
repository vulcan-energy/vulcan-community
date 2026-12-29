// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { createServiceLineCoordinates, resolveServiceLineMode } from '../../lib/serviceLineDrawModes';
import { fieldRowNode } from '../../lib/fieldKey';
import type { TbLineMode } from '../../lib/thermalBridgeLineMode';
import type { Element } from '../../geometry/types';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { compactElementMessage } from '../../geometry/validation/types';
import { ElementCreator } from '../ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const TYPES = [
  { type: 'ThermalBridgeLinear', heightAtEnd: 'tb_z1', fields: { linear_thermal_transmittance: 0.05, parent_element: null } },
  { type: 'WaterPipework', heightAtEnd: 'service_line_z1', fields: { pipework_type: 'primary', location: 'internal' } },
  { type: 'MechanicalVentilationDuctwork', heightAtEnd: 'service_line_z1', fields: { duct_type: 'supply' } },
] as const;
const RISE = 'Enter a height at line end that differs from the start, or choose the Plan shape.';

type Store = ReturnType<typeof createGeometryStore>;
const asksOf = (store: Store) => {
  const line = Object.values(store.getState().elementsById).find((element) => element.name === 'Line')!;
  return validateElementCore(line, store.getState().getElementValidationContext()).issues.map((issue) => compactElementMessage(issue.message, line));
};

/** The line as the canvas writes it from the clicks, open in its form. */
function drawn({ type, fields }: (typeof TYPES)[number], mode: TbLineMode) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
  const coordinates = createServiceLineCoordinates({ x: 0, y: 0 }, { x: mode === 'vertical' ? 0 : 3, y: 0 }, 0.5);
  store.getState().addElements([{
    type, name: 'Line', zoneId: store.getState().zones[0]!.id, ...fields, coordinates,
    length: Math.abs(coordinates[1]!.x - coordinates[0]!.x), extra_json: { _tb_line_mode: mode },
  }] as never);
  const line = () => Object.values(store.getState().elementsById).find((element) => element.name === 'Line') as Element & { length: number };
  const asks = () => asksOf(store);
  const id = line().id;
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const input = async (key: string) => waitFor(() => {
    const field = fieldRowNode(container, key)?.querySelector('input');
    if (!field) throw new Error(`no field ${key}`);
    return field;
  });
  const enter = async (key: string, ...texts: string[]) => {
    const field = await input(key);
    for (const value of texts) fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };
  return { store, container, line, asks, input, enter };
}

// No other test covers a line whose length nobody gave: Vulcan wrote 1 m, and HEM multiplies ψ by it.
describe.each(TYPES)('a $type whose length nobody gave', (kind) => {
  it('asks for the length of a vertical line in a blank field, and takes the length typed there', async () => {
    const { store, line, asks, input, enter } = drawn(kind, 'vertical');
    await waitFor(async () => expect((await input('length')).value).toBe(''));
    expect(asks()).toContain('Enter the length.');

    await enter('length', '0', '0.', '0.8');
    expect(line().coordinates.map((c) => [c.x, c.z])).toEqual([[0, 0.5], [0, 1.3]]);
    expect(line().length).toBe(0.8);
    expect(asks()).not.toContain('Enter the length.');

    act(() => store.getState().undo());
    expect(asks()).toContain('Enter the length.');
  });

  it('asks for the height at line end of a sloping line, and takes the length from it', async () => {
    const { container, line, asks, input, enter } = drawn(kind, 'slope');
    await waitFor(async () => expect((await input(kind.heightAtEnd)).value).toBe(''));
    expect(asks()).toContain(RISE);
    expect(fieldRowNode(container, kind.heightAtEnd)?.textContent).toContain(RISE);

    await enter(kind.heightAtEnd, '4.5');
    expect(line().length).toBe(5);
    expect(asks()).not.toContain(RISE);
  });

  it('keeps the drawn length of a plan line made vertical, and asks for the rise of one made sloping', async () => {
    const { store, line, asks, input } = drawn(kind, 'plan');
    act(() => store.getState().convertServiceLineMode(line().id, 'slope'));
    expect(resolveServiceLineMode(line())).toBe('slope');
    expect((await input(kind.heightAtEnd)).value).toBe('');
    expect(asks()).toContain(RISE);

    act(() => store.getState().convertServiceLineMode(line().id, 'vertical'));
    expect(line().length).toBe(3);
    expect(asks()).not.toContain(RISE);
    expect(asks()).not.toContain('Enter the length.');
  });

  it('keeps a plan line level while a length below 1 m, or a height, is typed', async () => {
    const { line, enter } = drawn(kind, 'plan');
    await enter('length', '0', '0.', '0.5');
    expect(line().coordinates).toMatchObject([{ x: 0, z: 0.5 }, { x: 0.5, z: 0.5 }]);
    expect(line().length).toBe(0.5);
    await enter(kind.type === 'ThermalBridgeLinear' ? 'tb_z0' : 'service_line_z0', '1.2');
    expect(line().coordinates.map((c) => c.z)).toEqual([1.2, 1.2]);
  });

  it.each(['vertical', 'slope'] as const)('moves a whole %s line while its length is not known, so a start height gives none', async (mode) => {
    const { line, asks, enter } = drawn(kind, mode);
    const start = kind.type === 'ThermalBridgeLinear' ? 'tb_z0' : 'service_line_z0';
    await enter(start, '0', '0.', '0.9');
    expect(line().coordinates.map((c) => c.z)).toEqual([0.9, 0.9]);
    expect(asks()).toContain(mode === 'vertical' ? 'Enter the length.' : RISE);

    // Once it is known, a start height moves the start only, also through a text that reads as the end height.
    await enter(kind.heightAtEnd, '2');
    await enter(start, '2', '2.5');
    expect(line().coordinates.map((c) => c.z)).toEqual([2.5, 2]);
  });

  it.each(['plan', 'slope'] as const)('lays the typed length level after a vertical line with none is made %s', async (mode) => {
    const { store, container, line, asks, enter } = drawn(kind, 'vertical');
    act(() => store.getState().convertServiceLineMode(line().id, mode));
    expect(resolveServiceLineMode(line())).toBe(mode);
    expect(asks()).toContain('Enter the length.');
    // Its height at line end alone would be read as its length.
    expect(fieldRowNode(container, kind.heightAtEnd)).toBeNull();

    await enter('length', '2');
    expect(resolveServiceLineMode(line())).toBe(mode);
    expect(line().coordinates).toMatchObject([{ x: 0, y: 0, z: 0.5 }, { x: 2, y: 0, z: 0.5 }]);
    expect(asks().includes(RISE)).toBe(mode === 'slope');
  });

  it.each(['0', ''])('shows the drawn length again, with no ask, after "%s" is typed over it', async (text) => {
    const { line, asks, input, enter } = drawn(kind, 'plan');
    await enter('length', text);
    await waitFor(async () => expect((await input('length')).value).toBe('3'));
    expect(line().length).toBe(3);
    expect(asks()).not.toContain('Enter the length.');
  });

  it('still asks after the model is saved and opened', () => {
    for (const [mode, ask] of [['vertical', 'Enter the length.'], ['slope', RISE]] as const) {
      const { store } = drawn(kind, mode);
      const csv = store.getState().generateCSV();
      act(() => store.getState().loadFromCSV(csv));
      expect(asksOf(store)).toContain(ask);
    }
  });
});
