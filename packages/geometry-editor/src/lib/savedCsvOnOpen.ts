// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import { formatGeometryCsvField } from '../../../geometry-document/src/geometryCsvSections';
import { parseCsvLine, parseCsvSections } from '../geometry/io/csvSectionRows';
import { parseCsvToGeometry } from '../geometry/io/parseCsvToGeometry';
import { BUILDING_SECTIONS } from '../geometry/io/ingestGeometryTabularSections';
import { clearOldCircuitPresetValues, templateFabricFill } from '../geometry/io/csvSemanticMigration';
import { plainMessageError } from './jsonTypes';
import { provenanceTableFromMetadata } from './provenance';
import { openedFabricPreset } from './fabricPreset';
import { templateRowsOnOpen } from './globalSettingsValidation';
import { editorFloorsAndElementsForParsedCsv } from './floorDerivation';
import { groundUWholeBasement, hasGroundUValueCalculator } from './groundFloor';
import { groundFloorsOnOpen, groundFloorsOnOpenMayChange, readExtraJsonRecord } from './groundSuspendedFabricSync';

const GROUND_SECTION = 'Ground Elements';

/** The target rules the open fix reads, for the model's settings (the host's `targetRules`). */
export type SavedCsvRules = (modelSettings: Readonly<Record<string, unknown>>) => Pick<TargetRules,
  'constructionBands' | 'requiredMetadataRows' | 'storeyBuildTypes' | 'modelProfile' | 'arealHeatCapacity' | 'partyWallUByCavity'>;

/**
 * A saved CSV with the ground floor values that opening it in the editor corrects
 * (`groundFloorsOnOpen`, the one owner: an exposed perimeter or a calculated U-value an earlier
 * build derived wrongly), for a path that reads the file without opening it (a batch run, the
 * command line, the assistant's tools), and the open-notice line for each change. The editor's
 * other open fixes do not run here, nor the refits that run before it on open (layer material
 * properties, derived fabric values), so a stated U-value is checked against the build-up as saved.
 * A file with no such value comes back as it is.
 *
 * Then, on HEM:FHS, a circuit holding the old library preset's demo values loses them, and a file
 * saved before Vulcan asked for its design facts takes the values it ran with from the defaults
 * template, as the editor's open does (the same owners: clearOldCircuitPresetValues,
 * templateFabricFill, templateRowsOnOpen); `writeIns` lists the values written in.
 */
export function savedCsvOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[]; writeIns: string[]; drawn: string[] } {
  const ground = groundOnOpen(csv, rules);
  const written = writeInsOnOpen(ground.csv, rules);
  return { csv: written.csv, lines: [...ground.lines, ...written.lines], writeIns: written.writeIns, drawn: written.drawn };
}

function groundOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[] } {
  const ground = parseCsvSections(csv).find((section) => section.name === GROUND_SECTION);
  const extras = ground?.rows.map((row) => readExtraJsonRecord(parseJson(row.data.extra_json))) ?? [];
  // The rules come from the parsed settings, so the check before the parse allows construction bands.
  if (!ground || !groundFloorsOnOpenMayChange(extras, { constructionBands: true })) return { csv, lines: [] };
  const parsed = parseCsvToGeometry(csv);
  const openRules = rules(parsed.metadata.complianceSettings as Readonly<Record<string, unknown>>);
  if (!groundFloorsOnOpenMayChange(extras, openRules)) return { csv, lines: [] };
  if (openRules.constructionBands && !hasGroundUValueCalculator()) {
    throw new Error('savedCsvOnOpen needs the ground floor calculation (setGroundUValueCalculator) on a target with construction bands');
  }
  const elements = editorFloorsAndElementsForParsedCsv(parsed).elements;
  const byId: Record<string, Element> = Object.fromEntries(elements.map((element) => [element.id, element]));
  const { lines: notices, changed } = groundFloorsOnOpen(byId, {
    constructionBands: openRules.constructionBands,
    wholeBasement: groundUWholeBasement(openRules),
  });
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
      // As the editor saves it (`formatPositiveFiniteNumberForCsv`): a zero length is a blank cell.
      fields[column('perimeter')] = perimeter ? String(perimeter) : '';
    }
    // A key the open fix took out of extra_json comes out of the saved cell.
    const kept = readExtraJsonRecord(next.extra_json);
    const removed = Object.keys(readExtraJsonRecord(saved.extra_json)).filter((key) => !(key in kept));
    if (removed.length) {
      const cell = readExtraJsonRecord(parseJson(fields[column('extra_json')]));
      for (const key of removed) delete cell[key];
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
function writeInsOnOpen(csv: string, rules: SavedCsvRules): { csv: string; lines: string[]; writeIns: string[]; drawn: string[] } {
  const parsed = parseCsvToGeometry(csv);
  const settings = parsed.metadata.complianceSettings;
  const openRules = rules(settings as Readonly<Record<string, unknown>>);
  if (openRules.modelProfile !== 'fhs') return { csv, lines: [], writeIns: [], drawn: [] };
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parsed);
  const zoneNames = new Map(parsed.zones.map((zone) => [zone.id, zone.name]));
  const circuits = clearOldCircuitPresetValues(elements, provenanceTableFromMetadata(parsed.metadata.provenance, elements, zoneNames));
  const ranWithTemplate = !parsed.metadata.designFactsStated;
  const fabric = ranWithTemplate
    ? templateFabricFill(elements, openedFabricPreset(parsed.metadata.fabricPreset).fabricPreset, openRules.arealHeatCapacity, openRules.partyWallUByCavity)
    : { changed: {}, lines: [], count: 0 };
  const rows = ranWithTemplate ? templateRowsOnOpen({
    zones: parsed.zones, floors, elements, complianceSettings: settings,
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    spaceLabelsById: Object.fromEntries(parsed.spaceLabels.map((label) => [label.id, label])),
    spaceLabelIds: parsed.spaceLabels.map((label) => label.id),
  }, openRules, undefined) : { rows: [], lines: [], count: 0, drawn: [], drawnLines: [] };
  // The rows open writes in: the template values it ran with, and the drawing's where the editor shows it.
  const metadataRows = [...rows.rows, ...rows.drawn];
  if (!circuits.lines.length && !fabric.count && !metadataRows.length) return { csv, lines: [], writeIns: [], drawn: [] };
  const eol = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(/\r?\n/);
  const sections = parseCsvSections(csv);
  const byId = new Map(elements.map((element) => [element.id, element]));
  // An element's own row: the nth row with its name and zone in its kind of section (building
  // elements, Systems, Wet Emitters, or a pipe's, duct's or fan's own section, which has no zone) for the
  // nth such element (names can repeat; a row's Type may be an alias).
  const kind = (element: Element) => ZONED_SECTIONS[element.type] ?? ZONELESS_SECTIONS[element.type] ?? 'building';
  const rowOf = (saved: Element) => {
    const zoneless = saved.type in ZONELESS_SECTIONS;
    const zone = zoneless ? '' : zoneNames.get(saved.zoneId ?? '') ?? '';
    const found = sections.flatMap((section) => (kind(saved) === 'building' ? BUILDING_SECTIONS.has(section.name) : section.name === kind(saved))
      // A pipe's, duct's or fan's section holds other kinds of row too (vents, terminals): its own Type only.
      ? section.rows.flatMap((row) => row.data.Name?.trim() === saved.name.trim() && (row.data.Zone?.trim() ?? '') === zone
        && (!zoneless || row.data.Type?.trim() === saved.type) ? [{ section, row }] : [])
      : []);
    const twins = elements.filter((other) => other.name.trim() === saved.name.trim() && (zoneless ? other.type === saved.type : other.zoneId === saved.zoneId) && kind(other) === kind(saved));
    const match = twins.length === found.length ? found[twins.indexOf(saved)] : undefined;
    const column = match?.section.columnHeaders.indexOf('extra_json') ?? -1;
    if (!match || column < 0) {
      throw plainMessageError(`Vulcan cannot find the row of '${saved.name}'${zone ? ` in ${zone}` : ''}. Give each element ${zoneless ? '' : 'in the zone '}its own name, then run again.`);
    }
    const fields = parseCsvLine(lines[match.row.lineIndex]!);
    while (fields.length <= column) fields.push('');
    const write = (cell: Record<string, unknown>) => {
      fields[column] = JSON.stringify(cell);
      lines[match.row.lineIndex] = fields.map(formatGeometryCsvField).join(',');
    };
    return { cell: readExtraJsonRecord(parseJson(fields[column])), write };
  };
  for (const next of Object.values(circuits.changed)) {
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
  return { csv: lines.join(eol), lines: circuits.lines, writeIns: [...fabric.lines, ...rows.lines], drawn: rows.drawnLines };
}

/** The sections, other than the building elements', of the elements whose values open writes in. */
const ZONED_SECTIONS: Readonly<Record<string, string>> = { System: 'Systems', ElectricBattery: 'Systems', WetEmitter: 'Wet Emitters' };
/** The sections, with no zone column, of the pipes, ducts and fans whose values open writes in. */
const ZONELESS_SECTIONS: Readonly<Record<string, string>> = {
  WaterPipework: 'Water Pipework', MechanicalVentilationDuctwork: 'Ventilation Systems', MechanicalVentilation: 'Ventilation Systems',
};

/** The run's notice for the values `savedCsvOnOpen` corrected or wrote in; undefined when there are none. */
export function savedCsvOnOpenNotice(lines: readonly string[], writeIns: readonly string[] = [], drawn: readonly string[] = []): string | undefined {
  if (!lines.length && !writeIns.length && !drawn.length) return undefined;
  const count = (n: number) => n === 1 ? '1 value' : `${n} values`;
  return [
    lines.length ? `Vulcan corrected ${count(lines.length)} that an earlier version saved wrongly, for this run only. ${lines.map((line) => `${line}.`).join(' ')}` : '',
    writeIns.length ? `Vulcan wrote in the values the model ran with before Vulcan asked for them, for this run only. ${writeIns.map((line) => `${line}.`).join(' ')}` : '',
    drawn.length ? `Vulcan wrote in the values the drawing gives, as the editor saves them, for this run only. ${drawn.map((line) => `${line}.`).join(' ')}` : '',
    `Open the model in Vulcan and save it to keep ${lines.length + writeIns.length + drawn.length === 1 ? 'this change' : 'these changes'}.`,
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
