// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor } from '../../geometry/types';
import { floorZoneUnavailable } from '../../lib/converterFloorZone';
import { getHemieBundle, getHostSplit } from '../../lib/hemieBundles';
import { showNotice } from '../../lib/undoToast';
import { cascadeWallChangeIfAny, floorZoneFollowPatches, leftByFloorZoneFollow } from '../../lib/zoneDerivation';
import { standOnWallsBelow, wallsOnWallsBelow } from '../../lib/wallBelow';

/**
 * The roof part a draw is placing (`placingRoof`): its bundle id. `held`: its writes move no wall yet; `before`: the model
 * as it was before the first of them; `refused`: the host could not read the floor zone they need.
 */
let placed: { bundleId: string; held: boolean; before?: Record<string, Element>; refused?: true } | undefined;

/**
 * Runs `draw`, which places one roof part in several commits (a store writes each element in its own). `place` says
 * which part, from its first write: the writes after it move no wall and no storey. `settle` then makes one write, and
 * that commit moves the walls and storeys once, from the model before the first write to the roof as drawn: no state
 * between them counts. The draw puts the roof on its walls as they stand then (roofPart.ts `outlineOnWallsAsDrawn`),
 * so no write moves its planes, or a dormer on them. `settle` returns false when the floor zone cannot be read.
 */
export function placingRoof<T>(draw: (place: (bundleId: string) => void, settle: (write: () => void) => boolean) => T): T {
  const outer = placed;
  placed = undefined;
  try {
    return draw((bundleId) => { placed = { bundleId, held: true }; }, (write) => {
      placed!.held = false;
      write();
      return !placed!.refused;
    });
  } finally {
    placed = outer;
  }
}

/** A roof is part drawn (`placingRoof`): its walls and storeys are not yet as they will stand, so nothing is drawn from them. */
export const roofPartDrawn = (): boolean => placed?.held === true;

/**
 * What every element change does to the walls and storeys, once per commit (add, edit, delete, move,
 * turn, mirror, a storey copied or removed, a room in the roof fitted):
 * 1. a storey whose walls the user changed moves what stands on it (`cascadeWallChangeIfAny`);
 *    elements new in the change were drawn on that stack, so they keep their place. A roof part
 *    the change draws (one with a member new in it: its kept members too) is left out here: the
 *    room it makes moves walls by step 2 only. Before step 2 the walls under a new room carry it
 *    at the height step 2 raises, which is no storey the change makes. A roof part counts as drawn
 *    by any new member, which holds while a draw or refit is its own commit: a wall edit refits
 *    its roofs in a follow-up commit (`followFittedRoofsOnEdits`), so no wall change here goes
 *    unmeasured;
 * 2. a wall that a storey or a room in the roof comes over, or leaves, keeps its clear height
 *    (`floorZoneFollowPatches`): it takes or loses the floor zone;
 * 3. that change moves everything above, new elements too (a fitted roof sits on the walls as
 *    they stood), but a lower extension's roof on its own walls, with what is on it, stays
 *    (`leftByFloorZoneFollow`). A roof part the change draws moves from the stack it was drawn
 *    on; everything else from the stack without it, so it does not take that transient storey. The roof a draw is
 *    placing keeps its place, and its commits count as one (`placingRoof`).
 * 4. (not on a document load) a wall that stood exactly on the wall below it, whose base the change did not set and whose storey has
 *    no typed height below it or typed base, and each wall in
 *    `moved` (a storey moved or copied), stands on the wall below as it now stands (`standOnWallsBelow`),
 *    not where its storey moved it: a lower extension's upper storey follows its own walls.
 * Patches `nextElementsById` in place. Returns false, with the reason shown and nothing patched,
 * when a storey's walls need the floor zone and the host cannot read it yet: the caller keeps
 * the state as it was, and tells its own caller. `zoneFloors` are `floorsForZones`. `quiet`: a
 * document load, whose open warning gives the reason, shows no notice.
 */
export function applyWallStackCascade(
  prevFloors: Floor[],
  prevElementsById: Record<string, Element>,
  nextElementsById: Record<string, Element>,
  zoneFloors: Floor[],
  nextFloors: Floor[] = prevFloors,
  quiet = false,
  moved: Iterable<string> = [],
): boolean {
  if (placed?.held) {
    placed.before ??= prevElementsById;
    return true;
  }
  if (placed?.before) {
    const first = placed.before;
    placed.before = undefined;
    const done = applyWallStackCascade(prevFloors, first, nextElementsById, zoneFloors, nextFloors, quiet, moved);
    if (!done) placed.refused = true;
    return done;
  }
  const before = Object.values(prevElementsById);
  const baseOf = (el: Element | undefined) => (el as { base_height?: unknown } | undefined)?.base_height;
  // A document load moves nothing: an open fix says what it changes.
  const standing = quiet ? new Map<string, Element[]>() : wallsOnWallsBelow(before);
  for (const id of standing.keys()) if (baseOf(nextElementsById[id]) !== baseOf(prevElementsById[id])) standing.delete(id);
  const follow = floorZoneFollowPatches(before, Object.values(nextElementsById), zoneFloors);
  if (follow.needsZone) {
    if (!quiet) showNotice(floorZoneUnavailable(), { error: true });
    return false;
  }
  const bump = (elementId: string, patch: object, existingOnly: boolean) => {
    const el = nextElementsById[elementId];
    if (!el || (existingOnly && !prevElementsById[elementId])) return;
    nextElementsById[elementId] = {
      ...el,
      ...patch,
      _v: Math.max(el._v ?? 0, (prevElementsById[elementId]?._v ?? el._v ?? 0) + 1),
    } as Element;
  };
  const roofOf = (el: Element) => {
    const tag = getHemieBundle(el);
    return tag?.kind === 'roof' ? tag.bundle_id : undefined;
  };
  const drawnBundles = new Set(Object.values(nextElementsById).flatMap((el) => {
    const id = roofOf(el);
    return id && (id === placed?.bundleId || !prevElementsById[el.id]) ? [id] : [];
  }));
  const onPlaced = placed === undefined ? new Set<string>() : new Set([...before, ...Object.values(nextElementsById)].flatMap((el) => (roofOf(el) === placed!.bundleId ? [el.name] : [])));
  const isPlaced = (el: Element) => placed !== undefined
    && (roofOf(el) === placed.bundleId || onPlaced.has((el.extra_json?.dormer_bundle as { host_element_name?: string } | undefined)?.host_element_name ?? ''));
  const drawnRoof = (el: Element) => drawnBundles.has(roofOf(el) ?? '');
  const notDrawn = (elements: Element[]) => (drawnBundles.size ? elements.filter((el) => !drawnRoof(el)) : elements);
  // The elements now, where they stood: a wall that only moves on its storey gives it no height and takes none from it.
  // A wall a bay or conservatory splits has the height of its new place, so it is read there.
  const onOldPlan = () => Object.values(nextElementsById).map((el) => {
    const was = prevElementsById[el.id]?.coordinates;
    return !was || was === el.coordinates || drawnRoof(el) || Boolean(getHostSplit(el)) !== Boolean(getHostSplit(prevElementsById[el.id]!)) || Math.floor(was[0]?.z ?? 0) !== Math.floor(el.coordinates[0]?.z ?? 0) ? el : { ...el, coordinates: was } as Element;
  });
  for (const { elementId, patch } of cascadeWallChangeIfAny(prevFloors, notDrawn(before), notDrawn(onOldPlan()), nextFloors)) {
    if (!isPlaced(nextElementsById[elementId]!)) bump(elementId, patch, true);
  }
  const onWallsBelow = () => {
    // A wall the floor zone moved takes or loses the zone under the storey above: what stands on it
    // keeps the place step 3 gives it.
    const zoned = new Set(follow.patches.map((p) => p.elementId));
    // A storey height or base the user typed places the storey: its walls keep that place.
    const typed = (z: number) => nextFloors.some((f) => (f.zIndex === z - 1 && f.heightUserOverride) || (f.zIndex === z && f.baseHeightUserOverride));
    const kept = [...standing].filter(([id, under]) => !typed(Math.floor(prevElementsById[id]!.coordinates[0]!.z))
      && !under.some((lower) => zoned.has(lower.id))).map(([id]) => id);
    for (const { id, base_height } of standOnWallsBelow(nextElementsById, kept, quiet ? [] : moved)) bump(id, { base_height }, false);
    return true;
  };
  if (follow.patches.length === 0) return onWallsBelow();
  // From the plan as it was to the plan as it is: the way out and the way back read the same two states.
  const drawn = onOldPlan();
  for (const { elementId, patch } of follow.patches) bump(elementId, patch, false);
  const followed = Object.values(nextElementsById);
  const moves = [
    ...cascadeWallChangeIfAny(nextFloors, drawn, followed, nextFloors).filter(({ elementId }) => !drawnBundles.size || drawnRoof(nextElementsById[elementId]!)),
    ...(drawnBundles.size ? cascadeWallChangeIfAny(nextFloors, notDrawn(drawn), notDrawn(followed), nextFloors) : []),
  ];
  const to = new Map(moves.map(({ elementId, patch }) => [elementId, patch.base_height ?? (patch as { _base_height?: number })._base_height]));
  const stays = leftByFloorZoneFollow(new Set(follow.patches.map((p) => p.elementId)), followed, before, to);
  for (const { elementId, patch } of moves) {
    if (!stays.has(elementId) && !isPlaced(nextElementsById[elementId]!)) bump(elementId, patch, false);
  }
  return onWallsBelow();
}
