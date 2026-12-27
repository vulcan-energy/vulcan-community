// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Converts a geometry CSV to HEM input JSON with the same WASM converter the editor uses.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import defaultsTemplateText from '../../../data/defaults/defaults_template.json?raw';
import epcDefaultsTemplateText from '../../../data/defaults/defaults_template_epc.json?raw';
import vendoredEpcSchemaText from '../../../data/schemas/hem_epc_orchestrator_input.schema.json?raw';
import { loadCommunitySchemaText } from '../../geometry-editor/src/communitySchemaAssets';
import type { CommunityModelValidation } from '../../geometry-editor/src/communityModelBuildDocumentHost';
import { parseCsvToGeometry } from '../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { registerModelRules } from '../../../packages/geometry-editor/src/lib/modelRules';
import { savedCsvOnOpen, savedCsvOnOpenNotice } from '../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { withHemieCircuitRules } from '../../../packages/geometry-editor/src/lib/hemEpcSchemaCorrection';
import { cliTargetProfile, pinnedCliProfile, savedCsvRulesForProfile, type CliModelProfile } from './profiles';
import { csvWithRoofPartsDrawn } from './roofPartsOnOpen';
import { loadModelWasm } from './wasm';

/** The HEM:EPC input schema the CLI converts and checks against: the vendored one with its correction. */
export const epcSchemaText = withHemieCircuitRules(vendoredEpcSchemaText, 'HEM:EPC 0.13.2');

export type ConvertOptions = Readonly<{ schema?: string; defaults?: string; profile?: string }>;

// The bundled HEM:EPC schema (Orchestrator 0.13.2a0) and product data (HEM Database client
// 1.0.0a10) are the HEM:EPC 0.13.2 release set: EPC wrapper 0.13.2 on HEM Core 2.0.0a4.
const EPC_VERSION_METADATA = { hem_core_version: '2.0.0a4', wrapper_version: '0.13.2' };
const EPC_PRODUCT_DATA: Record<string, string> = Object.fromEntries(Object.entries(
  import.meta.glob<string>('../../../data/hem_database/1.0.0a10/*.csv', { query: '?raw', import: 'default', eager: true }),
).map(([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text]));

/** A warning the conversion gives: what it did with an input, on the element its path names. */
type ConversionNotice = Readonly<{ code: string; path: string; message: string }>;

/** `notice`: the values in the file that this conversion corrects, as opening the file in the editor does. */
type ConvertResponse =
  | Readonly<{ ok: true; json: unknown; validation: CommunityModelValidation; notices: readonly ConversionNotice[]; version_metadata: unknown; notice?: string }>
  | Readonly<{ ok: false; error: string; validation?: CommunityModelValidation | null; notice?: string }>;

// --defaults > the CSV's DefaultsPath (workspace-relative, so resolved against the current
// directory) > the bundled template, used only when neither declares one.
function readDefaults(declared: string | undefined, profile: CliModelProfile): string {
  if (declared === undefined) return profile === 'epc' ? epcDefaultsTemplateText : defaultsTemplateText;
  const path = resolve(declared);
  if (!existsSync(path)) throw new Error(`Defaults file not found: ${declared} (${path})`);
  return readFileSync(path, 'utf8');
}

export async function convertCsv(csvArg: string, options: ConvertOptions): Promise<ConvertResponse> {
  const csv = readFileSync(resolve(csvArg), 'utf8');
  const parsed = parseCsvToGeometry(csv);
  const { metadata } = parsed;
  // Convert writes input for the pinned target only: a pin it has no files for is refused, whatever --profile says.
  const pinned = pinnedCliProfile(metadata.targetBundleId);
  const profile = cliTargetProfile(metadata, options.profile);
  if (pinned && pinned !== profile) {
    throw new Error(`CSV pins TargetBundleId '${metadata.targetBundleId}' (${pinned === 'epc' ? 'HEM:EPC 0.13.2' : 'HEM:FHS 1.0.0a7'}). Leave out --profile, or give --profile ${pinned}.`);
  }
  if (metadata.schemaProfile === 'ecaas_input_fhs' && options.schema === undefined) {
    throw new Error('SchemaProfile ecaas_input_fhs needs --schema <file>; Vulcan Community does not bundle that schema.');
  }
  const schemaJson = options.schema !== undefined
    ? readFileSync(resolve(options.schema), 'utf8')
    : profile === 'epc' ? epcSchemaText : await loadCommunitySchemaText(profile);
  const defaultsJson = readDefaults(options.defaults ?? metadata.defaultsPath, profile);

  const wasm = await loadModelWasm();
  // The saved model as the editor's open corrects it, with the converter's own rules.
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh, then rebuild the CLI.');
  // A roof part saved as its parameters only is drawn as the editor's open draws it.
  const drawn = await csvWithRoofPartsDrawn(csv, parsed, () => profile);
  if ('error' in drawn) return { ok: false, error: drawn.error };
  const opened = savedCsvOnOpen(drawn.csv, savedCsvRulesForProfile(profile));
  // A file the editor's store opened: its notice already lists the values to check (openAreasToCheck).
  const toCheck = drawn.stored ? [] : opened.toCheck;
  const notice = [...drawn.opened, savedCsvOnOpenNotice(opened.lines, opened.writeIns, opened.drawn, toCheck, opened.zones)].filter(Boolean).join(' ') || undefined;
  const response = convertOpenedCsv(wasm, opened.csv, profile, schemaJson, defaultsJson);
  return notice ? { ...response, notice } : response;
}

/**
 * The converter's own run on a model's text as the editor holds it (after its open), as the
 * editor's live check runs it: no roof part is drawn here.
 */
export function convertOpenedCsv(
  wasm: Awaited<ReturnType<typeof loadModelWasm>>, csv: string, profile: CliModelProfile, schemaJson: string, defaultsJson: string,
): ConvertResponse {
  return JSON.parse(wasm.convert_geometry_csv_request(JSON.stringify({
    csv,
    schema_json: schemaJson,
    defaults_json: defaultsJson,
    profile,
    ...(profile === 'epc' ? {
      conversion_profile: 'epc_full_input_v1',
      version_metadata: EPC_VERSION_METADATA,
      product_data: EPC_PRODUCT_DATA,
    } : {
      version_metadata: {
        hem_core_version: wasm.hem_core_version(),
        ...(profile === 'fhs' ? { wrapper_version: wasm.fhs_wrapper_version() } : {}),
      },
    }),
  }))) as ConvertResponse;
}

export function printValidationErrors(validation: CommunityModelValidation | null | undefined): void {
  for (const error of validation?.errors ?? []) {
    console.error(`  [${error.code}] ${error.path}: ${error.message}`);
  }
}
