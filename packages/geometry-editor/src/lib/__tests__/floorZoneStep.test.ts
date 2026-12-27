// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { setFabricPresetRules } from '../fabricPreset';
import { createGeometryStore } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import {
  FLOOR_ZONE_FACE,
  VERTICAL_STEP_T,
  isFloorZoneFace,
  lineFaceRunsAtHeight,
  readProfiledLineFace,
  steppedTop,
  wallFaceProblem,
} from '../profileLineFace';
import { getElementGrossArea } from '../elementArea';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { elementsWithSharedFloorWallsTakenOut } from '../groundExposedPerimeter';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { loweredRoomRoofsOnOpen } from '../zoneDerivation';
import { eavesWalls, roofParameters } from '../roofPart';
import { roofOutline } from './drawnOutline';
import { OPEN_FIXES, writerRow } from '../../geometry/io/openFixes';

// A wall 8 m long, 2.5 m high, stepped up to 2.75 m over its second half: where a room in the
// roof is over half of it (`floorZoneWallShape`). By hand its face is 4 × 2.5 + 4 × 2.75 = 21 m².
const top = steppedTop([[0.5, 1]], 2.5, 2.75);
const stepped = {
  id: 'w', name: 'Front', zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, parent_element: null,
  width: 8, height: 2.5, area: 21, base_height: 0, orientation360: 180,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }],
  extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }], set_by: FLOOR_ZONE_FACE } },
} as unknown as Element;

// Models saved before the fix: the walls under the loft beside the room raised too.
const SAVED = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/saved_loft_walls');

describe('a wall top Vulcan steps for the floor zone', () => {
  it('is a step of VERTICAL_STEP_T, at each change of height, and a valid shape', () => {
    expect(top).toEqual([{ t: 0, h: 2.5 }, { t: 0.5, h: 2.5 }, { t: 0.5 + VERTICAL_STEP_T, h: 2.75 }, { t: 1, h: 2.75 }]);
    expect(steppedTop([[0.25, 0.75]], 2.5, 2.75)).toEqual([
      { t: 0, h: 2.5 }, { t: 0.25, h: 2.5 }, { t: 0.250001, h: 2.75 }, { t: 0.75, h: 2.75 }, { t: 0.750001, h: 2.5 }, { t: 1, h: 2.5 },
    ]);
    expect(steppedTop([[0, 0.375]], 2.5, 2.75)).toEqual([{ t: 0, h: 2.75 }, { t: 0.375, h: 2.75 }, { t: 0.375001, h: 2.5 }, { t: 1, h: 2.5 }]);
    expect(wallFaceProblem(top, [{ t: 0, h: 0 }, { t: 1, h: 0 }], 8)).toBeNull();
    const { issues } = validateElementCore(stepped, { schemaPort: canonicalGeometrySchemaPort, elementsById: { w: stepped } });
    expect(issues.filter((e) => /points must run in order|below the base|Top must be above/.test(e.message))).toEqual([]);
  });

  it('has the area, the 3D face and the reach of its two heights', () => {
    expect(getElementGrossArea(stepped)).toBeCloseTo(21, 5);
    // 3D: the top runs at 2.5 m to the middle, rises there, and runs on at 2.75 m.
    const [face] = buildGeometry3DPrimitives({ elementsById: { w: stepped }, elementIds: ['w'], floors: [], globalOrientationOffset: 0 })
      .filter((p) => p.kind === 'planar-face');
    const r = (n: number) => Math.round(n * 1000) / 1000;
    expect(face && 'points' in face ? face.points.slice(0, 4).map(([x, y]) => [r(x), r(y)]) : null).toEqual([[0, 2.5], [4, 2.5], [4, 2.75], [8, 2.75]]);
    // Thermal bridges: a floor at 2.6 m meets the wall only where it is stepped up.
    const runs = lineFaceRunsAtHeight(stepped, 8, 0, 8, 2.6, 0.01);
    expect(runs.map(([a, b]) => [r(a), r(b)])).toEqual([[4, 8]]);
  });

  it('keeps its step on the length the converter sends when part of it lies where two floors meet', () => {
    const ground = (id: string, ring: Array<[number, number]>) => ({
      id, name: id, zoneId: 'z', type: 'BuildingElementGround', coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
    }) as unknown as Element;
    // The first 2 m of the wall lies on the line where the house's floor meets an extension's.
    const out = elementsWithSharedFloorWallsTakenOut([
      stepped,
      ground('House', [[0, 0], [8, 0], [8, 5], [0, 5]]),
      ground('Extension', [[0, -3], [2, -3], [2, 0], [0, 0]]),
    ]);
    const after = out.find((e) => e.id === 'w')!;
    expect(after.coordinates.map(({ x, y }) => [x, y])).toEqual([[2, 0], [8, 0]]);
    // 21 m² less 2 × 2.5 m².
    expect((after as { area: number }).area).toBeCloseTo(16, 5);
    const clipped = readProfiledLineFace(after.extra_json)!.top_profile;
    expect(wallFaceProblem(clipped, [{ t: 0, h: 0 }, { t: 1, h: 0 }], 6)).toBeNull();
    expect(clipped.map((p) => [Math.round(p.t * 6 * 1000) / 1000, p.h])).toEqual([[0, 2.5], [2, 2.5], [2, 2.75], [6, 2.75]]);
  });

  it('is Vulcan\'s until the user edits it: a shape the user writes carries no mark', () => {
    expect(isFloorZoneFace(stepped)).toBe(true);
    // The wall shape editor writes the face it reads (WallShapeRows `toCommit`, `applyWallShape`), which has no `set_by`.
    const read = readProfiledLineFace(stepped.extra_json)!;
    expect(read).not.toHaveProperty('set_by');
    expect(isFloorZoneFace({ extra_json: { geometry_face: read } })).toBe(false);
  });
});

describe('walls under the loft beside a room in the roof that meet its eaves', () => {
  // The draw sets the eaves to the highest top of the walls the roof sits on (roofOutline), so walls
  // the assessor makes as tall as the room's meet them. An earlier version raised them the same way
  // (#1835 to #1857) and left nothing else to tell the two apart: open keeps them as saved.
  beforeAll(() => setFabricPresetRules(fakeFabricPresetRules));
  const FLOOR_OVER = resolve(SAVED, '../floor_over');
  const load = (csv: string) => {
    const store = createGeometryStore();
    const { notices } = store.getState().loadFromCSV(csv);
    return { store, notices: notices.join(' ') };
  };
  const heights = (store: ReturnType<typeof createGeometryStore>) => Object.fromEntries(Object.values(store.getState().elementsById)
    .filter((e) => /^(Wall|Wing) \(/.test(e.name ?? '')).map((e) => [e.name, (e as { height?: number }).height]));
  const main = ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'];

  it('bungalow_rir_wing.csv with the main walls set to 2.65 m: saved and opened twice, every wall keeps its height and no notice comes', () => {
    const { store } = load(readFileSync(resolve(FLOOR_OVER, 'bungalow_rir_wing.csv'), 'utf8'));
    for (const el of Object.values(store.getState().elementsById)) if (main.includes(el.name ?? '')) store.getState().updateElement(el.id, { height: 2.65 });
    const want = heights(store);
    expect(main.map((n) => want[n])).toEqual([2.65, 2.65, 2.65, 2.65]);
    const once = load(store.getState().generateCSV());
    const twice = load(once.store.getState().generateCSV());
    for (const opened of [once, twice]) {
      expect(heights(opened.store)).toEqual(want);
      expect(opened.notices).not.toMatch(/earlier version/);
    }
  });

  it('bungalow_rir_length.csv with a side wall set to Top › Flat at 2.65 m: saved and opened twice, every wall keeps its height and no notice comes', () => {
    const { store } = load(readFileSync(resolve(FLOOR_OVER, 'bungalow_rir_length.csv'), 'utf8'));
    const wall = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
    expect(isFloorZoneFace(wall)).toBe(true);
    // The wall shape editor's Top › Flat: a plain height at the step's top, and no shape (applyWallShape).
    const extra = { ...wall.extra_json } as Record<string, unknown>;
    delete extra.geometry_face;
    store.getState().updateElement(wall.id, { extra_json: extra, height: 2.65 } as Partial<Element>);
    const flatWall = store.getState().elementsById[wall.id]!;
    expect([(flatWall as { height?: number }).height, flatWall.extra_json?.geometry_face]).toEqual([2.65, undefined]);
    const want = heights(store);
    const once = load(store.getState().generateCSV());
    const twice = load(once.store.getState().generateCSV());
    for (const opened of [once, twice]) {
      expect(heights(opened.store)).toEqual(want);
      expect(opened.notices).not.toMatch(/earlier version/);
    }
  });

  // Stamped by the writer before the step fix too: the room stands on the walls at the ceiling height, so the walls are not stepped up under
  // it (`partFloorZoneOnOpen`).
  it.each(['length_room_1835.csv', 'length_room_1857.csv', 'wing_room_1857.csv'].flatMap((file) => [[file, 0], [file, OPEN_FIXES.partFloorZoneOnOpen.fixedInWriter - 1]]))('%s, saved by an earlier version (writer %i), opens as saved', (file, writer) => {
    const csv = readFileSync(resolve(SAVED, file), 'utf8').replace(/^Metadata\b.*$/m, (row) => (writer ? `${row}\n${writerRow(writer)}` : row));
    const { store, notices } = load(csv);
    expect(notices).not.toMatch(/floor zone/);
    expect(notices).not.toMatch(/raised the walls under the loft/);
    expect(main.map((n) => heights(store)[n])).toEqual([2.65, 2.65, 2.65, 2.65]);
  });
});

describe('a room in the roof the 8 and 9 Dec releases lowered on open', () => {
  // Each file: an estimate plan drawn on open and saved by the editor at b86cd41f (the 9 Dec
  // release), opened and saved the number of times named (open 1 is the draw). Its plan is the room
  // as drawn now. That release lowers the porch plan's roof and the walls under its loft a floor
  // zone at each open from open 2 on (open 10: eaves 2.8 m, walls 0.15 m); the in-line plan's roof
  // once (open 1) and Wall 1-3 once (open 2); the semi plan's roof once by less than a zone (open 2).
  beforeAll(() => setFabricPresetRules(fakeFabricPresetRules));
  const load = (csv: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(csv);
    return { store, notices: notices.join('\n') };
  };
  /** Each element over the ground storey: its height, base and stepped top. */
  // A roof member by its role: a slope the draw now cuts at a floor keeps its element, and the name it was saved with.
  const shapes = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById)
    .filter((e) => Math.floor(e.coordinates?.[0]?.z ?? 0) >= 1)
    .map((e) => [(e.extra_json?.hemie_bundle as { role?: string } | undefined)?.role ?? e.name, (e as { height?: number }).height, (e as { base_height?: number }).base_height,
      (e.extra_json?.geometry_face as { top_profile?: unknown } | undefined)?.top_profile])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  /** The plan drawn now, saved and opened. */
  const drawnNow = (plan: string) => load(load(readFileSync(resolve(SAVED, plan), 'utf8')).store.getState().getDocumentCsv()).store;
  const roof = 'because an earlier version lowered the roof over the room in the roof';
  const walls = 'because an earlier version lowered the walls under the loft beside the room in the roof';
  // Saved with a corner of a loft plane drawn twice (a cut on the line where the wings meet): open takes it out.
  const corner = (plane: string) => `Roof 1 ${plane} slope over the loft corners changed from 5 to 4, because an earlier version drew a corner twice, so the plane crossed itself`;

  /** Each of these homes is a house whose file holds No for every window, with the release's mark: the windows on F1 (z 0 in the file) take their storey's Yes. */
  const risk = (...windows: number[]) => `Security risk of ${windows.slice(0, -1).map((n) => `Window ${n}`).join(', ')} and Window ${windows.at(-1)} changed from No to Yes, because the windows are on the ground floor of the building or below it.`;

  it.each([
    // Open 2.
    // The extension's walls under the room stay at its own 2.3 m ceiling height, as that release left them: the plan
    // drawn now raises them by the floor zone, and no open fix can tell that state from walls already raised.
    ['in_line_room_b86cd41f.csv', 'plan_in_line.csv', [
      `Roof 1 base height changed from 5.05 m to 5.3 m, ${roof}`,
      `Wall 1-3 height changed from 2.15 m to 2.4 m, ${walls}`,
      risk(2, 3, 6, 7, 8),
    ], ['Extension 1 Wall 1-9', 'Extension 1 Wall 1-11']],
    // Open 3.
    ['wing_room_porch_b86cd41f.csv', 'plan_l_rear_porch.csv', [
      `Roof 1 base height changed from 4.55 m to 5.3 m, ${roof}`,
      `Wall 1-5 height changed from 1.9 m to 2.4 m, ${walls}`,
      `Wall 1-6 height changed from 1.9 m to 2.4 m, ${walls}`,
      corner('Wall 1-10'),
      risk(2, 3, 4, 9, 10, 11, 15, 16),
    ]],
    // Open 2.
    ['semi_room_b86cd41f.csv', 'plan_semi_strip.csv', [
      `Roof 1 base height changed from 5.21 m to 5.3 m, ${roof}`,
      risk(2, 3, 4, 5),
    ]],
    // Open 10, and open 5.
    ['wing_room_porch_b86cd41f_open10.csv', 'plan_l_rear_porch.csv', [
      `Roof 1 base height changed from 2.8 m to 5.3 m, ${roof}`,
      `Wall 1-5 height changed from 0.15 m to 2.4 m, ${walls}`,
      `Wall 1-6 height changed from 0.15 m to 2.4 m, ${walls}`,
      corner('Wall 1-10'),
      risk(2, 3, 4, 9, 10, 11, 15, 16),
    ]],
    ['l_rear_room_b86cd41f_open5.csv', 'plan_l_rear.csv', [
      `Roof 1 base height changed from 4.3 m to 5.3 m, ${roof}`,
      `Wall 1-4 height changed from 1.65 m to 2.4 m, ${walls}`,
      corner('Wall 1-7'),
      risk(2, 3, 4, 8, 9, 10),
    ]],
  ] as Array<[string, string, string[], string[]?]>)('%s: open puts the roof and the walls under its loft back as the room is drawn now, and lists each', (file, plan, lines, kept = []) => {
    const { store, notices } = load(readFileSync(resolve(SAVED, file), 'utf8'));
    for (const line of lines) expect(notices).toContain(line);
    // The line of the security risk gives the windows' storey as its reason.
    expect(notices.split('because an earlier version')).toHaveLength(lines.length);
    expect(notices.match(/Security risk of/g)).toHaveLength(1);
    // Both as saved and opened: a roof an open draws again holds the wall bases it drew until a save leaves them blank.
    const opened = shapes(load(store.getState().getDocumentCsv()).store);
    const fromFile = new Map(opened.map((shape) => [shape[0], shape]));
    expect(opened).toEqual(shapes(drawnNow(plan)).map((shape) => (kept.includes(String(shape[0])) ? fromFile.get(shape[0]) : shape)));
    for (const name of kept) expect(fromFile.get(name)?.[1]).toBe(2.3);
    // Saved again, it opens as it is.
    expect(load(store.getState().getDocumentCsv()).notices).toBe('');
  });

  /** The plan drawn now, and the open fix run on it after `edit`; the roof's eaves as the draw sets them. */
  const fixAfter = (plan: string, edit: (els: Element[]) => Element[], typed: (id: string, field: string) => boolean = () => false) => {
    const store = drawnNow(plan);
    const els = edit(Object.values(store.getState().elementsById));
    const drawn = (anchor: Element) => {
      const p = roofParameters(anchor);
      const outline = p ? roofOutline(els, p) : null;
      return outline ? { eaves: outline.eaves, walls: eavesWalls(outline.edges) } : undefined;
    };
    return loweredRoomRoofsOnOpen(els, store.getState().floorsForZones(), drawn, typed);
  };
  const isRoomRoof = (e: Element) => (e.extra_json?.hemie_bundle as { parameters?: { use?: string } } | undefined)?.parameters?.use === 'room';
  const roofDown = (els: Element[], by: number) => els.map((e) => {
    const tag = e.extra_json?.hemie_bundle as { bundle_id?: string; parameters?: { eaves?: number } } | undefined;
    const host = els.find(isRoomRoof)!.extra_json!.hemie_bundle as { bundle_id: string };
    if (tag?.bundle_id !== host.bundle_id) return e;
    const b = (e as { base_height?: number }).base_height;
    return { ...e, ...(typeof b === 'number' ? { base_height: b - by } : {}),
      ...(tag.parameters?.eaves !== undefined ? { extra_json: { ...e.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, eaves: tag.parameters.eaves - by } } } } : {}) } as Element;
  });

  it('a wall with no stored base (a party wall) stays as it is', () => {
    // A party wall keeps where it stands in _base_height: read as 0, its top under the room was a whole
    // number of floor zones under the ceiling and the fix took it to the room's height.
    const fixed = fixAfter('plan_semi_strip.csv', (els) => roofDown(els, 0.25).map((e) => (e.name === 'Party Wall 1-6'
      ? { ...e, base_height: undefined, _base_height: 2.65, height: 2.55 } as Element : e)));
    expect(fixed.roofs).toEqual([{ name: 'Roof 1', from: 5.05, to: 5.3 }]);
    expect(fixed.walls.map((w) => w.name)).not.toContain('Party Wall 1-6');
  });

  it('a roof drawn as it is now stays beside taller walls on its storey that are not under it', () => {
    // The eaves come from the walls of the roof's own outline, as the draw sets them, not the highest wall on the storey.
    // A part of the room's storey away from the room, with a storey over it and taller walls than the room's.
    const box = (z: number, base: number, height: number) => [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y], i, r) => {
      const [x2, y2] = r[(i + 1) % 4];
      return { id: `far-${z}-${i}`, name: `Far ${z}-${i}`, zoneId: 'Zone 1', type: 'BuildingElementOpaque', pitch: 90, parent_element: null,
        coordinates: [{ x: x + 40, y, z }, { x: x2 + 40, y: y2, z }], base_height: base, height } as unknown as Element;
    });
    const farPart = (els: Element[]) => [...els, ...box(1, 2.65, 2.9), ...box(2, 5.55, 2.4)];
    expect(fixAfter('plan_in_line.csv', farPart).changed).toEqual({});
  });

  it.each([
    ['Wall 1-4', 2.7], ['Wall 1-4', 2.9], ['Party Wall 1-6', 2.9],
  ])('a roof whose eaves wall %s the assessor made %s m tall stays (the editor offers Refit)', (name, height) => {
    // The eaves then come from that wall, not the rule, and say nothing about an earlier version.
    expect(fixAfter('plan_semi_strip.csv', (els) => els.map((e) => (e.name === name ? { ...e, height } as Element : e))).changed).toEqual({});
  });

  it('a roof with typed or refitted eaves stays', () => {
    const typedAll = () => true;
    expect(fixAfter('plan_in_line.csv', (els) => roofDown(els, 0.25), typedAll).changed).toEqual({});
    expect(Object.keys(fixAfter('plan_in_line.csv', (els) => roofDown(els, 0.25)).changed).length).toBeGreaterThan(0);
  });

  it('a roof lowered by whole floor zones under its storey\'s base, which no release wrote, stays', () => {
    expect(fixAfter('plan_in_line.csv', (els) => roofDown(els, 3)).changed).toEqual({});
  });
});
