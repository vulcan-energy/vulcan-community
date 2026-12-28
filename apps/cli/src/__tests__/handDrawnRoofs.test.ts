// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The space under heated slopes drawn by hand, as the store works out each zone's floor area and volume and the
// ventilation zone height from the drawing (`heatedSpace.ts`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import defaultsTemplateText from '../../../../data/defaults/defaults_template.json?raw';
import { loadCommunitySchemaText } from '../../../geometry-editor/src/communitySchemaAssets';
import { convertOpenedCsv } from '../convert';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import type { BuildingElementOpaque, Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { buildDormerBundleDraft } from '../../../../packages/geometry-editor/src/lib/dormerGeometry';
import { SLOPE_PITCH_AXIS_EXTRA_JSON_KEY } from '../../../../packages/geometry-editor/src/lib/slopePitchAxis';
import { CURRENT_VULCAN_WRITER } from '../../../../packages/geometry-editor/src/geometry/io/openFixes';
import { deriveWallEdgeFromRoofs } from '../../../../packages/geometry-editor/src/lib/wallEdgeFromRoofs';
import { profiledFaceMeanHeight } from '../../../../packages/geometry-editor/src/lib/profileLineFace';
import { detachPart } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { typeChangePatch } from '../../../../packages/geometry-editor/src/lib/shapeUtils';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { floorLevels, heatedSpace, isHandDrawnSlope } from '../../../../packages/geometry-editor/src/lib/heatedSpace';
import { savedCsvOnOpen } from '../../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { parseCsvToGeometry } from '../../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { calculateSuggestedVentilationHeight, storeyStackHeight, withEffectiveStoreyHeights } from '../../../../packages/geometry-editor/src/lib/zoneDerivation';
import { drawRoomPlan, randomRoomPlans, type RoomPlan } from '../../../../packages/geometry-editor/src/lib/__tests__/support/roomPlans';
import { box, expectedValues, flat, floorAt, ground, HANDDRAWN_HOMES, HOUSE, rect, slope, slopes, storey, VOLUME_BEHIND_WALLS, wall, type Spec, type Values } from '../../../../packages/geometry-editor/src/lib/__tests__/support/handDrawnHomes';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
// The bungalow's settings on HEM:EPC, with its own drawing taken out.
const SETTINGS = readFileSync(`${root}apps/cli/src/__tests__/fixtures/epc_existing_building.csv`, 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\nHEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}"\n`)
  .replace(',TRUE,50,28.89,', ',TRUE,20,58.89,');
type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const opened = (csv: string, existing = false): Store => {
  const store = createGeometryStore({ schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: existing }) } as never });
  store.getState().loadFromCSV(csv);
  return store;
};
const home = (specs: readonly Spec[], zone2?: RegExp, existing = false): Store => {
  const store = opened(SETTINGS, existing);
  store.getState().removeElements(all(store).filter((e) => (e.coordinates?.length ?? 0) > 1 || e.type.startsWith('BuildingElement') || e.type === 'Vents').map((e) => e.id));
  if (zone2) store.getState().addZone({ name: 'Zone 2', type: 'Zone' } as never);
  const [one, two] = store.getState().zones;
  store.getState().addElements(specs.map((e) => ({ parent_element: null, ...e, zoneId: zone2?.test(e.name) ? two!.id : one!.id })) as never);
  return store;
};
const ventilationHeight = (store: Store) => { const { floors, globalOrientationOffset: offset } = store.getState(); return calculateSuggestedVentilationHeight(all(store), floors, { offset }); };
const values = (store: Store): Values => ({ zones: store.getState().zones.map((zone) => [zone.floorArea ?? NaN, zone.volume ?? NaN] as const), height: ventilationHeight(store) });
/** Areas to 0.02 m2, volumes to 0.05 m3, the height to the centimetre. */
const same = (a: Values, b: Values, tolerance = 0.05) => a.zones.length === b.zones.length && Math.abs(a.height - b.height) < 0.011
  && a.zones.every(([area, volume], i) => Math.abs(area - b.zones[i]![0]) <= tolerance / 2 && Math.abs(volume - b.zones[i]![1]) < tolerance);
/** The model's checks as the run control lists them: each message on an element. */
const checks = (store: Store) => { const { issues, warnings } = store.getState().modelChecks(); return [...issues, ...warnings].filter(({ subject }) => subject === 'element').map(({ message }) => message.replace(/^[^:]* \(BuildingElement\w+\): /, '')); };
const notices = (store: Store) => checks(store).filter((message) => /^(The heated roof goes on past |Roof slope )/.test(message));
const openEnds = (store: Store) => checks(store).filter((message) => message.startsWith('The heated space under '));
const words = ({ zones, height }: Values) => `${zones.map(([area, volume]) => `${area.toFixed(2)} m2 ${volume.toFixed(2)} m3`).join(' ; ')} / ${height.toFixed(2)} m`;

/** A drawing turned about (0, 0), each corner to the millimetre as a save writes it. */
const turned = (degrees: number) => (specs: readonly Spec[]): Spec[] => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const mm = (value: number) => Math.round(value * 1000) / 1000;
  return specs.map((e) => ({ ...e, coordinates: e.coordinates.map(({ x, y, z }) => ({ x: mm(x * cos - y * sin), y: mm(x * sin + y * cos), z })) }));
};
/** Each heated slope on the storey `by` above the one it is drawn on. */
const relabelled = (by: number) => (specs: readonly Spec[]): Spec[] => specs.map((e) => (e.is_unheated_pitched_roof === false ? { ...e, coordinates: e.coordinates.map((c) => ({ ...c, z: Math.max(0, c.z + by) })) } : e));

describe.skipIf(!modelWasmAvailable())('the space under slopes drawn by hand', () => {
  let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
  beforeAll(async () => {
    wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  });

  /** Each home whose values are not the ones expected, after `change` to its drawing. */
  const wrong = (change: (specs: readonly Spec[]) => readonly Spec[] = (specs) => specs, tolerance?: number) => HANDDRAWN_HOMES.flatMap((one) => {
    const store = home(change(one.specs), one.zone2);
    const [now, expected] = [values(store), expectedValues(one)];
    // The notice is on each home with an outside wall under a slope that goes on past it, and on no other.
    const told = notices(store).length > 0;
    return [...(same(now, expected, tolerance) ? [] : [`${one.name}: ${words(now)}, not ${words(expected)}`]), ...(told === VOLUME_BEHIND_WALLS.has(one.name) ? [] : [`${one.name}: ${told ? 'a' : 'no'} notice`])];
  });

  it('gives each home its values worked out by hand, or the known ones with their reason, and the notice where they are not right', () => {
    expect(wrong()).toEqual([]);
    for (const { name, known, truth } of HANDDRAWN_HOMES) if (known) expect(same(known.gives, truth), name).toBe(false);
  });

  // Its corners are to the millimetre, so 40 m of outline is up to 0.02 m2 out on each floor.
  it.each([17, 37, 123.4])('gives the same values turned by %s degrees', (degrees) => expect(wrong(turned(degrees), 0.1)).toEqual([]));

  it.each([-1, 1])('gives the same values with each heated slope on another storey (%s)', (by) => expect(wrong(relabelled(by))).toEqual([]));

  const VAULT = 'bungalow with a vaulted ceiling and gables';
  const homeNamed = (name: string) => HANDDRAWN_HOMES.find((h) => h.name === name)!;
  const saved = (store: Store) => store.getState().generateCSV({ allowUnresolvedMigration: true });
  const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
  const update = (store: Store, name: string, changes: object) => store.getState().updateElement(named(store, name).id, changes as Partial<Element>);

  const add = (store: Store, specs: readonly Spec[]) => store.getState().addElements(specs.map((e) => ({ parent_element: null, ...e, zoneId: store.getState().zones[0]!.id })) as never);

  it('gives both zones their values again when an element of one changes what is over the other', () => {
    const { specs, zone2 } = homeNamed('two zones, a room over one and a vault over the other');
    const store = home(specs, zone2);
    const zones = () => values(store).zones.map(([area, volume]) => `${area} / ${volume}`).join(' ; ');
    expect(zones()).toBe('60 / 120 ; 30 / 120');
    // An edit of zone 2 itself: the slopes over it are zone 1's.
    store.getState().updateZone(store.getState().zones[1]!.id, { livingroom_area: 10 });
    expect(zones()).toBe('60 / 120 ; 30 / 120');
    // The slopes and the attic's floor are in zone 1. Raised 1 m, the slopes give each half 30 m3 more.
    update(store, 'S', { base_height: 3.5 });
    update(store, 'N', { base_height: 3.5 });
    expect(zones()).toBe('60 / 150 ; 30 / 150');
    // The whole attic's floor in zone 1 ends the hall under it at 2.5 m, and holds the 90 + 60 m3 over it.
    update(store, 'Attic', { coordinates: [[0, 0], [10, 0], [10, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 1 })) });
    expect(zones()).toBe('90 / 225 ; 30 / 75');
    store.getState().removeElements([named(store, 'Attic').id]);
    expect(zones()).toBe('30 / 150 ; 30 / 150');
    add(store, [floorAt('Attic', HOUSE, 1, 60)]);
    expect(zones()).toBe('90 / 225 ; 30 / 75');
    store.getState().removeElements([named(store, 'S').id, named(store, 'N').id]);
    // With no slope the storeys alone count: the attic at its gables' mean height, 75 + 60 x 1.5 at a mean height to the centimetre.
    expect(zones()).toBe('90 / 164.7 ; 30 / 75');
    add(store, slopes(1, 3.5));
    expect(zones()).toBe('90 / 225 ; 30 / 75');
    store.getState().removeZone(store.getState().zones[0]!.id);
    expect(values(store).zones).toHaveLength(1);
    // Zone 2's wall is 2.25 m high once no storey stands on it: 30 x 2.25.
    expect(values(store).zones[0]).toEqual([30, 67.5]);
  });

  it('takes a typed floor area at the mean height of the drawing, and a typed height as that mean height', () => {
    const store = home(homeNamed('two storeys, vaulted, slopes on storey 2').specs);
    const zone = () => store.getState().zones[0]!;
    // Half the area at the drawing's mean height, 390 / 120.
    store.getState().updateZone(zone().id, { floorArea: 60 });
    expect(zone()).toMatchObject({ floorArea: 60, volume: 195 });
    store.getState().updateZone(zone().id, { floorArea: 120, height: 2.3 });
    // A typed height is the zone's mean height.
    expect(zone()).toMatchObject({ height: 2.3, volume: 120 * 2.3 });
    // The area of an attic whose floor is not drawn: the space up to the slopes, 240, holds it already.
    const bungalow = home(homeNamed('bungalow with a vaulted ceiling and gables').specs);
    bungalow.getState().updateZone(bungalow.getState().zones[0]!.id, { floorArea: 120 });
    expect(bungalow.getState().zones[0]).toMatchObject({ floorArea: 120, volume: 240 });
  });

  it('a corner dragged, on a slope or a floor, gives the values the saved file opens with', () => {
    for (const [name, corner, at, volume] of [
      // The slope's north-east corner goes to y 1. The triangle it leaves, (10, 1) (10, 3) (0, 3), is 10 m2 and holds
      // 10 x 7 / 3 = 23.33 m3 under the slope (its corners are at 1, 3 and 3 m); it keeps the storey: 240 - 23.33.
      ['S', 2, { x: 10, y: 1 }, 216.67],
      ['Ground', 2, { x: 10, y: 3 }, undefined],
    ] as const) {
      const store = home(homeNamed('bungalow with a vaulted ceiling and gables').specs);
      const { id, coordinates } = named(store, name);
      store.getState().commitVertexPositionUpdates([{ elementId: id, vertexIndex: corner, newPosition: { ...coordinates[corner]!, ...at } }]);
      if (volume) expect(values(store).zones[0]![1]).toBeCloseTo(volume, 1);
      expect(values(reopened(saved(store)).store)).toEqual(values(store));
    }
  });

  const PLAN: RoomPlan = { main: [10, 6], parts: [], mainEnd: 'gable', bearing: 0, bay: false };
  /** A lean-to kitchen of 4 x 5 m at 20 degrees on the south wall: 20 x (2.5 + 5 tan 20 / 2). */
  const KITCHEN = homeNamed('lean-to kitchen beside a two-storey house').specs.filter((e) => /^(E\d|E ground|Lean)$/.test(e.name));
  const KITCHEN_M3 = 20 * (2.5 + (5 * Math.tan(Math.PI / 9)) / 2);

  it.each(['room', 'vaulted'] as const)('a fitted roof (%s) keeps its values beside a kitchen drawn by hand', (use) => {
    const store = home([]);
    expect(drawRoomPlan(store, use === 'room' ? { ...PLAN, room: { roomWalls: 'common', kneeWallHeight: 1, maxCeilingHeight: 2.3 } } : { ...PLAN, use })).toBe(true);
    const { zones: [[area, volume]], height } = values(store) as { zones: [[number, number]]; height: number };
    add(store, KITCHEN);
    const [[areaNow, volumeNow]] = values(store).zones as [[number, number]];
    expect(areaNow - area).toBeCloseTo(20, 1);
    expect(volumeNow - volume).toBeCloseTo(KITCHEN_M3, 0);
    expect(ventilationHeight(store)).toBeCloseTo(Math.max(height, 4.32), 2);
    // One ground floor under both: the fitted room, or the storey under the fitted vault, still ends it at its own height.
    store.getState().removeElements([named(store, 'E ground').id]);
    update(store, 'Ground', { coordinates: [[0, 0], [3, 0], [3, -5], [7, -5], [7, 0], [10, 0], [10, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })) });
    expect(values(store).zones[0]![0]).toBeCloseTo(areaNow, 1);
    expect(values(store).zones[0]![1]).toBeCloseTo(volumeNow, 0);
  });

  it('a bay of the storey above that has no floor of its own ends the storey under it', () => {
    // A bay of 2 x 0.8 m on both storeys, the loft's slope run on over it.
    const bay = (z: number, base: number): Spec[] => ([['left-wall', [4, 0], [4, -0.8]], ['front-wall', [4, -0.8], [6, -0.8]], ['right-wall', [6, -0.8], [6, 0]]] as Array<[string, [number, number], [number, number]]>)
      .map(([role, a, b]) => ({ ...wall(`Bay ${z} ${role}`, a, b, z, base, 2.5), extra_json: { hemie_bundle: { kind: 'bay', bundle_id: `bay-${z}`, role, host_wall: z ? 'U0' : 'W0' } } }));
    const specs = homeNamed('two storeys and a loft room, slopes on storey 2').specs.map((e) => (e.name === 'S' ? { ...e, base_height: 4.2, coordinates: [[0, -0.8], [10, -0.8], [10, 3], [0, 3]].map(([x, y]) => ({ x: x!, y: y!, z: 2 })) } : e));
    const store = home([...specs, ...bay(0, 0), ...bay(1, 2.5), { ...ground('Bay floor', [[4, -0.8], [6, -0.8], [6, 0], [4, 0]], 1.6), extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'bay-0', role: 'floor', host_wall: 'W0' } } }]);
    // 390, the ground bay 1.6 x 2.5, and F2's bay up to the slope, 1.6 x (1.7 + 0.4).
    expect(values(store).zones[0]![0]).toBeCloseTo(183.2, 2);
    expect(values(store).zones[0]![1]).toBeCloseTo(390 + 4 + 3.36, 1);
  });

  it('keeps every value through save and open, and lists nothing', () => {
    const differ = HANDDRAWN_HOMES.flatMap(({ name, specs, zone2 }) => {
      const store = home(specs, zone2);
      const again = createGeometryStore({ schemaPort: { ...unavailableGeometrySchemaPort } as never });
      const { notices } = again.getState().loadFromCSV(saved(store));
      const lines = notices.join('\n').split('\n').filter((line) => /volume|floor area|entilation zone height|zone height/i.test(line));
      return [...(same(values(again), values(store)) ? [] : [`${name}: ${words(values(store))} > ${words(values(again))}`]), ...lines.map((line) => `${name}: ${line}`),
        ...(again.getState().zones.some((zone) => zone._heightUserOverride || zone._floorAreaUserOverride) ? [`${name}: read as typed`] : [])];
    });
    expect(differ).toEqual([]);
  });

  /** `csv` as an earlier Vulcan saved it: its zone volumes, its ventilation height and its writer. */
  const earlier = (csv: string, volumes: number[], height: number, writer = 33) => {
    let zone = 0;
    const lines = csv.split('\n').map((line) => {
      if (/^Zone \d,Zone,/.test(line)) { const cells = line.split(','); cells[2] = String(volumes[zone++]); return cells.join(','); }
      if (line.startsWith('AirPermeability_ventilation_zone_height,')) return `AirPermeability_ventilation_zone_height,${height},,,,,,,,,,,,,`;
      return line.startsWith('VulcanWriter,') ? `VulcanWriter,${writer},,,,,,,,,,,,,` : line;
    });
    expect(zone).toBe(volumes.length);
    return lines.join('\n');
  };
  const reopened = (csv: string, existing = false) => {
    const store = createGeometryStore({ schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: existing, ...(existing ? { derivedMetadataRows: ['AirPermeability_ventilation_zone_height'] } : {}) }) } as never });
    const { notices } = store.getState().loadFromCSV(csv);
    return { store, lines: notices.join('\n').split('\n').filter((line) => /volume|floor area|dwelling area|entilation zone height|Zone \d height/.test(line)), typed: store.getState().complianceSettings.AirPermeability_ventilation_zone_height };
  };

  it('works out the values an earlier Vulcan saved again on open, and lists each once', () => {
    const csv = saved(home(homeNamed('bungalow with a vaulted ceiling and gables').specs));
    const first = reopened(earlier(csv, [150], 2.5));
    expect(first.lines).toEqual([
      expect.stringContaining("Zone 1 volume changed from 150 to 240, because it counts the space up to roof slopes 'S' and 'N'"),
      expect.stringContaining('Ventilation zone height changed from 2.5 m to 5.5 m, because it goes from the lowest floor to the top of the heated space.'),
    ]);
    expect(first.typed).toBeUndefined();
    expect(values(first.store)).toEqual({ zones: [[60, 240]], height: 5.5 });
    expect(reopened(saved(first.store)).lines).toEqual([]);
    // The same height from this Vulcan is one the assessor typed, as is one that no Vulcan works out.
    expect(reopened(earlier(csv, [240], 2.5, CURRENT_VULCAN_WRITER)).typed).toBe(2.5);
    expect(reopened(earlier(csv, [240], 4.4)).typed).toBe(4.4);
  });

  it('gives a file that is converted without opening it the values and lines the editor gives it', () => {
    const named = ({ name }: { name: string }) => /^(bungalow with a vault|split level|two zones, a room|knee walls set in 1.2, floor to the w|vaulted extension, its slab 0.3|loft room, vaulted lean-to kitchen x 3)/.test(name);
    const homes = HANDDRAWN_HOMES.filter(named);
    expect(homes).toHaveLength(9);
    for (const { name, specs, zone2 } of homes) {
      const store = home(specs, zone2);
      const old = earlier(saved(store), store.getState().zones.map(() => 150), storeyStackHeight(all(store), store.getState().floors));
      // As saved, with a floor area that is out of date, and with a floor area, a zone height or a ventilation zone height typed.
      const cell = (column: number, value: string) => old.split('\n').map((line) => (/^Zone 1,Zone,/.test(line) ? line.split(',').map((was, i) => (i === column ? value : was)).join(',') : line)).join('\n');
      const typed = (column: number, value: string) => cell(column, value).replace(/^ProvenanceMarkersVersion,.*\n/m, '');
      // The value each line is about, its new number and its reason; the run's line then says how to keep the file's.
      const ours = (lines: string[]) => lines.flatMap((line) => { const [, what, now, why] = line.match(/((?:Zone \d|Ventilation zone) (?:volume|floor area|height|rest of dwelling area)).*?(?: to | uses )([\d.]+).*?, because (.*?)\.(?: To |$)/) ?? []; return what ? [`${what} ${now}: ${why}`] : []; });
      for (const [what, csv] of Object.entries({ saved: old, stale: cell(3, '55'), area: typed(3, '55'), height: typed(4, '2.2'), ventilation: old.replace(/^(AirPermeability_ventilation_zone_height),[^,]*/m, '$1,4.44') })) {
        const app = reopened(csv);
        const run = savedCsvOnOpen(csv, savedCsvRulesForProfile('fhs'));
        const { zones, metadata } = parseCsvToGeometry(run.csv);
        const cells = (list: typeof zones) => list.map((zone) => [zone.floorArea, zone.volume]);
        expect(cells(zones), `${name}, ${what}`).toEqual(cells(app.store.getState().zones));
        expect(metadata.complianceSettings.AirPermeability_ventilation_zone_height, `${name}, ${what}`).toBe(app.typed ?? ventilationHeight(app.store));
        expect(ours(app.lines).length, `${name}, ${what}`).toBe(app.lines.length);
        expect(ours(run.zones).sort(), `${name}, ${what}`).toEqual(ours(app.lines).sort());
        expect(ours(savedCsvOnOpen(saved(app.store), savedCsvRulesForProfile('fhs')).zones)).toEqual([]);
      }
    }
  });

  it('lists nothing for an existing building on HEM:EPC, whose converter works out its own', () => {
    const csv = earlier(saved(home(homeNamed('bungalow with a vaulted ceiling and gables').specs, undefined, true)), [150], 2.5).replace(/^AirPermeability_ventilation_zone_height,.*\n/m, '');
    expect(reopened(csv, true).lines).toEqual([]);
    const run = savedCsvOnOpen(csv, savedCsvRulesForProfile('epc'));
    expect(run.zones).toEqual([]);
    expect(run.csv).toMatch(/^Zone 1,Zone,240,/m);
  });

  it('takes the storeys\' height that an earlier Vulcan saved off an existing building, in the app and on the command line, and lists it', () => {
    const csv = (writer: number) => earlier(saved(home(homeNamed(VAULT).specs, undefined, true)).replace(/^AirPermeability_ventilation_zone_height,.*\n/m, '')
      .replace(/^(VulcanWriter,.*\n)/m, '$1AirPermeability_ventilation_zone_height,0,,,,,,,,,,,,,\n'), [240], 2.5, writer);
    const said = 'Ventilation zone height (2.5 m) is left out, because an earlier Vulcan worked it out from the storey heights, and the run works it out from the drawing';
    const { store, lines, typed } = reopened(csv(34), true);
    expect(typed).toBeUndefined();
    expect(lines).toEqual([expect.stringContaining(said)]);
    expect(saved(store)).not.toMatch(/^AirPermeability_ventilation_zone_height,\d/m);
    expect(reopened(saved(store), true).lines).toEqual([]);
    const run = savedCsvOnOpen(csv(34), savedCsvRulesForProfile('epc'));
    expect(run.zones).toEqual([`${said}. To keep 2.5 m, open the file in Vulcan and type it`]);
    expect(run.csv).not.toContain('AirPermeability_ventilation_zone_height');
    // This Vulcan saves only a height that the assessor typed.
    expect(reopened(csv(CURRENT_VULCAN_WRITER), true)).toMatchObject({ typed: 2.5, lines: [] });
    expect(savedCsvOnOpen(csv(CURRENT_VULCAN_WRITER), savedCsvRulesForProfile('epc')).zones).toEqual([]);
  });

  it('keeps a ventilation zone height typed for an existing building, also where it is the drawing\'s', () => {
    // Its converter runs the row it is given, and with none a height of its own (2.5 m here).
    const row = (height: number) => earlier(saved(home(homeNamed('bungalow with a vaulted ceiling and gables').specs, undefined, true)).replace(/^AirPermeability_ventilation_zone_height,.*\n/m, '')
      .replace(/^(VulcanWriter,.*\n)/m, '$1AirPermeability_ventilation_zone_height,0,,,,,,,,,,,,,\n'), [240], height);
    for (const height of [5.5, 4.4]) {
      const { store, typed } = reopened(row(height), true);
      expect(typed).toBe(height);
      expect(saved(store)).toMatch(new RegExp(`^AirPermeability_ventilation_zone_height,${height},`, 'm'));
      expect(savedCsvOnOpen(row(height), savedCsvRulesForProfile('epc')).csv).toMatch(new RegExp(`^AirPermeability_ventilation_zone_height,${height},`, 'm'));
    }
  });

  /** A home's one zone, with every value a number, after `change` to its drawing. */
  const after = (name: string, change: (specs: readonly Spec[]) => readonly Spec[]) => {
    const store = home(change(homeNamed(name).specs));
    const now = values(store);
    // A zone with no floor area has no volume.
    expect(store.getState().zones.flatMap((zone) => [zone.floorArea, zone.volume, zone.height, now.height]).filter((value) => Number.isNaN(value))).toEqual([]);
    return now;
  };
  const VAULTED: Values = { zones: [[60, 240]], height: 5.5 };

  it('places a slope drawn by its orientation with the drawing turned from north', () => {
    const store = home(homeNamed(VAULT).specs);
    const slopesFacing = (s: number, n: number, offset: number) => {
      store.getState().setGlobalOrientationOffset(offset);
      for (const [name, orientation360] of [['S', s], ['N', n]] as const) update(store, name, { orientation360, extra_json: { [SLOPE_PITCH_AXIS_EXTRA_JSON_KEY]: 'orientation' } });
      expect(values(reopened(saved(store)).store)).toEqual(values(store));
      return values(store);
    };
    expect(slopesFacing(180, 0, 0)).toEqual(VAULTED);
    expect(slopesFacing(270, 90, 90)).toEqual(VAULTED);
    // The same facings on a drawing that is not turned: each slope rises along the house, from 0 to 10 m over its foot.
    expect(slopesFacing(270, 90, 0).height).toBeCloseTo(12.5, 2);
  });

  it('counts each detached part, and nothing for a slope with no floor under it or past the walls', () => {
    const away = (specs: readonly Spec[]) => specs.map((e) => ({ ...e, name: `${e.name} 2`, coordinates: e.coordinates.map((c) => ({ ...c, x: c.x + 30 })) }));
    expect(same(after(VAULT, (specs) => [...specs, ...away(specs)]), { zones: [[120, 480]], height: 5.5 })).toBe(true);
    // Its slopes alone, over the garden.
    expect(same(after(VAULT, (specs) => [...specs, ...away(specs.filter((e) => e.is_unheated_pitched_roof === false))]), VAULTED)).toBe(true);
    // Slopes 0.3 m past the walls on all sides, their feet 0.3 m lower.
    const over = [slope('S', rect(-0.3, -0.3, 10.3, 3), 1, 2.2), slope('N', [[10.3, 6.3], [-0.3, 6.3], [-0.3, 3], [10.3, 3]], 1, 2.2)];
    expect(same(after(VAULT, (specs) => [...specs.filter((e) => !/^[SN]$/.test(e.name)), ...over]), VAULTED)).toBe(true);
  });

  it('gives a number for an outline that crosses itself or has no area', () => {
    const outlines: Array<Array<[number, number]>> = [[[0, 0], [10, 3], [10, 0], [0, 3]], [[0, 0], [0.0004, 0], [0, 0.0004]], [[0, 0], [10, 0], [5, 0]], [[1, 1], [1, 1], [1, 1]], [[0, 0], [10, 0], [10, 0], [10, 3], [0, 3], [0, 0]]];
    for (const outline of outlines) for (const name of ['S', 'Ground']) {
      const now = after(VAULT, (specs) => specs.map((e) => (e.name === name ? { ...e, coordinates: outline.map(([x, y]) => ({ x, y, z: e.coordinates[0]!.z })) } : e)));
      expect(now.zones[0]![1] > 240.05).toBe(false);
    }
  });

  it('changes little for a slip of 1 cm of any wall, floor or slope, moved whole or by one end', () => {
    // A knee wall beside another at the same line, a hip, a mansard and an end wall: each has a wall that a slip moves off its line.
    for (const name of ['knee walls set in 1.2, floor to the walls', 'one roof over attics at 2.5 and 2 m, knee walls 1 m in', 'hipped roof, a room between end walls at the ends of the ridge',
      'mansard, knee walls where the slopes change', 'attic of 6 m, an end wall to the loft (drawn south)', 'gallery on one side of the ridge, its knee wall 1 m in, a flat ceiling under the ridge']) {
      const store = home(homeNamed(name).specs);
      const { floors } = store.getState();
      const right = heatedSpace(all(store), floors, 0)!;
      const volume = (space: typeof right) => [...space.zones.values()].reduce((sum, zone) => sum + zone.volume, 0);
      const jumps = all(store).filter((e) => (e.coordinates?.length ?? 0) > 1).flatMap((e) => [undefined, ...e.coordinates.keys()].flatMap((corner) => ([[0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]] as const).flatMap(([dx, dy]) => {
        const slipped = { ...e, coordinates: e.coordinates.map((c, i) => (corner === undefined || i === corner ? { ...c, x: c.x + dx, y: c.y + dy } : c)) } as Element;
        const now = heatedSpace(all(store).map((other) => (other === e ? slipped : other)), floors, 0)!;
        return Math.abs(volume(now) / volume(right) - 1) < 0.005 && Math.abs(now.top - right.top) < 0.05 ? [] : [`${name}: ${e.name} ${corner} ${dx} ${dy}: ${volume(now).toFixed(2)} m3, ${now.top.toFixed(2)} m`];
      })));
      expect(jumps).toEqual([]);
    }
  });

  describe('the level of a floor', () => {
    const attic = floorAt('Attic', HOUSE, 1, 60);
    /** A hipped roof over the house from `base`, on storey `z`: 72 m3 over its foot. */
    const hips = (z = 1, base = 2.5) => [slope('HS', [[0, 0], [10, 0], [7, 3], [3, 3]], z, base), slope('HN', [[10, 6], [0, 6], [3, 3], [7, 3]], z, base), slope('HW', [[0, 6], [0, 0], [3, 3]], z, base), slope('HE', [[10, 0], [10, 6], [7, 3]], z, base)];
    /** A dormer drawn by hand 1 m up the south slope: its flat roof 2.1 m over the floor adds 2 x 1.1 x 1.1 / 2 = 1.21 m3. Its walls stand on the slope. */
    const dormer = (z = 1, base = 2.5): Spec[] => [{ ...flat('D roof', rect(4, 1, 6, 2.1), base + 2.1), coordinates: rect(4, 1, 6, 2.1).map(([x, y]) => ({ x, y, z })) },
      wall('D front', [4, 1], [6, 1], z, base + 1, 1.1), wall('D cheek W', [4, 2.1], [4, 1], z, base + 1, 0.55), wall('D cheek E', [6, 1], [6, 2.1], z, base + 1, 0.55)];
    const UPPER = /^(Attic|H[SNWE]|D )/;
    const levels = (store: Store) => Object.fromEntries(floorLevels(all(store), store.getState().floors, 0).map(({ el, base }) => [el.name, base]));

    it.each([0, 17])('is not that of a dormer\'s walls, drawn by hand or by the tool (turned %s)', (degrees) => {
      const byHand = home(turned(degrees)([...storey, ...hips(), attic, ...dormer()]), UPPER);
      expect(levels(byHand)).toEqual({ Ground: 0, Attic: 2.5 });
      expect(same(values(byHand), { zones: [[60, 150], [60, 73.21]], height: 5.5 }, 0.1)).toBe(true);
      const byTool = home(turned(degrees)([...storey, ...hips(), attic]), UPPER);
      const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
      const draft = buildDormerBundleDraft({ host: named(byTool, 'HS') as BuildingElementOpaque, dormerType: 'flat', windowCenterPlanPoint: { x: 5 * cos - sin, y: 5 * sin + cos }, floors: byTool.getState().floors, elements: all(byTool), globalOrientationOffset: 0 })!;
      byTool.getState().addElements(draft.members.map((member) => ({ parent_element: null, ...member.updates, name: member.name, type: member.type, zoneId: byTool.getState().zones[1]!.id })) as never);
      expect(all(byTool).some((e) => e.extra_json?.dormer_bundle && e.coordinates.length === 2)).toBe(true);
      // The dormer's walls make the attic a storey, so the walls below take the 0.25 m floor zone and the roof goes up with them.
      expect(levels(byTool)).toEqual({ Ground: 0, Attic: 2.75 });
      const [[, below], [, above]] = values(byTool).zones as [readonly [number, number], readonly [number, number]];
      expect(below).toBeCloseTo(60 * 2.75, 1);
      // The hipped roof's 72 m3, and the dormer's: its walls start 1 m up and are 1.2 m high, so the flat roof is over a slope that rises 1.2 m to it.
      const front = named(byTool, 'HS Flat Dormer Front Wall') as BuildingElementOpaque;
      expect([front.base_height, front.height]).toEqual([3.75, 1.2]);
      expect(above).toBeCloseTo(72 + (front.width! * 1.2 * 1.2) / 2, 1);
    });

    it('is the base of most of the walls that stand on it, else where its storey starts', () => {
      const party = (specs: Spec[]) => specs.map((e) => ({ ...e, type: 'BuildingElementPartyWall', base_height: undefined, _base_height: e.base_height }));
      const gablesAt = (base: number) => [wall('gable W', [0, 6], [0, 0], 1, base, 3, [[0, 0], [0.5, 3], [1, 0]]), wall('gable E', [10, 0], [10, 6], 1, base, 3, [[0, 0], [0.5, 3], [1, 0]])];
      const raised = [...box('W', HOUSE, 0, 0.3, 2.5), ground('Ground', HOUSE, 60)];
      const cases: Array<[string, Spec[], Record<string, number>]> = [
        ['only party walls', [...storey, ...slopes(1, 2.5), attic, ...party(gablesAt(2.5))], { Ground: 0, Attic: 2.5 }],
        ['no wall on it', [...storey, ...slopes(1, 2.5), attic], { Ground: 0, Attic: 2.5 }],
        ['a raised ground floor, only a dormer over it', [...raised, ...hips(1, 2.8), attic, ...dormer(1, 2.8)], { Ground: 0.3, Attic: 2.8 }],
        ['walls 0.1 m over the storey below', [...storey, ...slopes(1, 2.6), attic, ...gablesAt(2.6)], { Ground: 0, Attic: 2.6 }],
        ['walls 0.3 m over the storey below', [...storey, ...slopes(1, 2.8), attic, ...gablesAt(2.8)], { Ground: 0, Attic: 2.8 }],
        ['a split level', homeNamed('split level, half the house 1.25 m up and vaulted').specs as Spec[], { 'Ground W': 0, 'First floor W': 2.5, 'Ground E': 1.25 }],
        // Slopes 0.3 m past the walls start 0.3 m under the gables' feet, which stand on the floor all the same.
        ['gables under slopes that run past the walls', [...storey, slope('S', rect(-0.3, -0.3, 10.3, 3), 1, 2.5), slope('N', [[10.3, 6.3], [-0.3, 6.3], [-0.3, 3], [10.3, 3]], 1, 2.5), attic, ...gablesAt(2.8)], { Ground: 0, Attic: 2.8 }],
      ];
      for (const degrees of [0, 17]) for (const [name, specs, expected] of cases) expect(levels(home(turned(degrees)(specs))), name).toEqual(expected);
    });

    it('is the base typed for its storey', () => {
      const store = home([...storey, ...hips(), attic, ...dormer()]);
      const upper = store.getState().floors.find((floor) => floor.zIndex === 1)!;
      store.getState().updateFloor(upper.id, { baseHeight: 2.6, baseHeightUserOverride: true });
      expect(levels(store)).toEqual({ Ground: 0, Attic: 2.6 });
    });

    it('is the foot of the slopes over it in a loft flat with no storey drawn below', () => {
      const store = home([floorAt('Attic', HOUSE, 2, 60), ...hips(2, 5), ...dormer(2, 5)]);
      expect(levels(store)).toEqual({ Attic: 5 });
      expect(values(store).zones[0]![1]).toBeCloseTo(73.21, 1);
    });
  });

  it('a flat roof ends the space under a cold loft whose eaves run out over it', () => {
    // 300, and an extension of 4 x 5 m under a flat roof at 2.5. The house's cold slopes run 0.5 m past its walls.
    const over = [slope('CS', rect(-0.5, -0.5, 10.5, 3), 2, 5, { is_unheated_pitched_roof: true }), slope('CN', [[10.5, 6.5], [-0.5, 6.5], [-0.5, 3], [10.5, 3]], 2, 5, { is_unheated_pitched_roof: true })];
    const extension = homeNamed('loft room, an extension with a flat ceiling at 3 m').specs.filter((e) => /^E(\d| ground)$/.test(e.name)).map((e) => ({ ...e, ...(e.coordinates.length === 2 ? { height: 2.5 } : {}) }));
    const vault = [slope('V S', rect(10, 0, 15, 3), 1, 2.5), slope('V N', [[15, 6], [10, 6], [10, 3], [15, 3]], 1, 2.5), ...box('V', rect(10, 0, 15, 6), 0, 0, 2.5), ground('V ground', rect(10, 0, 15, 6), 30)];
    const store = home([...storey, ...homeNamed('lean-to kitchen beside a two-storey house').specs.filter((e) => /^(U\d|First floor)$/.test(e.name)), ...over, ...extension, flat('E roof', rect(3, -5, 7, 0), 2.5),
      ...vault.map((e) => ({ ...e, coordinates: e.coordinates.map((c) => ({ ...c, x: c.x + 10 })) }))]);
    // The vaulted room of 5 x 6 m stands apart: 30 x (2.5 + 1.5).
    expect(values(store).zones[0]![1]).toBeCloseTo(300 + 50 + 120, 1);
  });

  describe('an outside wall under a heated slope that goes on past it', () => {
    const KNEES = 'knee walls set in 1.2, floor to the walls';
    const END = 'attic of 6 m, an end wall to the loft (drawn south)';
    const HIP = 'hipped roof, a room between end walls at the ends of the ridge';
    type Turn = (x: number, y: number) => { x: number; y: number };
    /** Drags corners of an element, as the canvas does. */
    const drag = (store: Store, name: string, corners: Record<number, [number, number]>, turn: Turn) => {
      const { id, coordinates } = named(store, name);
      store.getState().commitVertexPositionUpdates(Object.entries(corners).map(([i, [x, y]]) => ({ elementId: id, vertexIndex: Number(i), newPosition: { ...coordinates[Number(i)]!, ...turn(x, y) } })));
    };
    const cold = { is_unheated_pitched_roof: true };
    const toInternal = (store: Store, names: string[]) => names.forEach((name) => update(store, name, typeChangePatch(named(store, name), 'BuildingElementAdjacentConditionedSpace')));
    const each = (specs: Spec[], degrees: number) => turned(degrees)(specs) as Spec[];

    const PAST = (walls: string, at = '') => `The heated roof goes on past walls ${walls}. End the heated roof at the walls${at} and draw an unheated pitched roof over any loft behind, or make the walls Internal elements if a room is behind.`;

    it('has one notice for each storey, with what to do for a loft and for a room', () => {
      expect(notices(home(homeNamed(KNEES).specs))).toEqual([PAST("'knee S' and 'knee N'", ', with a base height of 3.7 m,')]);
      expect(notices(home(homeNamed(HIP).specs))).toEqual([PAST("'end W' and 'end E'")]);
      expect(notices(home(homeNamed(END).specs))).toEqual(["The heated roof goes on past wall 'end'. End the heated roof at the wall and draw an unheated pitched roof over any loft behind, or make the wall an Internal element if a room is behind."]);
      expect(notices(home(homeNamed('A-frame at 60 degrees, knee walls 1 m in on F2 and 2 m in on F3').specs))).toHaveLength(2);
      // Walls to an unheated space are not outside walls: the words are true of both.
      expect(notices(home(homeNamed(KNEES).specs.map((e) => (e.name.startsWith('knee') ? { ...e, type: 'BuildingElementAdjacentUnconditionedSpace_Simple' } : e))))).toEqual([PAST("'knee S' and 'knee N'", ', with a base height of 3.7 m,')]);
    });

    // --- A house of 9 x 7.2 m with walls of 2.4 m and slopes at 40 degrees, as the fourth review drew it.
    const PLAN9 = rect(0, 0, 9, 7.2);
    const T = Math.tan((40 * Math.PI) / 180);
    const RISE = 3.6 * T;
    const at40 = (run: number, more: Record<string, unknown> = {}) => ({ pitch: 40, height: run / Math.cos((40 * Math.PI) / 180), ...more });
    const pair = (z: number, base: number) => [slope('S', rect(0, 0, 9, 3.6), z, base, at40(3.6)), slope('N', [[9, 7.2], [0, 7.2], [0, 3.6], [9, 3.6]], z, base, at40(3.6))];
    const gablePair = [wall('gable W', [0, 7.2], [0, 0], 1, 2.4, RISE, [[0, 0], [0.5, RISE], [1, 0]]), wall('gable E', [9, 0], [9, 7.2], 1, 2.4, RISE, [[0, 0], [0.5, RISE], [1, 0]])];
    const ground9 = [...box('W', PLAN9, 0, 0, 2.4), ground('Ground', PLAN9, 64.8)];
    const HOUSE9 = 64.8 * 2.4 + (64.8 * RISE) / 2;
    const cm = (value: number) => Math.round(value * 100) / 100;
    const kneed = (d: number): Spec[] => [...ground9, ...pair(1, 2.4), ...gablePair, wall('knee S', [0, d], [9, d], 1, 2.4, d * T), wall('knee N', [9, 7.2 - d], [0, 7.2 - d], 1, 2.4, d * T), floorAt('Attic', rect(0, d, 9, 7.2 - d), 1, 9 * (7.2 - 2 * d))];
    type Step = readonly [string, (store: Store) => void];
    const flatPlan: Turn = (x, y) => ({ x, y });
    /** Numbers from 0 to 1, the same on each run. */
    const seeded = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const endS = (d: number): Step => ['end S', (store) => drag(store, 'S', { 0: [0, d], 1: [9, d] }, flatPlan)];
    const endN = (d: number): Step => ['end N', (store) => drag(store, 'N', { 0: [9, 7.2 - d], 1: [0, 7.2 - d] }, flatPlan)];
    const base = (name: string, value: number): Step => [`base ${name}`, (store) => update(store, name, { base_height: cm(value) })];
    const loftS = (d: number, pitch = 40): Step => ['loft S', (store) => add(store, [slope('Loft S', rect(0, 0, 9, d), 1, 2.4, { ...at40(d, cold), pitch })])];
    const loftN = (d: number, pitch = 40): Step => ['loft N', (store) => add(store, [slope('Loft N', [[9, 7.2], [0, 7.2], [0, 7.2 - d], [9, 7.2 - d]], 1, 2.4, { ...at40(d, cold), pitch })])];
    const sideS = (d: number, pitch?: number) => [endS(d), base('S', 2.4 + d * T), loftS(d, pitch)];
    const sideN = (d: number, pitch?: number) => [endN(d), base('N', 2.4 + d * T), loftN(d, pitch)];
    /** The knee walls with only the south one drawn, its attic to the north wall. */
    const kneeS = (d: number): Spec[] => kneed(d).filter((e) => !/^(knee N|Attic)$/.test(e.name)).concat(floorAt('Attic', rect(0, d, 9, 7.2), 1, 9 * (7.2 - d)));
    /** The knee walls, and a full-width extension 4 m deep under a flat roof on the south side: the wall between is rightly not drawn. */
    const extended = (d: number): Spec[] => { const plan = rect(0, -4, 9, 0);
      return [...kneed(d).filter((e) => e.name !== 'W0'), ...box('E', plan, 0, 0, 2.4).filter((e) => e.name !== 'E2'), ground('E ground', plan, 36), flat('E roof', plan, 2.4)]; };
    const EXTENSION = 36 * 2.4;
    const internal = (name: string): Step => [`${name} Internal`, (store) => toInternal(store, [name])];
    /**
     * Two storeys, the upper one `d` m back from a balcony on the south side, and on the north side too; the roof runs on over it. On
     * both sides its walls go up to the roof: with walls of a storey, slopes moved to both and left low are a lower house, drawn right.
     */
    const balcony = (d: number, both = false): Spec[] => { const plan = rect(0, d, 9, both ? 7.2 - d : 7.2);
      return [...ground9, ...box('U', plan, 1, 2.4, 2.4).map((e) => (both && /^U[02]$/.test(e.name) ? { ...e, height: 2.4 + d * T } : e)), floorAt('First floor', plan, 1, 9 * (7.2 - (both ? 2 : 1) * d)), ...pair(2, 4.8)]; };
    // The strip of a balcony has no upper storey, and no roof over it.
    const BALCONY = (d: number, sides: number) => HOUSE9 + 64.8 * 2.4 - sides * 9 * (d * 2.4 + (d * d * T) / 2);
    /** An attic with a flat dormer across the north slope, its front `d` m in, its roof 2.1 m over the floor from the front to 2.6 m in. */
    const dormered = (d: number): Spec[] => [...ground9, ...pair(1, 2.4), ...gablePair, floorAt('Attic', rect(0, 0, 9, 7.2 - d), 1, 9 * (7.2 - d)), wall('Front', [9, 7.2 - d], [0, 7.2 - d], 1, 2.4, 2.1), flat('Dormer roof', rect(0, 4.6, 9, 7.2 - d), 4.5)];
    const across = [6, 0, 6, 3] as const;
    // Each way to finish (every step of it done), by the volume it ends at.
    const WAYS: Array<[string, () => Spec[], Array<readonly [readonly Step[], number]>]> = [
      ['knee walls 1.1 m in', () => kneed(1.1), [
        ...[45, 30].map((pitch) => [[...sideS(1.1, pitch), ...sideN(1.1, pitch)], HOUSE9 - 9 * 1.1 * 1.1 * T] as const),
        [[...sideS(1.1, 30), internal('knee N')], HOUSE9 - (9 * 1.1 * 1.1 * T) / 2],
        [[internal('knee S'), internal('knee N')], HOUSE9]]],
      ['knee walls 1.1 m in, a full-width extension with the wall to it not drawn', () => extended(1.1), [
        [[...sideS(1.1), ...sideN(1.1)], HOUSE9 + EXTENSION - 9 * 1.1 * 1.1 * T],
        [[internal('knee S'), internal('knee N')], HOUSE9 + EXTENSION]]],
      ['a knee wall 1.1 m in on one side', () => kneeS(1.1), [[sideS(1.1, 30), HOUSE9 - (9 * 1.1 * 1.1 * T) / 2], [[internal('knee S')], HOUSE9]]],
      ['an end wall', () => [...homeNamed(END).specs], [
        [[['end S', (store) => drag(store, 'S', { 1: [across[0], across[1]], 2: [across[2], across[3]] }, flatPlan)], ['end N', (store) => drag(store, 'N', { 0: [6, 6], 3: [6, 3] }, flatPlan)],
          ['loft S', (store) => add(store, [slope('Loft S', rect(6, 0, 10, 3), 1, 2.5, cold)])], ['loft N', (store) => add(store, [slope('Loft N', [[10, 6], [6, 6], [6, 3], [10, 3]], 1, 2.5, cold)])]], 204],
        [[internal('end')], 240]]],
      ['a balcony 1.3 m deep', () => balcony(1.3), [[[endS(1.3), base('S', 4.8 + 1.3 * T)], BALCONY(1.3, 1)]]],
      ['a balcony 1.3 m deep on each side', () => balcony(1.3, true), [[[endS(1.3), base('S', 4.8 + 1.3 * T), endN(1.3), base('N', 4.8 + 1.3 * T)], BALCONY(1.3, 2)]]],
      // Under the dormer's roof the slope rises from d T to 2.1 at 2.6 m in and past it: 2.1 m less the slope, over (2.6 - d) m.
      ['a flat dormer across the slope, its front 1.8 m in', () => dormered(1.8), [
        [[endN(1.8), base('N', 2.4 + 1.8 * T), loftN(1.8)], HOUSE9 - (9 * 1.8 * 1.8 * T) / 2 + 9 * (2.1 * 0.8 - (T * (2.6 ** 2 - 1.8 ** 2)) / 2)]]],
    ];

    it.each(WAYS)('%s: whichever steps the assessor stops after, the model is right or has a notice', (_, specs, ways) => {
      expect(notices(home(specs()))).toHaveLength(1);
      const check = (store: Store, names: string[], all: number, volume: number) => {
        // A loft's roof drawn under a slope that still runs over it is the same roof twice.
        const twice = ['S', 'N'].some((side) => names.includes(`loft ${side}`) && !names.includes(`end ${side}`));
        const right = !twice && Math.abs(values(store).zones[0]![1] - volume) < 0.2;
        const said = notices(store);
        if (names.length === all) expect([right, said], names.join(', ')).toEqual([true, []]);
        else expect(right || said.length > 0, `${names.join(', ')}: ${values(store).zones[0]![1]} m3, not ${volume.toFixed(2)}`).toBe(true);
      };
      const random = seeded(7);
      for (const [steps, volume] of ways) {
        // Each set of steps, in the order listed, then random orders with a check after each step.
        for (let mask = 1; mask < 2 ** steps.length; mask += 1) {
          const done = steps.filter((__, i) => mask & (1 << i));
          const store = home(specs());
          for (const [, act] of done) act(store);
          check(store, done.map(([name]) => name), steps.length, volume);
        }
        for (let round = 0; round < 4; round += 1) {
          const store = home(specs());
          const names: string[] = [];
          for (const [name, act] of steps.map((step) => ({ step, at: random() })).sort((a, b) => a.at - b.at).map(({ step }) => step)) {
            act(store);
            names.push(name);
            check(store, names, steps.length, volume);
          }
        }
      }
    }, 60_000);

    it('a slope that starts too low, or does not meet the one it leans on, says what to type', () => {
      const store = home(kneed(1.1));
      endS(1.1)[1](store);
      endN(1.1)[1](store);
      const low = (name: string, wallName: string) => `Roof slope '${name}' starts 0.92 m below the top of wall '${wallName}'. Set its base height to 3.32 m, or lower the wall to it.`;
      expect(notices(store).sort()).toEqual([low('N', 'knee N'), low('S', 'knee S')]);
      // A base height typed before the edge is moved: the notice gives no height for a slope that the walls do not reach.
      const typed = home(kneed(1.1));
      base('S', 3.32)[1](typed);
      base('N', 3.32)[1](typed);
      expect(notices(typed)).toEqual([PAST("'knee S' and 'knee N'")]);
      // A dormer's roof with a fall, and one drawn flat.
      const fall = slope('Dormer roof', [[9, 5.4], [0, 5.4], [0, 4.6], [9, 4.6]], 1, 4.5, { pitch: 3, height: 0.8 / Math.cos(Math.PI / 60) });
      for (const specs of [dormered(1.8), dormered(1.8).map((e) => (e.name === 'Dormer roof' ? fall : e))]) {
        expect(notices(home(specs))).toEqual(["The heated roof goes on past wall 'Front'. End the heated roof at the wall, with a base height of 3.91 m, and draw an unheated pitched roof over any loft behind, or make the wall an Internal element if a room is behind."]);
      }
      const terrace = home(balcony(1.3));
      endS(1.3)[1](terrace);
      expect(notices(terrace)).toEqual(["Roof slope 'S' ends 1.09 m below roof slope 'N' where they meet. Set its base height to 5.89 m, correct its pitch, or draw the wall between them."]);
    });

    it.each([0, 17])('each fix takes the notice off, brings no other message and gives the hand volume (turned %s)', (degrees) => {
      const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
      const turn: Turn = (x, y) => ({ x: Math.round((x * cos - y * sin) * 1000) / 1000, y: Math.round((x * sin + y * cos) * 1000) / 1000 });
      const knees = (store: Store) => {
        drag(store, 'S', { 0: [0, 1.2], 1: [10, 1.2] }, turn);
        update(store, 'S', { base_height: 3.7 });
        drag(store, 'N', { 0: [10, 4.8], 1: [0, 4.8] }, turn);
        update(store, 'N', { base_height: 3.7 });
        const run = { ...cold, height: 1.2 * Math.SQRT2 };
        add(store, each([slope('Loft S', rect(0, 0, 10, 1.2), 1, 2.5, run), slope('Loft N', [[10, 6], [0, 6], [0, 4.8], [10, 4.8]], 1, 2.5, run)], degrees));
      };
      const cases: Array<[string, (store: Store) => void, number]> = [
        // 240 less two lofts of 10 x 1.2 x 1.2 / 2.
        [KNEES, knees, 225.6],
        // The wing's and the extension's own space stays.
        ['knee walls 1.2 in, beside a wing whose upper floor is at 2.1', knees, 290.85],
        ['knee walls 1.2 in, beside a wing whose upper floor is at 2', knees, 289.35],
        ['knee walls 1.2 in, beside a wing wider than the room, the gable External', knees, 325.6],
        ['attic with knee walls 1.2 in, a vaulted extension 5 m deep', knees, 319.35],
        ['attic with knee walls 1.2 in, a vaulted extension 6 m deep', knees, 345.6],
        [KNEES, (store) => toInternal(store, ['knee S', 'knee N']), 240],
        // 150, and 6 of the attic's 10 m: 6 x 9.
        [END, (store) => {
          drag(store, 'S', { 1: [6, 0], 2: [6, 3] }, turn);
          drag(store, 'N', { 0: [6, 6], 3: [6, 3] }, turn);
          add(store, each([slope('Loft S', rect(6, 0, 10, 3), 1, 2.5, cold), slope('Loft N', [[10, 6], [6, 6], [6, 3], [10, 3]], 1, 2.5, cold)], degrees));
        }, 204],
        [END, (store) => toInternal(store, ['end']), 240],
        // 150, and the room between the ends of the ridge, 4 x 9. The hip ends are the loft's roof already.
        [HIP, (store) => {
          drag(store, 'HS', { 0: [3, 0], 1: [7, 0] }, turn);
          drag(store, 'HN', { 0: [7, 6], 1: [3, 6] }, turn);
          for (const name of ['HW', 'HE']) update(store, name, cold);
          add(store, each([slope('Loft SW', [[0, 0], [3, 0], [3, 3]], 1, 2.5, cold), slope('Loft SE', [[7, 0], [10, 0], [7, 3]], 1, 2.5, cold), slope('Loft NW', [[3, 6], [0, 6], [3, 3]], 1, 2.5, cold), slope('Loft NE', [[10, 6], [7, 6], [7, 3]], 1, 2.5, cold)], degrees));
        }, 186],
        ['catslide over a vaulted kitchen, the wall over it External', (store) => toInternal(store, ['U2']), 495],
      ];
      for (const [name, fix, volume] of cases) {
        const store = home(turned(degrees)(homeNamed(name).specs));
        const others = checks(store).filter((message) => !notices(store).includes(message));
        expect(notices(store), name).toHaveLength(1);
        fix(store);
        expect(Math.abs(values(store).zones[0]![1] - volume), name).toBeLessThan(0.1);
        expect(checks(store), name).toEqual(others);
        // The saved file opens with the same values, and no notice.
        const again = reopened(saved(store));
        expect(values(again.store), name).toEqual(values(store));
        expect(again.lines, name).toEqual([]);
      }
    });
  });

  describe('which homes get the notice of a wall that the heated roof goes on past', () => {
    const cold = { is_unheated_pitched_roof: true };
    const cos = (deg: number) => Math.cos((deg * Math.PI) / 180);
    const at = (run: number, deg: number, more = {}) => ({ pitch: deg, height: run / cos(deg), ...more });
    /** Slopes at 45 degrees that end `out` m past the walls on each side, their feet as much lower. */
    const pair = (z: number, eaves: number, out = 0) => [slope('S', rect(-out, -out, 10 + out, 3), z, eaves - out, at(3 + out, 45)), slope('N', [[10 + out, 6 + out], [-out, 6 + out], [-out, 3], [10 + out, 3]], z, eaves - out, at(3 + out, 45))];
    const ends = (z: number, base: number) => [wall('gable W', [0, 6], [0, 0], z, base, 3, [[0, 0], [0.5, 3], [1, 0]]), wall('gable E', [10, 0], [10, 6], z, base, 3, [[0, 0], [0.5, 3], [1, 0]])];
    const upper = [...box('U', HOUSE, 1, 2.5, 2.5), floorAt('First floor', HOUSE, 1, 60)];
    const loft = floorAt('Loft', HOUSE, 2, 60);
    const attic = floorAt('Attic', HOUSE, 1, 60);
    /** An extension 4 m wide and 4 m deep on the south wall, with walls `h` m high. */
    const ext = (h: number, ...roof: Spec[]) => [wall('E0', [3, -4], [7, -4], 0, 0, h), wall('E1', [7, -4], [7, 0], 0, 0, h), wall('E3', [3, 0], [3, -4], 0, 0, h), ground('E ground', rect(3, -4, 7, 0), 16), ...roof];
    const lean = (h: number, deg: number, more = {}) => slope('Lean', rect(3, -4, 7, 0), 1, h, at(4, deg, more));
    /** A side extension with its ridge along the house's, 1 m lower: the house's roof runs past its gable, over it. */
    const side = (more = {}) => [wall('X0', [10, 0], [14, 0], 0, 0, 4), wall('X1', [14, 0], [14, 6], 0, 0, 4), wall('X2', [14, 6], [10, 6], 0, 0, 4), ground('X ground', rect(10, 0, 14, 6), 24),
      slope('X S', rect(10, 0, 14, 3), 1, 4, at(3, 45, more)), slope('X N', [[14, 6], [10, 6], [10, 3], [14, 3]], 1, 4, at(3, 45, more))];
    const open = [...storey.filter((e) => e.name !== 'W0'), wall('W0a', [0, 0], [3, 0], 0, 0, 2.5), wall('W0b', [7, 0], [10, 0], 0, 0, 2.5)];
    const twoStorey = (out: number, ...more: Spec[]) => [...storey, ...upper, ...pair(2, 5, out), ...ends(2, 5), ...more];
    /** A cottage with upper walls `k` m high, its eaves and verges `out` m past them. */
    const cottage = (k: number, out: number, ...more: Spec[]) => [...storey, wall('US', [0, 0], [10, 0], 1, 2.5, k), wall('UN', [10, 6], [0, 6], 1, 2.5, k), attic, ...pair(1, 2.5 + k, out),
      wall('gable W', [0, 6], [0, 0], 1, 2.5, 3 + k, [[0, k], [0.5, 3 + k], [1, k]]), wall('gable E', [10, 0], [10, 6], 1, 2.5, 3 + k, [[0, k], [0.5, 3 + k], [1, k]]), ...more];
    /** The roof of the extension, with a gable to the garden. */
    const gabled = (h: number, deg: number, more = {}) => [slope('G W', [[3, 0], [3, -4], [5, -4], [5, 0]], 1, h, at(2, deg, more)), slope('G E', [[7, -4], [7, 0], [5, 0], [5, -4]], 1, h, at(2, deg, more))];
    /** A room on the south wall from `x0` to `x1`, `d` m deep, under `roof`. */
    const jut = (p: string, x0: number, x1: number, d: number, roof: (plan: Array<[number, number]>) => Spec) => [wall(`${p}0`, [x0, -d], [x1, -d], 0, 0, 2.5), wall(`${p}1`, [x1, -d], [x1, 0], 0, 0, 2.5), wall(`${p}3`, [x0, 0], [x0, -d], 0, 0, 2.5),
      ground(`${p} ground`, rect(x0, -d, x1, 0), (x1 - x0) * d), roof(rect(x0, -d, x1, 0))];
    const flatOver = (plan: Array<[number, number]>) => flat('Jut roof', plan, 2.5);
    const coldOver = (d: number) => (plan: Array<[number, number]>) => slope('Jut roof', plan, 1, 2.5, at(d, 30, cold));
    const deepEaves = (d: number) => slope('S', rect(0, -d, 10, 3), 2, 5 - d, at(3 + d, 45));
    const RIGHT: Array<[string, Spec[]]> = [
      ...[0, 0.3, 0.6].flatMap((out) => [0.5, 1, 1.5].flatMap((k) => [[2.5, 45], [2.3, 40], [2.5, 30]].flatMap(([h, deg]) => [cold, {}].map((more): [string, Spec[]] => (
        [`cottage, ${k} m upper walls, eaves ${out}, a ${more === cold ? 'cold' : 'vaulted'} gabled extension at ${deg}`, cottage(k, out, ...ext(h!, ...gabled(h!, deg!, more)))]))))),
      ...[0.3, 0.6].flatMap((out): Array<[string, Spec[]]> => [
        [`cottage, eaves ${out}, a lean-to`, cottage(1, out, ...ext(2.3, lean(2.3, 4)))],
        [`two storeys, eaves ${out}, a cold gabled extension`, twoStorey(out, loft, ...ext(2.5, ...gabled(2.5, 45, cold)))],
        [`two storeys, eaves ${out}, a vaulted gabled extension`, twoStorey(out, loft, ...ext(2.5, ...gabled(2.5, 45)))],
        [`two storeys, a flat-roofed bay as deep as the eaves, ${out}`, twoStorey(out, loft, ...jut('B', 3, 5, out, flatOver))],
        [`two storeys, a cold bay as deep as the eaves, ${out}`, twoStorey(out, loft, ...jut('B', 3, 5, out, coldOver(out)))],
        [`cottage, a flat-roofed bay as deep as the eaves, ${out}`, cottage(1, out, ...jut('B', 3, 5, out, flatOver))],
        [`cottage, a cold bay as deep as the eaves, ${out}`, cottage(1, out, ...jut('B', 3, 5, out, coldOver(out)))],
      ]),
      ['cottage, eaves 0.6, a porch 1.5 m deep', cottage(1, 0.6, ...jut('P', 4, 6, 1.5, coldOver(1.5)))],
      // An extension 4 m deep, and beside it a part whose outer wall is under the same eave.
      ['cottage, eaves 0.6, an extension of 4 m and one of 0.5 m beside it', cottage(1, 0.6, ...ext(2.5, ...gabled(2.5, 45)), ...jut('B', 7, 9, 0.5, flatOver))],
      ['two storeys, verge 0.6, a bay on the gable wall as deep as the verge', twoStorey(0.6, loft, wall('B0', [10, 2], [10.6, 2], 0, 0, 2.5), wall('B1', [10.6, 2], [10.6, 4], 0, 0, 2.5), wall('B2', [10.6, 4], [10, 4], 0, 0, 2.5), ground('B ground', rect(10, 2, 10.6, 4), 1.2), flat('B roof', rect(10, 2, 10.6, 4), 2.5))],
      // Posts are not walls, and the ground under them is no floor.
      ['two storeys, the slope on over a verandah of 2 m', [...storey, ...upper, deepEaves(2), pair(2, 5)[1]!, ...ends(2, 5), loft]],
      ['bungalow, a carport of 3 m under the run-on of the roof at its gable', [...storey, ...ends(1, 2.5), slope('S', rect(0, 0, 13, 3), 1, 2.5, at(3, 45)), slope('N', [[13, 6], [0, 6], [0, 3], [13, 3]], 1, 2.5, at(3, 45))]],
      ...[0, 0.3, 0.6, 1].flatMap((out): Array<[string, Spec[]]> => [
        [`bungalow, eaves ${out}`, [...storey, ...pair(1, 2.5, out), ...ends(1, 2.5)]],
        [`eaves ${out}, no lean-to`, twoStorey(out, loft)],
        [`eaves ${out}, a cold lean-to`, twoStorey(out, ...ext(2.5, lean(2.5, 20, cold)))],
        [`eaves ${out}, a vaulted lean-to`, twoStorey(out, loft, ...ext(2.5, lean(2.5, 20)))],
        [`eaves ${out}, a glazed lean-to`, twoStorey(out, loft, ...ext(2.2, { ...lean(2.2, 15), type: 'BuildingElementTransparent', is_unheated_pitched_roof: undefined }))],
        [`eaves ${out}, a cold lean-to as deep as the eaves`, twoStorey(out, ...ext(2.5, slope('Lean', rect(3, -Math.max(out, 0.6), 7, 0), 1, 2.5, at(Math.max(out, 0.6), 20, cold)), wall('step', [3, -1], [7, -1], 0, 0, 2.5)))],
        [`eaves ${out}, a flat-roofed extension`, twoStorey(out, loft, ...ext(2.5, flat('E flat', rect(3, -4, 7, 0), 2.5)))],
        [`verge ${out}, a lower side extension, cold`, twoStorey(out, ...side(cold))],
        [`verge ${out}, a lower side extension, vaulted`, twoStorey(out, ...side())],
      ]),
      ['a loft room, an open lean-to 0.29 m under the eaves', [...open, ...pair(1, 2.5), ...ends(1, 2.5), attic, ...ext(2, lean(2, 3))]],
      ['a vault, an open lean-to 0.29 m under the eaves', [...open, ...pair(1, 2.5), ...ends(1, 2.5), ...ext(2, lean(2, 3))]],
      ['gables 0.4 m over the roof as parapets', [...storey, ...pair(1, 2.5), wall('gable W', [0, 6], [0, 0], 1, 2.5, 3.4, [[0, 0.4], [0.5, 3.4], [1, 0.4]]), wall('gable E', [10, 0], [10, 6], 1, 2.5, 3.4, [[0, 0.4], [0.5, 3.4], [1, 0.4]])]],
      ['a clerestory, its wall drawn', [...storey, slope('low', rect(0, 0, 10, 3), 1, 2.5, at(3, 20)), slope('high', [[10, 6], [0, 6], [0, 3], [10, 3]], 1, 3.6, at(3, 20)), wall('clere', [0, 3], [10, 3], 1, 3.59, 1.1)]],
      ['a saltbox', [...storey, slope('S', rect(0, 0, 10, 2), 1, 2.5, at(2, 45)), slope('N', [[10, 6], [0, 6], [0, 2], [10, 2]], 1, 2.5, at(4, 26.565))]],
      ['a butterfly', [...storey.map((e) => (/^W[02]$/.test(e.name) ? { ...e, height: 2.5 + 3 * Math.tan(Math.PI / 12) } : e)), slope('S', [[10, 3], [0, 3], [0, 0], [10, 0]], 1, 2.5, at(3, 15)), slope('N', [[0, 3], [10, 3], [10, 6], [0, 6]], 1, 2.5, at(3, 15))]],
      ['an M roof', [...storey, ...[0, 3].flatMap((y) => [slope(`S${y}`, rect(0, y, 10, y + 1.5), 1, 2.5, at(1.5, 40)), slope(`N${y}`, [[10, y + 3], [0, y + 3], [0, y + 1.5], [10, y + 1.5]], 1, 2.5, at(1.5, 40))])]],
      ['a pair of monopitches side by side', [...storey, slope('one', rect(0, 0, 5, 6), 1, 2.5, at(6, 10)), slope('two', rect(5, 0, 10, 6), 1, 2.5, at(6, 10))]],
      ['two monopitches in steps, the wall between them drawn', [...storey, slope('one', rect(0, 0, 10, 3), 1, 2.5, at(3, 15)), slope('two', rect(0, 3, 10, 6), 1, 4, at(3, 15)), wall('step', [0, 3], [10, 3], 1, 3.3, 0.7)]],
      ...['mansard, 8 m deep', 'mansard, knee walls where the slopes change', 'split level, half the house 1.25 m up and vaulted', 'loft room, a dormer on each side', 'rear dormer of 8 m, its front and cheeks from the floor']
        .filter((name) => !VOLUME_BEHIND_WALLS.has(name)).map((name): [string, Spec[]] => [name, [...homeNamed(name).specs]]),
    ];

    // --- Homes with the notice, until the heated roof ends at the walls or the walls are Internal.
    const D = 1.1;
    /** A bungalow with knee walls 1.1 m in, its slopes on over the lofts. */
    const knees = (roof = pair(1, 2.5)) => [...storey, ...roof, ...ends(1, 2.5), wall('kS', [0, D], [10, D], 1, 2.5, D), wall('kN', [10, 6 - D], [0, 6 - D], 1, 2.5, D), floorAt('Attic', rect(0, D, 10, 6 - D), 1, 10 * (6 - 2 * D))];
    const lofts = (deg: number, eaves = 2.5) => [slope('Loft S', rect(0, 0, 10, D), 1, eaves, at(D, deg, cold)), slope('Loft N', [[10, 6], [0, 6], [0, 6 - D], [10, 6 - D]], 1, eaves, at(D, deg, cold))];
    const without = (specs: Spec[], name: RegExp) => specs.filter((e) => !name.test(e.name));
    const oneSide = [...without(knees(), /^(kN|Attic)$/), floorAt('Attic', rect(0, D, 10, 6), 1, 10 * (6 - D))];
    /** The cottage with its south slope on to the wall of a kitchen 1 m deep. */
    const catslide = [...without(cottage(1, 0), /^S$/), slope('S', rect(0, -1, 10, 3), 1, 2.5, at(4, 45)), ...jut('X', 0, 10, 1, flatOver).slice(0, 4)];
    const END = 'attic of 6 m, an end wall to the loft (drawn south)';
    const HIPS = 'hip, knee walls set in 1.2 all round';
    const hipLofts = (deg: number) => [slope('Loft S', [[0, 0], [10, 0], [8.8, 1.2], [1.2, 1.2]], 1, 2.5, at(1.2, deg, cold)), slope('Loft N', [[10, 6], [0, 6], [1.2, 4.8], [8.8, 4.8]], 1, 2.5, at(1.2, deg, cold)),
      slope('Loft W', [[0, 6], [0, 0], [1.2, 1.2], [1.2, 4.8]], 1, 2.5, at(1.2, deg, cold)), slope('Loft E', [[10, 0], [10, 6], [8.8, 4.8], [8.8, 1.2]], 1, 2.5, at(1.2, deg, cold))];
    const [S, N] = ["'kS'", "'kN'"];
    const southOuter = (specs: Spec[], ...by: Spec[]) => [...without(specs, /^W0$/), ...by];
    const slopesFrom = (short: number) => [slope('S', rect(0, short, 10, 3), 1, 2.5, at(3 - short, 45)), slope('N', [[10, 6 - short], [0, 6 - short], [0, 3], [10, 3]], 1, 2.5, at(3 - short, 45))];
    const WRONG: Array<[string, Spec[], string]> = [
      ['knee walls', knees(), `${S} and ${N}`],
      ...[20, 30, 40, 45, 50].flatMap((deg) => [2.5, 2.4].map((eaves): [string, Spec[], string] => [`knee walls, the lofts drawn first at ${deg} from ${eaves}`, [...knees(), ...lofts(deg, eaves)], `${S} and ${N}`])),
      ['knee walls, a flat ceiling drawn over the lofts first', [...knees(), ...lofts(45).map((e) => ({ ...e, pitch: 0, type: 'BuildingElementAdjacentUnconditionedSpace_Simple' }))], `${S} and ${N}`],
      ['knee walls, one loft drawn first', [...knees(), lofts(30)[0]!], `${S} and ${N}`],
      ['a knee wall on one side', oneSide, S],
      ['a knee wall on one side, its loft drawn first', [...oneSide, lofts(30)[0]!], S],
      ['a knee wall on one side, a lean-to past the house wall', [...oneSide, ...ext(2, lean(2, 3))], S],
      ['a catslide', catslide, "'US'"],
      ...[30, 35, 45].map((deg): [string, Spec[], string] => [`a catslide, its loft drawn first at ${deg}`, [...catslide, slope('Loft X', rect(0, -1, 10, 0), 1, 2.5, at(1, deg, cold))], "'US'"]),
      ['a catslide, a flat ceiling over the kitchen', [...catslide, flat('Kitchen ceiling', rect(0, -1, 10, 0), 2.5)], "'US'"],
      ['an end wall', [...homeNamed(END).specs], "'end'"],
      ['an end wall, the lofts drawn first at 30', [...homeNamed(END).specs, slope('Loft S', rect(6, 0, 10, 3), 1, 2.5, at(3, 30, cold)), slope('Loft N', [[10, 6], [6, 6], [6, 3], [10, 3]], 1, 2.5, at(3, 30, cold))], "'end'"],
      ['an end wall, no gable drawn on the loft', without([...homeNamed(END).specs], /^gable E$/), "'end'"],
      ['a hip, knee walls all round', [...homeNamed(HIPS).specs], "'knee0', 'knee1', 'knee2' and 'knee3'"],
      ['a hip, the lofts drawn first at 30', [...homeNamed(HIPS).specs, ...hipLofts(30)], "'knee0', 'knee1', 'knee2' and 'knee3'"],
      // --- Where the outer wall is in doubt: the assessor sees a loft with a wall at its outer side.
      ...[0.05, 0.15, 0.3].flatMap((d) => [[], lofts(30)].flatMap((more): Array<[string, Spec[], string]> => [
        [`the slopes ${d} past the outer walls${more.length ? ', the lofts drawn first' : ''}`, [...knees(pair(1, 2.5, d)), ...more], `${S} and ${N}`],
        [`the slopes ${d} short of the outer walls${more.length ? ', the lofts drawn first' : ''}`, [...knees(slopesFrom(d)), ...more], `${S} and ${N}`],
        [`the slopes ${d} past the outer walls, their feet at the walls' tops${more.length ? ', the lofts drawn first' : ''}`, [...knees([slope('S', rect(0, -d, 10, 3), 1, 2.5, at(3 + d, 45)), slope('N', [[10, 6 + d], [0, 6 + d], [0, 3], [10, 3]], 1, 2.5, at(3 + d, 45))]), ...more], `${S} and ${N}`],
      ])),
      ['the outer wall in three pieces', southOuter(knees(), wall('p1', [0, 0], [4, 0], 0, 0, 2.5), wall('p2', [4, 0], [5, 0], 0, 0, 2.5), wall('p3', [5, 0], [10, 0], 0, 0, 2.5)), `${S} and ${N}`],
      ['the outer wall in two pieces, open between', southOuter(knees(), wall('p1', [0, 0], [3, 0], 0, 0, 2.5), wall('p3', [7, 0], [10, 0], 0, 0, 2.5)), `${S} and ${N}`],
      ['the outer wall a party wall', knees().map((e) => (e.name === 'W0' ? { ...e, type: 'BuildingElementPartyWall' } : e)), `${S} and ${N}`],
      ['the outer wall to an unheated space', knees().map((e) => (e.name === 'W0' ? { ...e, type: 'BuildingElementAdjacentUnconditionedSpace_Simple' } : e)), `${S} and ${N}`],
      ['one storey, knee walls on its ceiling, drawn on the ground storey', without(knees(), /^Attic$/).map((e) => (/^k[SN]$/.test(e.name) ? { ...e, coordinates: e.coordinates.map((c) => ({ ...c, z: 0 })) } : e)), `${S} and ${N}`],
      // The space under a heated slope counts up to the highest one, so a bay whose own roof is heated counts up to the eave until the eave ends at the wall.
      ['a vaulted bay as deep as the eaves, 0.6', twoStorey(0.6, loft, ...jut('B', 3, 5, 0.6, (plan) => slope('Bay roof', plan, 1, 2.5, at(0.6, 30)))), "'U0'"],
      ['one storey, knee walls on its ceiling, no attic floor', without(knees(), /^Attic$/), `${S} and ${N}`],
    ];

    it.each([0, 17])('a wall that the heated roof goes on past, over a loft or a room, is named (turned %s)', (degrees) => {
      const named = (message: string) => message.match(/^The heated roof goes on past walls? (.*?)\. End /)?.[1] ?? message;
      expect(WRONG.map(([name, specs]) => [name, notices(home(turned(degrees)(specs))).map(named)])).toEqual(WRONG.map(([name, , walls]) => [name, [walls]]));
    });

    it('a loft flat with no storey drawn below has nothing past its knee walls: the roof ends at them, as its own notice says', () => {
      const store = home(without(knees(), /^(W\d|Ground)$/));
      expect(notices(store)).toEqual([]);
      expect(checks(store).filter((message) => message.startsWith('The roof extends past the walls.'))).toHaveLength(2);
    });

    it.each([0, 17])('a home drawn right has none (turned %s)', (degrees) => {
      expect(RIGHT.flatMap(([name, specs]) => notices(home(turned(degrees)(specs))).map((message) => `${name}: ${message}`))).toEqual([]);
    });

    it.each([`${root}apps/cli/src/__tests__/fixtures/bungalow_flat_dormer.csv`, `${root}crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_mono_run_on_warm.csv`])('the cheeks of a dormer or a bay roof, detached: %s', (file) => {
      const store = opened(readFileSync(file, 'utf8'));
      const roofs = () => all(store).filter((e) => (e.extra_json?.hemie_bundle as { kind?: string } | undefined)?.kind === 'roof');
      while (roofs().length) detachPart(store as never, roofs()[0]! as never);
      expect(all(store).some(isHandDrawnSlope)).toBe(true);
      expect(notices(store)).toEqual([]);
    });

    it('a clerestory with no wall drawn is told to draw it, and the wall takes the notice off', () => {
      const store = home([...storey, slope('low', rect(0, 0, 10, 3), 1, 2.5, at(3, 20)), slope('high', [[10, 6], [0, 6], [0, 3], [10, 3]], 1, 3.6, at(3, 20))]);
      expect(notices(store)).toEqual(["Roof slope 'low' ends 1.1 m below roof slope 'high' where they meet. Set its base height to 3.6 m, correct its pitch, or draw the wall between them."]);
      add(store, [wall('clere', [0, 3], [10, 3], 1, 3.59, 1.1)]);
      expect(notices(store)).toEqual([]);
    });
  });

  describe('a heated slope with no wall up to it at the edge of the home', () => {
    const vault = homeNamed(VAULT).specs;
    const party = { type: 'BuildingElementPartyWall' };
    const as = (specs: readonly Spec[], name: string, more: object): Spec[] => specs.map((e) => (e.name === name ? { ...e, ...more } : e));
    const no = (specs: readonly Spec[], ...names: string[]): Spec[] => specs.filter((e) => !names.includes(e.name));
    const OPEN = (roofs: string, walls: string) => [`The heated space under roof ${roofs} is open at the side. Draw a wall there, from the top of ${walls} up to the roof.`];
    const SN = "slopes 'S' and 'N'";
    const LEAN = homeNamed('lean-to vault at 15 degrees').specs;
    const CROSS = homeNamed('cross gables, vaulted, the main slope cut at the valleys').specs;
    const HALF = homeNamed('half-hips, 8 m deep').specs;
    const end = (name: string, x: number, y0: number, y1: number, base: number, height: number) => wall(name, [x, y0], [x, y1], base ? 1 : 0, base, height);
    const across = (name: string, y0: number, y1: number, base: number, pitch: number) => slope(name, [[0, y0], [10, y0], [10, y1], [0, y1]], 1, base, { pitch, height: Math.abs(y1 - y0) / Math.cos((pitch * Math.PI) / 180) });
    const deg = (rise: number, run: number) => (Math.atan(rise / run) * 180) / Math.PI;
    const mansard = [across('S low', 0, 1.5, 2.5, deg(3, 1.5)), across('N low', 6, 4.5, 2.5, deg(3, 1.5)), across('S top', 1.5, 3, 5.5, 45), across('N top', 4.5, 3, 5.5, 45)];
    // The ridge is 3 m in from the high eaves and 4.7 m from the low: (3 (2.5 + 5.5) / 2 + 4.7 (0.8 + 5.5) / 2) / 7.7 = 3.48.
    const catslide = (mean: boolean) => [wall('front', [0, 0], [10, 0], 0, 0, 2.5), wall('back', [10, 7.7], [0, 7.7], 0, 0, 0.8), end('end E', 10, 0, 7.7, 0, mean ? 3.48 : 0.8), end('end W', 0, 7.7, 0, 0, mean ? 3.48 : 0.8),
      ground('Ground', rect(0, 0, 10, 7.7), 77), across('S', 0, 3, 2.5, 45), across('N', 7.7, 3, 0.8, 45)];
    // Each half of a gable of 6 m at 45 degrees is 3 x 3 / 2 = 4.5 m2.
    const HOMES: Array<[string, readonly Spec[], string[]]> = [
      ['both gables', vault, []],
      ['one gable', no(vault, 'gable E'), OPEN(SN, "wall 'W1'")],
      ['no gable', no(vault, 'gable E', 'gable W'), OPEN(SN, "walls 'W1' and 'W3'")],
      ['no gable, a room under the slopes', [...no(vault, 'gable E', 'gable W'), floorAt('Attic', HOUSE, 1, 60)], OPEN(SN, "walls 'W1' and 'W3'")],
      ['a gable of its mean height, 1.5 m', as(vault, 'gable E', { height: 1.5, extra_json: {} }), []],
      // The gable is 9 m2 with or without the stair hole beside it.
      ['the same, beside a stair hole of 1 x 3 m', [...as(vault, 'gable E', { height: 1.5, extra_json: {} }), floorAt('Attic', [[0, 0], [10, 0], [10, 1.5], [9, 1.5], [9, 4.5], [10, 4.5], [10, 6], [0, 6]], 1, 57)], []],
      // The north half is 9 m2 for 4.5: what it has too much is not wall on the south half, 4.5 m2 open.
      ['half a gable twice as high, the other half not drawn', [...no(vault, 'gable E'), end('half', 10, 3, 6, 2.5, 3)], OPEN("slope 'S'", "wall 'W1'")],
      // 1.5 x 3 / 2 + 1.5 (3 + 4.5) / 2 = 7.875 m2 on each side of the ridge: 15.75 / 6 = 2.625.
      ['a mansard, each end a wall of its mean height', [...storey, ...mansard, end('gable E', 10, 0, 6, 2.5, 2.625), end('gable W', 0, 6, 0, 2.5, 2.625)], []],
      ['a mansard with no end walls', [...storey, ...mansard], OPEN("slopes 'S low', 'N low', 'S top' and 'N top'", "walls 'W1' and 'W3'")],
      ['a catslide, each end a wall of its mean height', catslide(true), []],
      ['a catslide with walls to its low eaves', catslide(false), OPEN(SN, "walls 'end E' and 'end W'")],
      ['party walls in the gables', as(as(vault, 'gable E', party), 'gable W', party), []],
      ['an attached home behind the gable', as(vault, 'gable E', { type: 'BuildingElementAdjacentConditionedSpace' }), []],
      ['the storey walls drawn up to the roof', [...no(vault, 'gable E', 'gable W', 'W1', 'W3'), wall('W1', [10, 0], [10, 6], 0, 0, 5.5, [[0, 2.5], [0.5, 5.5], [1, 2.5]]), wall('W3', [0, 6], [0, 0], 0, 0, 5.5, [[0, 2.5], [0.5, 5.5], [1, 2.5]])], []],
      ['a gable with a window', [...vault, { ...wall('Window', [10, 2], [10, 4], 1, 3, 1), type: 'BuildingElementTransparent', parent_element: 'gable E' }], []],
      ['a hip', homeNamed('hipped vault, no gables').specs, []],
      ['half-hips', HALF, []],
      // 2 x 2 / 2 = 2 m2 at each end of each slope, and 4 x 2 m under each hip.
      ['half-hips with no walls under them', HALF.filter((e) => !/^gable/i.test(e.name)), OPEN(SN, "walls 'W1' and 'W3'")],
      ['a one-way slope over walls up to it', homeNamed('lean-to vault at 8 degrees, its walls drawn up to the roof').specs, []],
      // Its high side is 10 x 6 tan 15 = 16.1 m2, and each end 4.8 m2.
      ['a one-way slope over walls to its eaves', LEAN, OPEN("slope 'Lean'", "walls 'W1', 'W2' and 'W3'")],
      ['a one-way slope with its high wall alone', [...LEAN, wall('high', [10, 6], [0, 6], 1, 2.5, 1.61)], OPEN("slope 'Lean'", "walls 'W1' and 'W3'")],
      ['a wing whose roof meets the main slope', CROSS, []],
      // 2 x 2 / 2 = 2 m2 each side of the wing's ridge.
      ['the wing with its gable wall to the eaves', as(CROSS, 'G0', { height: 2.5, extra_json: {} }), OPEN("slopes 'Wing W' and 'Wing E'", "wall 'G0'")],
      // The dormer's walls do not close, which stops the run with its own message.
      ['a dormer with its front missing', [...vault, floorAt('Attic', HOUSE, 1, 60), flat('Dr', rect(4, 1, 6, 2.1), 4.6), wall('Cheek W', [4, 2.1], [4, 1], 1, 3.5, 1.1), wall('Cheek E', [6, 1], [6, 2.1], 1, 3.5, 1.1)], []],
      ['a cold loft', no(vault, 'gable E', 'gable W').map((e) => (/^[SN]$/.test(e.name) ? { ...e, is_unheated_pitched_roof: true } : e)), []],
      // The end of the space behind each partition is 1.2 x 1.2 / 2 = 0.72 m2: too small for a notice.
      ['partitions 1.2 m in, the gables between them', [...storey, ...slopes(1, 2.5), floorAt('Attic', HOUSE, 1, 60), ...homeNamed('knee walls set in 1.2, floor to the walls').specs.filter((e) => /^(knee|gable)/.test(e.name)).map((e) => (e.name.startsWith('knee') ? { ...e, type: 'BuildingElementAdjacentConditionedSpace' } : e))], []],
    ];
    it.each([0, 17])('is told once, on the roof, and a sound home never (turned %s)', (degrees) => {
      expect(HOMES.map(([name, specs]) => [name, openEnds(home(turned(degrees)(specs)))])).toEqual(HOMES.map(([name, , said]) => [name, said]));
    });

    it('goes when the wall that it asks for is drawn with its top Under roof, with no other message, and the wall is 9 m2', () => {
      const store = home(no(vault, 'gable E'));
      const drawn = wall('gable E', [10, 0], [10, 6], 1, 2.5, 3);
      const { profile } = deriveWallEdgeFromRoofs(drawn as never, all(store), withEffectiveStoreyHeights(store.getState().floors, all(store)), 0, 'top')!;
      expect(profiledFaceMeanHeight(profile) * 6).toBeCloseTo(9, 2);
      add(store, [wall('gable E', [10, 0], [10, 6], 1, 2.5, 3, profile.map(({ t, h }) => [t, h]))]);
      expect(checks(store).sort()).toEqual(checks(home(vault)).sort());
      expect(openEnds(store)).toEqual([]);
    });

    it('names a gable that stops short of the slopes over it, and says nothing for an existing building on HEM:EPC', () => {
      expect(openEnds(home(vault.map((e) => (/^[SN]$/.test(e.name) ? { ...e, base_height: 3.5 } : e))))).toEqual(OPEN(SN, "walls 'gable W' and 'gable E'"));
      const existing = createGeometryStore({ schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true, modelProfile: 'epc' }) } as never });
      existing.getState().loadFromCSV(saved(home(no(vault, 'gable E'))));
      expect(existing.getState().complianceSettings.IsExistingBuilding).toBe(true);
      expect(all(existing).some(isHandDrawnSlope)).toBe(true);
      expect(openEnds(existing)).toEqual([]);
    });

    it('is not on a room in the roof or a vaulted ceiling that Vulcan draws, nor on one that is detached', () => {
      let detached = 0;
      for (const use of [undefined, 'vaulted'] as const) for (const plan of randomRoomPlans(12)) {
        const store = home([]);
        if (!drawRoomPlan(store as never, { ...plan, ...(use ? { use, room: undefined } : {}) })) continue;
        expect(openEnds(store), JSON.stringify(plan)).toEqual([]);
        const roofs = () => all(store).filter((e) => (e.extra_json?.hemie_bundle as { kind?: string } | undefined)?.kind === 'roof');
        while (roofs().length) detachPart(store as never, roofs()[0]! as never);
        if (all(store).some(isHandDrawnSlope)) detached += 1;
        expect(openEnds(store), `detached ${JSON.stringify(plan)}`).toEqual([]);
      }
      expect(detached).toBeGreaterThan(10);
      for (const file of ['bungalow_conservatory_dual', 'estimated-conservatory-converts']) expect(openEnds(opened(readFileSync(`${root}apps/cli/src/__tests__/fixtures/${file}.csv`, 'utf8'))), file).toEqual([]);
    });
  });

  it('undo gives the values before a change to a slope', () => {
    const store = home(homeNamed(VAULT).specs);
    const before = values(store);
    update(store, 'S', { base_height: 3.5 });
    expect(values(store).zones[0]![1]).toBeGreaterThan(before.zones[0]![1]);
    store.getState().undo();
    expect(values(store)).toEqual(before);
  });

  it('gives HEM:FHS the volume and the ventilation zone height', async () => {
    const store = home(homeNamed('two storeys and a loft room, slopes on storey 2').specs);
    const response = convertOpenedCsv(wasm, saved(store), 'fhs', await loadCommunitySchemaText('fhs'), defaultsTemplateText);
    if (!response.ok) throw new Error(response.error);
    expect(response.json).toMatchObject({ Zone: { 'Zone 1': { volume: 390 } }, InfiltrationVentilation: { ventilation_zone_base_height: 0, Leaks: { ventilation_zone_height: 8 } } });
  });
});
