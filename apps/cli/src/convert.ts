// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Converts a geometry CSV to HEM input JSON with the same WASM converter the editor uses.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import defaultsTemplateText from '../../../data/defaults/defaults_template.json?raw';
import epcDefaultsTemplateText from '../../../data/defaults/defaults_template_epc.json?raw';
import vendoredEpcSchemaText from '../../../data/schemas/hem_epc_orchestrator_input.schema.json?raw';
import { loadCommunitySchemaText } from '../../geometry-editor/src/communitySchemaAssets';
import type {
  CommunityModelProfile,
  CommunityModelValidation,
} from '../../geometry-editor/src/communityModelBuildDocumentHost';
import { A7_AREAL_HEAT_CAPACITY_INPUT, A7_TARGET_BUNDLE_ID, targetEngineId } from '../../../packages/geometry-editor-host/src/schemaPort';
import { csvModelProfile } from '../../../packages/geometry-editor/src/geometry/io/modelSchemaProfile';
import { parseCsvToGeometry } from '../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { setGroundUValueCalculator } from '../../../packages/geometry-editor/src/lib/groundFloor';
import { registerFabricPresetRules } from '../../../packages/geometry-editor/src/lib/fabricPreset';
import { savedCsvOnOpen, savedCsvOnOpenNotice, type SavedCsvRules } from '../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { withHemieCircuitRules } from '../../../packages/geometry-editor/src/lib/hemEpcSchemaCorrection';
import { loadModelWasm } from './wasm';

/** The HEM:EPC input schema the CLI converts and checks against: the vendored one with its correction. */
export const epcSchemaText = withHemieCircuitRules(vendoredEpcSchemaText, 'HEM:EPC 0.13.2');

/** `epc` is HEM:EPC input: new build, or existing building (HEMIE) when the CSV states IsExistingBuilding. */
export type CliModelProfile = CommunityModelProfile | 'epc';
export const CLI_MODEL_PROFILES: readonly CliModelProfile[] = ['core', 'fhs', 'epc'];

/** The --profile value, refused when unknown; undefined when not given. */
export function cliModelProfile(raw: string | undefined): CliModelProfile | undefined {
  if (raw !== undefined && !CLI_MODEL_PROFILES.includes(raw as CliModelProfile)) {
    throw new Error(`Unknown --profile ${raw}: use ${CLI_MODEL_PROFILES.join(', ')}.`);
  }
  return raw as CliModelProfile | undefined;
}

export type ConvertOptions = Readonly<{ schema?: string; defaults?: string; profile?: string }>;

// The bundled HEM:EPC schema (Orchestrator 0.13.2a0) and product data (HEM Database client
// 1.0.0a10) are the HEM:EPC 0.13.2 release set: EPC wrapper 0.13.2 on HEM Core 2.0.0a4.
const EPC_VERSION_METADATA = { hem_core_version: '2.0.0a4', wrapper_version: '0.13.2' };
const EPC_PRODUCT_DATA: Record<string, string> = Object.fromEntries(Object.entries(
  import.meta.glob('../../../data/hem_database/1.0.0a10/*.csv', { query: '?raw', import: 'default', eager: true }),
).map(([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text]));

/** `notice`: the values an earlier version saved wrongly that this conversion corrects, as opening the file in the editor does. */
type ConvertResponse =
  | Readonly<{ ok: true; json: unknown; validation: CommunityModelValidation; version_metadata: unknown; notice?: string }>
  | Readonly<{ ok: false; error: string; validation?: CommunityModelValidation | null; notice?: string }>;

// --defaults > the CSV's DefaultsPath (workspace-relative, so resolved against the current
// directory) > the bundled template, used only when neither declares one.
function readDefaults(declared: string | undefined, profile: CliModelProfile): string {
  if (declared === undefined) return profile === 'epc' ? epcDefaultsTemplateText : defaultsTemplateText;
  const path = resolve(declared);
  if (!existsSync(path)) throw new Error(`Defaults file not found: ${declared} (${path})`);
  return readFileSync(path, 'utf8');
}

/**
 * The target rules the open fix reads, for a CLI profile: the app's `editorTargetRules` for that
 * target's construction bands and whole-basement rows (a parent test holds the two to each other;
 * both follow vulcan-model-transform `takes_hemie_form`).
 */
export function savedCsvRulesForProfile(profile: CliModelProfile): SavedCsvRules {
  return (settings) => ({
    constructionBands: profile === 'epc' && settings.IsExistingBuilding === true,
    // `groundUWholeBasement` reads IsExistingBuilding in the rows HEM:EPC requires.
    requiredMetadataRows: profile === 'epc' ? ['IsExistingBuilding'] : [],
    // The Community targets: FHS is 1.0.0a7 (the editor's `targetRules` for it).
    storeyBuildTypes: ['flat'],
    modelProfile: profile,
    arealHeatCapacity: A7_AREAL_HEAT_CAPACITY_INPUT,
    partyWallUByCavity: false,
  });
}

export async function convertCsv(csvArg: string, options: ConvertOptions): Promise<ConvertResponse> {
  const csv = readFileSync(resolve(csvArg), 'utf8');
  const { metadata } = parseCsvToGeometry(csv);
  if (metadata.targetBundleId && targetEngineId(metadata.targetBundleId) !== A7_TARGET_BUNDLE_ID) {
    throw new Error(`CSV pins TargetBundleId '${metadata.targetBundleId}'. This CLI reads only the HEM:FHS 1.0.0a7 pin (${A7_TARGET_BUNDLE_ID}). Use Vulcan to prepare this model.`);
  }
  const profile = cliModelProfile(options.profile)
    ?? csvModelProfile(metadata.targetBundleId, metadata.complianceSettings.complianceValidationCell);
  if (metadata.schemaProfile === 'ecaas_input_fhs' && options.schema === undefined) {
    throw new Error('SchemaProfile ecaas_input_fhs needs --schema <file>; Vulcan Community does not bundle that schema.');
  }
  const schemaJson = options.schema !== undefined
    ? readFileSync(resolve(options.schema), 'utf8')
    : profile === 'epc' ? epcSchemaText : await loadCommunitySchemaText(profile);
  const defaultsJson = readDefaults(options.defaults ?? metadata.defaultsPath, profile);

  const wasm = await loadModelWasm();
  // The saved model as the editor's open corrects it, with the converter's floor calculation.
  if (typeof wasm.ground_floor_u_value !== 'function') {
    throw new Error('The Community model WASM has no ground_floor_u_value. Run scripts/build-model-wasm.sh, then rebuild the CLI.');
  }
  setGroundUValueCalculator(wasm.ground_floor_u_value);
  registerFabricPresetRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh, then rebuild the CLI.');
  const opened = savedCsvOnOpen(csv, savedCsvRulesForProfile(profile));
  const notice = savedCsvOnOpenNotice(opened.lines, opened.writeIns, opened.drawn);
  const response = JSON.parse(wasm.convert_geometry_csv_request(JSON.stringify({
    csv: opened.csv,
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
  return notice ? { ...response, notice } : response;
}

export function printValidationErrors(validation: CommunityModelValidation | null | undefined): void {
  for (const error of validation?.errors ?? []) {
    console.error(`  [${error.code}] ${error.path}: ${error.message}`);
  }
}
