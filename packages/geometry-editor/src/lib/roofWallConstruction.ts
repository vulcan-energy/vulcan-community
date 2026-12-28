// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The construction of a wall that a roof makes over a storey wall (a gable, a common knee wall, a wall over a lower slope).
// The wall holds all that its storey wall states, or a construction of its own, never some of each: a U-value of one wall
// beside the type or the layers of another is neither's. It has its own when the user edits it, or when an address
// estimate states it apart from the storey wall (`ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR`), until the user gives it
// the storey wall's again (`takeStoreyWallConstruction`). The strip of a storey wall over a bay or conservatory (the wall is
// split there, `HostSplitTag`) holds its wall's construction by the same rule. `roofWallHolds` alone decides what the wall holds: the draw,
// each edit (`followStoreyWalls`), the open and the command line (`roofWallConstructionsOnOpen`) call it. The copy is
// stored because the converter, the command line and each form read a wall's own row.

import type { Element } from '../geometry/types';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY } from './assemblyAppliedUi';
import { authoredFields, getHemieBundle, getHemieBundleMembers, getHostSplit, parseRoofRole, roofMemberGroup, typeIsTheUsers } from './hemieBundles';
import { isOverrideActive, ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { listed, openNoticeToCheck } from './openNoticeLine';
import { isRoofStepRole, outlineWallName, roofAnchor, roofOutline, roofParameters, wallContinued, type StoreyOutline } from './roofPart';
import { isInferenceWallElement } from './spaceInference/types';
import { changeWithUndo } from './undoToast';

type Fields = Record<string, unknown>;

/** What a wall states that is not its construction: its type, its door and roof flags, and the text of its own cells that are no number. */
export const WALL_OWN: ReadonlySet<string> = new Set(['type', 'is_external_door', 'is_unheated_pitched_roof', 'nonNumericCells']);

/**
 * On a storey wall, the construction that an address estimate gives the roof's wall over it (`RoofParameters.memberFabric.byWall`):
 * a wall that the roof draws there anew takes it as its own. It goes with the wall, and when the user gives the roof's wall the storey wall's.
 */
export const OVER_WALL_CONSTRUCTION_KEY = '_construction_over';

const stated = ([, value]: [string, unknown]) => value !== undefined && value !== null && value !== '';

/** A wall's construction: each value the user can set on it (`authoredFields`) but `WALL_OWN`, with no blank. */
export function constructionOf(wall: Element | Fields): Fields {
  const { extra_json: extra, ...fields } = authoredFields(wall as Element);
  return {
    ...Object.fromEntries(Object.entries(fields).filter((entry) => !WALL_OWN.has(entry[0]) && stated(entry))),
    extra_json: Object.fromEntries(Object.entries(extra as Fields).filter(stated)),
  };
}

const extraOf = (construction: Fields) => construction.extra_json as Fields;

/** A value as it is compared: a number saved as text is that number, and the order of an object's keys says nothing. */
const compared = (value: unknown): unknown => {
  if (typeof value === 'string') return value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
  if (Array.isArray(value)) return value.map(compared);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(stated).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, v]) => [key, compared(v)]));
};
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(compared(a)) === JSON.stringify(compared(b));

export const sameConstruction = (a: Element | Fields, b: Element | Fields): boolean => sameValue(constructionOf(a), constructionOf(b));

/** `fields` (an element, or a patch with its whole `extra_json`) with `construction` in place of the one it states. */
function withConstruction<T extends Element | Fields>(fields: T, construction: Fields): T {
  const { extra_json: was, ...before } = authoredFields(fields as Element);
  const gone = new Set([...Object.keys(was as Fields), ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY]);
  return {
    ...Object.fromEntries(Object.entries(fields).filter(([key]) => !(key in before) || WALL_OWN.has(key))),
    ...construction,
    extra_json: { ...Object.fromEntries(Object.entries((fields as Fields).extra_json ?? {}).filter(([key]) => !gone.has(key))), ...extraOf(construction) },
  } as unknown as T;
}

/** Whether the wall has a construction of its own, not its storey wall's. */
export const ownsConstruction = (wall: Element): boolean => isOverrideActive(wall as unknown as Fields, ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR);

const isParty = (e: { type: string }) => e.type === 'BuildingElementPartyWall';

/** Whether the user gave a roof's wall a type that cannot take what `storeyWall` states: a party wall over an outside wall, or a wall to a space. */
export const typedApart = (member: Element, storeyWall: Fields): boolean =>
  typeIsTheUsers(getHemieBundle(member)!.role, member) && (!overStoreyWall(member) || isParty(member) !== isParty(storeyWall as { type: string }));

/** What can give a wall of a roof its construction, over the storey wall `storeyWall` (elements, or their `authoredFields`). */
export interface RoofWallSources {
  storeyWall: Element | Fields;
  /** The wall of the roof whose own construction it has: itself, or the one it is drawn in place of. */
  own?: Element;
  /** What an address estimate states for the wall over this storey wall (`OVER_WALL_CONSTRUCTION_KEY`), as extra_json fields. */
  over?: Fields;
  /** What the roof's drawn walls of its kind and type agree on. */
  kind?: Fields;
  /** What an outside tool states for the kind (`RoofParameters.memberFabric`): values it gives that wall over the others. */
  kindStates?: Fields;
}

/**
 * What a wall of a roof over a storey wall holds: one construction, whole, from the first of its sources that applies,
 * else its storey wall's. `own`: it is the wall's own, and does not follow the storey wall.
 */
export function roofWallHolds({ storeyWall, own, over, kind, kindStates }: RoofWallSources): { construction: Fields; own: boolean } {
  if (own) return { construction: constructionOf(own), own: true };
  const base = constructionOf(over ? { extra_json: over } : kind ?? storeyWall);
  const construction = constructionOf({ ...base, ...kindStates, extra_json: { ...extraOf(base), ...(kindStates?.extra_json as Fields | undefined) } });
  return { construction, own: !!over || !sameConstruction(construction, storeyWall) };
}

/** `fields` (an element, or a patch with its whole `extra_json`) of a roof's wall, with what it holds (`roofWallHolds`) and its mark. */
export function asRoofWall<T extends Element | Fields>(fields: T, sources: RoofWallSources): T {
  const { construction, own } = roofWallHolds(sources);
  const next = withConstruction(fields, construction) as Fields;
  // The build-up set aside by the method choice is of that construction: it stays with it.
  const aside = Object.entries(sources.own?.extra_json ?? {}).filter(([key]) => key === ASSEMBLY_SET_ASIDE_KEY || key === WALL_LAYERS_SET_ASIDE_KEY);
  return { ...next, extra_json: { ...(next.extra_json as Fields), ...Object.fromEntries(aside) }, [ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag]: own ? true : undefined } as unknown as T;
}

/** The kinds of a roof's walls that it can draw over a storey wall. */
const OVER_WALL_GROUPS: ReadonlySet<string> = new Set(['gable', 'knee', 'cheek']);

/** The strip of a wall that a bay or conservatory splits, over that part: it holds its wall's construction by the same rule. */
const isStrip = (member: Element): boolean => getHostSplit(member)?.piece === 'strip';

/** Whether a roof draws `member` over a storey wall (not a wall to the loft or a set-in knee wall (sheltered), nor one the user made another type), or it is a strip of one. */
export const overStoreyWall = (member: Element): boolean => {
  if (isStrip(member)) return member.type === 'BuildingElementOpaque';
  const tag = getHemieBundle(member);
  return tag?.kind === 'roof' && OVER_WALL_GROUPS.has(roofMemberGroup(tag.role) ?? '')
    && (member.type === 'BuildingElementOpaque' || isParty(member)) && member.coordinates?.length === 2;
};

/**
 * Reads the storey wall that a wall of a roof continues, over one state of the model: the wall that the roof's outline has
 * at the one its role names (of walls in line, the longest, as the draw takes it), or for a wall over a lower slope the one
 * in line with it (`wallContinued`). Of a strip, the piece of its wall that is the host. None over no wall, or where one of the two is a party wall and the other is not.
 */
export function storeyWallFinder(all: readonly Element[]): (member: Element) => Element | undefined {
  const outlines = new Map<string, StoreyOutline | undefined>();
  const outlineOf = (bundleId: string) => {
    if (!outlines.has(bundleId)) {
      const anchor = roofAnchor(getHemieBundleMembers(all as Element[], bundleId));
      const p = anchor && roofParameters(anchor);
      const outline = p && roofOutline(all as Element[], p);
      outlines.set(bundleId, outline && !('problem' in outline) ? outline : undefined);
    }
    return outlines.get(bundleId);
  };
  return (member) => {
    if (!overStoreyWall(member)) return undefined;
    if (isStrip(member)) {
      const { bundle_id } = getHostSplit(member)!;
      return all.find((e) => getHostSplit(e)?.bundle_id === bundle_id && getHostSplit(e)!.host);
    }
    const { role, bundle_id } = getHemieBundle(member)!;
    const outline = outlineOf(bundle_id);
    const step = isRoofStepRole(role);
    if (step && !outline) return undefined;
    const named = parseRoofRole(role)!.rest.replace(/:\d+$/, '');
    const name = !outline ? named : step ? wallContinued(outline, member.coordinates[0]!, member.coordinates[1]!) : outlineWallName(outline, named);
    const walls = all.filter((e) => e.name === name && e.id !== member.id && e.coordinates?.length === 2 && isInferenceWallElement(e));
    const wall = walls.find((e) => e.zoneId === member.zoneId) ?? (walls.length === 1 ? walls[0] : undefined);
    return wall && isParty(wall) === isParty(member) ? wall : undefined;
  };
}

/** Whether the element is a wall of a roof, over a storey wall as drawn, that the user made another type. */
const userTyped = (wall: Element): boolean => {
  const tag = getHemieBundle(wall);
  return tag?.kind === 'roof' && OVER_WALL_GROUPS.has(roofMemberGroup(tag.role) ?? '') && typeIsTheUsers(tag.role, wall);
};

/** The name of the preset that gave a wall its values: it goes with them from a wall to its strip. */
const PRESET_KEY = '_element_preset';

/** `strip`, a strip as the split draws it or in the model, with the construction of `from`: its wall's, or (`own`) its own. */
export function asPieceOfWall<T extends Element | Fields>(strip: T, from: Element, own?: 'own'): T {
  const next = asRoofWall(strip, own ? { storeyWall: strip, own: from } : { storeyWall: from }) as Fields;
  const { [PRESET_KEY]: _, ...extra } = next.extra_json as Fields;
  const preset = from.extra_json?.[PRESET_KEY];
  return { ...next, extra_json: { ...extra, ...(preset === undefined ? {} : { [PRESET_KEY]: preset }) } } as unknown as T;
}

/** The wall with its own construction, or with that of the storey wall it follows. */
const held = (wall: Element, storeyWall: Element | 'own'): Element => ({
  ...(storeyWall === 'own' ? { ...wall, [ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag]: true } : isStrip(wall) ? asPieceOfWall(wall, storeyWall) : asRoofWall(wall, { storeyWall })), _v: (wall._v ?? 0) + 1,
});

/**
 * The rule for open, in the editor and on the command line: a roof's wall that states no value apart from its storey
 * wall's takes that wall's whole construction, and one that states another keeps all it states as its own, and the notice
 * names both kinds once. One with no storey wall is left as it is: it follows a wall drawn there later.
 */
export function roofWallConstructionsOnOpen(elements: readonly Element[]): { lines: string[]; toCheck: string[]; changed: Record<string, Element> } {
  const under = storeyWallFinder(elements);
  const changed: Record<string, Element> = {};
  const lines: string[] = [];
  const toCheck: string[] = [];
  const within = (a: Fields, b: Fields) => Object.entries(a).every(([key, value]) => key === 'extra_json' || sameValue(value, b[key]));
  // A roof's walls, then the strips over a bay or conservatory: each kind has its own words for the wall it follows.
  for (const [strips, one, all] of [[false, 'the wall under it', 'the walls under them'], [true, 'the wall it is part of', 'the walls they are part of']] as const) {
    const taken: string[] = [];
    const own: Array<{ name: string; wall: string }> = [];
    for (const member of elements) {
      if (isStrip(member) !== strips || !overStoreyWall(member) || ownsConstruction(member)) continue;
      const wall = under(member);
      if (!wall || sameConstruction(member, wall)) continue;
      const [has, gives] = [constructionOf(member), constructionOf(wall)];
      const apart = !within(has, gives) || !within(extraOf(has), extraOf(gives));
      changed[member.id] = held(member, apart ? 'own' : wall);
      if (apart) own.push({ name: member.name, wall: wall.name });
      else taken.push(member.name);
    }
    const many = own.length > 1;
    if (taken.length) lines.push(`${listed(taken)} now ${taken.length > 1 ? `have the construction of ${all}` : `has the construction of ${one}`}, because ${taken.length > 1 ? 'they' : 'it'} did not state all of it`);
    if (own.length) {
      toCheck.push(openNoticeToCheck({
        what: `The construction of ${listed(own.map(({ name }) => name))}`,
        action: many ? `if one should follow ${one}, select it and choose "${constructionControlLabel('…')}"` : `if it should follow ${own[0]!.wall}, select it and choose "${constructionControlLabel(own[0]!.wall)}"`,
        why: many ? `each states other values than ${one}` : `it states other values than ${own[0]!.wall}, ${one}`,
      }));
    }
  }
  return { changed, lines, toCheck };
}

/** The words of the control that gives a roof's wall its storey wall's construction (`takeStoreyWallConstruction`). */
export const constructionControlLabel = (wall: string): string => `Use the construction of ${wall}`;

/** The patch that gives the wall its storey wall's construction: a field that goes is named, as an update keeps what it does not name. */
const takenConstruction = (wall: Element, storeyWall: Element): Partial<Element> => {
  const next = asRoofWall(wall, { storeyWall }) as unknown as Fields;
  const keys = new Set([...Object.keys(authoredFields(wall)), ...Object.keys(constructionOf(storeyWall))]);
  return { ...Object.fromEntries([...keys].map((key) => [key, next[key]])), [ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag]: false };
};

/** Gives a roof's wall its storey wall's construction again, in one undo step; from then on it follows that wall. */
export function takeStoreyWallConstruction(store: GeometryStoreApi, wallId: string): void {
  const { elementsById, updateElementsBulk } = store.getState();
  const wall = elementsById[wallId];
  const under = wall && storeyWallFinder(Object.values(elementsById))(wall);
  if (!under) return;
  const extra = { ...under.extra_json };
  delete extra[OVER_WALL_CONSTRUCTION_KEY];
  changeWithUndo(store, `${wall.name} takes the construction of ${under.name}.`, () => updateElementsBulk({
    ...(under.extra_json && OVER_WALL_CONSTRUCTION_KEY in under.extra_json ? { [under.id]: { extra_json: extra } } : {}),
    [wallId]: takenConstruction(wall, under),
  }));
}

/**
 * After each edit, a roof's wall whose storey wall states another construction, or is another wall, takes it. One the user
 * edited apart from its storey wall has its own. Both in the user's undo step.
 */
export function followStoreyWalls(store: GeometryStoreApi): void {
  let syncing = false;
  // The walls marked in the gesture in progress: an edit of several walls writes them one by one, so a roof's wall can
  // change before its storey wall does. Once the two agree again in the same gesture, it follows.
  const fresh = new Set<string>();
  store.subscribe((state, previous) => {
    if (syncing || state.elementsById === previous.elementsById || state.inDocumentLoad()) return;
    const user = state.writeIntent() === 'user';
    let now: ReturnType<typeof storeyWallFinder> | undefined;
    let before: ReturnType<typeof storeyWallFinder> | undefined;
    const changed: Record<string, Element> = {};
    // Whether a wall changed: with none, no roof's wall is looked at (a window drag).
    const walls = Object.values(state.elementsById).filter((e) => e.coordinates?.length === 2 && isInferenceWallElement(e));
    if (!walls.some((e) => previous.elementsById[e.id] !== e)) return;
    for (const wall of walls) {
      const was = previous.elementsById[wall.id];
      if (!was || !(overStoreyWall(wall) || userTyped(wall))) continue;
      // What a party wall states says nothing of an outside wall, nor the other way: its own construction ends with the type.
      const ended = user && ownsConstruction(wall) && isParty(was) !== isParty(wall);
      if (ownsConstruction(wall) && !ended && !fresh.has(wall.id)) continue;
      const under = (now ??= storeyWallFinder(Object.values(state.elementsById)))(wall);
      if (ended) {
        changed[wall.id] = under ? held(wall, under) : { ...wall, [ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR.flag]: undefined, _v: (wall._v ?? 0) + 1 } as Element;
        continue;
      }
      if (!under) {
        // With no storey wall now, or of a type that cannot take that wall's: what the user gives it stays its own after that.
        if (user && !ownsConstruction(wall) && was.type === wall.type && !sameConstruction(was, wall)) changed[wall.id] = held(wall, 'own');
        continue;
      }
      const same = sameConstruction(wall, under);
      if (ownsConstruction(wall)) {
        if (same) changed[wall.id] = held(wall, under);
        continue;
      }
      if (same) continue;
      // Another type alone is no construction: the wall takes its storey wall's, whole.
      if (user && was.type === wall.type && !sameConstruction(was, wall)) {
        changed[wall.id] = held(wall, 'own');
        if (!fresh.size) queueMicrotask(() => fresh.clear());
        fresh.add(wall.id);
        continue;
      }
      const wasUnder = (before ??= storeyWallFinder(Object.values(previous.elementsById)))(was);
      if (wasUnder?.id !== under.id || !sameConstruction(wasUnder, under)) changed[wall.id] = held(wall, under);
    }
    if (!Object.keys(changed).length) return;
    syncing = true;
    try {
      state.asEditFollowUp(() => store.setState({ elementsById: { ...store.getState().elementsById, ...changed } }));
    } finally {
      syncing = false;
    }
  });
}
