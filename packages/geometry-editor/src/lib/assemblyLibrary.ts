// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src';
import { buildAssemblyDisplayNameForExample } from './assemblyNaming';
import type { AssemblyExample, CavityRow, MaterialRow } from './assemblyTypes';
import { materialLinksOut } from './materialSwap';

interface MaterialCategoryRow {
  id: string;
  label: string;
}

export interface BundledAssemblyLibrary {
  materialsById: Map<string, MaterialRow>;
  cavityResistanceByType: Map<string, number>;
  cavityRows: CavityRow[];
  examples: AssemblyExample[];
  /** Display order and labels for material picker sections */
  materialCategories: MaterialCategoryRow[];
  /** The ids of the materials that the open model uses (`libraryOfModel`). */
  inModel?: ReadonlySet<string>;
  sourceEdition?: string;
  sourceUrl?: string;
}

/** Workspace path: not under `batch_parameters` (excluded from scenario editor). Bundled with the sample project's `input/assembly_library/` folder. */
export const ASSEMBLY_LIBRARY_DIR = 'input/assembly_library';

const MATERIALS_JSON = `${ASSEMBLY_LIBRARY_DIR}/materials.json`;
const CAVITIES_JSON = `${ASSEMBLY_LIBRARY_DIR}/cavity_resistances.json`;
const ASSEMBLIES_JSON = `${ASSEMBLY_LIBRARY_DIR}/assemblies.json`;

/** Merged materials: bundled first, then user rows override by `id`. Exported for unit tests. */
export function mergeMaterialsById(
  bundled: Map<string, MaterialRow>,
  userMaterials: MaterialRow[],
): Map<string, MaterialRow> {
  const out = new Map(bundled);
  for (const m of userMaterials) {
    if (m?.id) out.set(m.id, m);
  }
  return out;
}

/** Bundled examples first; user assemblies override entries with the same `id`. */
export function mergeAssemblyExamples(
  bundled: AssemblyExample[],
  userExamples: AssemblyExample[],
): AssemblyExample[] {
  const byId = new Map<string, AssemblyExample>();
  for (const a of bundled) {
    if (a?.id) byId.set(a.id, a);
  }
  for (const a of userExamples) {
    if (a?.id) byId.set(a.id, a);
  }
  return [...byId.values()];
}

/** The library with each build-up named after its materials. */
export function withExampleNames(library: BundledAssemblyLibrary): BundledAssemblyLibrary {
  const { examples, materialsById, cavityRows } = library;
  return { ...library, examples: examples.map((ex) => ({ ...ex, name: buildAssemblyDisplayNameForExample(ex, materialsById, cavityRows) })) };
}

/**
 * Load assembly reference data from the workspace (`input/assembly_library/`),
 * same tree as the bundled sample project. Custom materials and assemblies live in the same
 * `materials.json` and `assemblies.json` as bundled rows (unique `id` per entry).
 */
export async function loadBundledAssemblyLibrary(
  workspaceResourcePort: GeometryWorkspaceResourcePort,
): Promise<BundledAssemblyLibrary> {
  const [materialsText, cavitiesText, assembliesText] = await Promise.all([
    workspaceResourcePort.readText(MATERIALS_JSON),
    workspaceResourcePort.readText(CAVITIES_JSON),
    workspaceResourcePort.readText(ASSEMBLIES_JSON),
  ]);

  // An earlier shipped library, which a workspace keeps its copy of, has "&amp;" in some names.
  const materialsDoc = JSON.parse(materialsText.replace(/&amp;/g, '&')) as {
    materials: MaterialRow[];
    materialCategories?: MaterialCategoryRow[];
    sourceEdition?: string;
    sourceUrl?: string;
  };
  const cavitiesDoc = JSON.parse(cavitiesText) as {
    cavities: Array<CavityRow & { fixedResistance_m2K_W: number }>;
  };
  const linksOut = materialLinksOut(materialsDoc.materials);
  const assembliesDoc = linksOut(JSON.parse(assembliesText) as { assemblies: AssemblyExample[] });
  // In the open library now, and in the files: a file that Vulcan cannot write is read this way again.
  if (linksOut(materialsDoc) !== materialsDoc) void linksOutOfFiles(workspaceResourcePort, linksOut).catch(() => undefined);

  const materialsById = new Map<string, MaterialRow>();
  for (const m of linksOut(materialsDoc.materials) || []) {
    materialsById.set(m.id, m);
  }

  const cavityResistanceByType = new Map<string, number>();
  const cavityRows: CavityRow[] = [];
  for (const c of cavitiesDoc.cavities || []) {
    cavityResistanceByType.set(c.cavityType, c.fixedResistance_m2K_W);
    const shortLabel =
      typeof (c as CavityRow).shortLabel === 'string' && (c as CavityRow).shortLabel.trim()
        ? (c as CavityRow).shortLabel.trim()
        : c.cavityType.replace(/_/g, ' ');
    cavityRows.push({ ...c, shortLabel });
  }

  return withExampleNames({
    materialsById,
    cavityResistanceByType,
    cavityRows,
    examples: assembliesDoc.assemblies || [],
    materialCategories: materialsDoc.materialCategories ?? [],
    sourceEdition: materialsDoc.sourceEdition,
    sourceUrl: materialsDoc.sourceUrl,
  });
}

/** Reads a file of the library, changes it and writes it, one change after the other. A `change` that gives the same object writes nothing. */
export function changeLibraryFile(path: string, port: GeometryWorkspaceResourcePort, change: <T>(doc: T) => T): Promise<void> {
  return navigator.locks.request(path, async () => {
    const doc: unknown = JSON.parse(await port.readText(path));
    const next = change(doc);
    if (next !== doc) await port.writeText(path, `${JSON.stringify(next, null, 2)}\n`);
  });
}

/** The other files first: with the materials changed, their old ids say nothing. */
async function linksOutOfFiles(port: GeometryWorkspaceResourcePort, linksOut: <T>(value: T) => T): Promise<void> {
  for (const path of (await libraryFiles(port)).filter((file) => file !== MATERIALS_JSON)) await changeLibraryFile(path, port, linksOut);
  await changeUserMaterials((rows) => linksOut(rows).filter((m, i, all) => all.findIndex((o) => o.id === m.id) === i), port);
}

/** The JSON files of the library. */
export async function libraryFiles(port: GeometryWorkspaceResourcePort): Promise<string[]> {
  const names = (await port.list(ASSEMBLY_LIBRARY_DIR)).map((entry) => (typeof entry === 'string' ? entry : entry.name));
  return names.filter((name) => name.endsWith('.json')).map((name) => `${ASSEMBLY_LIBRARY_DIR}/${name}`);
}

const putRow = <T extends { id: string }>(rows: readonly T[], row: T): T[] =>
  (rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row]);

/** Changes the materials in `materials.json` (bundled + custom in one file). */
export const changeUserMaterials = (change: (rows: readonly MaterialRow[]) => MaterialRow[], port: GeometryWorkspaceResourcePort): Promise<void> =>
  changeLibraryFile(MATERIALS_JSON, port, (doc) => ({ ...doc, materials: change((doc as { materials?: MaterialRow[] }).materials ?? []) }));

/** Merge or replace a material row by `id`. */
export const upsertUserMaterial = (material: MaterialRow, port: GeometryWorkspaceResourcePort): Promise<void> =>
  changeUserMaterials((rows) => putRow(rows, material), port);

/** Merge or replace an assembly by `id` in `assemblies.json` (bundled + custom in one file). */
export const upsertUserAssembly = (assembly: AssemblyExample, port: GeometryWorkspaceResourcePort): Promise<void> =>
  changeLibraryFile(ASSEMBLIES_JSON, port, (doc) => ({ ...doc, assemblies: putRow((doc as { assemblies?: AssemblyExample[] }).assemblies ?? [], assembly) }));
