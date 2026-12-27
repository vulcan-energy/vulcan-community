// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BuildingElementOpaque } from '../../geometry/types';
import { createGeometryStore } from '../geometryStore';
import { GEOMETRY_DIRTY_RECHECK_DEBOUNCE_MS, HISTORY_CAPTURE_QUIET_MS } from '../geometryStore/slices/historySlice';

type Store = ReturnType<typeof createGeometryStore>;

/** A loaded two-zone document: history holds exactly the loaded entry. */
function loadedStore(options: { twins?: boolean } = {}): Store {
  const builder = createGeometryStore({ defaultDefaultsPath: null });
  const { addZone, addElements } = builder.getState();
  addZone({ name: 'Living', floorArea: 20, height: 2.4, volume: 48 });
  addZone({ name: 'Annex', floorArea: 10, height: 2.4, volume: 24 });
  const [living, annex] = builder.getState().zones;
  const wall = (name: string, zoneId: string, x: number) => ({
    type: 'BuildingElementOpaque' as const, name, zoneId, height: 2.4, width: 4, area: 9.6,
    pitch: 90, base_height: 0, parent_element: null,
    coordinates: [{ x, y: 0, z: 0 }, { x: x + 4, y: 0, z: 0 }],
  });
  addElements([wall('Living wall', living!.id, 0), wall('Annex wall', annex!.id, 10)] as never);
  if (options.twins) {
    addElements([wall('Twin', living!.id, 20)] as never);
    addElements([wall('Twin', annex!.id, 30)] as never);
  }
  builder.getState().addSpaceLabel({ zoneId: annex!.id, name: 'Store', room_type: 'other' });

  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(builder.getState().generateCSV({ allowUnresolvedMigration: true }));
  return store;
}

const settle = () => vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS);
const idOf = (store: Store, name: string) =>
  store.getState().elementIds.find((id) => store.getState().elementsById[id]?.name === name)!;

describe('CSV document history', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('seeds exactly one entry on load and on New Document', () => {
    const store = loadedStore();
    expect(store.getState().history).toHaveLength(1);
    expect(store.getState().history[0]!.csv).toBe(store.getState().lastSavedCsv);
    settle();
    expect(store.getState().history).toHaveLength(1);
    store.getState().clearAll();
    settle();
    expect(store.getState().history).toHaveLength(1);
    expect(store.getState().canUndo).toBe(false);
  });

  it('gives the new view key and the new elements in one store update on open', () => {
    const source = loadedStore();
    const csv = source.getState().generateCSV({ allowUnresolvedMigration: true });
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const before = store.getState().canvasViewResetKey;
    const keyChanges: Array<{ key: number; elements: number }> = [];
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.canvasViewResetKey !== previous.canvasViewResetKey) {
        keyChanges.push({ key: state.canvasViewResetKey, elements: state.elementIds.length });
      }
    });
    store.getState().loadFromCSV(csv);
    unsubscribe();
    // 3D frames the model on the key: the update that changes it already holds the model's elements.
    expect(keyChanges).toEqual([{ key: before + 1, elements: source.getState().elementIds.length }]);
    expect(source.getState().elementIds.length).toBeGreaterThan(0);
  });

  it('captures every saved change automatically and restores it on undo and redo', () => {
    const store = loadedStore();
    const steps: Array<[string, () => void, () => unknown]> = [
      ['compliance', () => store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' }),
        () => store.getState().complianceSettings.ColdWaterSource],
      ['target bundle', () => store.getState().setTargetBundleId('hem-test-bundle'),
        () => store.getState().targetBundleId],
      ['defaults path', () => store.getState().setDefaultsPath('library/other_defaults.json'),
        () => store.getState().defaultsPath],
      ['guide overlay', () => store.getState().setGuideOverlay({ path: 'overlays/plan.png', opacity01: 0.5, pos_m: { x: 1, y: 2 } }),
        () => store.getState().guideOverlayByFloor],
    ];
    for (const [label, change, read] of steps) {
      const before = read();
      change();
      settle();
      const after = read();
      expect(after, label).not.toEqual(before);
      store.getState().undo();
      expect(read(), label).toEqual(before);
      store.getState().redo();
      expect(read(), label).toEqual(after);
    }
    expect(store.getState().history).toHaveLength(steps.length + 1);
  });

  it('restores the orientation offset and the element orientations it rewrote together', () => {
    const store = loadedStore();
    const wallId = idOf(store, 'Living wall');
    const orientation = (store.getState().elementsById[wallId] as BuildingElementOpaque).orientation360;
    store.getState().setGlobalOrientationOffset(30);
    settle();
    expect((store.getState().elementsById[wallId] as BuildingElementOpaque).orientation360).not.toBe(orientation);
    store.getState().undo();
    expect(store.getState().globalOrientationOffset).toBe(0);
    expect((store.getState().elementsById[wallId] as BuildingElementOpaque).orientation360).toBe(orientation);
  });

  it('brings back a deleted zone with its elements and space labels', () => {
    const store = loadedStore();
    const annex = store.getState().zones.find((zone) => zone.name === 'Annex')!;
    store.getState().removeZone(annex.id);
    settle();
    expect(store.getState().zones.map((zone) => zone.name)).toEqual(['Living']);
    store.getState().undo();
    expect(store.getState().zones.find((zone) => zone.name === 'Annex')?.id).toBe(annex.id);
    expect(store.getState().elementsById[idOf(store, 'Annex wall')]?.zoneId).toBe(annex.id);
    expect(Object.values(store.getState().spaceLabelsById).map((label) => [label.name, label.zoneId]))
      .toEqual([['Store', annex.id]]);
  });

  it('pushes nothing for a change that leaves the saved text identical', () => {
    const store = loadedStore();
    store.getState().setSpaceLabelsOverlayExpanded(true);
    settle();
    store.getState().saveToHistory('no-op');
    expect(store.getState().history).toHaveLength(1);
  });

  it('keeps the live shared-model identity across undo and redo; a version adopt is not a step', () => {
    const store = loadedStore();
    const postcode = () => store.getState().propertyPostcode;
    // Content A, first share: id minted, push lands v6.
    store.getState().setPropertyPostcode('A');
    settle();
    const modelId = store.getState().ensureModelId();
    store.getState().setModelVersion(6);
    settle();
    const afterA = store.getState().history.length;
    // Content B, push lands v7.
    store.getState().setPropertyPostcode('B');
    settle();
    store.getState().setModelVersion(7);
    settle();
    store.getState().setPropertyPostcode('C');
    settle();
    store.getState().undo();
    expect(postcode()).toBe('B');
    // Adopting a version after an undo creates no step and keeps redo.
    store.getState().setModelVersion(8);
    settle();
    expect(store.getState().canRedo).toBe(true);
    store.getState().redo();
    expect(postcode()).toBe('C');
    store.getState().undo();
    store.getState().undo();
    expect(postcode()).toBe('A');
    expect(store.getState().history.length).toBe(afterA + 2);
    expect(store.getState().modelVersion).toBe(8);
    // Undo past the first share keeps the identity, so the next save pushes, not creates.
    while (store.getState().canUndo) store.getState().undo();
    expect(store.getState().modelId).toBe(modelId);
    expect(store.getState().modelVersion).toBe(8);
  });

  it('keeps the newest 50 entries', () => {
    const store = loadedStore();
    for (let bedrooms = 1; bedrooms <= 55; bedrooms += 1) {
      store.getState().setComplianceSettings({ NumberOfBedrooms: bedrooms });
      store.getState().saveToHistory(`bedrooms-${bedrooms}`);
    }
    const { history } = store.getState();
    expect(history).toHaveLength(50);
    expect(history[0]!.label).toBe('bedrooms-6');
    expect(history.at(-1)!.label).toBe('bedrooms-55');
  });

  it('keeps a surviving selection, drops a vanished one, and leaves view and baseline alone', () => {
    const store = loadedStore();
    const wallId = idOf(store, 'Living wall');
    const { canvasViewResetKey, lastSavedCsv } = store.getState();
    const coldWater = store.getState().complianceSettings.ColdWaterSource;
    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    store.getState().addElement({
      type: 'BuildingElementOpaque', name: 'New wall', zoneId: store.getState().zones[0]!.id,
      height: 2.4, width: 2, area: 4.8, pitch: 90, base_height: 0, parent_element: null,
      coordinates: [{ x: 0, y: 5, z: 0 }, { x: 2, y: 5, z: 0 }],
    } as never);
    settle();
    const newId = idOf(store, 'New wall');
    store.getState().setSelectedElementIds([wallId, newId]);
    store.getState().setSelection({ type: 'element', id: newId });

    store.getState().undo();
    expect(store.getState().complianceSettings.ColdWaterSource).toBe(coldWater);
    expect(store.getState().selectedElementIds).toEqual([wallId]);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().canvasViewResetKey).toBe(canvasViewResetKey);
    expect(store.getState().lastSavedCsv).toBe(lastSavedCsv);

    store.getState().redo();
    expect(store.getState().getDocumentCsv()).not.toBe(lastSavedCsv);
    store.getState().undo();
    // Undo to the loaded entry reproduces the saved text; dirtiness is the text comparison.
    expect(store.getState().getDocumentCsv()).toBe(lastSavedCsv);
  });

  it('captures an edit still inside the debounce window before undoing', () => {
    const store = loadedStore();
    const coldWater = store.getState().complianceSettings.ColdWaterSource;
    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    store.getState().undo();
    expect(store.getState().complianceSettings.ColdWaterSource).toBe(coldWater);
    store.getState().redo();
    expect(store.getState().complianceSettings.ColdWaterSource).toBe('header tank');
  });

  it('keeps the ids of same-named elements in different zones', () => {
    const store = loadedStore({ twins: true });
    const twinIdIn = (zoneName: string) => {
      const zoneId = store.getState().zones.find((zone) => zone.name === zoneName)!.id;
      return store.getState().elementIds.find((id) => {
        const element = store.getState().elementsById[id]!;
        return element.name === 'Twin' && element.zoneId === zoneId;
      });
    };
    const before = [twinIdIn('Living'), twinIdIn('Annex')];
    expect(before.every(Boolean) && before[0] !== before[1]).toBe(true);
    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    settle();
    store.getState().undo();
    expect([twinIdIn('Living'), twinIdIn('Annex')]).toEqual(before);
  });

  it('keeps an empty floor across an unrelated undo and brings it back on redo', () => {
    const store = loadedStore();
    const loftId = store.getState().addFloor('Loft', 2.4, false, 4);
    settle();
    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    settle();
    store.getState().undo();
    expect(store.getState().floors.find((floor) => floor.zIndex === 4)?.id).toBe(loftId);

    store.getState().removeFloor(loftId);
    settle();
    expect(store.getState().floors.some((floor) => floor.zIndex === 4)).toBe(false);
    store.getState().redo();
    expect(store.getState().complianceSettings.ColdWaterSource).toBe('header tank');
    expect(store.getState().floors.find((floor) => floor.zIndex === 4)?.id).toBe(loftId);
  });

  it('turns keystrokes inside the quiet window into one step', () => {
    const store = loadedStore();
    const before = store.getState().complianceSettings.GroundFloorArea;
    for (const value of [1, 11, 110]) {
      store.getState().setComplianceSettings({ GroundFloorArea: value });
      // Longer than the dirty debounce, shorter than the capture window: one step, not three.
      vi.advanceTimersByTime(GEOMETRY_DIRTY_RECHECK_DEBOUNCE_MS + 50);
    }
    settle();
    expect(store.getState().history).toHaveLength(2);
    store.getState().undo();
    // One undo takes all three keystrokes back.
    expect(store.getState().complianceSettings.GroundFloorArea).toBe(before);
  });

  it('does not leave currentFloorId dangling after undoing a new document\'s first wall', () => {
    const store = createGeometryStore();
    store.getState().clearAll();
    settle();
    store.getState().addZone({ name: 'Living', floorArea: 25, height: 2.4, volume: 60 });
    const zoneId = store.getState().zones[0].id;
    store.getState().addElements([{
      zoneId, name: 'wall1', type: 'BuildingElementOpaque', width: 5, height: 2.4, area: 12,
      pitch: 90, orientation360: 180, base_height: 0, parent_element: null,
    }] as Parameters<ReturnType<typeof store.getState>['addElements']>[0]);
    settle();
    expect(store.getState().canUndo).toBe(true);
    store.getState().undo();
    const { currentFloorId, floors } = store.getState();
    expect(currentFloorId === null || floors.some((floor) => floor.id === currentFloorId)).toBe(true);
  });

  it('keeps the space labeller selection across undo', () => {
    const store = loadedStore();
    const labelId = store.getState().spaceLabelIds[0]!;
    store.getState().setSpaceLabellerSelectedLabelId(labelId);
    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    settle();
    store.getState().undo();
    expect(store.getState().spaceLabelIds).toEqual([labelId]);
    expect(store.getState().spaceLabellerSelectedLabelId).toBe(labelId);
  });

  it('never brings back a selected element beside a selected label, in any order of undo and redo', () => {
    const store = loadedStore();
    const labelId = store.getState().spaceLabelIds[0]!;
    const { zoneId } = store.getState().spaceLabelsById[labelId]!;
    const elementId = store.getState().elementIds[0]!;
    const both: string[] = [];
    store.subscribe((state) => {
      const element = state.selectedElementIds.length > 0 || (state.selection && state.selection.type !== 'zone');
      if (state.spaceLabellerSelectedLabelId && element) both.push(JSON.stringify([state.selection, state.selectedElementIds]));
    });
    store.getState().setSelectedElementIds([elementId]);
    store.getState().setSelection({ type: 'element', id: elementId });
    store.getState().updateElement(elementId, { name: 'First' } as never);
    settle();
    store.getState().openSpaceLabeller(zoneId);
    store.getState().setSpaceLabellerSelectedLabelId(labelId);
    store.getState().updateSpaceLabel(labelId, { room_type: 'kitchen' });
    settle();
    store.getState().undo();
    // The label edited is still selected; the step before it had the element.
    expect(store.getState()).toMatchObject({ spaceLabellerSelectedLabelId: labelId, selectedElementIds: [], selection: null });
    store.getState().undo();
    expect(store.getState()).toMatchObject({ spaceLabellerSelectedLabelId: null, selectedElementIds: [elementId] });
    store.getState().redo();
    store.getState().selectAllElements();
    expect(store.getState().spaceLabellerSelectedLabelId).toBeNull();
    // A host writes through setState, not an action.
    store.setState({ spaceLabellerSelectedLabelId: labelId });
    expect(store.getState().selectedElementIds).toEqual([]);
    store.setState({ selection: { type: 'element', id: elementId } });
    expect(store.getState().spaceLabellerSelectedLabelId).toBeNull();
    expect(both).toEqual([]);
  });

  it('Undo of a new label leaves no label selected, and the Space Labeller on another zone shows no label of the last', () => {
    const store = loadedStore();
    const { zoneId, coordinates } = store.getState().spaceLabelsById[store.getState().spaceLabelIds[0]!]!;
    store.getState().openSpaceLabeller(zoneId);
    const added = store.getState().addSpaceLabel({ zoneId, coordinates } as never)!;
    store.getState().setSpaceLabellerSelectedLabelId(added);
    settle();
    store.getState().openSpaceLabeller('another-zone');
    expect(store.getState()).toMatchObject({ spaceLabellerSelectedLabelId: null, spaceLabellerShownLabel: null });
    store.getState().openSpaceLabeller(zoneId);
    store.getState().setSpaceLabellerSelectedLabelId(added);
    store.getState().undo();
    expect(store.getState().spaceLabelsById[added]).toBeUndefined();
    expect(store.getState().spaceLabellerSelectedLabelId).toBeNull();
  });

  it('keeps thermal-bridge host links on reused ids across undo and redo', () => {
    const builder = createGeometryStore({ defaultDefaultsPath: null });
    builder.getState().addZone({ name: 'Living', floorArea: 20, height: 2.4, volume: 48 });
    const zoneId = builder.getState().zones[0]!.id;
    builder.getState().addElements([{
      type: 'BuildingElementOpaque', name: 'Host wall', zoneId, height: 2.4, width: 4, area: 9.6,
      pitch: 90, base_height: 0, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    }] as never);
    const builderWallId = builder.getState().elementIds[0]!;
    builder.getState().addElements([{
      type: 'ThermalBridgeLinear', name: 'Host junction', zoneId, length: 4,
      linear_thermal_transmittance: 0.1, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      extra_json: { junction_type: 'E2', thermal_bridge_source: { host_wall_id: builderWallId } },
    }] as never);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(builder.getState().generateCSV({ allowUnresolvedMigration: true }));
    const wallId = idOf(store, 'Host wall');
    const hostOf = () => {
      const bridge = store.getState().elementsById[idOf(store, 'Host junction')]!;
      return (bridge.extra_json?.thermal_bridge_source as { host_wall_id?: string } | undefined)?.host_wall_id;
    };
    expect(hostOf()).toBe(wallId);

    store.getState().setComplianceSettings({ ColdWaterSource: 'header tank' });
    settle();
    store.getState().undo();
    expect(idOf(store, 'Host wall')).toBe(wallId);
    expect(hostOf()).toBe(wallId);
    // Back at the loaded entry: the document is clean against its saved baseline.
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);

    store.getState().redo();
    expect(idOf(store, 'Host wall')).toBe(wallId);
    expect(hostOf()).toBe(wallId);
    store.getState().undo();
    expect(hostOf()).toBe(wallId);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
  });

  describe('writeAs', () => {
    const coldWater = (store: Store, value: 'mains water' | 'header tank') => store.getState().setComplianceSettings({ ColdWaterSource: value });

    it('a default or derived write on a clean model keeps it clean and adds no step', () => {
      for (const intent of ['default', 'derived'] as const) {
        const store = loadedStore();
        store.getState().writeAs(intent, () => coldWater(store, 'header tank'));
        settle();
        const state = store.getState();
        expect(state.getDocumentCsv(), intent).toBe(state.lastSavedCsv);
        expect(state.history, intent).toHaveLength(1);
        expect(state.history[0]!.csv, intent).toContain('header tank');
      }
    });

    it('a default fill just after a selection keeps the model clean and adds no step', () => {
      const store = loadedStore();
      store.getState().setSelection({ type: 'element', id: idOf(store, 'Living wall') });
      store.getState().writeAs('default', () => coldWater(store, 'header tank'));
      settle();
      expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
      expect(store.getState().history).toHaveLength(1);
    });

    it('a user or preset write marks the model dirty and is an undo step', () => {
      for (const intent of ['user', 'preset:Test'] as const) {
        const store = loadedStore();
        store.getState().writeAs(intent, () => coldWater(store, 'header tank'));
        settle();
        expect(store.getState().getDocumentCsv(), intent).not.toBe(store.getState().lastSavedCsv);
        expect(store.getState().history, intent).toHaveLength(2);
      }
    });

    it('folds into the step of a pending edit, which stays its own step and keeps the model dirty', () => {
      const store = loadedStore();
      const saved = store.getState().lastSavedCsv;
      store.getState().updateElement(idOf(store, 'Living wall'), { name: 'Front wall' });
      store.getState().writeAs('derived', () => coldWater(store, 'header tank'));
      settle();
      expect(store.getState().lastSavedCsv).toBe(saved);
      expect(store.getState().history).toHaveLength(2);
      expect(store.getState().history[1]!.csv).toContain('header tank');
      store.getState().undo();
      expect(store.getState().getDocumentCsv()).toBe(saved);
    });

    it('a write that changes nothing leaves typed edits in one step', () => {
      const store = loadedStore();
      const wallId = idOf(store, 'Living wall');
      for (const name of ['F', 'Fr', 'Fro', 'Fron', 'Front']) {
        store.getState().updateElement(wallId, { name });
        store.getState().writeAs('derived', () => undefined);
        vi.advanceTimersByTime(50);
      }
      settle();
      expect(store.getState().history).toHaveLength(2);
    });

    it('redo returns to the step without a system write made after the undo (accepted, plan §7)', () => {
      const store = loadedStore();
      store.getState().updateElement(idOf(store, 'Living wall'), { name: 'Front wall' });
      settle();
      store.getState().undo();
      store.getState().writeAs('default', () => coldWater(store, 'header tank'));
      store.getState().redo();
      expect(store.getState().getDocumentCsv()).toContain('Front wall');
      expect(store.getState().getDocumentCsv()).not.toContain('header tank');
    });

    it('a write nested in a system write is part of it', () => {
      const store = loadedStore();
      store.getState().writeAs('derived', () => store.getState().writeAs('user', () => coldWater(store, 'header tank')));
      settle();
      expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
      expect(store.getState().history).toHaveLength(1);
    });
  });

  it('a space-label dry run writes nothing and plans what the sync does', () => {
    const store = loadedStore();
    const zoneId = store.getState().zones[0]!.id;
    const before = store.getState();
    const plan = store.getState().syncInferredSpaceLabelsForZone(zoneId, { dryRun: true });
    expect(store.getState()).toBe(before);
    expect(store.getState().syncInferredSpaceLabelsForZone(zoneId)).toMatchObject({
      changed: plan.changed, previousCount: plan.previousCount, footprintCount: plan.footprintCount, roomTypesCleared: plan.roomTypesCleared,
    });
  });
});
