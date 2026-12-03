// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { getDormerBundleInfo, getDormerBundleName } from './dormerGeometry';
import { getHemieBundle, isHemieBundleAnchor } from './hemieBundles';

/**
 * How a bay, conservatory or dormer shows on the plan. Its members are drawn by construction:
 * they meet their wall, and they carry one label for the part, not one each.
 */
export interface PartOnPlan {
  key: string;
  name: string;
  anchor: Element;
  members: Element[];
}

/** The part an element belongs to, keyed by kind and bundle; roof parts keep a label per slope. */
function partKey(element: Element): { key: string; anchor: boolean } | null {
  const tag = getHemieBundle(element);
  if (tag && tag.kind !== 'roof') return { key: `${tag.kind}:${tag.bundle_id}`, anchor: isHemieBundleAnchor(tag) };
  const dormer = getDormerBundleInfo(element);
  return dormer ? { key: `dormer:${dormer.bundle_id}`, anchor: dormer.role === 'front-wall-anchor' } : null;
}

/** Every part with its front (anchor), by key. A part with no front is not listed: its members keep their own labels. */
export function partsOnPlan(elements: Iterable<Element>): Map<string, PartOnPlan> {
  const groups = new Map<string, { anchor?: Element; members: Element[] }>();
  for (const element of elements) {
    const part = partKey(element);
    if (!part) continue;
    const group = groups.get(part.key) ?? { members: [] };
    group.members.push(element);
    if (part.anchor) group.anchor = element;
    groups.set(part.key, group);
  }
  const parts = new Map<string, PartOnPlan>();
  for (const [key, { anchor, members }] of groups) {
    if (!anchor) continue;
    const name = getHemieBundle(anchor)?.bundle_name ?? getDormerBundleName(anchor) ?? anchor.name;
    parts.set(key, { key, name, anchor, members });
  }
  return parts;
}

/** The listed part an element is a member of. */
export function partOf(element: Element, parts: ReadonlyMap<string, PartOnPlan>): PartOnPlan | undefined {
  const key = partKey(element)?.key;
  return key ? parts.get(key) : undefined;
}

type PlanSelection = { type: string; id: string } | null | undefined;

/**
 * A part is selected whole when every member is selected (a click on any member selects them all)
 * or, for a dormer, when the dormer is the selection. The front alone, or the front with an
 * unrelated element, is not the part. The one rule for the label, the glass colour and the paint order.
 */
export function isWholePartSelected(part: PartOnPlan, selection: PlanSelection, selectedIds: readonly string[]): boolean {
  if (selection?.type === 'dormer' && getDormerBundleInfo(part.anchor)?.bundle_id === selection.id) return true;
  return part.members.every((member) => selectedIds.includes(member.id));
}

/** The member that carries the part's label on a storey: its front, or the first member on that storey. */
function partLabelCarrier(part: PartOnPlan, onStorey: (element: Element) => boolean): Element | undefined {
  return onStorey(part.anchor) ? part.anchor : part.members.find(onStorey);
}

/**
 * Which label an element carries: `own` (not in a part, or a member opened on its own), `part`
 * (the part's one label sits on its front, or on a member of the storey shown when the front is
 * on another), or `none` (another member of the part).
 */
export function partLabelOwner(
  element: Element,
  parts: ReadonlyMap<string, PartOnPlan>,
  selection: PlanSelection,
  selectedIds: readonly string[],
  onStorey: (element: Element) => boolean = () => true,
): 'own' | 'part' | 'none' {
  const part = partOf(element, parts);
  if (!part) return 'own';
  if (selectedIds.includes(element.id) && !isWholePartSelected(part, selection, selectedIds)) return 'own';
  return partLabelCarrier(part, onStorey)?.id === element.id ? 'part' : 'none';
}

/** The part's label reads its name and, where it has a floor, the floor area. */
export function partLabelElement(part: PartOnPlan): Element {
  const floor = part.members.find((member) => getHemieBundle(member)?.role === 'floor');
  return floor
    ? { ...floor, name: part.name }
    : { ...part.anchor, name: part.name, coordinates: [] };
}

/** A part's glazing keeps the glass colour while its whole part is selected, so a selected conservatory still reads as glass. */
export function isGlassOfSelectedPart(
  element: Element,
  wholeSelectedPartKeys: ReadonlySet<string>,
  selectionId: string | undefined,
): boolean {
  if (element.type !== 'BuildingElementTransparent' || element.id === selectionId) return false;
  const key = partKey(element)?.key;
  return !!key && wholeSelectedPartKeys.has(key);
}

/** The keys of the parts selected whole. */
export function wholeSelectedPartKeys(
  parts: ReadonlyMap<string, PartOnPlan>,
  selection: PlanSelection,
  selectedIds: readonly string[],
): Set<string> {
  return new Set([...parts.values()].flatMap((part) => (isWholePartSelected(part, selection, selectedIds) ? [part.key] : [])));
}

/** Glazing on a wall reads as glass on the plan: a pale band in its colour under its line. */
export function glazingBand(element: Element): { width: number; opacity: number } | null {
  return element.type === 'BuildingElementTransparent' ? { width: 12, opacity: 0.35 } : null;
}
