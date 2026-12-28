// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { proposeFacadeOpeningThermalBridges } from '../../geometry/thermalBridge/proposeFacadeOpenings';
import { createGeometryStore } from '../../stores/geometryStore';
import { getOpaqueOpeningArea } from '../elementArea';
import { placeQuickAddOpening, quickAddChips, quickAddKinds, quickAddOpening, quickAddRefusal, quickAddSize, wallOpeningSpans } from '../wallQuickAdd';

const flatWall = (lengthM: number, height = 2.4) => ({ coordinates: [{ x: 0, y: 0, z: 0 }, { x: lengthM, y: 0, z: 0 }], height, base_height: 0 });
const place = (over: Partial<Parameters<typeof placeQuickAddOpening>[0]>) => placeQuickAddOpening({
  wall: flatWall(7), spans: [], width: 1, height: 1.2, sill: 0.9, cursorM: 0, snapTolM: 0.2, ...over,
});

describe('placeQuickAddOpening', () => {
  it('snaps to the wall centre', () => {
    expect(place({ wall: flatWall(6), width: 1.2, cursorM: 2.9 })).toMatchObject({ ok: true, startM: 2.4, endM: 3.6, snap: 'centre' });
  });

  it('follows the cursor between snaps, and stops at the wall ends', () => {
    expect(place({ cursorM: 1.5 })).toMatchObject({ ok: true, startM: 1, endM: 2, snap: null });
    expect(place({ cursorM: 0.1 })).toMatchObject({ ok: true, startM: 0, endM: 1, snap: null });
  });

  it('snaps to equal gaps between its neighbours', () => {
    expect(place({ spans: [[1, 2], [4, 5]], cursorM: 3.05 })).toMatchObject({ ok: true, startM: 2.5, endM: 3.5, snap: 'equal' });
  });

  it('snaps to a clear gap the wall already keeps', () => {
    // The first opening stands 1 m from the start: the new one snaps 1 m from the far end.
    expect(place({ spans: [[1, 2]], cursorM: 5.45 })).toMatchObject({ ok: true, startM: 5, endM: 6, snap: 'clear', clearM: 1 });
  });

  it('never sits on an opening: it takes the nearest free gap', () => {
    expect(place({ spans: [[1, 4]], cursorM: 3.5 })).toMatchObject({ ok: true, startM: 4, endM: 5 });
  });

  it('refuses, never shrinks, an opening wider than the gap', () => {
    expect(place({ spans: [[1, 2], [2.5, 7]], cursorM: 2.2 })).toEqual({ ok: false, reason: 'Too wide: 1.00 m in a 0.50 m gap' });
    expect(place({ wall: flatWall(0.8), cursorM: 0.4 })).toEqual({ ok: false, reason: 'Too wide: 1.00 m on a 0.80 m wall' });
  });

  it('refuses an opening taller than the wall', () => {
    expect(place({ sill: 1.5, cursorM: 3.5 })).toEqual({ ok: false, reason: 'Too tall: sill and height reach 2.70 m, the wall is 2.40 m here' });
  });

  it('on a gable, fits under the apex and is refused at the eaves', () => {
    const gable = {
      ...flatWall(6),
      extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.4 }, { t: 0.5, h: 5 }, { t: 1, h: 2.4 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } },
    };
    expect(place({ wall: gable, sill: 2.6, height: 1, cursorM: 3 })).toMatchObject({ ok: true, snap: 'centre' });
    expect(place({ wall: gable, sill: 2.6, height: 1, cursorM: 0.6 })).toMatchObject({ ok: false });
  });

  it('is refused where the top of the face dips between its checked points', () => {
    // A valley 0.75 m along: the ends and the middle of the opening at 0.4..1.6 clear 2.4 m, the valley does not.
    const valley = { ...flatWall(6), extra_json: { geometry_face: { kind: 'profiled-line-face',
      top_profile: [{ t: 0, h: 3 }, { t: 0.1, h: 3 }, { t: 0.125, h: 2 }, { t: 0.15, h: 3 }, { t: 1, h: 3 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } };
    expect(place({ wall: valley, width: 1.2, sill: 0.9, height: 1.5, cursorM: 1 })).toEqual({ ok: false, reason: 'Too tall: the wall is lower than 2.40 m here' });
  });

  it('is refused where the face starts above its sill (a raised foot)', () => {
    const raised = { ...flatWall(6), extra_json: { geometry_face: { kind: 'profiled-line-face',
      top_profile: [{ t: 0, h: 3 }, { t: 1, h: 3 }], bottom_profile: [{ t: 0, h: 0 }, { t: 0.5, h: 0 }, { t: 0.6, h: 1.2 }, { t: 1, h: 1.2 }] } } };
    expect(place({ wall: raised, sill: 0.9, cursorM: 5 })).toEqual({ ok: false, reason: 'Below the wall: it starts above the 0.90 m sill here' });
    expect(place({ wall: raised, sill: 0.9, cursorM: 1.5 })).toMatchObject({ ok: true });
  });
});

const csv = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,57.6,24,2.4,FALSE

Ground Elements,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Zone 1,BuildingElementGround,24,0,0,20,Slab_no_edge_insulation,,0.3,,"0,0,0|6,0,0|6,4,0|0,4,0",

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Zone 1,BuildingElementOpaque,14.4,90,6,2.4,180,0,FALSE,FALSE,,"0,0,0|6,0,0",
Wall (N),Zone 1,BuildingElementOpaque,14.4,90,6,2.4,0,0,FALSE,FALSE,,"6,4,0|0,4,0",
Front Door,Zone 1,BuildingElementOpaque,2.1,90,1,2.1,0,0,FALSE,TRUE,Wall (N),"5,4,0|4,4,0","{""u_value"":1.4,""is_front_door"":true}"

Window Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Window,Zone 1,BuildingElementTransparent,1.5,90,1.5,1,0,1.1,Wall (N),0.2,,,,"3,4,0|1.5,4,0","{""glazing_type"":""triple""}"
`;

const open = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csv);
  const byName = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
  return { store, byName };
};

describe('quickAddOpening', () => {
  it('places a window like the last one, its width too, centred, as one undo step', () => {
    const { store, byName } = open();
    store.getState().saveToHistory('loaded');
    const wall = byName('Wall (S)');
    expect(quickAddKinds(wall, Object.values(store.getState().elementsById), true)).toEqual(['window', 'door']);
    const size = quickAddSize('window', byName('Window'), store.getState());
    expect(size).toMatchObject({ width: 1.5, height: 1, sill: 1.1 });
    const placement = placeQuickAddOpening({ wall, spans: wallOpeningSpans(wall, Object.values(store.getState().elementsById)), width: size.width, height: size.height, sill: size.sill, cursorM: 3.02, snapTolM: 0.1 });
    expect(placement).toMatchObject({ ok: true, startM: 2.25, endM: 3.75, snap: 'centre' });
    if (!placement.ok) return;
    const historyBefore = store.getState().historyIndex;
    const id = quickAddOpening(store, wall, 'window', size, placement);
    const added = store.getState().elementsById[id] as Element & Record<string, unknown>;
    expect(added).toMatchObject({
      type: 'BuildingElementTransparent', parent_element: 'Wall (S)', height: 1, base_height: 1.1, frame_area_fraction: 0.2, isPlaceholder: false,
      coordinates: [{ x: 2.25, y: 0, z: 0 }, { x: 3.75, y: 0, z: 0 }],
    });
    expect(added.extra_json).toMatchObject({ glazing_type: 'triple' });
    expect(added.width).toBeCloseTo(1.5);
    expect(store.getState().historyIndex).toBe(historyBefore + 1);
    store.getState().undo();
    expect(store.getState().elementsById[id]).toBeUndefined();
  });

  it('with no earlier window, takes 1.2 m by 1.2 m on a 0.9 m sill', () => {
    const { store } = open();
    expect(quickAddSize('window', undefined, store.getState())).toEqual({ width: 1.2, height: 1.2, sill: 0.9, carry: null });
  });

  it('a door carries from the last door, never as a second front door', () => {
    const { store, byName } = open();
    const wall = byName('Wall (S)');
    const size = quickAddSize('door', byName('Front Door'), store.getState());
    expect(size).toMatchObject({ width: 1, height: 2.1, sill: 0 });
    const id = quickAddOpening(store, wall, 'door', size, { startM: 0.5, endM: 1.5 });
    const door = store.getState().elementsById[id]!;
    expect(door).toMatchObject({ type: 'BuildingElementOpaque', is_external_door: true, parent_element: 'Wall (S)', height: 2.1 });
    expect(door.extra_json).toMatchObject({ u_value: 1.4 });
    expect(door.extra_json).not.toHaveProperty('is_front_door');
  });

  it('nets the wall and gives thermal-bridge lengths as a drawn window does', () => {
    const { store, byName } = open();
    const wall = byName('Wall (S)') as BuildingElementOpaque;
    const size = quickAddSize('window', undefined, store.getState());
    const id = quickAddOpening(store, wall, 'window', size, { startM: 2.4, endM: 3.6 });
    const state = store.getState();
    expect(getOpaqueOpeningArea(state.elementsById[wall.id] as BuildingElementOpaque, state.elementsById, state.floors, 0)).toBeCloseTo(1.44);
    const lengths = Object.fromEntries(proposeFacadeOpeningThermalBridges(Object.values(state.elementsById), state.floors)
      .filter((proposal) => proposal.openingId === id)
      .map((proposal) => [proposal.edgeRole, Number(proposal.suggestedLengthM.toFixed(3))]));
    expect(lengths).toEqual({ lintel: 1.2, sill: 1.2, jamb_first: 1.2, jamb_second: 1.2 });
  });
});

describe('quickAddKinds on a party or corridor wall', () => {
  const wall = (type: string) => ({ id: type, name: type, zoneId: 'z', type, pitch: 90, ...flatWall(4) }) as unknown as Element;
  // HEMIE takes a window in a party wall (`window.py` `_party_window_building_element`); HEM:FHS's window is to outside air.
  it('offers a window in a party wall on an existing building only, and a door on every target', () => {
    const party = wall('BuildingElementPartyWall');
    expect(quickAddKinds(party, [party], true)).toEqual(['window', 'door']);
    expect(quickAddKinds(party, [party], false)).toEqual(['door']);
    const internal = wall('BuildingElementAdjacentConditionedSpace');
    expect(quickAddKinds(internal, [internal], false)).toEqual([]);
  });

  // HEMIE's sheltered wall takes windows (a window to a garage); HEM:FHS's window is to outside air.
  it('offers a window in a wall to an unheated space on an existing building only', () => {
    const unheated = wall('BuildingElementAdjacentUnconditionedSpace_Simple');
    expect(quickAddKinds(unheated, [unheated], true)).toEqual(['window', 'door']);
    expect(quickAddKinds(unheated, [unheated], false)).toEqual(['door']);
  });
});

describe('quick-add on a wall with no base height', () => {
  const { base_height: _base, ...footless } = { id: 'w', name: 'W', zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, ...flatWall(4) };
  const wall = footless as unknown as Element;
  const model = (element: Element) => ({ elementsById: { [element.id]: element }, floors: [{ id: 'f0', name: '0', zIndex: 0, height: 0, isRoofSpace: false }] });

  it('offers its openings, refused with the fix: an opening has no foot to stand on', () => {
    expect(quickAddKinds(wall, [], false)).toEqual(['window', 'door']);
    expect(quickAddRefusal(wall, model(wall))).toBe("Enter the wall's base height.");
    expect(quickAddRefusal({ ...wall, base_height: 0 } as Element, model(wall))).toBeNull();
    // A party or unheated wall keeps its base as `_base_height` once edited or opened from a file.
    expect(quickAddRefusal({ ...wall, type: 'BuildingElementPartyWall', _base_height: 2.6 } as unknown as Element, model(wall))).toBeNull();
  });

  // A party or corridor wall as drawn: no base of its own, which its form shows from the floor.
  it('stands an opening on the floor of the storey where a party or corridor wall states no base', () => {
    for (const type of ['BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'] as const) {
      const lowest = { ...wall, type } as unknown as Element;
      expect(quickAddRefusal(lowest, model(lowest))).toBeNull();
      const { store } = open();
      const id = store.getState().createPlaceholderElement(store.getState().zones[0]!.id, type);
      store.getState().updateElement(id, { name: 'Corridor', pitch: 90, height: 2.4, coordinates: [{ x: 20, y: 0, z: 0 }, { x: 28, y: 0, z: 0 }] } as Partial<Element>, true);
      const drawn = store.getState().elementsById[id]!;
      expect(drawn).not.toHaveProperty('_base_height');
      const door = quickAddOpening(store, drawn, 'door', { width: 0.9, height: 2, sill: 0, carry: null }, { startM: 1, endM: 1.9 });
      expect(store.getState().elementsById[door]).toMatchObject({ base_height: 0, parent_element: 'Corridor' });
    }
  });

  it('shows its chips off, each with the reason', () => {
    const chips = quickAddChips(['window', 'door'], 100, 400, quickAddRefusal(wall, model(wall)));
    expect(chips.map((chip) => chip.refusal)).toEqual(["Enter the wall's base height.", "Enter the wall's base height."]);
    expect(quickAddChips(['window'], 100, 400, null)[0]!.refusal).toBeNull();
  });
});

describe('quickAddKinds on a part wall', () => {
  const partWall = (kind: 'bay' | 'conservatory', name: string) => ({
    id: name, name, zoneId: 'z', type: 'BuildingElementOpaque', pitch: 90, ...flatWall(2),
    extra_json: { hemie_bundle: { kind, bundle_id: `${kind}-1`, role: 'front-wall', host_wall: 'W' } },
  }) as unknown as Element;
  const window = (host: string) => ({ id: `${host} window`, name: `${host} window`, zoneId: 'z', type: 'BuildingElementTransparent', parent_element: host, ...flatWall(1) }) as unknown as Element;

  it('offers on an existing building only the openings the wall can take', () => {
    const bay = partWall('bay', 'Bay S');
    const conservatory = partWall('conservatory', 'C N');
    expect(quickAddKinds(bay, [bay], true)).toEqual(['window']);
    expect(quickAddKinds(bay, [bay, window('Bay S')], true)).toEqual([]);
    expect(quickAddKinds(conservatory, [conservatory], true)).toEqual([]);
    // Off the existing building each part wall takes both.
    expect(quickAddKinds(bay, [bay, window('Bay S')], false)).toEqual(['window', 'door']);
  });
});

describe('quickAddChips', () => {
  it('reads "+ Window" and "+ Door" when the label with them fits along the wall on screen', () => {
    const chips = quickAddChips(['window', 'door'], 100, 400, null);
    expect(chips.map((chip) => chip.text)).toEqual(['+ Window', '+ Door']);
    expect(chips.every((chip) => !chip.compact)).toBe(true);
    // Each starts a spacing after the one before, as the label's metric pills do.
    expect(chips[1]!.offset).toBe(chips[0]!.offset + chips[0]!.width + 2);
  });

  it('turns compact on a short wall, titled with what it adds and its key', () => {
    const chips = quickAddChips(['window', 'door'], 100, 120, null);
    expect(chips.every((chip) => chip.compact)).toBe(true);
    expect(chips.map((chip) => chip.title)).toEqual(['Add a window (W)', 'Add a door (D)']);
  });
});
