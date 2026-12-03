// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { getDormerBundleElementIds, getDormerBundleInfo } from './dormerGeometry';
import { expandHemieBundles, getHemieBundle, getHemieBundleMembers, getHostSplit, hemieBundleHost, hostSplitPieces, partOfRoof } from './hemieBundles';
import { collectDeletedWithHosts } from './hostedDescendantCascade';
import { changeWithUndo } from './undoToast';
import type { GeometryStoreApi } from '../stores/geometryStore';

/**
 * What a user's delete of `ids` removes, the one rule every delete the user asks for goes through:
 * what they host, and a bay, conservatory or dormer whole once any part of it goes, repeated until
 * nothing more joins (a dormer's host slope takes its front wall, which takes the dormer's roofs).
 * Edits that rebuild elements call the store's `removeElement`, which only detaches what is hosted.
 * Returns every id, the bay and conservatory names, and the updates the caller applies in the same
 * step (a conservatory whose kept internal wall alone goes records no wall).
 */
export function deletionSet(elementsById: Record<string, Element>, ids: string[]): {
  ids: string[];
  names: string[];
  updates: Record<string, Partial<Element>>;
} {
  return takenWith(elementsById, ids, false);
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
  // A part by its anchor, and a dormer's slope by its zone and name.
  const anchors = new Map(all.flatMap((element) => {
    const tag = getHemieBundle(element);
    return tag?.role === 'front-wall' ? [[tag.bundle_id, element] as const] : [];
  }));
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
      for (const part of parts) {
        const anchor = anchors.get(part);
        const host = anchor ? hemieBundleHost(anchor, all) : null;
        for (const element of [...hostSplitPieces(all, part), ...getHemieBundleMembers(all, part)]) out.add(element.id);
        if (host) out.add(host.id);
      }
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
export function deleteWithUndo(store: GeometryStoreApi, requested: string[], options: { part?: string; after?: () => void } = {}): void {
  const elementsById = store.getState().elementsById;
  const { ids, updates } = deletionSet(elementsById, requested);
  const message = deletionMessage(elementsById, requested, options.part);
  const remove = () => {
    store.getState().updateElementsBulk(updates);
    store.getState().removeElements(ids);
    options.after?.();
  };
  try {
    store.getState().getDocumentCsv();
  } catch {
    // The history records a step as the saved text; Save says what stops the model being written.
    const own = requested.filter((id) => elementsById[id]);
    const what = options.part ? `'${options.part}'` : own.length === 1 ? `'${elementsById[own[0]].name}'` : `${ids.length} ${ids.length === 1 ? 'element' : 'elements'}`;
    if (confirm(`Vulcan cannot record this delete for Undo, because the model cannot be saved as it is. Save shows why. Delete ${what} anyway?`)) remove();
    return;
  }
  changeWithUndo(store, message, remove);
}
