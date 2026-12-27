// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The assessor changes a loft's Use to a room in the roof or a vaulted ceiling, and back: the real model WASM takes each
// model the change leaves, with the insulation the slopes have now. One rule covers a room and a vaulted ceiling: the
// insulation of a heated slope is at the rafters. A model an earlier editor saved with a loft's location there opens so,
// and converts. The notices' words and the
// values that stay: the geometry editor's slopeInsulation.test.ts.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import { withWriterRow } from '../../../../packages/geometry-editor/src/geometry/io/openFixes';
import { getHemieBundle } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { drawRoofPart, roofParameters, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { currentUndoToast } from '../../../../packages/geometry-editor/src/lib/undoToast';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
// An existing building on HEM:EPC.
const BUNGALOW = readFileSync(here('./fixtures/epc_existing_building.csv'), 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);
const ROOM: Partial<RoofParameters> = { use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.27, ceilingWidth: 3 };
type Store = ReturnType<typeof createGeometryStore>;
type Construction = Record<string, unknown>;
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never;

describe.skipIf(!modelWasmAvailable())('a roof whose Use changes, as the converter takes it', () => {
  let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
  beforeAll(async () => {
    wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  });

  /** The bungalow with a gable roof over a loft in place of its flat roof. */
  const bungalow = () => {
    const store = createGeometryStore({ schemaPort: EXISTING });
    store.getState().loadFromCSV(BUNGALOW);
    // Deleted, not fitted over: the new slopes take none of its fabric (its U-value).
    store.getState().removeElements(Object.values(store.getState().elementsById).filter((e) => e.name === 'Flat Roof').map((e) => e.id));
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 0, y: 0 }, edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' } });
    if ('problem' in placed) throw new Error(placed.problem);
    return store;
  };
  const type = (store: Store, values: Record<string, unknown>) => store.getState().updateElementsBulk(Object.fromEntries(
    Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('slope:')).map((m) => [m.id, { extra_json: { ...m.extra_json, ...values } }])));
  const slopesOf = (store: Store) => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('slope:'));
  const set = (store: Store, next: Partial<RoofParameters>) => {
    const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
    const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...next }, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
  };
  /** The converter's errors, and the roof construction of `kind` it made. */
  const convert = (store: Store, kind: string) => {
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    const found: Construction[] = [];
    const roofTypes: unknown[] = [];
    const walk = (json: unknown): void => {
      if (!json || typeof json !== 'object') return;
      if ((json as Construction).construction_type === kind) found.push(json as Construction);
      if ((json as Construction).roof_type) roofTypes.push((json as Construction).roof_type);
      Object.values(json).forEach(walk);
    };
    if (response.ok) walk(response.json);
    return { errors: (response.validation?.errors ?? (response.ok ? [] : [response.error])).map((e) => (typeof e === 'string' ? e : (e as { message: string }).message)), roof: found[0], roofTypes };
  };

  /** The HEM input of a saved model. */
  const input = (csv: string) => {
    const response = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, EPC_DEFAULTS);
    expect(response.ok ? [] : response).toEqual([]);
    return response.ok ? response.json : null;
  };
  const saveAs19 = (store: Store) => withWriterRow(store.getState().generateCSV(), 19);
  const reopen = (csv: string) => {
    const store = createGeometryStore({ schemaPort: EXISTING });
    return { store, notices: store.getState().loadFromCSV(csv).notices };
  };
  const setHeated = (store: Store) => store.getState().updateElementsBulk(Object.fromEntries(slopesOf(store).map((m) => [m.id, { is_unheated_pitched_roof: false }])));

  it.each([
    ['at the joists', { insulation_location: 'at_joists', insulation_thickness: 150 }, undefined],
    ['a joist depth only', { joist_depth: 100 }, undefined],
    ['at the rafters', { insulation_location: 'at_rafters', insulation_thickness: 150 }, 150],
  ])('a loft insulated %s made a room converts, and back to a loft too', (_, values, thickness) => {
    const store = bungalow();
    type(store, values);
    expect(convert(store, 'unheated_pitched_roof')).toMatchObject({ errors: [], roof: values });
    set(store, ROOM);
    const room = convert(store, 'heated_pitched_roof');
    expect(room.errors).toEqual([]);
    expect(room.roof!.insulation_thickness).toBe(thickness);
    set(store, { use: undefined });
    const back = convert(store, 'unheated_pitched_roof');
    expect(back.errors).toEqual([]);
    expect(back.roof!.insulation_thickness).toBe(thickness);
    expect(back.roof!.insulation_location).toBe(thickness ? 'at_rafters' : undefined);
  });

  it('a loft made a vaulted ceiling converts with the U-value the notice asks for', () => {
    const store = bungalow();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, hemieSettings: { ...store.getState().complianceSettings.hemieSettings, HEMIE_construction_unheated_pitched_roof: JSON.stringify({ insulation_location: 'unknown' }) } } });
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 });
    set(store, { use: 'vaulted' });
    type(store, { u_value: 0.3 });
    const { errors, roof } = convert(store, 'unheated_pitched_roof');
    expect(errors).toEqual([]);
    expect(roof).not.toHaveProperty('joist_depth');
  });

  it('slopes whose "Unheated pitched roof" is set to No convert with the U-value the run asks for', () => {
    const values = { insulation_location: 'at_joists', insulation_thickness: 150 };
    const store = bungalow();
    type(store, values);
    setHeated(store);
    const asks = [expect.stringContaining('a U-value: HEM:EPC has no default for a vaulted ceiling')];
    expect(convert(store, 'unheated_pitched_roof').errors).toEqual(asks);
    type(store, { u_value: 0.3 });
    expect(convert(store, 'unheated_pitched_roof').errors).toEqual([]);
  });

  // The converter enters a location the slopes state as At rafters, as the open corrects it.
  it.each([
    ['no location', {}, 'Unknown', false], ['no location, with a thickness', { insulation_thickness: 150 }, 'Unknown', false],
    ['at the rafters', { insulation_location: 'at_rafters' }, 'Warm', false], ['at the rafters, with a thickness', { insulation_location: 'at_rafters', insulation_thickness: 150 }, 'Warm', false],
    ['at the joists', { insulation_location: 'at_joists' }, 'Warm', true], ['not known', { insulation_location: 'unknown' }, 'Warm', true],
  ])('a saved vaulted ceiling with a U-value, insulated %s, gives one HEM input as saved and opened', (_, values, roofType, corrected) => {
    for (const hand of [false, true]) {
      const store = bungalow();
      // By the roof's Use, and by "Unheated pitched roof" on slopes of a loft roof.
      if (hand) setHeated(store);
      else set(store, { use: 'vaulted' });
      type(store, { u_value: 0.3, ...values });
      const saved = saveAs19(store);
      const { store: opened, notices } = reopen(saved);
      expect(notices.join('\n').includes('to At rafters, because the insulation of a heated slope is in the slope')).toBe(corrected);
      const before = input(saved);
      expect(JSON.stringify(before)).toContain(`"${roofType} Pitched (Unheated)"`);
      expect(input(opened.getState().generateCSV())).toEqual(before);
    }
  });

  it('a saved vaulted ceiling with a joist depth loses only that on open: HEM:EPC reads no detail of a roof with a U-value', () => {
    const store = bungalow();
    set(store, { use: 'vaulted' });
    type(store, { u_value: 0.3, joist_depth: 100 });
    const saved = saveAs19(store);
    const { store: opened, notices } = reopen(saved);
    expect(notices.join('\n')).toContain('Roof 1: the loft details set on the slopes (joist depth 100 mm) are left out, because a heated roof does not use them.');
    const [before, after] = [input(saved), input(opened.getState().generateCSV())].map((json) => JSON.stringify(json));
    expect(before).toContain('"joist_depth":100');
    expect(after).toBe(before!.replace(/,"joist_depth":100(\.0)?|"joist_depth":100(\.0)?,/, ''));
  });

  it('a room\'s slopes at the rafters give the HEM input of a blank location, as saved and opened', () => {
    for (const values of [{}, { u_value: 0.3 }, { insulation_thermal_conductivity: 0.03 }, { insulation_thickness: 150 }]) {
      const stating = (location: Record<string, unknown>) => {
        const store = bungalow();
        set(store, ROOM);
        type(store, { ...values, ...location });
        return saveAs19(store);
      };
      const rafters = stating({ insulation_location: 'at_rafters' });
      expect(input(rafters)).toEqual(input(stating({})));
      const { store: opened, notices } = reopen(rafters);
      expect(notices).toEqual([]);
      expect(input(opened.getState().generateCSV())).toEqual(input(rafters));
    }
  });

  /** The store's roof with no tags, as slopes drawn by hand. */
  const byHand = (store: Store) => store.setState({ elementsById: Object.fromEntries(Object.entries(store.getState().elementsById).map(([id, e]) => {
    const { hemie_bundle: _, ...extra } = (e.extra_json ?? {}) as Record<string, unknown>;
    return [id, { ...e, extra_json: extra }];
  })) as never });
  /** Walls of a room in the roof, drawn by hand under the slopes: as the Roof tool draws them. */
  const drawAtticWalls = (store: Store) => {
    const drawn = bungalow();
    set(drawn, ATTIC);
    byHand(drawn);
    store.getState().addElements(Object.values(drawn.getState().elementsById)
      .filter((e) => e.coordinates?.length === 2 && e.coordinates[0]!.z === 1).map(({ id: _, ...e }) => ({ ...e, name: `Attic ${e.name}`, zoneId: store.getState().zones[0]!.id })) as never);
  };
  const ATTIC: Partial<RoofParameters> = { use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.27 };

  it('slopes set to No before the attic walls are drawn convert as a room, with their thickness', () => {
    const store = bungalow();
    type(store, { insulation_location: 'at_rafters', insulation_thickness: 150 });
    const ids = slopesOf(store).map((m) => m.id);
    byHand(store);
    store.getState().updateElementsBulk(Object.fromEntries(ids.map((id) => [id, { is_unheated_pitched_roof: false }])));
    drawAtticWalls(store);
    const room = convert(store, 'heated_pitched_roof');
    expect(room.errors).toEqual([]);
    expect(room.roof).toMatchObject({ insulation_thickness: 150 });
    expect(room.roof).not.toHaveProperty('insulation_location');
  });

  it.each([['at_rafters', 150], ['at_joists', undefined]])('a roof with Use Vaulted ceiling and a loft\'s insulation (%s), over attic walls drawn by hand, converts once opened', (location, thickness) => {
    const store = bungalow();
    set(store, { use: 'vaulted' });
    type(store, { insulation_location: location, insulation_thickness: 150, u_value: 0.3 });
    drawAtticWalls(store);
    // The converter reads a room there: a loft's location is refused as saved.
    const refused = expect.stringContaining('does not take for a heated pitched roof. Remove the insulation location.');
    expect(convert(store, 'heated_pitched_roof').errors).toEqual(location === 'at_rafters' ? [] : [refused, refused]);
    const { store: opened } = reopen(saveAs19(store));
    expect(slopesOf(opened).map((m) => [m.extra_json!.insulation_location, m.extra_json!.insulation_thickness])).toEqual([['at_rafters', thickness], ['at_rafters', thickness]]);
    expect([...convert(opened, 'heated_pitched_roof').errors, ...convert(opened, 'unheated_pitched_roof').errors]).toEqual([]);
  });

  it('a T plan of rooms with no roof tags: every heated slope opens at the rafters, and the converter refuses no location', () => {
    const { store } = reopen(readFileSync(here('../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/t_room_gables_hip_end.csv'), 'utf8'));
    const slopes = Object.values(store.getState().elementsById).filter((e) => e.name.endsWith(' slope')).map((e) => e.id);
    byHand(store);
    const asSaved = convert(store, 'heated_pitched_roof').errors;
    store.getState().updateElementsBulk(Object.fromEntries(slopes.map((id) => [id, { extra_json: { ...store.getState().elementsById[id]!.extra_json, insulation_location: 'at_joists', insulation_thickness: 150 } }])));
    const { store: opened } = reopen(saveAs19(store));
    const now = Object.values(opened.getState().elementsById).filter((e) => e.name.endsWith(' slope'));
    expect(now.map((e) => [e.extra_json!.insulation_location, e.extra_json!.insulation_thickness])).toEqual(slopes.map(() => ['at_rafters', undefined]));
    expect(slopes).toHaveLength(6);
    expect(convert(opened, 'heated_pitched_roof').errors).toEqual(asSaved);
  });

  it.each([['not known', 'unknown'], ['blank', undefined]])('a loft at the joists made a vaulted ceiling is warm, whatever the Fabric default (%s)', (_, location) => {
    const store = bungalow();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, hemieSettings: { ...store.getState().complianceSettings.hemieSettings, HEMIE_construction_unheated_pitched_roof: JSON.stringify(location ? { insulation_location: location } : {}) } } });
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150 });
    set(store, { use: 'vaulted' });
    type(store, { u_value: 0.3 });
    const { errors, roof, roofTypes } = convert(store, 'unheated_pitched_roof');
    expect(errors).toEqual([]);
    expect(roof!.insulation_location).toBe('at_rafters');
    expect(roofTypes).toEqual(['Warm Pitched (Unheated)']);
  });

  it.each([['not known', 'unknown', 'Unknown'], ['at the joists', 'at_joists', 'Cold']])('a loft at the joists made a room and a loft again follows the Fabric default (%s), and takes the thickness the notice asks for', (_, location, roofType) => {
    const store = bungalow();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, hemieSettings: { ...store.getState().complianceSettings.hemieSettings, HEMIE_age_band: 'C', HEMIE_construction_unheated_pitched_roof: JSON.stringify({ insulation_location: location }) } } });
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150 });
    set(store, ROOM);
    set(store, { use: undefined });
    expect(currentUndoToast()?.message).toContain('(At rafters) is left out, because it was for the heated slopes. Set the insulation of the slopes.');
    const back = convert(store, 'unheated_pitched_roof');
    expect(back).toMatchObject({ errors: [], roofTypes: [`${roofType} Pitched (Unheated)`], roof: { insulation_location: location } });
    // U 2.3 is the value Vulcan gives a roof with no insulation.
    expect(back.roof).not.toHaveProperty('u_value');
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150 });
    expect(convert(store, 'unheated_pitched_roof')).toMatchObject({ errors: [], roof: { insulation_location: 'at_joists', insulation_thickness: 150 } });
  });

  it.each([['the roof\'s Use', true], ['"Unheated pitched roof"', false]])('a loft made a vaulted ceiling by %s: the U-value each notice asks for converts, in the edit and on open', (_, byUse) => {
    const ask = 'Enter the U-value of the slopes.';
    const joists = { insulation_location: 'at_joists', insulation_thickness: 150 };
    const store = bungalow();
    type(store, joists);
    store.getState().saveToHistory('typed');
    if (byUse) set(store, { use: 'vaulted' });
    else setHeated(store);
    expect(currentUndoToast()?.message).toContain(ask);
    // As an earlier editor saved it.
    type(store, joists);
    const { store: opened, notices } = reopen(saveAs19(store));
    expect(notices.join('\n')).toContain(ask);
    expect(convert(opened, 'unheated_pitched_roof').errors).toEqual([expect.stringContaining('a U-value')]);
    type(opened, { u_value: 0.3 });
    expect(convert(opened, 'unheated_pitched_roof')).toMatchObject({ errors: [], roof: { insulation_location: 'at_rafters' } });
  });

  it('a slope of a room whose "Unheated pitched roof" is set to No converts', () => {
    const store = bungalow();
    set(store, ROOM);
    const [slope] = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('slope:'));
    const choose = (unheated: boolean) => store.getState().updateElement(slope!.id, { is_unheated_pitched_roof: unheated } as never);
    choose(true);
    store.getState().updateElement(slope!.id, { extra_json: { ...store.getState().elementsById[slope!.id]!.extra_json, insulation_location: 'at_joists', insulation_thickness: 150 } });
    store.getState().saveToHistory('typed');
    choose(false);
    expect(currentUndoToast()?.message).toContain('because it was the insulation of the loft. Set the insulation of the slope.');
    expect(convert(store, 'heated_pitched_roof').errors).toEqual([]);
  });

  it('a U-value typed for the loft is the room slopes\' until the assessor enters theirs', () => {
    const store = bungalow();
    type(store, { u_value: 0.16 });
    set(store, ROOM);
    expect(currentUndoToast()?.message).toContain('Enter the U-value of the slopes.');
    expect(convert(store, 'heated_pitched_roof')).toMatchObject({ errors: [], roof: { u_value: 0.16 } });
    type(store, { u_value: 0.3 });
    expect(convert(store, 'heated_pitched_roof')).toMatchObject({ errors: [], roof: { u_value: 0.3 } });
  });

  it('a room shorter than its roof made a loft again has the insulation set over the loft', () => {
    const store = bungalow();
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150 });
    set(store, { ...ROOM, roomLength: 3 });
    const over = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('loft:'));
    expect(over.length).toBeGreaterThan(0);
    store.getState().updateElementsBulk(Object.fromEntries(over.map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_location: 'at_joists', insulation_thickness: 200 } }])));
    set(store, { use: undefined, roomLength: undefined });
    expect(convert(store, 'unheated_pitched_roof')).toMatchObject({ errors: [], roof: { insulation_location: 'at_joists', insulation_thickness: 200 } });
  });

  it('a room made a flat roof converts, and takes the insulation the notice asks for', () => {
    const store = bungalow();
    set(store, ROOM);
    type(store, { insulation_thickness: 150, internal_finish_thickness: 15 });
    set(store, { use: undefined, flat: true });
    expect(currentUndoToast()?.message).toContain('because it was the insulation of the slopes. Set the insulation of the flat roof.');
    const flat = convert(store, 'flat_roof');
    expect(flat.errors).toEqual([]);
    expect(flat.roof).not.toHaveProperty('insulation_thickness');
    type(store, { insulation_location: 'above_joists', insulation_thickness: 120 });
    expect(convert(store, 'flat_roof')).toMatchObject({ errors: [], roof: { insulation_location: 'above_joists', insulation_thickness: 120 } });
  });

  it('a room an earlier editor saved with its loft\'s fields is refused as saved, converts once opened, and then opens with no notice', () => {
    const store = bungalow();
    set(store, ROOM);
    type(store, { insulation_location: 'at_joists', insulation_thickness: 150, joist_depth: 100 });
    expect(convert(store, 'heated_pitched_roof').errors).toContainEqual(expect.stringContaining('Remove the insulation location'));
    const opened = createGeometryStore({ schemaPort: EXISTING });
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), 19));
    expect(notices.join('\n')).toContain('Roof 1: the insulation location of the slopes changed from At joists to At rafters, because the insulation of a heated slope is in the slope.\nRoof 1: the loft insulation set on the slopes (insulation thickness 150 mm, joist depth 100 mm) is left out, because it was the insulation of the loft. Set the insulation of the slopes.');
    expect(convert(opened, 'heated_pitched_roof').errors).toEqual([]);
    // The fix the line names: the thickness the assessor sets is the one the room's slopes take.
    type(opened, { insulation_thickness: 90 });
    expect(convert(opened, 'heated_pitched_roof')).toMatchObject({ errors: [], roof: { insulation_thickness: 90 } });
    expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
  });
});
