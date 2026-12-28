// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What opening a saved model does with a window's security risk (`securityRisksOnOpen`, the one owner), over every
// target, home, place, stored value and file version: the app's open and the command line's on the same file, each
// converted by the real model WASM. Worked out by hand here: the value the release of 22 December 2026 sent, and the
// one the window's storey in the building gives. A line shows exactly where the two differ, and only a value the
// assessor chose stays in the model.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import defaultsText from '../../../../data/defaults/defaults_template.json?raw';
import epcDefaultsText from '../../../../data/defaults/defaults_template_epc.json?raw';
import { loadCommunitySchemaText } from '../../../geometry-editor/src/communitySchemaAssets';
import { parseCsvSections } from '../../../../packages/geometry-editor/src/geometry/io/csvSectionRows';
import { withWriterRow } from '../../../../packages/geometry-editor/src/geometry/io/openFixes';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource } from '../../../../packages/geometry-editor/src/lib/geometrySchemaPort';
import { groundFloors } from '../../../../packages/geometry-editor/src/lib/dwellingStorey';
import { setGroundFloorRule, type GroundFloorRule } from '../../../../packages/geometry-editor/src/lib/groundFloorRule';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { fakeGroundFloor } from '../../../../packages/geometry-editor/src/lib/__tests__/fakeGroundFloor';
import { savedCsvOnOpen } from '../../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';

type Wasm = Awaited<ReturnType<typeof loadModelWasm>>;
const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}.csv`, import.meta.url)), 'utf8');
/** The mark of an assessor's pick, and the one that the release of 22 December 2026 put on its own fills as well as on picks. */
const PICKED = '_security_risk_chosen';
const OLD_MARK = '_window_security_risk_user_override';

const TARGETS = {
  'HEM:FHS': { profile: 'fhs', settings: 'epc_new_build' },
  'HEM:EPC new build': { profile: 'epc', settings: 'epc_new_build' },
  'HEM:EPC existing': { profile: 'epc', settings: 'epc_existing_building' },
} as const;
type Target = keyof typeof TARGETS;
/**
 * A home as drawn, and its ventilation zone base height, which the file states or leaves blank (null). `storeys`: the canvas floors it has, the lowest
 * first (0 is F1). `from`: the lower of the two storeys the window is on. `ground`: the canvas floor that is the building's ground floor. `released`:
 * the one the release of 22 December 2026 took on an existing building, by hand: the floor over a basement less the base height in storeys of 2.45 m
 * (-2.4 m is one storey down, 4.9 m two up), else less the storey of dwelling less 1.
 */
const HOMES = {
  'house': { type: 'house', storey: undefined, storeys: [0, 1], from: 0, base: 0, ground: 0, released: 0 },
  'house, base -2.4 m': { type: 'house', storey: undefined, storeys: [0, 1], from: 0, base: -2.4, ground: 0, released: 1 },
  'house, base blank': { type: 'house', storey: undefined, storeys: [0, 1], from: 0, base: null, ground: 0, released: 0 },
  'house with a basement': { type: 'house', storey: undefined, storeys: [-1, 0], from: -1, base: -2.4, ground: 0, released: 1 },
  'house over a basement, base 0': { type: 'house', storey: undefined, storeys: [-1, 0, 1], from: 0, base: 0, ground: 0, released: 0 },
  'house over a basement, base -2.4 m': { type: 'house', storey: undefined, storeys: [-1, 0, 1], from: 0, base: -2.4, ground: 0, released: 1 },
  'house over a basement, base blank': { type: 'house', storey: undefined, storeys: [-1, 0, 1], from: 0, base: null, ground: 0, released: 0 },
  // Its walls start 2.4 m below the ground: F2 stands on the ground.
  'house with its basement drawn on F1': { type: 'house', storey: undefined, storeys: [0, 1, 2], from: 1, base: 0, ground: 1, released: 1 },
  'maisonette, storey 1': { type: 'maisonette', storey: 1, storeys: [0, 1], from: 0, base: 0, ground: 0, released: 0 },
  'maisonette, storey 1, with a basement': { type: 'maisonette', storey: 1, storeys: [-1, 0], from: -1, base: -2.4, ground: 0, released: 1 },
  'maisonette, storey 1, over a basement, base 0': { type: 'maisonette', storey: 1, storeys: [-1, 0, 1], from: 0, base: 0, ground: 0, released: 0 },
  'maisonette, storey 1, over a basement, base -2.4 m': { type: 'maisonette', storey: 1, storeys: [-1, 0, 1], from: 0, base: -2.4, ground: 0, released: 1 },
  'flat, storey 1, base blank': { type: 'flat', storey: 1, storeys: [0, 1], from: 0, base: null, ground: 0, released: 0 },
  'flat, storey 1, over a basement, base blank': { type: 'flat', storey: 1, storeys: [-1, 0, 1], from: 0, base: null, ground: 0, released: 0 },
  'upper maisonette, storey 3, drawn on F1': { type: 'maisonette', storey: 3, storeys: [0, 1], from: 0, base: 4.9, ground: -2, released: -2 },
  'upper flat, storey 3, drawn on F1, base blank': { type: 'flat', storey: 3, storeys: [0, 1], from: 0, base: null, ground: -2, released: -2 },
  'upper maisonette, storey 3, drawn on F3': { type: 'maisonette', storey: 3, storeys: [2, 3], from: 2, base: 4.9, ground: 0, released: 0 },
  'upper flat, storey 3, drawn on F3, base blank': { type: 'flat', storey: 3, storeys: [2, 3], from: 2, base: null, ground: 0, released: 0 },
} as const;
type Home = keyof typeof HOMES;
/** The window's storey and its wall's, counted from the lower of its two, as the file holds them. An earlier editor moved a window to another wall and left it on its old storey. */
const PLACES = { 'on the lower storey': [0, 0], 'on the upper storey': [1, 1], 'drawn below its wall': [0, 1], 'drawn above its wall': [1, 0] } as const;
type Place = keyof typeof PLACES;
/**
 * The value the file holds, and its mark. An earlier editor filled in Yes on F1 and No on every other floor, a window copied to another storey
 * kept its value, and a blank took the defaults template's No with a mark: so any value can hold the old mark with no pick. A batch edit or a
 * Scenarios edit of a file that nobody opened since puts the new mark in an old file.
 */
const STORED = {
  Yes: [true, null], No: [false, null], 'Yes, old mark': [true, OLD_MARK], 'No, old mark': [false, OLD_MARK], 'Yes, picked': [true, PICKED], 'No, picked': [false, PICKED], blank: undefined,
} as const;
type Stored = keyof typeof STORED;
/** The version rows. Before version 5 a HEM:FHS file took the defaults template's No for a blank; before version 3 no file held a mark. */
const FILES = { 'version 6': 'VulcanCsvVersion,6', 'version 3': 'VulcanCsvVersion,3', 'before the mark': 'VulcanCsvVersion,2\nProvenanceMarkers,2', 'no version rows': '' } as const;
type File = keyof typeof FILES;

const files = new Map<string, string>();
/** The wall of canvas floor `level` on side `side`: 0 is the south one, which holds the window. */
const wallOn = (level: number, side: number) => `Wall F${level + 1}-${side}`;
/** A home as the release saved it, with one window. */
function saved(target: Target, home: Home, place: Place, stored: Stored, file: File): string {
  const { profile, settings } = TARGETS[target];
  const pin = (profile === 'epc' ? `TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n` : '')
    + (target === 'HEM:EPC existing' ? 'HEMIE_construction_window,"{""frame_material"":""wood or PVC"",""glazing_type"":""single""}"\n' : '');
  const { storey, storeys, from, base } = HOMES[home];
  const [low, top] = [storeys[0], storeys.at(-1)!];
  const sunk = home === 'house with its basement drawn on F1';
  const basement = sunk || low < 0;
  /** The height of a canvas floor over the ground. */
  const z = (level: number) => 2.4 * (sunk ? level - 1 : level);
  const doorOn = basement ? low + 1 : low;
  // Off the existing-building target the schema loaded here asks only a flat for its storey, so the maisonette is a flat of two storeys.
  const type = target !== 'HEM:EPC existing' && storey ? 'flat' : HOMES[home].type;
  const [at, on] = PLACES[place];
  const key = [target, home, place].join();
  if (!files.has(key)) {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port(target) });
    const state = () => store.getState();
    state().loadFromCSV(fixture(settings).replace(/^(Metadata.*\n)/, `$1${pin}`).replace(/^General_build_type,.*$/m, `General_build_type,${type}${storey ? `\nGeneral_storey_of_dwelling,${storey}` : ''}`)
      .replace(/^General_storeys_in_dwelling,1/m, `General_storeys_in_dwelling,${storeys.length}`));
    const kept = new Set(['System', 'Appliance', 'HotWaterDemand', 'Lighting']);
    const zoneId = state().zones[0]!.id;
    state().removeElements(Object.values(state().elementsById).filter((e) => !kept.has(e.type)).map((e) => e.id));
    const ring = [[0, 0], [10, 0], [10, 6], [0, 6]] as const;
    const outline = (z: number) => ring.map(([x, y]) => ({ x, y, z }));
    const wall = { type: 'BuildingElementOpaque', zoneId, pitch: 90, height: 2.4, solar_absorption_coeff: 0.6, areal_heat_capacity: 'Medium', mass_distribution_class: 'IE: Mass divided over internal and external side', u_value: 0.18 };
    state().addElements([
      ...storeys.flatMap((s) => ring.map((a, i) => {
        const b = ring[(i + 1) % 4]!;
        const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
        return { ...wall, name: wallOn(s, i), parent_element: null, width, area: width * 2.4, base_height: z(s), coordinates: [{ x: a[0], y: a[1], z: s }, { x: b[0], y: b[1], z: s }] };
      })),
      { ...wall, name: 'Roof', parent_element: null, pitch: 0, width: 10, height: 6, area: 60, base_height: z(top + 1), coordinates: outline(top + 1) },
      { ...wall, name: 'Door', parent_element: wallOn(doorOn, 1), is_external_door: true, width: 1, height: 2, area: 2, u_value: 1, base_height: z(doorOn), coordinates: [{ x: 10, y: 2, z: doorOn }, { x: 10, y: 3, z: doorOn }] },
      // A home over another has a party floor.
      storey && storey > 1 ? { name: 'Floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId, parent_element: null, pitch: 180, area: 60, areal_heat_capacity: 'Medium', mass_distribution_class: 'D: Mass equally distributed', u_value: 0.5, coordinates: outline(low), extra_json: { _vulcan_ui_party_element: true } }
      : { name: 'Floor', type: 'BuildingElementGround', zoneId, parent_element: null, pitch: 180, area: 60, perimeter: 32, thickness_walls: 0.3, areal_heat_capacity: 'Medium', mass_distribution_class: 'D: Mass equally distributed', u_value: 0.13, thermal_resistance_floor_construction: 6.12, psi_wall_floor_junc: 0.16,
        ...(basement ? { floor_type: 'Heated_basement', depth_basement_floor: 2.4, thermal_resist_walls_base: 3 } : { floor_type: 'Slab_no_edge_insulation' }), coordinates: outline(low) },
      { name: 'Window', type: 'BuildingElementTransparent', zoneId, parent_element: wallOn(from + on, 0), pitch: 90, width: 1, height: 1.1, area: 1.1, base_height: z(from + at) + 0.9, mid_height: z(from + at) + 1.45, frame_area_fraction: 0.25, free_area_height: 0.9, max_window_open_area: 0.8, g_value: 0.75, u_value: 1.2,
        coordinates: [{ x: 4, y: 0, z: from + at }, { x: 5, y: 0, z: from + at }], extra_json: { window_sections: [{ window_type: 'full opening' }] } },
    ] as never);
    // Stated, or the save would write the height and the storey that the drawing gives.
    state().setComplianceSettings({ Ventilation_ventilation_zone_base_height: base ?? 0, ...(storey ? { storey_of_dwelling: storey } : {}) });
    const text = state().generateCSV({ allowUnresolvedMigration: true });
    expect(text).toMatch(new RegExp(`^Ventilation_ventilation_zone_base_height,${base ?? 0},`, 'm'));
    files.set(key, base === null ? text.replace(/^Ventilation_ventilation_zone_base_height,.*\n/m, '') : text);
  }
  const value = STORED[stored];
  const extra = value ? `""security_risk"":${value[0]},${value[1] ? `""${value[1]}"":true,` : ''}` : '';
  const text = withWriterRow(files.get(key)!, file === 'version 6' ? 29 : 0)
    .replace(/^VulcanCsvVersion,.*$/m, FILES[file])
    // The save of a version under 5 that the editor opened says that it states its design facts: these are files no later editor opened.
    .replace(/^DesignFactsStated,.*\n/m, file === 'version 6' ? '$&' : '')
    .replace(/^(Window,.*?"\{)/m, `$1${extra}`);
  if (value) expect(text).toContain('""security_risk""');
  expect(text).toMatch(new RegExp(`^Window,.*${wallOn(from + on, 0)}.*4\\.000,0\\.000,${from + at}\\.000`, 'm'));
  return text;
}

const rulesOf = (target: Target) => savedCsvRulesForProfile(TARGETS[target].profile);
const port = (target: Target) => ({ ...canonicalGeometrySchemaPort, targetRules: (settings: Readonly<Record<string, unknown>>) => rulesOf(target)(settings) }) as never;

/** The value the release sent for the window, and the one its storey in the building gives now it is on its wall's. */
function byHand(target: Target, home: Home, place: Place, stored: Stored): { sent: boolean; now: boolean; chosen: boolean; again: boolean } {
  const { from, ground, released } = HOMES[home];
  const [at, on] = PLACES[place];
  const value = STORED[stored];
  const chosen = value?.[1] === PICKED;
  const own = value?.[0];
  const existing = target === 'HEM:EPC existing';
  const sent = own !== undefined && (value![1] || !existing) ? own : existing ? from + at <= released : false;
  const now = chosen ? own! : from + on <= ground;
  return { sent, now, chosen, again: existing && !chosen && (value?.[1] !== OLD_MARK || sent !== now) && (from + on <= released) !== now };
}

let wasm: Wasm;
let fhsSchema: string;
/** Many cases give the same text: each is opened and converted once. */
function once<T>(work: (target: Target, csv: string) => T): (target: Target, csv: string) => T {
  const done = new Map<string, T>();
  return (target, csv) => {
    const key = `${target}\n${csv}`;
    if (!done.has(key)) done.set(key, work(target, csv));
    return done.get(key)!;
  };
}
const convert = once((target, csv) => {
  const epc = TARGETS[target].profile === 'epc';
  const response = convertOpenedCsv(wasm, csv, epc ? 'epc' : 'fhs', epc ? epcSchemaText : fhsSchema, epc ? epcDefaultsText : defaultsText);
  if (!response.ok) throw new Error(`${response.error} ${JSON.stringify(response.validation?.errors?.slice(0, 4))}`);
  return response.json as Record<string, unknown>;
});
/** Every window's security risk in a HEM input, under either target's name for it. */
const risksIn = (json: unknown): unknown[] => !json || typeof json !== 'object' ? [] : Object.entries(json).flatMap(([key, value]) =>
  key === 'security_risk' || key === 'is_security_risk' ? [value] : risksIn(value));
const windowCell = (csv: string) => {
  const row = parseCsvSections(csv).flatMap((s) => s.rows).find((r) => r.data.Type === 'BuildingElementTransparent')!;
  return JSON.parse(row.data.extra_json || '{}') as Record<string, unknown>;
};
const said = (lines: readonly string[]) => lines.join('\n').match(/Security risk of [^\n]*/g) ?? [];

const openedByApp = once((target, csv) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port(target) });
  const { notices, upgraded } = store.getState().loadFromCSV(csv);
  const text = store.getState().generateCSV({ allowUnresolvedMigration: true });
  return { csv: text, said: said(notices), upgraded, unsaved: store.getState().lastSavedCsv !== text };
});
const openedByRun = once((target, csv) => {
  const { csv: text, lines, writeIns } = savedCsvOnOpen(csv, rulesOf(target));
  return { csv: text, said: said([...lines, ...writeIns]) };
});

const cases = (Object.keys(TARGETS) as Target[]).flatMap((target) => (Object.keys(HOMES) as Home[]).flatMap((home) => (Object.keys(PLACES) as Place[]).map((place) => [target, home, place] as const)));

describe.skipIf(!modelWasmAvailable())('a saved window\'s security risk on open', () => {
  beforeAll(async () => {
    configureGeometrySchemaAssetSource({ loadText: async (mode) => (mode === 'fhs' ? fhsSchema : epcSchemaText) });
    wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    fhsSchema = await loadCommunitySchemaText('fhs');
  });

  // Every other test of the editor takes the stand-in, which knows no basement drawn on F1.
  it.each((Object.keys(HOMES) as Home[]).filter((home) => home !== 'house with its basement drawn on F1'))('the tests\' stand-in for the rule gives the converter\'s ground floor: %s', (home) => {
    const { type, storey, base, ground } = HOMES[home];
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port('HEM:EPC existing') });
    store.getState().loadFromCSV(saved('HEM:EPC existing', home, 'on the lower storey', 'blank', 'version 6'));
    const { elementsById } = store.getState();
    const settings = { build_type: type, storey_of_dwelling: storey };
    const answer = (rule: GroundFloorRule) => {
      setGroundFloorRule(rule);
      return [groundFloors(settings, elementsById, base ?? undefined).ground, groundFloors(settings, {}).ground, groundFloors({ build_type: type }, elementsById).ground];
    };
    try {
      const none = storey ? Math.min(1 - storey, 0) : 0;
      expect([answer(wasm.ground_floor), answer(fakeGroundFloor)]).toEqual([[ground, none, 0], [ground, none, 0]]);
    } finally { setGroundFloorRule(wasm.ground_floor); }
  });

  it.each(cases)('%s, %s, %s', (target, home, place) => {
    const wrong: string[] = [];
    let listed = 0;
    for (const stored of Object.keys(STORED) as Stored[]) for (const file of Object.keys(FILES) as File[]) {
      // HEM:EPC came with version 6. No mark before version 3, and no blank from version 5 on.
      if (target !== 'HEM:FHS' && file !== 'version 6') continue;
      if (STORED[stored]?.[1] === OLD_MARK && (file === 'before the mark' || file === 'no version rows')) continue;
      if (stored === 'blank' && file === 'version 6' && target !== 'HEM:EPC existing') continue;
      const what = `${stored} | ${file}`;
      const csv = saved(target, home, place, stored, file);
      const { sent, now, chosen, again } = byHand(target, home, place, stored);
      const line = sent === now ? [] : [expect.stringContaining(`Security risk of Window changed from ${sent ? 'Yes to No' : 'No to Yes'},`)];
      if (line.length) listed += 1;
      const check = (name: string, got: unknown, want: unknown) => {
        try { expect(got).toEqual(want); } catch { wrong.push(`${what}: ${name} ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
      };
      try {
        const [app, run] = [openedByApp(target, csv), openedByRun(target, csv)];
        const [appInput, runInput] = [convert(target, app.csv), convert(target, run.csv)];
        // HEM:EPC refuses a window in the basement of an existing building, so that run stops.
        if (target !== 'HEM:EPC existing' || !home.endsWith('with a basement') || PLACES[place][1] > 0) {
          check('the app sends', risksIn(appInput.Zone), [now]);
          check('the command line sends', risksIn(runInput.Zone), [now]);
          check('the two inputs\' zones are the same', appInput.Zone, runInput.Zone);
        }
        check('the app lists', app.said, line);
        check('the command line lists', run.said, line);
        const cell = windowCell(app.csv);
        check('the app keeps only a choice', [cell.security_risk, cell[PICKED], cell[OLD_MARK]], chosen ? [now, true, undefined] : [undefined, undefined, undefined]);
        if (line.length) check('the app is unsaved', [app.upgraded, app.unsaved], [true, true]);
        // What the app saves opens again with no line and no other value, in both. So does what a run takes, but where the release took
        // another ground floor: a run saves no file, so its text still has the release's stamp and says so again.
        for (const text of [app.csv, run.csv]) {
          const [nextApp, nextRun] = [openedByApp(target, text), openedByRun(target, text)];
          check('the next open and run list', [nextApp.said, nextRun.said].map((lines) => lines.length), text === run.csv && text !== app.csv && again ? [1, 1] : [0, 0]);
          check('the next run is as saved', nextRun.csv === text, true);
        }
      } catch (error) { wrong.push(`${what}: ${String(error).slice(0, 700)}`); }
    }
    expect(wrong).toEqual([]);
    expect(listed).toBeGreaterThan(0);
  });
});
