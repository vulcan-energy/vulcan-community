// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { checkExitCode, checkGeometryCsv, printCheckSummary, type FailOn } from './check';
import { convertCsv, printValidationErrors } from './convert';
import { cliModelProfile } from './profiles';
import { preflightModel, preflightPassed } from './preflight';
import { sizeModel, sizingExitCode, sizingText } from './sizing';
import {
  autoThermalBridges,
  printAutoCsvSection,
  printAutoSummary,
  printValidationSummary,
  validateThermalBridges,
} from './thermalBridges';
import { versionInfo, versionText } from './version';
import { loadModelWasm, modelWasmAvailable } from './wasm';

const HELP = `Usage: vulcan-community <command> [options]

Commands:
  check <csv> [--profile <p>] [--summary|--json] [--fail-on=none|critical|warning]
      Validate a geometry CSV with the editor's checks, against the schema of its target
      (--profile overrides it). It does not check for missing inputs that the run needs.
      Use convert or preflight to check for these. All three need a source build:
      the npm package has no model WASM.
      Exits 1 when issues reach --fail-on (default critical).
  thermal-bridges <csv> [--summary|--json|--csv-section]
      Propose automatic thermal bridges for a geometry CSV.
  thermal-bridges <csv> --validate [--with-auto] [--summary|--json]
      Validate the CSV's linear thermal bridges, optionally with the auto proposals added.
  convert <csv> [--output <file>] [--schema <file>] [--defaults <file>] [--profile <p>] [--json]
      Convert a geometry CSV to HEM input JSON (stdout, or --output). Defaults come from
      --defaults, else the CSV's DefaultsPath (relative to the current directory), else
      the bundled template. Exits 1 when the model fails schema validation.
  preflight <csv|json> [--schema <file>] [--defaults <file>] [--profile <p>] [--json]
      Run FHS preflight (no simulation) on a HEM JSON, or on a CSV after convert.
      For an EPC model, convert the CSV and check it against the HEM:EPC schema.
      Exits 1 on any issue.
  sizing <model.json> --design-heat-loss <file> [--json]
      Size the heat sources and space heating of a preprocessed HEM core model
      against its static design heat loss ({ coldestHourC, setpointC, weatherName, zones }). A Rust
      HEM:FHS target gives both files. A "Too small" verdict is a result: exit 0. Exits 3 when
      --design-heat-loss is not given, or its file is missing, cannot be read as JSON, or
      lacks coldestHourC, setpointC, weatherName or a zones object. Exits 1 when a zone is
      not an object or has a missing or non-finite number, and on any other failure.
      --json fields: status ("sized"|"unavailable"), reason (unavailable only),
      coldestHourC, setpointC, weatherName, zoneCount, systems[], heatSources[], notes[]
      (sized only).

  --profile core|fhs|epc selects the input. By default it is the CSV's TargetBundleId:
  epc for a HEM:EPC 0.13.2 pin, fhs for a HEM:FHS 1.0.0a7 pin. A CSV with no pin is FHS,
  or core when it has ComplianceValidationEnabled,FALSE. On another pin, check stops
  unless you give --profile; convert and preflight stop, and also on a --profile that is
  not the pin's.
  epc is HEM:EPC input: new build, or an existing building (HEMIE) when the CSV's
  Metadata states IsExistingBuilding,TRUE.
  version [--json]
      Print the version and legal notices.

Options:
  -h, --help     Show this help
  -v, --version  Same as the version command

Powered by Vulcan — run \`vulcan-community version\` for legal notices.`;

const FAIL_ON: readonly FailOn[] = ['none', 'critical', 'warning'];

function singleCsv(positionals: string[], usage: string): string {
  if (positionals.length !== 1) throw new Error(`Usage: ${usage}`);
  return positionals[0]!;
}

async function runCheck(args: string[]): Promise<number> {
  const usage = 'vulcan-community check <csv> [--profile <p>] [--summary|--json] [--fail-on=none|critical|warning]';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      summary: { type: 'boolean' },
      'fail-on': { type: 'string', default: 'critical' },
      profile: { type: 'string' },
    },
  });
  const profile = cliModelProfile(values.profile);
  const failOn = values['fail-on'] as FailOn;
  if (!FAIL_ON.includes(failOn)) throw new Error(`Unknown --fail-on value: ${failOn}`);
  const result = await checkGeometryCsv(singleCsv(positionals, usage), profile);
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else printCheckSummary(result);
  return checkExitCode(result, failOn);
}

async function runThermalBridges(args: string[]): Promise<number> {
  const usage =
    'vulcan-community thermal-bridges <csv> [--summary|--json|--csv-section] [--validate [--with-auto]]';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      summary: { type: 'boolean' },
      'csv-section': { type: 'boolean' },
      validate: { type: 'boolean' },
      'with-auto': { type: 'boolean' },
    },
  });
  const csvPath = singleCsv(positionals, usage);

  if (values.validate) {
    if (values['csv-section']) throw new Error('--csv-section cannot be combined with --validate');
    const result = await validateThermalBridges(csvPath, values['with-auto'] === true);
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else printValidationSummary(result);
    return 0;
  }

  if (values['with-auto']) throw new Error('--with-auto requires --validate');
  const result = await autoThermalBridges(csvPath);
  if (values.json) console.log(JSON.stringify(result.proposals, null, 2));
  else if (values['csv-section']) printAutoCsvSection(result);
  else printAutoSummary(result);
  return 0;
}

const MODEL_OPTIONS = {
  json: { type: 'boolean' },
  schema: { type: 'string' },
  defaults: { type: 'string' },
  profile: { type: 'string' },
} as const;

async function runConvert(args: string[]): Promise<number> {
  const usage =
    'vulcan-community convert <csv> [--output <file>] [--schema <file>] [--defaults <file>] [--profile <p>] [--json]';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...MODEL_OPTIONS, output: { type: 'string' } },
  });
  const result = await convertCsv(singleCsv(positionals, usage), values);
  if (result.ok && values.output !== undefined) {
    writeFileSync(values.output, `${JSON.stringify(result.json, null, 2)}\n`);
  }
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (result.notice) console.error(result.notice);
    if (result.ok && values.output === undefined) console.log(JSON.stringify(result.json, null, 2));
    if (!result.ok) console.error(`Conversion failed: ${result.error}`);
    else if (!result.validation.is_valid) console.error('Schema validation failed:');
    printValidationErrors(result.validation);
  }
  return result.ok && result.validation.is_valid ? 0 : 1;
}

async function runPreflight(args: string[]): Promise<number> {
  const usage = 'vulcan-community preflight <csv|json> [--schema <file>] [--defaults <file>] [--profile <p>] [--json]';
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: MODEL_OPTIONS });
  const result = await preflightModel(singleCsv(positionals, usage), values);
  const passed = preflightPassed(result);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
    return passed ? 0 : 1;
  }
  if (result.notice) console.error(result.notice);
  if (result.conversionError !== undefined) console.error(`Conversion failed: ${result.conversionError}`);
  if (result.validation?.is_valid === false) console.error('Schema validation failed:');
  printValidationErrors(result.validation);
  for (const error of result.preflight?.errors ?? []) {
    console.error(`  [${error.code}] ${error.path}: ${error.message}`);
  }
  const name = result.profile === 'epc' ? 'EPC preflight' : 'FHS preflight';
  console.log(`${name} ${passed ? 'passed' : 'failed'}`);
  return passed ? 0 : 1;
}

async function runSizing(args: string[]): Promise<number> {
  const usage = 'vulcan-community sizing <model.json> --design-heat-loss <file> [--json]';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: 'boolean' }, 'design-heat-loss': { type: 'string' } },
  });
  const result = sizeModel(singleCsv(positionals, usage), { designHeatLoss: values['design-heat-loss'] });
  console.log(values.json ? JSON.stringify(result, null, 2) : sizingText(result).join('\n'));
  return sizingExitCode(result);
}

async function runVersion(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const wasm = modelWasmAvailable() ? await loadModelWasm() : null;
  const engines = wasm && {
    hemCoreVersion: wasm.hem_core_version(),
    fhsWrapperVersion: wasm.fhs_wrapper_version(),
  };
  console.log(values.json ? JSON.stringify(versionInfo(engines), null, 2) : versionText(engines));
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  // check keeps the old validate-geometry-csv contract: 1 = findings, 2 = could not run.
  const errorExitCode = command === 'check' ? 2 : 1;
  try {
    if (command === 'check') return await runCheck(rest);
    if (command === 'thermal-bridges') return await runThermalBridges(rest);
    if (command === 'convert') return await runConvert(rest);
    if (command === 'preflight') return await runPreflight(rest);
    if (command === 'sizing') return await runSizing(rest);
    if (command === 'version' || command === '--version' || command === '-v') return await runVersion(rest);
    if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
      console.log(HELP);
      return 0;
    }
    throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return errorExitCode;
  }
}

process.exitCode = await main(process.argv.slice(2));
