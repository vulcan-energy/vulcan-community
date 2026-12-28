// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { StackFloor } from '../../../lib/elementCanvasFloor';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../types';
import { validateElementCore } from '../validateElement';
import { buildBayBundleDraft } from '../../../lib/hemieBundles';
import { getElementEffectiveArea } from '../../../lib/elementArea';

const floors: StackFloor[] = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 3, isRoofSpace: false, wallBase: undefined }];

const validate = (element: Element, elements: Element[]) => validateElementCore(element, {
  schemaPort: unavailableGeometrySchemaPort,
  elementsById: Object.fromEntries(elements.map((e) => [e.id, e])),
  floors,
  globalOrientationOffset: 0,
});
const overlaps = (element: Element, elements: Element[]) =>
  validate(element, elements).issues.map((i) => i.message).filter((m) => m.includes('overlaps'));

const wall = {
  id: 'wall', name: 'Wall 0', zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, width: 6, height: 3, area: 18,
  base_height: 0, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
} as BuildingElementOpaque;

const window = (name: string, x0: number, x1: number, base: number, height = 1): BuildingElementTransparent => ({
  id: name, name, zoneId: 'z', type: 'BuildingElementTransparent', pitch: 90, width: x1 - x0, height, base_height: base,
  frame_area_fraction: 0.25, parent_element: 'Wall 0', coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
} as BuildingElementTransparent);

const door = {
  id: 'D1', name: 'D1', zoneId: 'z', type: 'BuildingElementOpaque', is_external_door: true, pitch: 90, width: 1, height: 2,
  base_height: 0, parent_element: 'Wall 0', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
} as BuildingElementOpaque;

// A bay as placement draws it: a 2 m opening centred 4 m along 'Wall 0', netted from it.
const bay = buildBayBundleDraft({
  host: wall, parameters: { centre: 4, openingWidth: 2, depth: 0.6 }, existingNames: ['Wall 0'], globalOrientationOffset: 0,
}).members.map((m, i) => ({ id: `bay${i}`, name: m.name, type: m.type, zoneId: 'z', parent_element: m.parent_element, ...m.updates })) as unknown as Element[];
const bayFront = bay[0]!;

describe('openings that overlap on one wall', () => {
  it('names both openings when their spans and heights overlap', () => {
    const w3 = window('W3', 1.5, 2.5, 1);
    const elements = [wall, door, w3];
    expect(overlaps(w3, elements)).toEqual(["W3 (BuildingElementTransparent): It overlaps door 'D1' on wall 'Wall 0'. Move one opening, or make one opening smaller."]);
    expect(overlaps(door, elements)).toEqual(["D1 (BuildingElementOpaque): It overlaps window 'W3' on wall 'Wall 0'. Move one opening, or make one opening smaller."]);
  });

  it('accepts a window above a door', () => {
    const w3 = window('W3', 1, 2, 2.2, 0.6);
    expect(overlaps(w3, [wall, door, w3])).toEqual([]);
  });

  it('accepts openings that only touch', () => {
    const w3 = window('W3', 2, 3, 1);
    expect(overlaps(w3, [wall, door, w3])).toEqual([]);
  });

  it('accepts openings that overlap by less than 1 cm', () => {
    const a = window('A', 4, 5, 1);
    const b = window('B', 4.995, 5.8, 1);
    expect(overlaps(b, [wall, a, b])).toEqual([]);
    const c = window('C', 4.98, 5.8, 1);
    expect(overlaps(c, [wall, a, c])).toHaveLength(1);
  });

  it('names a window inside a bay opening, and the bay', () => {
    const w4 = window('W4', 3.5, 4.5, 1);
    const elements = [wall, ...bay, w4];
    expect(overlaps(w4, elements)).toEqual(["W4 (BuildingElementTransparent): It overlaps bay 'Bay 1' on wall 'Wall 0'. Move one opening, or make one opening smaller."]);
    expect(overlaps(bayFront, elements)).toEqual(["Bay 1 front (BuildingElementOpaque): The bay overlaps window 'W4' on wall 'Wall 0'. Move one opening, or make one opening smaller."]);
  });
});

// A party or unheated boundary wall's opening off its wall is named once (isOnHostWall), as before
// such walls got an outside wall's checks.
describe('a door off its party wall', () => {
  it('is named once, with the fix', () => {
    const party = { ...wall, type: 'BuildingElementPartyWall' } as unknown as Element;
    const off = { ...door, coordinates: [{ x: 5.5, y: 0, z: 0 }, { x: 6.5, y: 0, z: 0 }] } as BuildingElementOpaque;
    expect(validate(off, [party, off]).issues.filter((i) => i.fieldKey === 'coordinates').map((i) => i.message))
      .toEqual(["D1 (BuildingElementOpaque): Move or narrow 'D1' to fit on 'Wall 0', or make the wall longer."]);
    // 3 cm past the wall's end: within the party wall's tolerance, so no new refusal for a saved door.
    const near = { ...door, coordinates: [{ x: 5.03, y: 0, z: 0 }, { x: 6.03, y: 0, z: 0 }] } as BuildingElementOpaque;
    expect(validate(near, [party, near]).issues.filter((i) => i.fieldKey === 'coordinates')).toEqual([]);
  });
});

// HEMIE's party wall takes a window (`window.py` `_party_window_building_element`); HEM:FHS's window is to outside air.
describe('a window in a party wall', () => {
  const party = { ...wall, type: 'BuildingElementPartyWall' } as unknown as Element;
  const w = window('W1', 1, 2, 1);
  const bands = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const hostIssues = (schemaPort: typeof unavailableGeometrySchemaPort) => validateElementCore(w, {
    schemaPort, elementsById: { [party.id]: party, [w.id]: w }, floors, globalOrientationOffset: 0,
  }).issues.filter((i) => i.fieldKey === 'parent_element').map((i) => i.message);

  it('is refused off an existing building, with the fix', () => {
    expect(hostIssues(unavailableGeometrySchemaPort)).toEqual(["W1 (BuildingElementTransparent): 'Wall 0' is a party wall. This HEM version takes no window in it. Put the window in an outside wall."]);
  });

  it("is taken off an existing building where it is a conservatory's glazing, which every side has", () => {
    const side = { ...party, extra_json: { hemie_bundle: { kind: 'conservatory', bundle_id: 'c', role: 'right-wall', host_wall: 'Wall 1' } } } as unknown as Element;
    const { issues } = validateElementCore(w, { schemaPort: unavailableGeometrySchemaPort, elementsById: { [side.id]: side, [w.id]: w }, floors, globalOrientationOffset: 0 });
    expect(issues.filter((i) => i.fieldKey === 'parent_element')).toEqual([]);
  });

  it('is taken on an existing building, off its wall\'s area', () => {
    expect(hostIssues(bands)).toEqual([]);
    expect(getElementEffectiveArea(party, { [party.id]: party, [w.id]: w }, floors as never, 0)).toBe(17);
  });
});

// HEMIE's sheltered wall takes a window (a window to a garage); HEM:FHS's window is to outside air.
describe('a window in a wall to an unheated space', () => {
  const unheated = { ...wall, type: 'BuildingElementAdjacentUnconditionedSpace_Simple' } as unknown as Element;
  const w = window('W1', 1, 2, 1);
  const bands = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const hostIssues = (schemaPort: typeof unavailableGeometrySchemaPort, elements: Element[]) => validateElementCore(w, {
    schemaPort, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), floors, globalOrientationOffset: 0,
  }).issues.filter((i) => i.fieldKey === 'parent_element' || i.message.includes('overlaps')).map((i) => i.message);

  it('is refused off an existing building, with the fix', () => {
    expect(hostIssues(unavailableGeometrySchemaPort, [unheated, w])).toEqual(["W1 (BuildingElementTransparent): 'Wall 0' is an unheated boundary wall. This HEM version takes no window in it. Put the window in an outside wall, or make 'Wall 0' an outside wall."]);
  });

  it('is taken on an existing building, and checked on its wall', () => {
    expect(hostIssues(bands, [unheated, w])).toEqual([]);
    const over = { ...door, id: 'D2', name: 'D2', coordinates: [{ x: 1.5, y: 0, z: 0 }, { x: 2.5, y: 0, z: 0 }] } as BuildingElementOpaque;
    expect(hostIssues(bands, [unheated, w, over])).toEqual(["W1 (BuildingElementTransparent): It overlaps door 'D2' on wall 'Wall 0'. Move one opening, or make one opening smaller."]);
  });

  it('is taken off its wall\'s area', () => {
    expect(getElementEffectiveArea(unheated, { [unheated.id]: unheated, [w.id]: w }, floors as never, 0)).toBe(17);
  });
});
