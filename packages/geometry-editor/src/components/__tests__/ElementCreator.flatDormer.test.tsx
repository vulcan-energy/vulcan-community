// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

// A mono-pitch dormer the dormer tool placed on a vaulted bungalow roof. `editor_parts.rs`
// converts the same roof with a flat dormer (`bungalow_flat_dormer.csv`) on FHS and an EPC new build.
const drawing = parseCsvToGeometry(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs/bungalow_vault_dormer.csv'), 'utf8'));
const elements = drawing.elements as Element[];

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

/** Opens the roof's own fields under its row (mock-4: Roof · Edit ›). */
const openRoof = async () => fireEvent.click(await screen.findByRole('button', { name: 'Edit ›' }));

it('offers the flat dormer on a target with no existing-building EPC form', async () => {
  // The canonical port's rules: not the existing-building EPC.
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await openRoof();
  const shape = await screen.findByRole('group', { name: 'Dormer shape' });
  expect(within(shape).getByRole('button', { name: 'Flat' })).toBeInTheDocument();
  expect(within(shape).getByRole('button', { name: 'Mono' })).toHaveAttribute('aria-pressed', 'true');
});

it('shows a derived roof pitch rounded, as the other dormer measurements', async () => {
  // The dormer tool stores the pitch its drawn roof has, to 3 decimals.
  const derived = elements.map((e) => {
    const bundle = e.extra_json?.dormer_bundle as { parameters?: Record<string, unknown> } | undefined;
    return bundle?.parameters
      ? { ...e, extra_json: { ...e.extra_json, dormer_bundle: { ...bundle, parameters: { ...bundle.parameters, dormerRoofPitch: 10.517 } } } } as Element
      : e;
  });
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(derived.map((e) => [e.id, e])), elementIds: derived.map((e) => e.id), defaultsLoading: false } as never);
  const front = derived.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  // The roof row says it rounded too.
  expect(await screen.findByText('Mono · 10.52° · heated')).toBeInTheDocument();
  await openRoof();
  const pitch = (await screen.findByText('Roof pitch')).closest('.part-editor__field')!;
  expect(pitch.querySelector('input')).toHaveValue('10.52');
  // Shown rounded; the stored pitch stays the drawn roof's.
  const anchor = Object.values(store.getState().elementsById).find((e) => e.name === front.name)!;
  expect((anchor.extra_json?.dormer_bundle as { parameters: { dormerRoofPitch: number } }).parameters.dormerRoofPitch).toBe(10.517);
});

it('gives every dormer field label its tooltip, with no notes or help lines', async () => {
  // A dual pitch dormer (the saved parameters say so): its Roof pitch is the side slopes'.
  const dual = elements.map((e) => {
    const bundle = e.extra_json?.dormer_bundle as { parameters?: Record<string, unknown> } | undefined;
    return bundle?.parameters
      ? { ...e, extra_json: { ...e.extra_json, dormer_bundle: { ...bundle, parameters: { ...bundle.parameters, dormerType: 'gable-front' } } } } as Element
      : e;
  });
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(dual.map((e) => [e.id, e])), elementIds: dual.map((e) => e.id), defaultsLoading: false } as never);
  const front = dual.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await openRoof();
  await screen.findByText('Roof pitch');
  const tips: Record<string, RegExp> = {
    On: /pitch above 0° and below 89.5°/,
    Shape: /hip dormer is entered as a dual dormer/,
    Width: /one side wall to the other/,
    'Front height': /base on the roof slope to the front edge/,
    'Roof pitch': /On a dual or hip dormer, it is the angle of the sloping sides/,
    'Window width': /gap between the window and each side/,
    'Window height': /below the dormer roof/,
    'Sill height': /above the base of the front wall/,
    'Frame fraction': /Share of the window area taken by the frame/,
    Roof: /Select Edit to change them/,
    'Space below': /over heated space/,
    Parts: /front wall, side walls, roof and window/,
  };
  for (const [label, tip] of Object.entries(tips)) {
    const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.tooltip-container')!;
    expect(trigger, label).toBeTruthy();
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(tip), label).toBeTruthy();
    fireEvent.mouseLeave(trigger);
  }
  expect(screen.queryByText(/Changes redraw the dormer/)).toBeNull();
  expect(document.body.querySelector('.part-editor__note, .part-editor__required, .part-editor__help')).toBeNull();
});

it('redraws the dormer when its shape changes, and says why when the dormer does not fit, keeping the shape it has', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const stored = () => (Object.values(store.getState().elementsById).find((e) => e.id === front.id)!.extra_json?.dormer_bundle as { parameters: { dormerType: string } }).parameters.dormerType;
  await openRoof();
  const shape = await screen.findByRole('group', { name: 'Dormer shape' });
  fireEvent.click(within(shape).getByRole('button', { name: 'Hip' }));
  expect(stored()).toBe('hip');
  expect(within(shape).getByRole('button', { name: 'Hip' })).toHaveAttribute('aria-pressed', 'true');
  // A front wall taller than the slope allows: the front is drawn lower, and the roof keeps its pitch.
  const input = async (label: string) => (await screen.findByText(label)).closest('.part-editor__field')!.querySelector('input')!;
  fireEvent.change(await input('Front height'), { target: { value: '9' } });
  fireEvent.blur(await input('Front height'));
  expect(screen.queryByRole('alert')).toBeNull();
  // A roof pitch too steep for the slope: the dormer cannot be drawn, and the panel says why under the roof's fields.
  fireEvent.change(await input('Roof pitch'), { target: { value: '80' } });
  fireEvent.blur(await input('Roof pitch'));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(/does not fit on .* with a roof pitch of 80°\. Change the roof pitch or the dormer width, or move it down the slope\./);
  expect((await screen.findByText('Space below')).closest('.part-editor__field')!.nextElementSibling).toBe(alert);
  fireEvent.click(within(shape).getByRole('button', { name: 'Dual' }));
  expect(stored()).toBe('hip');
  expect(within(shape).getByRole('button', { name: 'Hip' })).toHaveAttribute('aria-pressed', 'true');
});

it('does not offer Space below on a dormer roof with no slope', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await openRoof();
  // A sloped roof is asked; a level one is not, as the roof panel does not ask (`notPitchedRoofPatch`).
  expect(await screen.findByRole('group', { name: 'Dormer roof' })).toBeInTheDocument();
  const pitch = (await screen.findByText('Roof pitch')).closest('.part-editor__field')!.querySelector('input')!;
  fireEvent.change(pitch, { target: { value: '0' } });
  fireEvent.blur(pitch);
  expect(screen.queryByRole('group', { name: 'Dormer roof' })).toBeNull();
});

it('lays the dormer out as a part (mock-4): its roof in one row with Edit, its parts as chips, and no type, shape or storey row', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect(await screen.findByText('Dormer')).toHaveClass('part-editor__kind');
  expect(document.body.querySelector('.element-editor-meta-row')).toBeNull();
  // The roof row: its shape, pitch and space below; Edit opens its fields, and Close hides them.
  const row = (await screen.findByRole('button', { name: 'Edit ›' })).closest('.part-editor__roof-row')!;
  expect(row).toHaveTextContent(/^Mono · [\d.]+° · heated/);
  expect(screen.queryByRole('group', { name: 'Dormer shape' })).toBeNull();
  await openRoof();
  expect(screen.getByRole('group', { name: 'Dormer shape' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('group', { name: 'Dormer shape' })).toBeNull();
  // Each part chip opens that part's fabric under the chips; a second click closes it.
  const chips = (await screen.findByText('Parts')).closest('.part-editor__field')!;
  expect(within(chips as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(['Front', 'Cheeks', 'Roof', 'Window']);
  expect(screen.queryByText('Applies to both cheek walls together.')).toBeNull();
  fireEvent.click(within(chips as HTMLElement).getByRole('button', { name: 'Cheeks' }));
  expect(within(chips as HTMLElement).getByRole('button', { name: 'Cheeks' })).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByText('Applies to both cheek walls together.')).toBeInTheDocument();
  fireEvent.click(within(chips as HTMLElement).getByRole('button', { name: 'Cheeks' }));
  expect(screen.queryByText('Applies to both cheek walls together.')).toBeNull();
  // Done, Duplicate and Delete, as a part's.
  for (const name of ['Done', 'Duplicate', 'Delete']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
});

describe('the dormer Front window choice', () => {
  const WINDOW = 'Roof 1 Wall (S) slope Dormer Window';
  const setup = () => {
    const shading = { id: 'sh', name: 'Dormer overhang', type: 'WindowShading', zoneId: elements[0]!.zoneId, parent_element: WINDOW, shading_type: 'overhang', depth: 0.3, distance: 0, coordinates: [{ x: 0, y: 0, z: 0 }] } as unknown as Element;
    const all = [...elements, shading];
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id), defaultsLoading: false } as never);
    store.getState().seedHistory('open');
    const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const names = () => Object.values(store.getState().elementsById).map((e) => e.name);
    return { store, names };
  };

  it('removes the front window with its shading in one undo step, and Yes adds a fresh one', async () => {
    const { store, names } = setup();
    const choice = await screen.findByRole('group', { name: 'Front window' });
    expect(within(choice).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(choice).getByRole('button', { name: 'No' }));
    expect(names()).not.toContain(WINDOW);
    expect(names()).not.toContain('Dormer overhang');
    act(() => store.getState().undo());
    expect(names()).toContain(WINDOW);
    expect(names()).toContain('Dormer overhang');
    act(() => store.getState().redo());
    expect(names()).not.toContain(WINDOW);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Front window' })).getByRole('button', { name: 'Yes' }));
    expect(names()).toContain(WINDOW);
  });

  it('does not bring back a front window the dormer no longer has when the dormer changes', async () => {
    const { store, names } = setup();
    const choice = await screen.findByRole('group', { name: 'Front window' });
    const id = Object.values(store.getState().elementsById).find((e) => e.name === WINDOW)!.id;
    act(() => store.getState().removeElement(id));
    expect(within(choice).getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
    const width = (await screen.findByText('Width')).closest('.part-editor__field')!.querySelector('input')!;
    fireEvent.change(width, { target: { value: '2.2' } });
    fireEvent.blur(width);
    expect(names()).not.toContain(WINDOW);
  });
});

describe('the dormer Side windows choice (existing building)', () => {
  const FRONT = 'Roof 1 Wall (S) slope Dormer Front Wall';
  const setup = () => {
    // A saved answer is ignored: the side windows are the members the dormer has.
    const saved = elements.map((e) => {
      if (e.name !== FRONT) return e;
      const bundle = (e.extra_json as { dormer_bundle: { parameters: Record<string, unknown> } }).dormer_bundle;
      return { ...e, extra_json: { ...e.extra_json, dormer_bundle: { ...bundle, parameters: { ...bundle.parameters, sideWindows: true } } } } as Element;
    });
    const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: true }) };
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(saved.map((e) => [e.id, e])), elementIds: saved.map((e) => e.id), defaultsLoading: false } as never);
    store.getState().seedHistory('open');
    const front = saved.find((e) => e.name === FRONT)!;
    render(
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const sides = () => Object.values(store.getState().elementsById).flatMap((e) => {
      const role = (e.extra_json as { dormer_bundle?: { role?: string } } | undefined)?.dormer_bundle?.role;
      return role?.endsWith('-side-window') ? [role] : [];
    }).sort();
    return { store, sides };
  };
  const changeWidth = async () => {
    const width = (await screen.findByText('Width')).closest('.part-editor__field')!.querySelector('input')!;
    fireEvent.change(width, { target: { value: '2.2' } });
    fireEvent.blur(width);
  };

  it('ignores a saved answer, adds both side windows on Yes, and never brings back one the dormer no longer has', async () => {
    const { store, sides } = setup();
    const choice = await screen.findByRole('group', { name: 'Side windows' });
    expect(within(choice).getByRole('button', { name: 'No side windows' })).toHaveAttribute('aria-pressed', 'true');
    await changeWidth();
    expect(sides()).toEqual([]);
    fireEvent.click(within(choice).getByRole('button', { name: 'Both sides' }));
    expect(sides()).toEqual(['left-side-window', 'right-side-window']);
    // A value the assessor set on a window survives a change to the dormer.
    const byRole = (role: string) => Object.values(store.getState().elementsById).find((e) => (e.extra_json as { dormer_bundle?: { role?: string } } | undefined)?.dormer_bundle?.role === role)!;
    for (const [role, u] of [['window', 1.4], ['right-side-window', 1.1]] as const) {
      const el = byRole(role);
      act(() => store.getState().updateElement(el.id, { extra_json: { ...el.extra_json, u_value: u } } as Partial<Element>));
    }
    await changeWidth();
    expect((byRole('window').extra_json as Record<string, unknown>).u_value).toBe(1.4);
    expect((byRole('right-side-window').extra_json as Record<string, unknown>).u_value).toBe(1.1);
    const left = Object.values(store.getState().elementsById).find((e) => (e.extra_json as { dormer_bundle?: { role?: string } } | undefined)?.dormer_bundle?.role === 'left-side-window')!;
    act(() => store.getState().removeElement(left.id));
    await changeWidth();
    expect(sides()).toEqual(['right-side-window']);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Side windows' })).getByRole('button', { name: 'No side windows' }));
    expect(sides()).toEqual([]);
  });
});
