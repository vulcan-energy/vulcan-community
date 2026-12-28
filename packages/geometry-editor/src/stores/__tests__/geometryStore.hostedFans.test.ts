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

describe('the storey of a hosted vent or fan', () => {
  // The model above with a wall on the first floor.
  const twoStoreys = (rows: string) => csv(rows).replace('Door,Dwelling', 'Wall (S) 1,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,180,2.8,,FALSE,,"8,0,1|0,0,1",\nDoor,Dwelling');
  const VENT = (name: string, parent: string, point: string) => `${name},Vents,,,${parent},1.5,100,,,,"${point}",`;
  const load = (text: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(text);
    const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    const floorMessages = (name: string) => store.getState().validateElement(named(name)).warnings.map((w) => w.message).filter((m) => m.includes('another floor'));
    /** Each element's height above ground: a window's or door's base, a vent's or fan's air flow path. */
    const heightOf = (name: string) => {
      const element = named(name) as { base_height?: number; mid_height_air_flow_path?: number; extra_json?: { mid_height_air_flow_path?: number } };
      return element.base_height ?? element.mid_height_air_flow_path ?? element.extra_json?.mid_height_air_flow_path;
    };
    return { store, notices, named, floorMessages, heightOf };
  };

  it.each([['fan', FAN], ['vent', VENT]])('a %s put on a wall of another floor goes to that floor, and stays there after a save', (_kind, row) => {
    const { store, named, floorMessages, heightOf } = load(twoStoreys(row('One', 'Wall (S)', '3,0,0')));
    for (const [wall, storey] of [['Wall (S) 1', 1], ['Wall (S)', 0], ['Wall (S) 1', 1]] as const) {
      store.getState().updateElement(named('One').id, { parent_element: wall } as never);
      // 1.5 m above the floor of each storey.
      expect(heightOf('One')).toBeCloseTo(1.5 + storey * 2.8, 2);
      expect(named('One').coordinates).toEqual([{ x: 3, y: 0, z: storey }]);
      expect(floorMessages('One')).toEqual([]);
    }
    const again = load(store.getState().generateCSV());
    expect(again.named('One')).toMatchObject({ parent_element: 'Wall (S) 1', coordinates: [{ x: 3, y: 0, z: 1 }] });
    expect(again.floorMessages('One')).toEqual([]);
    expect(again.heightOf('One')).toBeCloseTo(4.3, 2);
    expect(again.notices.join()).not.toContain('One ');
  });

  it.each([['fan', FAN], ['vent', VENT]])('a %s moved with its height typed takes that height; one moved with its own values sent back moves with its storey', (_kind, row) => {
    const { store, named, heightOf } = load(twoStoreys(row('One', 'Wall (S)', '3,0,0')));
    const whole = named('One') as unknown as Record<string, unknown>;
    store.getState().updateElement(named('One').id, { ...whole, parent_element: 'Wall (S) 1' } as never);
    expect(heightOf('One')).toBeCloseTo(4.3, 2);
    const typed = whole.type === 'Vents' ? { mid_height_air_flow_path: 2 } : { extra_json: { ...whole.extra_json as object, mid_height_air_flow_path: 2 } };
    store.getState().updateElement(named('One').id, { ...typed, parent_element: 'Wall (S)' } as never);
    expect(heightOf('One')).toBe(2);
  });

  it('several vents put on a wall of another floor at once, and a wall moved with its fan, move storey and height together', () => {
    const { store, named, heightOf } = load(twoStoreys([FAN('Fan 1', 'Wall (S) 1', '3,0,1').replace(',1.5,', ',4.3,'), VENT('Vent 1', 'Wall (S)', '5,0,0'), VENT('Vent 2', 'Wall (S)', '6,0,0')].join('\n')));
    store.getState().updateElementsBulk(Object.fromEntries(['Vent 1', 'Vent 2'].map((name) => [named(name).id, { parent_element: 'Wall (S) 1' }])) as never);
    for (const name of ['Vent 1', 'Vent 2']) expect([named(name).coordinates[0]!.z, heightOf(name)]).toEqual([1, 4.3]);
    store.getState().updateElementsFloor([named('Wall (S) 1').id], 0);
    expect([named('Fan 1').coordinates[0]!.z, heightOf('Fan 1'), heightOf('Wall (S) 1')]).toEqual([0, 1.5, 0]);
  });

  it('a window or door put on a wall of another floor goes to that floor with its height above ground, and back', () => {
    const { store, named, floorMessages } = load(twoStoreys(''));
    const floorOf = (name: string) => store.getState().floors.find((floor) => floor.id === named(name).floorId)?.zIndex;
    const base = (name: string) => (named(name) as { base_height?: number }).base_height;
    const before = { 'Window 2': base('Window 2')!, Door: base('Door')! };
    for (const [wall, storey] of [['Wall (S) 1', 1], ['Wall (S)', 0]] as const) {
      for (const name of ['Window 2', 'Door'] as const) {
        store.getState().updateElement(named(name).id, { parent_element: wall } as never);
        expect([name, floorOf(name), named(name).coordinates[0]!.z]).toEqual([name, storey, storey]);
        expect(base(name)).toBeCloseTo(before[name] + storey * 2.8, 2);
        expect(floorMessages(name)).toEqual([]);
      }
    }
  });

  it('a file that holds a fan or vent on another floor than its wall opens with it on the wall\'s floor, and says so', () => {
    const { store, notices, named, floorMessages, heightOf } = load(twoStoreys([FAN('Fan 1', 'Wall (S) 1', '3,0,0'), VENT('Vent 1', 'Wall (S) 1', '5,0,0')].join('\n')));
    for (const name of ['Fan 1', 'Vent 1']) {
      expect(heightOf(name)).toBeCloseTo(4.3, 2);
      expect(notices.join('\n')).toContain(`${name} air flow path height changed from 1.5 m to 4.3 m, because the floor of Wall (S) 1 is at 2.8 m`);
      expect(named(name).coordinates[0]!.z).toBe(1);
      expect(floorMessages(name)).toEqual([]);
      expect(notices.join('\n')).toContain(`${name} floor changed from F1 to F2, because Wall (S) 1 is on F2`);
    }
    expect(load(store.getState().generateCSV()).notices.join()).not.toMatch(/floor changed|height changed/);
  });

  // What an earlier editor saved for an opening moved up: the old storey and height, or the new storey with the old height.
  it.each([0, 1])('a saved window and door on a wall upstairs at the height of the storey below open at their place upstairs (saved on storey %i)', (z) => {
    const saved = twoStoreys('').replace(/^(Window 2,.*),Wall \(S\),(.*)"3,0,0\|2,0,0"/m, `$1,Wall (S) 1,$2"3,0,${z}|2,0,${z}"`)
      .replace(/^(Door,.*),Wall \(S\),"6.5,0,0\|7.5,0,0"/m, `$1,Wall (S) 1,"6.5,0,${z}|7.5,0,${z}"`);
    const { store, notices, named, floorMessages, heightOf } = load(saved);
    expect(heightOf('Window 2')).toBeCloseTo(3.6, 2);
    expect((named('Window 2') as { mid_height?: number }).mid_height).toBeCloseTo(4.2, 2);
    expect(heightOf('Door')).toBeCloseTo(2.8, 2);
    for (const name of ['Window 2', 'Door']) {
      expect(named(name).coordinates[0]!.z).toBe(1);
      expect(floorMessages(name)).toEqual([]);
    }
    expect(notices.join('\n')).toContain('Window 2 base height changed from 0.8 m to 3.6 m, because the floor of Wall (S) 1 is at 2.8 m');
    const text = store.getState().generateCSV();
    expect(load(text).store.getState().generateCSV()).toBe(text);
  });

  it('a height within the host stays: one the assessor typed upstairs, and a high one on a tall wall', () => {
    const { heightOf, named, notices } = load(twoStoreys(VENT('Vent 1', 'Wall (S) 1', '5,0,0').replace(',1.5,', ',4.9,')).replace('22.4,90,8,2.8,180,0,,FALSE', '40,90,8,5,180,0,,FALSE')
      + VENT('Vent 2', 'Wall (S)', '6,0,0').replace(',1.5,', ',4.5,') + '\n');
    expect([heightOf('Vent 1'), named('Vent 1').coordinates[0]!.z]).toEqual([4.9, 1]);
    expect(heightOf('Vent 2')).toBe(4.5);
    expect(notices.join('\n')).not.toContain('air flow path height changed');
  });

  it('a fan and a vent added on a wall of another floor take their place above that floor, and one that states its height there keeps it', () => {
    const { store, named, heightOf } = load(twoStoreys(''));
    const [zoneId, host] = [named('Wall (S)').zoneId, 'Wall (S) 1'];
    store.getState().addElements([[1.5, 'Fan A'], [4.3, 'Fan B']].map(([mid, name]) => ({ type: 'MechanicalVentilation', name, zoneId, vent_type: 'Intermittent MEV',
      parent_element: host, coordinates: [{ x: 3, y: 0, z: 0 }], extra_json: { EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 30, mid_height_air_flow_path: mid } })) as never);
    store.getState().addElement({ type: 'Vents', name: 'Vent A', zoneId, parent_element: host, coordinates: [{ x: 4, y: 0, z: 0 }], mid_height_air_flow_path: 1.5 } as never);
    for (const name of ['Fan A', 'Fan B', 'Vent A']) expect([named(name).coordinates[0]!.z, heightOf(name)]).toEqual([1, 4.3]);
  });

  it('a window drawn above the ceiling of its wall\'s storey is not moved on open: a message asks which wall it is for', () => {
    const { store, named, heightOf, notices } = load(twoStoreys('').replace(/^(Window 2,.*),0.8,Wall/m, '$1,3.6,Wall'));
    expect(heightOf('Window 2')).toBeCloseTo(3.6, 2);
    expect(notices.join('\n')).not.toContain('Window 2 base height');
    const messages = () => store.getState().validateElement(named('Window 2')).warnings.map((w) => w.message).filter((m) => m.includes('The base height'));
    expect(messages()).toEqual([expect.stringMatching(/above the top of its wall, about 2\.8 m\. Lower the base height below 2\.8 m, or put the opening in the wall above\.$/)]);
    store.getState().updateElement(named('Window 2').id, { parent_element: 'Wall (S) 1' } as never);
    expect([heightOf('Window 2'), messages()]).toEqual([3.6, []]);
  });

  it.each([['vent', VENT], ['fan', FAN]])('a %s above the ceiling of its own wall is not moved on open: its message gives both ways out', (_kind, row) => {
    const high = row('One', 'Wall (S)', '3,0,0').replace(',1.5,', ',4.3,');
    const { store, named, heightOf, notices } = load(twoStoreys(high));
    expect(heightOf('One')).toBe(4.3);
    expect(notices.join()).not.toContain('One air flow path height');
    const messages = () => store.getState().validateElement(named('One')).warnings.map((w) => w.message).filter((m) => m.includes('top of its wall'));
    expect(messages()).toEqual([expect.stringContaining('The air flow path height, 4.3 m, is above the top of its wall, about 2.8 m. Lower the height below 2.8 m, or put One in the wall above.')]);
    // The second way out: in the wall above it keeps its height, and the message goes.
    store.getState().updateElement(named('One').id, { parent_element: 'Wall (S) 1' } as never);
    expect([named('One').coordinates[0]!.z, heightOf('One'), messages()]).toEqual([1, 4.3, []]);
    // With no wall above, lowering is the one way out.
    const alone = load(csv(high));
    expect(alone.store.getState().validateElement(alone.named('One')).warnings.map((w) => w.message).filter((m) => m.includes('top of its wall')))
      .toEqual([expect.stringMatching(/Lower the height below 2\.8 m\.$/)]);
  });

  it('a vent on the wrong storey as well as at its height goes down to its place in its wall', () => {
    const { named, heightOf } = load(twoStoreys(VENT('One', 'Wall (S)', '3,0,1').replace(',1.5,', ',4.3,')));
    expect([named('One').coordinates[0]!.z, heightOf('One')]).toEqual([0, 1.5]);
  });

  it('undo puts back the storey and the height together', async () => {
    const { store, named, heightOf } = load(twoStoreys(FAN('One', 'Wall (S)', '3,0,0')));
    store.getState().updateElement(named('One').id, { parent_element: 'Wall (S) 1' } as never);
    store.getState().saveToHistory('move');
    store.getState().undo();
    expect([named('One').parent_element, named('One').coordinates[0]!.z, heightOf('One')]).toEqual(['Wall (S)', 0, 1.5]);
  });
});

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
    expect(store.getState().elementsById[a!]!.coordinates).toEqual([{ x: 1, y: 0, z: 0 }]);
    expect(store.getState().elementsById[b!]!.coordinates).toEqual([{ x: 6, y: 0, z: 0 }]);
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
      .toEqual(["Stray fan (MechanicalVentilation): This fan is outside its roof 'Roof S'. Move the fan onto the roof."]);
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
    expect(byName('Fan 1')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 2.5, y: 0, z: 0 }] });
    expect(byName('Fan 2')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 7, y: 0, z: 0 }] });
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
  const parents = store.getState().getAvailableParentElements('BuildingElementOpaque', wall.zoneId!, byName('Door').id).map((e) => e.name);
  expect(parents).toContain('Roof S');
});

describe('a vent or fan moved to a roof', () => {
  it('stands on the roof it is put on, and one dropped at a place keeps it', () => {
    const { store, byName } = open([FAN('Fan', 'Wall (S)', '1,0,0'), 'Vent,Vents,,,Wall (S),1.5,100,,,,"2,0,0",'].join('\n'));
    const roof = byName('Roof S');
    // Off the roof in plan: 3 m south of the wall it was on.
    store.getState().updateElement(byName('Fan').id, { parent_element: null } as never);
    store.getState().updateElement(byName('Fan').id, { coordinates: [{ x: 1, y: -3, z: 0 }] } as never);
    store.getState().updateElement(byName('Vent').id, { parent_element: null } as never);
    store.getState().updateElement(byName('Vent').id, { coordinates: [{ x: 1, y: -3, z: 0 }] } as never);
    for (const name of ['Fan', 'Vent']) {
      store.getState().updateElement(byName(name).id, { parent_element: 'Roof S' } as never);
      expect(isPointInPolygon2D(byName(name).coordinates[0]!, roof.coordinates), name).toBe(true);
    }
    store.getState().updateElement(byName('Fan').id, { parent_element: 'Wall (S)' } as never);
    expect(byName('Fan').coordinates[0]!.y).toBe(0);
    store.getState().updateElement(byName('Fan').id, { parent_element: 'Roof S', coordinates: [{ x: 7, y: 1, z: 1 }] } as never);
    expect(byName('Fan').coordinates[0]).toMatchObject({ x: 7, y: 1 });
  });
});
