// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { hostFacing } from '../../lib/parentOrientation';

// Turning the compass turns every bearing the drawing gives by the same amount. Bearings are
// compass bearings of the outward normal, less the offset: a wall whose outward normal points up
// the plan (+y) faces 0 at offset 0 and 330 at offset 30.
const csv = `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,0,,,,,,,,,,,,,
VulcanCsvVersion,4,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"0,0,0|8,0,0",
Back wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,,0,,FALSE,,"8,8,0|0,8,0",
Back door,Dwelling,BuildingElementOpaque,2,90,1,2,,0,,TRUE,Back wall,"5,8,0|6,8,0",
Roof S,Dwelling,BuildingElementOpaque,40,40,8,5.2,,2.8,TRUE,FALSE,,"0,0,1|8,0,1|8,4,1|0,4,1",

Ground Elements,,,,,,,,,,,,,
Name,Zone,Type,area,width,height,perimeter,floor_type,depth_basement_floor,thickness_walls,parent_element,coords,extra_json
Floor,Dwelling,BuildingElementGround,64,0,0,32,Slab_no_edge_insulation,,0.3,,"0,0,0|8,0,0|8,8,0|0,8,0",

Window Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,linked_wall,frame_area_fraction,free_area_height,mid_height,max_window_open_area,coords,extra_json
North window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,,0.8,Back wall,0.25,1.2,1.4,0.5,"1.5,8,0|2.5,8,0",
South window,Dwelling,BuildingElementTransparent,1.2,90,1,1.2,,0.8,Front wall,0.25,1.2,1.4,0.5,"1.5,0,0|2.5,0,0",

Context Shading,,,,,,,,,,,
Name,Type,shading_type,start_angle,end_angle,distance,height,parent_element,coords,extra_json,parts
Typed parts,ContextShading,obstacle,100,200,5,7,,,,100:150:5;150:200:6
Typed plain,ContextShading,obstacle,100,200,5,7,,,,

Ventilation Systems,,,,,,,,,,,,
Name,Type,length,duct_type,parent_element,mid_height_air_flow_path,area_cm2,orientation360,pitch,vent_type,coords,extra_json
Free vent,Vents,,,,1.5,30,180,90,,"4,0,0",
Hosted vent,Vents,,,Front wall,1.5,30,180,90,,"4,0,0",
Continuous MEV,MechanicalVentilation,,,,,,,,Centralised continuous MEV,"2,2,0","{""EnergySupply"":""mains elec"",""design_outdoor_air_flow_rate"":120,""SFP"":0.15,""position_exhaust"":{""mid_height_air_flow_path"":1.5,""orientation360"":180,""pitch"":90}}"

On-Site Generation,,,,,,,,,
Name,Type,generation_type,pitch,orientation360,base_height,peak_power,coords,extra_json
PV drawn upslope,OnSiteGeneration,PhotovoltaicSystem,40,180,3,2,"1,0.5,1|1,3.5,1|3,3.5,1|3,0.5,1","{""EnergySupply"":""mains elec""}"
`;

const load = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  expect(store.getState().loadFromCSV(csv).warnings).toEqual([]);
  return store;
};
type Row = { orientation360?: number; pitch?: number; start_angle?: number; end_angle?: number; parts?: Array<{ start_angle: number; end_angle: number; distance: number }> };
// Each row with the facing every reader shows: a hosted window, door or vent its host's.
const byName = (store: ReturnType<typeof load>) => {
  const { elementsById, globalOrientationOffset } = store.getState();
  return Object.fromEntries(Object.values(elementsById).map((e) => [e.name, { ...e, ...hostFacing(e, elementsById, globalOrientationOffset) } as unknown as Row]));
};

describe('turning the compass', () => {
  it('gives a hosted window or door the bearing of its host wall, whichever way its points run', () => {
    const store = load();
    // North window and Back door run +x on a wall that runs -x: their own points face south.
    expect(byName(store)['North window']!.orientation360).toBe(0);
    store.getState().setGlobalOrientationOffset(30);
    const rows = byName(store);
    // Back wall faces 0 - 30 = 330; its window and door with it, not 180 - 30 = 150.
    expect(rows['Back wall']!.orientation360).toBe(330);
    expect(rows['North window']!.orientation360).toBe(330);
    expect(rows['Back door']!.orientation360).toBe(330);
    expect(rows['South window']!.orientation360).toBe(150);
  });

  it('keeps a roof-mounted PV array on the roof bearing and pitch, whichever edge was drawn first', () => {
    const store = load();
    expect(byName(store)['PV drawn upslope']!.orientation360).toBe(180);
    store.getState().setGlobalOrientationOffset(30);
    const rows = byName(store);
    // Roof S faces 180 - 30 = 150; the array's first edge (going up the slope) would give 60.
    expect(rows['Roof S']!.orientation360).toBe(150);
    expect(rows['PV drawn upslope']!.orientation360).toBe(150);
    expect(rows['PV drawn upslope']!.pitch).toBe(40);
  });

  it('turns a vent not linked to a wall with the compass, as a linked one turns with its wall', () => {
    const store = load();
    store.getState().setGlobalOrientationOffset(20);
    const rows = byName(store);
    expect(rows['Hosted vent']!.orientation360).toBe(160);
    expect(rows['Free vent']!.orientation360).toBe(160);
  });

  it('turns an unlinked mechanical ventilation system\'s stated bearing with the compass', () => {
    const store = load();
    const mev = () => Object.values(store.getState().elementsById).find((e) => e.name === 'Continuous MEV') as unknown as { extra_json: { position_exhaust: { orientation360: number } } };
    expect(mev().extra_json.position_exhaust.orientation360).toBe(180);
    store.getState().setGlobalOrientationOffset(30);
    expect(mev().extra_json.position_exhaust.orientation360).toBe(150);
  });

  it('moves a typed parts list by the whole drag, not by each step rounded', () => {
    const store = load();
    // The dial sends every mouse move: 50 steps of 0.4 degrees is a 20 degree drag.
    for (let i = 1; i <= 50; i += 1) store.getState().setGlobalOrientationOffset(i * 0.4);
    const rows = byName(store);
    expect(rows['Typed parts']!.parts).toEqual([
      { start_angle: 80, end_angle: 130, distance: 5 },
      { start_angle: 130, end_angle: 180, distance: 6 },
    ]);
    expect([rows['Typed parts']!.start_angle, rows['Typed parts']!.end_angle]).toEqual([80, 180]);
    expect([rows['Typed plain']!.start_angle, rows['Typed plain']!.end_angle]).toEqual([80, 180]);
    // Back again, in steps, lands where it started.
    for (let i = 49; i >= 0; i -= 1) store.getState().setGlobalOrientationOffset(i * 0.4);
    expect(byName(store)['Typed parts']!.parts).toEqual([
      { start_angle: 100, end_angle: 150, distance: 5 },
      { start_angle: 150, end_angle: 200, distance: 6 },
    ]);
  });
});
