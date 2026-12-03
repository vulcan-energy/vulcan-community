// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { drawHemieBundle, getHemieBundle } from '../../lib/hemieBundles';
import { roofParameters } from '../../lib/roofPart';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';

// A conservatory placed on a south wall: no roof until one is added.
function placed() {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), 'conservatory', wall, {
    footprint: [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }],
    conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
  });
  if ('problem' in done) throw new Error(done.problem);
  return { store, anchorId: done.anchorId };
}

function editor(store: ReturnType<typeof createGeometryStore>, anchor: Element, onOpenPart = vi.fn()) {
  const noop = () => {};
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={anchor} markedId="" onMark={noop} onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={onOpenPart} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return onOpenPart;
}

describe('a conservatory\'s roof on its part editor', () => {
  it('with none, says so where the roof goes and in the notice; Add roof draws the default and opens it', () => {
    const { store, anchorId } = placed();
    const onOpenPart = editor(store, store.getState().elementsById[anchorId]);
    expect(screen.getByText('None')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('\'Conservatory 1\' has no roof. Add its roof.');
    // No roof choice up front, and no pitch: those are the roof editor's.
    expect(screen.queryByLabelText('Pitch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add roof' }));
    const roof = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
    expect(roofParameters(roof)!.part).toBe(getHemieBundle(store.getState().elementsById[anchorId])!.bundle_id);
    expect(onOpenPart).toHaveBeenCalledWith(roof.id);
  });

  it('with one, shows its shape, pitch and slopes, and Edit opens the roof, which links back', () => {
    const { store, anchorId } = placed();
    editor(store, store.getState().elementsById[anchorId]);
    fireEvent.click(screen.getByRole('button', { name: 'Add roof' }));
    document.body.innerHTML = '';
    const onOpenPart = editor(store, store.getState().elementsById[anchorId]);
    expect(screen.getByText('Mono · 20° · 1 slope')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit ›' }));
    const roof = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
    expect(onOpenPart).toHaveBeenCalledWith(roof.id);
    document.body.innerHTML = '';
    const back = editor(store, roof);
    // The roof editor: a link back to the conservatory, and no use to choose (a part's roof is heated).
    expect(screen.queryByLabelText('Use')).toBeNull();
    // Nor a house roof's notes: no loft insulation, no house-roof HEM:EPC note.
    expect(screen.queryByText(/Loft insulation/)).toBeNull();
    expect(screen.queryByText(/HEM:EPC takes/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '‹ Conservatory 1' }));
    expect(back).toHaveBeenCalledWith(anchorId);
  });

  it('with one saved as drawn, says so as the roof editor does, and Refit fits it', () => {
    // A lean-to over a Victorian footprint, saved before roofs were roof parts: kept as drawn.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints/victorian.csv'), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    const anchor = all().find((e) => getHemieBundle(e)?.kind === 'conservatory' && getHemieBundle(e)?.role === 'front-wall')!;
    expect(roofParameters(all().find((e) => roofParameters(e))!)!.drawn).toBe(true);
    editor(store, anchor);
    expect(screen.getByRole('alert').textContent).toBe('Roof as drawn');
    fireEvent.click(screen.getByRole('button', { name: 'Refit' }));
    expect(roofParameters(all().find((e) => roofParameters(e))!)!.drawn).toBeUndefined();
  });

  it('names the conservatory roof\'s own default pitch in its Pitch tooltip', async () => {
    const { store, anchorId } = placed();
    editor(store, store.getState().elementsById[anchorId]);
    fireEvent.click(screen.getByRole('button', { name: 'Add roof' }));
    document.body.innerHTML = '';
    const roof = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
    editor(store, roof);
    const trigger = screen.getAllByText('Pitch').find((node) => node.closest('.part-editor__label'))!.closest('.tooltip-container')!;
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(/If you leave it blank, Vulcan uses 20°\./)).toBeTruthy();
  });
});
