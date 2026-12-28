// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { doorsSetToNoOnOpen, openingsOnHostWallOnOpen } from '../openingsOnHostWallOnOpen';
import { withWriterRow } from '../../geometry/io/openFixes';

const line = [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }];
const wall = (name: string, x0: number, x1: number, piece: 'start' | 'end') => ({
  id: name, name, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, height: 2.4, base_height: 0,
  width: x1 - x0, area: (x1 - x0) * 2.4, coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
  extra_json: { hemie_host_split: { bundle_id: 'bay-1', line, piece, ...(piece === 'start' ? { host: true } : {}) } },
}) as unknown as Element;
const opening = (name: string, host: string, x0: number, x1: number, door = false) => ({
  id: name, name, zoneId: 'z', parent_element: host, pitch: 90, height: door ? 2 : 1.2, base_height: door ? 0 : 0.9,
  width: Math.abs(x1 - x0), area: Math.abs(x1 - x0) * (door ? 2 : 1.2),
  ...(door ? { type: 'BuildingElementOpaque', is_external_door: true } : { type: 'BuildingElementTransparent', frame_area_fraction: 0.25 }),
  coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
}) as unknown as Element;
// A wall split by a bay over 2 m to 4 m: the host before the span, the piece after it.
const pieces = [wall('Wall (S)', 0, 2, 'start'), wall('Wall (S) (2)', 4, 8, 'end')];
const xs = (e: Element | undefined) => e?.coordinates.map((p) => p.x);

describe('opening a model with a window or door reaching into a part beside its wall', () => {
  it('cuts back a window that reaches into the bay span to the piece it is on, and says so', () => {
    const win = opening('Window 1 1', 'Wall (S) (2)', 3.2, 6.2);
    const { lines, changed } = openingsOnHostWallOnOpen([...pieces, win]);
    expect(xs(changed['Window 1 1'])).toEqual([4, 6.2]);
    expect(changed['Window 1 1']).toMatchObject({ width: 2.2, area: 2.64, parent_element: 'Wall (S) (2)', base_height: 0.9, height: 1.2 });
    expect(lines).toEqual(["Window 1 1 width changed from 3.00 m to 2.20 m, because an earlier version let it reach into a bay or conservatory beside wall 'Wall (S) (2)'"]);
  });

  it('moves an opening with under 0.1 m on its wall piece to the other piece that holds most of it', () => {
    const win = opening('W', 'Wall (S)', 1.95, 5);
    const { lines, changed } = openingsOnHostWallOnOpen([...pieces, win]);
    expect(changed.W).toMatchObject({ parent_element: 'Wall (S) (2)', width: 1 });
    expect(xs(changed.W)).toEqual([4, 5]);
    expect(lines[0]).toBe("W wall changed from 'Wall (S)' to 'Wall (S) (2)', because an earlier version let it reach into a bay or conservatory beside wall 'Wall (S)'");
  });

  it('leaves as saved an opening on its wall, off its line, or past the wall end away from the part', () => {
    const on = opening('On', 'Wall (S) (2)', 5, 6);
    const off = { ...opening('Off', 'Wall (S) (2)', 5, 7), coordinates: [{ x: 5, y: 0.5, z: 0 }, { x: 7, y: 0.5, z: 0 }] } as Element;
    // A wall made shorter now leaves a door past its far end: the user's state, which the check names.
    const door = opening('Door', 'Wall (S)', 1.4, -0.3, true);
    const unsplit = { ...wall('Wall (N)', 0, 2, 'start'), extra_json: {} } as Element;
    const pastUnsplit = opening('N', 'Wall (N)', 1.5, 2.5);
    expect(openingsOnHostWallOnOpen([...pieces, unsplit, on, off, door, pastUnsplit]).changed).toEqual({});
  });

  it('runs on a file an earlier writer saved, and lists the change in the open notice', () => {
    // A bay model as the editor saves it now, with its window moved back where an earlier build left it.
    const now = readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/box_flat.csv'), 'utf8');
    const old = now.replace('"-1.040,-4.660,0.000|1.980,-4.660,0.000"', '"-1.910,-4.660,0.000|1.110,-4.660,0.000"');
    expect(old).not.toBe(now);
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(old);
    const win = Object.values(store.getState().elementsById).find((e) => e.name === 'Window 1 1');
    expect(xs(win)).toEqual([-1.14, 1.11]);
    expect(notices.find((n) => n.startsWith('Opening the model'))).toContain("Window 1 1 width changed from 3.02 m to 2.25 m, because an earlier version let it reach into bay 'Bay 1' beside wall 'Wall (S) (2)'");
    // Saved now, it opens as saved.
    const again = createGeometryStore({ defaultDefaultsPath: null });
    const reopened = again.getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(reopened.notices.join('\n')).not.toContain('Window 1 1 width');
    // Writer 2 (released before the fix) still placed such a window: its file is fixed too. A file this
    // writer saved is never changed: the state it holds is the user's.
    const oldState = store.getState().generateCSV({ allowUnresolvedMigration: true }).replace('"-1.140,-4.660,0.000|1.110,-4.660,0.000"', '"-1.910,-4.660,0.000|1.110,-4.660,0.000"');
    const opened = (writer: number) => {
      const stamped = createGeometryStore({ defaultDefaultsPath: null });
      stamped.getState().loadFromCSV(withWriterRow(oldState, writer));
      return xs(Object.values(stamped.getState().elementsById).find((e) => e.name === 'Window 1 1'));
    };
    expect(opened(2)).toEqual([-1.14, 1.11]);
    expect(opened(3)).toEqual([-1.91, 1.11]);
  });
});

describe('opening a model with a door in a wall saved with Door set to No', () => {
  const line = (name: string, type: string, x0: number, x1: number, extra: Record<string, unknown> = {}) => ({
    id: name, name, type, zoneId: 'z', pitch: 90, height: 2.4, base_height: 0, orientation360: 180,
    width: x1 - x0, area: (x1 - x0) * 2.4, coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }], ...extra,
  }) as unknown as Element;
  // An earlier editor offered Door: No on a door in a wall, and saved it as a line in its wall.
  const model = [
    line('Wall (S)', 'BuildingElementOpaque', 0, 4),
    line('Party', 'BuildingElementPartyWall', 4, 8),
    line('D1', 'BuildingElementOpaque', 1, 2, { parent_element: 'Wall (S)', is_external_door: false, height: 2 }),
    line('D2', 'BuildingElementOpaque', 5, 6, { parent_element: 'Party', is_external_door: false, height: 2 }),
    // A line in an element that is not a wall, or in another zone's wall, stays as saved.
    line('In roof', 'BuildingElementOpaque', 1, 2, { parent_element: 'Roof' }),
    line('Other zone', 'BuildingElementOpaque', 1, 2, { parent_element: 'Wall (S)', zoneId: 'z2' }),
  ];

  it('makes each a door, of its wall\'s kind, with one notice line each', () => {
    const { lines, changed } = doorsSetToNoOnOpen(model);
    expect(Object.keys(changed).sort()).toEqual(['D1', 'D2']);
    expect(changed.D1).toEqual({ ...model[2], is_external_door: true });
    expect(changed.D2).toEqual({ ...model[3], is_external_door: true });
    expect(lines).toEqual([
      "D1 is now an external door, because it is in wall 'Wall (S)', and a door gets its kind from its wall",
      "D2 is now a party or sheltered door, because it is in wall 'Party', and a door gets its kind from its wall",
    ]);
  });

  it('runs on a file an earlier writer saved, and lists the change in the open notice; a file this writer saved opens as saved', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 32, height: 2.4, volume: 76.8 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(model.slice(0, 4).map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const opened = (csv: string) => {
      const s = createGeometryStore({ defaultDefaultsPath: null });
      const { notices, noticeKinds } = s.getState().loadFromCSV(csv);
      const door = (name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name) as { is_external_door?: boolean };
      return { notices: notices.join('\n'), noticeKinds, d1: door('D1').is_external_door, d2: door('D2').is_external_door, s };
    };
    const old = opened(withWriterRow(saved, 5));
    expect([old.d1, old.d2]).toEqual([true, true]);
    expect(old.notices).toContain("D2 is now a party or sheltered door, because it is in wall 'Party', and a door gets its kind from its wall");
    // Telemetry counts the doors as their own kind, not as windows moved onto their part.
    expect(old.noticeKinds).toContain('door_kind');
    expect(old.noticeKinds).not.toContain('part_window');
    // Saved now, it opens as saved, with no notice line for the doors.
    expect(opened(old.s.getState().generateCSV({ allowUnresolvedMigration: true })).noticeKinds).not.toContain('door_kind');
    // This writer cannot save the state: a file it saved is never changed.
    expect([opened(saved).d1, opened(saved).d2]).toEqual([false, false]);
  });
});
