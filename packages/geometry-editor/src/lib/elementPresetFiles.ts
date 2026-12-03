// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import {
  isLibraryPresetName,
  libraryPresetNameMessage,
  listCategoryJsonOptions,
  presetFailureReason,
  presetFileNotReadMessage,
  presetFileStem,
  presetNameExistsMessage,
  presetNameNoLettersMessage,
  presetSameFileMessage,
  readPresetLabel,
  samePresetName,
} from '../geometry/parameterLibraryCatalog';
import { PRESET_FIELDS, presetFileKind, presetValues, type PresetKind } from './elementPresetFields';
import type { FabricPreset, FabricRow } from './fabricPreset';
import { amendUndoToast, showNotice, type UndoToastPlace } from './undoToast';
import { rowPresets, type PresetBase, type PresetEntry } from './modelPresets';

/**
 * The files of the dwelling's presets, in the user's presets folder: one element preset file each
 * (`{type, label, ...fields, extra_json}`, the form the Draw toolbar reads). Save as preset…,
 * + Add preset and ↻ Update write the model and the file; an edit of a preset that has a file
 * rewrites it. A file that fails to write leaves the model's change, and the toast says which file
 * and why, with Try again.
 */

export const ELEMENT_PRESETS_DIR = 'input/batch_parameters/element_presets';
const pathOf = (file: string) => `${ELEMENT_PRESETS_DIR}/${file}`;

/** The element type of each construction type's elements (a wall, roof and door are opaque). */
export const TYPE_OF_ROW: Readonly<Record<FabricRow, string>> = {
  wall: 'BuildingElementOpaque',
  roof: 'BuildingElementOpaque',
  door: 'BuildingElementOpaque',
  window: 'BuildingElementTransparent',
  ground_floor: 'BuildingElementGround',
  party_wall: 'BuildingElementPartyWall',
  adjacent_wall: 'BuildingElementAdjacentUnconditionedSpace_Simple',
  internal_wall: 'BuildingElementAdjacentConditionedSpace',
};

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';

/** A preset's file: its kind's fields where an element stores them, its name, and the flags that say its kind. */
export function presetFileFromEntry(entry: PresetEntry): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  for (const field of PRESET_FIELDS[entry.row as PresetKind]) {
    const value = field.follow ? entry.values[field.key] : entry.copied?.[field.key];
    if (!stated(value)) continue;
    (field.at === 'column' ? fields : extra)[field.key] = value;
  }
  return {
    type: TYPE_OF_ROW[entry.row], label: entry.name, source: 'user',
    ...(entry.row === 'door' ? { is_external_door: true } : {}),
    ...(entry.row === 'roof' ? { is_unheated_pitched_roof: false } : {}),
    ...fields,
    ...(Object.keys(extra).length ? { extra_json: extra } : {}),
  };
}

/** A preset from a preset file: the values its kind follows, and those copied once. */
export function entryFromFile(file: Record<string, unknown>): Omit<PresetEntry, 'id' | 'name'> | null {
  const kind = presetFileKind(file);
  if (!kind || kind === 'pv') return null;
  const { fields, extra } = presetValues(kind, file);
  const values: Record<string, unknown> = {};
  const copied: Record<string, unknown> = {};
  for (const field of PRESET_FIELDS[kind]) {
    const value = field.at === 'column' ? fields[field.key] : extra[field.key];
    if (!stated(value) || field.key === 'vulcan_assembly_v1') continue;
    (field.follow ? values : copied)[field.key] = value;
  }
  return { row: kind as FabricRow, values, ...(Object.keys(copied).length ? { copied } : {}) };
}

/** A preset file in the presets folder, read. */
export type PresetFile = Readonly<{ file: string; label: string; source: 'library' | 'user'; entry: Omit<PresetEntry, 'id' | 'name'> }>;

/** The preset files of walls, roofs, doors and windows (not PV), and a line for each file left out. */
export async function loadPresetFiles(port: GeometryWorkspaceResourcePort): Promise<{ files: PresetFile[]; problems: string[] }> {
  const options = await listCategoryJsonOptions(port, 'element_presets');
  const read = await Promise.all(options.map(async (option): Promise<PresetFile | { problem: string } | null> => {
    let text: string;
    try {
      text = await port.readText(pathOf(option.file));
    } catch {
      return { problem: presetFileNotReadMessage(option.file) };
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { problem: `${option.file} cannot be opened, so it is not listed.` };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { problem: `${option.file} cannot be opened, so it is not listed.` };
    const record = data as Record<string, unknown>;
    const entry = entryFromFile(record);
    if (!entry) return null;
    const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : option.label;
    return { file: option.file, label, source: option.source, entry };
  }));
  return {
    files: read.filter((item): item is PresetFile => !!item && !('problem' in item)),
    problems: read.flatMap((item) => (item && 'problem' in item ? [item.problem] : [])),
  };
}

/**
 * Why a preset of `row` cannot take `name` (null when it can): the dwelling has a preset of the
 * type with that name, the name has no letter or digit, it is a library preset's, or its file is
 * another preset's. `own`: the preset being renamed, which keeps its own name and file.
 */
export async function presetNameProblem(
  port: GeometryWorkspaceResourcePort | null,
  name: string,
  row: FabricRow,
  preset: FabricPreset | null,
  base: PresetBase,
  own?: PresetEntry,
): Promise<string | null> {
  const trimmed = name.trim();
  if (!trimmed) return 'Give the preset a name.';
  if (rowPresets(preset, row, base).some((entry) => entry !== own && entry.id !== own?.id && samePresetName(entry.name, trimmed))) {
    return presetNameExistsMessage(trimmed);
  }
  const stem = presetFileStem(trimmed);
  if (!stem) return presetNameNoLettersMessage;
  if (!port || port.availability !== 'available') return null;
  if (await isLibraryPresetName(port, 'element_presets', stem)) return libraryPresetNameMessage(trimmed);
  const file = `${stem}.json`;
  if (file !== own?.file && await port.exists(pathOf(file))) {
    const other = await readPresetLabel(port, pathOf(file));
    return other === null || samePresetName(other, trimmed) ? presetNameExistsMessage(trimmed) : presetSameFileMessage(trimmed, other);
  }
  return null;
}

/** The file a preset named `name` is saved in. */
export const presetFileName = (name: string): string => `${presetFileStem(name) ?? 'preset'}.json`;

/** "Saved as plot_7_wall.json in your presets folder." */
export const savedInFolder = (file: string) => `Saved as ${file} in your presets folder.`;

/**
 * Writes the preset's file after the model took the change (`toastId`, its toast), and says so in
 * the toast: the file's name, or, in red, which file failed and why, with Try again. The toast's
 * Undo puts the file back as it was (`undo`, returned). `oldFile`: the file a rename leaves, removed.
 */
export async function writePresetFile(
  port: GeometryWorkspaceResourcePort,
  entry: PresetEntry,
  toast: { id: number | null; message: string; at: UndoToastPlace },
  oldFile?: string,
): Promise<{ undo: () => Promise<void> } | null> {
  const file = entry.file!;
  const path = pathOf(file);
  const before = await port.readText(path).catch(() => null);
  const oldText = oldFile && oldFile !== file ? await port.readText(pathOf(oldFile)).catch(() => null) : null;
  const attempt = async (): Promise<boolean> => {
    try {
      await port.ensureDirectory(ELEMENT_PRESETS_DIR);
      await port.writeText(path, `${JSON.stringify(presetFileFromEntry(entry), null, 2)}\n`);
      if (oldText !== null) await port.removeFile(pathOf(oldFile!)).catch(() => undefined);
      return true;
    } catch (error: unknown) {
      const failed = `${toast.message} ${file} was not saved: ${presetFailureReason(error)}.`;
      const retry = { label: 'Try again', run: () => void attempt().then((ok) => { if (ok) showNotice(savedInFolder(file), { at: toast.at }); }) };
      if (toast.id === null || !amendUndoToast(toast.id, { message: failed, error: true, actions: [retry] })) {
        showNotice(`${file} was not saved: ${presetFailureReason(error)}.`, { at: toast.at, error: true, actions: [retry] });
      }
      return false;
    }
  };
  if (!await attempt()) return null;
  if (toast.id !== null) amendUndoToast(toast.id, { message: `${toast.message} ${savedInFolder(file)}` });
  return {
    undo: async () => {
      if (before === null) await port.removeFile(path).catch(() => undefined);
      else await port.writeText(path, before).catch(() => undefined);
      if (oldText !== null) await port.writeText(pathOf(oldFile!), oldText).catch(() => undefined);
    },
  };
}

/** True when the file's values are not the preset's (someone changed the file): "Update from file". */
export function fileDiffers(entry: PresetEntry, file: PresetFile): boolean {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, inner) => (inner && typeof inner === 'object' && !Array.isArray(inner)
    ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, (inner as Record<string, unknown>)[key]])) : inner));
  return canonical(entry.values) !== canonical(file.entry.values) || canonical(entry.copied ?? {}) !== canonical(file.entry.copied ?? {});
}
