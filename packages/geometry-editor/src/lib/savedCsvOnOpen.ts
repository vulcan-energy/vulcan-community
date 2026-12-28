// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import type { Element, ThermalBridgeLinear, Zone } from '../geometry/types';
import { formatGeometryCsvField } from '../../../geometry-document/src/geometryCsvSections';
import { parseCsvLine, parseCsvSections } from '../geometry/io/csvSectionRows';
import { DESIGN_FACTS_STATED_METADATA_KEY, parseCsvToGeometry } from '../geometry/io/parseCsvToGeometry';
import { BUILDING_SECTIONS } from '../geometry/io/ingestGeometryTabularSections';
import { heatPumpCircuitControllerOnOpen, oldCircuitPresetValuesOnOpen, legacyEmitterCircuitsOnOpen, templateFabricFillOnOpen } from '../geometry/io/csvSemanticMigration';
import { plainMessageError } from './jsonTypes';
import { provenanceTableFromMetadata } from './provenance';
import { fabricPresetForTarget, followedElementsById, hasFabricPresetRules, openedFabricPreset } from './fabricPreset';
import { openFieldTerrainOnOpen, suburbanTerrainOnOpen, templateRowsOnOpen } from './globalSettingsValidation';
import { editorFloorsAndElementsForParsedCsv } from './floorDerivation';
import { groundUWholeBasement, hasGroundUValueCalculator } from './groundFloor';
import { groundFloorsOnOpen, groundFloorsOnOpenMayChange, groundPerimetersOnOpen, readExtraJsonRecord } from './groundSuspendedFabricSync';
import { openAreasToCheck } from './windowOpenings';
import { OLD_EQUIVALENT_AREA_KEY, windowOpenAreasOnOpen } from './equivalentAreaOnOpen';
import { OPENING_STYLE_KEY } from './windowOpenArea';
import { runOpenFix } from '../geometry/io/openFixes';
import { heatSourceKeysOnOpen } from './systemRowKeys';
import { staleUfhProductsOnOpen } from './ufhProductsOnOpen';
import { openConservatoryWallsOnOpen, wallBridgeLinesOnOpen } from './hemieBundles';
import { getElementEffectiveArea, getElementGrossArea } from './elementArea';
import { constructionOf, ownsConstruction, roofWallConstructionsOnOpen } from './roofWallConstruction';
import { sectionWidthsOnOpen } from './sectionWidthsOnOpen';
import { securityRisksOnOpen } from './securityRisksOnOpen';
import { OLD_SECURITY_RISK_MARK } from './windowSecurityRisk';
import { hostedStoreysOnOpen } from './hostedStoreysOnOpen';
import { statedVentilationBaseHeight, resolveVentilationZoneBaseDrawingZ } from './effectiveDwellingDetails';
import { openNoticeLine, ventilationHeightLeftOut } from './openNoticeLine';
import { type OverrideDescriptor, ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR, ZONE_HEIGHT_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { calculateSuggestedVentilationHeight, isEarlierVentilationHeight, LABEL_AREA_SOURCE, withEffectiveStoreyHeights } from './zoneDerivation';
import { isSavedStoreyHeight, savedZones, UNREAD_FOR_EXISTING, ZONE_COLUMNS, zoneCells, type ZoneColumn, zonesFromDrawing, zoneValueReason } from './zonesFromDrawing';

const GROUND_SECTION = 'Ground Elements';

/** The target rules the open fix reads, for the model's settings (the host's `targetRules`). */
export type SavedCsvRules = (modelSettings: Readonly<Record<string, unknown>>) => Pick<TargetRules,
  'constructionBands' | 'requiredMetadataRows' | 'storeyBuildTypes' | 'modelProfile' | 'arealHeatCapacity' | 'partyWallUByCavity'>;

/**
 * A saved CSV with the ground floor values that opening it in the editor corrects
 * (`groundFloorsOnOpen` and `groundPerimetersOnOpen`, the owners: an exposed perimeter or a calculated U-value an earlier
 * build derived wrongly), for a path that reads the file without opening it (a batch run, the
 * command line, the assistant's tools), and the open-notice line for each change. A window's open area takes the
 * editor's open fixes too (`windowOpenAreasOnOpen`), and the old-rule values to check are listed. The editor's
 * other open fixes do not run here, nor the refits that run before it on open (layer material
 * properties, derived fabric values), so a stated U-value is checked against the build-up as saved.
 * A file with no such value comes back as it is.
 *
 * First, each heat source takes its own entry (heatSourceKeysOnOpen), underfloor heating loses a radiator's type an earlier editor left on it (staleUfhProductsOnOpen), and a
 * window with one glazing section its section width (sectionWidthsOnOpen). A roof's wall takes the rest of its storey
 * wall's construction, and `toCheck` and `writeInChecks` list one that states another (roofWallConstructionsOnOpen).
 *
 * A conservatory open to the home gets the outside wall above its roof (openConservatoryWallsOnOpen), and a thermal bridge
 * line stops at the opening of a bay or conservatory (wallBridgeLinesOnOpen).
 *
 * Then, on HEM:FHS, a circuit holding the old library preset's demo values loses them, and a file
 * saved before Vulcan asked for its design facts takes the values it ran with from the defaults
 * template, as the editor's open does (the same owners: oldCircuitPresetValuesOnOpen,
 * templateFabricFillOnOpen, templateRowsOnOpen); `writeIns` lists the values written in, with the heating
 * circuits a file saved before its emitters named their space heating ran with (legacyEmitterCircuitsOnOpen) and the
 * Suburban terrain a file with none ran with (suburbanTerrainOnOpen) and the notional controller of a heat pump circuit
 * with none (heatPumpCircuitControllerOnOpen), which `toCheck` and `writeInChecks` also list.
 *
 * Then a window, door, vent or fan an earlier editor left on another storey than its wall goes to its wall's (hostedStoreysOnOpen).
 * Each zone takes its values from the drawing, as the editor's open and save give them (`zonesFromDrawing`, the one
 * owner). `zones` lists each stated value that changes: the file's value, the run's, and how to keep the file's.
 *
 * Last, a window loses a security risk that the assessor did not choose (`securityRisksOnOpen`, the one owner).
 */
export function savedCsvOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[]; writeIns: string[]; drawn: string[]; zones: string[]; toCheck: string[]; writeInChecks: string[] } {
  const heatSources = heatSourcesOnOpen(csv);
  const ufh = ufhProductsOnOpen(heatSources.csv);
  const widths = windowSectionWidthsOnOpen(ufh.csv);
  const roofWalls = roofWallsOnOpen(widths.csv);
  const conservatories = conservatoryWallsOnOpen(roofWalls.csv);
  const bridges = bridgeLinesOnOpen(conservatories.csv);
  const ground = groundOnOpen(bridges.csv, rules);
  const openAreas = openAreasOnOpen(ground.csv, rules);
  const circuits = legacyCircuitsOnOpen(openAreas.csv, rules);
  const written = writeInsOnOpen(circuits.csv, rules);
  const terrain = terrainOnOpen(written.csv, rules);
  const hosted = hostedOnOpen(terrain.csv);
  const zones = zonesOnOpen(hosted.csv, rules);
  const risks = windowSecurityRisksOnOpen(csv, zones.csv, rules);
  return {
    csv: risks.csv,
    lines: [...ufh.lines, ...widths.lines, ...roofWalls.lines, ...conservatories.lines, ...bridges.lines, ...ground.lines, ...openAreas.lines, ...written.lines, ...hosted.lines, ...risks.lines],
    writeIns: [...circuits.lines, ...written.writeIns, ...terrain.lines],
    drawn: [...written.drawn, ...zones.drawn],
    zones: zones.changed,
    toCheck: [...written.toCheck, ...terrain.toCheck, ...toCheckOnOpen(terrain.csv, rules), ...roofWalls.toCheck, ...heatSources.toCheck],
    // The checks of values written in, and of the roofs' walls: a run lists them, where the converter warns of no such value.
    writeInChecks: [...written.toCheck, ...terrain.toCheck, ...roofWalls.toCheck, ...heatSources.toCheck],
  };
}

/** The Zone rows with the values the drawing and its labels give (`zonesFromDrawing`): `changed` lists the stated values it changes, `drawn` the blank ones it fills. */
function zonesOnOpen(csv: string, rules: SavedCsvRules): { csv: string; changed: string[]; drawn: string[] } {
  const parsed = parseCsvToGeometry(csv);
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parsed);
  const zones = zonesFromDrawing(savedZones(parsed, elements, floors, parsed.spaceLabels), elements, floors, parsed.spaceLabels, parsed.metadata.globalOrientationOffset);
  const existing = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>).constructionBands;
  const out = { changed: [] as string[], drawn: [] as string[] };
  let changed = false;
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  for (const section of parseCsvSections(csv).filter(({ name }) => name === 'Zone')) {
    const headers = [...section.columnHeaders];
    for (const row of section.rows) {
      const index = zones.findIndex((zone) => zone.name === row.data.Name?.trim());
      const zone = zones[index];
      if (!zone) continue;
      const fields = parseCsvLine(lines[row.lineIndex]!);
      for (const [column, value] of Object.entries(zoneCells(zone, index === 0)) as [ZoneColumn, number | undefined][]) {
        const before = row.data[column]?.trim() ?? '';
        // Text in a number cell blocks the run with its own fix.
        if (zone.nonNumericCells?.[column] !== undefined || (before === '' ? value === undefined : value !== undefined && Math.abs(Number(before) - value) < 0.005)) continue;
        // A file with no living room split gets none: a rest of dwelling area alone is refused.
        if (column === 'restofdwelling_area' && !headers.includes(column) && !headers.includes('livingroom_area')) continue;
        if (!headers.includes(column)) headers.push(column);
        while (fields.length < headers.length) fields.push('');
        fields[headers.indexOf(column)] = value === undefined ? '' : String(value);
        changed = true;
        if ((existing && UNREAD_FOR_EXISTING.has(column)) || isSavedStoreyHeight(column, before, zone)) continue;
        const why = zoneValueReason(column, zone, index === 0);
        if (before === '') out.drawn.push(openNoticeLine({ what: `${zone.name} ${ZONE_COLUMNS[column].words}`, after: value!, why }));
        else out.changed.push(zoneChange(column, zone, zones[0]!, before, value, why));
      }
      lines[row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
    }
    if (headers.length > section.columnHeaders.length) lines[section.columnHeaderLineIndex] = headers.map(formatGeometryCsvField).join(',');
  }
  // A ventilation zone height that an earlier Vulcan worked out, not one the assessor typed: worked out again.
  const vent = parsed.metadata.complianceSettings.AirPermeability_ventilation_zone_height;
  if (vent !== undefined && runOpenFix('isEarlierVentilationHeight', parsed.metadata.vulcanWriter, () => isEarlierVentilationHeight(vent, elements, floors), false)) {
    const now = calculateSuggestedVentilationHeight(elements, floors, { offset: parsed.metadata.globalOrientationOffset });
    const differs = now > 0 && Math.abs(now - vent) >= 1e-4;
    const at = lines.findIndex((line) => parseCsvLine(line)[0]?.trim() === 'AirPermeability_ventilation_zone_height');
    if (differs && existing) {
      lines.splice(at, 1);
      changed = true;
      out.changed.push(`${ventilationHeightLeftOut(vent)}. To keep ${vent} m, open the file in Vulcan and type it`);
    } else if (differs) {
      const fields = parseCsvLine(lines[at]!);
      fields[1] = String(now);
      lines[at] = fields.map(formatGeometryCsvField).join(',');
      changed = true;
      out.changed.push(`Ventilation zone height: the file says ${vent} m and the run uses ${now} m, because it goes from the lowest floor to the top of the heated space. To keep ${vent} m, open the file in Vulcan and type it`);
    }
  }
  return { csv: changed ? lines.join(eol) : csv, ...out };
}

const ZONE_UNITS: Readonly<Record<ZoneColumn, string>> = { volume: 'm³', floor_area: 'm²', height: 'm', livingroom_area: 'm²', restofdwelling_area: 'm²' };

/** A stated zone value the run changes: what the file says, what the run uses and why, and what in the file keeps its value. */
function zoneChange(column: ZoneColumn, zone: Zone, first: Zone, before: string, value: number | undefined, why: string): string {
  const unit = ZONE_UNITS[column];
  const says = `${zone.name} ${ZONE_COLUMNS[column].words}: the file says ${before} ${unit}`;
  const typed = (descriptor: OverrideDescriptor) => `add the row ${descriptor.key},${zone.name} to the Metadata section`;
  if (value === undefined) {
    if (zone === first) return `${says} and the run leaves it out, because no space is labelled living room. Enter the living room area in the zone's livingroom_area column`;
    // The converter joins the zones into the first, and takes a living room area only where the first has one.
    const fix = first._areaSource === LABEL_AREA_SOURCE && first.livingroom_area !== undefined
      ? `To count it, put the floor of that room in ${first.name} and label the room there` : `To keep it, add ${before} to the livingroom_area of ${first.name}`;
    return `${says} and the run leaves it out, because the first zone holds the living room area of the whole dwelling. ${fix}`;
  }
  const labelled = zone._areaSource === LABEL_AREA_SOURCE;
  const changeArea = labelled ? 'change the outlines in the Space Labels section'
    : zone._floorAreaUserOverride || zone._derivedFloorArea === undefined ? 'change its floor area'
      : `enter another floor area and ${typed(ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR)}`;
  const keep: Readonly<Record<ZoneColumn, string>> = {
    // A typed area that the labels do not give stops the run (`treatedFloorAreaErrors`), so the labels are what to change.
    floor_area: labelled ? `To change it, ${changeArea}` : `To keep ${before} ${unit}, ${typed(ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR)}`,
    height: zone._heightUserOverride ? 'To change it, change its height' : `To keep ${before} ${unit}, ${typed(ZONE_HEIGHT_OVERRIDE_DESCRIPTOR)}`,
    volume: zone._heightUserOverride || zone._derivedHeight === undefined ? 'To change it, change its height'
      : `To change it, enter another height and ${typed(ZONE_HEIGHT_OVERRIDE_DESCRIPTOR)}`,
    livingroom_area: 'To change it, change the living room in the Space Labels section',
    restofdwelling_area: zone !== first ? `To change it, ${changeArea}`
      : labelled ? 'To change it, change the living room in the Space Labels section' : 'To change it, change the living room area',
  };
  return `${says} and the run uses ${value} ${unit}, because ${why}. ${keep[column]}`;
}

/**
 * The open fixes of a window's open area, as the editor's open runs them (`windowOpenAreasOnOpen`, the one owner): a
 * saved overheating equivalent area moves into the open area or is left out, and an old-rule value under a preset that
 * says how the window opens goes. Each changed window's row takes the new open area (its column, and each part's in
 * extra_json) and loses the old key; every other cell stays as saved.
 */
function openAreasOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[] } {
  if (!csv.includes(OLD_EQUIVALENT_AREA_KEY) && !csv.includes(OPENING_STYLE_KEY)) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const openRules = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const byId: Record<string, Element> = Object.fromEntries(elements.map((element) => [element.id, element]));
  const preset = hasFabricPresetRules() ? fabricPresetForTarget(openedFabricPreset(parsed.metadata.fabricPreset).fabricPreset, openRules) : null;
  const { lines: notices, changed } = runOpenFix('windowOpenAreasOnOpen', parsed.metadata.vulcanWriter, () => windowOpenAreasOnOpen(byId, (after) => followedElementsById(after, preset)), { lines: [], changed: {} });
  if (!notices.length) return { csv, lines: [] };
  const sections = parseCsvSections(csv);
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  const cell = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
  for (const next of Object.values(changed)) {
    const saved = byId[next.id]!;
    // The row the editor reads this window from: its nth twin by name, as the other fixes write (`savedRowOf`).
    const { section, row } = savedRowOf(saved, elements, sections, zoneNames);
    const headers = new Map(section.columnHeaders.map((name, index) => [name, index]));
    const column = (name: string): number => {
      const index = headers.get(name) ?? -1;
      if (index < 0) throw plainMessageError(`The ${section.name} section has no ${name} column. Open the model in Vulcan and save it, then run again.`);
      return index;
    };
    const fields = parseCsvLine(lines[row.lineIndex]!);
    while (fields.length < section.columnHeaders.length) fields.push('');
    const open = (element: Element) => (element as { max_window_open_area?: unknown }).max_window_open_area;
    if (open(next) !== open(saved)) fields[column('max_window_open_area')] = cell(open(next));
    const extraCell = readExtraJsonRecord(parseJson(fields[column('extra_json')]));
    delete extraCell[OLD_EQUIVALENT_AREA_KEY];
    const savedParts = readExtraJsonRecord(saved.extra_json).window_part_list;
    const nextParts = readExtraJsonRecord(next.extra_json).window_part_list;
    if (Array.isArray(extraCell.window_part_list) && Array.isArray(savedParts) && Array.isArray(nextParts)) {
      // The parts as saved (their mid heights are the file's): only the open area and the old key change.
      extraCell.window_part_list = extraCell.window_part_list.map((part: unknown, index: number) => {
        const out = { ...readExtraJsonRecord(part) };
        delete out[OLD_EQUIVALENT_AREA_KEY];
        const was = readExtraJsonRecord(savedParts[index]).max_window_open_area;
        const now = readExtraJsonRecord(nextParts[index]).max_window_open_area;
        if (now !== was) {
          if (typeof now === 'number') out.max_window_open_area = now;
          else delete out.max_window_open_area;
        }
        return out;
      });
    }
    fields[column('extra_json')] = Object.keys(extraCell).length ? JSON.stringify(extraCell) : '';
    lines[row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
  }
  return { csv: lines.join(eol), lines: notices };
}

/** Each heat source takes its own entry, as the editor's open gives it (`heatSourceKeysOnOpen`, the one owner); `toCheck` lists the second of two saved as one. */
function heatSourcesOnOpen(csv: string): { csv: string; toCheck: string[] } {
  if (!csv.includes('HeatSourceWet')) return { csv, toCheck: [] };
  const parsed = parseCsvToGeometry(csv);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const { toCheck, changed } = runOpenFix('heatSourceKeysOnOpen', parsed.metadata.vulcanWriter, () => heatSourceKeysOnOpen(elements), { lines: [], toCheck: [], changed: {} });
  return { csv: withExtraJsonCells(csv, parsed, elements, Object.values(changed), (cell, next) => {
    const extra = next.extra_json as Record<string, unknown>;
    for (const key of Object.keys(cell)) if (!(key in extra)) delete cell[key];
    cell.HeatSourceWet = extra.HeatSourceWet;
    if (cell.HotWaterSource) cell.HotWaterSource = extra.HotWaterSource;
  }), toCheck };
}

/**
 * Underfloor heating an earlier editor left with a radiator's type loses it, as the editor's open does
 * (`staleUfhProductsOnOpen`, the one owner): the converter refuses it. Only the row's product_id changes.
 */
function ufhProductsOnOpen(csv: string): { csv: string; lines: string[] } {
  if (!csv.includes('product_id')) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const { lines: notices, changed } = runOpenFix('staleUfhProductsOnOpen', parsed.metadata.vulcanWriter, () => staleUfhProductsOnOpen(elements), { lines: [], changed: {} });
  return { csv: withExtraJsonCells(csv, parsed, elements, Object.values(changed), (cell) => { delete cell.product_id; }), lines: notices };
}

/** A window with one glazing section loses its section width, as the editor's open does (`sectionWidthsOnOpen`, the one owner). */
function windowSectionWidthsOnOpen(csv: string): { csv: string; lines: string[] } {
  if (!csv.includes('width_fraction')) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const { lines: notices, changed } = runOpenFix('sectionWidthsOnOpen', parsed.metadata.vulcanWriter, () => sectionWidthsOnOpen(elements), { lines: [], changed: {} });
  return { csv: withExtraJsonCells(csv, parsed, elements, Object.values(changed), (cell, next) => { cell.window_sections = next.extra_json?.window_sections; }), lines: notices };
}

/** The model a parsed file holds, for a rule that reads the whole of it. */
function openedModel(parsed: ReturnType<typeof parseCsvToGeometry>) {
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parsed);
  return {
    zones: parsed.zones, floors, elements, complianceSettings: parsed.metadata.complianceSettings, globalOrientationOffset: parsed.metadata.globalOrientationOffset,
    elementIds: elements.map((element) => element.id), elementsById: Object.fromEntries(elements.map((element) => [element.id, element])) as Record<string, Element>,
    spaceLabelsById: Object.fromEntries(parsed.spaceLabels.map((label) => [label.id, label])), spaceLabelIds: parsed.spaceLabels.map((label) => label.id),
  };
}

/** `cell` with each number that a fix moved from `was` to `now` moved as far: a height in the file keeps the base it is measured from. */
function movedNumbers(cell: unknown, was: unknown, now: unknown): unknown {
  if (typeof cell === 'number' && typeof was === 'number' && typeof now === 'number') return Math.round((cell + now - was) * 1e6) / 1e6;
  if (Array.isArray(cell)) return cell.map((value, i) => movedNumbers(value, (was as unknown[] | undefined)?.[i], (now as unknown[] | undefined)?.[i]));
  if (cell === null || typeof cell !== 'object') return cell;
  return Object.fromEntries(Object.entries(cell).map(([key, value]) => [key, movedNumbers(value, readExtraJsonRecord(was)[key], readExtraJsonRecord(now)[key])]));
}

/** A window, door, vent or fan an earlier editor left on another storey than its wall, or at that storey's height, as the editor's open places it (`hostedStoreysOnOpen`, the one owner). */
function hostedOnOpen(csv: string): { csv: string; lines: string[] } {
  const parsed = parseCsvToGeometry(csv);
  const model = openedModel(parsed);
  const { lines, changed } = runOpenFix('hostedStoreysOnOpen', parsed.metadata.vulcanWriter, () => hostedStoreysOnOpen(model.elementsById, model.floors,
    withEffectiveStoreyHeights(model.floors, model.elements), resolveVentilationZoneBaseDrawingZ(model)), { lines: [], changed: {} });
  return { lines, csv: withExtraJsonCells(csv, parsed, model.elements, Object.values(changed), (cell, next, columns, saved) => {
    if (next.coordinates !== saved.coordinates) columns.set('coords', next.coordinates.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)}`).join('|'));
    Object.assign(cell, movedNumbers(cell, saved.extra_json, next.extra_json));
    for (const column of ['base_height', 'mid_height', 'mid_height_air_flow_path'] as const) {
      const [was, now] = [saved, next].map((element) => (element as unknown as Record<string, unknown>)[column]);
      if (was !== now && columns.get(column).trim()) columns.set(column, String(movedNumbers(Number(columns.get(column)), was, now)));
    }
  }) };
}

/**
 * The last step of a run's open, as of the editor's (`securityRisksOnOpen`, the one owner): `original` is the file as saved, `csv` as every
 * other step corrected it. The converter reads no value that is not a choice, so only the windows that a line names lose theirs here. A HEM:FHS
 * file from before Vulcan asked for its design facts then says that it states them (the steps before wrote them in): a blank risk is no longer
 * the defaults template's No.
 */
function windowSecurityRisksOnOpen(original: string, csv: string, rules: SavedCsvRules): { csv: string; lines: string[] } {
  const windows = (elements: readonly Element[]) => elements.filter((element) => element.type === 'BuildingElementTransparent');
  const parsed = parseCsvToGeometry(csv);
  const model = openedModel(parsed);
  const now = windows(model.elements);
  if (!now.length) return { csv, lines: [] };
  const { designFactsStated, vulcanWriter } = parsed.metadata;
  const openRules = rules(model.complianceSettings as Readonly<Record<string, unknown>>);
  const ranWithTemplate = openRules.modelProfile === 'fhs' && !designFactsStated;
  // No step adds, removes or moves a window's row, so the nth window is the nth in the file.
  const saved = new Map(windows(editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(original)).elements).map((window, i) => [now[i]!.id, window]));
  const { lines, listed } = runOpenFix('securityRisksOnOpen', vulcanWriter, () => securityRisksOnOpen({ saved, elementsById: model.elementsById, floors: model.floors, settings: model.complianceSettings,
    ventilationBase: () => statedVentilationBaseHeight(model), rules: openRules, ranWithTemplate, vulcanWriter }), { lines: [], changed: {}, listed: [] });
  if (!lines.length) return { csv, lines };
  const next = withExtraJsonCells(csv, parsed, model.elements, listed, (cell, _window, columns) => {
    delete cell[OLD_SECURITY_RISK_MARK];
    delete cell.security_risk;
    columns.set('security_risk', '');
  });
  return { csv: ranWithTemplate ? withMetadataRow(next, DESIGN_FACTS_STATED_METADATA_KEY, 'TRUE') : next, lines };
}

/** The file with one more Metadata row; one with no Metadata section gets it, first. */
function withMetadataRow(csv: string, key: string, value: string): string {
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  const row = [key, value].map(formatGeometryCsvField).join(',');
  const metadata = lines.findIndex((line) => /^#?Metadata\b/.test(line.trim()));
  if (metadata < 0) lines.unshift('Metadata', row, '');
  else lines.splice(metadata + 1, 0, row);
  return lines.join(eol);
}

/** A roof's wall takes the rest of its storey wall's construction, as the editor's open gives it (`roofWallConstructionsOnOpen`, the one owner); one that states another keeps it, to check. */
function roofWallsOnOpen(csv: string): { csv: string; lines: string[]; toCheck: string[] } {
  if (!csv.includes('hemie_bundle')) return { csv, lines: [], toCheck: [] };
  const parsed = parseCsvToGeometry(csv);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const { lines, toCheck, changed } = runOpenFix('roofWallConstructionsOnOpen', parsed.metadata.vulcanWriter, () => roofWallConstructionsOnOpen(elements), { lines: [], toCheck: [], changed: {} });
  // A wall read from a file holds its construction in extra_json. One that keeps its own stays as saved.
  const filled = Object.values(changed).filter((wall) => !ownsConstruction(wall));
  return { csv: withExtraJsonCells(csv, parsed, elements, filled, (cell, next) => { Object.assign(cell, constructionOf(next).extra_json); }), lines, toCheck };
}

/**
 * The outside wall above a conservatory open to the home, as the editor's open adds it (`openConservatoryWallsOnOpen`,
 * the one owner): a row after its host wall's, with that row's other cells, and the internal wall's row at its new height.
 */
function conservatoryWallsOnOpen(csv: string): { csv: string; lines: string[] } {
  if (!csv.includes('non-separated')) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parsed);
  const offset = parsed.metadata.globalOrientationOffset;
  let count = 0;
  const { lines: notices, changed, added } = runOpenFix('openConservatoryWallsOnOpen', parsed.metadata.vulcanWriter,
    () => openConservatoryWallsOnOpen(elements, offset, () => `over-conservatory-${count++}`), { lines: [], changed: {}, added: [] });
  if (!notices.length) return { csv, lines: [] };
  const after = Object.fromEntries([...elements.map((element) => changed[element.id] ?? element), ...added].map((element) => [element.id, element]));
  const sections = parseCsvSections(csv);
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  /** The cells of `like`'s row with these values in their columns. */
  const cells = (like: Element, values: Record<string, unknown>) => {
    const { section, row } = savedRowOf(like, elements, sections, zoneNames);
    const fields = parseCsvLine(lines[row.lineIndex]!);
    while (fields.length < section.columnHeaders.length) fields.push('');
    for (const [name, value] of Object.entries(values)) {
      const column = section.columnHeaders.indexOf(name);
      if (column >= 0) fields[column] = String(value);
    }
    return { index: row.lineIndex, data: row.data, text: () => fields.map(formatGeometryCsvField).join(',') };
  };
  // The host wall's extra_json as saved, with the wall's own split and shape: the parse can hold values under other keys.
  const extra = (saved: string | undefined, next: Element) => {
    const values = readExtraJsonRecord(parseJson(saved));
    const now = readExtraJsonRecord(next.extra_json);
    for (const key of ['geometry_face', 'hemie_host_split', 'hemie_bundle', 'parent_netting_area']) {
      if (now[key] === undefined) delete values[key];
      else values[key] = now[key];
    }
    return JSON.stringify(values);
  };
  const size = (wall: Element) => {
    const { width, height } = wall as { width: number; height: number };
    return { width, height };
  };
  for (const next of Object.values(changed)) {
    const saved = elements.find((element) => element.id === next.id)!;
    const at = cells(saved, next.parent_element !== saved.parent_element ? { linked_wall: next.parent_element, parent_element: next.parent_element } : {});
    lines[at.index] = next.type === 'BuildingElementAdjacentConditionedSpace'
      ? cells(saved, { ...size(next), area: getElementGrossArea(next, offset), extra_json: extra(at.data.extra_json, next) }).text()
      : next.extra_json?.hemie_bundle ? cells(saved, { extra_json: extra(at.data.extra_json, next) }).text() : at.text();
    // A conservatory saved before its host was split: the host's row holds its area less what the conservatory takes.
    const taken = (element: Element) => element.extra_json?.parent_netting_area;
    const [was, now] = [taken(saved), taken(next)];
    if (typeof was !== 'number' || typeof now !== 'number' || was === now) continue;
    const host = elements.find((element) => element.name === saved.parent_element && element.zoneId === saved.zoneId)!;
    const row = cells(host, {});
    lines[row.index] = cells(host, { area: Math.round((Number(row.data.area) + was - now) * 100) / 100 }).text();
  }
  const rows = added.map((strip) => {
    const { bundle_id } = strip.extra_json!.hemie_host_split as { bundle_id: string };
    const host = elements.find((element) => {
      const split = element.extra_json?.hemie_host_split as { bundle_id?: string; host?: boolean } | undefined;
      return split?.bundle_id === bundle_id && split.host;
    })!;
    const base = (element: Element) => (element as { base_height: number }).base_height;
    const saved = cells(host, {}).data;
    const at = cells(host, {
      Name: strip.name, ...size(strip), area: getElementEffectiveArea(strip, after, floors, offset),
      base_height: Math.round((Number(saved.base_height) + base(strip) - base(host)) * 1e6) / 1e6,
      coords: strip.coordinates.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)}`).join('|'),
      extra_json: extra(saved.extra_json, strip),
    });
    return { index: at.index, text: at.text() };
  });
  // From the last row up, so the lines above keep their place.
  for (const { index, text } of rows.sort((a, b) => b.index - a.index)) lines.splice(index + 1, 0, text);
  return { csv: lines.join(eol), lines: notices };
}

/** A thermal bridge line stops at the opening of a bay or conservatory, as the editor's open cuts it (`wallBridgeLinesOnOpen`, the one owner): the rest of it is a row after its own. */
function bridgeLinesOnOpen(csv: string): { csv: string; lines: string[] } {
  if (!csv.includes('hemie_host_split')) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const { elements } = editorFloorsAndElementsForParsedCsv(parsed);
  let count = 0;
  const { lines: notices, changed, added, addedTo } = runOpenFix('wallBridgeLinesOnOpen', parsed.metadata.vulcanWriter, () => wallBridgeLinesOnOpen(elements, () => `cut-line-${count++}`), { lines: [], changed: {}, added: [], addedTo: {} });
  if (!notices.length) return { csv, lines: [] };
  const sections = parseCsvSections(csv);
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const lines = csv.split(/\r?\n/);
  const row = (like: Element, next: Element) => {
    const { section, row: { lineIndex } } = savedRowOf(like, elements, sections, zoneNames);
    const fields = parseCsvLine(lines[lineIndex]!);
    while (fields.length < section.columnHeaders.length) fields.push('');
    const coords = next.coordinates.map((p) => [p.x, p.y, p.z].map((n) => n.toFixed(3)).join(',')).join('|');
    const values: Record<string, unknown> = { Name: next.name, length: (next as ThermalBridgeLinear).length, parent_element: next.parent_element ?? '', coords };
    section.columnHeaders.forEach((column, i) => { if (column in values) fields[i] = String(values[column]); });
    return { lineIndex, text: fields.map(formatGeometryCsvField).join(',') };
  };
  const cut = Object.values(changed).filter((element) => element.type === 'ThermalBridgeLinear').map((next) => ({ next, saved: elements.find(({ id }) => id === next.id)! }));
  const rows = cut.map(({ next, saved }) => {
    const own = row(saved, next);
    return { ...own, text: [own.text, ...added.filter((line) => addedTo[line.id] === saved.id).map((line) => row(saved, line).text)] };
  });
  for (const { lineIndex, text } of rows.sort((a, b) => b.lineIndex - a.lineIndex)) lines.splice(lineIndex, 1, ...text);
  return { csv: lines.join(csv.includes('\r\n') ? '\r\n' : '\n'), lines: notices };
}

/** The file with the extra_json cell of each changed element's row edited, and the `columns` that `edit` sets; every other cell stays as saved. */
function withExtraJsonCells(csv: string, parsed: ReturnType<typeof parseCsvToGeometry>, elements: readonly Element[], changed: readonly Element[],
  edit: (cell: Record<string, unknown>, next: Element, columns: { get: (name: string) => string; set: (name: string, value: string) => void }, saved: Element) => void): string {
  if (!changed.length) return csv;
  const sections = parseCsvSections(csv);
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  for (const next of changed) {
    const saved = elements.find((element) => element.id === next.id)!;
    const { section, row } = savedRowOf(saved, elements, sections, zoneNames);
    const column = section.columnHeaders.indexOf('extra_json');
    const fields = parseCsvLine(lines[row.lineIndex]!);
    while (fields.length < section.columnHeaders.length) fields.push('');
    const extraCell = readExtraJsonRecord(parseJson(fields[column]));
    const at = (name: string) => section.columnHeaders.indexOf(name);
    edit(extraCell, next, { get: (name) => fields[at(name)] ?? '', set: (name, value) => { if (at(name) >= 0) fields[at(name)] = value; } }, saved);
    fields[column] = Object.keys(extraCell).length ? JSON.stringify(extraCell) : '';
    lines[row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
  }
  return lines.join(eol);
}

/**
 * The heating circuits a file saved before its emitters named their space heating ran with, as the editor's open makes
 * them (`legacyEmitterCircuitsOnOpen`, the one owner): a Systems row for each, and each emitter's row names it in a
 * space_heat_system column the Wet Emitters section gains. Every other cell stays as saved.
 */
function legacyCircuitsOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[] } {
  const sections = parseCsvSections(csv);
  const emitters = sections.find((section) => section.name === 'Wet Emitters');
  if (!emitters?.rows.length || emitters.columnHeaders.includes('space_heat_system')) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const { modelProfile } = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  let count = 0;
  const { added, changed, lines: notices } = runOpenFix('legacyEmitterCircuitsOnOpen', parsed.metadata.vulcanWriter, () => legacyEmitterCircuitsOnOpen(elements, parsed.zones, modelProfile,
    parsed.metadata.vulcanCsvVersion, () => `legacy-circuit-${count++}`), { changed: {}, added: [], lines: [], count: 0 });
  if (!added.length) return { csv, lines: [] };
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  // Each emitter's link, at the end of its row: the parser reads a column by its header.
  const width = emitters.columnHeaders.length;
  const link = new Map<number, string>();
  for (const emitter of Object.values(changed)) {
    const { row } = savedRowOf(elements.find((element) => element.id === emitter.id)!, elements, sections, zoneNames);
    link.set(row.lineIndex, (emitter as { space_heat_system?: string }).space_heat_system ?? '');
  }
  lines[emitters.columnHeaderLineIndex] = [...emitters.columnHeaders, 'space_heat_system'].map(formatGeometryCsvField).join(',');
  for (const row of emitters.rows) {
    const fields = parseCsvLine(lines[row.lineIndex]!).slice(0, width);
    while (fields.length < width) fields.push('');
    lines[row.lineIndex] = [...fields, link.get(row.lineIndex) ?? ''].map(formatGeometryCsvField).join(',');
  }
  // The circuits' rows, at the end of the Systems section, or in a new one at the end of the file.
  const systems = sections.find((section) => section.name === 'Systems');
  const headers = systems?.columnHeaders ?? ['Name', 'Zone', 'Type', 'subcategory', 'system_preset', 'coords', 'extra_json'];
  const rows = added.map((circuit) => headers.map((header) => ({
    Name: circuit.name, Zone: zoneNames.get(circuit.zoneId ?? '') ?? '', Type: 'System', subcategory: 'SpaceHeatSystem',
    extra_json: JSON.stringify(circuit.extra_json),
  } as Record<string, string>)[header] ?? '').map(formatGeometryCsvField).join(','));
  if (systems) {
    const last = systems.rows.length ? systems.rows[systems.rows.length - 1]!.lineIndex : systems.columnHeaderLineIndex;
    lines.splice(last + 1, 0, ...rows);
  } else {
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
    lines.push('', 'Systems', headers.join(','), ...rows, '');
  }
  return { csv: lines.join(eol), lines: notices };
}

/** A HEM:FHS file with no terrain class row takes Suburban, the value it ran with, as the editor's open writes it in (`suburbanTerrainOnOpen`). */
function terrainOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[]; toCheck: string[] } {
  const parsed = parseCsvToGeometry(csv);
  const openRules = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  const terrain = runOpenFix('suburbanTerrainOnOpen', parsed.metadata.vulcanWriter, () => suburbanTerrainOnOpen({
    complianceSettings: parsed.metadata.complianceSettings, elements: editorFloorsAndElementsForParsedCsv(parsed).elements,
  }, openRules), { patch: {}, lines: [], toCheck: [] });
  if (!terrain.lines.length) return { csv, lines: [], toCheck: [] };
  return { csv: withMetadataRow(csv, 'Ventilation_terrain_class', String(terrain.patch.Ventilation_terrain_class)), lines: terrain.lines, toCheck: terrain.toCheck };
}

/** The saved values the editor's open lists to check, as it lists them (`openAreasToCheck`, `openFieldTerrainOnOpen`); nothing changes. */
function toCheckOnOpen(csv: string, rules: SavedCsvRules): string[] {
  const parsed = parseCsvToGeometry(csv);
  const openRules = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  if (openRules.constructionBands) return [];
  return [...openAreasToCheck(editorFloorsAndElementsForParsedCsv(parsed).elements),
    ...runOpenFix('openFieldTerrainOnOpen', parsed.metadata.vulcanWriter, () => openFieldTerrainOnOpen(parsed.metadata.complianceSettings, openRules), [])];
}

function groundOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[] } {
  const ground = parseCsvSections(csv).find((section) => section.name === GROUND_SECTION);
  const extras = ground?.rows.map((row) => readExtraJsonRecord(parseJson(row.data.extra_json))) ?? [];
  // Two rows with one name stay as they are: the converter refuses the file and names them (E007).
  if (!ground || new Set(ground.rows.map((row) => row.data.Name?.trim())).size < ground.rows.length) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const openRules = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  const mayChange = groundFloorsOnOpenMayChange(extras, openRules);
  const needsCalculation = () => {
    if (openRules.constructionBands && !hasGroundUValueCalculator()) {
      throw new Error('savedCsvOnOpen needs the ground floor calculation (setGroundUValueCalculator) on a target with construction bands');
    }
  };
  if (mayChange) needsCalculation();
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const byId: Record<string, Element> = Object.fromEntries(elements.map((element) => [element.id, element]));
  const options = { constructionBands: openRules.constructionBands, wholeBasement: groundUWholeBasement(openRules) };
  const unchanged = { lines: [], changed: {} };
  const first = mayChange ? runOpenFix('groundFloorsOnOpen', parsed.metadata.vulcanWriter, () => groundFloorsOnOpen(byId, options), unchanged) : unchanged;
  const second = runOpenFix('groundPerimetersOnOpen', parsed.metadata.vulcanWriter,
    () => groundPerimetersOnOpen({ ...byId, ...first.changed }, options), unchanged);
  // A stated U-value that follows the perimeter needs the calculation too.
  if (second.lines.length) needsCalculation();
  const notices = [...first.lines, ...second.lines];
  const changed: Record<string, Element> = { ...first.changed, ...second.changed };
  if (!notices.length) return { csv, lines: [] };
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const column = (name: string) => ground.columnHeaders.indexOf(name);
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  for (const next of Object.values(changed)) {
    const saved = byId[next.id]!;
    const zone = zoneNames.get(saved.zoneId ?? '');
    const rows = ground.rows.filter((r) => r.data.Name?.trim() === saved.name.trim() && r.data.Zone?.trim() === zone);
    // The rewrite knows the cells the open fix changes today; a change it cannot write fails here.
    const other = Object.keys(next).filter((key) => key !== 'perimeter' && key !== 'extra_json'
      && (next as unknown as Record<string, unknown>)[key] !== (saved as unknown as Record<string, unknown>)[key]);
    if (rows.length !== 1 || other.length) {
      throw new Error(`savedCsvOnOpen cannot write the open fix of ground floor '${saved.name}' (${rows.length} rows; other fields: ${other.join(', ') || 'none'})`);
    }
    const row = rows[0]!;
    const fields = parseCsvLine(lines[row.lineIndex]!);
    const perimeter = (next as { perimeter?: number }).perimeter;
    if (perimeter !== (saved as { perimeter?: number }).perimeter) {
      fields[column('perimeter')] = String(perimeter);
    }
    // A key the open fix took out of extra_json comes out of the saved cell, and one it changed goes in.
    const kept = readExtraJsonRecord(next.extra_json);
    const was = readExtraJsonRecord(saved.extra_json);
    const removed = Object.keys(was).filter((key) => !(key in kept));
    const written = Object.keys(kept).filter((key) => kept[key] !== was[key]);
    if (removed.length || written.length) {
      const cell = readExtraJsonRecord(parseJson(fields[column('extra_json')]));
      for (const key of removed) delete cell[key];
      for (const key of written) cell[key] = kept[key];
      fields[column('extra_json')] = Object.keys(cell).length ? JSON.stringify(cell) : '';
    }
    lines[row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
  }
  return { csv: lines.join(eol), lines: notices };
}

/**
 * The values a saved HEM:FHS file ran with from the defaults template, written into its rows, and a
 * circuit holding the old library preset's demo values cleared, as the editor's open does
 * (templateValuesOnOpen: the same owners). `lines` lists the cleared circuits, `writeIns` the values, `drawn` the rows the drawing gives.
 */
function writeInsOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[]; writeIns: string[]; drawn: string[]; toCheck: string[] } {
  const parsed = parseCsvToGeometry(csv);
  const settings = parsed.metadata.complianceSettings;
  const openRules = rules(settings as Readonly<Record<string, unknown>>);
  if (openRules.modelProfile !== 'fhs') return { csv, lines: [], writeIns: [], drawn: [], toCheck: [] };
  const model = openedModel(parsed);
  const { elements } = model;
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const circuits = runOpenFix('oldCircuitPresetValuesOnOpen', parsed.metadata.vulcanWriter,
    () => oldCircuitPresetValuesOnOpen(elements, provenanceTableFromMetadata(parsed.metadata.provenance, elements, zoneNames)), { changed: {}, lines: [] });
  // After the old preset's values go, as the editor's open runs them.
  const controllers = runOpenFix('heatPumpCircuitControllerOnOpen', parsed.metadata.vulcanWriter,
    () => heatPumpCircuitControllerOnOpen(elements.map((element) => circuits.changed[element.id] ?? element)), { changed: {}, lines: [], toCheck: [] });
  const ranWithTemplate = !parsed.metadata.designFactsStated;
  const fabric = ranWithTemplate
    ? runOpenFix('templateFabricFillOnOpen', parsed.metadata.vulcanWriter, () => templateFabricFillOnOpen(elements, openedFabricPreset(parsed.metadata.fabricPreset).fabricPreset, openRules.arealHeatCapacity, openRules.partyWallUByCavity), { changed: {}, lines: [], count: 0 })
    : { changed: {}, lines: [], count: 0 };
  const rows = ranWithTemplate ? runOpenFix('templateRowsOnOpen', parsed.metadata.vulcanWriter, () => templateRowsOnOpen(model, openRules, undefined), { patch: {}, rows: [], lines: [], count: 0, drawn: [], drawnLines: [] }) : { rows: [], lines: [], count: 0, drawn: [], drawnLines: [] };
  // The rows open writes in: the template values it ran with, and the drawing's where the editor shows it.
  const metadataRows = [...rows.rows, ...rows.drawn];
  if (!circuits.lines.length && !controllers.lines.length && !fabric.count && !metadataRows.length) return { csv, lines: [], writeIns: [], drawn: [], toCheck: [] };
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  const sections = parseCsvSections(csv);
  const byId = new Map(elements.map((element) => [element.id, element]));
  const rowOf = (saved: Element) => {
    const match = savedRowOf(saved, elements, sections, zoneNames);
    const column = match.section.columnHeaders.indexOf('extra_json');
    if (column < 0) throw cannotFindRow(saved, zoneNames);
    const fields = parseCsvLine(lines[match.row.lineIndex]!);
    while (fields.length <= column) fields.push('');
    const write = (cell: Record<string, unknown>) => {
      fields[column] = JSON.stringify(cell);
      lines[match.row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
    };
    return { cell: readExtraJsonRecord(parseJson(fields[column])), write };
  };
  for (const next of Object.values({ ...circuits.changed, ...controllers.changed })) {
    const { cell, write } = rowOf(byId.get(next.id)!);
    write({ ...cell, SpaceHeatSystem: readExtraJsonRecord(next.extra_json).SpaceHeatSystem });
  }
  for (const next of Object.values(fabric.changed)) {
    const saved = byId.get(next.id)!;
    // Only the keys the write-in added go into the saved cell: the row keeps what it states, but for
    // a value the write-in replaced (today only a sample radiator's thermal mass per metre,
    // templateFabricOnOpen's `replaced`).
    const before = readExtraJsonRecord(saved.extra_json);
    const after = Object.entries(readExtraJsonRecord(next.extra_json));
    const added = after.filter(([key]) => !(key in before));
    const replaced = after.filter(([key, value]) => key in before && before[key] !== value);
    const { cell, write } = rowOf(saved);
    write({ ...Object.fromEntries(added), ...cell, ...Object.fromEntries(replaced) });
  }
  if (metadataRows.length) {
    const cell = (value: unknown) => typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);
    const written = metadataRows.map(([key, value]) => [key, cell(value)].map(formatGeometryCsvField).join(','));
    // A file with no Metadata section gets one, first.
    const metadata = lines.findIndex((line) => /^#?Metadata\b/.test(line.trim()));
    if (metadata < 0) lines.unshift('Metadata', ...written, '');
    else lines.splice(metadata + 1, 0, ...written);
  }
  return { csv: lines.join(eol), lines: circuits.lines, writeIns: [...fabric.lines, ...rows.lines, ...controllers.lines], drawn: rows.drawnLines, toCheck: controllers.toCheck };
}

/** The sections, other than the building elements', of the elements whose values open writes in. */
const sectionKind = (element: Element) => ZONED_SECTIONS[element.type] ?? ZONELESS_SECTIONS[element.type] ?? 'building';

const cannotFindRow = (saved: Element, zoneNames: ReadonlyMap<string, string>) => {
  const zoneless = saved.type in ZONELESS_SECTIONS;
  const zone = zoneless ? '' : zoneNames.get(saved.zoneId ?? '') ?? '';
  return plainMessageError(`Vulcan cannot find the row of '${saved.name}'${zone ? ` in ${zone}` : ''}. Give each element ${zoneless ? '' : 'in the zone '}its own name, then run again.`);
};

/**
 * An element's own row in the saved file: the nth row with its name and zone in its kind of section (building
 * elements, Systems, Wet Emitters, thermal bridges, or a pipe's, duct's or fan's own section, which has no zone) for the nth such
 * element. Names can repeat, as the editor allows; a row's Type may be an alias. Every fix here writes through it.
 */
function savedRowOf(saved: Element, elements: readonly Element[], sections: ReturnType<typeof parseCsvSections>, zoneNames: ReadonlyMap<string, string>) {
  const zoneless = saved.type in ZONELESS_SECTIONS;
  const zone = zoneless ? '' : zoneNames.get(saved.zoneId ?? '') ?? '';
  const kind = sectionKind(saved);
  const found = sections.flatMap((section) => (kind === 'building' ? BUILDING_SECTIONS.has(section.name) : section.name === kind)
    // A pipe's, duct's or fan's section holds other kinds of row too (vents, terminals): its own Type only.
    ? section.rows.flatMap((row) => row.data.Name?.trim() === saved.name.trim() && (row.data.Zone?.trim() ?? '') === zone
      && (!zoneless || row.data.Type?.trim() === saved.type) ? [{ section, row }] : [])
    : []);
  const twins = elements.filter((other) => other.name.trim() === saved.name.trim() && (zoneless ? other.type === saved.type : other.zoneId === saved.zoneId) && sectionKind(other) === kind);
  const match = twins.length === found.length ? found[twins.indexOf(saved)] : undefined;
  if (!match) throw cannotFindRow(saved, zoneNames);
  return match;
}

const ZONED_SECTIONS: Readonly<Record<string, string>> = { System: 'Systems', ElectricBattery: 'Systems', WetEmitter: 'Wet Emitters', ThermalBridgeLinear: 'Thermal Bridging Elements', ThermalBridgePoint: 'Thermal Bridging Elements' };
/** The sections, with no zone column, of the pipes, ducts, fans and vents whose values open writes in. */
const ZONELESS_SECTIONS: Readonly<Record<string, string>> = {
  WaterPipework: 'Water Pipework', MechanicalVentilationDuctwork: 'Ventilation Systems', MechanicalVentilation: 'Ventilation Systems', Vents: 'Ventilation Systems',
};

/** The run's notice for the values `savedCsvOnOpen` corrected or wrote in; undefined when there are none. */
export function savedCsvOnOpenNotice(lines: readonly string[], writeIns: readonly string[] = [], drawn: readonly string[] = [], toCheck: readonly string[] = [], zones: readonly string[] = []): string | undefined {
  // Values open keeps, for the assessor to check: nothing to save.
  const check = toCheck.length ? `${toCheck.length === 1 ? '1 value needs' : `${toCheck.length} values need`} a check. ${toCheck.map((line) => `${line}.`).join(' ')}` : '';
  // The drawing gives these at each run and each open: nothing to save.
  const changed = zones.map((line) => `${line}.`).join(' ');
  if (!lines.length && !writeIns.length && !drawn.length) return [changed, check].filter(Boolean).join(' ') || undefined;
  const count = (n: number) => n === 1 ? '1 value' : `${n} values`;
  return [
    lines.length ? `Vulcan corrected ${count(lines.length)} in the file, for this run only. ${lines.map((line) => `${line}.`).join(' ')}` : '',
    writeIns.length ? `Vulcan wrote in the values the model ran with before Vulcan asked for them, for this run only. ${writeIns.map((line) => `${line}.`).join(' ')}` : '',
    drawn.length ? `Vulcan wrote in the values the drawing gives, for this run only. ${drawn.map((line) => `${line}.`).join(' ')}` : '',
    `Open the model in Vulcan and save it to keep ${lines.length + writeIns.length + drawn.length === 1 ? 'this change' : 'these changes'}.`,
    changed,
    check,
  ].filter(Boolean).join(' ');
}

function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // The converter reports a damaged extra_json; this check only looks for the values above.
    return undefined;
  }
}
