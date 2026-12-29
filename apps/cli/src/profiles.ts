// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The CLI's model profiles and the open-fix rules for each, apart from the converter and its WASM.

import type { CommunityModelProfile } from '../../geometry-editor/src/communityModelBuildDocumentHost';
import { A7_AREAL_HEAT_CAPACITY_INPUT, A7_TARGET_BUNDLE_ID, EPC_TARGET_IDS, isEpcTargetPin, targetEngineId, type ArealHeatCapacityInput, type GeometrySchemaPort, type PinnedArealHeatCapacity } from '../../../packages/geometry-editor-host/src/schemaPort';
import { csvModelProfile } from '../../../packages/geometry-editor/src/geometry/io/modelSchemaProfile';
import { canonicalGeometrySchemaPort } from '../../../packages/geometry-editor/src/lib/geometrySchemaPort';
import type { SavedCsvRules } from '../../../packages/geometry-editor/src/lib/savedCsvOnOpen';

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
    arealHeatCapacity: profile === 'epc' ? EPC_AREAL_HEAT_CAPACITY_INPUT : A7_AREAL_HEAT_CAPACITY_INPUT,
    partyWallUByCavity: false,
  });
}

/** The schema port of each editor store the CLI opens a file in: the store's open fixes read the target rules `savedCsvOnOpen` does. */
export const cliSchemaPort = (profile: CliModelProfile): GeometrySchemaPort => ({ ...canonicalGeometrySchemaPort, targetRules: savedCsvRulesForProfile(profile) });

/** The HEM:EPC target the CLI runs an unpinned CSV on with --profile epc. */
export const EPC_TARGET_BUNDLE_ID = EPC_TARGET_IDS[0]!;

/**
 * The areal heat capacity a HEM:EPC 0.13.2 pin takes, as the app's target catalogue states it (a
 * parent test holds the two together): the open fix and the CLI's editor store read it.
 */
const EPC_AREAL_HEAT_CAPACITY_INPUT: ArealHeatCapacityInput = Object.freeze({ classes: 'full_depth', numberTypes: 'all' });
/** The store's `arealHeatCapacityForPin`: HEM:EPC 0.13.2 pins only; an a7 or unpinned file needs none. */
export const cliArealHeatCapacityForPin: PinnedArealHeatCapacity = (id) =>
  isEpcTargetPin(id) ? EPC_AREAL_HEAT_CAPACITY_INPUT : undefined;

/**
 * The profile a CSV's TargetBundleId pins: fhs for the HEM:FHS 1.0.0a7 pin, epc for a HEM:EPC 0.13.2 pin, undefined
 * for no pin. Any other pin is refused: the CLI has none of its files.
 */
export function pinnedCliProfile(targetBundleId: string | undefined): CliModelProfile | undefined {
  if (!targetBundleId) return undefined;
  const id = targetEngineId(targetBundleId);
  if (id === A7_TARGET_BUNDLE_ID) return 'fhs';
  if (isEpcTargetPin(id)) return 'epc';
  throw new Error(`CSV pins TargetBundleId '${targetBundleId}'. This CLI has the HEM:FHS 1.0.0a7 and HEM:EPC 0.13.2 targets only. Use Vulcan to prepare this model.`);
}

/** Whether a CSV pins a HEM:FHS version that the CLI has no files for: check and thermal-bridges read it as HEM:FHS, and check says so. */
export const pinsOtherFhs = (targetBundleId: string | undefined): boolean =>
  !!targetBundleId && /^\w+-fhs-/.test(targetBundleId) && targetEngineId(targetBundleId) !== A7_TARGET_BUNDLE_ID;

/**
 * The target a CLI command reads a CSV as, the one rule for check, convert, preflight and thermal-bridges: --profile when
 * given, else HEM:FHS for a pin of any version of it (convert still refuses one it cannot convert), else the CSV's pin,
 * else an unpinned CSV's model type (FHS, or Core when ComplianceValidationEnabled is FALSE).
 */
export function cliTargetProfile(
  metadata: Readonly<{ targetBundleId?: string; complianceSettings: Readonly<{ complianceValidationCell?: string }> }>,
  flag: string | undefined,
): CliModelProfile {
  return cliModelProfile(flag)
    ?? (pinsOtherFhs(metadata.targetBundleId) ? 'fhs' : pinnedCliProfile(metadata.targetBundleId))
    ?? csvModelProfile(undefined, metadata.complianceSettings.complianceValidationCell);
}
