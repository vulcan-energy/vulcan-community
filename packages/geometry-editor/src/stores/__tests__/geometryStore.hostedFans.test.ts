// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { isPointInPolygon2D } from '../../lib/pointInPolygon';

// A wall, a door and a window in it, a window in no wall, a south-facing roof sloping up to the
// north and a rooflight in it.
const csv = (fans: string) => `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
VulcanCsvVersion,4,,,,,,,,,,,,,
Ventilation_ventilation_zone_base_height,0,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Dwelling,BuildingElementOpaque,22.4,90,8,2.8,180,0,,FALSE,,"8,0,0|0,0,0",
Door,Dwelling,BuildingElementOpaque,2,90,1,2,,0,,TRUE,Wall (S),"6.5,0,0|7.5,0,0",
Roof S,Dwelling,BuildingElementOpaque,40,40,8,5.2,180,2.8,TRUE,FALSE,,"0,0,1|8,0,1|8,4,1|0,4,1",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
Window 2,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,,0.8,Wall (S),0.25,1.2,1.4,0.5,"3,0,0|2,0,0",
Window 3,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,90,0.8,,0.25,1.2,1.4,0.5,"9,1,0|9,2,0",
Sky,Dwelling,BuildingElementTransparent,1,40,1,1,180,3,Roof S,0.1,1,3,1,"4,1,1|5,1,1|5,2,1|4,2,1",

Ventilation Systems,,,,,,,,,,,,
Name,Type,length,duct_type,parent_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
${fans}
`;

const open = (fans: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv(fans));
  const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
  return { store, notices: notices.join('\n'), byName };
};

const ventRows = (saved: string) => Object.fromEntries(parseCsvSections(saved)
  .find((section) => section.name === 'Ventilation Systems')!.rows.map((row) => [row.data.Name, row.data]));

const FAN = (name: string, parent: string, point: string) =>
  `${name},MechanicalVentilation,,,${parent},1.5,,,,Intermittent MEV,"${point}","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":30}"`;

describe('MEV fans on hosts', () => {
  it('offers line walls and roofs as fan hosts, not windows or doors', () => {
    const { store } = open('');
    const names = store.getState().getAvailableParentElements('MechanicalVentilation', '').map((e) => e.name);
    expect(names.sort()).toEqual(['Roof S', 'Wall (S)']);
  });

  it('keeps two fans on one wall apart, put on it in the session or moved to it', () => {
    const { store, byName } = open('');
    const [a, b] = store.getState().addElements([
      { type: 'MechanicalVentilation', name: 'Fan A', vent_type: 'Intermittent MEV', parent_element: 'Wall (S)', coordinates: [{ x: 1, y: 0.3, z: 1.5 }] },
      { type: 'MechanicalVentilation', name: 'Fan B', vent_type: 'Intermittent MEV', parent_element: null, coordinates: [{ x: 6, y: -0.2, z: 1.5 }] },
    ] as never);
    store.getState().updateElement(b!, { parent_element: 'Wall (S)' } as never);
    expect(store.getState().elementsById[a!]!.coordinates).toEqual([{ x: 1, y: 0, z: 1.5 }]);
    expect(store.getState().elementsById[b!]!.coordinates).toEqual([{ x: 6, y: 0, z: 1.5 }]);
    // A fan with no point of its own goes to the wall's midpoint.
    const [c] = store.getState().addElements([{ type: 'MechanicalVentilation', name: 'Fan C', vent_type: 'Intermittent MEV', parent_element: 'Wall (S)' }] as never);
    expect(store.getState().elementsById[c!]!.coordinates).toMatchObject([{ x: 4, y: 0 }]);
    expect(byName('Fan A').parent_element).toBe('Wall (S)');
  });

  it('writes a roof fan at the roof height at its own point, which follows the slope', () => {
    const { store, notices } = open([FAN('Low fan', 'Roof S', '2,1,1'), FAN('High fan', 'Roof S', '2,3,1')].join('\n'));
    const rows = ventRows(store.getState().generateCSV());
    const low = Number(rows['Low fan']!.mid_height_air_flow_path);
    const high = Number(rows['High fan']!.mid_height_air_flow_path);
    // The eaves are at 2.8 m on the south edge (y 0); the roof rises tan 40° per metre north.
    expect(low).toBe(3.64); // 2.8 + 1 × tan 40°
    expect(high).toBe(5.32); // 2.8 + 3 × tan 40°
    expect(rows['Low fan']).toMatchObject({ orientation360: '180', pitch: '40' });
    expect(notices).toContain('Low fan air flow path height changed from 1.5 to 3.64, because it takes its height from its host');
  });

  it('gives a fan off its roof no height and names the fix', () => {
    const { store, byName } = open(FAN('Stray fan', 'Roof S', '2,5,1'));
    expect(ventRows(store.getState().generateCSV())['Stray fan']!.mid_height_air_flow_path).toBe('');
    expect(store.getState().validateElement(byName('Stray fan')).issues.map((issue) => issue.message))
      .toEqual(['Stray fan (MechanicalVentilation): Outside Roof S: move it onto the roof']);
  });

  it('puts a fan with no point inside an L-shaped roof, whose centre is in the notch', () => {
    const { store, byName } = open('');
    const ring = [[0, 0], [8, 0], [8, 2], [2, 2], [2, 8], [0, 8]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
    store.getState().addElements([
      { type: 'BuildingElementOpaque', name: 'L roof', zoneId: store.getState().zones[0]!.id, area: 28, pitch: 0, orientation360: 0, base_height: 2.8, coordinates: ring },
      { type: 'MechanicalVentilation', name: 'Fan L', vent_type: 'Intermittent MEV', parent_element: 'L roof' },
    ] as never);
    const [point] = byName('Fan L').coordinates;
    expect(isPointInPolygon2D(point!, ring)).toBe(true);
    expect(store.getState().validateElement(byName('Fan L')).issues.map((issue) => issue.message).join()).not.toMatch(/Outside/);
  });

  it('keeps the height a roof fan had when it is detached', () => {
    const { store, byName } = open(FAN('Low fan', 'Roof S', '2,1,1'));
    store.getState().updateElement(byName('Low fan').id, { parent_element: null } as never);
    expect(byName('Low fan').extra_json).toMatchObject({ mid_height_air_flow_path: 3.64, orientation360: 180, pitch: 40 });
  });

  it('moves a fan saved on a window, door or rooflight to the wall or roof that is in, and says so in one line', () => {
    const { store, notices, byName } = open([
      FAN('Fan 1', 'Window 2', '0,0,1.5'), FAN('Fan 2', 'Door', '0,0,1.5'), FAN('Fan 3', 'Sky', '0,0,1'), FAN('Fan 4', 'Window 3', '0,0,1.5'),
    ].join('\n'));
    expect(byName('Fan 1')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 2.5, y: 0, z: 1.5 }] });
    expect(byName('Fan 2')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 7, y: 0, z: 1.5 }] });
    expect(byName('Fan 3')).toMatchObject({ parent_element: 'Roof S', coordinates: [{ x: 4.5, y: 1.5, z: 1 }] });
    expect(byName('Fan 4').parent_element).toBeNull();
    expect(notices).toContain('Fan 1 host changed from Window 2 to Wall (S), at the window, because a fan goes on a wall or a roof, not on a window');
    expect(notices).toContain('Fan 2 host changed from Door to Wall (S), at the door, because a fan goes on a wall or a roof, not on a door');
    expect(notices).toContain('Fan 3 host changed from Sky to Roof S, at the rooflight, because a fan goes on a wall or a roof, not on a rooflight');
    expect(notices).toContain('Fan 4 host changed from Window 3 to none, facing as the window did, because a fan goes on a wall or a roof, and Window 3 is not in an outside wall or roof');
    // The move is each fan's one line: no height or facing lines besides.
    expect(notices).not.toMatch(/Fan \d (mid height|orientation|pitch)/);
    const rows = ventRows(store.getState().generateCSV());
    expect(rows['Fan 3']!.mid_height_air_flow_path).toBe('4.06'); // 2.8 + 1.5 × tan 40°
    expect(rows['Fan 4']).toMatchObject({ orientation360: '90', pitch: '90' });
  });
});

// A dwelling with a flat roof over it, its walls at base_height `wallBase` and its ventilation zone
// base at `base`: a flat above a shop when both are 3.
const flatRoof = (base: number, wallBase: number, roofBase: string) => `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
VulcanCsvVersion,4,,,,,,,,,,,,,
Ventilation_ventilation_zone_base_height,${base},,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,89.6,32,2.8,FALSE,10,22

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Dwelling,BuildingElementOpaque,22.4,90,8,2.8,180,${wallBase},,FALSE,,"8,0,0|0,0,0",
Wall (N),Dwelling,BuildingElementOpaque,22.4,90,8,2.8,0,${wallBase},,FALSE,,"0,4,0|8,4,0",
Flat roof,Dwelling,BuildingElementOpaque,32,0,8,4,,${roofBase},FALSE,FALSE,,"0,0,0|8,0,0|8,4,0|0,4,0",

Ventilation Systems,,,,,,,,,,,,
Name,Type,length,duct_type,parent_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
${FAN('Fan', 'Flat roof', '2,2,0')}
`;

describe('a fan on a flat roof', () => {
  it('is at the deck, the top of its storey above the zone base, facing 0 as the converter sends it', () => {
    // A roof's saved base never says where the drawing starts: walls at the 3 m base place it.
    for (const [base, wallBase, roofBase] of [[0, 0, '0'], [0, 0, ''], [3, 3, '0'], [3, 3, ''], [3, 3, '5.8']] as const) {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().loadFromCSV(flatRoof(base, wallBase, roofBase));
      expect(ventRows(store.getState().generateCSV()).Fan, `${base} ${wallBase} ${roofBase}`)
        .toMatchObject({ mid_height_air_flow_path: '2.8', orientation360: '0', pitch: '0' });
    }
  });
});

it('offers an opaque child its roof slopes as parents, so a dormer can anchor on one', () => {
  const { store, byName } = open('');
  const wall = byName('Wall (S)');
  const parents = store.getState().getAvailableParentElements('BuildingElementOpaque', wall.zoneId, byName('Door').id).map((e) => e.name);
  expect(parents).toContain('Roof S');
});
