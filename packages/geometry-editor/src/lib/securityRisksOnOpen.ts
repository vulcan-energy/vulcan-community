// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TargetRules } from '../../../geometry-editor-host/src/schemaPort';
import engineFacts from '../../../../data/engine-facts/defaults.json';
import { runOpenFix } from '../geometry/io/openFixes';
import type { Element, Floor } from '../geometry/types';
import { groundFloors } from './dwellingStorey';
import type { GroundFloors } from './groundFloorRule';
import { getHemieBundle } from './hemieBundles';
import { listed as named, openNoticeLine } from './openNoticeLine';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { getFloorControlParentElement } from './parentControlledFloor';
import { isSecurityRiskChosen, OLD_SECURITY_RISK_MARK, securityRiskChosen, storeySecurityRisk, withoutUnchosenRisk, withoutUnchosenSecurityRisk } from './windowSecurityRisk';

type Dormer = Readonly<{ thermal_overrides?: Readonly<{ window?: Readonly<Record<string, unknown>> }> }>;

/** The ground floor that a file from before `ground_floor` ran with. */
const releasedGroundFloor = (floors: GroundFloors): number => floors.released;

const dormerOf = (element: Element) => element.extra_json?.dormer_bundle as Dormer | undefined;

/**
 * The last step of opening a model, after every other correction: each stored security risk that the assessor did not choose goes,
 * and the converter gives the window its value from its storey (`hemie_security.rs`). A line names a window only where the value that
 * the released app sent for it differs from the one it takes now. The app's open and a run both take this step, and nothing else
 * reads or writes a saved risk on open.
 *
 * Only the mark of `WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR` shows a choice. An earlier editor marked its own fills as well as picks
 * (`OLD_SECURITY_RISK_MARK`), and nothing in the file tells them apart: the line asks the assessor to choose the value again.
 *
 * `changed` is each element that loses a value or a mark, `listed` the windows that a line names. `saved`: the windows as the file holds
 * them, by id. `elementsById`: the model now. `ranWithTemplate`: a HEM:FHS file from before Vulcan asked for design facts, whose blank risk
 * ran with the defaults template's No. `ventilationBase`: the ventilation zone base height the model states, if any.
 * `vulcanWriter`: the file's writer, since only a file from before `ground_floor` ran with another ground floor.
 */
export function securityRisksOnOpen({ saved, elementsById, floors, settings, ventilationBase, rules, ranWithTemplate, vulcanWriter }: Readonly<{
  saved: ReadonlyMap<string, Element>;
  elementsById: Readonly<Record<string, Element>>;
  floors: Pick<Floor, 'id' | 'zIndex'>[];
  settings: Parameters<typeof groundFloors>[0];
  ventilationBase: () => number | undefined;
  rules: Pick<TargetRules, 'modelProfile' | 'constructionBands'>;
  ranWithTemplate: boolean;
  vulcanWriter: number;
}>): { lines: string[]; changed: Record<string, Element>; listed: Element[] } {
  const existing = rules.modelProfile === 'epc' && rules.constructionBands;
  const elements = Object.values(elementsById);
  const floorsNow = groundFloors(settings, elementsById, existing ? ventilationBase() : undefined);
  const { ground } = floorsNow;
  const ranOn = runOpenFix('releasedGroundFloor', vulcanWriter, () => releasedGroundFloor(floorsNow), ground);
  /** A window in a roof of an existing building: No on any storey, as HEMIE takes it. */
  const inRoof = (window: Element) => existing && (Number((window as { pitch?: unknown }).pitch ?? 90) <= engineFacts.wall_pitch.roof_up_to
    || dormerOf(window) !== undefined || getHemieBundle(getFloorControlParentElement(window, elementsById as Record<string, Element>))?.kind === 'roof');
  const given = (window: Element, at = window, from = ground) => !inRoof(window) && storeySecurityRisk(at, floors, from);

  const changed: Record<string, Element> = {};
  const moved: { window: Element; now: boolean }[] = [];
  for (const element of elements) {
    const chosen = isSecurityRiskChosen(element);
    // A window with no drawing has no storey: it keeps the value it states, as the converter does.
    const drawn = element.type === 'BuildingElementTransparent' && !!element.coordinates?.length;
    let next = drawn ? withoutUnchosenSecurityRisk(element) : element;
    if (!drawn && element.extra_json?.[OLD_SECURITY_RISK_MARK] !== undefined) next = { ...element, extra_json: withoutUnchosenRisk(element.extra_json, true) } as Element;
    // A dormer holds its windows' values for its next draw too.
    const dormer = dormerOf(next);
    const ofDormer = dormer?.thermal_overrides?.window;
    const kept = ofDormer && withoutUnchosenRisk(ofDormer, securityRiskChosen(undefined, ofDormer[WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key]));
    if (kept !== ofDormer) next = { ...next, extra_json: { ...next.extra_json, dormer_bundle: { ...dormer, thermal_overrides: { ...dormer!.thermal_overrides, window: kept } } } } as Element;
    if (next !== element) changed[element.id] = next;

    const was = saved.get(element.id);
    if (!drawn || chosen || !was || rules.modelProfile === 'core') continue;
    const own = was.extra_json?.security_risk;
    // The released app sent a stored value, but on an existing building only one with its mark.
    const sent = typeof own === 'boolean' && (!existing || was.extra_json?.[OLD_SECURITY_RISK_MARK] === true) ? own
      : existing ? given(element, was, ranOn) : ranWithTemplate ? false : undefined;
    const now = given(element);
    if (sent !== undefined && sent !== now) moved.push({ window: element, now });
  }

  const lines = ([
    [false, false, 'above the ground floor of the building'], [false, true, 'in a roof'], [true, false, 'on the ground floor of the building or below it'],
  ] as const).flatMap(([now, roof, place]) => {
    const windows = moved.filter((entry) => entry.now === now && inRoof(entry.window) === roof).map(({ window }) => window);
    if (!windows.length) return [];
    const many = windows.length > 1;
    return [openNoticeLine({
      what: `Security risk of ${named(windows.map((window) => window.name))}`, before: now ? 'No' : 'Yes', after: now ? 'Yes' : 'No',
      why: `the ${many ? 'windows are' : 'window is'} ${place}. The overheating result can change. If you chose it yourself, choose it again on the ${many ? 'windows' : 'window'}`,
    })];
  });
  return { lines, changed, listed: moved.map(({ window }) => changed[window.id] ?? window) };
}
