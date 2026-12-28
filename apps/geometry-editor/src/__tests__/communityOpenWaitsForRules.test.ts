// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The Community editor opens its document with the converter's rules: while the page still loads them, the open waits.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryGeometryDocumentSession, type GeometryDocumentHostPort } from '../../../../packages/geometry-document/src';
import { setFabricPresetRules } from '../../../../packages/geometry-editor/src/lib/fabricPreset';
import { failModelRules, registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { setRoomsInRoofRule } from '../../../../packages/geometry-editor/src/lib/roomsInRoof';
import { setRoomInRoofErrorsRule } from '../../../../packages/geometry-editor/src/lib/roomInRoofRule';
import { expectModelRules, setWindowMidHeightRule, setWindowOldRuleRule, setWindowOpenAreaRule } from '../../../../packages/geometry-editor/src/lib/windowOpenArea';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { fakeFabricPresetExports } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricPresets';
import { fakeRoomsInRoof } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomsInRoof';
import { fakeFabricRows } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeFabricRows';
import { fakeGroundFloor } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeGroundFloor';
import { fakeRoomInRoofErrors } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeRoomInRoofErrors';
import { fakeSystemFieldDefaults } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeSystemFieldDefaults';
import { fakeWindowMidHeight } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowMidHeight';
import { fakeWindowOldRule } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOldRule';
import { fakeWindowOpenArea } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeWindowOpenArea';
import { createCommunityGeometryStoreDocumentBridge } from '../communityGeometryStoreDocumentBridge';

const rulesArrive = () => registerModelRules({
  ...fakeFabricPresetExports,
  ground_floor_u_value: () => undefined,
  window_open_area: fakeWindowOpenArea,
  window_mid_height: fakeWindowMidHeight,
  window_old_rule_open_area: fakeWindowOldRule,
  system_field_defaults: fakeSystemFieldDefaults,
  rooms_in_roof: fakeRoomsInRoof,
  room_in_roof_errors: fakeRoomInRoofErrors, fabric_rows: fakeFabricRows, ground_floor: fakeGroundFloor,
}, 'rebuild');

afterEach(() => {
  expectModelRules(false);
  rulesArrive();
});

/** A bungalow with fitted roofs, opened while the rules load. */
const opened = () => {
  expectModelRules();
  for (const clear of [setFabricPresetRules, setWindowOpenAreaRule, setWindowMidHeightRule, setWindowOldRuleRule, setRoomsInRoofRule, setRoomInRoofErrorsRule]) clear(null);
  const text = readFileSync(join(import.meta.dirname, '../../../cli/src/__tests__/fixtures/bungalow_lower_extension.csv'), 'utf8');
  const session = createInMemoryGeometryDocumentSession({ fileName: 'bungalow.csv', text, derivedResources: [], sourceFiles: [], persisted: true });
  const store = createGeometryStore();
  const save = vi.fn(async () => ({ status: 'completed' as const }));
  const documentHost = { getSnapshot: () => session.getSnapshot(), save, dispose: () => {} } as unknown as GeometryDocumentHostPort;
  const bridge = createCommunityGeometryStoreDocumentBridge({ session, store, documentHost });
  return { session, store, bridge, save, text, count: () => Object.keys(store.getState().elementsById).length };
};

describe('a Community document opened while the converter rules load', () => {
  it('opens when they arrive, with no error, and its text is safe until then', async () => {
    const { session, bridge, count, text } = opened();
    expect(count()).toBe(0);
    expect(bridge.getSnapshot().status).toBe('ready');
    expect(bridge.flush().text).toBe(text);
    expect(session.getSnapshot().text).toBe(text);
    rulesArrive();
    await vi.waitFor(() => expect(count()).toBeGreaterThan(10));
    expect(bridge.getSnapshot().status).toBe('ready');
    bridge.dispose();
  });

  it('a save asked for meanwhile saves the opened model, not an empty one', async () => {
    const { session, bridge, save } = opened();
    const saving = bridge.documentHost.save();
    expect(save).not.toHaveBeenCalled();
    rulesArrive();
    await saving;
    expect(save).toHaveBeenCalledOnce();
    expect(session.getSnapshot().text).toContain('Roof 1 Wall (S) slope');
    bridge.dispose();
  });

  it('says why when they could not load, and a save then writes nothing', async () => {
    const { session, bridge, save, text } = opened();
    failModelRules('The converter did not start.');
    await vi.waitFor(() => expect(bridge.getSnapshot().status).toBe('error'));
    await expect(bridge.documentHost.save()).rejects.toThrow('could not be loaded');
    expect(save).not.toHaveBeenCalled();
    expect(session.getSnapshot().text).toBe(text);
    bridge.dispose();
  });
});
