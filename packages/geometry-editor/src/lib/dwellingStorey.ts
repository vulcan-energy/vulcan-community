// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { elementCsvSection } from '../geometry/io/geometryCsvLayouts';
import type { Element } from '../geometry/types';
import { elementRow } from './elementRow';
import { askGroundFloorRule, groundFloorRule, type GroundFloors } from './groundFloorRule';
import { statedBuildType } from './hemieFabric';

type StoreySettings = Readonly<{ build_type?: string; storey_of_dwelling?: number; unreadMetadataRows?: Record<string, string> }>;

/** Whether a build type is a house's, one with no home over or under it (each target names its own types); undefined when none is stated. */
export const isHouseType = (buildType: string | undefined): boolean | undefined =>
  buildType === undefined ? undefined : buildType !== 'flat' && buildType !== 'maisonette';

/** The last model asked about, for the storey labels, which all ask about one. */
let kept: { elementsById: object; rule: unknown; answers: Map<string, GroundFloors> } | null = null;

/** The building's ground floor as the converter finds it. `baseHeight`: the height the model states, on an existing building only. */
export function groundFloors(settings: StoreySettings | undefined, elementsById: Readonly<Record<string, Element>>, baseHeight?: number): GroundFloors {
  const facts = { General_build_type: statedBuildType(settings), General_storey_of_dwelling: settings?.storey_of_dwelling };
  const key = JSON.stringify([facts, baseHeight]);
  if (kept?.elementsById !== elementsById || kept.rule !== groundFloorRule()) kept = { elementsById, rule: groundFloorRule(), answers: new Map() };
  const { answers } = kept;
  const answered = answers.get(key);
  if (answered) return answered;
  const sections: Record<string, Record<string, unknown>[]> = { Metadata: Object.entries(facts).flatMap(([Field, Value]) => (Value === undefined ? [] : [{ Field, Value }])) };
  for (const element of Object.values(elementsById)) {
    const section = elementCsvSection(element.type);
    if (section && (element.type === 'BuildingElementGround' || element.coordinates?.length === 2)) (sections[section] ??= []).push(elementRow(element, 'Z'));
  }
  const answer = askGroundFloorRule(JSON.stringify(sections), baseHeight);
  answers.set(key, answer);
  return answer;
}

/**
 * Whether the plan is drawn lower than the home stands. No storey of such a plan is the building's ground or basement
 * storey. A flat drawn on its own storey (F3) leaves F1 the ground. Only a flat or maisonette with a stated storey can be, so no other
 * asks; one whose converter rules still load counts as one: its storeys then show their codes alone.
 */
export const drawnBelowItsStorey = (settings: StoreySettings | undefined, elementsById: Readonly<Record<string, Element>>): boolean =>
  settings?.storey_of_dwelling !== undefined && !isHouseType(statedBuildType(settings)) && (!groundFloorRule() || groundFloors(settings, elementsById).ground < 0);
