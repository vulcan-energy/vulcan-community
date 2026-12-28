// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { collectHeatSourceWetNameLabelsFromProject } from '../heatSourceWetNamesFromProject';
import { systemSizingFor, validateElementCore } from '../../geometry/validation/validateElement';
import { withWriterRow } from '../../geometry/io/openFixes';
import { resolveIssueTarget } from '../issueTarget';
import { elementIssueActions, fieldActionKey } from '../elementIssueActions';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { A7_AREAL_HEAT_CAPACITY_INPUT } from '../../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

const at = [{ x: 0, y: 0, z: 0 }];
const row = (id: string, name: string, subcategory: string, extra: Record<string, unknown>) => ({
  id, name, type: 'System', subcategory, zoneId: 'z', coordinates: at, extra_json: extra,
}) as unknown as Element;
const heatPump = (id: string, name: string, key: string, power = 5) =>
  row(id, name, 'HeatSourceWet', { HeatSourceWet: { [key]: { type: 'HeatPump', power_max: power } } });
const circuit = (source: string) => row('circuit', 'Wet Distribution', 'SpaceHeatSystem',
  { SpaceHeatSystem: { 'Wet Distribution': { type: 'WetDistribution', HeatSource: { name: source } } } });
// A solar pre-heat tank whose coil takes heat from a heat source.
const preHeat = (source: string) => row('pre', 'Solar tank', 'PreHeatedWaterSource',
  { PreHeatedWaterSource: { 'Solar tank': { type: 'StorageTank', HeatSource: { coil: { type: 'HeatSourceWet', name: source } } } } });

// A saved model's state, built here: written by a document load, as open writes it.
const opened = (...elements: Element[]) => {
  const s = createGeometryStore();
  s.getState().asDocumentLoad(() => s.setState({
    elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id),
  } as never));
  return s;
};
const extra = (s: ReturnType<typeof opened>, id: string) => s.getState().elementsById[id].extra_json;
const e060 = (s: ReturnType<typeof opened>, id: string) => validateElementCore(s.getState().elementsById[id], {
  schemaPort: unavailableGeometrySchemaPort, elementsById: s.getState().elementsById, complianceValidationEnabled: false,
}).issues.filter((issue) => issue.message.includes('both set')).map((issue) => issue.message);
const keys = (s: ReturnType<typeof opened>, id: string, section: string) =>
  Object.keys((extra(s, id) as Record<string, object>)[section]);

it('keeps an entry name no other row holds, through a rename', () => {
  const s = opened(heatPump('a', 'Heat Pump', 'hp'), circuit('hp'));
  s.getState().updateElement('a', { name: 'ASHP' });
  expect(keys(s, 'a', 'HeatSourceWet')).toEqual(['hp']);
  expect(extra(s, 'circuit')).toMatchObject({ SpaceHeatSystem: { 'Wet Distribution': { HeatSource: { name: 'hp' } } } });
});

it('keys a duplicated heat source by its own name, so the copy is a second heat source', () => {
  const s = opened(heatPump('a', 'Heat Pump', 'hp'));
  s.getState().duplicateElement('a');
  const copy = Object.values(s.getState().elementsById).find((e) => e.id !== 'a')!;
  expect(copy.extra_json).toEqual({ HeatSourceWet: { [copy.name]: { type: 'HeatPump', power_max: 5 } } });
  expect(keys(s, 'a', 'HeatSourceWet')).toEqual(['hp']);
});

it('keys a row by its name when it picks the preset another row already uses', () => {
  const s = opened(heatPump('a', 'Heat Pump', 'hp'), row('b', 'Second heat pump', 'HeatSourceWet', {}));
  s.getState().updateElement('b', { system_preset: 'hp', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 7 } } } } as Partial<Element>);
  expect(extra(s, 'b')).toEqual({ HeatSourceWet: { 'Second heat pump': { type: 'HeatPump', power_max: 7 } } });
  expect(keys(s, 'a', 'HeatSourceWet')).toEqual(['hp']);
});

it('E060 on two cooling systems of an earlier Vulcan: a rename clears it, and the first keeps the name', () => {
  const cooling = (id: string, name: string, capacity: number) =>
    row(id, name, 'SpaceCoolSystem', { SpaceCoolSystem: { ac: { type: 'AirConditioning', cooling_capacity: capacity } } });
  const s = opened(cooling('a', 'Cooling', 3), cooling('b', 'Cooling 2', 5));
  expect(e060(s, 'b')).toHaveLength(1);
  s.getState().updateElement('b', { name: 'Upstairs' });
  expect([...e060(s, 'a'), ...e060(s, 'b')]).toEqual([]);
  expect([keys(s, 'a', 'SpaceCoolSystem'), keys(s, 'b', 'SpaceCoolSystem')]).toEqual([['ac'], ['Upstairs']]);
});

it.each([12, 8])('E060 on two space heaters of one key, of 8 and %i kWh, in the converter\'s words: a rename clears it', (capacity) => {
  const heater = (id: string, name: string, kWh: number) =>
    row(id, name, 'SpaceHeatSystem', { SpaceHeatSystem: { heater: { type: 'ElecStorageHeater', storage_capacity: kWh } } });
  const s = opened(heater('a', 'Hall', 8), heater('b', 'Lounge', capacity));
  const message = "Systems 'Hall' and 'Lounge' both set space heating 'heater'. Rename or remove one of the two systems.";
  expect([e060(s, 'a'), e060(s, 'b')]).toEqual([[`Hall (System): ${message}`], [`Lounge (System): ${message}`]]);
  s.getState().updateElement('b', { name: 'Living room' });
  expect([...e060(s, 'a'), ...e060(s, 'b')]).toEqual([]);
  expect([keys(s, 'a', 'SpaceHeatSystem'), keys(s, 'b', 'SpaceHeatSystem')]).toEqual([['heater'], ['Living room']]);
});

it('E060 on two hot water sources: removing one clears it', () => {
  const tank = (id: string, name: string, volume: number) =>
    row(id, name, 'HotWaterSource', { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume } } });
  const s = opened(tank('t1', 'Cylinder', 150), tank('t2', 'Cylinder 2', 200));
  expect(e060(s, 't1')).toEqual(["Cylinder (System): Systems 'Cylinder' and 'Cylinder 2' both set hot water source 'hw cylinder', to different values. A model takes one hot water source. Remove one of the two systems."]);
  // A hot water source keeps its name: a rename does not part them.
  s.getState().updateElement('t2', { name: 'Tank' });
  expect(keys(s, 't2', 'HotWaterSource')).toEqual(['hw cylinder']);
  s.getState().removeElement('t2');
  expect(e060(s, 't1')).toEqual([]);
});

it('moves the provenance a preset writes to the entry the row keeps', () => {
  const s = opened(heatPump('a', 'Heat Pump', 'Heat source'));
  s.setState({ provenance: { a: { '/HeatSourceWet/hp/power_max': 'user' } } } as never);
  s.getState().updateElement('a', { extra_json: { HeatSourceWet: { hp: { type: 'HeatPump', power_max: 7 } } } } as Partial<Element>);
  expect(extra(s, 'a')).toEqual({ HeatSourceWet: { 'Heat source': { type: 'HeatPump', power_max: 7 } } });
  expect(s.getState().provenance.a).toEqual({ '/HeatSourceWet/Heat source/power_max': 'user' });
});

const add = (s: ReturnType<typeof opened>, ...rows: Element[]) => s.getState().addElements(rows.map(({ id: _, ...draft }) => draft) as never);
const only = (s: ReturnType<typeof opened>, id: string, section = 'HeatSourceWet') => keys(s, id, section)[0]!;

describe('one entry, made once: a heat source keeps its key, and no other row holds it', () => {
  const source = (name: string, map: Record<string, unknown> = {}) => row('', name, 'HeatSourceWet', map);

  it.each([
    ['a type', { HeatSourceWet: { 'Heat source': { type: 'Boiler' } } }],
    ['a preset', { HeatSourceWet: { boiler: { type: 'Boiler' } } }],
    ['nothing', undefined],
  ])('a new source given %s and a new name takes a second one of its first name', (_, chosen) => {
    const s = opened(circuit('Heat source'));
    const [first] = add(s, source('Heat source'));
    expect(only(s, first!)).toBe('Heat source');
    s.getState().updateElement(first!, { name: 'Boiler', ...(chosen ? { extra_json: chosen } : {}) } as Partial<Element>);
    const [second] = add(s, source('Heat source'));
    expect(only(s, first!)).toBe('Heat source');
    expect(only(s, second!)).toBe('Heat source 2');
    expect(collectHeatSourceWetNameLabelsFromProject(s.getState().elementsById)).toEqual({ 'Heat source': 'Boiler', 'Heat source 2': 'Heat source' });
  });

  it('a preset, a product, a clear and a rename keep the key, and with it every link', () => {
    const s = opened(heatPump('a', 'Heat Pump', 'hp'), circuit('hp'), preHeat('hp'));
    for (const map of [{ HeatSourceWet: { boiler: { type: 'Boiler' } } }, undefined, { _pcdb: { productID: 1 } }, { HeatSourceWet: { System_plant: { type: 'HeatPump' } }, _pcdb: { productID: 1 } }]) {
      s.getState().updateElement('a', { name: 'Renamed', extra_json: map } as Partial<Element>);
      expect(keys(s, 'a', 'HeatSourceWet')).toEqual(['hp']);
    }
    expect(extra(s, 'a')).toEqual({ HeatSourceWet: { hp: { type: 'HeatPump' } }, _pcdb: { productID: 1 } });
  });

  it('a product that brings hot water of its own links it to the key the row keeps', () => {
    const s = opened(heatPump('a', 'Heat source', 'Heat source'));
    s.getState().updateElement('a', { extra_json: { HeatSourceWet: { Combi: { type: 'Boiler' } }, HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: 'Combi' } } } } as Partial<Element>);
    expect(extra(s, 'a')).toEqual({ HeatSourceWet: { 'Heat source': { type: 'Boiler' } }, HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: 'Heat source' } } });
  });

  it('a tank copied with its heat source is heated by the copy; one copied alone, by the same source', () => {
    const tank = row('t', 'Cylinder', 'HotWaterSource', { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { coil: { type: 'HeatSourceWet', name: 'hp' } } } } });
    const links = (s: ReturnType<typeof opened>) => Object.values(s.getState().elementsById).filter((e) => e.type === 'System' && e.id !== 't' && e.subcategory === 'HotWaterSource')
      .map((e) => (e.extra_json as typeof tank.extra_json & { HotWaterSource: Record<string, { HeatSource: { coil: { name: string } } }> }).HotWaterSource['hw cylinder']!.HeatSource.coil.name);
    for (const order of [['a', 't'], ['t', 'a']]) {
      const s = opened(heatPump('a', 'Heat Pump', 'hp'), tank);
      s.getState().duplicateElements(order);
      const copy = Object.values(s.getState().elementsById).find((e) => e.type === 'System' && e.subcategory === 'HeatSourceWet' && e.id !== 'a')!;
      expect(only(s, copy.id)).not.toBe('hp');
      expect(links(s)).toEqual([only(s, copy.id)]);
      expect((extra(s, 't') as Record<string, unknown>)).toEqual(tank.extra_json);
    }
    const alone = opened(heatPump('a', 'Heat Pump', 'hp'), tank);
    alone.getState().duplicateElements(['t']);
    expect(links(alone)).toEqual(['hp']);
  });

  it('a second space heating takes its own key too, and an emitter\'s link by name finds it', () => {
    const heating = (name: string) => row('', name, 'SpaceHeatSystem', { SpaceHeatSystem: { [name]: { type: 'WetDistribution' } } });
    const s = opened();
    const [first] = add(s, heating('Space heating'));
    s.getState().updateElement(first!, { name: 'Radiators' });
    const [second] = add(s, heating('Space heating'));
    expect(only(s, first!, 'SpaceHeatSystem')).toBe('Space heating');
    expect(only(s, second!, 'SpaceHeatSystem')).toBe('Space heating 2');
    const { elementsById } = s.getState();
    const sizing = { heatSources: [], systems: [{ name: 'Space heating' }, { name: 'Space heating 2' }], cylinder: null } as never;
    const rad = (link: string) => ({ id: 'r', type: 'WetEmitter', name: 'R', space_heat_system: link }) as unknown as Element;
    for (const rows of [Object.values(elementsById), Object.values(elementsById).reverse()]) {
      expect(systemSizingFor(sizing, rad('Space heating'), rows)?.name).toBe('Space heating 2');
      expect(systemSizingFor(sizing, rad('Radiators'), rows)?.name).toBe('Space heating');
    }
  });
});

describe('a saved model\'s heat sources take their one entry when it opens', () => {
  const open = (...elements: Element[]) => {
    const from = createGeometryStore();
    from.getState().asDocumentLoad(() => from.setState({
      zones: [{ id: 'z', name: 'Zone 1', floorArea: 50, height: 2.5 }], floors: [{ id: 'f', name: 'Ground', zIndex: 0 }],
      elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id),
    } as never));
    const s = createGeometryStore();
    const result = s.getState().loadFromCSV(withWriterRow(from.getState().generateCSV(), 37));
    const at = (name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name)!;
    return { s, at, notices: result.notices };
  };

  it.each([
    ['nothing', {}, {}],
    ['a placed point only', { _default_coords: [[0, 0, 0]] }, {}],
    ['flat fields', { type: 'Boiler' }, { type: 'Boiler' }],
  ])('one saved with %s holds its entry by its name, so its links hold', (_, saved, entry) => {
    const { s, at, notices } = open(row('a', 'New source', 'HeatSourceWet', saved), circuit('New source'));
    const element = at('New source');
    expect((element.extra_json as Record<string, unknown>).HeatSourceWet).toEqual({ 'New source': entry });
    expect(resolveIssueTarget('/HeatSourceWet/New source/type', { zones: [], elements: Object.values(s.getState().elementsById) })).toMatchObject({ elementId: element.id, fieldKey: 'plant_type' });
    s.getState().updateElement(element.id, { name: 'Boiler' });
    expect(only(s, element.id)).toBe('New source');
    expect(notices.join()).not.toContain('needs a check');
  });

  it('two saved under one key are two heat sources: the links stay with the first, and the notice asks to check the other', () => {
    for (const power of [5, 9]) {
      const { s, at, notices } = open(heatPump('a', 'Heat Pump', 'hp'), heatPump('b', 'Ground source', 'hp', power), circuit('hp'));
      expect(keys(s, at('Heat Pump').id, 'HeatSourceWet')).toEqual(['hp']);
      expect(keys(s, at('Ground source').id, 'HeatSourceWet')).toEqual(['Ground source']);
      expect(at('Wet Distribution').extra_json).toMatchObject({ SpaceHeatSystem: { 'Wet Distribution': { HeatSource: { name: 'hp' } } } });
      expect(e060(s, at('Heat Pump').id)).toEqual([]);
      expect(notices.join('\n')).toContain("Heat source 'Ground source' needs a check: link each system that it heats to it, or delete it, because an earlier Vulcan saved it and 'Heat Pump' as one heat source");
      // Its own save opens as it is.
      const again = createGeometryStore();
      expect(again.getState().loadFromCSV(s.getState().generateCSV()).notices.join()).not.toContain('needs a check');
    }
  });

  it('one with nothing chosen never takes a key that another holds', () => {
    const { s, at } = open(row('b', 'hp', 'HeatSourceWet', {}), heatPump('a', 'Heat Pump', 'hp'), circuit('hp'));
    expect(keys(s, at('Heat Pump').id, 'HeatSourceWet')).toEqual(['hp']);
    expect(keys(s, at('hp').id, 'HeatSourceWet')).toEqual(['hp 2']);
  });

  // The command line, Scenarios and a run read the file without opening it.
  it.each([
    ['nothing chosen', [row('a', 'New source', 'HeatSourceWet', {}), circuit('New source')], ['New source'], 0],
    ['flat fields', [row('a', 'New source', 'HeatSourceWet', { type: 'Boiler' }), circuit('New source')], ['New source'], 0],
    ['two under one key', [heatPump('a', 'Heat Pump', 'hp'), heatPump('b', 'Ground source', 'hp', 9), circuit('hp')], ['hp', 'Ground source'], 1],
  ] as const)('a file with %s is read with the same entries as the editor opens it with', (_, rows, expected, checks) => {
    const from = opened(...rows);
    const saved = withWriterRow(from.getState().generateCSV(), 37);
    const run = savedCsvOnOpen(saved, () => ({ constructionBands: false, requiredMetadataRows: [], storeyBuildTypes: ['flat'], modelProfile: 'epc', arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT, partyWallUByCavity: {} }) as never);
    const entries = (csv: string) => {
      const s = createGeometryStore();
      s.getState().asDocumentLoad(() => s.getState().loadFromCSV(csv));
      return Object.values(s.getState().elementsById).filter((e) => e.type === 'System').map((e) => [e.name, e.extra_json]);
    };
    const now = entries(withWriterRow(run.csv, 38));
    expect(now).toEqual(entries(saved));
    expect(now.flatMap(([, held]) => Object.keys((held as Record<string, object>).HeatSourceWet ?? {}))).toEqual(expected);
    expect([run.toCheck.length, run.writeInChecks.length]).toEqual([checks, checks]);
  });
});

it('Link on one coil links that coil alone, though both coils have the same message', () => {
  const coil = { type: 'HeatSourceWet', name: 'gone' };
  const message = "Hot water 'Cylinder': Choose what heats the coil: 'Heat Pump'.";
  const field = (heater: string) => `/HotWaterSource/hw cylinder/HeatSource/${heater}/name`;
  for (const [mine, other] of [['low', 'high'], ['high', 'low']] as const) {
    const s = opened(row('t', 'Cylinder', 'HotWaterSource', { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { low: coil, high: coil } } } }), heatPump('a', 'Heat Pump', 'hp'));
    const issues = ['low', 'high'].map((heater) => ({ message, fieldKey: field(heater), fix: 'link' as const, source: 'geometry' as const, severity: 'error' as const }));
    const actions = elementIssueActions(s as never, s.getState().elementsById.t!, { issues, warnings: [] }, false);
    // As the message under each field finds its button (`FieldIssueMessages`).
    (actions.get(fieldActionKey(message, field(mine))) ?? actions.get(message))!.run();
    const { HeatSource } = (extra(s, 't') as { HotWaterSource: Record<string, { HeatSource: Record<string, { name: string }> }> }).HotWaterSource['hw cylinder']!;
    expect([HeatSource[mine]!.name, HeatSource[other]!.name]).toEqual(['hp', 'gone']);
  }
});
