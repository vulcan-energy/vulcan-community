// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { shownErrorText } from '../../lib/jsonTypes';
import { showNotice } from '../../lib/undoToast';
import { selectionForElement } from '../../lib/drawnElementSelection';
import type { Element, ElementType, Floor, Zone } from '../../geometry/types';
import type { ModelCheck, ModelChecks, StepAsks } from '../../geometry/validation/validateElement';
import type { HostValidationFindings, MissingElement, ValidationIssue, ValidationResult } from '../../geometry/validation/types';
import { getElementTypeDisplayName } from '../../lib/displayNames';
import { fixedBySpaceLabels, globalSettingsFieldOf, onZoneNotDrawn, isNoHeatSourceLinkError, itemField, presetBlockerLocation, presetBlockers, presetBlockerText, type DisplayBuildErrorRow, type PresetAsked, type PresetTarget } from '../../lib/buildErrorDisplay';
import { openFabricPresetRow } from '../../lib/fieldSource';
import { EPC_FORM_LABELS, GLOBAL_SETTINGS_FIELD_ORDER, REQUIRED_SETTINGS_LABELS, type GlobalSettingsFieldIssue } from '../../lib/globalSettingsValidation';
import { HEMIE_AGE_BAND, HEMIE_AIR_TEST_LABELS, HEMIE_NATION, hemieConstructionSetting, hemieConstructionTypeLabel } from '../../lib/hemieFabric';

/** A construction type's Global Settings field: `HEMIE_construction_<type>`. */
const HEMIE_CONSTRUCTION_PREFIX = hemieConstructionSetting('');
import { childPointer, type IssueTarget } from '../../lib/issueTarget';
import type { BuildErrorItem, IssueFix } from '../../types/buildErrors';
import { blockerIssue, type ActionIssue } from '../../lib/elementIssueActions';
import { getElementCanvasFloorZValue, isElementOnActiveCanvasFloor } from '../../lib/elementCanvasFloor';
import { getDormerAnchorName, getDormerBundleInfo, getDormerBundleName } from '../../lib/dormerGeometry';
import { getHemieBundle, getHemieBundleMembers, isHemieBundleAnchor } from '../../lib/hemieBundles';
import { ROOF_PART_FIELD_KEYS } from '../../lib/roofPart';
import { compactElementMessage } from '../../geometry/validation/types';
import { TREATED_FLOOR_AREA_FIELD } from '../../lib/spaceLabelDerivation';
import { isFixSentence } from '../../lib/fixSentence';
import { ecaasOnlyProductLabels, ecaasOnlyProductMessage } from '../../geometry/validation/ecaasOnlyProducts';
import { ELEMENT_TYPE_ORDER, THERMAL_BRIDGE_ELEMENT_TYPES } from '../../lib/elementTypeMetadata';

/** A conservatory part's own field a converter error names: the part editor opens at it (`Unheated space type`). */
const CONSERVATORY_PART_FIELD_KEYS: ReadonlySet<string> = new Set(['unheated_space_type']);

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

/** A system's ECaaS-only product: its check only warns, as ECaaS can still take the model, but the run stops on it. */
function ecaasOnlyIssue(element: Element): ValidationIssue | null {
  const labels = element.type === 'System' && !element.isPlaceholder ? ecaasOnlyProductLabels(element.extra_json) : [];
  return labels.length ? { message: ecaasOnlyProductMessage(labels), fieldKey: 'extra_json', source: 'geometry' } : null;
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

/**
 * Save's verdict: the rows of the model's one check (`modelChecks`) that stop the run, as Save keeps them beside the
 * model for Scenarios and the Node tools. An element gives one row per Elements panel row, as the run control lists it
 * (`editorOnlyErrorEntries`; a dormer's names the member that is not its own front); then each zone and space label error, and each To add row the run needs. The engine owns
 * Part F (`toAddBlocksRun`), so its rows are left to the run.
 */
export function savedVerdictRows(
  model: { elementIds: readonly string[]; elementsById: Readonly<Record<string, Element>>; zones: readonly Zone[] },
  checks: ModelChecks,
  hideBridges: boolean,
): { location: string; message: string }[] {
  const firstIssue = new Map<string, ValidationIssue>();
  for (const check of checks.issues) {
    if (check.subject === 'element' && check.id && !firstIssue.has(check.id)) {
      firstIssue.set(check.id, { message: check.message, fieldKey: check.fieldKey, source: check.source });
    }
  }
  return [
    ...editorOnlyErrorEntries(panelElementEntries(model.elementIds, model.elementsById, hideBridges), (element) => firstIssue.get(element.id) ?? null, new Set())
      .map(({ entry, element, issue }) => ({
        location: [(entry.isDormerBundle ? getDormerBundleName(entry.representative) : null) || entry.representative.name,
          ...(element !== entry.representative ? [element.name] : [])].join(' › '),
        message: compactElementMessage(issue.message, element) })),
    ...checks.issues.flatMap((check) => check.subject === 'zone' ? [{ location: check.name || 'Zone', message: check.message }]
      : check.subject === 'spaceLabel' ? [{ location: 'Space labels', message: check.message }] : []),
    ...checks.missingElements.filter((missing) => toAddBlocksRun(missing, true)).map((missing) => ({
      location: missing.elementName ?? model.zones.find((zone) => zone.id === missing.zoneId)?.name ?? 'To add', message: missing.message })),
  ];
}

export type ElementsPanelEntrySummary = {
  key: string;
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

const typeRank = (type: string) => (ELEMENT_TYPE_ORDER as readonly string[]).indexOf(type);

/** The current storey's elements first (the others fade), then by type. */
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
    // Then by type, so a step lists its walls, then its windows, as the type picker orders them.
    return typeRank(entryA.representative.type) - typeRank(entryB.representative.type);
  });
}

export function summarizeElementEntry(
  entry: ElementsPanelEntry,
  {
    currentFloorZ,
    elementHasComparisonInfo,
    floors,
  }: {
    currentFloorZ: number;
    elementHasComparisonInfo: (element: Element) => boolean;
    floors: Floor[];
  },
): ElementsPanelEntrySummary {
  return {
    key: getElementEntryKey(entry),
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
  // FHS's lighting check names no zone (preflight_diagnostics.rs `fhs_lighting`): it is every zone's Lighting row.
  if (blocker.code === 'fhs_lighting') return /^\/Zone\/[^/]+\/Lighting$/.test(missingPath);
  // A heating or hot water link with no heat source in the model is the "Heat source" row, which adds one.
  if (missingPath === '/HeatSourceWet') return isNoHeatSourceLinkError(blocker);
  return missingPath === '/HotWaterDemand/ShowerOrBath' && blockerPath === '/HotWaterDemand/Shower';
}

type RunBlockerItem = Readonly<{ item: Pick<BuildErrorItem, 'path' | 'message' | 'keyword' | 'code'> & Partial<Pick<BuildErrorItem, 'source'>> }>;

/** A Part F To add row: the editor's estimate of the ventilation Part F asks for (`partFContext`, the space labels). */
const partFRow = (missing: MissingElement) => missing.path.startsWith('/InfiltrationVentilation/');

/**
 * Whether a To add row stops the run by its own rule. The engine owns Part F (it reads the room counts from the
 * model's settings, which can differ from the space labels the editor's estimate reads): once the engine has checked
 * the model, a Part F row stops the run only as the engine's own `/part_f` blocker.
 */
export const toAddBlocksRun = (missing: MissingElement, engineChecked: boolean): boolean =>
  !!missing.blocksRun && !(engineChecked && partFRow(missing));

/**
 * The Global Settings values the run needs (`unsetSettingsRows`, errors) that no run blocker names. The converter
 * asks for them after its other steps, so a standing conversion error hides them. With no conversion error the
 * converter has asked for them already (the engine checks only a model the converter passed), and none is added.
 */
export const settingsRunBlockers = (unset: readonly GlobalSettingsFieldIssue[], blockers: readonly RunBlockerItem[]): GlobalSettingsFieldIssue[] => {
  if (!blockers.some((blocker) => blocker.item.source !== 'engine_preflight')) return [];
  const named = new Set(blockers.map((blocker) => globalSettingsFieldOf(blocker.item.path, blocker.item)));
  return unset.filter((row) => row.severity === 'error' && !named.has(row.key));
};

/** A To add row whose element is drawn (fabric): it starts the wall tool, as the empty model's "Draw the walls" does, or its own (the roof). */
const toAddDraws = (missing: Pick<MissingElement, 'type'>): boolean => missing.type === 'BuildingElementOpaque';

/** A Zone row's action: the Space Labeller, a drawing tool (the walls, the door, the roof), or the zone. */
export type ZoneAction = 'labels' | 'draw' | 'door' | 'roof' | 'select';

/** The drawing tool each drawing Zone action starts. */
const DRAW_TOOL = { draw: 'line', door: 'door', roof: 'roof' } as const;

/** Where a run blocker shows in the Elements panel: every blocker has exactly one place. */
export type PreflightDestination =
  | { group: 'element'; elementId: string; fieldKey?: string }
  /** `missing`: the To add row itself, where the caller has it (two rows can share a path). */
  | { group: 'toAdd'; path: string; missing?: MissingElement }
  | { group: 'dwelling'; field: string }
  /** A preset's row in the Fabric tab. */
  | { group: 'preset'; row: string; id: string | null }
  /** `fieldKey`: the zone's field a select goes to; `spaceLabelIds`: the labels a Space Labeller row is about (the first opens). */
  | { group: 'zone'; action: ZoneAction; zoneId: string | undefined; fieldKey?: string; spaceLabelIds?: readonly string[] }
  | { group: 'model' };

/** What carrying out a To add row or a {@link PreflightDestination} needs from the surface that shows it. */
export interface DestinationHooks {
  /** The store action that adds what a To add row lacks: null when the store refused it (it says why). */
  addMissingElement: (missing: MissingElement, near: { x: number; y: number; z: number }) => string | null;
  near: () => { x: number; y: number; z: number };
  /** Starts a drawing tool: the walls (`line`), the Door tool or the Roof tool. Without it, a row that draws has no action. */
  draw?: (tool: 'line' | 'door' | 'roof') => void;
  openSettingsField: (field: string) => void;
  /** Opens the Space Labeller: at the label, on its storey, where the row names one (`openSpaceLabellerAt`). Gives the zone it opened. */
  openSpaceLabeller: (zoneId: string, spaceLabelId?: string) => string;
  goTo: (target: { elementId?: string; zoneId?: string; fieldKey?: string }) => void;
  /** Runs before the action (the File bar closes its list). */
  before?: () => void;
}

/**
 * A To add row's action: draw the walls for fabric, else add the element. A failure shows as an alert and leaves
 * nothing behind (the store removes its placeholder). Null when the row has nothing to do here.
 */
export function toAddAction(missing: MissingElement, hooks: Pick<DestinationHooks, 'addMissingElement' | 'near' | 'draw' | 'before'>): (() => void) | null {
  const { draw, before } = hooks;
  if (toAddDraws(missing)) return draw ? () => { before?.(); draw(missing.drawTool ?? 'line'); } : null;
  return () => {
    before?.();
    try {
      hooks.addMissingElement(missing, hooks.near());
    } catch (error) {
      console.error(error);
      showNotice(shownErrorText(error, 'The element was not added. Try again.'), { error: true });
    }
  };
}

/**
 * The elements a panel row's element selects (a To check row, a run blocker), the one it opens first: a row on a roof
 * part's (or an unheated conservatory's) member that names one of the part's fields (`ROOF_PART_FIELD_KEYS`, as an estimate's room row does) opens the
 * part with all its members. Any other row, one with no field included (a run blocker on a slope), selects its element
 * alone, which opens the member's own editor.
 */
export function checkTargetSelection(elementId: string, elementsById: Readonly<Record<string, Element | undefined>>, fieldKey?: string): string[] {
  const part = getHemieBundle(elementsById[elementId]);
  const partFields = part?.kind === 'roof' ? ROOF_PART_FIELD_KEYS : part?.kind === 'conservatory' ? CONSERVATORY_PART_FIELD_KEYS : null;
  if (!part || fieldKey === undefined || !partFields?.has(fieldKey)) return [elementId];
  const members = getHemieBundleMembers(Object.values(elementsById).filter((element): element is Element => !!element), part.bundle_id);
  const anchor = members.find((member) => isHemieBundleAnchor(getHemieBundle(member)));
  return anchor ? [anchor.id, ...members.flatMap((member) => (member.id === anchor.id ? [] : [member.id]))] : [elementId];
}

/** What going to an input needs: the model, and the selection actions (the store's, or the canvas's props of them). */
export type GoToApi = Readonly<{
  elementsById: Readonly<Record<string, Element | undefined>>;
  clearElementSelection: () => void;
  setSelectedElementIds: (ids: string[]) => void;
  setSelection: (selection: { type: 'zone' | 'element' | 'global'; id: string }) => void;
  requestGoTo: (id: string, fieldKey: string) => void;
  closeSpaceLabeller: () => void;
}>;

/**
 * Goes to an issue's input: the one go-to of every surface (the Run blockers list, the Elements panel, a run failure,
 * the element editor's messages). An element is selected as the canvas opens it (`checkTargetSelection`: a roof part's
 * field opens the part), except a dormer: the member the fault is on is selected, not the whole dormer a canvas click
 * opens. The selection shows its storey (`syncCurrentFloorWithSelection` reads `getElementCanvasFloorZValue`),
 * and its editor opens at the field (`requestGoTo`; More opens for a field under it). Else its zone, at the field.
 * The editor takes the Space Labeller's place, so that closes.
 */
export function goToTarget(api: GoToApi, { elementId, zoneId, fieldKey }: Readonly<{ elementId?: string; zoneId?: string; fieldKey?: string }>): void {
  if (elementId && api.elementsById[elementId]) {
    const ids = checkTargetSelection(elementId, api.elementsById, fieldKey);
    api.closeSpaceLabeller();
    api.clearElementSelection();
    api.setSelectedElementIds(ids);
    api.setSelection(selectionForElement(api.elementsById[ids[0]!]!));
    if (fieldKey) api.requestGoTo(ids[0]!, fieldKey);
  } else if (zoneId) {
    api.closeSpaceLabeller();
    api.setSelection({ type: 'zone', id: zoneId });
    if (fieldKey) api.requestGoTo(zoneId, fieldKey);
  }
}

/** What opening the Space Labeller at a label needs: the labels, and the store's floor and Space Labeller actions. */
export type SpaceLabellerApi = Readonly<{
  spaceLabelsById: Readonly<Record<string, { zoneId: string; storey: number } | undefined>>;
  setCurrentFloorZ: (z: number) => void;
  openSpaceLabeller: (zoneId: string) => void;
  setSpaceLabellerSelectedLabelId: (id: string | null, focusFieldKey?: string) => void;
}>;

/**
 * Opens the Space Labeller: at a label where one is named (on its storey, in its zone, the label selected and its field
 * focused), else at the zone. Gives the zone it opened. The one go-to of a space label, from the Elements panel, Run
 * blockers, a run failure and a ceiling fan.
 */
export function openSpaceLabellerAt(api: SpaceLabellerApi, zoneId: string, spaceLabelId?: string, fieldKey?: string): string {
  const label = spaceLabelId ? api.spaceLabelsById[spaceLabelId] : undefined;
  if (!label) { api.openSpaceLabeller(zoneId); return zoneId; }
  api.setCurrentFloorZ(label.storey);
  api.openSpaceLabeller(label.zoneId);
  api.setSpaceLabellerSelectedLabelId(spaceLabelId!, fieldKey);
  return label.zoneId;
}

/**
 * Carries out a run blocker's {@link PreflightDestination}, the same from the Elements panel and the File bar's Run
 * blockers list. Null when it has nowhere to go: a Model row, a zone row with no zone, drawing with no drawing tool.
 */
export function destinationAction(
  destination: PreflightDestination,
  missingElements: readonly MissingElement[],
  zones: readonly { id: string; isPlaceholder?: boolean }[],
  hooks: DestinationHooks,
): (() => void) | null {
  const { before } = hooks;
  switch (destination.group) {
    case 'element': return () => { before?.(); hooks.goTo({ elementId: destination.elementId, ...(destination.fieldKey ? { fieldKey: destination.fieldKey } : {}) }); };
    case 'dwelling': return () => { before?.(); hooks.openSettingsField(destination.field); };
    case 'preset': return () => { before?.(); openFabricPresetRow(destination.row, destination.id); };
    case 'toAdd': {
      const missing = destination.missing ?? missingElements.find((candidate) => candidate.path === destination.path);
      return missing ? toAddAction(missing, hooks) : null;
    }
    case 'zone': {
      if (destination.action === 'draw' || destination.action === 'door' || destination.action === 'roof') {
        const { draw } = hooks;
        const tool = DRAW_TOOL[destination.action];
        return draw ? () => { before?.(); draw(tool); } : null;
      }
      const zoneId = destination.zoneId ?? zones.find((zone) => !zone.isPlaceholder)?.id;
      if (!zoneId) return null;
      // Selects the zone it opens (a named label's own), so closing the Space Labeller shows its living room area field.
      const { fieldKey, spaceLabelIds } = destination;
      if (destination.action === 'labels') return () => { before?.(); hooks.goTo({ zoneId: hooks.openSpaceLabeller(zoneId, spaceLabelIds?.[0]) }); };
      return () => { before?.(); hooks.goTo({ zoneId, ...(fieldKey ? { fieldKey } : {}) }); };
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
  row: { item: Pick<BuildErrorItem, 'code' | 'path' | 'message' | 'keyword'>; target: Pick<IssueTarget, 'elementId' | 'zoneId' | 'noZoneDrawn' | 'fieldKey'> },
  toAddPaths: readonly string[],
): PreflightDestination {
  const { item, target } = row;
  // The no-heat-source link error names the linking system, but its fix is the "Heat source" To add row.
  if (isNoHeatSourceLinkError(item) && toAddPaths.includes('/HeatSourceWet')) return { group: 'toAdd', path: '/HeatSourceWet' };
  // What is not drawn starts its tool: no front door, or a building part with no roof (named at its first wall).
  if (item.code === 'E_EPC_HEMIE_NO_FRONT_DOOR') return { group: 'zone', action: 'door', zoneId: target.zoneId };
  if (item.code === 'E_EPC_HEMIE_NO_ROOF') return { group: 'zone', action: 'roof', zoneId: target.zoneId };
  if (target.elementId) return { group: 'element', elementId: target.elementId };
  const toAdd = toAddPaths.find((path) => blockerIsToAddRow(path, item));
  if (toAdd) return { group: 'toAdd', path: toAdd };
  if (onZoneNotDrawn(item, target)) return { group: 'zone', action: 'draw', zoneId: undefined };
  if (fixedBySpaceLabels(item)) return { group: 'zone', action: 'labels', zoneId: target.zoneId };
  const field = globalSettingsFieldOf(item.path, item);
  if (field) return { group: 'dwelling', field };
  if (target.zoneId) return { group: 'zone', action: 'select', zoneId: target.zoneId, ...(target.fieldKey ? { fieldKey: target.fieldKey } : {}) };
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

/** The Elements list's steps, in the order an assessor builds a model; `other` holds what no step names. */
export type PanelStep = 'drawing' | 'spaces' | 'heating' | 'outlets' | 'ventilation' | 'appliances' | 'settings' | 'other';
const STEP_ORDER: readonly PanelStep[] = ['drawing', 'spaces', 'heating', 'outlets', 'ventilation', 'appliances', 'settings', 'other'];
const STEP_NAMES: Readonly<Record<PanelStep, string>> = {
  drawing: 'Drawing', spaces: 'Spaces', heating: 'Heating', outlets: 'Hot water outlets', ventilation: 'Ventilation and lighting',
  appliances: 'Appliances', settings: 'Global Settings', other: 'Other',
};
/** A step's name for this target: one that takes no lighting (`refused`, `excludedElementTypes`) has no lighting step to tick. */
export const stepName = (step: PanelStep, refused: Readonly<Record<string, unknown>>): string =>
  step === 'ventilation' && refused.Lighting ? 'Ventilation' : STEP_NAMES[step];

/**
 * The steps a target asks for, from its rules: ventilation and lighting where the FHS rules or the schema ask for a
 * zone's lighting or the target takes vents, fans or lights, appliances where the schema names them, Global Settings where the target requires settings rows.
 * A step the target does not ask for never shows, so it never shows a ✓ it has not checked.
 */
export function targetSteps(asks: StepAsks): PanelStep[] {
  return STEP_ORDER.filter((step) => step === 'ventilation' ? asks.fhsRules || !!asks.requiresZoneLighting || !!asks.takesVentilation
    : step === 'appliances' ? !!asks.requiredApplianceKeys?.length
    : step === 'settings' ? asks.requiredMetadataRows.length > 0
    : step !== 'other');
}

/** The one type-to-step table: the step an element type is built in. A type not here is Other (PV, batteries, shading). */
const TYPE_STEP: Readonly<Partial<Record<ElementType, PanelStep>>> = {
  BuildingElementOpaque: 'drawing', BuildingElementTransparent: 'drawing', BuildingElementGround: 'drawing',
  BuildingElementAdjacentConditionedSpace: 'drawing', BuildingElementAdjacentUnconditionedSpace_Simple: 'drawing',
  BuildingElementPartyWall: 'drawing', ThermalBridgeLinear: 'drawing', ThermalBridgePoint: 'drawing',
  // Every system (a combi serves heating and hot water) is listed once, at its first step.
  System: 'heating', WetEmitter: 'heating', WaterPipework: 'heating',
  HotWaterDemand: 'outlets',
  Vents: 'ventilation', MechanicalVentilation: 'ventilation', MechanicalVentilationDuctwork: 'ventilation',
  MechanicalVentilationTerminal: 'ventilation', Lighting: 'ventilation',
  Appliance: 'appliances',
};

/** The step an element type is listed in for this target: its table step, or Other where the target has no such step. */
export const elementStep = (type: ElementType, steps: readonly PanelStep[]): PanelStep => {
  const step = TYPE_STEP[type];
  return step && steps.includes(step) ? step : 'other';
};

/** A To add row's step: its element type's, as the list places that type (a Part F shortfall adds vents or a fan: ventilation). */
const missingStep = (missing: Pick<MissingElement, 'type' | 'path'>, steps: readonly PanelStep[]): PanelStep =>
  missing.path.startsWith('/InfiltrationVentilation/') && steps.includes('ventilation') ? 'ventilation' : elementStep(missing.type, steps);

/** The heating step starts at the heat source, so the circuit and the cylinder added after it link to it. */
const HEATING_ADD_RANK = (path: string) => path === '/HeatSourceWet' ? 0 : path.endsWith('/SpaceHeatSystem') ? 1 : 2;
/** The drawing tools in drawing order: the walls, then the roof, then the door. */
const DRAW_RANK = { draw: 0, roof: 1, door: 2 } as const;

/** A To add row's detail for the two heating rows that start the step: what to add. */
const HEATING_ADD_DETAIL: Readonly<Record<string, string>> = { 'Heat source': 'boiler or heat pump', 'Space heating': 'radiators or heaters' };

export type StepRowSeverity = 'error' | 'warning';
/**
 * One problem behind a row: a run blocker (`blocker`, the row the check gave), or the editor's own message. The Run
 * blockers list shows a row of one item as that item, and a row of more as the row with each item under it.
 * `issueFix`: an editor message's fix (`IssueFix`); a run blocker's is its item's.
 */
export type StepRowItem = { message: string; blocker?: StepBlockerRow; elementId?: string; zoneId?: string; fieldKey?: string; field?: string; issueFix?: IssueFix };
/** `fromBlocker`: the row is a conversion item's; the others are the editor's own. `items`: every problem the row holds. */
type StepRowBase = { key: string; step: PanelStep; severity: StepRowSeverity; message: string; fromBlocker?: boolean; items: StepRowItem[] };
/** A problem's one place in the Elements list: an element's own row, or a row for what is missing. */
export type StepRow =
  /** A drawing tool to start: the walls, the roof or the front door. */
  | StepRowBase & { kind: 'draw'; tool: 'draw' | 'door' | 'roof'; zoneId: string | undefined; label: string }
  /** What the model lacks (a To add row). */
  | StepRowBase & { kind: 'add'; missing: MissingElement; label: string; detail: string | undefined }
  /** An element's own fault: its row says what to fix. */
  | StepRowBase & { kind: 'element'; entry: ElementsPanelEntry; elementId: string; fix: string; fieldKey: string | undefined }
  /** The space labels to enter (the Space Labeller at the zone). */
  | StepRowBase & { kind: 'labels'; zoneId: string | undefined; label: string; spaceLabelIds?: readonly string[] }
  /** A zone's fault (the zone is selected). */
  | StepRowBase & { kind: 'zone'; zoneId: string; zoneName: string; fix: string; fieldKey: string | undefined }
  /** The Global Settings values the run needs, as one row. */
  | StepRowBase & { kind: 'settings'; fields: readonly { field: string; label: string; message: string; fromBlocker: boolean }[] }
  /** The values two or more elements lack from the Fabric tab's preset they follow (`presetBlockers`): its row gives them. */
  | StepRowBase & { kind: 'preset'; preset: PresetAsked; fields: readonly string[]; count: number }
  /** A whole-model fault with no place of its own: the Model line after the last step. */
  | StepRowBase & { kind: 'model' };

/**
 * A row's fix: its message's last sentence that starts with a fix verb ("'Floor' has no floor type. Choose the floor
 * type." gives "Choose the floor type"), else its last sentence. The copy tests hold each fix sentence to name its
 * object (`fieldMessageCopy.test.ts`, the converter's `message_copy`).
 */
export function shortFix(message: string, element?: { name?: string; type?: string }): string {
  const sentences = compactElementMessage(message, element ?? null).split(/(?<=[.!?])\s+(?=[A-Z'"])/);
  return ([...sentences].reverse().find(isFixSentence) ?? sentences[sentences.length - 1]!).replace(/\.$/, '');
}

const LABELS_ROW: Readonly<Record<StepRowSeverity, string>> = { error: 'Label the spaces', warning: 'Check the space labels' };

/** An element's message from the editor as one problem of its row. */
const editorItem = ({ message, fieldKey, fix }: Pick<ValidationIssue, 'message' | 'fieldKey' | 'fix'>, element: Element): StepRowItem =>
  ({ message: compactElementMessage(message, element), elementId: element.id, ...(fieldKey ? { fieldKey } : {}), ...(fix ? { issueFix: fix } : {}) });

/** A run blocker row as the list reads it (`runBlockerRows`): the File bar shows an item that holds one as that row. */
export type StepBlockerRow = DisplayBuildErrorRow;

type StepModelCheck = Pick<ModelCheck, 'subject' | 'id' | 'name' | 'message' | 'fieldKey' | 'fix' | 'spaceLabelIds'>;

export type StepRowsInput = {
  steps: readonly PanelStep[];
  /** Before the first element the checks wait: the one row is drawing the walls. */
  hasDrawnElements: boolean;
  runBlockers: readonly StepBlockerRow[];
  /** The same list's notices (`isListedNotice`). */
  notices?: readonly StepBlockerRow[];
  missing: readonly MissingElement[];
  engineChecked: boolean;
  /** The Global Settings values the run needs (`unsetSettingsRows`). */
  unsetSettings: readonly GlobalSettingsFieldIssue[];
  entries: readonly ElementsPanelEntry[];
  /** An element's error that only the editor finds (`energyEditorIssue`). */
  energyIssueOf: (element: Element) => ValidationIssue | null;
  /** An element's own warnings (its converter notices are in `notices`). */
  warningsOf?: (element: Element) => readonly ValidationIssue[];
  /** The model check's zone and space label errors, and its warnings on those and the settings (`ModelChecks`). */
  modelIssues: readonly StepModelCheck[];
  modelWarnings?: readonly StepModelCheck[];
  zones: readonly Pick<Zone, 'id' | 'name' | 'isPlaceholder'>[];
  epcForm: boolean;
  /** The Fabric tab's preset that gives an element's field (`usePresetAskedOf`); none where elements take no preset. */
  presetOf?: (target: PresetTarget) => PresetAsked | undefined;
};

/**
 * The one owner of the Elements list's problems: each run blocker, notice, To add row, element fault, zone fault and
 * Global Settings value gets exactly one row, in its step, in the order to fix them. The Elements panel lists them, and
 * its counts and the run control's both count these rows: the red ones, and the amber ones (`stepRowsOf`). A place has a
 * red row and an amber row of its own, except an element and a zone's value, whose warnings wait until it has no error.
 */
export function stepRows(input: StepRowsInput): StepRow[] {
  const { steps, runBlockers, notices = [], missing, entries, zones, epcForm } = input;
  const wallsMessage = "The model has no rooms yet. Draw the dwelling's walls on the plan.";
  const drawWalls: StepRow = { kind: 'draw', key: 'draw\n', step: 'drawing', severity: 'error', tool: 'draw', zoneId: undefined,
    label: '+ Draw the walls', message: wallsMessage, items: [{ message: wallsMessage }] };
  const toAddPaths = missing.map((row) => row.path);
  const blockerItem = (row: StepBlockerRow, elementId?: string): StepRowItem =>
    ({ message: row.userMessage, blocker: row, ...(elementId ? { elementId } : {}), ...(row.target.fieldKey ? { fieldKey: row.target.fieldKey } : {}) });
  // An empty model is one row: draw the walls first. The run blockers wait under it, so the Run blockers list holds them
  // too; the check's own walls blocker, where there is one, says it (as a blocker that draws does below). Its notices
  // (a value lost on open, an older target) keep their own rows.
  if (!input.hasDrawnElements) {
    const draws = (row: StepBlockerRow) => { const destination = preflightDestination(row, toAddPaths); return destination.group === 'zone' && destination.action === 'draw'; };
    const walls = runBlockers.find(draws);
    const items = [...(walls ? [walls] : []), ...runBlockers.filter((row) => row !== walls)].map((row) => blockerItem(row));
    return [walls ? { ...drawWalls, message: walls.userMessage, fromBlocker: true, items } : { ...drawWalls, items: [...drawWalls.items, ...items] },
      ...stepRows({ ...input, hasDrawnElements: true, runBlockers: [], missing: [], unsetSettings: [], entries: [], modelIssues: [], modelWarnings: [] })];
  }
  const firstZoneId = zones.find((zone) => !zone.isPlaceholder)?.id;
  const rows: StepRow[] = [];
  const seen = new Set<string>();
  // A second problem on the same row joins its items: one row, every problem behind it.
  const push = (row: StepRow) => {
    if (!seen.has(row.key)) { seen.add(row.key); rows.push(row); return; }
    const other = rows.find((candidate) => candidate.key === row.key)!;
    other.items.push(...row.items);
    // A Labels row keeps every label its problems name: it opens at the first.
    if (other.kind === 'labels' && row.kind === 'labels' && row.spaceLabelIds) other.spaceLabelIds = [...(other.spaceLabelIds ?? []), ...row.spaceLabelIds];
  };
  const amber = (severity: StepRowSeverity) => (severity === 'warning' ? '\nwarning' : '');
  const elementNotices = new Map<string, StepRowItem[]>();
  const elementFault = new Map<string, { message: string; fieldKey: string | undefined; items: StepRowItem[] }>();
  type SettingsFields = Map<string, { field: string; label: string; message: string; fromBlocker: boolean; items: StepRowItem[] }>;
  const settings: Record<StepRowSeverity, SettingsFields> = { error: new Map(), warning: new Map() };
  const zonesOnBlockers = new Set<string>();
  const model = (message: string, key: string, items: StepRowItem[], severity: StepRowSeverity = 'error') =>
    push({ kind: 'model', key: `model\n${key}`, step: 'other', severity, message, fromBlocker: true, items });
  for (const row of [...runBlockers, ...notices]) {
    const destination = preflightDestination(row, toAddPaths);
    const severity = row.item.severity ?? 'error';
    if (severity === 'warning' && destination.group === 'element') {
      elementNotices.set(destination.elementId, [...(elementNotices.get(destination.elementId) ?? []), blockerItem(row, destination.elementId)]);
    } else if (destination.group === 'element') {
      const fault = elementFault.get(destination.elementId);
      if (fault) fault.items.push(blockerItem(row, destination.elementId));
      else elementFault.set(destination.elementId, { message: row.userMessage, fieldKey: row.target.fieldKey, items: [blockerItem(row, destination.elementId)] });
    } else if (destination.group === 'dwelling' && destination.field === 'preparation') {
      // A conversion that failed as a whole names no value to enter: its message is the row.
      model(row.userMessage, [row.item.code, row.item.path, row.item.message].join('\n'), [blockerItem(row)], severity);
    } else if (destination.group === 'dwelling') {
      const field = settings[severity].get(destination.field);
      if (field) field.items.push(blockerItem(row));
      else settings[severity].set(destination.field, { field: destination.field, label: dwellingFieldLabel(destination.field, epcForm), message: row.userMessage, fromBlocker: true, items: [blockerItem(row)] });
    } else if (destination.group === 'zone') {
      if (destination.zoneId && severity === 'error') zonesOnBlockers.add(destination.zoneId);
      const { action } = destination;
      if (action === 'draw' || action === 'door' || action === 'roof') {
        push(action === 'draw' ? { ...drawWalls, key: `${drawWalls.key}${amber(severity)}`, severity, message: row.userMessage, fromBlocker: true, items: [blockerItem(row)] }
          : { kind: 'draw', key: `${action}\n${destination.zoneId ?? ''}\n${row.userMessage}`, step: 'drawing', severity, tool: action, fromBlocker: true,
            zoneId: destination.zoneId, label: action === 'roof' ? '+ Draw the roof' : '+ Draw the front door', message: row.userMessage, items: [blockerItem(row)] });
      } else if (action === 'labels') {
        // The space labels of one zone are one row, whether a room count (no zone) or its living room area asks.
        const zoneId = destination.zoneId ?? firstZoneId;
        push({ kind: 'labels', key: `labels\n${zoneId ?? ''}${amber(severity)}`, step: 'spaces', severity, zoneId: destination.zoneId, label: LABELS_ROW[severity], message: row.userMessage, fromBlocker: true, items: [blockerItem(row)] });
      } else if (destination.zoneId) {
        const zone = zones.find((candidate) => candidate.id === destination.zoneId);
        push({ kind: 'zone', key: `zone\n${destination.zoneId}\n${row.userMessage}`, step: 'spaces', severity, zoneId: destination.zoneId,
          zoneName: zone?.name ?? 'Zone', fix: shortFix(row.userMessage, zone), fieldKey: destination.fieldKey, message: row.userMessage, fromBlocker: true, items: [blockerItem(row)] });
      } else {
        model(row.userMessage, [row.item.code, row.item.path, row.item.message].join('\n'), [blockerItem(row)], severity);
      }
    } else if (destination.group === 'model') {
      model(row.userMessage, [row.item.code, row.item.path, row.item.message].join('\n'), [blockerItem(row)], severity);
    }
  }
  // The model check's own zone and space label findings, an error where no run blocker already names the zone, and its
  // settings warnings. A zone's space labels are one row (a blocker's first); the floor area that disagrees with the
  // labels is the zone's own, and waits while its labels row stands (labelling the spaces may settle it).
  let areaMismatch: Pick<ModelCheck, 'message'> | undefined;
  const checks = [...input.modelIssues.map((check) => ({ check, severity: 'error' as const })), ...(input.modelWarnings ?? []).map((check) => ({ check, severity: 'warning' as const }))];
  for (const { check, severity } of checks) {
    if (check.subject === 'zone' && check.id) {
      const waits = severity === 'error' ? zonesOnBlockers.has(check.id)
        : rows.some((row) => row.kind === 'zone' && row.severity === 'error' && row.zoneId === check.id && row.fieldKey === check.fieldKey);
      if (!waits) push({ kind: 'zone', key: `zone\n${check.id}\n${check.message}`, step: 'spaces', severity, zoneId: check.id, zoneName: check.name,
        fix: shortFix(check.message, { name: check.name }), fieldKey: check.fieldKey, message: check.message, items: [{ message: check.message, zoneId: check.id, ...(check.fieldKey ? { fieldKey: check.fieldKey } : {}), ...(check.fix ? { issueFix: check.fix } : {}) }] });
    } else if (check.subject === 'spaceLabel' && check.fieldKey === TREATED_FLOOR_AREA_FIELD) {
      areaMismatch = check;
    } else if (check.subject === 'spaceLabel') {
      push({ kind: 'labels', key: `labels\n${firstZoneId ?? ''}${amber(severity)}`, step: 'spaces', severity, zoneId: firstZoneId, label: LABELS_ROW[severity],
        ...(check.spaceLabelIds ? { spaceLabelIds: check.spaceLabelIds } : {}), message: check.message, items: [{ message: check.message }] });
    } else if (check.subject === 'global' && check.fieldKey) {
      const field = settings[severity].get(check.fieldKey);
      if (field) field.items.push({ message: check.message });
      else settings[severity].set(check.fieldKey, { field: check.fieldKey, label: dwellingFieldLabel(check.fieldKey, epcForm), message: check.message, fromBlocker: false, items: [{ message: check.message }] });
    } else if (check.subject === 'global') {
      model(check.message, check.message, [{ message: check.message }], severity);
    }
  }
  const primaryZone = zones.find((zone) => !zone.isPlaceholder);
  if (areaMismatch && primaryZone && !seen.has(`labels\n${primaryZone.id}`)) {
    push({ kind: 'zone', key: `zone\n${primaryZone.id}\n${areaMismatch.message}`, step: 'spaces', severity: 'error', zoneId: primaryZone.id,
      zoneName: primaryZone.name, fix: shortFix(areaMismatch.message), fieldKey: TREATED_FLOOR_AREA_FIELD, message: areaMismatch.message,
      items: [{ message: areaMismatch.message, zoneId: primaryZone.id, fieldKey: TREATED_FLOOR_AREA_FIELD }] });
  }
  for (const row of settingsRunBlockers(input.unsetSettings, runBlockers)) {
    if (!settings.error.has(row.key)) settings.error.set(row.key, { field: row.key, label: dwellingFieldLabel(row.key, epcForm), message: row.message, fromBlocker: false, items: [{ message: row.message, field: row.key }] });
  }
  for (const row of missing) {
    const converter = [...runBlockers, ...notices].filter((blocker) => blockerIsToAddRow(row.path, blocker.item));
    const fromBlocker = converter.some((blocker) => blocker.item.severity !== 'warning');
    const blocks = fromBlocker || toAddBlocksRun(row, input.engineChecked);
    const { label, detail } = missingElementLabel(row);
    push({ kind: 'add', key: `add\n${row.path}\n${row.type}`, step: missingStep(row, steps), severity: blocks ? 'error' : 'warning', missing: row, fromBlocker,
      label: `+ ${label}`, detail: detail ?? HEATING_ADD_DETAIL[row.pillQualifier ?? ''], message: row.message,
      items: converter.length ? converter.map((blocker) => blockerItem(blocker)) : [{ message: row.message }] });
  }
  // In the form's order, so the row opens at the first value the form shows (a value it does not list goes last).
  const rank = (field: string) => { const index = GLOBAL_SETTINGS_FIELD_ORDER.indexOf(field); return index < 0 ? GLOBAL_SETTINGS_FIELD_ORDER.length : index; };
  for (const severity of ['error', 'warning'] as const) {
    const fields = [...settings[severity].values()].sort((a, b) => rank(a.field) - rank(b.field));
    if (fields.length) push({ kind: 'settings', key: `settings${amber(severity)}`, step: 'settings', severity, fields, fromBlocker: fields.every((field) => field.fromBlocker),
      items: fields.flatMap((field) => field.items.map((item) => ({ ...item, field: field.field }))),
      message: severity === 'warning' ? fields.flatMap((field) => field.items.map((item) => item.message)).join('\n')
        : `${fields[0]!.label}${fields.length > 1 ? ` and ${fields.length - 1} more: ${fields.slice(1).map((field) => field.label).join(', ')}` : ''}.` });
  }
  const onEntries = new Set<string>();
  for (const entry of entries) {
    for (const id of entry.memberIds) onEntries.add(id);
    let fault: { elementId: string; message: string; fieldKey: string | undefined; fix?: IssueFix; fromBlocker?: boolean } | null = null;
    // Every member's conversion items are this row's: the first member with a fault gives the row its words.
    const items = entry.members.flatMap((member) => elementFault.get(member.id)?.items ?? []);
    for (const member of entry.members) {
      const blocker = elementFault.get(member.id);
      const editor = blocker ? null : input.energyIssueOf(member) ?? ecaasOnlyIssue(member);
      const issue = blocker ?? editor;
      if (issue) { fault = { elementId: member.id, message: issue.message, fieldKey: issue.fieldKey, fix: editor?.fix, fromBlocker: !!blocker }; break; }
    }
    const row = { kind: 'element' as const, key: `element\n${getElementEntryKey(entry)}`, step: elementStep(entry.representative.type, steps), entry };
    if (!fault) {
      const warnings = entry.members.flatMap((member) => [
        ...(input.warningsOf?.(member) ?? []).map((warning) => editorItem(warning, member)), ...(elementNotices.get(member.id) ?? [])]);
      const first = warnings[0];
      if (first) push({ ...row, severity: 'warning', elementId: first.elementId!, fix: shortFix(first.message), fieldKey: first.fieldKey, message: first.message, items: warnings });
      continue;
    }
    const element = entry.members.find((member) => member.id === fault!.elementId)!;
    // The row's own fault is always its first item: an editor fault ahead of another member's run blockers is one of
    // the row's problems too, so the row's words always come from its first item (`runBlockerOf`).
    const own = editorItem(fault, element);
    // A part of a storey with no roof (`rooflessParts`) starts the Roof tool, as E_EPC_HEMIE_NO_ROOF's row does.
    if (fault.fix === 'fit_roof' && !items.length) {
      push({ kind: 'draw', key: `roof\n${element.zoneId ?? ''}\n${own.message}`, step: 'drawing', severity: 'error', tool: 'roof', zoneId: element.zoneId,
        label: '+ Draw the roof', message: own.message, items: [own] });
      continue;
    }
    // An ECaaS-only product stops the run beside any other fault.
    const product = ecaasOnlyIssue(element);
    push({ ...row, severity: 'error', fromBlocker: !!fault.fromBlocker, elementId: fault.elementId, fix: shortFix(fault.message, element), fieldKey: fault.fieldKey, message: own.message,
      items: [...(fault.fromBlocker ? items : [own, ...items]), ...(product && product.message !== fault.message ? [editorItem(product, element)] : [])] });
  }
  // A blocker on an element the list does not show (a junction an existing building leaves out) is not dropped.
  for (const [id, fault] of elementFault) if (!onEntries.has(id)) model(fault.message, `element\n${id}`, fault.items);
  for (const [id, items] of elementNotices) if (!onEntries.has(id)) model(items[0]!.message, `element\n${id}${amber('warning')}`, items, 'warning');
  const joined = input.presetOf ? withPresetRows(rows, input.presetOf) : rows;
  const stepIndex = (row: StepRow) => row.kind === 'model' ? STEP_ORDER.length : STEP_ORDER.indexOf(row.step);
  const kindRank = (row: StepRow) => row.kind === 'draw' ? DRAW_RANK[row.tool] : row.kind === 'element' ? 10 : row.kind === 'add' && row.step === 'heating' ? 3 + HEATING_ADD_RANK(row.missing.path) : 6;
  return joined.map((row, index) => ({ row, index }))
    .sort((a, b) => stepIndex(a.row) - stepIndex(b.row) || kindRank(a.row) - kindRank(b.row) || a.index - b.index)
    .map(({ row }) => row);
}

/**
 * The elements' red rows with the values two or more of them lack from one preset moved to one row for the preset:
 * one fault, one row. An element row keeps its other problems, worded by the first of them, and goes when none is left.
 */
function withPresetRows(rows: readonly StepRow[], presetOf: (target: PresetTarget) => PresetAsked | undefined): StepRow[] {
  const items = rows.flatMap((row) => (row.kind === 'element' && row.severity === 'error' ? row.items.map((item) => ({ item, step: row.step })) : []));
  const groups = presetBlockers(items, ({ item }) => item, presetOf).filter((group) => group.count > 1);
  if (!groups.length) return [...rows];
  const moved = new Set(groups.flatMap((group) => group.rows.map(({ item }) => item)));
  const kept = rows.flatMap((row): StepRow[] => {
    if (row.kind !== 'element' || !row.items.some((item) => moved.has(item))) return [row];
    const left = row.items.filter((item) => !moved.has(item));
    const first = left[0];
    if (!first) return [];
    const element = row.entry.members.find((member) => member.id === first.elementId) ?? row.entry.representative;
    return [{ ...row, items: left, elementId: element.id, fieldKey: first.fieldKey, message: first.message, fix: shortFix(first.message, element), fromBlocker: !!first.blocker }];
  });
  return [...kept, ...groups.map(({ preset, fields, count, rows: grouped }): StepRow => ({
    kind: 'preset', key: `preset\n${preset.row}\n${preset.id ?? ''}`, step: grouped[0]!.step, severity: 'error', preset, fields, count,
    message: presetBlockerText({ preset, fields, count }), fromBlocker: grouped.every(({ item }) => !!item.blocker), items: grouped.map(({ item }) => item),
  }))];
}

/** A row's words as the Elements panel shows them (its name or label, then its fix or detail). The Run blockers list reads them too. */
export function stepRowText(row: StepRow): { location: string; text: string } {
  switch (row.kind) {
    case 'element': return { location: row.entry.representative.name, text: row.fix };
    case 'zone': return { location: row.zoneName, text: row.fix };
    case 'add': return { location: 'To add', text: row.detail ? `${row.label} · ${row.detail}` : row.label };
    case 'draw': return { location: 'Drawing', text: row.label };
    case 'labels': return { location: 'Space labels', text: row.label };
    case 'settings': { const { label, detail } = settingsRowWords(row); return { location: 'Global Settings', text: detail ? `${label} · ${detail}` : label }; }
    case 'preset': return { location: presetBlockerLocation(row.preset), text: row.message };
    case 'model': return { location: 'Model', text: row.message };
  }
}

/**
 * Where a row goes, the one answer for the Elements panel and the Run blockers list (each carries it out with
 * `destinationAction` and its own hooks): its element and field, the To add row, a drawing tool, the Space Labeller,
 * the zone, or the first Global Settings value. A Model row has nowhere to go.
 */
export function stepRowDestination(row: StepRow): PreflightDestination {
  switch (row.kind) {
    case 'element': return { group: 'element', elementId: row.elementId, ...(row.fieldKey ? { fieldKey: row.fieldKey } : {}) };
    case 'add': return { group: 'toAdd', path: row.missing.path, missing: row.missing };
    case 'draw': return { group: 'zone', action: row.tool, zoneId: row.zoneId };
    case 'labels': return { group: 'zone', action: 'labels', zoneId: row.zoneId, ...(row.spaceLabelIds ? { spaceLabelIds: row.spaceLabelIds } : {}) };
    case 'zone': return { group: 'zone', action: 'select', zoneId: row.zoneId, ...(row.fieldKey ? { fieldKey: row.fieldKey } : {}) };
    case 'settings': return { group: 'dwelling', field: row.fields[0]!.field };
    case 'preset': return { group: 'preset', row: row.preset.row, id: row.preset.id };
    case 'model': return { group: 'model' };
  }
}

/** Where one problem behind a row goes: its element's field, its Global Settings value, or else where the row goes. */
export function stepItemDestination(item: StepRowItem, row: StepRow): PreflightDestination {
  if (item.elementId) return { group: 'element', elementId: item.elementId, ...(item.fieldKey ? { fieldKey: item.fieldKey } : {}) };
  if (item.field) return { group: 'dwelling', field: item.field };
  return stepRowDestination(row);
}

/** One problem behind a row as the fix buttons read it (`issueAction`): a run blocker's item, or the editor's fault. */
export const stepItemIssue = (item: StepRowItem): ActionIssue =>
  (item.blocker ? blockerIssue(item.blocker)
    : { elementId: item.elementId, fix: item.issueFix, message: item.message, zoneId: item.zoneId, fieldKey: item.fieldKey, field: item.field });

/** The red rows, which stop the run, and the amber ones: the Elements panel's counts and the run control's both read this. */
export const stepRowsOf = (rows: readonly StepRow[], severity: StepRowSeverity): StepRow[] => rows.filter((row) => row.severity === severity);

/** Whether a row has an action: a Model line has none, nor a zone row without its zone. */
export const stepRowHasAction = (row: StepRow): boolean => row.kind !== 'model' && !(row.kind === 'zone' && !row.zoneId);

/** The next step: the first red row in step order that has an action. An amber row never is. */
export const nextStepRow = (rows: readonly StepRow[]): StepRow | undefined =>
  rows.find((row) => row.severity === 'error' && stepRowHasAction(row));

/** The steps the list shows: the target's, any other step a problem is in, and Other while it holds an element. */
export const shownSteps = (steps: readonly PanelStep[], rows: readonly StepRow[], hasOther: boolean): PanelStep[] =>
  STEP_ORDER.filter((step) => steps.includes(step) || rows.some((row) => row.kind !== 'model' && row.step === step) || (step === 'other' && hasOther));

/** The Global Settings row's words: how many values, and the first one to enter; or that it holds warnings. */
export function settingsRowWords({ fields, severity }: Readonly<{ fields: readonly { label: string }[]; severity: StepRowSeverity }>): { label: string; detail?: string } {
  if (severity === 'warning') return { label: 'Check Global Settings' };
  const first = fields[0]?.label ?? '';
  // "Heating controls" reads "heating controls"; a name such as "Part G compliance" keeps its capital.
  const lower = /^[A-Z][a-z]/.test(first) ? first[0]!.toLowerCase() + first.slice(1) : first;
  return fields.length === 1 ? { label: 'Enter 1 value', detail: lower } : { label: `Enter ${fields.length} values`, detail: `${lower} first` };
}
