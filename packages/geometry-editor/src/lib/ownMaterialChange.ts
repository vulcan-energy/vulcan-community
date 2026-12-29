// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A change to, or the delete of, a material of the assessor's own, in each place that holds it. */

import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src';
import { targetRules, type GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { ASSEMBLY_SET_ASIDE_KEY, dropAssemblyEnvelopeOnFabricOverride } from './assemblyAppliedUi';
import { ASSEMBLY_LIBRARY_DIR, changeLibraryFile, changeUserMaterials, libraryFiles, withExampleNames } from './assemblyLibrary';
import type { MaterialRow } from './assemblyTypes';
import { DORMER_SECTION_ROLES, getDormerBundleInfo, getDormerThermalOverrideExtraJson } from './dormerGeometry';
import { JUNCTION_DRAWING_KEY } from './materialList';
import { withMaterial, type Swap } from './materialSwap';
import { copiedLayersPatch } from './multiSelectAssemblyApply';
import { listed } from './openNoticeLine';
import { dismissPageNotice, headStep, isOfferedStep, showNotice } from './undoToast';

type Extra = Record<string, unknown>;
export interface MaterialHost { store: GeometryStoreApi; port: GeometryWorkspaceResourcePort; schemaPort: GeometrySchemaPort }

const extraOf = (element: Element | undefined) => (element?.extra_json ?? {}) as Extra;

/** Where the open model and the library use a material, in words: "Wall (S), Wall (N), 3 more elements and saved junction 'Sill'". Blank for nowhere. */
export async function materialUse({ store, port }: MaterialHost, material: MaterialRow): Promise<string> {
  const junctions = `${ASSEMBLY_LIBRARY_DIR}/junctions.json`;
  const saved = await port.exists(junctions) ? (JSON.parse(await port.readText(junctions)) as { entries?: { name: string }[] }).entries : [];
  const { elementsById, bundledAssemblyLibrary: library } = store.getState();
  const elements = Object.values(elementsById);
  const swap = withMaterial(material, { ...material, id: '' });
  const named = <T extends { name: string }>(one: string, places: readonly T[], shown: (name: string) => string, held: (place: T) => unknown = (place) => place) => {
    const names = places.filter((place) => { const all = held(place); return swap(all) !== all; }).map(({ name }) => shown(name));
    const more = names.length - 2;
    return [...names.slice(0, 2), ...(more > 0 ? [`${more} more ${one}${more === 1 ? '' : 's'}`] : [])];
  };
  return listed([
    ...named('element', elements, (name) => name, (e) => [extraOf(e).vulcan_assembly_v1, extraOf(e)[ASSEMBLY_SET_ASIDE_KEY], extraOf(e)[JUNCTION_DRAWING_KEY]]),
    ...named('build-up', library?.examples ?? [], (name) => `build-up '${name}'`),
    ...named('saved junction', saved ?? [], (name) => `saved junction '${name}'`),
  ]);
}

/** The elements that change. The values that layers give follow, by the rules of an edit of the layers: a typed value stays. */
function changedElements({ store, schemaPort }: MaterialHost, swap: Swap): Record<string, Element> {
  const { elementsById, bundledAssemblyLibrary, complianceSettings } = store.getState();
  const { arealHeatCapacity } = targetRules(schemaPort, complianceSettings);
  const changed: Record<string, Element> = {};
  for (const element of Object.values(elementsById)) {
    const before = extraOf(element);
    const extra = swap(before);
    if (extra === before) continue;
    const key = extra.vulcan_assembly_v1 ? 'vulcan_assembly_v1' : ASSEMBLY_SET_ASIDE_KEY;
    const patch = swap(before[key]) === before[key] ? null
      : copiedLayersPatch({ ...element, extra_json: { vulcan_assembly_v1: extra[key] } }, element, bundledAssemblyLibrary, arealHeatCapacity);
    const next = { ...extra, ...(key === ASSEMBLY_SET_ASIDE_KEY ? patch && { [key]: patch.vulcan_assembly_v1 } : patch) };
    changed[element.id] = { ...element, _v: (element._v ?? 0) + 1, extra_json: dropAssemblyEnvelopeOnFabricOverride(element.type, before, next, arealHeatCapacity) } as Element;
  }
  // A dormer keeps the fabric of its parts a second time, to draw them again from: each is that of its part.
  const parts = Object.values(changed).flatMap((part) => { const info = getDormerBundleInfo(part); return info ? [{ part, info }] : []; });
  for (const { part: anchor, info } of parts) {
    const sections = Object.entries(DORMER_SECTION_ROLES).flatMap(([section, roles]) => {
      const part = info.thermal_overrides[section as keyof typeof DORMER_SECTION_ROLES]
        && parts.find((p) => p.info.bundle_id === info.bundle_id && roles.includes(p.info.role))?.part;
      return part ? [[section, getDormerThermalOverrideExtraJson(extraOf(part))]] : [];
    });
    const { dormer_bundle: bundle } = extraOf(anchor) as { dormer_bundle: Extra };
    if (sections.length) {
      changed[anchor.id] = { ...anchor, extra_json: { ...anchor.extra_json, dormer_bundle: { ...bundle, thermal_overrides: { ...bundle.thermal_overrides as Extra, ...Object.fromEntries(sections) } } } } as Element;
    }
  }
  return changed;
}

/** `saved`: the files of the library have the change too. */
type SwapListener = (swap: Swap, saved: Promise<unknown>) => void;
const listeners = new Set<SwapListener>();
/** For what holds a material outside the model and the library: an edit not applied yet, a window with its own drawing. */
export function onMaterialSwap(listener: SwapListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The change in all that Undo of the model does not reach. */
function swapOutsideModel({ store, port }: MaterialHost, was: MaterialRow, now: MaterialRow): void {
  const swap = withMaterial(was, now);
  const { bundledAssemblyLibrary: library } = store.getState();
  if (library) {
    const materialsById = new Map(swap([...library.materialsById.values()]).map((m) => [m.id, m]));
    store.setState({ bundledAssemblyLibrary: withExampleNames({ ...library, materialsById, examples: swap(library.examples) }) });
  }
  const files = async () => {
    const results = await Promise.allSettled((await libraryFiles(port)).map((path) => changeLibraryFile(path, port, swap)));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  };
  const saved = files().catch((error: unknown) => showNotice(
    `${now.name} is changed in this model, but not in all your saved build-ups and junctions: ${presetFailureReason(error, 'Vulcan could not write the file')}.`, { at: 'page', error: true }));
  for (const listener of listeners) listener(swap, saved);
}

/** Puts `now` in the place of `was`: one step of the model, which the library and its files follow. `use`: the words of `materialUse`. */
export function replaceMaterial(host: MaterialHost, was: MaterialRow, now: MaterialRow, use: string): void {
  const { store } = host;
  const change = (from: MaterialRow, to: MaterialRow) => {
    store.getState().saveToHistory(`before: change of ${to.name}`);
    const before = headStep(store.getState());
    swapOutsideModel(host, from, to);
    const changed = changedElements(host, withMaterial(from, to));
    if (Object.keys(changed).length) store.setState((state) => ({ elementsById: { ...state.elementsById, ...changed } }));
    store.getState().saveToHistory(`change of ${to.name}`, (isUndo) => (isUndo ? swapOutsideModel(host, to, from) : swapOutsideModel(host, from, to)));
    const step = headStep(store.getState());
    return step === before ? undefined : step;
  };
  const step = change(was, now);
  showNotice(`${now.name} is changed${use ? ` in ${use}` : ''}.`, { at: 'page', actions: [{ label: 'Undo', run: () => {
    dismissPageNotice();
    store.getState().saveToHistory('auto');
    // A later edit stays: the material alone goes back.
    if (step && isOfferedStep(headStep(store.getState()), step)) store.getState().undo();
    else change(now, was);
  } }] });
}

/** Takes an own material that nothing uses out of the list. */
export function deleteMaterial({ store, port }: MaterialHost, material: MaterialRow): void {
  const { id, name } = material;
  const write = (isDelete: boolean) => {
    const change = (all: readonly MaterialRow[]) => [...all.filter((m) => m.id !== id), ...(isDelete ? [] : [material])];
    const { bundledAssemblyLibrary: library } = store.getState();
    if (library) store.setState({ bundledAssemblyLibrary: { ...library, materialsById: new Map(change([...library.materialsById.values()]).map((m) => [m.id, m])) } });
    changeUserMaterials(change, port).catch((error: unknown) => showNotice(
      `Vulcan did not ${isDelete ? 'delete' : 'bring back'} ${name} in the file of your materials: ${presetFailureReason(error, 'Vulcan could not write the file')}.`, { at: 'page', error: true }));
  };
  write(true);
  showNotice(`${name} is deleted.`, { at: 'page', actions: [{ label: 'Undo', run: () => { dismissPageNotice(); write(false); } }] });
}
