// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import type { ModelChecks } from '../geometry/validation/validateElement';
import type { UnsupportedChoice } from '../lib/unsupportedChoices';
import type { GeometryState, GeometryStoreApi } from './geometryStore';
import { modelRulesSettled } from '../lib/windowOpenArea';

/** What a check of a saved file reads beside the file, as the host's editor reads it. */
export type OpenedCheckSources = {
  /** A store as the host's editor makes it, on `workspace` (the host's own store options). */
  createStore: (workspace: GeometryWorkspaceResourcePort) => GeometryStoreApi;
  /** A workspace file's text (the defaults, the junction psi file); null when the file is not there. */
  read: (path: string) => Promise<string | null>;
  /** The target's refused choices for a form, as the host's editor reads them (`setTargetChoices`). */
  refusedChoices: (targetBundleId: string | undefined, existing: boolean) => Promise<readonly UnsupportedChoice[]>;
};

/**
 * What a check with no target files leaves out: the refusals that read the HEM version's product data (a host
 * without them reads only the ones that need none, `unsupported::fixed_choices`). The command line and the support
 * bot say it in their output.
 */
export const PRODUCT_DATA_NOT_CHECKED = "Vulcan did not check the choices that need the HEM version's product data.";

/** The note for a defaults file the model names that is not in `folder` (`unreadDefaults`). */
export const unreadDefaultsNote = (path: string, folder: string) =>
  `The defaults file ${path} is not in the ${folder}, so the checks that read defaults did not run.`;

/** A missing file, in the words the store's loads read as a workspace with no such file (no retry). */
const NOT_THERE = 'Geometry workspace resource read is unavailable';

/** A workspace the store can only read. */
const readOnlyWorkspace = (read: OpenedCheckSources['read']): GeometryWorkspaceResourcePort => {
  const refused = async (): Promise<never> => { throw new Error('A saved model check does not write to the workspace.'); };
  const readText = async (path: string) => {
    const text = await read(path);
    if (text === null) throw new Error(NOT_THERE);
    return text;
  };
  return {
    availability: 'available',
    readText,
    readFile: async (path) => new File([await readText(path)], path.split('/').pop() ?? path),
    writeText: refused,
    writeBytes: refused,
    removeFile: refused,
    ensureDirectory: refused,
    exists: async (path) => (await read(path)) !== null,
    list: async () => [],
  };
};

/** Resolves once the store's own loads of the open (the defaults file, the junction psi file) have ended. */
const loadsEnded = (store: GeometryStoreApi) => new Promise<void>((resolve) => {
  const ended = (state: GeometryState) => !state.defaultsLoading && !state.junctionPsiDefaultsLoading;
  if (ended(store.getState())) return resolve();
  const stop = store.subscribe((state) => {
    if (!ended(state)) return;
    stop();
    resolve();
  });
});

/**
 * The model's one check on a saved file, as the editor runs it: the file opened in a store the host's editor makes
 * (`loadFromCSV`: its open fixes, storeys, fabric preset, defaults and junction psi file), with the target's refused
 * choices set as the editor sets them, then `modelChecks()`. Save's verdict, Lodge, the support bot and the command
 * line all check a file here. `unreadDefaults`: the defaults file the file names that is not there (the checks ran
 * without it). `notices`: what the open changed or asks to check, in the editor's words.
 */
export async function openedModelChecks(csv: string, sources: OpenedCheckSources): Promise<{ state: GeometryState; checks: ModelChecks; notices: string[]; unreadDefaults?: string }> {
  // An open reads the model's storeys and roofs with the converter's rules.
  await modelRulesSettled();
  const store = sources.createStore(readOnlyWorkspace(sources.read));
  try {
    const { notices } = store.getState().loadFromCSV(csv);
    await loadsEnded(store);
    const opened = store.getState();
    const existing = opened.complianceSettings.IsExistingBuilding === true;
    opened.setTargetChoices({ targetBundleId: opened.targetBundleId, existing, choices: await sources.refusedChoices(opened.targetBundleId, existing) });
    const state = store.getState();
    return {
      state,
      checks: state.modelChecks(),
      notices,
      ...(state.defaultsPath && state.defaultsJson == null ? { unreadDefaults: state.defaultsPath } : {}),
    };
  } finally {
    store.getState().dispose();
  }
}
