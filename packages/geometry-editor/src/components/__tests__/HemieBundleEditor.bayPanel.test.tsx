// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers, hemieBundleParameters, partRoofMembers, type BayParameters } from '../../lib/hemieBundles';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';

/** A canted bay as placed (no roof, a window in each facet at its default) on a south wall, on FHS or on an existing building. */
function panel(existing: boolean, parameters: Partial<BayParameters> = {}) {
  const schemaPort = existing ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } : canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.4, area: 14.4, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), 'bay', wall, { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted'), ...parameters });
  if ('problem' in done) throw new Error(done.problem);
  const onOpenPart = vi.fn();
  const noop = () => {};
  render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={store.getState().elementsById[done.anchorId]} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={onOpenPart} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const all = () => Object.values(store.getState().elementsById);
  const bundleId = getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id;
  const windows = () => getHemieBundleMembers(all(), bundleId).filter((m) => m.type === 'BuildingElementTransparent')
    .map((m) => [getHemieBundle(m)!.role, (m as Element & { width: number }).width]);
  const params = () => hemieBundleParameters(store.getState().elementsById[done.anchorId], all()) as BayParameters;
  return { store, all, bundleId, windows, params, onOpenPart };
}

const type = (label: string, value: string) => {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};

describe('the bay panel', () => {
  it('has a window row per facet off the existing building; each blank size is its facet\'s default, shown as a placeholder', () => {
    panel(false);
    for (const row of ['Front', 'Left', 'Right']) expect(screen.getByLabelText(`${row} window width`)).toBeTruthy();
    expect(screen.queryByLabelText('Sides window width')).toBeNull();
    const front = screen.getByLabelText('Front window width') as HTMLInputElement;
    expect(front.value).toBe('');
    expect(front.placeholder).toBe('0.9');
    expect((screen.getByLabelText('Left window height') as HTMLInputElement).placeholder).toBe('1.5');
    expect((screen.getByLabelText('Bay height') as HTMLInputElement).placeholder).toBe('2.4');
    // The host wall gives it: the tag names the wall, never "(default)" in the box.
    expect(screen.getByText('from Wall (S)', { selector: '.field-label-row__source *' })).toBeTruthy();
  });

  it('tags each blank window size on its field: the width from the facet, the height its default', () => {
    const tag = (label: string) => {
      // The field's helper line (`StandardInput` `helperText`), not its unit.
      const id = (screen.getByLabelText(label).getAttribute('aria-describedby') ?? '').split(' ').find((x) => x.endsWith('-helper'));
      return id ? document.getElementById(id)!.textContent : null;
    };
    const tags = () => ['Front window width', 'Front window height', 'Sides window width', 'Sides window height'].map(tag);
    panel(true);
    expect(tags()).toEqual(['from the facet', 'default', 'from the facet', 'default']);
    cleanup();
    // A typed size carries no tag; the blank one beside it keeps its own.
    panel(true, { frontWindow: { width: 1 }, leftWindow: { width: 0.5 }, rightWindow: { width: 0.5 } });
    expect(tags()).toEqual([null, 'default', null, 'default']);
  });

  it('keeps one Sides row on the existing building, which sizes both sides', async () => {
    const { windows } = panel(true);
    expect(screen.queryByLabelText('Left window width')).toBeNull();
    // The notice says what is missing; no field is tagged "required" (#1433).
    expect(screen.queryByText(/required/)).toBeNull();
    type('Sides window width', '0.5');
    expect(Object.fromEntries(windows())).toMatchObject({ 'left-window': 0.5, 'right-window': 0.5 });
    const trigger = screen.getByText('Sides').closest('.help-trigger')!;
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(/One window size for both sides. If the side windows differ in size, Vulcan enters one window of their mean area. If only one side has a window/)).toBeTruthy();
  });

  it('asks on the existing building how the bay windows open, with no default, and writes one choice to each window', () => {
    const { store, all, bundleId } = panel(true);
    const select = screen.getByLabelText('Windows open') as HTMLSelectElement;
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: 'top third opening' } });
    const sections = getHemieBundleMembers(all(), bundleId).filter((m) => m.type === 'BuildingElementTransparent')
      .map((m) => (store.getState().elementsById[m.id]!.extra_json as { window_sections?: { window_type: string }[] }).window_sections?.map((section) => section.window_type));
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.every((types) => types?.length === 1 && types[0] === 'top third opening')).toBe(true);
    // The window construction is where the frame and glazing come from.
    expect(screen.getByRole('button', { name: 'Fabric › Window' })).toBeTruthy();
  });

  it('leaves a bay window of several sections to be set on its own, and says so', () => {
    const { store, all, bundleId } = panel(true);
    const [split] = getHemieBundleMembers(all(), bundleId).filter((m) => m.type === 'BuildingElementTransparent');
    const sections = [{ window_type: 'closed' }, { window_type: 'full opening' }];
    act(() => store.getState().updateElement(split!.id, { extra_json: { ...split!.extra_json, window_sections: sections } }));
    fireEvent.change(screen.getByLabelText('Windows open'), { target: { value: 'sliding window' } });
    expect((store.getState().elementsById[split!.id]!.extra_json as { window_sections: unknown }).window_sections).toEqual(sections);
    expect(screen.getByText('1 window not changed: set its opening type.')).toBeTruthy();
  });

  it('asks nothing about opening off the existing building', () => {
    panel(false);
    expect(screen.queryByLabelText('Windows open')).toBeNull();
  });

  it('adds a window by typing its size in a row with none, and removes one with 0', () => {
    const { windows, params } = panel(false, { rightWindow: undefined });
    expect((screen.getByLabelText('Right window width') as HTMLInputElement).placeholder).toBe('none');
    type('Right window width', '0.4');
    expect(Object.fromEntries(windows())['right-window']).toBe(0.4);
    type('Left window width', '0');
    expect(Object.fromEntries(windows())['left-window']).toBeUndefined();
    expect(params().leftWindow).toBeUndefined();
  });

  it('narrows the front while its window is at its default size (B3)', () => {
    const { windows } = panel(false);
    type('Front facet', '0.8');
    expect(screen.queryByRole('alert')?.textContent ?? '').not.toMatch(/window/);
    expect(Object.fromEntries(windows())['front-window']).toBe(0.5);
  });

  it('has no roof when placed; Add roof gives it a hipped roof from the roof owner and opens it', () => {
    const { all, bundleId, onOpenPart } = panel(false);
    expect(screen.getByRole('alert').textContent).toBe("'Bay 1' has no roof. Add its roof.");
    fireEvent.click(screen.getByRole('button', { name: 'Add roof' }));
    const roof = partRoofMembers(all(), bundleId);
    expect(roof.map((m) => getHemieBundle(m)!.shape)).toEqual(['hipped', 'hipped', 'hipped']);
    expect(onOpenPart).toHaveBeenCalledWith(roof[0].id);
  });

  it('has field tooltips only: no readouts, sub-labels, notes or help lines', async () => {
    panel(false);
    for (const gone of ['required', 'drawn', 'Same in both sides', 'draw it as Canted', 'Pitched (35°)']) expect(screen.queryByText(new RegExp(gone))).toBeNull();
    expect(document.body.querySelector('.part-editor__required, .part-editor__note, .part-editor__help, .part-editor__readout')).toBeNull();
    const tips: Record<string, RegExp> = {
      'Opening width': /opening in the wall/,
      Projection: /projects from the wall/,
      'Front facet': /front facet/,
      'Bay height': /bay walls/,
      Roof: /roof over the bay/,
      'Window width': /window in each facet/,
      Height: /1\.5 m/,
      'Sill height': /sills/,
      Parts: /walls, floor, roof and windows of this bay/,
    };
    for (const [label, tip] of Object.entries(tips)) {
      const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
      expect(trigger, label).toBeTruthy();
      fireEvent.mouseEnter(trigger);
      expect(await findTooltipText(tip)).toBeTruthy();
      fireEvent.mouseLeave(trigger);
    }
  });

  it('names the bay roof\'s own default pitch in its Pitch tooltip', async () => {
    const { store, onOpenPart } = panel(false);
    fireEvent.click(screen.getByRole('button', { name: 'Add roof' }));
    document.body.innerHTML = '';
    const noop = () => {};
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <HemieBundleEditor anchor={store.getState().elementsById[onOpenPart.mock.calls[0][0] as string]} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const trigger = screen.getAllByText('Pitch').find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(/If you leave it blank, Vulcan uses 45°\./)).toBeTruthy();
  });
});
