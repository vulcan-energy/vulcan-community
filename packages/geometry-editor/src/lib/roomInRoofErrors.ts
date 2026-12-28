// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementOpaque, Element, Floor } from '../geometry/types';
import { elementCsvSection } from '../geometry/io/geometryCsvLayouts';
import { getElementEffectiveArea, getElementGrossArea, getOpaqueElementExportGeometry, heightBelowStoreyAbove } from './elementArea';
import { elementRow } from './elementRow';
import { askRoomInRoofRule, type RoomRuleError } from './roomInRoofRule';

/** What the saved row's sizes are worked out from besides the element: the model, its floors and north. */
interface RowModel { elementsById: Record<string, Element>; floors: Floor[]; globalOrientationOffset: number }

/**
 * The sizes Save writes in the element's row, which it works out from the drawing (`ioSlice` `generateCSV`): a wall's
 * or plane's area net of its openings and the storey above, and an opaque element's width and height.
 */
function savedSizes(element: Element, model: RowModel): Record<string, number> {
  const net = () => getElementEffectiveArea(element, model.elementsById, model.floors, model.globalOrientationOffset);
  if (element.type === 'BuildingElementOpaque') {
    const geometry = getOpaqueElementExportGeometry(element as BuildingElementOpaque, model.globalOrientationOffset);
    return { area: net(), width: geometry.width, height: heightBelowStoreyAbove(element, geometry, model.elementsById, model.floors) };
  }
  if (element.type === 'BuildingElementAdjacentConditionedSpace') return { area: getElementGrossArea(element) };
  if (element.type === 'BuildingElementPartyWall' || element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple') return { area: net() };
  return {};
}

/** The element as its saved row, with the sizes Save writes. */
const asRow = (element: Element, zone: string, model: RowModel): Record<string, unknown> =>
  elementRow(element, zone, Object.fromEntries(Object.entries(savedSizes(element, model)).filter(([, value]) => value > 0)));

/**
 * The errors the converter's room rule gives the model `elements` draw (none with no room in the roof), with the floors
 * and north of `model`; `zone` names its zone in the paths.
 */
export function roomInRoofErrors(elements: readonly Element[], model: Pick<RowModel, 'floors' | 'globalOrientationOffset'>, zone = ''): RoomRuleError[] {
  const rows: RowModel = { ...model, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])) };
  // The planes' orientation cells are turned by north, as Save writes them; the converter turns them back.
  const sections: Record<string, Record<string, unknown>[]> = { Metadata: [{ Field: 'GlobalOrientationOffset', Value: model.globalOrientationOffset }] };
  for (const element of elements) {
    const section = elementCsvSection(element.type);
    if (section && (element.coordinates?.length ?? 0) > 0) (sections[section] ??= []).push(asRow(element, zone, rows));
  }
  return askRoomInRoofRule(JSON.stringify(sections));
}
