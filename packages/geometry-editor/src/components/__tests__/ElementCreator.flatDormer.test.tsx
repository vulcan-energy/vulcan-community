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
import { DORMER_DRAWN_SOURCE, dormerNotPlacedLine } from '../../lib/dormerGeometry';
import { currentUndoToast } from '../../lib/undoToast';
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
    'Dormer shape': /hip dormer is entered as a dual dormer/,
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
    const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
    expect(trigger, label).toBeTruthy();
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(tip), label).toBeTruthy();
    fireEvent.mouseLeave(trigger);
  }
  expect(screen.queryByText(/Changes redraw the dormer/)).toBeNull();
  expect(document.body.querySelector('.part-editor__note, .part-editor__required, .part-editor__help')).toBeNull();
});

it('fits the sizes no edit typed when the shape changes, and shows them in their fields', async () => {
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
  const params = () => (Object.values(store.getState().elementsById).find((e) => e.id === front.id)!.extra_json?.dormer_bundle as { parameters: { dormerType: string; frontWallHeight: number; windowHeight: number } }).parameters;
  const input = async (label: string) => (await screen.findByText(label)).closest('.part-editor__field')!.querySelector('input')!;
  await openRoof();
  const before = params();
  // A hip roof lowers the front wall to keep its pitch, and the window under it. No size was typed: both are drawn to
  // fit, and their fields show the sizes drawn.
  fireEvent.click(within(await screen.findByRole('group', { name: 'Dormer shape' })).getByRole('button', { name: 'Hip' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(params().dormerType).toBe('hip');
  expect(params().frontWallHeight).toBeLessThan(before.frontWallHeight);
  expect(params().windowHeight).toBeLessThan(before.windowHeight);
  expect(await input('Front height')).toHaveValue(String(Math.round(params().frontWallHeight * 100) / 100));
  expect(await input('Window height')).toHaveValue(String(Math.round(params().windowHeight * 100) / 100));
});

it('redraws the dormer when its shape changes, fitting the sizes not typed, and refuses one that changes a typed size', async () => {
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
  const params = () => (Object.values(store.getState().elementsById).find((e) => e.id === front.id)!.extra_json?.dormer_bundle as { parameters: { dormerType: string; frontWallHeight: number; windowHeight: number; gableRoofPitch: number } }).parameters;
  const input = async (label: string) => (await screen.findByText(label)).closest('.part-editor__field')!.querySelector('input')!;
  const type = async (label: string, value: string) => {
    fireEvent.change(await input(label), { target: { value } });
    fireEvent.blur(await input(label));
  };
  await openRoof();
  const shape = await screen.findByRole('group', { name: 'Dormer shape' });
  const monoWindow = params().windowHeight;
  // The assessor types the window height. A hip roof lowers the front wall to keep its pitch, so Hip would change a
  // size typed before: refused with the cause.
  await type('Window height', String(monoWindow));
  expect(params().windowHeight).toBe(monoWindow);
  fireEvent.click(within(shape).getByRole('button', { name: 'Hip' }));
  expect(params().dormerType).toBe('mono-pitch');
  expect(within(shape).getByRole('button', { name: 'Mono' })).toHaveAttribute('aria-pressed', 'true');
  const shapeRefusal = /^Dormer shape Hip lowers the front height of '.*' to [\d.]+ m, so its window height of [\d.]+ m does not fit: the largest that fits is ([\d.]+) m\. Enter \1 m for the window height, then change the Dormer shape\.$/;
  expect(await screen.findByRole('alert')).toHaveTextContent(shapeRefusal);
  // The fix it names: the height that fits, then the shape.
  const hipWindow = shapeRefusal.exec(screen.getByRole('alert').textContent!)![1]!;
  await type('Window height', hipWindow);
  fireEvent.click(within(shape).getByRole('button', { name: 'Hip' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(params().dormerType).toBe('hip');
  // A front wall taller than the slope allows: refused with the height that fits, never drawn lower than typed.
  const frontBefore = params().frontWallHeight;
  await type('Front height', '9');
  const frontRefusal = /cannot have a front height of 9 m on .*: the largest that fits is ([\d.]+) m\. Enter \1 m or less, or move the dormer down the slope\./;
  expect(await screen.findByRole('alert')).toHaveTextContent(frontRefusal);
  expect(params().frontWallHeight).toBe(frontBefore);
  const fits = frontRefusal.exec(screen.getByRole('alert').textContent!)![1]!;
  // A refused size stays only in its field: a later rename draws the dormer at its stored sizes, and the field shows them.
  const name = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Front dormer' } });
  fireEvent.blur(name);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(params().frontWallHeight).toBe(frontBefore);
  expect(await input('Front height')).toHaveValue(String(Math.round(frontBefore * 100) / 100));
  // The fix the refusal named: the height that fits.
  await type('Front height', fits);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(params().frontWallHeight).toBeCloseTo(Number(fits), 2);
  // A roof pitch too steep for the slope: the dormer cannot be drawn, and the panel says why under the roof's fields.
  const pitchBefore = params().gableRoofPitch;
  await type('Roof pitch', '80');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(/does not fit on .* with a roof pitch of 80°\. Change the roof pitch or the dormer width, or move it down the slope\./);
  expect((await screen.findByText('Space below')).closest('.part-editor__field')!.nextElementSibling).toBe(alert);
  // The refused pitch is not drawn by the next edit: Dual draws at the stored pitch, and the field shows it.
  fireEvent.click(within(shape).getByRole('button', { name: 'Dual' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(params().dormerType).toBe('gable-front');
  expect(params().gableRoofPitch).toBe(pitchBefore);
  expect(await input('Roof pitch')).toHaveValue(String(Math.round(pitchBefore * 100) / 100));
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
  expect(await screen.findByRole('heading', { name: 'Dormer' })).toHaveClass('part-editor__kind');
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
  // The label's own words open its help; the chips are the other buttons.
  expect(within(chips as HTMLElement).getAllByRole('button').filter((b) => !b.classList.contains('help-trigger')).map((b) => b.textContent)).toEqual(['Front', 'Cheeks', 'Roof', 'Window']);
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
    const bridge = (id: string, junction: string, host: Element) => ({ id, name: id, type: 'ThermalBridgeLinear', zoneId: host.zoneId, parent_element: null, length: 1, linear_thermal_transmittance: 0.1,
      coordinates: host.coordinates.slice(0, 2), extra_json: { junction_type: junction, thermal_bridge_source: { host_wall_id: host.id } } }) as unknown as Element;
    const all = [...elements, shading, bridge('Dormer lintel', 'E2', elements.find((e) => e.name === WINDOW)!)];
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
    return { store, names, bridge };
  };

  it('removes the front window with its shading in one undo step, and Yes adds a fresh one', async () => {
    const { store, names } = setup();
    const choice = await screen.findByRole('group', { name: 'Front window' });
    expect(within(choice).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(choice).getByRole('button', { name: 'No' }));
    expect(names()).not.toContain(WINDOW);
    expect(names()).not.toContain('Dormer overhang');
    expect(names()).not.toContain('Dormer lintel');
    expect(currentUndoToast()?.message).toContain('Vulcan deleted 1 thermal bridge (Dormer lintel): ');
    act(() => store.getState().undo());
    expect(names()).toContain(WINDOW);
    expect(names()).toContain('Dormer overhang');
    act(() => store.getState().redo());
    expect(names()).not.toContain(WINDOW);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Front window' })).getByRole('button', { name: 'Yes' }));
    expect(names()).toContain(WINDOW);
  });

  it('a shape with fewer roof slopes takes the bridges that join the ones that go, and keeps the others', async () => {
    const { store, names, bridge } = setup();
    const pick = async (name: string) => fireEvent.click(within(await screen.findByRole('group', { name: 'Dormer shape' })).getByRole('button', { name }));
    const roofs = () => Object.values(store.getState().elementsById).filter((e) => /roof$/.test((e.extra_json?.dormer_bundle as { role?: string } | undefined)?.role ?? ''));
    await openRoof();
    await pick('Hip');
    const hip = roofs();
    // And the assessor's own window and vent on each.
    act(() => { store.getState().addElements(hip.flatMap((roof) => [bridge(`Edge of ${roof.name}`, 'R9', roof),
      { name: `Rooflight ${roof.name}`, type: 'BuildingElementTransparent', zoneId: roof.zoneId, parent_element: roof.name, coordinates: roof.coordinates.slice(0, 2), width: 0.3, height: 0.3, base_height: 5, pitch: 40 },
      { name: `Vent ${roof.name}`, type: 'Vents', zoneId: roof.zoneId, parent_element: roof.name, coordinates: roof.coordinates.slice(0, 1), mid_height_air_flow_path: 5, area_cm2: 25 }]) as never); });
    act(() => store.getState().saveToHistory('drawn'));
    const before = names().sort();
    await pick('Mono');
    const left = roofs().map((e) => e.id);
    expect(left.length).toBeLessThan(hip.length);
    for (const roof of hip) expect(names().includes(`Edge of ${roof.name}`), roof.name).toBe(left.includes(roof.id));
    for (const roof of hip) expect(names()).toEqual(expect.arrayContaining([`Rooflight ${roof.name}`, `Vent ${roof.name}`]));
    expect(names()).toContain('Dormer lintel');
    expect(currentUndoToast()?.message).toContain(`Vulcan deleted ${hip.length - left.length} thermal bridges (`);
    act(() => store.getState().saveToHistory('mono'));
    act(() => store.getState().undo());
    expect(names().sort()).toEqual(before);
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

  const LEFT = 'Roof 1 Wall (S) slope Dormer Left Cheek';
  const cheekRow = (csv: string) => csv.split('\n').find((line) => line.startsWith(`${LEFT},`))!;
  const cheekArea = (csv: string) => cheekRow(csv).split(',')[3]!;
  const reopen = (csv: string) => {
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const { notices } = opened.getState().loadFromCSV(csv);
    return { csv: opened.getState().generateCSV(), notices: notices.join('\n') };
  };
  const savedWithSideWindows = async () => {
    const { store } = setup();
    fireEvent.click(within(await screen.findByRole('group', { name: 'Side windows' })).getByRole('button', { name: 'Both sides' }));
    return store.getState().generateCSV();
  };

  it('keeps the area of a cheek with a window the same through three saves and opens', async () => {
    const saved = await savedWithSideWindows();
    let csv = saved;
    for (let round = 0; round < 3; round += 1) {
      const again = reopen(csv);
      expect(cheekArea(again.csv)).toBe(cheekArea(saved));
      expect(again.notices).not.toContain(`${LEFT} area`);
      csv = again.csv;
    }
  });

  it('gives a cheek back the area an earlier save lost, and says so', async () => {
    const saved = await savedWithSideWindows();
    // Builds before the face gave the area took the window off again on each save.
    const row = cheekRow(saved).split(',');
    row[3] = '0';
    const lost = reopen(saved.replace(cheekRow(saved), row.join(',')));
    // The cheek triangle under the dormer's stored 0.743 m front wall, less its 1.2 m x 0.54 m window.
    expect(cheekArea(lost.csv)).toBe('0.24');
    expect(lost.notices).toContain(`${LEFT} area changed from 0 to 0.24, because the drawing gives this area, less its windows and doors`);
  });
});

it('shows the width and height of a dormer cheek and a dual dormer roof as text, set by the dormer', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const show = (id: string) => render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const member = (role: string) => Object.values(store.getState().elementsById)
    .find((e) => (e.extra_json as { dormer_bundle?: { role?: string } } | undefined)?.dormer_bundle?.role === role)!;
  const dormer = show(member('front-wall-anchor').id);
  // A dual roof lowers the front wall: a lower window fits under it (a window is never drawn smaller than typed).
  const windowHeight = (await screen.findByText('Window height')).closest('.part-editor__field')!.querySelector('input')!;
  fireEvent.change(windowHeight, { target: { value: '0.3' } });
  fireEvent.blur(windowHeight);
  await openRoof();
  fireEvent.click(within(await screen.findByRole('group', { name: 'Dormer shape' })).getByRole('button', { name: 'Dual' }));
  dormer.unmount();
  for (const role of ['left-cheek-wall', 'left-roof']) {
    const view = show(member(role).id);
    expect(await screen.findAllByText(DORMER_DRAWN_SOURCE), role).toHaveLength(2);
    for (const key of ['width', 'height']) {
      const field = view.container.querySelector(`[id$="${key}"]:not([id$="base_height"])`);
      expect(field, `${role} ${key}`).not.toBeNull();
      expect(field!.tagName, `${role} ${key}`).not.toBe('INPUT');
    }
    view.unmount();
  }
});

it('asks for the opening type on the dormer\'s window part, as the HEM:EPC error names it, and gives it to each of its windows', async () => {
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as typeof canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epcPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Window' }));
  fireEvent.change(await screen.findByLabelText('Opening type'), { target: { value: 'full opening' } });
  const windows = Object.values(store.getState().elementsById)
    .filter((e) => e.type === 'BuildingElementTransparent' && (e.extra_json as { dormer_bundle?: unknown } | undefined)?.dormer_bundle);
  expect(windows.length).toBeGreaterThan(0);
  for (const window of windows) expect(window.extra_json?.window_sections).toEqual([{ window_type: 'full opening' }]);
  expect(screen.getByLabelText('Opening type')).toHaveValue('full opening');
});

it('refuses an edit of a dormer saved on another dormer\'s roof, and On lists only slopes that hold a dormer', async () => {
  // A second dormer an older editor saved on the first dormer's roof, 4 m west of it; the north slope a loft.
  const first = 'Roof 1 Wall (S) slope Dormer';
  const firstRoof = `${first} Roof`;
  const second = elements.filter((e) => e.extra_json?.dormer_bundle).map((e) => {
    const copy = JSON.parse(JSON.stringify(e).replaceAll(first, 'Second Dormer').replaceAll('mono-pitch-Roof 1 Wall (S) slope-26', 'dormer-2')
      .replaceAll('Roof 1 Wall (S) slope Dormer 1', 'Dormer 2')) as Element;
    const bundle = copy.extra_json!.dormer_bundle as { host_element_name: string; parameters: { windowCenterPlanPoint: { x: number; y: number } } };
    bundle.host_element_name = firstRoof;
    bundle.parameters.windowCenterPlanPoint = { x: -4, y: -3.5 };
    return { ...copy, id: `second-${e.id}`, coordinates: e.coordinates.map((q) => ({ ...q, x: q.x - 4 })), ...(copy.parent_element === 'Roof 1 Wall (S) slope' ? { parent_element: firstRoof } : {}) } as Element;
  });
  const all = [...elements.map((e) => (e.name === 'Roof 1 Wall (N) slope' ? { ...e, is_unheated_pitched_roof: true } as Element : e)), ...second];
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id), defaultsLoading: false } as never);
  const front = second.find((e) => e.name === 'Second Dormer Front Wall')!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  // On offers the heated slopes only (`isValidDormerHost`): not the loft slope, not a dormer's roof. The saved host says it cannot hold it.
  const on = (await screen.findByText('On')).closest('.part-editor__field')!.querySelector('select')!;
  expect([...on.options].map((o) => o.textContent)).toEqual(['Choose', `${firstRoof} (it cannot hold this: choose another)`, 'Roof 1 Wall (S) slope']);
  // An edit refuses, naming the dormer it is on, and says where to move it.
  const width = (screen.getByText('Width').closest('.part-editor__field') as HTMLElement).querySelector('input')!;
  fireEvent.change(width, { target: { value: '1.5' } });
  fireEvent.keyDown(width, { key: 'Enter' });
  fireEvent.blur(width);
  expect(await screen.findByRole('alert')).toHaveTextContent("'Roof 1 Wall (S) slope Dormer 1' is a dormer. Choose a roof slope in On.");
  // The fix: On, a roof slope. The dormer moves there and the refusal goes.
  fireEvent.change(on, { target: { value: 'Roof 1 Wall (S) slope' } });
  const anchor = Object.values(store.getState().elementsById).find((e) => e.name === 'Second Dormer Front Wall')!;
  expect((anchor.extra_json?.dormer_bundle as { host_element_name: string }).host_element_name).toBe('Roof 1 Wall (S) slope');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('refuses a dormer window that does not fit its front wall, keeping the sizes typed, and takes the size that fits', async () => {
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
  const input = async (label: string) => (await screen.findByText(label)).closest('.part-editor__field')!.querySelector('input')!;
  const type = async (label: string, value: number) => {
    fireEvent.change(await input(label), { target: { value: String(value) } });
    fireEvent.blur(await input(label));
  };
  const window = () => Object.values(store.getState().elementsById).find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Window') as { height?: number };
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // The fixture's front wall, F m, is the tallest the slope takes. A window fits up to 0.2 m less than the front wall
  // (a 0.05 m sill, its top 0.15 m below the wall's).
  const f = Number((await input('Front height')).value);
  const g = r2(f - 0.2);
  await type('Front height', g);
  expect(screen.queryByRole('alert')).toBeNull();
  const fits = r2(g - 0.2);
  // The round 8 tester's case: a window taller than fits is refused, not drawn smaller on a 0.05 m sill. The front
  // wall is below the most the slope takes, so the refusal offers a higher front wall too.
  const before = window().height;
  await type('Window height', g);
  expect(await screen.findByRole('alert')).toHaveTextContent(`cannot have a window height of ${g} m on 'Roof 1 Wall (S) slope': the largest that fits is ${fits} m. Enter ${fits} m or less, or make the front height more. The window top is 0.15 m below the top of the front wall.`);
  expect(window().height).toBe(before);
  expect(await input('Window height')).toHaveValue(String(g));
  // The first fix it names: the height that fits.
  await type('Window height', fits);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(window().height).toBe(fits);
  // The second: a higher front wall, then the taller window.
  await type('Front height', f);
  expect(screen.queryByRole('alert')).toBeNull();
  await type('Window height', g);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(window().height).toBe(g);
  // At the tallest front wall the slope takes, a higher front wall is not offered.
  await type('Window height', 9);
  expect(await screen.findByRole('alert')).toHaveTextContent(new RegExp(`cannot have a window height of 9 m on '.*': the largest that fits is ${g} m\\. Enter ${g} m or less\\.$`));
  await type('Window height', g);
  // A sill that pushes the window past the top is refused, with the sill that fits.
  await type('Sill height', 0.2);
  expect(await screen.findByRole('alert')).toHaveTextContent(`cannot have a sill height of 0.2 m on 'Roof 1 Wall (S) slope': the largest that fits is 0.05 m. Enter 0.05 m or less`);
  await type('Window height', r2(g - 0.15));
  await type('Sill height', 0.2);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(window().height).toBe(r2(g - 0.15));
  // Lowering the front wall would change the sill typed before: refused with the cause and the steps.
  await type('Front height', r2(f - 0.1));
  expect(await screen.findByRole('alert')).toHaveTextContent(`A front height of ${r2(f - 0.1)} m cannot keep the sill height of 'Roof 1 Wall (S) slope Dormer 1' at 0.2 m: the largest that fits is 0.1 m. Enter 0.1 m for the sill height, then enter the front height of ${r2(f - 0.1)} m again.`);
  expect(window().height).toBe(r2(g - 0.15));
  await type('Sill height', 0.1);
  await type('Front height', r2(f - 0.1));
  expect(screen.queryByRole('alert')).toBeNull();
});

describe('dormer refusals, each done through its fix', () => {
  const setUp = (changed: (all: Element[]) => Element[] = (all) => all) => {
    const all = changed(elements.map((e) => ({ ...e })));
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id), defaultsLoading: false } as never);
    const front = all.find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall')!;
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const params = () => (store.getState().elementsById[front.id]!.extra_json?.dormer_bundle as { host_element_name: string; parameters: Record<string, number | string> });
    const input = async (label: string) => (await screen.findByText(label)).closest('.part-editor__field')!.querySelector('input')!;
    const type = async (label: string, value: number | string) => {
      fireEvent.change(await input(label), { target: { value: String(value) } });
      fireEvent.blur(await input(label));
    };
    return { params, input, type };
  };

  it('refuses a sill lower than the least it takes, and takes that sill', async () => {
    const { params, type } = setUp();
    await type('Sill height', 0.01);
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot have a sill height of 0\.01 m on '.*': the smallest that fits is 0\.05 m\. Enter 0\.05 m or more\.$/);
    await type('Sill height', 0.05);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(params().parameters.windowSillHeight).toBe(0.05);
  });

  it('refuses a mono roof pitch the slope cannot take, and a Dual roof is the fix it names', async () => {
    const { params, type } = setUp();
    await openRoof();
    // A pitch below level is refused with the least the roof takes.
    await type('Roof pitch', -5);
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot have a roof pitch of -5° on '.*': the smallest that fits is 0°\. Enter 0° or more\.$/);
    expect(params().parameters.dormerRoofPitch).toBe(15);
    await type('Roof pitch', 80);
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot have a roof pitch of 80° on '.*': the largest that fits is [\d.]+°\. Enter [\d.]+° or less, or change the Dormer shape\.$/);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Dormer shape' })).getByRole('button', { name: 'Dual' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(params().parameters.dormerType).toBe('gable-front');
  });

  it('refuses a front height the front window does not fit under, and takes the height it names', async () => {
    const { params, type } = setUp();
    await type('Window height', 0.4);
    await type('Front height', 0.2);
    const refusal = /^The front window does not fit the dormer's front wall '.*', which is 0\.2 m high\. Make the front height ([\d.]+) m or more, or make the window height 0\.25 m and move the dormer down the slope\.$/;
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    const named = refusal.exec(screen.getByRole('alert').textContent!)![1]!;
    await type('Front height', named);
    expect(screen.queryByRole('alert')).toBeNull();
    // 0.05 m sill, 0.4 m window, 0.15 m to the wall's top.
    expect(named).toBe('0.6');
    expect(params().parameters.frontWallHeight).toBe(0.6);
    expect(params().parameters.windowHeight).toBe(0.4);
  });

  it('places a dormer a roof redraw left on no slope when On names its slope, as the run blocker says', async () => {
    // What a refit leaves when the slope cannot take a size the assessor typed (`dormerOnHost`): the
    // front wall on no slope, at the typed front height of 1.5 m.
    const { params, type } = setUp((all) => all.map((e) => {
      const bundle = e.extra_json?.dormer_bundle as { role?: string; parameters: Record<string, unknown> } | undefined;
      if (!bundle) return e;
      const parameters = { ...bundle.parameters, frontWallHeight: 1.5, typedSizes: ['frontWallHeight'] };
      return { ...e, ...(bundle.role === 'front-wall-anchor' ? { parent_element: null } : {}), extra_json: { ...e.extra_json, dormer_bundle: { ...bundle, parameters } } } as Element;
    }));
    const on = await screen.findByRole('combobox', { name: 'On' });
    expect(on).toHaveValue('');
    fireEvent.change(on, { target: { value: 'Roof 1 Wall (S) slope' } });
    const refusal = /^Moving the dormer to 'Roof 1 Wall \(S\) slope' cannot keep the front height of '.*' at 1\.5 m: the largest that fits is ([\d.]+) m\. Enter \1 m for the front height, then choose 'Roof 1 Wall \(S\) slope' in On\.$/;
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(screen.getByRole('combobox', { name: 'On' })).toHaveValue('');
    // The fix it names: the height that fits, then the slope.
    await type('Front height', refusal.exec(screen.getByRole('alert').textContent!)![1]!);
    fireEvent.change(screen.getByRole('combobox', { name: 'On' }), { target: { value: 'Roof 1 Wall (S) slope' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'On' })).toHaveValue('Roof 1 Wall (S) slope');
    expect(params().host_element_name).toBe('Roof 1 Wall (S) slope');
  });

  it('refuses a move to a roof that would change a size typed before, names the fix, and keeps On on the dormer\'s roof', async () => {
    // A second, shallower slope over the dormer's place: its front wall takes less height.
    const { params, type } = setUp((all) => {
      const south = all.find((e) => e.name === 'Roof 1 Wall (S) slope')!;
      const shallow = { ...south, id: 'shallow', name: 'Shallow slope', pitch: 22, extra_json: undefined } as Element;
      return [...all, shallow];
    });
    await type('Window height', 0.5);
    fireEvent.change(await screen.findByRole('combobox', { name: 'On' }), { target: { value: 'Shallow slope' } });
    const refusal = /^Moving the dormer to 'Shallow slope' lowers the front height of '.*' to [\d.]+ m, so its window height of [\d.]+ m does not fit: the largest that fits is ([\d.]+) m\. Enter \1 m for the window height, then choose 'Shallow slope' in On\.$/;
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(params().host_element_name).toBe('Roof 1 Wall (S) slope');
    expect(screen.getByRole('combobox', { name: 'On' })).toHaveValue('Roof 1 Wall (S) slope');
    // The fix it names: the height that fits, then the roof.
    await type('Window height', refusal.exec(screen.getByRole('alert').textContent!)![1]!);
    fireEvent.change(screen.getByRole('combobox', { name: 'On' }), { target: { value: 'Shallow slope' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(params().host_element_name).toBe('Shallow slope');
  });
});

it('a dormer the slope has no room for: the fix its notice names, a move and then On, puts it back on the slope', async () => {
  // At the ridge and on no slope, as a roof fitted again leaves it.
  const slope = 'Roof 1 Wall (S) slope';
  const ridge = Math.max(...elements.find((e) => e.name === slope)!.coordinates.map((q) => q.y));
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  const front = elements.find((e) => e.name === `${slope} Dormer Front Wall`)!;
  const dormer = elements.filter((e) => e.extra_json?.dormer_bundle).map((e) => e.id);
  const up = ridge - 0.1 - front.coordinates[0]!.y;
  const now = () => store.getState().elementsById[front.id]!;
  const line = () => dormerNotPlacedLine(store.getState().elementsById, now(), 0, store.getState().floors);
  store.getState().moveSelectedElements(dormer, 0, up);
  store.getState().updateElement(front.id, { parent_element: null } as Partial<Element>);
  expect(line()).toBe(`'${slope} Dormer 1' does not fit on '${slope}'. Move the dormer onto a slope with room for it, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope.`);
  // The move alone leaves it on no slope: the run still stops, and the notice says to choose the slope.
  store.getState().moveSelectedElements(dormer, 0, -up);
  expect((now() as { parent_element?: string | null }).parent_element).toBeNull();
  expect(line()).toBe(`'${slope} Dormer 1' is on no roof slope. Open the dormer and choose '${slope}' in On. The run stops until the dormer fits on a roof slope.`);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: front.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.change((await screen.findByText('On')).closest('.part-editor__field')!.querySelector('select')!, { target: { value: slope } });
  expect(screen.queryByRole('alert')).toBeNull();
  // What the run reads (`dormer_problems`, E_DORMER_NOT_PLACED): the front wall and the dormer name the same slope. It stands where it did.
  expect(now()).toMatchObject({ parent_element: slope, extra_json: { dormer_bundle: { host_element_name: slope } } });
  for (const [k, q] of now().coordinates.entries()) expect([q.x, q.y]).toEqual([expect.closeTo(front.coordinates[k]!.x, 2), expect.closeTo(front.coordinates[k]!.y, 2)]);
  expect((now() as { base_height?: number }).base_height).toBeCloseTo((front as { base_height?: number }).base_height!, 2);
});
