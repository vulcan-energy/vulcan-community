// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { compactElementMessage, type ValidationIssue } from '../geometry/validation/types';
import { floorsAtDwellingLevel, getFloorStackWarnings, groundFloorStoreyMiss } from '../geometry/validation/validateElement';
import { setStoreyBase } from './groundFloorBase';
import type { GeometryStoreApi } from '../stores/geometryStore';
import type { IssueFix } from '../types/buildErrors';
import { globalSettingsFieldOf, type DisplayBuildErrorRow, type IssueAction, type IssueRefusal } from './buildErrorDisplay';
import { METADATA_INPUT_LABELS, metadataSettingKey } from './globalSettingsValidation';
import { DWELLING_COUNT_FIELD_LABELS, getTreatedFloorAreaLabelMismatch, TREATED_FLOOR_AREA_FIELD, USE_SPACE_LABELS } from './spaceLabelDerivation';
import { analyzeZoneSpaceLabels } from './spaceLabelGeometry';
import { formatSourceValue } from './fieldSource';
import { offersContextShadingJoinParts } from './contextShadingGeometry';
import {
  deleteFixLabel, detachPart, getHemieBundle, getHemieBundleMembers, hemieBundleHost, isHemieBundleAnchor, partFixDeletes, placePartAgain,
  partOfRoof, refitRoof, wallOpeningKind,
} from './hemieBundles';
import { collectDeletedWithHosts } from './hostedDescendantCascade';
import { giveFirstPreset } from './modelPresets';
import { drawRoofPart, fittedRoofAnchorOf, handDrawnRoofOver, partAt, rooflessParts, roofToolTarget, wallOffEaves } from './roofPart';
import { effectiveFloorsOf, elementsOf } from './roofCutouts';
import { resolveEffectiveVentilationBaseHeight, ventilationZoneBaseFrame } from './effectiveDwellingDetails';
import { noOnlyLink, onlyLink } from './onlyLink';
import { amendUndoToast, changeWithUndo, showNotice } from './undoToast';
import { wallBelowIssue } from './wallBelow';
import { buildConvertToSingleOpeningPatch, classifyWindowOpenings, singleOpeningNote, windowPartCount, type WindowOpeningSource } from './windowOpenings';
import { LABEL_AREA_SOURCE, restRoofOnWalls, ZONE_SOURCES, zoneCutProblem } from './zoneDerivation';

/** The codes a build error has a fix button for (`issueAction`): the fault cases apply each one. */
export const BUTTON_FIX_CODES = ['E027', 'E_ZONE_THERMAL_BRIDGING', 'E073'] as const;

/**
 * An issue as any surface holds it: the element it is on, its fix (`IssueFix`), its code and its words; or, with no
 * element, the zone field (`zoneId`, `fieldKey`) or Global Settings row (`field`) it is about.
 */
export type ActionIssue = Readonly<{ elementId?: string; fix?: IssueFix; code?: string; message?: string; zoneId?: string; fieldKey?: string; field?: string }>;

/** A run blocker as the fix buttons read it: its element, its item's fix, code and words, and its Global Settings row. */
export const blockerIssue = (row: Pick<DisplayBuildErrorRow, 'item' | 'target'>): ActionIssue =>
  ({ elementId: row.target.elementId, fieldKey: row.target.elementId && row.target.fieldKey, fix: row.item.fix, code: row.item.code, message: row.item.message, field: globalSettingsFieldOf(row.item.path, row.item) });

/**
 * What a surface gives the fixes: the target (`epc`), the drawing's thermal bridge suggestions, and, in a part's
 * editor, its part (`bundleId`) and what it does on Detach and after Place again of that part. For any other part
 * (a conservatory's roof editor places the conservatory) Vulcan names a refused draw in a notice and reselects the
 * part if the draw removed the selected member.
 */
export type IssueActionHost = Readonly<{
  epc: boolean;
  suggestThermalBridges?: () => void;
  part?: Readonly<{ bundleId: string; detach: () => void; onPlaced: (problem: string | null) => void }>;
}>;

/** One click on a fix button: the fix, and the notice of why it changed nothing, if it did not. */
export const clickIssueAction = (action: IssueAction): void => {
  const refused = action.run();
  if (refused) showNotice(refused.why, { error: !refused.plain });
};

/** The notice for a fix whose element no longer has the fault it was shown for. */
export const fixNotNeeded = (name: string): IssueRefusal => ({ why: `'${name}' no longer needs this fix.`, plain: true });

/**
 * The bay or conservatory `element` belongs to (its roof and roof glazing included, `partOfRoof`), else the part it is
 * a member of: its anchor and host wall, as the model holds them now.
 */
const partOf = (element: Element, all: Element[]) => {
  const bundleId = partOfRoof(element) ?? getHemieBundle(element)?.bundle_id;
  const anchor = bundleId ? getHemieBundleMembers(all, bundleId).find((member) => isHemieBundleAnchor(getHemieBundle(member))) : undefined;
  return anchor ? { anchor, host: hemieBundleHost(anchor, all) } : null;
};

/**
 * A redraw can remove the selected member (side windows off): the part is selected again, as its editor does after a
 * redraw (`onRedrawn`, GeometryCanvas).
 */
const reselectPart = (store: GeometryStoreApi, bundleId: string) => {
  const state = store.getState();
  if (state.selection?.type !== 'element' || state.elementsById[state.selection.id]) return;
  const members = getHemieBundleMembers(elementsOf(state.elementsById), bundleId);
  const anchor = members.find((member) => isHemieBundleAnchor(getHemieBundle(member))) ?? members[0];
  if (!anchor) return;
  state.setSelectedElementIds([anchor.id, ...members.flatMap((member) => (member.id === anchor.id ? [] : [member.id]))]);
  state.setSelection({ type: 'element', id: anchor.id });
};

/**
 * The one fix button an issue offers, the same on every surface (the Run blockers list, the Elements panel, the
 * element editor and the part editor), each one undo step. By its fix: Rest on walls, Use (the top of the wall below,
 * the eaves of the roof, or the base of the storey above), Set the zone base (the height the walls are drawn at), Convert to a single opening, Set simplified thermal bridging
 * to No (on a zone), Refit, Draw the roof, Place again, Detach, Delete (the opening itself, or the windows a part's wall
 * holds), and Link (the model's only candidate for a link, `onlyLink`, shown only while there is exactly one). By its code: Join parts (E027, E_SKY_SUM), Add thermal bridges (E_ZONE_THERMAL_BRIDGING, where the host offers them),
 * Use the first preset (E073). With no element, by the zone field or Global Settings row: the value its source gives
 * (`zoneSourceAction`, `settingsSourceAction`). None when the fix has nothing to act on. What the fix acts on is read when it runs, from
 * the model as it is then (a bulk edit runs several in one step); the model at render only decides whether it shows.
 */
export function issueAction(store: GeometryStoreApi, issue: ActionIssue, host: IssueActionHost): IssueAction | undefined {
  const element = issue.elementId ? store.getState().elementsById[issue.elementId] : undefined;
  if (offersContextShadingJoinParts(issue)) {
    return { label: 'Join parts', run: () => store.getState().setComplianceSettings({ ContextShadingJoinParts: true }) };
  }
  if (issue.code === 'E_ZONE_THERMAL_BRIDGING' && host.suggestThermalBridges) return { label: 'Add thermal bridges…', run: host.suggestThermalBridges };
  if (issue.code === 'E073' && element) return { label: 'Use the first preset', run: () => giveFirstPreset(store, [element.id], 'canvas') };
  // A zone with simplified thermal bridging on a target that does not take it: the zone editor's No (`validateZone`).
  if (issue.fix === 'simplified_bridging_no' && issue.zoneId) return zoneBridgingNo(store, issue.zoneId);
  if (!element && issue.zoneId && issue.fieldKey) return zoneSourceAction(store, issue.zoneId, issue.fieldKey);
  if (!element && issue.field) return settingsSourceAction(store, issue.field);
  if (!element || !issue.fix) return undefined;
  const id = element.id;
  const name = element.name;
  /** The element and the model now; null once the element is gone. */
  const now = () => {
    const { elementsById } = store.getState();
    const current = elementsById[id];
    return current ? { current, all: elementsOf(elementsById) } : null;
  };
  /**
   * A fix whose target `find` reads from the model: shown while it finds one, and run on the one it finds then. `act`
   * returns why it changed nothing (a refused draw), if it did not.
   */
  const acting = <T>(find: (current: Element, all: Element[]) => T | null | undefined, label: (found: T) => string,
    act: (found: T) => IssueRefusal | void): IssueAction | undefined => {
    const shown = find(element, elementsOf(store.getState().elementsById));
    if (shown === null || shown === undefined) return undefined;
    return {
      label: label(shown),
      run: () => {
        const model = now();
        const found = model ? find(model.current, model.all) : undefined;
        if (found === null || found === undefined) return fixNotNeeded(name);
        return act(found);
      },
    };
  };
  /** The part editor's own callbacks, when the part found is the one it edits. */
  const own = (anchor: Element) => (host.part?.bundleId === getHemieBundle(anchor)!.bundle_id ? host.part : undefined);
  switch (issue.fix) {
    // A roof above its walls: it and what stands on it go down.
    case 'rest_on_walls': return {
      label: 'Rest on walls',
      run: () => {
        const model = now();
        if (!model) return fixNotNeeded(name);
        // The floors the warning read (validateElement's effectiveFloors).
        changeWithUndo(store, `Moved '${name}' down onto its walls.`, () => store.getState().updateElementsBulk(restRoofOnWalls(model.current, model.all, effectiveFloorsOf(store.getState().floors, model.all))));
      },
    };
    // A wall off the top of the wall below it: that top becomes its base.
    case 'wall_below': return acting((current, all) => wallBelowIssue(current, all), (below) => `Use ${below} m`,
      (below) => void changeWithUndo(store, `Set the base height of '${name}' to ${below} m.`, () => {
        store.getState().updateElement(id, { base_height: below } as Partial<Element>);
      }));
    // A wall above the eaves of its fitted roof: the height that meets them.
    case 'eaves_height': return acting((current, all) => wallOffEaves(current, all)?.height || null, (eaves) => `Use ${eaves} m`,
      (eaves) => void changeWithUndo(store, `Set the height of '${name}' to ${eaves} m.`, () => {
        store.getState().updateElement(id, { height: eaves } as Partial<Element>);
      }));
    // A fitted roof its walls have left, or past them: Refit of the roof the element is a plane of, as the roof editor's
    // button (`refitRoof`). A refused fit returns its problem.
    case 'refit': return acting((current, all) => fittedRoofAnchorOf(current, all), () => 'Refit', (anchor) => {
      const drawn = refitRoof(store, anchor.id, host.epc);
      if ('problem' in drawn) return { why: drawn.problem };
    });
    // The first wall of a part of its storey that no roof covers: Draw the roof does what a Roof tool click inside the part
    // does (`drawRoofPart`: one undo step, and the tool's notice). Only where that click fits it at once: not inside a
    // bay's or conservatory's footprint (the click roofs that part, `partAt`), nor where the tool asks to replace
    // hand-drawn planes, or refuses; the row's Draw the roof starts the tool there.
    case 'fit_roof': return acting((current, all) => {
      const z = Math.floor(current.coordinates[0]?.z ?? 0);
      const at = rooflessParts(all, z).find(({ walls }) => walls[0]!.id === current.id)?.at;
      const target = at && roofToolTarget(all, z, at);
      if (!at || partAt(all, at, z) || !target || 'problem' in target || target.taken || handDrawnRoofOver(all, target.outline, target.level).length) return null;
      return { at, level: target.level };
    }, () => 'Draw the roof', (part) => {
      const placed = drawRoofPart(store.getState(), part);
      if ('problem' in placed) return { why: placed.problem };
    });
    case 'place_again': return acting((current, all) => { const part = partOf(current, all); return part?.host ? { anchor: part.anchor, host: part.host } : null; },
      () => 'Place again', ({ anchor, host: wall }) => {
        const problem = placePartAgain(store, anchor, wall, host.epc);
        const editor = own(anchor);
        // The part editor shows its own placing's outcome (`onPlaced`).
        if (editor) return void editor.onPlaced(problem);
        reselectPart(store, getHemieBundle(anchor)!.bundle_id);
        return problem ? { why: problem } : undefined;
      });
    case 'detach': return acting((current, all) => partOf(current, all), () => 'Detach',
      ({ anchor }) => { const editor = own(anchor); if (editor) editor.detach(); else detachPart(store, anchor); });
    // A wall whose top does not meet the storey above: the one height that meets it (`floorStackWarning`).
    case 'stack_height': return acting((current, all) => {
      const { floors, complianceSettings } = store.getState();
      return getFloorStackWarnings(all, floorsAtDwellingLevel(floors, all, complianceSettings)).get(current.id)?.height;
    },
      (height) => `Use ${height} m`, (height) => void changeWithUndo(store, `Set the height of '${name}' to ${height} m.`, () => {
        store.getState().updateElement(id, { height } as Partial<Element>);
      }));
    // A ground floor whose storey's walls stand on the storey's base: the storey's base, as the floor picker's Base sets it.
    case 'storey_base': return acting((current, all) => groundFloorStoreyMiss(current, all, store.getState().floors), ({ base }) => `Use ${base} m`,
      (move) => setStoreyBase(store, move));
    // Walls drawn at their height above the ground: that height goes in the one setting that holds it.
    case 'zone_base': return acting((_, all) => {
      const frame = ventilationZoneBaseFrame(all, resolveEffectiveVentilationBaseHeight(store.getState()));
      return frame.problem === undefined ? undefined : frame.drawnBase;
    }, (base) => `Set the zone base to ${base} m`, (base) => void changeWithUndo(store, `Set the ventilation zone base height to ${base} m.`, () => {
      store.getState().setComplianceSettings({ Ventilation_ventilation_zone_base_height: base });
    }));
    // Window parts the target cannot use: the Advanced Fields control's Convert to a single opening.
    case 'single_opening': return acting((current) => {
      const openings = classifyWindowOpenings(current as unknown as WindowOpeningSource);
      return openings.kind === 'rows' && openings.source === 'parts' ? current : null;
    }, () => 'Convert to a single opening', (current) => {
      // The parts it removes are not on every surface the button is: the notice names them, as the control does.
      changeWithUndo(store, `Converted '${name}' to a single opening. ${singleOpeningNote(windowPartCount(current as unknown as WindowOpeningSource))}`, () => {
        store.getState().updateElement(id, buildConvertToSingleOpeningPatch(current as unknown as WindowOpeningSource) as Partial<Element>);
      });
    });
    // An opening the target cannot take, or the windows a part's wall cannot hold. On any other wall the fix would
    // delete other elements, and the message may not say delete.
    case 'delete': return acting((current, all) => {
      const going = wallOpeningKind(current) || getHemieBundle(current) ? partFixDeletes(current, all) : [];
      return going.length ? going : null;
    }, deleteFixLabel, (going) => {
      // With what each opening hosts (one owner: `collectDeletedWithHosts`), and never its bay, as `deletionSet` would.
      const ids = going.map((e) => e.id);
      const hosted = collectDeletedWithHosts(store.getState().elementsById, ids);
      const more = hosted.length ? ` and ${hosted.length} ${hosted.length > 1 ? 'elements' : 'element'} with ${ids.length > 1 ? 'them' : 'it'}` : '';
      changeWithUndo(store, `Deleted ${going.map((e) => `'${e.name}'`).join(', ')}${more}.`, () => store.getState().removeElements([...ids, ...hosted]));
    });
    // A link with no target, or one the model does not have: the model's only candidate. A click that finds none, or
    // several, says so and names the fix.
    case 'link': {
      const shown = onlyLink(element, elementsOf(store.getState().elementsById), issue.fieldKey);
      if (!shown) return undefined;
      return {
        label: shown.label,
        run: () => {
          const model = now();
          const link = model && onlyLink(model.current, model.all, issue.fieldKey);
          if (!link) {
            const why = model && noOnlyLink(model.current, model.all);
            return why ? { why, plain: true } : fixNotNeeded(name);
          }
          changeWithUndo(store, `Linked '${name}' to '${link.name}'.`, () => store.getState().updateElement(id, link.patch));
        },
      };
    }
    // A zone's fix, above.
    case 'simplified_bridging_no': return undefined;
  }
}

/**
 * Use the space labels, in the zone editor and on the run lists' row: the zone's floor areas (the treated floor area,
 * and the living room and rest of dwelling areas where the target splits it) and the room counts not typed take what
 * the labels give (`syncDerivedValuesFromSpaceLabels`), one undo step; the notice names the counts only if one changed.
 */
export const takeSpaceLabels = (store: GeometryStoreApi, zoneName: string) => {
  const counts = () => Object.keys(DWELLING_COUNT_FIELD_LABELS).map((key) => (store.getState().complianceSettings as Record<string, unknown>)[key]);
  const before = counts();
  const id = changeWithUndo(store, `Set the floor areas of '${zoneName}' from the space labels.`, () => store.getState().syncDerivedValuesFromSpaceLabels());
  // The notice names the room counts only when the labels changed one (a typed count stays).
  if (id !== null && counts().some((count, index) => count !== before[index])) {
    amendUndoToast(id, { message: `Set the floor areas of '${zoneName}', and each room count you did not type, from the space labels.` });
  }
};

/** A source's value as a button: shown while `find` gives one, and run on the one it gives then (else why not). */
const sourceAction = (find: () => { label: string; act: () => void } | null, name: string): IssueAction | undefined => {
  const shown = find();
  return shown ? {
    label: shown.label,
    run: () => {
      const found = find();
      if (!found) return fixNotNeeded(name);
      found.act();
    },
  } : undefined;
};

/**
 * A zone field its source would change, by the zone editor's own button: Use the space labels (the treated floor area the
 * labels give) and Use the drawing (the floor area and the height). Shown only while the source
 * gives a value above 0 that differs from the zone's; for the floor area, only where the space labels do not give it
 * and the zone's cuts work out.
 */
function zoneSourceAction(store: GeometryStoreApi, zoneId: string, fieldKey: string): IssueAction | undefined {
  const name = store.getState().zones.find((zone) => zone.id === zoneId)?.name ?? 'Zone';
  return sourceAction(() => {
    const state = store.getState();
    const zone = state.zones.find((candidate) => candidate.id === zoneId);
    if (!zone) return null;
    const elements = elementsOf(state.elementsById);
    if (fieldKey === TREATED_FLOOR_AREA_FIELD) {
      const labels = state.spaceLabelIds.flatMap((id) => (state.spaceLabelsById[id]?.zoneId === zoneId ? [state.spaceLabelsById[id]!] : []));
      return getTreatedFloorAreaLabelMismatch(zone, labels, analyzeZoneSpaceLabels(zoneId, labels, elements))
        ? { label: USE_SPACE_LABELS, act: () => takeSpaceLabels(store, zone.name) } : null;
    }
    if (fieldKey !== 'floorArea' && fieldKey !== 'height') return null;
    // Only where the zone editor offers the same button: not a height an existing building's target does not read.
    if (fieldKey === 'height' && state.existingBuilding()) return null;
    // A floor area the space labels give is theirs (the treated floor area's Use the space labels), as is one a cut leaves unknown.
    if (fieldKey === 'floorArea' && (zone._areaSource === LABEL_AREA_SOURCE || zoneCutProblem(zone, state.elementsById, state.floors, state.globalOrientationOffset))) return null;
    const source = ZONE_SOURCES[fieldKey];
    const value = source.derive(zone, elements);
    if (value === undefined || !(value > 0) || Math.abs((Number.isFinite(zone[fieldKey]) ? zone[fieldKey] : 0) - value) <= 0.005) return null;
    const shown = `${formatSourceValue(value)} ${source.unit}`;
    return {
      label: `${source.useLabel}: ${shown}`,
      act: () => changeWithUndo(store, `Set the ${fieldKey === 'height' ? 'height' : 'floor area'} of '${zone.name}' to ${shown}.`,
        () => store.getState().updateZone(zoneId, source.patch(value))),
    };
  }, name);
}

/**
 * A Global Settings row that is not set while the space labels or the drawing give its value (the row's hint): the
 * button takes that value, as Global Settings' Use the drawing does (the setting cleared; `fileRowsAfterWrite`).
 */
function settingsSourceAction(store: GeometryStoreApi, field: string): IssueAction | undefined {
  const label = (METADATA_INPUT_LABELS[field] ?? field).replace(/\s*\([^)]*\)$/, '').toLowerCase();
  return sourceAction(() => {
    const use = store.getState().unsetSettingsRows().find((row) => row.key === field)?.use;
    return use ? {
      label: `${use.label}: ${use.shown}`,
      act: () => changeWithUndo(store, `Set the ${label} to ${use.shown}.`,
        () => store.getState().setComplianceSettings({ [metadataSettingKey(field)]: undefined })),
    } : null;
  }, label);
}

/** The zone editor's No for simplified thermal bridging, as a fix button: shown while the zone has it on. */
function zoneBridgingNo(store: GeometryStoreApi, zoneId: string): IssueAction | undefined {
  const name = store.getState().zones.find((zone) => zone.id === zoneId)?.name ?? 'Zone';
  return sourceAction(() => {
    const zone = store.getState().zones.find((one) => one.id === zoneId && one.simplifiedThermalBridging);
    return zone ? {
      label: 'Set simplified thermal bridging to No',
      act: () => changeWithUndo(store, `Set simplified thermal bridging of '${zone.name}' to No.`, () => store.getState().updateZone(zoneId, { simplifiedThermalBridging: false })),
    } : null;
  }, name);
}

/** A field's own fix: two fields of an element can have one message (a tank's two coils), and each button acts on its own. */
export const fieldActionKey = (message: string, fieldKey: string | undefined): string => `${fieldKey ?? ''}\u0000${message}`;

/** The fix buttons of an element's issues, by the message as the element's editor shows it, with its field when another field has the same message (`issueAction`). */
export function elementIssueActions(store: GeometryStoreApi, element: Element,
  { issues, warnings }: { issues: readonly ValidationIssue[]; warnings: readonly ValidationIssue[] }, epc: boolean): Map<string, IssueAction> {
  const actions = new Map<string, IssueAction>();
  for (const issue of [...issues, ...warnings]) {
    const action = issueAction(store, { elementId: element.id, fieldKey: issue.fieldKey, fix: issue.fix, code: issue.code, message: issue.message }, { epc });
    if (!action) continue;
    const message = compactElementMessage(issue.message, element);
    actions.set(actions.has(message) ? fieldActionKey(message, issue.fieldKey) : message, action);
  }
  return actions;
}
