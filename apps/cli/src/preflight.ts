// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Runs the upstream FHS ingest and Part F preprocessing on a HEM model, without simulation.
// HEM:EPC has no Rust wrapper to run: its preflight is the conversion and the EPC schema check.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type {
  CommunityModelPreflight,
  CommunityModelValidation,
} from '../../geometry-editor/src/communityModelBuildDocumentHost';
import { parseCsvToGeometry } from '../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { convertCsv, type ConvertOptions } from './convert';
import { cliModelProfile, cliTargetProfile, type CliModelProfile } from './profiles';
import { loadModelWasm } from './wasm';

type PreflightResult = Readonly<{
  /** The target the model was checked as (`cliTargetProfile`). */
  profile: CliModelProfile;
  validation?: CommunityModelValidation | null;
  conversionError?: string;
  preflight?: CommunityModelPreflight;
  /** As `ConvertResponse.notice`. */
  notice?: string;
}>;

export async function preflightModel(path: string, options: ConvertOptions): Promise<PreflightResult> {
  let modelJson: string;
  let validation: CommunityModelValidation | undefined;
  let notice: string | undefined;
  const csv = path.toLowerCase().endsWith('.csv');
  // A HEM JSON states no target: it is the --profile, else FHS.
  const profile = csv
    ? cliTargetProfile(parseCsvToGeometry(readFileSync(resolve(path), 'utf8')).metadata, options.profile)
    : cliModelProfile(options.profile) ?? 'fhs';
  if (csv) {
    const converted = await convertCsv(path, { ...options, profile });
    notice = converted.notice;
    const noticed = notice ? { notice } : {};
    if (!converted.ok) return { profile, validation: converted.validation, conversionError: converted.error, ...noticed };
    if (profile === 'epc') return { profile, validation: converted.validation, ...noticed };
    modelJson = JSON.stringify(converted.json);
    validation = converted.validation;
  } else if (profile === 'epc') {
    throw new Error('EPC preflight checks a geometry CSV: its conversion and the HEM:EPC schema. Pass the CSV.');
  } else {
    modelJson = readFileSync(resolve(path), 'utf8');
  }
  const wasm = await loadModelWasm();
  const preflight = JSON.parse(wasm.validate_fhs_preflight(modelJson)) as CommunityModelPreflight;
  return { profile, ...(validation === undefined ? {} : { validation }), preflight, ...(notice ? { notice } : {}) };
}

export function preflightPassed(result: PreflightResult): boolean {
  return result.conversionError === undefined
    && result.validation?.is_valid !== false
    && (result.profile === 'epc' ? result.validation?.is_valid === true : result.preflight?.is_valid === true);
}
