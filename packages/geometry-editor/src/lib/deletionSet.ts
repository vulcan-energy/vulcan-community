// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { getDormerBundleElementIds, getDormerBundleInfo } from './dormerGeometry';
import { expandHemieBundles, getHemieBundle, getHostSplit, partOfRoof, partWithHost } from './hemieBundles';
import { pvShadingOffWithout } from './elementNameRemap';
import { ask } from './question';
import { collectDeletedWithHosts } from './hostedDescendantCascade';
import { changeWithUndo, showNotice } from './undoToast';
import type { GeometryStoreApi } from '../stores/geometryStore';

/**
 * What a user's delete of `ids` removes, the one rule every delete the user asks for goes through:
 * what they host, and a bay, conservatory or dormer whole once any part of it goes, repeated until
 * nothing more joins (a dormer's host slope takes its front wall, which takes the dormer's roofs).
 * Edits that rebuild elements call the store's `removeElement`, which only detaches what is hosted.
 * Returns every id, the bay and conservatory names, and the updates the caller applies in the same
 * step (a conservatory whose kept internal wall alone goes records no wall, a solar panel forgets a
 * turned-off wall that goes).
 */
export function deletionSet(elementsById: Record<string, Element>, ids: string[]): {
  ids: string[];
  names: string[];
  updates: Record<string, Partial<Element>>;
} {
  const taken = takenWith(elementsById, ids, false);
  // A panel forgets a turned-off wall that goes, so a new wall of its name shades the panel. An edit that
  // draws a wall again under its name keeps the choice: it does not come through here.
  return { ...taken, updates: { ...taken.updates, ...pvShadingOffWithout(Object.values(elementsById), new Set(taken.ids)) } };
}

/**
 * What a move of `ids` to another zone or floor takes, by the same rule as a delete, so a part is
 * never split across zones or floors: what they host (also what outlives its host), and a bay,
 * conservatory or dormer whole once any part of it moves. A part also takes its host: a bay's or
 * conservatory's wall (all its pieces when the part split it), a dormer's slope (and so its roof),
 * and a part's roof takes its part. A conservatory's kept internal wall moves alone, as it is
 * deleted alone.
 */
export function moveSet(elementsById: Record<string, Element>, ids: string[]): string[] {
  return takenWith(elementsById, ids, true).ids;
}

function takenWith(elementsById: Record<string, Element>, ids: string[], move: boolean): {
  ids: string[];
  names: string[];
  updates: Record<string, Partial<Element>>;
} {
  const out = new Set(ids.filter((id) => elementsById[id]));
  const names = new Set<string>();
  const all = Object.values(elementsById);
  // A dormer's slope by its zone and name.
  const slopes = new Map(all.flatMap((element) => (getDormerBundleInfo(element) ? [] : [[`${element.zoneId}\n${element.name}`, element] as const])));
  let updates: Record<string, Partial<Element>> = {};
  for (let size = -1; size !== out.size;) {
    size = out.size;
    for (const id of collectDeletedWithHosts(elementsById, out, move)) out.add(id);
    if (move) {
      // A part and its host go together, and a part's roof takes its part.
      const parts = new Set<string>();
      for (const id of out) {
        const element = elementsById[id];
        const tag = getHemieBundle(element);
        const part = getHostSplit(element)?.bundle_id ?? partOfRoof(element) ?? (tag?.role === 'partition' ? undefined : tag?.bundle_id);
        if (part) parts.add(part);
      }
      for (const part of parts) for (const element of partWithHost(all, part)) out.add(element.id);
      for (const id of [...out]) {
        const dormer = getDormerBundleInfo(elementsById[id]);
        const slope = dormer && slopes.get(`${elementsById[id].zoneId}\n${dormer.host_element_name}`);
        if (slope) out.add(slope.id);
      }
    }
    const hemie = expandHemieBundles(elementsById, [...out]);
    for (const id of hemie.ids) out.add(id);
    for (const name of hemie.names) names.add(name);
    updates = hemie.updates;
    const dormers = new Set<string>();
    for (const id of out) {
      const bundleId = getDormerBundleInfo(elementsById[id])?.bundle_id;
      if (bundleId) dormers.add(bundleId);
    }
    for (const bundleId of dormers) for (const id of getDormerBundleElementIds(elementsById, bundleId)) out.add(id);
  }
  // An anchor that goes after all takes no update.
  return { ids: [...out], names: [...names], updates: Object.fromEntries(Object.entries(updates).filter(([id]) => !out.has(id))) };
}

const count = (n: number) => `${n} ${n === 1 ? 'element' : 'elements'}`;

/**
 * The one sentence for a user delete of `requested`, from the same set the delete removes: "Deleted
 * 'Wall (S)' and 2 elements with it.", "Deleted 26 elements: the 3 you selected and 23 that they
 * hold." A whole part (a bay, conservatory or dormer) passes its name: "Deleted 'Bay 1' (7 elements)."
 */
export function deletionMessage(elementsById: Record<string, Element>, requested: string[], part?: string): string {
  const own = requested.filter((id) => elementsById[id]);
  const all = deletionSet(elementsById, own).ids.length;
  if (part) return `Deleted '${part}' (${count(all)}).`;
  return takenMessage('Deleted', elementsById, own, all);
}

/**
 * The sentence for a move of `requested` to another zone or floor that takes more than them
 * (`moveSet`): "Moved 'Wall (S)' and 7 elements with it." Undefined when it takes only them.
 */
export function moveMessage(elementsById: Record<string, Element>, requested: string[]): string | undefined {
  const own = requested.filter((id) => elementsById[id]);
  const all = moveSet(elementsById, own).length;
  return all > own.length ? takenMessage('Moved', elementsById, own, all) : undefined;
}

function takenMessage(verb: 'Deleted' | 'Moved', elementsById: Record<string, Element>, own: string[], all: number): string {
  const more = all - own.length;
  if (own.length === 1) return `${verb} '${elementsById[own[0]].name}'${more > 0 ? ` and ${count(more)} with it` : ''}.`;
  return more > 0 ? `${verb} ${all} elements: the ${own.length} you selected and ${more} that go with them.` : `${verb} ${count(own.length)}.`;
}

/**
 * Deletes what a user's delete of `requested` removes, at once and with no question: one undo step,
 * offered with Undo where the editor was.
 * `after` runs inside the step (clearing the selection). A model that cannot be saved as it stands
 * records no step (capture:skip-unexportable), so then the delete asks first.
 */
export function deleteWithUndo(
  store: GeometryStoreApi,
  requested: string[],
  // `also`: a change made in the same step, said after the delete (plots a Delete leaves out).
  options: { part?: string; after?: () => void; also?: { message: string; change: () => void } } = {},
): void {
  const elementsById = store.getState().elementsById;
  const message = [deletionMessage(elementsById, requested, options.part), options.also?.message].filter(Boolean).join(' ');
  // The set is read when the delete happens: after a question, the model may have changed.
  const remove = () => {
    const before = store.getState();
    const { ids, updates } = deletionSet(before.elementsById, requested);
    options.also?.change();
    store.getState().updateElementsBulk(updates);
    // A removal the floor zone refused (the store says why) did not happen: the model is put back,
    // so the step records nothing and no Undo is offered, and nothing follows it.
    if (store.getState().removeElements(ids)) options.after?.();
    else store.setState(before, true);
  };
  try {
    store.getState().getDocumentCsv();
  } catch {
    // The history records a step as the saved text; Save says what stops the model being written.
    const own = requested.filter((id) => elementsById[id]);
    const count = deletionSet(elementsById, requested).ids.length;
    const what = options.part ? `'${options.part}'` : own.length === 1 ? `'${elementsById[own[0]].name}'` : `${count} ${count === 1 ? 'element' : 'elements'}`;
    ask({
      title: 'Delete without Undo',
      message: `Vulcan cannot record this delete for Undo, because the model cannot be saved as it is. Save shows why. Delete ${what} anyway?`,
      answer: 'Delete',
      danger: true,
    }).then((yes) => { if (yes) remove(); }, (error: unknown) => {
      console.error('[deleteWithUndo] The question could not be asked:', error);
      showNotice(`Vulcan did not delete ${what}. Try again.`, { error: true });
    });
    return;
  }
  changeWithUndo(store, message, remove);
}

/** The change, and what it says, that leaves plots of the Development project out of the model's shading or adds them back. */
export function plotsLeftOutChange(store: GeometryStoreApi, stems: readonly string[], leftOut: boolean): { message: string; change: () => void } {
  return {
    message: leftOut ? `Left out ${stems.join(', ')} from the shading.` : `Added ${stems.join(', ')} back to the shading.`,
    change: () => { for (const stem of stems) store.getState().setDevelopmentPlotLeftOut(stem, leftOut); },
  };
}

/**
 * The editor's Delete of the chosen elements (`first`: the one its editor shows), one undo step. A
 * copy from another plot of the project (`plotOf`) is not deleted: its plot is left out. A part
 * selected whole, or a member of one, names the part.
 */
export function deleteChosenWithUndo(
  store: GeometryStoreApi,
  chosen: readonly string[],
  options: { first?: string; plotOf: (element: Element | undefined) => string | null; after: () => void },
): void {
  const all = store.getState().elementsById;
  const plots = [...new Set(chosen.flatMap((one) => options.plotOf(all[one]) ?? []))];
  const requested = chosen.filter((one) => options.plotOf(all[one]) === null);
  if (!requested.length) {
    if (!plots.length) return;
    const { message, change } = plotsLeftOutChange(store, plots, true);
    changeWithUndo(store, message, change);
    options.after();
    return;
  }
  const first = options.first && requested.includes(options.first) ? options.first : requested[0]!;
  const { ids, names } = deletionSet(all, [first]);
  const part = getHemieBundle(all[first]) && names.length === 1 && requested.every((one) => ids.includes(one)) ? names[0] : undefined;
  // A mixed selection is one step: Undo brings back the objects and the plots together.
  deleteWithUndo(store, requested, { part, after: options.after, ...(plots.length ? { also: plotsLeftOutChange(store, plots, true) } : {}) });
}
