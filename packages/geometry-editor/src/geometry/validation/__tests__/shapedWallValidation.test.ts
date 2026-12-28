// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from '../../../lib/elementCanvasFloor';
import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../types';
import { validateElementCore } from '../validateElement';
import { deriveWallEdgeFromRoofs } from '../../../lib/wallEdgeFromRoofs';
import { getElementGrossArea } from '../../../lib/elementArea';
import { readProfiledLineFace } from '../../../lib/profileLineFace';
import { refitRoofWallEdges } from '../../../lib/roofWallEdgeRefit';
import { roundToTwoDecimals } from '../../constants';

const floors: StackFloor[] = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 5, isRoofSpace: false, wallBase: undefined }];

const validate = (element: Element, elements: Element[]) => validateElementCore(element, {
  schemaPort: unavailableGeometrySchemaPort,
  elementsById: Object.fromEntries(elements.map((e) => [e.id, e])),
  floors,
  globalOrientationOffset: 0,
});
const messages = (items: Array<{ message: string }>) => items.map((i) => i.message);

// A gable 6 m long: 2 m at its ends, 5 m at its middle.
const gable = {
  id: 'gable',
  name: 'Gable wall',
  zoneId: 'z',
  type: 'BuildingElementOpaque',
  pitch: 90,
  width: 6,
  height: 3.5,
  area: 21,
  base_height: 0,
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
  extra_json: {
    geometry_face: {
      kind: 'profiled-line-face',
      top_profile: [{ t: 0, h: 2 }, { t: 0.5, h: 5 }, { t: 1, h: 2 }],
      bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
    },
  },
} as BuildingElementOpaque;

const gableWindow = (x0: number, x1: number, base: number): BuildingElementTransparent => ({
  id: 'win',
  name: 'Gable window',
  zoneId: 'z',
  type: 'BuildingElementTransparent',
  pitch: 90,
  width: x1 - x0,
  height: 1,
  base_height: base,
  frame_area_fraction: 0.25,
  parent_element: 'Gable wall',
  coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
} as BuildingElementTransparent);

describe('openings on a shaped wall', () => {
  it('names an opening that pokes out of the wall shape', () => {
    // At x = 1 the gable is 3 m tall; a window from 2.5 m to 3.5 m sticks out of it.
    const win = gableWindow(1, 2, 2.5);
    expect(messages(validate(win, [gable, win]).issues))
      .toContain('Gable window (BuildingElementTransparent): Opening is not inside the shape of wall "Gable wall". Move the opening, or change its size to fit the wall.');
  });

  it('accepts an opening inside the wall shape', () => {
    // Under the ridge the gable is 4–5 m tall.
    const win = gableWindow(2.5, 3.5, 2.5);
    expect(messages(validate(win, [gable, win]).issues).some((m) => m.includes('not inside the shape'))).toBe(false);
  });
});

describe('a wall edge fitted to a roof', () => {
  const roof = (pitch: number) => ({
    id: 'roof',
    name: 'Roof',
    zoneId: 'z',
    type: 'BuildingElementOpaque',
    pitch,
    base_height: 2,
    width: 0,
    height: 0,
    area: 0,
    parent_element: null,
    coordinates: [{ x: 0, y: -1, z: 0 }, { x: 6, y: -1, z: 0 }, { x: 6, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }],
  }) as BuildingElementOpaque;

  const onRoofWall = (pitch: number) => {
    const plain = { ...gable, extra_json: undefined };
    const top = [{ t: 0, h: 5 }, { t: 1, h: 5 }];
    const bottom = deriveWallEdgeFromRoofs(plain, [plain, roof(pitch)], floors, 0, 'bottom', top)!.profile;
    return {
      ...plain,
      extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: top, bottom_profile: bottom, bottom_mode: 'roof' } },
    } as BuildingElementOpaque;
  };

  it('is fitted again to a roof that changed, with its area: the save writes that fit', () => {
    const onRoof = onRoofWall(30);
    expect(refitRoofWallEdges(onRoof, [onRoof, roof(30)], floors, 0)).toBeNull();
    const refit = refitRoofWallEdges(onRoof, [onRoof, roof(35)], floors, 0)!;
    expect(refit.edges).toEqual(['bottom']);
    expect(readProfiledLineFace(refit.element.extra_json)!.bottom_profile)
      .toEqual(deriveWallEdgeFromRoofs(onRoof, [onRoof, roof(35)], floors, 0, 'bottom', [{ t: 0, h: 5 }, { t: 1, h: 5 }])!.profile);
    expect((refit.element as { area?: number }).area).toBe(roundToTwoDecimals(getElementGrossArea(refit.element)));
    expect((refit.element as { area?: number }).area).not.toBe(roundToTwoDecimals(getElementGrossArea(onRoof)));
    expect(messages(validate(onRoof, [onRoof, roof(35)]).issues).some((m) => m.includes('No roof'))).toBe(false);
  });

  it('stops the run when no roof covers it, until its edge is set to Flat', () => {
    const onRoof = onRoofWall(30);
    expect(messages(validate(onRoof, [onRoof]).issues))
      .toContain('Gable wall (BuildingElementOpaque): No roof is under this wall now. Set its bottom to Flat or Custom.');
    const flat = { ...onRoof, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 5 }, { t: 1, h: 5 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } } as BuildingElementOpaque;
    expect(messages(validate(flat, [flat]).issues).some((m) => m.includes('No roof'))).toBe(false);
    // Under roof, with the roof gone: the top.
    const underRoof = { ...gable, extra_json: { geometry_face: { ...gable.extra_json!.geometry_face as object, top_mode: 'roof' } } } as BuildingElementOpaque;
    expect(messages(validate(underRoof, [underRoof]).issues))
      .toContain('Gable wall (BuildingElementOpaque): No roof is over this wall now. Set its top to Flat or Custom.');
    expect(messages(validate(gable, [gable]).issues).some((m) => m.includes('No roof'))).toBe(false);
  });
});

// Drawing errors: an opening off its host wall, and a roof past the walls.
const text = (items: Array<{ message: string }>) => items.map((i) => i.message).join('\n');
const wall = (id: string, a: [number, number], b: [number, number]) => ({
  id, name: id, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, width: 5, height: 2.5, base_height: 0,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
}) as unknown as Element;
const boxWalls = [wall('w1', [0, 0], [5, 0]), wall('w2', [5, 0], [5, 4]), wall('w3', [5, 4], [0, 4]), wall('w4', [0, 4], [0, 0])];
const offWindow = (y: number) => ({
  id: 'win', name: 'win', zoneId: 'z', type: 'BuildingElementTransparent', pitch: 90, width: 1, height: 1, base_height: 1,
  frame_area_fraction: 0.25, parent_element: 'w1',
  coordinates: [{ x: 1, y, z: 0 }, { x: 2, y, z: 0 }],
}) as unknown as Element;
const roof = (over: number) => ({
  id: 'roof', name: 'roof', zoneId: 'z', type: 'BuildingElementOpaque', pitch: 30, width: 5, height: 4, base_height: 2.5,
  coordinates: [{ x: -over, y: 0, z: 2.5 }, { x: 5, y: 0, z: 2.5 }, { x: 5, y: 4, z: 2.5 }, { x: -over, y: 4, z: 2.5 }],
}) as unknown as Element;

describe('drawing errors', () => {
  // HEM takes the opening's whole area off its wall, so one past the wall end stops the run on every target.
  const onWallFix = "Move or narrow 'win' to fit on 'w1', or make the wall longer.";
  const party = (element: Element) => ({ ...element, type: 'BuildingElementPartyWall' }) as Element;
  it('stops the run on an opening off its wall or past its end, on every target, and says how to fix it', () => {
    const past = { ...offWindow(0), coordinates: [{ x: 4.5, y: 0, z: 0 }, { x: 5.5, y: 0, z: 0 }] } as Element;
    for (const opening of [offWindow(0.5), past]) {
      const result = validate(opening, [...boxWalls, opening]);
      expect(text(result.issues)).toContain(onWallFix);
      expect(text(result.warnings)).not.toContain('sits on');
      // A door in a party wall gets the same issue.
      const door = { ...opening, type: 'BuildingElementOpaque', is_external_door: true } as unknown as Element;
      const walls = [party(boxWalls[0]!), ...boxWalls.slice(1)];
      expect(text(validate(door, [...walls, door]).issues)).toContain(onWallFix);
    }
    const on = offWindow(0);
    expect(text(validate(on, [...boxWalls, on]).issues)).not.toContain('sits on');
  });

  it('stops the run on a roof drawn past the walls: the overhang would count as roof area', () => {
    const past = roof(0.5);
    const flush = roof(0);
    // The saved roof area is its drawn area (planarPolygonArea), the overhang included.
    expect(getElementGrossArea(past)).toBeGreaterThan(getElementGrossArea(flush));
    expect(text(validate(past, [...boxWalls, past]).issues)).toContain('Draw the roof to the walls');
    expect(text(validate(flush, [...boxWalls, flush]).issues)).not.toContain('Draw the roof to the walls');
    // A fitted roof part's slope is fitted again (Refit, from its anchor's values), not drawn.
    const tag = { kind: 'roof', bundle_id: 'roof-0-1', role: 'slope:w1', shape: 'gable' };
    const part = { ...past, extra_json: { hemie_bundle: { ...tag, parameters: { level: 0, at: { x: 2.5, y: 2 } } } } } as Element;
    const found = validate(part, [...boxWalls, part]).issues.find((issue) => issue.message.includes('The roof extends past the walls. Refit the roof to its walls'));
    expect(found?.fix).toBe('refit');
  });
});
