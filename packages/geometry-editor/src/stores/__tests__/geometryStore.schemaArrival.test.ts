// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import epc from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';

afterEach(resetGeometrySchemaAssetsForTests);

// The host loads a target's schema when the model that names the target opens, so it arrives after the open.
// The target decides which rows a save writes: HEM:EPC takes no BuildingLength, which the drawing gives.
const opened = () => {
  configureGeometrySchemaAssetSource({ loadText: async () => JSON.stringify(epc) });
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core' as const } });
  const s = store.getState();
  s.addZone({ name: 'Zone 1', floorArea: 32, height: 2.5, volume: 80 });
  s.addElements([{ type: 'BuildingElementGround', name: 'Floor', zoneId: store.getState().zones[0]!.id, total_area: 32, area: 32, perimeter: 24,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }, { x: 8, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] }] as never);
  const csv = s.generateCSV();
  s.loadFromCSV(csv);
  return store;
};
const unsaved = (store: ReturnType<typeof opened>) => store.getState().generateCSV({ allowUnresolvedMigration: true }) !== store.getState().lastSavedCsv;

describe("the target's schema arrives after a model opens", () => {
  it('leaves a model with no edit as saved, so nothing asks to save it', async () => {
    const store = opened();
    expect(store.getState().generateCSV()).toContain('\nBuildingLength,8');
    expect(unsaved(store)).toBe(false);
    await canonicalGeometrySchemaPort.preload('core');
    expect(store.getState().generateCSV()).not.toContain('\nBuildingLength,');
    expect(unsaved(store)).toBe(false);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
    expect(store.getState().canUndo).toBe(false);
  });

  it('keeps a model with an edit unsaved', async () => {
    const store = opened();
    store.getState().updateZone(store.getState().zones[0]!.id, { height: 2.6 } as never);
    await canonicalGeometrySchemaPort.preload('core');
    expect(unsaved(store)).toBe(true);
    // Undo takes the edit back: the model is as saved again. Redo brings it back unsaved.
    store.getState().undo();
    expect(store.getState().zones[0]!.height).toBe(2.5);
    expect(unsaved(store)).toBe(false);
    expect(store.getState().getDocumentCsv()).toBe(store.getState().lastSavedCsv);
    store.getState().redo();
    expect(unsaved(store)).toBe(true);
    store.getState().undo();
    expect(unsaved(store)).toBe(false);
  });
});
