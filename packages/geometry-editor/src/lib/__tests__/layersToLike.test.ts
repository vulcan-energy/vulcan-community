// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** Which elements one element's layers are offered to. No other test reads the whole model for elements with no layers. */
import { describe, expect, it } from 'vitest';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY } from '../assemblyAppliedUi';
import type { BundledAssemblyLibrary } from '../assemblyLibrary';
import type { AssemblyElementMode, AssemblyExample, MaterialRow } from '../assemblyTypes';
import { FABRIC_PRESET_VERSION, PRESET_ID_KEY, type FabricPreset } from '../fabricPreset';
import { layersToLike, layersToLikeText } from '../layersToLike';
import { computePatchFromSavedAssembly } from '../multiSelectAssemblyApply';
import { registerFakeAssemblyFabric } from './fakeAssemblyFabric';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeAssemblyFabric();
registerFakeFabricPresets();

const brick = { id: 'brick', name: 'Brick', lambda_W_mK: 0.77, density_kg_m3: 1700, specific_heat_J_kg_K: 800 } as unknown as MaterialRow;
const library = { materialsById: new Map([['brick', brick]]), cavityResistanceByType: new Map(), cavityRows: [], examples: [], materialCategories: [] } as unknown as BundledAssemblyLibrary;
const row = { id: 'calculator:layered', name: '', elementType: 'wall', layers: [{ kind: 'solid', materialId: 'brick', thickness_m: 0.2 }] } as AssemblyExample;
const layers = (type: AssemblyElementMode, pitch: number) => computePatchFromSavedAssembly(row, library, type, pitch).patch;

const envelope = { schemaVersion: 1, assemblyId: row.id, appliedAt: '', assemblySnapshot: { layers: row.layers } };

type Over = Record<string, unknown>;
const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
const square = [...line, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }];
const make = (id: string, over: Over = {}) => ({
  id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, orientation360: 180, width: 4, height: 2.4, area: 9.6, coordinates: line, extra_json: {}, ...over,
}) as unknown as Element;
const flat = { pitch: 0, coordinates: square };
const slope = { pitch: 35, coordinates: square };
const unheated = { type: 'BuildingElementAdjacentUnconditionedSpace_Simple' };
const internal = { type: 'BuildingElementAdjacentConditionedSpace', coordinates: square };
const party = { type: 'BuildingElementPartyWall' };
const slab = { type: 'BuildingElementGround', pitch: 180, coordinates: square, floor_type: 'Slab_no_edge_insulation' };

// North walls have a preset with no U-value, south walls one with a U-value.
const preset = { version: FABRIC_PRESET_VERSION, name: 'Spec', family: 'fhs', values: {}, presets: [
  { id: 'north', row: 'wall', name: 'North wall', values: { colour: 'Light' } }, { id: 'south', row: 'wall', name: 'South wall', values: { u_value: 0.2 } },
] } as unknown as FabricPreset;

const offer = (over: Over, others: Element[], bands: Parameters<typeof layersToLike>[2]['bands'] = null) => {
  const bare = make('source', over);
  const source = { ...bare, extra_json: { ...bare.extra_json, ...layers(bare.type as AssemblyElementMode, (over.pitch as number | undefined) ?? 90) } } as Element;
  return layersToLike(source, [source, ...others], { library, arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, bands, preset: bands ? null : preset });
};

describe('layersToLike', () => {
  it.each<[string, Over, Over, string | null]>([
    ['an external wall that faces another way', {}, { orientation360: 90 }, 'external wall'],
    ['a wall on another storey', {}, { coordinates: line.map((p) => ({ ...p, z: 1 })) }, 'external wall'],
    ['a door from a door', { is_external_door: true }, { is_external_door: true }, 'door'],
    ['a flat roof from a flat roof', flat, flat, 'flat roof'],
    ['a roof slope of another pitch', slope, { ...slope, pitch: 45 }, 'roof slope'],
    ['a ground floor of the same type', slab, slab, 'ground floor'],
    ['a wall to unheated space from one', unheated, unheated, 'wall to unheated space'],
    ['a ceiling to unheated space from one', { ...unheated, ...flat }, { ...unheated, ...flat }, 'ceiling to unheated space'],
    ['a party wall from a party wall', party, party, 'party wall'],
    ['an internal ceiling from one', { ...internal, pitch: 0 }, { ...internal, pitch: 0 }, 'internal ceiling'],
    ['a wall that follows a preset with no U-value', {}, { extra_json: { [PRESET_ID_KEY]: 'north' } }, 'external wall'],

    ['a door from a wall', {}, { is_external_door: true }, null],
    ['a party wall from an external wall', {}, party, null],
    ['a wall to unheated space from an external wall', {}, unheated, null],
    ['an exposed floor from a flat roof', flat, { ...flat, pitch: 180 }, null],
    ['a roof slope from a flat roof', flat, slope, null],
    ['a slope over a cold loft from a heated slope', slope, { ...slope, is_unheated_pitched_roof: true }, null],
    ['a ground floor of another type', slab, { ...slab, floor_type: 'Heated_basement' }, null],
    ['a party floor from an internal floor', { ...internal, pitch: 180 }, { ...internal, pitch: 180, extra_json: { _vulcan_ui_party_element: true } }, null],
    ['an element with layers', {}, { extra_json: { vulcan_assembly_v1: envelope } }, null],
    ['layers set aside', {}, { extra_json: { [ASSEMBLY_SET_ASIDE_KEY]: envelope } }, null],
    ['edited age band rows', {}, { extra_json: { wall_layers: [{}] } }, null],
    ['edited age band rows set aside', {}, { extra_json: { [WALL_LAYERS_SET_ASIDE_KEY]: [{}] } }, null],
    ['a typed U-value', {}, { extra_json: { u_value: 0.3 } }, null],
    ['a U-value with its evidence', {}, { extra_json: { u_value: 0.3, _evidence: { u_value: ['report.pdf'] } } }, null],
    ['a typed R-value', {}, { extra_json: { thermal_resistance_construction: 3 } }, null],
    ['a typed whole-wall U-value', party, { ...party, extra_json: { u_value_whole_wall: 0.2 } }, null],
    ['a wall whose preset gives a U-value', {}, { extra_json: { [PRESET_ID_KEY]: 'south' } }, null],
    ['a typed mass class', {}, { extra_json: { mass_distribution_class: 'I: Mass concentrated at internal side' } }, null],
    ['a typed heat capacity', {}, { extra_json: { areal_heat_capacity: 'Heavy' } }, null],
    ['a typed floor resistance', slab, { ...slab, extra_json: { thermal_resistance_floor_construction: 3 } }, null],
    ['a dormer\'s cheek', {}, { extra_json: { dormer_bundle: { kind: 'dormer', bundle_id: 'd', role: 'left-cheek-wall', host_element_name: 'Roof' } } }, null],
    ['a placeholder', {}, { isPlaceholder: true }, null],
  ])('%s', (_name, source, target, noun) => {
    const found = offer(source, [make('target', target)]);
    expect(found?.noun ?? null).toBe(noun);
    if (!noun) return;
    const extra = found!.patches.target!.extra_json as Over;
    expect((extra.vulcan_assembly_v1 as { assemblySnapshot: { layers: unknown[] } }).assemblySnapshot.layers).toHaveLength(1);
    // The rest of what the element states stays, its preset too.
    expect(extra).toMatchObject((target.extra_json ?? {}) as Over);
  });

  it('leaves the strip of a wall over a bay to its wall, unless the strip has its own construction', () => {
    const split = (piece: string, host: boolean) => ({ hemie_host_split: { bundle_id: 'b', line, piece, host } });
    const host = make('host', { extra_json: split('start', true) });
    const strip = make('strip', { extra_json: split('strip', false) });
    expect(Object.keys(offer({}, [host, strip])!.patches)).toEqual(['host']);
    expect(Object.keys(offer({}, [host, { ...strip, _constructionUserOverride: true } as Element])!.patches)).toEqual(['host', 'strip']);
  });

  it('gives no offer where the layers do not fit, with no library and with one wall', () => {
    const suspended = { ...slab, floor_type: 'Suspended_floor' };
    // A suspended floor's layers need its void.
    expect(offer(suspended, [make('target', suspended)])).toBeNull();
    expect(offer({}, [])).toBeNull();
    expect(layersToLike(make('source', { extra_json: layers('BuildingElementOpaque', 90) }), [make('a')], { library: null, arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, bands: null, preset: null })).toBeNull();
  });

  it.each<[string, Over, Over]>([
    ['a typed insulation thickness', slope, { ...slope, extra_json: { insulation_thickness: 100 } }],
    ['added insulation of its own', {}, { extra_json: { retrofit_insulation: true } }],
    ['a wall type of its own', {}, { extra_json: { wall_construction_type: 'cavity' } }],
  ])('on an existing building, leaves out an element with %s', (_name, source, target) => {
    const settings = { settings: { HEMIE_age_band: 'C' } };
    expect(offer(source, [make('a', { ...target, extra_json: {} })], settings)?.count).toBe(1);
    expect(offer(source, [make('a', target)], settings)).toBeNull();
  });

  it('leaves out a suspended floor with a typed void height or resistance below the void', () => {
    const suspended = { ...slab, floor_type: 'Suspended_floor' };
    const voided = { ...row, layers: [...row.layers, { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.3, surface_emissivity: 'high' }] } as AssemblyExample;
    const patch = computePatchFromSavedAssembly(voided, library, 'BuildingElementGround', 180, { groundFloorType: 'Suspended_floor' }).patch;
    const count = (extra_json: Over) => layersToLike(make('source', { ...suspended, extra_json: patch }), [make('a', { ...suspended, extra_json })],
      { library, arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, bands: null, preset: null })?.count;
    expect([count({}), count({ height_upper_surface: 0.5 }), count({ thermal_resist_insul: 1 })]).toEqual([1, undefined, undefined]);
  });

  it('on an existing building, replaces the age band\'s U-value and says so, but not a U-value typed for all the walls', () => {
    const wall = make('a', { extra_json: { age_band: 'C' } });
    const one = offer({}, [wall], { settings: { HEMIE_age_band: 'C' } })!;
    expect(layersToLikeText(one)).toBe('Layers · Apply to 1 other external wall with no layers, in place of its age band U-value');
    // The age band stays: the wall's windows and doors take it.
    expect(one.patches.a!.extra_json).toMatchObject({ age_band: 'C' });
    expect(layersToLikeText(offer({}, [wall, make('b')], { settings: { HEMIE_age_band: 'C' } })!))
      .toBe('Layers · Apply to 2 other external walls with no layers, in place of their age band U-values');
    expect(offer({}, [make('b')], { settings: { HEMIE_age_band: 'C', HEMIE_construction_external_wall: '{"u_value":0.4}' } })).toBeNull();
    // A new building's walls have no age band.
    expect(layersToLikeText(offer({}, [make('a'), make('b')])!)).toBe('Layers · Apply to 2 other external walls with no layers');
  });
});
