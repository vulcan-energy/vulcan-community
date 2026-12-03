#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: CC-BY-4.0

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseCargoLockPackages,
  renderCargoSbom,
} from './generate-cargo-sbom.mjs';

// Licensing record for this repository: every first-party source file carries its own
// SPDX header (AGPL-3.0-only unless a path below says otherwise); PATH_RIGHTS.md records
// the header-less data and prose. Vendored code keeps its upstream licence and no Vulcan header.
const packDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = packDir;
const releaseMode = process.argv.includes('--release');
const failures = [];

const SOURCE_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.mjs',
  '.py',
  '.rs',
  '.scss',
  '.sh',
  '.toml',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
]);
const EXPECTED_COPYRIGHT =
  'SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors';

// First-party paths that are not AGPL-3.0-only. Their headers must say so.
const NON_AGPL_SOURCE = [
  ['crates/vulcan-csv-codec/', 'Apache-2.0'],
  ['scripts/validate-licensing.mjs', 'CC-BY-4.0'],
];
// Files that cannot or do not carry an SPDX header, by name. Anything else without a
// header fails: the header (or an entry here) is the opt-in to publication. An entry
// ending in / covers a folder; one starting with **/ covers that file name anywhere.
const HEADERLESS = [
  ['LICENSES/', 'the licence named by each text'],
  ['LICENSE', 'AGPL-3.0-only'],
  ['**/package.json', 'AGPL-3.0-only'],
  ['**/tsconfig.json', 'AGPL-3.0-only'],
  ['tsconfig.phase1a.json', 'AGPL-3.0-only'],
  ['**/.gitignore', 'AGPL-3.0-only'],
  ['.gitmodules', 'AGPL-3.0-only'],
  ['quality-baseline.json', 'AGPL-3.0-only'],
  ['data/defaults/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/template_classes.json', 'AGPL-3.0-only'],
  ['apps/cli/src/__tests__/fixtures/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/fixtures/desnz_demo_inputs/PROVENANCE.md', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/fixtures/desnz_demo_inputs/', 'MIT'],
  ['crates/vulcan-model-transform/tests/fixtures/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-wasm/tests/fixtures/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/roofs/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/conservatory_footprints/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/drawn_bearings.json', 'AGPL-3.0-only'],
  ['apps/geometry-editor/src/assets/ifc/ifcopenshell-0.8.3+34a1bc6-cp313-cp313-emscripten_4_0_9_wasm32.whl.NOTICE.md', 'AGPL-3.0-only'],
  ...['ADDITIONAL_TERMS.md', 'AGENTS.md', 'ATTRIBUTION.md', 'CHANGELOG.md', 'CITATION.cff', 'CLA-ENTITY.md',
    'CLA-INDIVIDUAL.md', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'NOTICE', 'PATH_RIGHTS.md', 'README.md',
    'SBOM.cdx.json', 'SECURITY.md', 'TRADEMARKS.md', 'vulcan-origin.json', '.github/', 'docs/',
    'data/assembly_library/', 'packages/geometry-editor/src/geometry/thermalBridge/__fixtures__/',
    ...['example_semi_detached', 'two_storey_sheltered_north', 'two_storey_sheltered_west', 'two_storey_storey_height_door']
      .map((name) => `packages/geometry-editor/src/geometry/__fixtures__/${name}.csv`),
  ].map((path) => [path, 'CC-BY-4.0']),
  ['deployment/', 'Apache-2.0'],
  ['data/schemas/', 'MIT'],
  ['data/hem_database/', 'MIT'],
  ['data/junction_psi_defaults/', 'OGL-UK-3.0'],
];
const isNamedHeaderless = (candidatePath) => HEADERLESS.some(([entry]) =>
  entry.endsWith('/') ? candidatePath.startsWith(entry)
    : entry.startsWith('**/') ? candidatePath.split('/').at(-1) === entry.slice(3)
      : candidatePath === entry);

const expectedLicence = (candidatePath) =>
  NON_AGPL_SOURCE.find(([prefix]) => candidatePath.startsWith(prefix))?.[1] ?? 'AGPL-3.0-only';

function isHeaderExcludedPath(candidatePath) {
  return (
    candidatePath === 'Cargo.lock'
    || candidatePath === 'package-lock.json'
    || candidatePath === 'hem_engine_upstream'
    || candidatePath === 'hem_fhs_upstream'
    || candidatePath.startsWith('third_party/')
    || candidatePath.startsWith('apps/geometry-editor/src/generated/')
    || (
      candidatePath.startsWith('apps/geometry-editor/src/assets/ifc/')
      && candidatePath !== 'apps/geometry-editor/src/assets/ifc/ifc_parser.py'
    )
  );
}

function trackedPaths() {
  try {
    return execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      },
    )
      .split('\0')
      .filter(Boolean);
  } catch (error) {
    failures.push(`could not enumerate repository paths: ${error.message}`);
    return [];
  }
}

function verifySpdxHeaders() {
  const counts = new Map();
  const vendored = new Set();
  for (const candidatePath of trackedPaths()) {
    const absolutePath = join(repositoryRoot, candidatePath);
    if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) continue;
    if (isHeaderExcludedPath(candidatePath)) {
      if (readFileSync(absolutePath, 'utf8').includes(EXPECTED_COPYRIGHT)) {
        failures.push(`protected upstream or third-party path has a Vulcan header: ${candidatePath}`);
      }
      const component = candidatePath.match(/^third_party\/([^/]+)\//)?.[1];
      if (component && component !== 'ifc') vendored.add(component);
      continue;
    }
    const content = readFileSync(absolutePath, 'utf8');
    if (!SOURCE_EXTENSIONS.has(extname(candidatePath))) {
      if (!content.includes('SPDX-License-Identifier:') && !isNamedHeaderless(candidatePath)) {
        failures.push(`${candidatePath} has no SPDX header; add one, or name it in HEADERLESS with its licence`);
      }
      continue;
    }
    const license = expectedLicence(candidatePath);
    if (!content.includes(EXPECTED_COPYRIGHT)) {
      failures.push(`${candidatePath} is missing the required SPDX copyright line`);
    }
    if (!content.includes(`SPDX-License-Identifier: ${license}`)) {
      failures.push(`${candidatePath} is missing SPDX-License-Identifier: ${license}`);
    }
    counts.set(license, (counts.get(license) ?? 0) + 1);
  }
  // Vendored code keeps its upstream licence text beside it (third_party/ifc is an inventory).
  for (const component of vendored) {
    if (!existsSync(join(repositoryRoot, 'third_party', component, 'LICENSE'))) {
      failures.push(`third_party/${component}/ has no LICENSE`);
    }
  }
  return { counts };
}

// Licences a shipped npm dependency may carry. Dev tooling is not shipped.
const SHIPPED_NPM_LICENCES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense']);

// Every dependency is pinned to an exact version (or this workspace); a shipped one has
// an approved licence in package-lock.json; no package runs an install hook on a user's machine.
function verifyNpmDependencies() {
  const lock = JSON.parse(read('package-lock.json') || '{}');
  for (const manifestPath of trackedPaths().filter((path) => path.endsWith('package.json') && !path.startsWith('hem_'))) {
    const manifest = JSON.parse(read(manifestPath));
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      if (manifest.scripts?.[hook]) failures.push(`${manifestPath} has an install hook: ${hook}`);
    }
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [name, version] of Object.entries(manifest[field] ?? {})) {
        if (!/^(?:\d+\.\d+\.\d+(?:-[\w.]+)?|workspace:[*^~])$/.test(version)) {
          failures.push(`${manifestPath} ${field} ${name} must be an exact version, not ${version}`);
        }
        if (field === 'devDependencies' || name.startsWith('@vulcan-community/')) continue;
        const license = lock.packages?.[`node_modules/${name}`]?.license;
        if (!SHIPPED_NPM_LICENCES.has(license)) {
          failures.push(`${manifestPath} ships ${name} under ${license ?? 'no recorded licence'}; approve it here or remove it`);
        }
      }
    }
  }
}

const requiredFiles = [
  'README.md',
  'ADDITIONAL_TERMS.md',
  'ATTRIBUTION.md',
  'NOTICE',
  'TRADEMARKS.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'AGENTS.md',
  'CLA-INDIVIDUAL.md',
  'CLA-ENTITY.md',
  'PATH_RIGHTS.md',
  'LICENSE',
  'LICENSES/Apache-2.0.txt',
  'LICENSES/CC-BY-4.0.txt',
  'LICENSES/OGL-UK-3.0.txt',
  'vulcan-origin.json',
  'CITATION.cff',
];

function read(relativePath) {
  const absolutePath = join(packDir, relativePath);
  if (!existsSync(absolutePath)) {
    failures.push(`missing required file: ${relativePath}`);
    return '';
  }
  return readFileSync(absolutePath, 'utf8');
}

function requireText(relativePath, expected) {
  const content = read(relativePath);
  if (!content.includes(expected)) {
    failures.push(`${relativePath} is missing required text: ${expected}`);
  }
}

function collectSbomComponents(components, identities) {
  for (const component of components ?? []) {
    if (component?.name && component?.version) {
      identities.add(`${component.name}@${component.version}`);
    }
    collectSbomComponents(component?.components, identities);
  }
}

// SBOM.cdx.json must cover every non-local locked Rust package and be generated
// deterministically from Cargo.lock.
function verifyReleaseSbom() {
  const config = { path: 'SBOM.cdx.json', cargo_lock: 'Cargo.lock' };
  const sbomPath = join(packDir, config.path);
  if (!existsSync(sbomPath)) {
    failures.push(`missing required deterministic Cargo SBOM: ${config.path}`);
    return;
  }

  const sbomSource = readFileSync(sbomPath, 'utf8');
  let sbom;
  try {
    sbom = JSON.parse(sbomSource);
  } catch (error) {
    failures.push(`${config.path} is invalid JSON: ${error.message}`);
    return;
  }
  if (
    sbom.bomFormat !== 'CycloneDX'
    || sbom.specVersion !== '1.6'
    || !Array.isArray(sbom.components)
  ) {
    failures.push(`${config.path} is not a CycloneDX 1.6 JSON component inventory`);
    return;
  }

  const cargoLockPath = join(packDir, config.cargo_lock);
  if (!existsSync(cargoLockPath)) return;
  const cargoLock = readFileSync(cargoLockPath, 'utf8');
  let lockedPackages;
  let expectedSbom;
  try {
    lockedPackages = parseCargoLockPackages(cargoLock);
    expectedSbom = renderCargoSbom(cargoLock);
  } catch (error) {
    failures.push(`could not derive ${config.path} from Cargo.lock: ${error.message}`);
    return;
  }
  const sbomIdentities = new Set();
  collectSbomComponents(sbom.components, sbomIdentities);
  const missing = lockedPackages
    .filter(({ name, version }) => !sbomIdentities.has(`${name}@${version}`))
    .map(({ name, version }) => `${name}@${version}`);
  if (missing.length > 0) {
    const preview = missing.slice(0, 20).join(', ');
    const suffix = missing.length > 20 ? `, and ${missing.length - 20} more` : '';
    failures.push(
      `${config.path} misses ${missing.length} non-local Cargo.lock package(s): ${preview}${suffix}`,
    );
  }
  if (sbomSource !== expectedSbom) {
    failures.push(`${config.path} is stale or was not generated deterministically from Cargo.lock`);
  }
}

for (const relativePath of requiredFiles) {
  read(relativePath);
}

let origin;

try {
  origin = JSON.parse(read('vulcan-origin.json'));
} catch (error) {
  failures.push(`vulcan-origin.json is invalid JSON: ${error.message}`);
}

verifyReleaseSbom();
verifyNpmDependencies();
const spdxSummary = verifySpdxHeaders();

if (origin) {
  for (const key of ['component', 'original_developer', 'homepage', 'license', 'source']) {
    if (!origin[key]) failures.push(`vulcan-origin.json is missing ${key}`);
  }
  if (origin.original_developer !== 'Home Energy Foundry Limited') {
    failures.push('vulcan-origin.json has the wrong original developer');
  }
  if (
    origin.source?.repository
    !== 'https://github.com/vulcan-energy/vulcan-community'
  ) {
    failures.push('vulcan-origin.json has the wrong source repository');
  }
  const thirdPartyLicences = new Map(
    (origin.third_party ?? []).map((entry) => [entry.component, entry.license]),
  );
  if (thirdPartyLicences.get('Home Energy Model engine') !== 'MIT') {
    failures.push('vulcan-origin.json must record the HEM engine as MIT');
  }
  if (
    thirdPartyLicences.get('Home Energy Model Future Homes Standard wrapper') !== 'MIT'
  ) {
    failures.push('vulcan-origin.json must record the FHS wrapper as MIT');
  }
  const thirdPartyByName = new Map(
    (origin.third_party ?? []).map((entry) => [entry.component, entry]),
  );
  if (
    thirdPartyByName.get('Home Energy Model engine')?.revision
    !== '62d3df705690f33b3fc3e905c9971d4f3743bf2e'
  ) {
    failures.push('vulcan-origin.json has the wrong HEM revision');
  }
  if (
    thirdPartyByName.get('Home Energy Model Future Homes Standard wrapper')?.revision
    !== 'c5ba2673fbd886cfe4fb528f61b376bdf406ebbd'
  ) {
    failures.push('vulcan-origin.json has the wrong FHS revision');
  }
  if (
    thirdPartyLicences.get('HEM guidance Building Fabric Table 3.7 default psi values') !==
    'OGL-UK-3.0'
  ) {
    failures.push('vulcan-origin.json must record HEM guidance Table 3.7 as OGL-UK-3.0');
  }
}

requireText('ADDITIONAL_TERMS.md', 'sections 7(b),');
requireText('ADDITIONAL_TERMS.md', '7(c) and 7(e)');
requireText('ADDITIONAL_TERMS.md', 'do not require a logo');
requireText('ADDITIONAL_TERMS.md', 'Powered by Vulcan');
requireText('ATTRIBUTION.md', 'originally developed by');
requireText('ATTRIBUTION.md', 'Home Energy Foundry Limited');
requireText('ATTRIBUTION.md', 'not necessarily affiliated with or endorsed by');
requireText('TRADEMARKS.md', 'compatible with Vulcan');
requireText(
  'PATH_RIGHTS.md',
  'data/junction_psi_defaults/table_3_7_default_psi.csv',
);
requireText('PATH_RIGHTS.md', 'apps/geometry-editor/src/assets/ifc/ifc_parser.py');
requireText(
  'PATH_RIGHTS.md',
  'ifcopenshell-0.8.3+34a1bc6-cp313-cp313-emscripten_4_0_9_wasm32.whl',
);
const pathRights = read('PATH_RIGHTS.md');
if (/hem_fhs_upstream[^\n]*Blocked/i.test(pathRights)) {
  failures.push('PATH_RIGHTS.md still marks FHS upstream as blocked');
}
requireText(
  'third_party/ifc/dependencies.json',
  '34a1bc6f04c6dfc66915ca5345bfdf78e23447c6',
);
requireText(
  'third_party/jsonschema-0.46.5-offline/VULCAN_PROVENANCE.md',
  '6a5fe5206f06e589caf25e79fc05ccdf91fca745685fe9fe1a13bbdfb479a631',
);
requireText(
  'third_party/jsonschema-0.46.5-offline/VULCAN_PROVENANCE.md',
  '77457694b36546bd9b79662d92a64b531d88bb7f',
);
requireText('NOTICE', 'Open Government Licence\nv3.0');
requireText(
  'third_party/ifc/dependencies.json',
  'ed567eb8d2b41fb0e325927c44466b866ef56a34',
);
requireText(
  'AGENTS.md',
  'Licensing and attribution files must not be removed, summarised, rewritten or',
);
requireText('AGENTS.md', 'must preserve the Vulcan');
requireText('AGENTS.md', 'origin notice described in `ATTRIBUTION.md`');

for (const cla of ['CLA-INDIVIDUAL.md', 'CLA-ENTITY.md']) {
  requireText(cla, 'Harmony Option Five');
  requireText(cla, 'commercial or proprietary licences');
  requireText(cla, 'also to license the Contribution under the');
  requireText(cla, 'England and Wales');
  requireText(cla, 'contributor agreements developed by Project Harmony');
}

if (releaseMode) {
  const releaseFiles = [
    'LICENSE',
    'LICENSES/Apache-2.0.txt',
    'LICENSES/CC-BY-4.0.txt',
    'LICENSES/OGL-UK-3.0.txt',
    'CITATION.cff',
  ];
  for (const relativePath of releaseFiles) {
    if (!existsSync(join(packDir, relativePath))) {
      failures.push(`release mode missing: ${relativePath}`);
    }
  }

  const releasePlaceholderFiles = [
    'ATTRIBUTION.md',
    'NOTICE',
    'vulcan-origin.json',
    'CITATION.cff',
  ];
  for (const relativePath of releasePlaceholderFiles) {
    const absolutePath = join(packDir, relativePath);
    if (
      existsSync(absolutePath) &&
      readFileSync(absolutePath, 'utf8').includes('TO_BE_SET_BEFORE_RELEASE')
    ) {
      failures.push(`release placeholder remains in ${relativePath}`);
    }
  }
  if (!/^[0-9a-f]{40}$/.test(origin?.source?.revision ?? '')) {
    failures.push('release mode requires an exact 40-character source revision');
  }
  if (!/^https:\/\//.test(origin?.source?.archive ?? '')) {
    failures.push('release mode requires an exact source archive URL');
  }
  const citation = read('CITATION.cff');
  if (!/^commit: [0-9a-f]{40}$/m.test(citation)) {
    failures.push('release mode requires an exact CITATION.cff commit');
  }
  if (!/^version: \S+$/m.test(citation)) {
    failures.push('release mode requires a CITATION.cff version');
  }
}

const uniqueFailures = [...new Set(failures)];

if (uniqueFailures.length > 0) {
  console.error(`Vulcan Community licensing validation failed (${uniqueFailures.length}):`);
  for (const failure of uniqueFailures) console.error(`- ${failure}`);
  process.exit(1);
}

const counts = [...spdxSummary.counts.entries()]
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([license, count]) => `${license}=${count}`)
  .join(', ');
console.log(`SPDX source headers verified: ${counts}.`);

console.log(
  releaseMode
    ? 'Vulcan Community release licensing validation passed.'
    : 'Vulcan Community licensing validation passed.',
);
