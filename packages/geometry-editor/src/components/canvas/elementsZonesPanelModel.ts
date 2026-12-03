// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { shownErrorText } from '../../lib/jsonTypes';
import type { Element, Floor } from '../../geometry/types';
import type { HostValidationFindings, MissingElement, ValidationIssue, ValidationResult } from '../../geometry/validation/types';
import { getElementTypeDisplayName } from '../../lib/displayNames';
import { fixedBySpaceLabels, globalSettingsFieldOf, onZoneNotDrawn, isNoHeatSourceLinkError, itemField, childPointer } from '../../lib/buildErrorDisplay';
import { EPC_FORM_LABELS, REQUIRED_SETTINGS_LABELS } from '../../lib/globalSettingsValidation';
import { HEMIE_AGE_BAND, HEMIE_AIR_TEST_LABELS, HEMIE_NATION, hemieConstructionSetting, hemieConstructionTypeLabel } from '../../lib/hemieFabric';

/** A construction type's Global Settings field: `HEMIE_construction_<type>`. */
const HEMIE_CONSTRUCTION_PREFIX = hemieConstructionSetting('');
import type { IssueTarget } from '../../lib/issueTarget';
import type { BuildErrorItem } from '../../types/buildErrors';
import { getElementCanvasFloorZValue, isElementOnActiveCanvasFloor } from '../../lib/elementCanvasFloor';
import { getDormerAnchorName, getDormerBundleInfo } from '../../lib/dormerGeometry';
import { THERMAL_BRIDGE_ELEMENT_TYPES } from '../../lib/elementTypeMetadata';

export type ElementsPanelEntry = {
  representative: Element;
  memberIds: string[];
  members: Element[];
  isDormerBundle: boolean;
};

/**
 * The Elements panel's rows: one per element, and one for a dormer's members. A target that takes its thermal
 * bridges from the age band (`hideBridges`) shows no bridge rows.
 */
export function panelElementEntries(
  elementIds: readonly string[],
  elementsById: Readonly<Record<string, Element>>,
  hideBridges: boolean,
): ElementsPanelEntry[] {
  const entries: ElementsPanelEntry[] = [];
  const seenBundles = new Set<string>();
  for (const id of elementIds) {
    const element = elementsById[id];
    if (!element) continue;
    if (hideBridges && THERMAL_BRIDGE_ELEMENT_TYPES.has(element.type)) continue;
    const bundleInfo = getDormerBundleInfo(element);
    if (!bundleInfo) {
      entries.push({ representative: element, memberIds: [element.id], members: [element], isDormerBundle: false });
      continue;
    }
    if (seenBundles.has(bundleInfo.bundle_id)) continue;
    seenBundles.add(bundleInfo.bundle_id);
    const members = elementIds
      .map((elementId) => elementsById[elementId])
      .filter((candidate): candidate is Element => !!candidate && getDormerBundleInfo(candidate)?.bundle_id === bundleInfo.bundle_id);
    const anchorName = getDormerAnchorName(element) ?? element.name;
    const representative = members.find((candidate) => candidate.name === anchorName)
      ?? members.find((candidate) => getDormerBundleInfo(candidate)?.role === 'front-wall-anchor')
      ?? element;
    entries.push({ representative, memberIds: members.map((member) => member.id), members, isDormerBundle: true });
  }
  return entries;
}

/**
 * The element's first error that stops the energy run: its check's (`checked`), less what the host adds (`host`: the
 * overheating issues and the warnings overheating blocks on, which stop overheating only and have their own rows).
 * An element the host flags takes its own check without them (`own`, the store's `validateElementOwn`).
 */
export function energyEditorIssue(
  element: Element,
  checked: (element: Element) => ValidationResult,
  host: HostValidationFindings | null | undefined,
  own: (element: Element) => ValidationResult,
): ValidationIssue | null {
  if (element.isPlaceholder) return null;
  const result = checked(element);
  if (!result.hasIssues) return null;
  const flagged = !!host?.elements?.[element.id]?.length || !!host?.blockingWarnings?.length;
  return (flagged ? own(element) : result).issues[0] ?? null;
}

/**
 * The elements the energy run blockers are on, as the Elements panel files them (`preflightDestination`): an element
 * with one of these rows shows its error there, so it is not an editor-only row as well. The run control and the
 * panel both read this, so they count the same rows.
 */
export function energyBlockerElementIds(
  rows: readonly Parameters<typeof preflightDestination>[0][],
  toAddPaths: readonly string[],
): Set<string> {
  return new Set(rows.flatMap((row) => {
    const destination = preflightDestination(row, toAddPaths);
    return destination.group === 'element' ? [destination.elementId] : [];
  }));
}

/**
 * The rows with an error that no energy run blocker names: what only the editor finds (`energyEditorIssue`). Each
 * one stops the energy run as a Run blockers row does, and counts once (a dormer is one row). The Elements panel's
 * red count and the host's run control both read this.
 */
export function editorOnlyErrorEntries(
  entries: readonly ElementsPanelEntry[],
  issueOf: (element: Element) => ValidationIssue | null,
  onEnergyBlockerRows: ReadonlySet<string>,
): { entry: ElementsPanelEntry; element: Element; issue: ValidationIssue }[] {
  return entries.flatMap((entry) => {
    if (entry.memberIds.some((id) => onEnergyBlockerRows.has(id))) return [];
    for (const element of entry.members) {
      const issue = issueOf(element);
      if (issue) return [{ entry, element, issue }];
    }
    return [];
  });
}

export type ElementsPanelEntrySummary = {
  key: string;
  validation: ValidationResult;
  hasComparisonInfo: boolean;
  elementFloorZ: number;
  isCurrentFloor: boolean;
};

export type ElementsPanelSelection =
  | { type: 'zone' | 'element' | 'global' | 'dormer'; id: string; isPlaceholder?: boolean }
  | null;

export function getElementEntryKey(entry: Pick<ElementsPanelEntry, 'memberIds'>): string {
  return entry.memberIds.join(':');
}

export function hasSelectedEntryMember(
  entry: Pick<ElementsPanelEntry, 'memberIds'>,
  selectedElementIdSet: ReadonlySet<string>,
): boolean {
  return entry.memberIds.some((id) => selectedElementIdSet.has(id));
}

export function areAllEntryMembersSelected(
  entry: Pick<ElementsPanelEntry, 'memberIds'>,
  selectedElementIdSet: ReadonlySet<string>,
): boolean {
  return entry.memberIds.every((id) => selectedElementIdSet.has(id));
}

export function removeEntryMembersFromSelection(
  selectedElementIds: readonly string[],
  entry: Pick<ElementsPanelEntry, 'memberIds'>,
): string[] {
  const memberIdSet = new Set(entry.memberIds);
  return selectedElementIds.filter((id) => !memberIdSet.has(id));
}

export function getElementEntrySelectionState(
  entry: Pick<ElementsPanelEntry, 'memberIds'>,
  selection: ElementsPanelSelection,
  selectedElementIdSet: ReadonlySet<string>,
  dormerBundleId: string | null,
): boolean {
  return (
    ((selection?.type === 'element' || selection?.type === 'global') && entry.memberIds.includes(selection.id)) ||
    (selection?.type === 'dormer' && dormerBundleId === selection.id) ||
    hasSelectedEntryMember(entry, selectedElementIdSet)
  );
}

export function sortElementEntriesForCurrentFloor(
  entries: readonly ElementsPanelEntry[],
  currentFloorZ: number,
  floors: Floor[],
): ElementsPanelEntry[] {
  return [...entries].sort((entryA, entryB) => {
    const isCurrentFloorA = isElementOnActiveCanvasFloor(entryA.representative, currentFloorZ, floors);
    const isCurrentFloorB = isElementOnActiveCanvasFloor(entryB.representative, currentFloorZ, floors);
    if (isCurrentFloorA && !isCurrentFloorB) return -1;
    if (!isCurrentFloorA && isCurrentFloorB) return 1;
    return 0;
  });
}

export function summarizeElementEntry(
  entry: ElementsPanelEntry,
  {
    currentFloorZ,
    elementHasComparisonInfo,
    floors,
    getValidation,
  }: {
    currentFloorZ: number;
    elementHasComparisonInfo: (element: Element) => boolean;
    floors: Floor[];
    getValidation: (element: Element) => ValidationResult;
  },
): ElementsPanelEntrySummary {
  const validation = entry.members.reduce(
    (acc, member) => {
      const next = getValidation(member);
      if (next.hasIssues) {
        acc.hasIssues = true;
        acc.issues.push(...next.issues);
      }
      if (next.hasWarnings) {
        acc.hasWarnings = true;
        acc.warnings.push(...next.warnings);
      }
      return acc;
    },
    { hasIssues: false, hasWarnings: false, issues: [] as ValidationIssue[], warnings: [] as ValidationIssue[] },
  );

  return {
    key: getElementEntryKey(entry),
    validation,
    hasComparisonInfo: entry.members.some((member) => elementHasComparisonInfo(member)),
    elementFloorZ: getElementCanvasFloorZValue(entry.representative, floors) ?? 0,
    isCurrentFloor: isElementOnActiveCanvasFloor(entry.representative, currentFloorZ, floors),
  };
}

/** The missing-element words that are not a plain thing to add on their own. */
const PLAIN_MISSING_LABELS: Readonly<Record<string, string>> = {
  'Mechanical ventilation': 'Ventilation system',
  'Other outlet': 'Hot water tap',
  Fabric: 'Wall, floor or roof',
  'Space cooling': 'Space cooling system',
  Primary: 'Primary pipework',
};

/**
 * A To add row's words: the thing to add, and the detail that tells two rows apart (the unit a
 * duct run serves, a Part F shortfall). The rule's message stays the row's tooltip.
 */
export function missingElementLabel(missing: MissingElement): { label: string; detail: string | undefined } {
  const typeName = getElementTypeDisplayName(missing.type);
  // A Part F shortfall names the rule's figures; its row adds the element type.
  const partF = missing.path.startsWith('/InfiltrationVentilation/') && missing.path !== '/InfiltrationVentilation/MechanicalVentilation';
  if (partF || missing.type === 'MechanicalVentilationDuctwork') {
    return { label: missing.type === 'MechanicalVentilationDuctwork' ? 'Ductwork' : typeName, detail: missing.pillQualifier };
  }
  const qualifier = missing.pillQualifier;
  return { label: qualifier ? (PLAIN_MISSING_LABELS[qualifier] ?? qualifier) : typeName, detail: undefined };
}

/**
 * Whether a run blocker at `blockerPath` is the To add row at `missingPath`: the same path, or
 * inside it (`/HotWaterSource/hw cylinder`). The FHS shower-or-bath row is the converter's
 * `/HotWaterDemand/Shower` (E_FHS_NO_SHOWER_OR_BATH).
 */
export function blockerIsToAddRow(missingPath: string, blocker: Pick<BuildErrorItem, 'path' | 'message' | 'keyword' | 'code'>): boolean {
  // A section's "required child" error is about that child (`/HotWaterDemand` lacking `Other`; the model lacking `HotWaterSource`).
  const child = itemField(blocker);
  const blockerPath = child ? childPointer(blocker.path ?? '', child) : blocker.path;
  if (!blockerPath) return false;
  if (blockerPath === missingPath || blockerPath.startsWith(`${missingPath}/`)) return true;
  // A failed FHS run's Part F error (preflight_diagnostics.rs) is the ventilation's rows.
  if (blockerPath === '/part_f') return missingPath.startsWith('/InfiltrationVentilation/');
  // A heating or hot water link with no heat source in the model is the "Heat source" row, which adds one.
  if (missingPath === '/HeatSourceWet') return isNoHeatSourceLinkError(blocker);
  return missingPath === '/HotWaterDemand/ShowerOrBath' && blockerPath === '/HotWaterDemand/Shower';
}

/** A To add row whose element is drawn (fabric): it starts the wall tool, as the empty model's "Draw the walls" does. */
export const toAddDraws = (missing: Pick<MissingElement, 'type'>): boolean => missing.type === 'BuildingElementOpaque';

/** Where a run blocker shows in the Elements panel: every blocker has exactly one place. */
export type PreflightDestination =
  | { group: 'element'; elementId: string }
  | { group: 'toAdd'; path: string }
  | { group: 'dwelling'; field: string }
  | { group: 'zone'; action: 'labels' | 'draw' | 'select'; zoneId: string | undefined }
  | { group: 'model' };

/** What carrying out a To add row or a {@link PreflightDestination} needs from the surface that shows it. */
export interface DestinationHooks {
  /** The store action that adds what a To add row lacks. */
  addMissingElement: (missing: MissingElement, near: { x: number; y: number; z: number }) => string;
  near: () => { x: number; y: number; z: number };
  /** Starts the wall tool; without it, a row that draws has no action. */
  drawWalls?: () => void;
  openSettingsField: (field: string) => void;
  openSpaceLabeller: (zoneId: string) => void;
  goTo: (target: { elementId?: string; zoneId?: string }) => void;
  /** Runs before the action (the File bar closes its list). */
  before?: () => void;
}

/**
 * A To add row's action: draw the walls for fabric, else add the element. A failure shows as an alert and leaves
 * nothing behind (the store removes its placeholder). Null when the row has nothing to do here.
 */
export function toAddAction(missing: MissingElement, hooks: Pick<DestinationHooks, 'addMissingElement' | 'near' | 'drawWalls' | 'before'>): (() => void) | null {
  const { drawWalls, before } = hooks;
  if (toAddDraws(missing)) return drawWalls ? () => { before?.(); drawWalls(); } : null;
  return () => {
    before?.();
    try {
      hooks.addMissingElement(missing, hooks.near());
    } catch (error) {
      console.error(error);
      alert(shownErrorText(error, 'The element was not added. Try again.'));
    }
  };
}

/**
 * Carries out a run blocker's {@link PreflightDestination}, the same from the Elements panel and the File bar's Run
 * blockers list. Null when it has nowhere to go: a Model row, a zone row with no zone, drawing with no wall tool.
 */
export function destinationAction(
  destination: PreflightDestination,
  missingElements: readonly MissingElement[],
  zones: readonly { id: string; isPlaceholder?: boolean }[],
  hooks: DestinationHooks,
): (() => void) | null {
  const { before } = hooks;
  switch (destination.group) {
    case 'element': return () => { before?.(); hooks.goTo({ elementId: destination.elementId }); };
    case 'dwelling': return () => { before?.(); hooks.openSettingsField(destination.field); };
    case 'toAdd': {
      const missing = missingElements.find((candidate) => candidate.path === destination.path);
      return missing ? toAddAction(missing, hooks) : null;
    }
    case 'zone': {
      if (destination.action === 'draw') return hooks.drawWalls ? () => { before?.(); hooks.drawWalls!(); } : null;
      const zoneId = destination.zoneId ?? zones.find((zone) => !zone.isPlaceholder)?.id;
      if (!zoneId) return null;
      if (destination.action === 'labels') return () => { before?.(); hooks.openSpaceLabeller(zoneId); };
      return () => { before?.(); hooks.goTo({ zoneId }); };
    }
    case 'model': return null;
  }
}

/**
 * The panel row a run blocker (a Build Error row that stops the run) shows on: its element's row,
 * the To add row for the same model path, a Dwelling row at its Global Settings field, a Zone
 * row (the space labels, drawing the walls, or the zone), or else a Model row with its message.
 */
export function preflightDestination(
  row: { item: Pick<BuildErrorItem, 'code' | 'path' | 'message' | 'keyword'>; target: Pick<IssueTarget, 'elementId' | 'zoneId' | 'noZoneDrawn'> },
  toAddPaths: readonly string[],
): PreflightDestination {
  const { item, target } = row;
  // The no-heat-source link error names the linking system, but its fix is the "Heat source" To add row.
  if (isNoHeatSourceLinkError(item) && toAddPaths.includes('/HeatSourceWet')) return { group: 'toAdd', path: '/HeatSourceWet' };
  if (target.elementId) return { group: 'element', elementId: target.elementId };
  const toAdd = toAddPaths.find((path) => blockerIsToAddRow(path, item));
  if (toAdd) return { group: 'toAdd', path: toAdd };
  if (onZoneNotDrawn(item, target)) return { group: 'zone', action: 'draw', zoneId: undefined };
  if (fixedBySpaceLabels(item)) return { group: 'zone', action: 'labels', zoneId: target.zoneId };
  const field = globalSettingsFieldOf(item.path, item);
  if (field) return { group: 'dwelling', field };
  if (target.zoneId) return { group: 'zone', action: 'select', zoneId: target.zoneId };
  return { group: 'model' };
}

/**
 * Whether the run blockers only say what the model still lacks: each goes to a To add row or to drawing the walls, or
 * no zone is drawn yet (every row of an empty plan follows from it). An unfinished draft, not a failed check.
 */
export function blockersOnlyAskToAdd(
  rows: readonly Parameters<typeof preflightDestination>[0][],
  toAddPaths: readonly string[],
): boolean {
  return rows.length > 0 && rows.every((row) => {
    if (row.target.noZoneDrawn) return true;
    const destination = preflightDestination(row, toAddPaths);
    return destination.group === 'toAdd' || (destination.group === 'zone' && destination.action === 'draw');
  });
}

/** Global Settings fields the generic labels do not name: HEM:EPC's age band, nation and constructions. */
const HEMIE_FIELD_LABELS: Readonly<Record<string, string>> = { [HEMIE_AGE_BAND]: 'Age band', [HEMIE_NATION]: 'Nation', ...HEMIE_AIR_TEST_LABELS };

/**
 * A Dwelling row's words for its Global Settings field, as the form names it. A field no label
 * names reads as "A Global Settings value": a row never shows an internal key.
 */
export function dwellingFieldLabel(field: string, epcForm: boolean): string {
  const construction = field.startsWith(HEMIE_CONSTRUCTION_PREFIX) ? hemieConstructionTypeLabel(field.slice(HEMIE_CONSTRUCTION_PREFIX.length)) : undefined;
  return (epcForm ? EPC_FORM_LABELS[field] : undefined)
    ?? REQUIRED_SETTINGS_LABELS[field]?.replace(/ \([^)]*\)$/, '')
    ?? HEMIE_FIELD_LABELS[field]
    ?? construction
    ?? 'A Global Settings value';
}
