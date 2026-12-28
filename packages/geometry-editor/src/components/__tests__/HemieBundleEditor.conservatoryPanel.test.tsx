// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { conservatoryGlazingOpeningType, drawHemieBundle, getHemieBundle, getHemieBundleMembers, partRoofMembers } from '../../lib/hemieBundles';
import type { BuildingElementOpaque } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { drawRoofPart, partRoofParameters } from '../../lib/roofPart';
import { HemieBundleEditor } from '../HemieBundleEditor';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';

const OPENING_TYPES = `<svg>${['closed', 'half opening top', 'full opening'].map((type) => `<g data-option="BuildingElementTransparent:window_sections=${type}"><rect/></g>`).join('')}</svg>`;

/**
 * A glazed conservatory on a south wall, on FHS or on an existing building (HEM:EPC). `roofShare`:
 * it states its roof glazed share; `handLight`: a rooflight drawn by hand on its roof's first slope.
 */
function panel(existing: boolean, roofed = true, wallHeight: number | undefined = 2.4, { roofShare = true, handLight = false, type = 'non-separated' as 'non-separated' | 'separated' | 'unheated' } = {}) {
  const schemaPort = existing ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } : canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), 'conservatory', wall, {
    footprint: [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }],
    conservatoryType: type, wallHeight, dwarfWallHeight: 0.6, ...(roofShare ? { roofGlazingFraction: 0.5 } : {}),
  });
  if ('problem' in done) throw new Error(done.problem);
  const bundleId = getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id;
  if (roofed) drawRoofPart(store.getState(), partRoofParameters(Object.values(store.getState().elementsById), bundleId)!);
  if (handLight) {
    const slope = partRoofMembers(Object.values(store.getState().elementsById), bundleId).find((m) => m.type === 'BuildingElementOpaque')!;
    store.getState().addElements([{
      name: 'Hand light', type: 'BuildingElementTransparent', zoneId: slope.zoneId, parent_element: slope.name,
      coordinates: slope.coordinates.slice(0, 2), width: 0.5, height: 0.5, area: 0.25, pitch: slope.pitch, orientation360: 180, base_height: 2.5,
    }] as never);
  }
  const onEditMembers = vi.fn();
  const noop = () => {};
  render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
      guideDiagram={(id) => (id === 'window-opening-types' ? OPENING_TYPES : null)}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={store.getState().elementsById[done.anchorId]} markedId="" onEditMembers={onEditMembers} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const glazing = () => getHemieBundleMembers(Object.values(store.getState().elementsById), getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id)
    .filter((m) => m.type === 'BuildingElementTransparent');
  const hand = () => Object.values(store.getState().elementsById).find((e) => e.name === 'Hand light')!;
  return { store, onEditMembers, glazing, hand };
}

describe('the conservatory panel', () => {
  it('shows eaves height, dwarf wall, roof and roof glazed, with no readouts, sub-labels or help lines', () => {
    panel(false);
    expect(screen.getByLabelText('Eaves height')).toBeTruthy();
    expect((screen.getByLabelText('Dwarf wall') as HTMLInputElement).value).toBe('0.6');
    expect(screen.getByLabelText('Roof glazed')).toBeTruthy();
    for (const gone of ['Along the wall', 'Floor area', 'from the drawing', 'required', 'Edit this element']) {
      expect(screen.queryByText(new RegExp(gone))).toBeNull();
    }
    // The 0–1 wall glazing field went: the dwarf wall replaces it.
    expect(screen.queryByLabelText('Wall glazing')).toBeNull();
    expect(document.body.querySelector('.part-editor__required, .part-editor__note, .part-editor__help, .part-editor__readout')).toBeNull();
  });

  it('takes the host wall\'s height for a blank eaves height, as a default, and does not ask for it', () => {
    panel(false, true, undefined);
    expect((screen.getByLabelText('Eaves height') as HTMLInputElement).placeholder).toBe('2.8');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks the roof glazed share once it has a roof', () => {
    panel(false, false, 2.4, { roofShare: false });
    expect(screen.getByText('None')).toBeTruthy();
    expect(screen.queryByLabelText('Roof glazed')).toBeNull();
    // Hidden, it is not the blank field the panel points to.
    expect(document.body.querySelector('[data-first-blank]')).toBeNull();
  });

  it('gives every field label its tooltip', async () => {
    panel(false);
    const tips: Record<string, RegExp> = {
      'Eaves height': /floor to its eaves/,
      'Dwarf wall': /solid wall below the glazing/,
      Roof: /roof over the conservatory/,
      'Roof glazed': /roof slope that is glazed/,
      Parts: /walls, floor, roof and glazing of this conservatory/,
    };
    for (const [label, tip] of Object.entries(tips)) {
      const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
      expect(trigger, label).toBeTruthy();
      fireEvent.mouseEnter(trigger);
      expect(await findTooltipText(tip)).toBeTruthy();
      fireEvent.mouseLeave(trigger);
    }
  });

  it('gives the labels of an unheated conservatory, which the EPC does not enter, their tooltips', async () => {
    panel(true, false, 2.4, { roofShare: false, type: 'unheated' });
    for (const [label, tip] of Object.entries({
      'Not entered in the EPC': /Sheltered wall/,
      'Unheated space type': /corridor, garage, roof void or stairwell/,
    })) {
      const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
      expect(trigger, label).toBeTruthy();
      fireEvent.mouseEnter(trigger);
      expect(await findTooltipText(tip)).toBeTruthy();
      fireEvent.mouseLeave(trigger);
    }
    expect(document.body.querySelector('.part-editor__help')).toBeNull();
  });

  it('helps with how the glazing opens by the window opening types, its choice marked', () => {
    panel(true);
    fireEvent.change(screen.getByLabelText('Glazing opens'), { target: { value: 'half opening top' } });
    fireEvent.click(screen.getByRole('button', { name: 'Help: Glazing opens' }));
    expect([...document.querySelectorAll('.help-diagram__chosen')].map((node) => node.getAttribute('data-option'))).toEqual(['BuildingElementTransparent:window_sections=half opening top']);
  });

  it('shows how the glazing opens only on an existing building, and sets every glazing at once', () => {
    panel(false);
    expect(screen.queryByText('Glazing opens')).toBeNull();
    document.body.innerHTML = '';
    const { glazing } = panel(true);
    expect(screen.getByText('Glazing opens')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Glazing opens' }), { target: { value: 'top third opening' } });
    expect(glazing().length).toBeGreaterThan(0);
    expect(glazing().map(conservatoryGlazingOpeningType)).toEqual(glazing().map(() => 'top third opening'));
    // Does not open is the default: the stated type goes.
    fireEvent.change(screen.getByRole('combobox', { name: 'Glazing opens' }), { target: { value: 'closed' } });
    expect(glazing().map(conservatoryGlazingOpeningType)).toEqual(glazing().map(() => null));
  });

  it('sets a rooflight drawn by hand on its roof too, which the converter enters as its roof glazing', () => {
    const { hand } = panel(true, true, 2.4, { handLight: true });
    fireEvent.change(screen.getByRole('combobox', { name: 'Glazing opens' }), { target: { value: 'top third opening' } });
    expect(conservatoryGlazingOpeningType(hand())).toBe('top third opening');
  });

  it('opens the element from its Parts chip', () => {
    const { onEditMembers, glazing } = panel(false);
    fireEvent.click(screen.getByRole('button', { name: /^Wall glazing/ }));
    expect(onEditMembers).toHaveBeenCalledWith(glazing().map((m) => m.id));
  });

  it('detaches at once and says the conservatory is no longer entered as one', () => {
    const { store } = panel(false, false);
    const tagged = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)).length;
    const members = tagged();
    fireEvent.click(screen.getByRole('button', { name: 'Detach' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tagged()).toBe(0);
    expect(currentUndoToast()?.message).toBe(`Detached 'Conservatory 1'. It is now ${members} separate elements and is not entered as a conservatory.`);
    dismissUndoToast();
  });
});
