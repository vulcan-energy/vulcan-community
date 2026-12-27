// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import epc from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import fhs from '../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { formatGeometryCsvField } from '../../../../geometry-document/src/geometryCsvSections';
import { parseCsvLine } from '../../geometry/io/csvSectionRows';
import { EXPECTED_SECTION_HEADERS, extraColumnsOnOpen, readsFieldColumns } from '../../geometry/io/geometryCsvLayouts';
import type { GeometrySchemaMode, GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

// Open asks the target's schema which fields an element type takes. The canonical port reads a model type other
// than FHS from the schema it loads for Core: here the HEM:EPC one, as the host loads it for an EPC target.
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhs : epc) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(resetGeometrySchemaAssetsForTests);

// A building element row may state a field in its own column (u_value, areal_heat_capacity, ...):
// the converter reads that column before extra_json. Open keeps it, in extra_json, so Save does not
// drop it. The CLI's existing-building fixture states its door's fabric this way.
const fixture = readFileSync(join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv'), 'utf8');
const PIN = 'TargetBundleId,python-epc-0.13.2-6367f1ec-18032feb';
const pinned = fixture.replace(/^(Metadata[^\n]*\n)/, `$1${PIN}\n`);
// The host's HEM:EPC rules for an existing building (editorTargetRules, the HEM:EPC target's heat capacity).
const EPC_HEAT_CAPACITY = { classes: 'full_depth' as const, numberTypes: 'all' as const };
const epcRules = (settings: Readonly<Record<string, unknown>>) => ({
  requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const, targetLabel: 'HEM:EPC 0.13.2', constructionBands: settings.IsExistingBuilding === true, arealHeatCapacity: EPC_HEAT_CAPACITY,
});
const EPC_PORT = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core' as const, targetRules: epcRules };
const open = (csv: string, epc: boolean) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, ...(epc ? { schemaPort: EPC_PORT, arealHeatCapacityForPin: () => EPC_HEAT_CAPACITY } : {}) });
  const { notices, warnings } = store.getState().loadFromCSV(csv);
  const door = Object.values(store.getState().elementsById).find((e) => e.name === 'Front Door')!;
  return { store, door: door.extra_json as Record<string, unknown>, notice: [...warnings, ...notices].join('\n') };
};

describe('an element row that states a field in its own column', () => {
  it('keeps the value on HEM:EPC, and Save writes it in extra_json', () => {
    const { store, door, notice } = open(pinned, true);
    expect(door).toEqual({ solar_absorption_coeff: 0.6, areal_heat_capacity: 50000, mass_distribution_class: 'IE: Mass divided over internal and external side', u_value: 1 });
    // The one value the save deletes: the zone's column, which the editor has no field for.
    expect(notice).toContain('Saving the model will delete 1 value this file holds. Check it before you save.\nZone 1: the frac_convective_heating column (0.9) is left out, because Vulcan has no field for this column.');
    const reopened = open(store.getState().generateCSV(), true);
    expect(reopened.door).toMatchObject(door);
    expect(reopened.notice).not.toContain('Front Door');
  });

  it('on HEM:FHS 1.0.0a7 fits the stated number to its class, and writes in no template value over it', () => {
    const { door, notice } = open(fixture, false);
    expect(door.areal_heat_capacity).toBe('Very light');
    expect(door.u_value).toBe(1);
    expect(notice).toContain('Front Door heat capacity per area changed from 50000 to Very light');
    expect(notice).not.toMatch(/Front Door: [^\n]*heat capacity/);
  });
});

// The port follows the store's pin, as bindHemTargetSchemaStore binds the host's: the file's pin is set during open. The
// host reads a HEM:EPC target's schema as the 'core' model type.
const followingStore = (port: (mode: () => GeometrySchemaMode) => GeometrySchemaPort = (mode) => ({
  ...canonicalGeometrySchemaPort, targetSchemaMode: mode, targetRules: (settings) => (mode() === 'core' ? epcRules(settings) : undefined),
})) => {
  let mode: GeometrySchemaMode = 'fhs';
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port(() => mode), arealHeatCapacityForPin: (pin) => (pin.includes('epc') ? EPC_HEAT_CAPACITY : undefined) });
  store.subscribe((state) => { mode = state.targetBundleId?.includes('epc') ? 'core' : 'fhs'; });
  return store;
};
const opaqueFields = (mode: GeometrySchemaMode) => Object.keys(canonicalGeometrySchemaPort.getElementSubschema(mode, 'BuildingElementOpaque')?.properties ?? {});
/** The door's row with one more column, a field the FHS schema takes on an opaque element and the HEM:EPC one does not. */
const withFhsOnlyColumn = (csv: string) => {
  const fhsOnly = opaqueFields('fhs').find((key) => !opaqueFields('core').includes(key) && !csv.includes(key))!;
  expect(fhsOnly).toBeDefined();
  const out = csv.replace(/(\nName,Zone,Type,area,pitch[^\n]*,u_value,extra_json)\n/, `$1,${fhsOnly}\n`).replace(/(\nFront Door,[^\n]*)\n/, '$1,1\n');
  expect(out).toContain(`,${fhsOnly}\n`);
  return { csv: out, fhsOnly };
};
const doorOf = (store: ReturnType<typeof createGeometryStore>) =>
  Object.values(store.getState().elementsById).find((e) => e.name === 'Front Door')!.extra_json as Record<string, unknown>;
const notUsed = (column: string, value: string, door = 'Front Door', target = 'HEM:EPC 0.13.2') => `${door}: the ${column} column (${value}) is left out, because ${target} does not use this column on this element`;

describe('the columns an element row adds, by the target the file pins', () => {
  it('a HEM:EPC file opened while FHS is selected: the door keeps what HEM:EPC takes, and drops what only FHS takes', () => {
    const store = followingStore();
    const { csv, fhsOnly } = withFhsOnlyColumn(pinned);
    const { warnings } = store.getState().loadFromCSV(csv);
    expect(doorOf(store)).toMatchObject({ solar_absorption_coeff: 0.6, areal_heat_capacity: 50000 });
    expect(doorOf(store)).not.toHaveProperty(fhsOnly);
    expect(warnings.join('\n')).toContain(notUsed(fhsOnly, '1'));
  });

  it('an FHS file opened while HEM:EPC is selected: the door keeps what FHS takes, and drops what only HEM:EPC takes', () => {
    const store = followingStore();
    store.getState().loadFromCSV(pinned);
    const { csv, fhsOnly } = withFhsOnlyColumn(fixture);
    const { warnings } = store.getState().loadFromCSV(csv);
    expect(doorOf(store)).toMatchObject({ [fhsOnly]: 1 });
    expect(doorOf(store)).not.toHaveProperty('solar_absorption_coeff');
    expect(warnings.join('\n')).toContain(notUsed('solar_absorption_coeff', '0.6', 'Front Door', 'this HEM version'));
  });

  // A port whose target schema loads when the test says, as on the first open after start or a target switch.
  const loadingPort = () => {
    let loaded = false;
    let settle: (loads: boolean) => void = () => {};
    const loading = new Promise<boolean>((resolve) => { settle = resolve; });
    const port = (mode: () => GeometrySchemaMode): GeometrySchemaPort => ({
      ...canonicalGeometrySchemaPort, targetSchemaMode: mode, targetRules: (settings) => (mode() === 'core' ? epcRules(settings) : undefined),
      preload: async () => {
        if (!(await loading)) throw new Error('offline');
        loaded = true;
      },
      getRootSchema: (m) => (loaded ? canonicalGeometrySchemaPort.getRootSchema(m) : null),
      getElementSubschema: (m, type, subtype) => (loaded ? canonicalGeometrySchemaPort.getElementSubschema(m, type, subtype) : null),
    });
    return { port, settle };
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('checks them once the schema loads, by element, after a rename, and puts back the extra_json value a column replaced', async () => {
    const { port, settle } = loadingPort();
    const store = followingStore(port);
    const { csv: withColumn, fhsOnly } = withFhsOnlyColumn(pinned);
    // The door's extra_json states the field the column also states.
    const csv = withColumn.replace(/(\nFront Door,[^\n]*,)(,1)\n/, `$1"{""${fhsOnly}"":""saved""}"$2\n`);
    expect(csv).toContain(`{""${fhsOnly}"":""saved""}`);
    store.getState().loadFromCSV(csv);
    expect(doorOf(store)).toMatchObject({ [fhsOnly]: 1 });
    const door = Object.values(store.getState().elementsById).find((e) => e.name === 'Front Door')!;
    store.getState().updateElement(door.id, { name: 'Back Door' });
    settle(true);
    await vi.waitFor(() => expect(store.getState().lateLoadNotice).toContain(`Saving the model will delete 1 value this file holds. Check it before you save.\n${notUsed(fhsOnly, '1', 'Back Door')}.`));
    expect(store.getState().elementsById[door.id]!.extra_json).toMatchObject({ [fhsOnly]: 'saved', solar_absorption_coeff: 0.6 });
  });

  it('says so when the schema cannot load, and keeps the columns', async () => {
    const { port, settle } = loadingPort();
    const store = followingStore(port);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    store.getState().loadFromCSV(pinned);
    settle(false);
    await vi.waitFor(() => expect(store.getState().lateLoadNotice).toMatch(/^Vulcan could not check \d+ values this file holds\. Check your connection, then open the model again\.\n/));
    expect(store.getState().lateLoadNotice).toContain('Front Door: the solar_absorption_coeff column (0.6) is not checked, because Vulcan could not load the rules of HEM:EPC 0.13.2');
    expect(doorOf(store)).toMatchObject({ solar_absorption_coeff: 0.6 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not load'), expect.objectContaining({ message: 'offline' }));
    warn.mockRestore();
  });

  it('a file opened twice while the schema loads: the line comes once', async () => {
    const { port, settle } = loadingPort();
    const store = followingStore(port);
    const { csv, fhsOnly } = withFhsOnlyColumn(pinned);
    store.getState().loadFromCSV(csv);
    store.getState().loadFromCSV(csv);
    settle(true);
    await vi.waitFor(() => expect(store.getState().lateLoadNotice).toContain(notUsed(fhsOnly, '1')));
    await settled();
    expect(store.getState().lateLoadNotice!.split(notUsed(fhsOnly, '1'))).toHaveLength(2);
  });

  it('keeps a value the user changed while the schema loaded, and names a column whose element went', async () => {
    const { port, settle } = loadingPort();
    const store = followingStore(port);
    const { csv, fhsOnly } = withFhsOnlyColumn(pinned);
    store.getState().loadFromCSV(csv);
    const door = Object.values(store.getState().elementsById).find((e) => e.name === 'Front Door')!;
    store.getState().updateElement(door.id, { extra_json: { ...door.extra_json, [fhsOnly]: 2 } } as never);
    const window = Object.values(store.getState().elementsById).find((e) => e.name === 'Window')!;
    store.getState().removeElement(window.id);
    settle(true);
    await vi.waitFor(() => expect(store.getState().lateLoadNotice).toContain('Window: the security_risk column (FALSE) is not checked, because its element is no longer in the model'));
    expect(store.getState().elementsById[door.id]!.extra_json).toMatchObject({ [fhsOnly]: 2 });
    expect(store.getState().lateLoadNotice).not.toContain(fhsOnly);
  });

  it('checks nothing in a host with no schema', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { csv, fhsOnly } = withFhsOnlyColumn(pinned);
    const { warnings } = store.getState().loadFromCSV(csv);
    expect(doorOf(store)).toMatchObject({ [fhsOnly]: 1 });
    expect(warnings.join('\n')).not.toContain(fhsOnly);
    expect(store.getState().lateLoadNotice ?? '').not.toContain(fhsOnly);
  });
});

// A model with a row in every section, each section given a column Vulcan does not write
// (zz_extra = 7) on its first row, and each element section a field its type takes (u_value = 7).
const everySection = readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/epc_full_input/new_build/cooling_pv_diverter_shading.csv'), 'utf8');
const SECTIONS = new Set([...Object.keys(EXPECTED_SECTION_HEADERS), 'Zone']);
const ELEMENT_SECTIONS = new Set(['Exposed Elements', 'Window Elements', 'Ground Elements', 'Non-Exposed Elements']);
const withExtraColumn = (csv: string) => {
  const lines = csv.split('\n');
  const firstRows: Array<{ section: string; name: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]!);
    if (!SECTIONS.has(cells[0]!) || cells.slice(1).some((c) => c.trim())) continue;
    const headers = parseCsvLine(lines[i + 1]!);
    const row = parseCsvLine(lines[i + 2]!);
    while (row.length < headers.length) row.push('');
    // A retired column too, on a pipe (a field section) and a light, and a placement column a partition's section
    // does not have, which is the drawing's: open lists each as an update.
    const added: Record<string, string> = { zz_extra: '7', ...(ELEMENT_SECTIONS.has(cells[0]!) ? { u_value: '7' } : {}),
      ...({ 'Water Pipework': { 'simplified pipework': 'TRUE' }, Lighting: { 'simplified lighting': 'TRUE' }, 'Non-Exposed Elements': { orientation360: '90' } } as Record<string, Record<string, string>>)[cells[0]!] };
    lines[i + 1] = [...headers, ...Object.keys(added)].map(formatGeometryCsvField).join(',');
    lines[i + 2] = [...row.slice(0, headers.length), ...Object.values(added)].map(formatGeometryCsvField).join(',');
    firstRows.push({ section: cells[0]!, name: row[headers.indexOf('Name')]! });
  }
  return { csv: lines.join('\n'), firstRows };
};

// The converter reads an extra column of these sections as the row's field: the probe of every section on FHS a9,
// a7 and HEM:EPC showed it; no test here runs the converter, so this test takes the list from readsFieldColumns.
it('keeps or lists a column Vulcan does not write, in every section', () => {
  const { csv, firstRows } = withExtraColumn(everySection);
  expect(new Set(firstRows.map((r) => r.section))).toEqual(SECTIONS);
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const { warnings, notices } = store.getState().loadFromCSV(csv);
  const lost = warnings.find((w) => w.startsWith('Saving the model will delete')) ?? '';
  const updates = notices.join('\n');
  for (const { section, name } of firstRows) {
    const line = `${name}: the zz_extra column (7) is left out, because Vulcan has no field for this column`;
    const element = Object.values(store.getState().elementsById).find((e) => e.name === name);
    if (section === 'Water Pipework' || section === 'Lighting') {
      expect(updates, section).toContain(`${name}: the simplified ${section === 'Lighting' ? 'lighting' : 'pipework'} column (TRUE) is left out, because Vulcan no longer uses this column`);
      expect(element?.extra_json ?? {}, section).not.toHaveProperty(['simplified pipework']);
    }
    if (section === 'Non-Exposed Elements') {
      expect(updates).toContain(`${name}: the orientation360 column (90) is not needed, because Vulcan takes this value from the drawing`);
    }
    if (ELEMENT_SECTIONS.has(section)) {
      // Only a field the element's type takes: the converter reads no other column of a building element.
      expect(element?.extra_json, `${section} ${name}`).toMatchObject({ u_value: 7 });
      expect(lost, section).toContain(notUsed('zz_extra', '7', name, 'this HEM version'));
    } else if (readsFieldColumns(section)) {
      expect(element?.extra_json, `${section} ${name}`).toMatchObject({ zz_extra: 7 });
      expect(lost, section).not.toContain(line);
    } else {
      expect(lost, section).toContain(line);
    }
  }
});

describe('extraColumnsOnOpen', () => {
  it('types a cell as the converter does: a name column is text, a number too large is text', () => {
    const { extraJson } = extraColumnsOnOpen('Wet Emitters', { Name: 'R1', extra_json: '{}', host_element: '12', n: '1e400', c: '0.5', fancy: 'TRUE' });
    expect(JSON.parse(extraJson!)).toEqual({ host_element: '12', n: '1e400', c: 0.5, fancy: true });
  });
  it('keeps a field column over its extra_json value, with the value it replaced', () => {
    const { extraJson, kept } = extraColumnsOnOpen('Exposed Elements', { Name: 'W', extra_json: '{"u_value":0.3}', u_value: '0.2', age_band: 'B' });
    expect(JSON.parse(extraJson!)).toEqual({ u_value: 0.2, age_band: 'B' });
    expect(kept).toEqual([{ column: 'u_value', value: '0.2', before: { value: 0.3 } }, { column: 'age_band', value: 'B' }]);
  });
  it("lists a floor's pitch as lost: the converter reads it from its column only", () => {
    expect(extraColumnsOnOpen('Ground Elements', { Name: 'F', extra_json: '{}', pitch: '180' }).dropped).toEqual([{ column: 'pitch', value: '180', fate: 'lost' }]);
  });
});
