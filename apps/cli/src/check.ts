// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Validates a geometry CSV with the same pure validators the editor uses.

import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import type { GeometrySchemaPort } from '../../../packages/geometry-editor-host/src/schemaPort';
import { targetFieldRules } from '../../../packages/geometry-editor-host/src/targetFieldRules';
import { parseCsvToGeometry } from '../../../packages/geometry-editor/src/geometry/io/parseCsvToGeometry';
import { selectPartFData } from '../../../packages/geometry-editor/src/geometry/validation/partF/index';
import type { ModelCheck } from '../../../packages/geometry-editor/src/geometry/validation/validateElement';
import type { MissingElement, ValidationIssue } from '../../../packages/geometry-editor/src/geometry/validation/types';
import { configureGeometrySchemaAssetSource } from '../../../packages/geometry-editor/src/lib/geometrySchemaPort';
import { communitySchemaText } from '../../geometry-editor/src/communitySchemaAssets';
import { epcSchemaText } from './convert';
import { cliArealHeatCapacityForPin, cliSchemaPort, cliTargetProfile, pinsOtherFhs, savedCsvRulesForProfile, type CliModelProfile } from './profiles';
import { csvForProfile, csvWithRoofPartsDrawnOrThrow } from './roofPartsOnOpen';
import { createGeometryStore } from '../../../packages/geometry-editor/src/stores/geometryStore';
import { openedModelChecks, PRODUCT_DATA_NOT_CHECKED, unreadDefaultsNote } from '../../../packages/geometry-editor/src/stores/openedModelChecks';
import type { UnsupportedChoice } from '../../../packages/geometry-editor/src/lib/unsupportedChoices';
import { loadModelWasm } from './wasm';
import { registerModelRules } from '../../../packages/geometry-editor/src/lib/modelRules';

export type FailOn = 'none' | 'critical' | 'warning';
type Severity = 'critical' | 'warning';

interface ValidationRow {
  severity: Severity;
  subject: 'element' | 'zone' | 'global';
  name: string;
  type?: string;
  source: ValidationIssue['source'];
  fieldKey?: string;
  message: string;
}

type CheckResult = Awaited<ReturnType<typeof checkGeometryCsv>>;

function summarizeRows(rows: readonly ValidationRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.message}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function formatRow(row: ValidationRow): string {
  const field = row.fieldKey ? ` field=${row.fieldKey}` : '';
  const type = row.type ? ` ${row.type}` : '';
  return `[${row.source}] ${row.subject}${type} "${row.name}"${field}: ${row.message}`;
}

function printRowSection(title: string, rows: readonly ValidationRow[]): void {
  console.log(`${title} (${rows.length})`);
  if (rows.length === 0) {
    console.log('  none');
    return;
  }

  const counts = summarizeRows(rows);
  for (const [message, count] of counts) {
    const suffix = count > 1 ? ` x${count}` : '';
    console.log(`  - ${message}${suffix}`);
  }
  console.log('');
  for (const row of rows) {
    console.log(`    ${formatRow(row)}`);
  }
}

function printMissingElements(rows: readonly MissingElement[]): void {
  console.log(`Missing elements (${rows.length})`);
  if (rows.length === 0) {
    console.log('  none');
    return;
  }
  for (const row of rows) {
    const qualifier = row.pillQualifier ? ` ${row.pillQualifier}` : '';
    const batch = row.batchPlan ? ` batch=${row.batchPlan.drafts.length}` : '';
    const on = row.elementName ? ` (${row.elementName})` : '';
    console.log(`  - [${row.requiredBy}] ${row.type}${qualifier}${on}${batch}: ${row.message}`);
  }
}

/**
 * The editor's schema port for a CLI profile, loaded: the profile's schema, model type and rules, so
 * the element checks read what the editor reads for that target.
 */
async function profileSchemaPort(profile: CliModelProfile): Promise<GeometrySchemaPort> {
  // The schema source is process-wide: run one check at a time in a process.
  // HEM:EPC is a Core-shaped schema, as the app's HEM:EPC target reads it.
  const mode = profile === 'fhs' ? 'fhs' : 'core';
  // As the editors load them: a pinned target's one schema for both modes (the app), else the Core and FHS schemas
  // (the Community editor), whose ventilation subtypes the Core checks also read.
  configureGeometrySchemaAssetSource({ loadText: async (schemaMode) => (profile === 'epc' ? epcSchemaText : communitySchemaText(schemaMode)) });
  const rules = savedCsvRulesForProfile(profile);
  const port: GeometrySchemaPort = {
    ...cliSchemaPort(profile),
    targetSchemaMode: () => mode,
    targetRules: (modelSettings) => ({
      ...rules(modelSettings),
      ...targetFieldRules(profile, rules(modelSettings).constructionBands),
      // As in the app, the converter owns which inputs the run needs: `convert` and `preflight` report them. The
      // schema's required list does not stand in, because check reads the file without the editor's open fixes,
      // which write in values (such as the template's fabric) that list would ask for.
      liveTargetCheck: true,
    }),
  };
  await Promise.all([port.preload('core'), port.preload('fhs')]);
  return port;
}

/** `profile` is --profile: the target whose schema the check reads (`cliTargetProfile`); default: the CSV's own. */
export async function checkGeometryCsv(csvArg: string, profile?: CliModelProfile) {
  const csvPath = resolve(csvArg);
  const saved = readFileSync(csvPath, 'utf8');
  const savedParsed = parseCsvToGeometry(saved);
  const targetProfile = cliTargetProfile(savedParsed.metadata, profile);
  // The file is read with the converter's rules (the rooms in the roof, a window's mid height, the fabric presets).
  const wasm = await loadModelWasm();
  registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh, then rebuild the CLI.');
  const { csv, opened, stored } = await csvWithRoofPartsDrawnOrThrow(saved, savedParsed, () => targetProfile);
  const schemaPort = await profileSchemaPort(targetProfile);
  // The model's one check as the editor runs it (`openedModelChecks`): the file opened in the editor's store, with the
  // defaults and junction psi file it names (paths from the working folder, as the editor's workspace) and the
  // target's refused choices. HEM:EPC refuses the choices that need no product data (the CLI has none, and says so); HEM:FHS and
  // Core refuse none (`unsupported::direct_choices`).
  const { state, checks, notices, unreadDefaults } = await openedModelChecks(csvForProfile(csv, targetProfile), {
    createStore: (workspaceResourcePort) => createGeometryStore({
      arealHeatCapacityForPin: cliArealHeatCapacityForPin, schemaPort, workspaceResourcePort, defaultDefaultsPath: null,
    }),
    read: async (path) => {
      const file = resolve(process.cwd(), path);
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    },
    refusedChoices: async (_target, existing) => (targetProfile === 'epc' ? JSON.parse(wasm.epc_fixed_choices(existing)) as UnsupportedChoice[] : []),
  });
  const elements = state.elementIds.flatMap((id) => state.elementsById[id] ?? []);
  const allElements = elements.filter((element) => !element.isPlaceholder);
  const complianceValidationEnabled = targetProfile === 'fhs';
  const partFData = complianceValidationEnabled
    ? selectPartFData({ ...state, elements, defaults: state.defaultsJson, defaultsLookup: state.getDefaultsLookup() })
    : undefined;
  const otherFhs = targetProfile === 'fhs' && pinsOtherFhs(savedParsed.metadata.targetBundleId);
  const notes = [
    // The first open's lines, where a roof was drawn: this one then changes nothing more.
    // The version note below says what the store's line on an unknown pin says.
    ...(stored ? opened : notices).filter((line) => !otherFhs || !line.startsWith('This editor does not know the target')),
    ...(targetProfile === 'epc' ? [PRODUCT_DATA_NOT_CHECKED] : []),
    ...(otherFhs ? ['This check used the rules of HEM:FHS 1.0.0a7, not those of the version that the model uses, and did not check areal heat capacity. Open the model in Vulcan to check it with its own version.'] : []),
    ...(unreadDefaults ? [unreadDefaultsNote(unreadDefaults, 'working folder')] : []),
  ];
  const row = (severity: Severity) => (check: ModelCheck): ValidationRow => ({
    severity,
    subject: check.subject === 'spaceLabel' ? 'zone' : check.subject,
    name: check.name,
    ...(check.type ? { type: check.type } : {}),
    source: check.source,
    fieldKey: check.fieldKey,
    message: check.message,
  });
  // The versions of HEM:FHS take areal heat capacity on different scales, and 1.0.0a9 takes a number where 1.0.0a7 takes a class.
  const rows = [...checks.issues.map(row('critical')), ...checks.warnings.map(row('warning'))]
    .filter((found) => !otherFhs || found.fieldKey !== 'areal_heat_capacity');
  const { missingElements } = checks;

  const criticalRows = rows.filter((row) => row.severity === 'critical');
  const warningRows = rows.filter((row) => row.severity === 'warning');

  return {
    csvPath,
    relativePath: relative(process.cwd(), csvPath),
    counts: {
      zones: state.zones.length,
      elements: allElements.length,
      floors: state.floors.length,
      spaceLabels: state.spaceLabelIds.length,
      criticalIssues: criticalRows.length,
      warnings: warningRows.length,
      missingElements: missingElements.length,
      partFFindings: partFData?.findings.length ?? 0,
    },
    complianceValidationEnabled,
    // The editor's open warnings and notices, and what this check did not cover.
    ...(notes.length ? { opened: notes } : {}),
    partFContext: partFData?.context ?? null,
    partFFindings: partFData?.findings ?? [],
    criticalIssues: criticalRows,
    warnings: warningRows,
    missingElements,
  };
}

export function printCheckSummary(result: CheckResult): void {
  console.log(`Geometry CSV validation: ${result.relativePath || result.csvPath}`);
  console.log(
    `Elements: ${result.counts.elements}, zones: ${result.counts.zones}, floors: ${result.counts.floors}, space labels: ${result.counts.spaceLabels}`,
  );
  console.log(
    `Compliance: ${result.complianceValidationEnabled ? 'enabled' : 'disabled'}, Part F findings: ${result.counts.partFFindings}`,
  );
  for (const line of result.opened ?? []) console.log(line);
  console.log('');
  printRowSection('Critical issues', result.criticalIssues);
  console.log('');
  printRowSection('Warnings', result.warnings);
  console.log('');
  printMissingElements(result.missingElements);
  if (result.partFFindings.length > 0) {
    console.log('');
    console.log('Part F findings');
    for (const finding of result.partFFindings) {
      console.log(`  - ${finding.rule}: ${finding.fullMessage}`);
    }
  }
}

export function checkExitCode(result: CheckResult, failOn: FailOn): number {
  const hasCriticalFailure = result.criticalIssues.length > 0 || result.missingElements.length > 0;
  const hasWarningFailure = hasCriticalFailure || result.warnings.length > 0;
  return (failOn === 'critical' && hasCriticalFailure) || (failOn === 'warning' && hasWarningFailure)
    ? 1
    : 0;
}
