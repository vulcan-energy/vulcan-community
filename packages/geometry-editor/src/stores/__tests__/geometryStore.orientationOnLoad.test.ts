// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import type { Element } from '../../geometry/types';
import { buildHostedLinearParentPatch, hostFacing } from '../../lib/parentOrientation';
import vectors from '../../geometry/__fixtures__/drawn_bearings.json';
import { applyCompassOrientationToLineCoords } from '../../lib/openingSegmentOutward';

/** What each element faces, as every reader takes it: a hosted one its host's. */
const facing = (store: ReturnType<typeof createGeometryStore>, element: Element) =>
  hostFacing(element, store.getState().elementsById, store.getState().globalOrientationOffset);

// A blank orientation360 cell on an element whose bearing the editor derives from its coordinates
// loads with the bearing that drawing the element gives, and so does one that disagrees with it.
const csv = (offset: number) => `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,${offset},,,,,,,,,,,,,
VulcanCsvVersion,3,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"0,0,0|8,0,0",
Back wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"8,8,0|0,8,0",
Side wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,123,0,,FALSE,,"8,0,0|8,8,0",
Entry door,Dwelling,BuildingElementOpaque,2,90,1,2,,0,,TRUE,Front wall,"0.5,0,0|1.5,0,0",
Tiny wall,Dwelling,BuildingElementOpaque,0,90,0,2.8,,0,,FALSE,,"4,4,0|4,4,0",
Tiny door,Dwelling,BuildingElementOpaque,2,90,1,2,,0,,TRUE,Tiny wall,"3.5,4,0|4.5,4,0",
Gable,Dwelling,BuildingElementOpaque,11.2,90,4,4,180,0,,FALSE,,"10,0,0|14,0,0|14,0,2.8|12,0,4|10,0,2.8",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
North window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,,0.8,Back wall,0.25,1.2,1.4,0.5,"1.5,8,0|2.5,8,0",
Gable window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,,0.8,Gable,0.25,1.2,1.4,0.5,"11.5,0,0|12.5,0,0",
`;

let lastWarnings: string[] = [];
const orientationByName = (offset: number) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  lastWarnings = store.getState().loadFromCSV(csv(offset)).warnings;
  return Object.fromEntries(
    Object.values(store.getState().elementsById).map((e) => [e.name, facing(store, e).orientation360]),
  );
};

// Placing the wall's points in the editor derives its bearing.
const placedWallOrientation = (offset: number, coordinates: Element['coordinates']) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().setGlobalOrientationOffset(offset, { recompute: false });
  store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
  const [id] = store.getState().addElements([{
    type: 'BuildingElementOpaque', name: 'Placed', zoneId: store.getState().zones[0]!.id,
    area: 2.8, pitch: 90, width: 1, height: 2.8, base_height: 0,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
  }] as never);
  store.getState().updateElement(id!, { coordinates });
  const orientation = (store.getState().elementsById[id!] as { orientation360?: number }).orientation360;
  expect(orientation).toBeTypeOf('number');
  return orientation;
};

describe('drawn bearing vectors (shared with the converter)', () => {
  // A blank cell takes the drawn bearing; a segment too short to give one keeps its stated 77.
  it.each(vectors.cases as Array<{ a: number[]; b: number[]; offset: number; drawn: number | null; stated?: number; faces?: number }>)('%o', ({ a, b, offset, drawn, stated, faces }) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(`Metadata,,
GlobalOrientationOffset,${offset},
VulcanCsvVersion,4,

Zone,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall,Dwelling,BuildingElementOpaque,2.8,90,1,2.8,${stated ?? (drawn === null ? 77 : '')},0,,FALSE,,"${a[0]},${a[1]},0|${b[0]},${b[1]},0",
`);
    const wall = Object.values(store.getState().elementsById)[0] as { orientation360?: number };
    expect(wall.orientation360).toBe(faces ?? drawn ?? 77);
  });
});

describe('blank orientation360 on load', () => {
  it.each([0, 30])('derives two-point walls as placing them does (offset %i), a stated value too', (offset) => {
    const loaded = orientationByName(offset);
    expect(loaded['Front wall']).toBe(placedWallOrientation(offset, [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }]));
    expect(loaded['Back wall']).toBe(placedWallOrientation(offset, [{ x: 8, y: 8, z: 0 }, { x: 0, y: 8, z: 0 }]));
    expect(loaded['Front wall']).toBe((180 - offset + 360) % 360);
    // Typing a wall's bearing turns its points; the overheating run reads the drawing.
    expect(loaded['Side wall']).toBe(placedWallOrientation(offset, [{ x: 8, y: 0, z: 0 }, { x: 8, y: 8, z: 0 }]));
  });

  it('gives hosted openings their host wall bearing, as hosting them does', () => {
    const loaded = orientationByName(30);
    expect(loaded['Back wall']).toBe(330);
    expect(loaded['Entry door']).toBe(loaded['Front wall']);
    // The window's own coordinates run against the host; hosting takes the host bearing.
    expect(loaded['North window']).toBe(loaded['Back wall']);
    // A line window on a polygon (gable) wall takes the wall's stated bearing.
    expect(loaded['Gable window']).toBe(180);
  });

  it('leaves a bearing blank when the host line has no direction', () => {
    const loaded = orientationByName(30);
    expect(loaded['Tiny wall']).toBeUndefined();
    expect(loaded['Tiny door']).toBeUndefined();
    expect(lastWarnings.join()).not.toMatch(/Tiny (door|wall) orientation360/);
    const tinyWall = { type: 'BuildingElementOpaque', coordinates: [{ x: 4, y: 4, z: 0 }, { x: 4, y: 4, z: 0 }] } as Element;
    const door = { type: 'BuildingElementOpaque', is_external_door: true, coordinates: [{ x: 3.5, y: 4, z: 0 }, { x: 4.5, y: 4, z: 0 }] } as Element;
    expect(buildHostedLinearParentPatch(door, tinyWall, 'Tiny wall', null)).not.toHaveProperty('orientation360');
  });
});

// A model saved before a compass turn derived hosted bearings from their host carries the wrong
// value: a window whose points run against its wall saved facing out of the house's back, a
// roof-mounted array on its first edge's bearing. Opening it corrects them, and says so.
const savedBeforeTheFix = (window: number, pv: number, version = 4, sideWindow = 60, sideWall = 60) => `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,30,,,,,,,,,,,,,
VulcanCsvVersion,${version},,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,150,0,,FALSE,,"0,0,0|8,0,0",
Back wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,330,0,,FALSE,,"8,8,0|0,8,0",
Side wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,${sideWall},0,,FALSE,,"8,0,0|8,8,0",
Roof S,Dwelling,BuildingElementOpaque,40,40,8,5.2,150,2.8,TRUE,FALSE,,"0,0,1|8,0,1|8,4,1|0,4,1",
Flat roof,Dwelling,BuildingElementOpaque,16,0,4,4,0,2.8,FALSE,FALSE,,"10,0,1|14,0,1|14,4,1|10,4,1",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
North window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,${window},0.8,Back wall,0.25,1.2,1.4,0.5,"1.5,8,0|2.5,8,0",
Side window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,${sideWindow},0.8,Side wall,0.25,1.2,1.4,0.5,"8,2,0|8,3,0",

Ventilation Systems,,,,,,,,,,,,
Name,Type,length,duct_type,parent_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
Free vent,Vents,,,,1.5,30,77,90,,"4,4,0",

On-Site Generation,,,,,,,,,
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV drawn upslope,OnSiteGeneration,PhotovoltaicSystem,40,${pv},3,2,"1,0.5,1|1,3.5,1|3,3.5,1|3,0.5,1","{""EnergySupply"":""mains elec""}"
PV on flat roof,OnSiteGeneration,PhotovoltaicSystem,30,60,3,2,"11,0.5,1|11,3.5,1|13,3.5,1|13,0.5,1","{""EnergySupply"":""mains elec""}"
`;

const open = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  const bearings = Object.fromEntries(
    Object.values(store.getState().elementsById).map((e) => [e.name, facing(store, e).orientation360]),
  );
  return { bearings, notices: notices.join('\n'), csv: store.getState().generateCSV() };
};

describe('stored hosted bearings on open', () => {
  it('turns a window saved facing against its wall to face out of it, and says so', () => {
    // The window's points run +x on a wall running -x: it was saved at 180 - 30 = 150.
    const { bearings, notices, csv } = open(savedBeforeTheFix(150, 150));
    expect(bearings['North window']).toBe(330);
    expect(csv).toMatch(/\nNorth window,Dwelling,BuildingElementTransparent,1\.2,90,1,1\.2,330,/);
    expect(notices).toContain("North window orientation changed from 150° to 330°, because it takes its wall's direction");
  });

  it('gives a window saved with its own pitch its wall\'s, and says so; a blank pitch is not listed', () => {
    const csv = savedBeforeTheFix(330, 150).replace('North window,Dwelling,BuildingElementTransparent,1.2,90,', 'North window,Dwelling,BuildingElementTransparent,1.2,85,')
      .replace('Side window,Dwelling,BuildingElementTransparent,1.2,90,', 'Side window,Dwelling,BuildingElementTransparent,1.2,,');
    const { notices } = open(csv);
    expect(notices).toContain("North window pitch changed from 85° to 90°, because it takes its wall's pitch");
    expect(notices).not.toMatch(/Side window pitch/);
  });

  it('turns a wall stated against its drawing to the drawn bearing, its window with it, and says so', () => {
    // Side wall states 123 on a drawing that gives 60 (the tester's SW/SE flat): editor, HEM and the
    // overheating run would disagree. The wall and its window face 60.
    const { bearings, notices } = open(savedBeforeTheFix(330, 150, 4, 300, 123));
    expect(bearings['Side wall']).toBe(60);
    expect(bearings['Side window']).toBe(60);
    expect(notices).toContain('Side wall orientation changed from 123° to 60°, because it takes the direction of its drawing');
    expect(notices).toContain("Side window orientation changed from 300° to 60°, because it takes its wall's direction");
  });

  it('turns a roof-mounted array saved on its first edge\'s bearing to its roof\'s', () => {
    // Drawn up the slope, its first edge gave 90 - 30 = 60; the roof faces 150.
    for (const version of [1, 4]) {
      const { bearings, notices } = open(savedBeforeTheFix(330, 60, version));
      expect(bearings['PV drawn upslope']).toBe(150);
      expect(notices).toContain("PV drawn upslope orientation changed from 60° to 150°, because it takes its roof's direction");
      // On a flat roof the roof's bearing says nothing about the panel's: in a file without override
      // markers a typed 60 stays, though it is also the bearing of the array's first edge.
      if (version === 1) expect(bearings['PV on flat roof']).toBe(60);
    }
  });

  it('opens a correct model unchanged, with no notice, and leaves stated bearings with no drawing alone', () => {
    // A file without override markers, so the flat-roof array's typed bearing is read as typed.
    const { bearings, notices } = open(savedBeforeTheFix(330, 150, 1));
    expect(bearings['North window']).toBe(330);
    expect(bearings['PV drawn upslope']).toBe(150);
    expect(bearings['Side wall']).toBe(60);
    expect(bearings['Side window']).toBe(60);
    expect(bearings['Free vent']).toBe(77);
    expect(notices).not.toMatch(/orientation changed/);
  });

  it('opens a model an older editor saved in whole degrees, off its drawing by under 0.5°, with no orientation line', () => {
    // A north offset of 30.3° turns every drawn bearing 0.3° off the whole degree the older editor saved
    // (walls, a sloped roof, the array on it). The editor now keeps decimals; the saved values stand.
    // A file without override markers, as above, so the flat-roof array's typed bearing stays.
    const { bearings, notices } = open(savedBeforeTheFix(330, 150, 1).replace('GlobalOrientationOffset,30,', 'GlobalOrientationOffset,30.3,'));
    expect(notices).not.toMatch(/orientation/);
    expect(bearings['Front wall']).toBe(150);
    expect(bearings['PV drawn upslope']).toBe(150);
  });
});

describe('a hosted opening in the session', () => {
  it("takes its wall's stated bearing when the form picks the wall, and a fan on it follows", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setGlobalOrientationOffset(0, { recompute: false });
    store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
    const zoneId = store.getState().zones[0]!.id;
    // Drawn, the wall faces 0; it states 123. The window's own points run against it.
    const [wallId, windowId, fanId] = store.getState().addElements([
      {
        type: 'BuildingElementOpaque', name: 'Back wall', zoneId, area: 22.4, pitch: 90, width: 8, height: 2.8,
        base_height: 0, orientation360: 123, coordinates: [{ x: 8, y: 8, z: 0 }, { x: 0, y: 8, z: 0 }],
      },
      {
        type: 'BuildingElementTransparent', name: 'Window', zoneId, area: 1.2, pitch: 90, width: 1, height: 1.2,
        base_height: 0.8, frame_area_fraction: 0.25, parent_element: null,
        coordinates: [{ x: 1.5, y: 7.8, z: 0 }, { x: 2.5, y: 7.8, z: 0 }],
      },
      {
        type: 'MechanicalVentilation', name: 'Fan', vent_type: 'Intermittent MEV', parent_element: null,
        coordinates: [{ x: 2, y: 8, z: 1.4 }],
        extra_json: { EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 30, mid_height_air_flow_path: 1.4 },
      },
    ] as never);
    const state = () => store.getState();
    const bearing = (id: string) => facing(store, state().elementsById[id]!).orientation360;
    expect(bearing(wallId!)).toBe(123);

    // The element form's host choice (ElementCreator.applyHostedParentElement).
    state().updateElement(
      windowId!,
      buildHostedLinearParentPatch(state().elementsById[windowId!], state().elementsById[wallId!], 'Back wall', null),
    );
    expect(bearing(windowId!)).toBe(123);

    state().updateElement(fanId!, { parent_element: 'Window' } as never);
    expect(bearing(fanId!)).toBe(123);

    // Turned into MVHR it loses its host and keeps the facing it showed, and its height.
    state().updateElement(fanId!, { vent_type: 'MVHR' } as never);
    expect(state().elementsById[fanId!]).toMatchObject({ parent_element: null });
    expect((state().elementsById[fanId!]!.extra_json as { position_exhaust?: unknown }).position_exhaust)
      .toEqual({ mid_height_air_flow_path: 1.4, orientation360: 123, pitch: 90 });
  });

  // A house wall facing 0, a bay front built on it facing 0, a window in the bay front and a fan on it.
  const bay = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setGlobalOrientationOffset(0, { recompute: false });
    store.getState().addZone({ name: 'Dwelling', floorArea: 64, height: 2.8, volume: 179.2 });
    const zoneId = store.getState().zones[0]!.id;
    const wall = (name: string, parent: string | null, from: [number, number], to: [number, number]) => ({
      type: 'BuildingElementOpaque', name, zoneId, area: 5.6, pitch: 90, width: 2, height: 2.8, base_height: 0,
      orientation360: 0, parent_element: parent, coordinates: [{ x: from[0], y: from[1], z: 0 }, { x: to[0], y: to[1], z: 0 }],
    });
    const [wallId, frontId, windowId, fanId] = store.getState().addElements([
      wall('Back wall', null, [8, 8], [0, 8]),
      wall('Bay front', 'Back wall', [5, 9], [3, 9]),
      {
        type: 'BuildingElementTransparent', name: 'Bay window', zoneId, area: 1.2, pitch: 90, width: 1, height: 1.2,
        base_height: 0.8, frame_area_fraction: 0.25, orientation360: 0, parent_element: 'Bay front',
        coordinates: [{ x: 4.5, y: 9, z: 0 }, { x: 3.5, y: 9, z: 0 }],
      },
      {
        type: 'MechanicalVentilation', name: 'Fan', vent_type: 'Intermittent MEV', parent_element: 'Bay window',
        coordinates: [{ x: 4, y: 9, z: 1.4 }],
        extra_json: { EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 30, mid_height_air_flow_path: 1.4, orientation360: 0, pitch: 90 },
      },
    ] as never);
    const bearing = (id: string) => facing(store, store.getState().elementsById[id]!).orientation360;
    const fanBearing = () => bearing(fanId!);
    return { store, wallId: wallId!, frontId: frontId!, windowId: windowId!, fanId: fanId!, bearing, fanBearing };
  };

  it('a bay window turned with its bay front, window selected first, faces the front', () => {
    const { store, frontId, windowId, bearing } = bay();
    store.getState().rotateSelectedElements([windowId, frontId], 90);
    expect(bearing(frontId)).not.toBe(0);
    expect(bearing(windowId)).toBe(bearing(frontId));
  });

  it('a window on a wall whose vertex is dragged turns with the wall', () => {
    const { store, wallId, frontId, bearing } = bay();
    // The bay front is dragged to run diagonally; its house wall stays where it is.
    store.getState().commitVertexPositionUpdates([{ elementId: frontId, vertexIndex: 1, newPosition: { x: 3, y: 7, z: 0 } }]);
    expect(bearing(frontId)).not.toBe(0);
    const windowId = Object.values(store.getState().elementsById).find((e) => e.name === 'Bay window')!.id;
    expect(bearing(windowId)).toBe(bearing(frontId));
    expect(bearing(wallId)).toBe(0);
  });

  it('a fan on a window follows the window when both are turned', () => {
    const { store, frontId, windowId, fanId, bearing, fanBearing } = bay();
    store.getState().rotateSelectedElements([frontId, windowId, fanId], 90);
    expect(bearing(windowId)).not.toBe(0);
    expect(fanBearing()).toBe(bearing(windowId));
  });
});

// Short walls (a bay's return to the room corner) face as drawn: three walls run +x at 0.4, 0.2 and
// 0.1 m with the site turned 120.07°, so each faces 180 - 120.07 = 59.93 (NE).
const shortWalls = (shortBearing: string, shortName: string) => `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,120.07,,,,,,,,,,,,,
VulcanCsvVersion,4,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Zone 1,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (NE),Zone 1,BuildingElementOpaque,,90,0.4,,60,0,,FALSE,,"0,3,0|0.4,3,0",
Wall (NE) 1,Zone 1,BuildingElementOpaque,,90,0.2,,60,0,,FALSE,,"0,2,0|0.2,2,0",
${shortName},Zone 1,BuildingElementOpaque,,90,0.1,,${shortBearing},0,,FALSE,,"0,1,0|0.1,1,0",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Window (N),Zone 1,BuildingElementTransparent,0.06,90,0.06,1,${shortBearing},0.8,${shortName},0.25,1,1.3,0.03,"0.02,1,0|0.08,1,0",
`;

describe('a short wall', () => {
  it('takes the bearing of its drawing and the name that goes with it when drawn', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setGlobalOrientationOffset(120.07, { recompute: false });
    store.getState().addZone({ name: 'Zone 1', floorArea: 64, height: 2.8, volume: 179.2 });
    const [id] = store.getState().addElements([{
      type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, pitch: 90, height: 2.4, base_height: 0,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
    }] as never);
    store.getState().updateElement(id!, { coordinates: [{ x: 0, y: 1, z: 0 }, { x: 0.1, y: 1, z: 0 }] });
    const wall = store.getState().elementsById[id!] as { orientation360?: number; name: string };
    expect(wall.orientation360).toBe(59.93);
    expect(wall.name).toMatch(/\(NE\)/);
  });

  it('saved facing 0 by an older editor opens facing as drawn, its automatic name renamed, and the notice says so', () => {
    const { bearings, notices, csv } = open(shortWalls('0', 'Wall (N)'));
    expect(Object.values(bearings)).toEqual([60, 60, 59.93, 59.93]);
    expect(notices).toContain('Wall (N) orientation changed from 0° to 59.93°, because it takes the direction of its drawing');
    expect(notices).not.toMatch(/Wall \(NE\)( 1)? orientation/);
    expect(notices).toContain('Wall (N) name is now Wall (NE) 2, because its automatic name follows its type and place');
    expect(csv).not.toMatch(/\nWall \(N\),/);
    // A window's automatic name has no bearing ("Window 2"), so a typed "Window (N)" stays; it follows its wall.
    expect(notices).toContain("Window (N) orientation changed from 0° to 59.93°, because it takes its wall's direction");
    expect(csv).toMatch(/\nWindow \(N\),Zone 1,BuildingElementTransparent,[^\n]*,Wall \(NE\) 2,/);
    expect(csv).toMatch(/\nWall \(NE\) 2,Zone 1,BuildingElementOpaque,[^\n]*,0\.1,[^\n]*,59\.93,/);
    expect(csv).not.toMatch(/\nWall \(NE\) 2,[^\n]*_name_auto_sync/);
  });

  it('turned to any bearing, saves and opens again with no change, though the save keeps points to 1 mm', () => {
    for (let typed = 0; typed < 90; typed += 1) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setGlobalOrientationOffset(0, { recompute: false });
      store.getState().addZone({ name: 'Zone 1', floorArea: 64, height: 2.8, volume: 179.2 });
      const [id] = store.getState().addElements([{
        type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, pitch: 90, height: 2.4, base_height: 0,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
      }] as never);
      store.getState().updateElement(id!, { coordinates: [{ x: 0, y: 1, z: 0 }, { x: 0.05, y: 1, z: 0 }] });
      // As the form turns it (wallShared applyOrientationToGeometry): the points move off the 1 mm step.
      const turned = applyCompassOrientationToLineCoords(store.getState().elementsById[id!]!.coordinates as never, typed, 0)!;
      store.getState().updateElement(id!, { coordinates: turned });
      const stored = (store.getState().elementsById[id!] as { orientation360?: number }).orientation360;
      expect(Math.round(stored!)).toBe(typed);
      const { notices } = open(store.getState().generateCSV());
      expect(notices, `turned to ${typed}°`).not.toMatch(/orientation/);
    }
  });

  it('keeps a typed name that does not match its saved bearing', () => {
    const { csv } = open(shortWalls('0', 'Bay return'));
    expect(csv).toMatch(/\nBay return,Zone 1,BuildingElementOpaque,/);
  });
});
