// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { parseGeometryCsvLine as parseCSVLine } from '../../../geometry-document/src/geometryCsvSections';
import { JUNCTION_TYPE_ENUM, JUNCTION_TYPE_TO_PSI_TABLE_37, getPsiForJunctionType } from './simplifiedFabricMap';

/** The folder for junction ψ CSV files, by the name the assessor finds it under in the workspace. */
export const JUNCTION_PSI_DEFAULTS_FOLDER = 'junction_psi_defaults';
/** Workspace folder for junction ψ CSV files (relative to workspace root). */
export const JUNCTION_PSI_DEFAULTS_DIR = `input/${JUNCTION_PSI_DEFAULTS_FOLDER}`;

/** Shipped full table (Table 3.7); copy to override per project. */
export const DEFAULT_JUNCTION_PSI_CSV_FILENAME = 'table_3_7_default_psi.csv';

export const DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH = `${JUNCTION_PSI_DEFAULTS_DIR}/${DEFAULT_JUNCTION_PSI_CSV_FILENAME}`;

const HEADER = 'junction_type,linear_thermal_transmittance';


/**
 * A problem in a ψ file: why, and what Vulcan does about it while the file is chosen. The file sets
 * the ψ Vulcan fills in for a junction type (and checks bridges against); bridges keep their own ψ.
 */
export type JunctionPsiFileProblem = { reason: string; effect: string };

/** What Vulcan fills in while the ψ file cannot be used at all. */
export const JUNCTION_PSI_TABLE_37_EVERYWHERE = 'Vulcan uses Table 3.7 values. Bridges in the model keep their ψ values.';

/**
 * The values of a junction ψ file, each line that leaves a value out or overrides one (no header,
 * a value that is not a number or more than one value, a code listed twice: the last one wins), and the
 * codes Vulcan does not use (not in Table 3.7, such as SAP basement rows).
 * Header: junction_type,linear_thermal_transmittance; lines starting with # are notes.
 */
export function checkJunctionPsiDefaultsCsv(text: string): { values: Record<string, number>; problems: JunctionPsiFileProblem[]; unused: string[] } {
  const values: Record<string, number> = {};
  const valueLine: Record<string, number> = {};
  // Each line's effect depends on the whole file, so it is worded after the last line.
  const lineProblems: { reason: string; code: string }[] = [];
  const unused: string[] = [];
  const known = new Set(JUNCTION_TYPE_ENUM);
  let headerSeen = false;
  // A header with more columns (a description, say) lets each line carry as many; Vulcan reads the first two.
  let headerColumns = 2;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const parts = parseCSVLine(line);
    if (!headerSeen) {
      const h0 = (parts[0] || '').trim().toLowerCase();
      const h1 = (parts[1] || '').trim().toLowerCase();
      if (h0 === 'junction_type' && h1 === 'linear_thermal_transmittance') {
        headerSeen = true;
        headerColumns = Math.max(2, parts.length - [...parts].reverse().findIndex((part) => part.trim() !== ''));
      }
      return;
    }
    const jt = (parts[0] || '').trim().toUpperCase();
    if (!jt) return;
    if (!known.has(jt)) {
      if (!unused.includes(jt)) unused.push(jt);
      return;
    }
    const at = `Line ${index + 1}`;
    if (parts.slice(headerColumns).some((part) => part.trim() !== '')) {
      lineProblems.push({ reason: `${at}: ${jt} has more than one value. Use a point for decimals.`, code: jt });
      return;
    }
    const rawValue = (parts[1] || '').trim();
    const v = parseFloat(rawValue.replace(',', '.'));
    if (!Number.isFinite(v)) {
      lineProblems.push({ reason: rawValue ? `${at}: the ψ value for ${jt} is not a number.` : `${at}: ${jt} has no ψ value.`, code: jt });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(values, jt)) {
      lineProblems.push({ reason: `${at}: ${jt} is in the file more than once.`, code: jt });
    }
    values[jt] = v;
    valueLine[jt] = index + 1;
  });
  const problems: JunctionPsiFileProblem[] = lineProblems.map(({ reason, code }) => ({
    reason,
    effect: Object.prototype.hasOwnProperty.call(values, code)
      ? `For ${code}, Vulcan uses the ψ value ${values[code]} W/m·K on line ${valueLine[code]}.`
      : `For ${code}, Vulcan uses the Table 3.7 value.`,
  }));
  const everyJunction = JUNCTION_PSI_TABLE_37_EVERYWHERE;
  if (!headerSeen) problems.push({ reason: `The file has no header line "${HEADER}".`, effect: everyJunction });
  else if (Object.keys(values).length === 0 && problems.length === 0) {
    problems.push({ reason: 'The file lists no Table 3.7 junctions.', effect: everyJunction });
  }
  return { values, problems, unused };
}

/** True when a checked file is Table 3.7 under another name: no problem, no unused code, only Table 3.7 values. */
export function holdsOnlyTable37(check: { values: Record<string, number>; problems: readonly unknown[]; unused: readonly string[] }): boolean {
  return check.problems.length === 0 && check.unused.length === 0 && listsOnlyTable37Values(check.values);
}

/** True when every value the file lists is the Table 3.7 value. */
function listsOnlyTable37Values(values: Record<string, number>): boolean {
  return Object.entries(values).every(([code, v]) => JUNCTION_TYPE_TO_PSI_TABLE_37[code] === v);
}

/**
 * The fallback ψ source as the assessor sees it: Table 3.7 when no file is chosen, and also when the
 * chosen file is the shipped copy and holdsOnlyTable37; else the file by name.
 */
export function junctionPsiSource(state: {
  junctionPsiDefaultsPath?: string;
  junctionPsiDefaultsMap: Record<string, number>;
  junctionPsiDefaultsError: string | null;
  junctionPsiDefaultsProblems?: readonly unknown[];
  junctionPsiDefaultsUnused?: readonly string[];
}): { table37: boolean; label: string } {
  const path = (state.junctionPsiDefaultsPath || '').trim();
  // A missing or faulty shipped copy shows by its own name with the reason, so the user can choose Table 3.7.
  const table37 = !path || (
    path === DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH &&
    !state.junctionPsiDefaultsError &&
    holdsOnlyTable37({
      values: state.junctionPsiDefaultsMap,
      problems: state.junctionPsiDefaultsProblems ?? [],
      unused: state.junctionPsiDefaultsUnused ?? [],
    })
  );
  return { table37, label: table37 ? 'Table 3.7' : junctionPsiFileLabel(path) };
}

/** The file path for a ψ file the user names: lower case, one underscore between words, in the ψ folder. */
export function junctionPsiFilePath(name: string): string {
  return `${JUNCTION_PSI_DEFAULTS_DIR}/${junctionPsiFileStem(name) || 'psi_values'}.csv`;
}

/** The file name a typed ψ file name gives, without ".csv"; empty when the name has no letter or digit. */
export function junctionPsiFileStem(name: string): string {
  return name.trim().replace(/\.csv$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

/**
 * A ψ file's name as the assessor sees it: the file name without its folder, ".csv" or underscores.
 * The shipped copy of Table 3.7 is "Table 3.7 copy" (junctionPsiSource shows it as Table 3.7 while it holdsOnlyTable37).
 */
export function junctionPsiFileLabel(path: string): string {
  if (path.trim() === DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH) return 'Table 3.7 copy';
  return (path.split('/').pop() || path).replace(/\.csv$/i, '').replace(/_+/g, ' ').trim();
}

/**
 * ψ (W/m·K) from workspace file: explicit row value if present, else built-in Table 3.7.
 */
export function getEffectiveLinearPsiFromWorkspaceSparseMap(
  junctionType: string | undefined,
  sparseMap: Record<string, number> | null | undefined,
): number | undefined {
  if (!junctionType || !junctionType.trim()) return undefined;
  const jt = junctionType.trim();
  if (sparseMap && Object.prototype.hasOwnProperty.call(sparseMap, jt)) {
    const v = sparseMap[jt];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return getPsiForJunctionType(jt);
}

/** An editable copy of Table 3.7, with its source and licence, for the user to change. */
export function table37StartingCsv(): string {
  const lines = [
    '# Home Energy Model (HEM) guidance - Building Fabric, Table 3.7: default linear',
    '# thermal transmittance (W/m.K). Crown copyright. Contains public sector information',
    '# licensed under the Open Government Licence v3.0.',
    '# Change a value to use your own. Delete a line to use the Table 3.7 value for that junction.',
    HEADER,
  ];
  for (const code of JUNCTION_TYPE_ENUM) {
    const v = JUNCTION_TYPE_TO_PSI_TABLE_37[code];
    if (v !== undefined && Number.isFinite(v)) lines.push(`${code},${v}`);
  }
  return `${lines.join('\n')}\n`;
}
