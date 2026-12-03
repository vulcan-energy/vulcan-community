// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';

export type LibraryManifest = Record<string, string[]>;
export type WorkspaceSnippetSource = 'library' | 'user';

export interface WorkspaceSnippetOption {
  id: string;
  file: string;
  label: string;
  source: WorkspaceSnippetSource;
}

export interface ElementPresetCatalogOption extends WorkspaceSnippetOption {
  type: string;
}

const BATCH_PARAMETERS_DIR = 'input/batch_parameters';
const MANIFEST_PATH = `${BATCH_PARAMETERS_DIR}/manifest.json`;
/** The library sync's record of what it installed (web's installSampleProjectInBrowser writes it). */
export const INSTALLED_SAMPLE_LIBRARY_MANIFEST_PATH = `${BATCH_PARAMETERS_DIR}/.paramlib_manifest.json`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeJsonFileName(fileOrId: string): string {
  const trimmed = fileOrId.trim();
  return trimmed.endsWith('.json') ? trimmed : `${trimmed}.json`;
}

function stripJsonSuffix(file: string): string {
  return file.replace(/\.json$/, '');
}

/** Plain names for shipped library files whose file name is shorthand. Other files show their name with spaces. */
const LIBRARY_LABELS: Record<string, string> = {
  a2a_heat_pump: 'Air-to-air heat pump',
  hp: 'Heat pump',
  hp_large: 'Heat pump, large',
  hp_no_wc: 'Heat pump, no weather compensation',
  hp_wc: 'Heat pump, weather compensation',
  elec_storage_heater: 'Electric storage heater',
  instant_elec_heater: 'Instant electric heater',
  hwo_heat_pump_cylinder: 'Heat pump cylinder, hot water only',
  mvhr_standard: 'MVHR, standard',
  mvhr_high_efficiency: 'MVHR, high efficiency',
  mev_standard: 'MEV, standard',
  mev_intermittent: 'MEV, intermittent',
};

function formatOptionLabel(id: string, source: WorkspaceSnippetSource): string {
  return (source === 'library' ? LIBRARY_LABELS[id] : undefined) ?? id.replace(/_/g, ' ');
}

function readEntryName(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (!isRecord(entry) || typeof entry.name !== 'string') return null;
  if (typeof entry.kind === 'string' && entry.kind !== 'file') return null;
  return entry.name;
}

/**
 * Workspace paths that hold the user's own file under a library file's name. The library sync
 * records them in its installed manifest (`own`) and does not install those library files.
 */
async function loadOwnFilePaths(resources: GeometryWorkspaceResourcePort): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await resources.readText(INSTALLED_SAMPLE_LIBRARY_MANIFEST_PATH));
    const own = isRecord(parsed) && Array.isArray(parsed.own) ? parsed.own : [];
    return new Set(own.filter((path): path is string => typeof path === 'string'));
  } catch (error) {
    // No sync record (not synced yet, or a host without the sync): no file is the user's by name.
    if (!(error instanceof Error && error.name === 'NotFoundError')) {
      console.warn('[parameterLibraryCatalog] Could not read the library sync record; files the sync kept as yours show as library files.', error);
    }
    return new Set();
  }
}

/** The library files by category: shipped files, less those whose path holds the user's own file. */
export async function loadLibraryManifest(
  resources: GeometryWorkspaceResourcePort,
): Promise<LibraryManifest> {
  try {
    const [content, own] = await Promise.all([resources.readText(MANIFEST_PATH), loadOwnFilePaths(resources)]);
    const parsed = JSON.parse(content);
    if (!isRecord(parsed)) return {};
    const manifest: LibraryManifest = {};
    for (const [category, files] of Object.entries(parsed)) {
      if (!Array.isArray(files)) continue;
      manifest[category] = files.filter((file): file is string =>
        typeof file === 'string' && !own.has(`${BATCH_PARAMETERS_DIR}/${category}/${file}`));
    }
    return manifest;
  } catch {
    return {};
  }
}

export function manifestIncludesSnippet(
  manifest: LibraryManifest,
  category: string,
  fileOrId: string,
): boolean {
  const fileName = normalizeJsonFileName(fileOrId);
  return !!manifest[category]?.includes(fileName);
}

/**
 * Whether a new file named `fileOrId` would take a library preset's name. Letter case is ignored,
 * because macOS and Windows write `Gas_Boiler.json` over `gas_boiler.json`. Use this for a name the
 * user chooses; `manifestIncludesSnippet` (exact) says whether a file that exists is a library file.
 */
export function libraryPresetNameTaken(
  manifest: LibraryManifest,
  category: string,
  fileOrId: string,
): boolean {
  const fileName = normalizeJsonFileName(fileOrId).toLowerCase();
  return !!manifest[category]?.some((file) => file.toLowerCase() === fileName);
}

/**
 * The one file name (without `.json`) of a preset name, for element, fabric and system presets.
 * Accents go (NFKD), letters and digits in any script stay, anything else is one `_`. Null when the
 * name has no letter or digit. Two names with one file name are one preset: a save refuses the
 * second with `presetSameFileMessage`.
 */
export function presetFileStem(name: string): string | null {
  const stem = name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
  return stem || null;
}

/** The name stated in a preset file (an element preset's `label`, a fabric preset's `name`); null when it states none or cannot be read. */
export async function readPresetLabel(resources: GeometryWorkspaceResourcePort, path: string): Promise<string | null> {
  try {
    const data = JSON.parse(await resources.readText(path));
    const name = isRecord(data) ? (data.label ?? data.name) : undefined;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

/** The message for a preset name with no letter or digit. */
export const presetNameNoLettersMessage = 'Use letters or numbers in the preset name.';

/** The message for a new preset name whose file another preset, with another name, already uses. */
export const presetSameFileMessage = (name: string, other: string) =>
  `"${name}" is too close to the name of the preset "${other}". Choose another name.`;

/** Whether two preset names are one name: letter case and outer spaces aside, as file systems compare them. */
export const samePresetName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The problem line of a preset file Vulcan could not read (a cloud-only file, say). */
export const presetFileNotReadMessage = (file: string) =>
  `Left out, could not read ${file}. Make the file available on this computer, then open the list again.`;

/** The plain reason for each file error the browser names (File System Access API), for a preset action's notice. */
const FILE_ERROR_REASONS: Readonly<Record<string, string>> = {
  NotAllowedError: 'Vulcan has no permission to use your workspace folder. Open the folder again',
  NotFoundError: 'it is not in your workspace folder',
  NotReadableError: 'it is not on this computer. Make it available on this computer, then try again',
  NoModificationAllowedError: 'another program or tab is using it',
  QuotaExceededError: 'the disk is full',
};

/**
 * Why a preset file action failed: a file that is not JSON, a file error the browser names, else
 * `otherwise` (the caller's plain words for the action: "Vulcan could not save the file"), with the
 * error in the console.
 */
export const presetFailureReason = (error: unknown, otherwise = 'Vulcan could not use it'): string => {
  if (error instanceof SyntaxError) return 'its file is not a preset file';
  const name = error instanceof Error || (error && typeof error === 'object') ? (error as { name?: unknown }).name : undefined;
  if (typeof name === 'string' && FILE_ERROR_REASONS[name]) return FILE_ERROR_REASONS[name];
  // Any other error: the plain reason here, the error itself in the console.
  console.error('[Presets]', error);
  return otherwise;
};

/** The message for a name the user chose that is a library preset's (library presets are read-only). */
export const libraryPresetNameMessage = (name: string) => `"${name}" is a library preset. Choose another name.`;

/** The message for a new preset name whose file exists already. */
export const presetNameExistsMessage = (name: string) => `A preset named "${name}" already exists. Choose another name.`;

export async function isLibrarySnippet(
  resources: GeometryWorkspaceResourcePort,
  category: string,
  id: string,
): Promise<boolean> {
  const manifest = await loadLibraryManifest(resources);
  return manifestIncludesSnippet(manifest, category, id);
}

/** `libraryPresetNameTaken` with the workspace's manifest. */
export async function isLibraryPresetName(
  resources: GeometryWorkspaceResourcePort,
  category: string,
  id: string,
): Promise<boolean> {
  return libraryPresetNameTaken(await loadLibraryManifest(resources), category, id);
}

async function listCategoryJsonFileNames(
  resources: GeometryWorkspaceResourcePort,
  category: string,
): Promise<string[]> {
  try {
    const entries = await resources.list(`${BATCH_PARAMETERS_DIR}/${category}`, { withKind: true });
    if (!Array.isArray(entries)) return [];
    return entries
      .map(readEntryName)
      .filter((name): name is string => !!name && name.endsWith('.json'));
  } catch {
    return [];
  }
}

export async function listCategoryJsonOptions(
  resources: GeometryWorkspaceResourcePort,
  category: string,
): Promise<WorkspaceSnippetOption[]> {
  const [manifest, fileNames] = await Promise.all([
    loadLibraryManifest(resources),
    listCategoryJsonFileNames(resources, category),
  ]);
  const manifestFiles = manifest[category] ?? [];
  const manifestOrder = new Map(manifestFiles.map((file, index) => [file, index]));

  return fileNames
    .map((file) => {
      const id = stripJsonSuffix(file);
      const source: WorkspaceSnippetSource = manifestOrder.has(file) ? 'library' : 'user';
      return {
        id,
        file,
        label: formatOptionLabel(id, source),
        source,
      };
    })
    .sort((a, b) => {
      const aManifestIndex = manifestOrder.get(a.file);
      const bManifestIndex = manifestOrder.get(b.file);
      if (aManifestIndex !== undefined && bManifestIndex !== undefined) {
        return aManifestIndex - bManifestIndex;
      }
      if (aManifestIndex !== undefined) return -1;
      if (bManifestIndex !== undefined) return 1;
      return a.label.localeCompare(b.label);
    });
}

/** The element presets of one element type, and each preset file Vulcan left out, with the reason. */
export interface ElementPresetCatalog {
  options: ElementPresetCatalogOption[];
  problems: string[];
}

export async function listElementPresetOptions(
  resources: GeometryWorkspaceResourcePort,
  elementType: string,
): Promise<ElementPresetCatalog> {
  const candidates = await listCategoryJsonOptions(resources, 'element_presets');
  const read = await Promise.all(candidates.map(async (candidate): Promise<ElementPresetCatalogOption | { problem: string } | null> => {
    let content: string;
    try {
      content = await resources.readText(`${BATCH_PARAMETERS_DIR}/element_presets/${candidate.file}`);
    } catch (error) {
      // A cloud-only file, for example, that does not download: say so, never drop it unseen.
      console.warn(`[ElementPresets] Could not read ${candidate.file}`, error);
      return { problem: presetFileNotReadMessage(candidate.file) };
    }
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { problem: `Left out, ${candidate.file} is not a valid preset file.` };
    }
    // A preset of another element type belongs to another list.
    if (!isRecord(data) || data.type !== elementType) return null;
    return {
      ...candidate,
      label: typeof data.label === 'string' && data.label.trim() ? data.label : candidate.label,
      type: elementType,
    };
  }));
  return {
    options: read.filter((item): item is ElementPresetCatalogOption => item !== null && !('problem' in item)),
    problems: read.flatMap((item) => (item && 'problem' in item ? [item.problem] : [])),
  };
}
