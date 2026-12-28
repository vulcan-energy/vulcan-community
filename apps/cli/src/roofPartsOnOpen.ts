// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A roof part saved as its parameters only (an address estimate writes one) is drawn when the
// editor opens the file: the store's load runs `roofPartsFromParametersOnOpen` (ioSlice, the one
// owner) and the store writes the CSV. A room in the roof an earlier version saved with no way it
// slopes takes the way on open (`roomSlopesOnOpen`), which the converter needs, and a fitted roof an
// earlier version drew another way is drawn again (`redrawFittedRoofsOnOpen`). A window an earlier
// version moved to any roof, and left drawn in its wall, goes in the roof (`windowsLeftOffRoofOnOpen`).
// convert, check and thermal-bridges read such a file the same way. Any other CSV is read as it is.

import { runOpenFix } from '../../../packages/geometry-editor/src/geometry/io/openFixes';
import { parseCsvToGeometry, type ParsedCsvGeometry } from '../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { editorFloorsAndElementsForParsedCsv } from '../../../packages/geometry-editor/src/lib/floorDerivation';
import { registerModelRules } from '../../../packages/geometry-editor/src/lib/modelRules';
import { getHemieBundle } from '../../../packages/geometry-editor/src/lib/hemieBundles';
import { windowsLeftOffRoofOnOpen } from '../../../packages/geometry-editor/src/lib/openingMove';
import { opensWithRoofsDrawn, parametersOnlyRoofAnchors, ROOF_NOT_DRAWN } from '../../../packages/geometry-editor/src/lib/roofPart';
import { createGeometryStore } from '../../../packages/geometry-editor/src/stores/geometryStore';
import { cliArealHeatCapacityForPin, cliSchemaPort, EPC_TARGET_BUNDLE_ID, type CliModelProfile } from './profiles';
import { loadModelWasm } from './wasm';

const anchors = (parsed: ParsedCsvGeometry) => parametersOnlyRoofAnchors(editorFloorsAndElementsForParsedCsv(parsed).elements);

/** Whether the editor's open puts a window that an earlier version left in its wall in its roof. */
const windowLeftOffRoof = ({ metadata }: ParsedCsvGeometry, { floors, elements }: ReturnType<typeof editorFloorsAndElementsForParsedCsv>) =>
  runOpenFix('windowsLeftOffRoofOnOpen', metadata.vulcanWriter, () => windowsLeftOffRoofOnOpen({
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), floors, globalOrientationOffset: metadata.globalOrientationOffset,
  }), { lines: [], changed: {} }).lines.length > 0;

/**
 * `csv` as the editor opens it, with the open's warnings and notices (`opened`, one line each) and
 * whether the editor's store opened it (`stored`), or
 * why a roof part in it could not be drawn. `profile`: the target the command reads it as, asked
 * only for such a file. The store reads an unpinned CSV as HEM:FHS 1.0.0a7, so an unpinned CSV
 * read as HEM:EPC takes the pin first.
 */
export async function csvWithRoofPartsDrawn(csv: string, parsed: ParsedCsvGeometry, profile: () => CliModelProfile): Promise<{ csv: string; opened: string[]; stored: boolean } | { error: string }> {
  const model = editorFloorsAndElementsForParsedCsv(parsed);
  if (!opensWithRoofsDrawn(model.elements, parsed.metadata.vulcanWriter) && !windowLeftOffRoof(parsed, model)) return { csv, opened: [], stored: false };
  // The draw reads the converter's rules (the floor zone a room in the roof gives its storey).
  registerModelRules(await loadModelWasm() as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh, then rebuild the CLI.');
  const target = profile();
  const store = createGeometryStore({ arealHeatCapacityForPin: cliArealHeatCapacityForPin, schemaPort: cliSchemaPort(target) });
  const { warnings, notices } = store.getState().loadFromCSV(csvForProfile(csv, target));
  const drawn = store.getState().generateCSV();
  const left = anchors(parseCsvToGeometry(drawn));
  if (left.length) {
    const why = warnings.filter((line) => line.startsWith(ROOF_NOT_DRAWN));
    return { error: (why.length ? why : left.map((a) => `${ROOF_NOT_DRAWN}${getHemieBundle(a)?.bundle_name ?? a.name}.`)).join('\n') };
  }
  return { csv: drawn, opened: [...warnings, ...notices], stored: true };
}

/**
 * `csv` as the CLI's editor store reads it for `profile`: the store reads an unpinned CSV as HEM:FHS 1.0.0a7, so an
 * unpinned CSV read as HEM:EPC takes the pin first.
 */
export function csvForProfile(csv: string, profile: CliModelProfile): string {
  if (profile !== 'epc' || parseCsvToGeometry(csv).metadata.targetBundleId) return csv;
  const lines = csv.split(/\r?\n/);
  const header = lines.findIndex((line) => /^Metadata(,|$)/.test(line));
  lines.splice(header + 1, 0, ...(header < 0 ? ['Metadata'] : []), `TargetBundleId,${EPC_TARGET_BUNDLE_ID}`);
  return lines.join('\n');
}

/** As `csvWithRoofPartsDrawn`, for a command that stops on an error. */
export async function csvWithRoofPartsDrawnOrThrow(csv: string, parsed: ParsedCsvGeometry, profile: () => CliModelProfile): Promise<{ csv: string; opened: string[]; stored: boolean }> {
  const opened = await csvWithRoofPartsDrawn(csv, parsed, profile);
  if ('error' in opened) throw new Error(opened.error);
  return opened;
}
