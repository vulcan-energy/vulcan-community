// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The files the sample library ships, by the name people know them by (Global Settings, Fabric). */
export const BUILT_IN_FABRIC_FILES: Readonly<Record<string, string>> = {
  "input/defaults/defaults_template.json": "Standard template",
  "input/defaults/defaults_template_epc.json": "EPC template",
  "input/defaults/defaults_partyL2021.json": "Part L 2021",
  "input/defaults/defaults_targetHEMCaseStudy.json": "HEM case study",
};

const CONTENT_HASH_DEFAULTS_PATH = /^input\/defaults\/([0-9a-f]{64})\.json$/;

/** The short hash of a model's own copy of its defaults file (`input/defaults/<sha256>.json`), else undefined. */
export function contentHashDefaultsShortHash(path: string): string | undefined {
  return CONTENT_HASH_DEFAULTS_PATH.exec(path)?.[1]?.slice(0, 8);
}

/** A defaults file as words, never its path or content hash: "my_spec.json" -> "My spec". */
export function defaultsFileLabel(path: string): string {
  if (BUILT_IN_FABRIC_FILES[path]) return BUILT_IN_FABRIC_FILES[path];
  if (contentHashDefaultsShortHash(path)) return "This model's defaults";
  const words = (path.split("/").pop() ?? path).replace(/\.json$/, "").replace(/_/g, " ").replace(/\bepc\b/gi, "EPC");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/*
 * What a run says about the model's defaults file: what is wrong and the control that fixes it, never a file path
 * or a version code. Global Settings, Fabric offers "Use the <template>" when the model's file is not the one its
 * HEM version runs.
 */
const templateButton = (standardPath: string) => `In Global Settings, Fabric, click Use the ${BUILT_IN_FABRIC_FILES[standardPath] ?? 'template'}.`;
export const defaultsFileNotTargets = (standardPath: string) => `The defaults file is not the one this HEM version runs. ${templateButton(standardPath)}`;
export const DEFAULTS_FILE_OLD_COPY = 'The defaults file is an old copy. In Workspace (profile menu), click Restore Sample Library.';
/** A file the sample library ships comes back with Restore Sample Library; any other file is replaced by the template. */
const restoreOrReplace = (path: string) => (BUILT_IN_FABRIC_FILES[path]
  ? 'In Workspace (profile menu), click Restore Sample Library.'
  : 'In Global Settings, Fabric, use the template this HEM version runs.');
export const defaultsFileMissing = (path: string) => `The defaults file is missing. ${restoreOrReplace(path)}`;
export const defaultsFileDamaged = (path: string) => `The defaults file is damaged. ${restoreOrReplace(path)}`;
export const DEFAULTS_FILE_UNREADABLE = 'Vulcan cannot read the defaults file. Try again.';
export const SAVED_DEFAULTS_CHANGED = 'The saved defaults file is missing or has changed. Open the simulation in Scenarios, then save it again.';
