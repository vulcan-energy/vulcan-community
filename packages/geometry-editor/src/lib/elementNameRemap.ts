// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { PV_SHADING_OFF } from './pvCloseShading';
import { keyZoneByRowName, ZONE_UNCONDITIONED } from './unconditionedZones';

/** Resolve a unique name within the requested zone, or globally for unscoped links. */
export function createElementNameLookup(elements: Iterable<Element>) {
  const byName = new Map<string, Element[]>();
  for (const element of elements) {
    const name = element.name?.trim();
    if (!name) continue;
    const matches = byName.get(name) ?? [];
    matches.push(element);
    byName.set(name, matches);
  }
  return (
    name: string | null | undefined,
    zoneId?: string | null,
    eligible?: (element: Element) => boolean,
  ): Element | undefined => {
    if (!name?.trim()) return undefined;
    const matches = byName.get(name.trim()) ?? [];
    const candidates = matches.filter((element) =>
      (!zoneId || element.zoneId === zoneId) && (!eligible || eligible(element)),
    );
    return candidates.length === 1 ? candidates[0] : undefined;
  };
}

/** Parent links on ventilation equipment are global; opening links belong to a zone. */
export function createParentElementLookup(elements: Iterable<Element>) {
  const resolveName = createElementNameLookup(elements);
  return (child: Element): Element | undefined => {
    switch (child.type) {
      case 'BuildingElementOpaque':
      case 'BuildingElementTransparent':
        return resolveName(child.parent_element, child.zoneId, (parent) => parent.type === 'BuildingElementOpaque');
      case 'WindowShading':
        return resolveName(child.parent_element, child.zoneId, (parent) => parent.type === 'BuildingElementTransparent');
      case 'MechanicalVentilationDuctwork':
      case 'MechanicalVentilationTerminal':
        return resolveName(child.parent_element, undefined, (parent) => parent.type === 'MechanicalVentilation');
      case 'MechanicalVentilation':
      case 'Vents':
        return resolveName(child.parent_element, undefined, (parent) =>
          parent.type === 'BuildingElementOpaque' || parent.type === 'BuildingElementTransparent',
        );
      default:
        return resolveName(child.parent_element, child.zoneId);
    }
  };
}

type ElementWithNameRefs = Element & {
  _v?: number;
  space_heat_system?: string;
  host_element?: string | null;
};

export type ElementRenameEntry = {
  elementId: string;
  from: string;
  to: string;
  zoneId?: string | null;
  type?: string;
};

type RenamePlanResult = {
  elementsById: Record<string, Element>;
  changed: boolean;
  warnings: string[];
};

type UnambiguousNameMapResult = {
  nameMap: Map<string, string>;
  skippedAmbiguousNameCount: number;
};

const resolveName = (value: unknown, renameMap: Map<string, string>): unknown => {
  if (typeof value !== 'string') return value;
  return renameMap.get(value) ?? value;
};

const resolveNameArray = (value: unknown, renameMap: Map<string, string>): unknown => {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const next = value.map((entry) => {
    const resolved = resolveName(entry, renameMap);
    if (resolved !== entry) changed = true;
    return resolved;
  });
  return changed ? next : value;
};

/**
 * A roof part member's role names the wall it stands on: `<kind>:<wall>` (`RoofRoleKind`), then
 * `:upper`, `:set-in`, `:step` or `:plane <n>`, then `:on:<floor>` (the floor a loft piece is over,
 * `ROLE_FLOOR`), and `:<n>` (roofPart.ts).
 */
const WALL_ROLE = /^(slope|over|void|loft|knee|gable|cheek|glazing):(.*?)((?::upper|:set-in|:step|:plane \d+)?)(?::on:(.+?))?((?::\d+)?)$/;

/** The wall a roof part member's role names. */
export const roofRoleWall = (role: string): string | undefined => WALL_ROLE.exec(role)?.[2];

/** The floor a roof part member's role names (`ROLE_FLOOR`), if any. */
export const roofRoleFloor = (role: string): string | undefined => WALL_ROLE.exec(role)?.[4];

/** A roof part member's role without the floor it names: the role of the slope it was cut from. */
export const roofRoleWithoutFloor = (role: string): string => {
  const match = WALL_ROLE.exec(role);
  return match ? `${match[1]}:${match[2]}${match[3]}${match[5]}` : role;
};

/** A roof's parameters keyed by wall or naming one: edge types, slope pitches, Room position, Room over. */
type RoofWallParameters = { edges?: Record<string, unknown>; edgePitch?: Record<string, unknown>; roomPosition?: string; roomWing?: string };
const remapRoofParameters = <P extends RoofWallParameters>(p: P, namesNow: (name: string) => readonly string[]): P => {
  const keyed = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).flatMap(([wall, v]) => namesNow(wall).map((name) => [name, v])));
  return {
    ...p,
    ...(p.edges ? { edges: keyed(p.edges) } : {}),
    ...(p.edgePitch ? { edgePitch: keyed(p.edgePitch) } : {}),
    ...(p.roomPosition ? { roomPosition: namesNow(p.roomPosition)[0] ?? p.roomPosition } : {}),
    ...(p.roomWing ? { roomWing: namesNow(p.roomWing)[0] ?? p.roomWing } : {}),
  };
};

/** A bay, conservatory or roof member's tag with the walls it names renamed: its host wall, its role's wall, and its roof's parameters (a covered bay keeps its roof's). */
const remapHemieBundle = (hemie: Record<string, unknown>, renameMap: Map<string, string>): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...hemie, ...('host_wall' in hemie ? { host_wall: resolveName(hemie.host_wall, renameMap) } : {}) };
  const p = hemie.parameters as (RoofWallParameters & { coveredRoof?: RoofWallParameters }) | undefined;
  const renamed = (name: string) => [renameMap.get(name) ?? name];
  if (hemie.kind === 'roof') {
    const match = typeof hemie.role === 'string' ? WALL_ROLE.exec(hemie.role) : null;
    if (match) {
      const floor = match[4] === undefined ? '' : `:on:${renameMap.get(match[4]) ?? match[4]}`;
      next.role = `${match[1]}:${renameMap.get(match[2]) ?? match[2]}${match[3]}${floor}${match[5]}`;
    }
    if (p) next.parameters = remapRoofParameters(p, renamed);
  } else if (p?.coveredRoof) {
    next.parameters = { ...p, coveredRoof: remapRoofParameters(p.coveredRoof, renamed) };
  }
  return next;
};


/**
 * The array's extra_json with each wall it has turned off under the names `namesNow` gives it (none:
 * the wall is gone), the key gone with the last; the same object when nothing changes. The list is a
 * set the converter matches by name in every zone, so one name can become several.
 */
function withPvShadingOffNames(extra: Record<string, unknown>, namesNow: (name: string) => readonly string[]): Record<string, unknown> {
  const off = extra[PV_SHADING_OFF];
  // A list Vulcan cannot read stays for the converter to refuse (E055).
  if (!Array.isArray(off) || !off.every((name) => typeof name === 'string')) return extra;
  const next = [...new Set(off.flatMap(namesNow))];
  if (next.length === off.length && next.every((name, i) => name === off[i])) return extra;
  const { [PV_SHADING_OFF]: _before, ...rest } = extra;
  void _before;
  return next.length ? { ...rest, [PV_SHADING_OFF]: next } : rest;
}

/** The arrays whose turned-off walls change when a wall's name comes to stand for `namesNow` (a delete, a split), as updates by id. */
function pvShadingOffUpdates(elements: Iterable<Element>, namesNow: (name: string) => readonly string[]): Record<string, Partial<Element>> {
  const updates: Record<string, Partial<Element>> = {};
  for (const element of elements) {
    if (element.type !== 'OnSiteGeneration' || !element.extra_json) continue;
    const extra = withPvShadingOffNames(element.extra_json, namesNow);
    if (extra !== element.extra_json) updates[element.id] = { extra_json: extra };
  }
  return updates;
}

/** The updates when the elements `going` go: an array forgets a turned-off wall, unless a wall that stays, in any zone, has its name. */
export function pvShadingOffWithout(elements: readonly Element[], going: ReadonlySet<string>): Record<string, Partial<Element>> {
  const staying = elements.filter((element) => !going.has(element.id));
  const gone = new Set(elements.flatMap((element) => (going.has(element.id) ? [element.name] : [])));
  for (const element of staying) if (element.type === 'BuildingElementOpaque') gone.delete(element.name);
  return pvShadingOffUpdates(staying, (name) => (gone.has(name) ? [] : [name]));
}

/**
 * The updates for `from` split into itself and `pieces`: a piece is off in Close shading where `from` is, and has its
 * edge type and pitch on a fitted roof, whatever an earlier wall of its name was.
 */
export function wallSplitUpdates(elements: readonly Element[], from: string, pieces: readonly string[]): Record<string, Partial<Element>> {
  const namesNow = (name: string) => (name === from ? [from, ...pieces] : pieces.includes(name) ? [] : [name]);
  return { ...pvShadingOffUpdates(elements, namesNow), ...Object.fromEntries(elements.flatMap(({ id, extra_json }) => {
    const roof = extra_json?.hemie_bundle as { kind?: string; parameters?: RoofWallParameters } | undefined;
    if (roof?.kind !== 'roof' || (roof.parameters?.edges?.[from] ?? roof.parameters?.edgePitch?.[from]) === undefined) return [];
    return [[id, { extra_json: { ...extra_json, hemie_bundle: { ...roof, parameters: remapRoofParameters(roof.parameters!, namesNow) } } }]];
  })) };
}

const normalizedRenameEntries = (renamePlan: ElementRenameEntry[]): ElementRenameEntry[] =>
  renamePlan
    .map((entry) => ({
      ...entry,
      from: entry.from.trim(),
      to: entry.to.trim(),
    }))
    .filter((entry) => entry.from && entry.to && entry.from !== entry.to);

const groupRenameEntriesByOldName = (
  renamePlan: ElementRenameEntry[],
  elementsById?: Record<string, Element>,
): Map<string, ElementRenameEntry[]> => {
  const groups = new Map<string, ElementRenameEntry[]>();
  for (const entry of normalizedRenameEntries(renamePlan)) {
    const existing = groups.get(entry.from) ?? [];
    existing.push(entry);
    groups.set(entry.from, existing);
  }

  // Keep an identity entry for an unrenamed element that still owns an old
  // name. A unique rename target is global only when no same-name element
  // remains; otherwise references must be resolved by the owner's scope.
  if (elementsById) {
    const renamedElementIds = new Set(
      normalizedRenameEntries(renamePlan).map((entry) => entry.elementId),
    );
    for (const element of Object.values(elementsById)) {
      const name = element.name.trim();
      const entries = groups.get(name);
      if (!entries || renamedElementIds.has(element.id)) continue;
      entries.push({
        elementId: element.id,
        from: name,
        to: name,
        zoneId: element.zoneId,
        type: element.type,
      });
    }
  }

  return groups;
};

/** The names the remap asks of an element: the fields it reads are the one list of those that hold a name. */
export const collectElementReferenceNames = (element: Element): Set<string> => {
  const names = new Set<string>();
  const asked = new Map<string, string>();
  asked.get = (name) => {
    names.add(name);
    return undefined;
  };
  remapElementNameReferences(element, asked);
  return names;
};

const buildScopedNameMapForElement = (
  element: Element,
  groups: Map<string, ElementRenameEntry[]>,
  warnings: string[],
): Map<string, string> => {
  const scopedMap = new Map<string, string>();
  const referencedNames = collectElementReferenceNames(element);

  for (const [from, entries] of groups) {
    const uniqueTargets = [...new Set(entries.map((entry) => entry.to))];
    if (uniqueTargets.length === 1) {
      scopedMap.set(from, uniqueTargets[0]);
      continue;
    }

    const zoneMatches = entries.filter(
      (entry) => entry.zoneId && element.zoneId && entry.zoneId === element.zoneId,
    );
    const uniqueZoneTargets = [...new Set(zoneMatches.map((entry) => entry.to))];
    if (uniqueZoneTargets.length === 1) {
      scopedMap.set(from, uniqueZoneTargets[0]);
      continue;
    }

    if (referencedNames.has(from)) {
      warnings.push(
        `Skipped ambiguous element reference '${from}' on '${element.name || element.id}'`,
      );
    }
  }

  return scopedMap;
};

const buildPreRenameElementsById = (
  elementsById: Record<string, Element>,
  renamePlan: ElementRenameEntry[],
): Record<string, Element> => {
  const oldElementsById = { ...elementsById };
  for (const entry of normalizedRenameEntries(renamePlan)) {
    const current = oldElementsById[entry.elementId];
    oldElementsById[entry.elementId] = current
      // Its type before too: an edit that makes a wall a party wall renames it, and its windows resolve it as the wall they were on.
      ? ({ ...current, name: entry.from, type: entry.type ?? current.type, ...('zoneId' in entry ? { zoneId: entry.zoneId ?? undefined } : {}) } as Element)
      : ({
          id: entry.elementId,
          name: entry.from,
          type: entry.type ?? 'BuildingElementOpaque',
          zoneId: entry.zoneId,
          coordinates: [],
          parent_element: null,
          width: 0,
          height: 0,
          area: 0,
        } as Element);
  }
  return oldElementsById;
};

const remapDormerBundle = (
  bundle: unknown,
  renameMap: Map<string, string>,
): { bundle: unknown; changed: boolean } => {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { bundle, changed: false };
  }

  const original = bundle as Record<string, unknown>;
  const next: Record<string, unknown> = { ...original };
  let changed = false;

  for (const key of ['host_element_name', 'anchor_name', 'roof_name', 'window_name']) {
    const resolved = resolveName(original[key], renameMap);
    if (resolved !== original[key]) {
      next[key] = resolved;
      changed = true;
    }
  }

  for (const key of ['roof_names', 'cheek_wall_names']) {
    const resolved = resolveNameArray(original[key], renameMap);
    if (resolved !== original[key]) {
      next[key] = resolved;
      changed = true;
    }
  }

  return { bundle: changed ? next : bundle, changed };
};

/**
 * The element with every element name it stores renamed. The one owner of the fields that hold another
 * element's name, for a rename and for a copy (`duplicateElements`): a new one goes here (`geometryStore.storedNames.test.ts`). Two need more than a name
 * map and follow in `applyElementRenamePlanToElementsById`: an unconditioned zone's row and an array's
 * turned-off walls.
 */
export const remapElementNameReferences = (
  element: Element,
  renameMap: Map<string, string>,
  nextParent = resolveName(element.parent_element, renameMap),
  nextHost = resolveName((element as ElementWithNameRefs).host_element, renameMap),
): Element => {
  const patch: Partial<ElementWithNameRefs> = {};

  if (nextParent !== element.parent_element) {
    patch.parent_element = nextParent as string | null;
  }

  const elementWithRefs = element as ElementWithNameRefs;
  if (nextHost !== elementWithRefs.host_element) {
    patch.host_element = nextHost as string | null;
  }

  const nextSpaceHeatSystem = resolveName(elementWithRefs.space_heat_system, renameMap);
  if (nextSpaceHeatSystem !== elementWithRefs.space_heat_system) {
    patch.space_heat_system = nextSpaceHeatSystem as string | undefined;
  }

  const extraJson = element.extra_json;
  if (extraJson && typeof extraJson === 'object' && !Array.isArray(extraJson)) {
    const extraObj = extraJson as Record<string, unknown>;
    const { bundle, changed } = remapDormerBundle(extraObj.dormer_bundle, renameMap);
    if (changed) {
      patch.extra_json = {
        ...extraObj,
        dormer_bundle: bundle,
      } as Element['extra_json'];
    }
    const hemie = extraObj.hemie_bundle as Record<string, unknown> | undefined;
    if (hemie && typeof hemie === 'object') {
      const nextHemie = remapHemieBundle(hemie, renameMap);
      if (JSON.stringify(nextHemie) !== JSON.stringify(hemie)) {
        patch.extra_json = { ...(patch.extra_json ?? extraObj), hemie_bundle: nextHemie } as Element['extra_json'];
      }
    }
    const sharedInverter = resolveName(extraObj.inverter_shared_with, renameMap);
    if (sharedInverter !== extraObj.inverter_shared_with) {
      patch.extra_json = { ...(patch.extra_json ?? extraObj), inverter_shared_with: sharedInverter } as Element['extra_json'];
    }
    // The lines held with a split wall name their hosts as a save does (`HostSplitTag.held`).
    const split = extraObj.hemie_host_split as { held?: Array<Record<string, unknown>> } | undefined;
    if (split?.held) {
      const held = split.held.map((line) => {
        const extra = line.extra_json as Record<string, unknown> | undefined;
        const source = extra?.thermal_bridge_source as Record<string, unknown> | undefined;
        const hosts = source && Object.fromEntries(Object.entries(source).map(([key, value]) => [key, key.endsWith('_name') ? resolveName(value, renameMap) : value]));
        return { ...line, parent_element: resolveName(line.parent_element, renameMap), ...(hosts ? { extra_json: { ...extra, thermal_bridge_source: hosts } } : {}) };
      });
      if (JSON.stringify(held) !== JSON.stringify(split.held)) patch.extra_json = { ...(patch.extra_json ?? extraObj), hemie_host_split: { ...split, held } } as Element['extra_json'];
    }
  }

  if (Object.keys(patch).length === 0) return element;

  return {
    ...element,
    ...patch,
    _v: ((element as ElementWithNameRefs)._v ?? 0) + 1,
  } as Element;
};

export const applyElementNameMapToElementsById = (
  elementsById: Record<string, Element>,
  elementIds: string[],
  renameMap: Map<string, string>,
): { elementsById: Record<string, Element>; changed: boolean } => {
  if (renameMap.size === 0) {
    return { elementsById, changed: false };
  }

  let nextElementsById = elementsById;
  let changed = false;

  for (const elementId of elementIds) {
    const element = elementsById[elementId];
    if (!element) continue;

    const nextElement = remapElementNameReferences(element, renameMap);
    if (nextElement === element) continue;

    if (!changed) {
      nextElementsById = { ...elementsById };
      changed = true;
    }
    nextElementsById[elementId] = nextElement;
  }

  return { elementsById: nextElementsById, changed };
};

export const buildUnambiguousElementNameMap = (
  renamePlan: ElementRenameEntry[],
  elementsById: Record<string, Element>,
  _elementIds: string[],
): UnambiguousNameMapResult => {
  void _elementIds;
  const nameMap = new Map<string, string>();
  let skippedAmbiguousNameCount = 0;

  for (const [from, entries] of groupRenameEntriesByOldName(renamePlan, elementsById)) {
    const uniqueTargets = [...new Set(entries.map((entry) => entry.to))];
    if (uniqueTargets.length === 1 && uniqueTargets[0] !== from) {
      nameMap.set(from, uniqueTargets[0]);
    } else {
      skippedAmbiguousNameCount += 1;
    }
  }

  return { nameMap, skippedAmbiguousNameCount };
};

/** An element next to an unconditioned zone names the zone's row, which only a zone row's rename moves. */
const remapUnconditionedZoneReference = (element: Element, zoneRenames: Map<string, string>): Element => {
  const extra = element.extra_json as Record<string, unknown> | undefined;
  const to = typeof extra?.[ZONE_UNCONDITIONED] === 'string' ? zoneRenames.get(extra[ZONE_UNCONDITIONED] as string) : undefined;
  if (to === undefined) return element;
  return { ...element, extra_json: { ...extra, [ZONE_UNCONDITIONED]: to }, _v: ((element as ElementWithNameRefs)._v ?? 0) + 1 } as Element;
};

const WALL_TYPES: ReadonlySet<string | undefined> = new Set(['BuildingElementOpaque', 'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple']);

/** An array's turned-off walls: a name two walls hold (in two zones) becomes the names of both, also where one is now of another type. */
const remapPvShadingOff = (element: Element, groups: Map<string, ElementRenameEntry[]>, elementsById: Record<string, Element>): Element => {
  if (element.type !== 'OnSiteGeneration' || !element.extra_json) return element;
  const extra = withPvShadingOffNames(element.extra_json, (name) => {
    const held = groups.get(name) ?? [];
    const walls = held.filter((entry) => WALL_TYPES.has(entry.type) || WALL_TYPES.has(elementsById[entry.elementId]?.type));
    const now = (walls.length ? walls : held).map((entry) => entry.to);
    return now.length ? now : [name];
  });
  return extra === element.extra_json ? element : { ...element, extra_json: extra, _v: (element._v ?? 0) + 1 };
};

export const applyElementRenamePlanToElementsById = (
  elementsById: Record<string, Element>,
  elementIds: string[],
  renamePlan: ElementRenameEntry[],
): RenamePlanResult => {
  const groups = groupRenameEntriesByOldName(renamePlan, elementsById);
  if (groups.size === 0) {
    return { elementsById, changed: false, warnings: [] };
  }

  let nextElementsById = elementsById;
  let changed = false;
  const warnings: string[] = [];
  const oldElementsById = buildPreRenameElementsById(elementsById, renamePlan);
  const renameTargetById = new Map(
    normalizedRenameEntries(renamePlan).map((entry) => [entry.elementId, entry.to]),
  );
  const zoneRenames = new Map(normalizedRenameEntries(renamePlan).flatMap((entry) => {
    const row = elementsById[entry.elementId];
    return row?.type === 'System' && row.subcategory === ZONE_UNCONDITIONED ? [[entry.from, entry.to] as const] : [];
  }));
  // A host keeps its links whatever its type is now: a wall made a party wall is no parent to
  // `createParentElementLookup`, and its windows still follow its name when it is made external again.
  const byOldName = createElementNameLookup(Object.values(oldElementsById));
  const oldParentOf = createParentElementLookup(Object.values(oldElementsById));
  const resolveOldParent = (child: Element) => oldParentOf(child)
    ?? byOldName(child.parent_element, child.type === 'Vents' || child.type === 'MechanicalVentilation' ? undefined : child.zoneId);
  const resolveOldHost = createElementNameLookup(
    Object.values(oldElementsById).filter((candidate) =>
      candidate.type === 'BuildingElementOpaque' || candidate.type === 'BuildingElementTransparent',
    ),
  );

  for (const elementId of elementIds) {
    const element = elementsById[elementId];
    if (!element) continue;

    const scopedNameMap = buildScopedNameMapForElement(element, groups, warnings);
    const oldElement = oldElementsById[elementId] ?? element;
    const parent = resolveOldParent(oldElement);
    const host = oldElement.type === 'MechanicalVentilationTerminal'
      ? resolveOldHost(oldElement.host_element) ?? byOldName(oldElement.host_element)
      : undefined;
    const remapped = remapPvShadingOff(remapUnconditionedZoneReference(remapElementNameReferences(
      element,
      scopedNameMap,
      parent ? renameTargetById.get(parent.id) ?? parent.name : element.parent_element,
      host ? renameTargetById.get(host.id) ?? host.name : (element as ElementWithNameRefs).host_element,
    ), zoneRenames), groups, elementsById);
    const nextElement = renameTargetById.has(elementId) ? keyZoneByRowName(remapped) : remapped;
    if (nextElement === element) continue;

    if (!changed) {
      nextElementsById = { ...elementsById };
      changed = true;
    }
    nextElementsById[elementId] = nextElement;
  }

  return { elementsById: nextElementsById, changed, warnings };
};
