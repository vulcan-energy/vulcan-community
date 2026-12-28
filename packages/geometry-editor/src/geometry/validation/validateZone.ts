// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor, Zone } from '../types';
import type { ValidationIssue, ValidationResult } from './types';
import { zoneHasDetailedThermalBridging } from './detectMissingElements';
import { getZoneFloorLevelsMissingTfa, areasWithNoFloorFaults, LABEL_AREA_SOURCE, zoneCutProblem } from '../../lib/zoneDerivation';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { formatSourceValue } from '../../lib/fieldSource';
import { positiveMessage } from '../../lib/rangeMessage';
import { isMaterialTreatedAreaDifference } from '../../lib/spaceLabelGeometry';

export type ZoneValidationContext = {
  elementsById?: Record<string, Element>;
  /** The storeys, for the zone's derived height (`zoneCutProblem`), as the store derives it. */
  floors: Floor[];
  /** The drawing's turn from north. */
  globalOrientationOffset?: number;
  complianceValidationEnabled?: boolean;
  primaryFhsZoneId?: string;
  /**
   * False where the target takes thermal-bridge records only (see `simplifiedThermalBridgingOffered`). Required, as is
   * `constructionBands`: each caller states what its target reads, so a ticked zone's note never shows where the tick is
   * not read.
   */
  simplifiedThermalBridgingOffered: boolean;
  /**
   * An existing building (construction bands): the converter reads only the zone's areas, not its
   * height or volume, and takes thermal bridging from the age band, not from the zone's records.
   */
  constructionBands: boolean;
};

/** A numeric cell that held text on load blocks, as in the converter (E055 or a schema type error). */
export const nonNumericCellIssues = (
  cells: Record<string, string> | undefined,
  fieldKey: (column: string) => string = (column) => column,
): ValidationIssue[] => Object.entries(cells ?? {}).map(([column, text]) => ({
  source: 'geometry',
  fieldKey: fieldKey(column),
  message: `${column.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')} is '${text}', which is not a number. Enter a number.`,
}));

const ZONE_FIELD_BY_COLUMN: Readonly<Record<string, string>> = { floor_area: 'floorArea' };

export const validateZone = (zone: Zone, context: ZoneValidationContext): ValidationResult => {
  const issues: ValidationIssue[] = nonNumericCellIssues(zone.nonNumericCells, (column) => ZONE_FIELD_BY_COLUMN[column] ?? column);
  const warnings: ValidationIssue[] = [];
  const primaryFhsZoneId = context.primaryFhsZoneId;
  const isPrimaryFhsZone =
    context.complianceValidationEnabled && primaryFhsZoneId && zone.id === primaryFhsZoneId;

  const issue = (message: string, fieldKey?: string): ValidationIssue => ({ message, fieldKey, source: 'geometry' });
  const warn = (message: string, fieldKey?: string): ValidationIssue => ({ message, fieldKey, source: 'geometry' });
  const fhsIssue = (message: string, fieldKey?: string): ValidationIssue => ({ message, fieldKey, source: 'fhs' });
  const isPositiveFinite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;

  if (!zone.name || zone.name.trim() === '') {
    issues.push(issue('Enter a name for the zone.', 'name'));
  }
  if (!isPositiveFinite(zone.floorArea)) {
    issues.push(issue(positiveMessage('Floor area', zone.floorArea), 'floorArea'));
  }
  if (!context.constructionBands && !isPositiveFinite(zone.height)) {
    issues.push(issue(positiveMessage('Height', zone.height), 'height'));
  }
  if (!context.constructionBands && !isPositiveFinite(zone.volume)) {
    issues.push(issue('Enter the floor area and height to give the zone volume.', 'volume'));
  }

  // The rest of the dwelling is the treated floor less the living room area (`restOfDwellingArea`): only the
  // living room area is asked for, entered on the zone or given by a living room label.
  const livingroomArea = zone.livingroom_area;
  const hasLivingroomArea = typeof livingroomArea === 'number' && Number.isFinite(livingroomArea);
  if (isPrimaryFhsZone && !hasLivingroomArea) {
    issues.push(fhsIssue('Enter the living room area, or label the living room.', 'livingroom_area'));
  }
  // The primary zone's areas are the ones the run reads (the export writes another zone's rest as its floor area).
  const isPrimaryZone = primaryFhsZoneId !== undefined && zone.id === primaryFhsZoneId;
  if (isPrimaryZone && hasLivingroomArea && livingroomArea <= 0) {
    // A dwelling has a living room, so its area is more than 0.
    issues.push(issue('Enter the living room area. It must be more than 0 m².', 'livingroom_area'));
  } else if (isPrimaryZone && hasLivingroomArea && isPositiveFinite(zone.floorArea) && livingroomArea - zone.floorArea > 0.005) {
    issues.push(issue(`The living room area is more than the treated floor area of ${formatSourceValue(zone.floorArea)} m². Enter a smaller area.`, 'livingroom_area'));
  }

  // In FHS mode the labels own the value they give. A material difference from the labels is validateSpaceLabels' error on
  // every target, so this warning names only a smaller one there. An area typed over the drawing is named on every target.
  if (!(context.complianceValidationEnabled && zone._areaSource === LABEL_AREA_SOURCE) && zone._floorAreaUserOverride && zone._derivedFloorArea && zone._derivedFloorArea > 0) {
    const diff = Math.abs(zone.floorArea - zone._derivedFloorArea);
    const labelError = isPrimaryZone && zone._areaSource === LABEL_AREA_SOURCE && isMaterialTreatedAreaDifference(diff, zone._derivedFloorArea);
    if (diff > 0.005 && !labelError) {
      warnings.push(warn(
        `The floor area, ${zone.floorArea} m², differs from the drawing, ${zone._derivedFloorArea} m². Use the floor area the drawing gives, ${zone._derivedFloorArea} m².`,
        'floorArea'
      ));
    }
  }

  if (!context.constructionBands && zone._heightUserOverride && zone._derivedHeight && zone._derivedHeight > 0) {
    const heightDiff = Math.abs(zone.height - zone._derivedHeight);
    if (heightDiff > 0.005) {
      warnings.push(warn(
        `The mean height, ${zone.height} m, differs from the drawing, ${zone._derivedHeight} m. Use the mean height the drawing gives, ${zone._derivedHeight} m.`,
        'height'
      ));
    }
  }

  if (zone._groundFloorLevels && zone._groundFloorLevels.length > 1) {
    const levels = zone._groundFloorLevels.join(', ');
    warnings.push(warn(
      `The zone has ground floors on more than one floor level (${levels}), so their area can count twice. Draw the ground floors on one floor level.`,
      'floorArea'
    ));
  }

  if (context.elementsById) {
    // A cut Vulcan cannot make leaves the zone's floor area or height unknown: the run stops.
    const cutProblem = zoneCutProblem(zone, context.elementsById, context.floors, context.globalOrientationOffset);
    if (cutProblem) issues.push(issue(cutProblem, 'floorArea'));
    const elements = Object.values(context.elementsById);
    // A storey whose walls enclose an area that stops the run (`areasWithNoFloorFaults`) has that error on its walls.
    const refused = new Set(areasWithNoFloorFaults(context.elementsById, [zone])
      .filter((area) => area.walls.some((wall) => wall.zoneId === zone.id)).map((area) => area.level));
    const missingTfaZ = getZoneFloorLevelsMissingTfa(zone.id, elements).filter((level) => !refused.has(level));
    if (missingTfaZ.length > 0) {
      const codes = missingTfaZ.map(fhsFloorCodeForCanvasFloor);
      const one = codes.length === 1;
      const storeys = one ? codes[0] : `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}`;
      warnings.push(warn(
        // The kinds of floor that count as treated floor (getTreatedFloorElements).
        one ? `${storeys} has no treated floor. Draw a ground floor, an exposed floor or an internal floor on ${storeys}, if ${storeys} is a storey.`
          : `${storeys} have no treated floor. Draw a ground floor, an exposed floor or an internal floor on each, if they are storeys.`,
        'floorArea',
      ));
    }
  }

  const hasDetailedThermalBridging = context.elementsById
    ? zoneHasDetailedThermalBridging(zone.id, context.elementsById)
    : false;

  const offered = context.simplifiedThermalBridgingOffered;
  // An existing building takes its thermal bridging from the age band: the zone's are not read.
  const zoneBridgingRead = !context.constructionBands;
  if (zoneBridgingRead && zone.simplifiedThermalBridging && !offered) {
    issues.push({ ...issue('This HEM version does not use simplified thermal bridging. Set simplified thermal bridging to No, then add the thermal bridges.', 'simplifiedThermalBridging'), fix: 'simplified_bridging_no' });
  } else if (zoneBridgingRead && zone.simplifiedThermalBridging) {
    // A new build (HEM:FHS, HEM:EPC) takes the total for early design; the HEM guidance for a new dwelling asks for
    // a psi per junction. Never a blocker (method-note: new-build-simplified-thermal-bridging, epc-simplified-thermal-bridging).
    const note = 'The HEM guidance asks for a psi for each junction of a new dwelling, not simplified thermal bridging';
    warnings.push(warn(hasDetailedThermalBridging ? `${note}. It also replaces the zone's thermal bridges in the calculation.` : `${note}.`, 'simplifiedThermalBridging'));
  }

  // A zone with no thermal bridges is the converter's E_ZONE_THERMAL_BRIDGING, which blocks the run on every
  // target that reads the zone's bridges; the editor shows it from the live target preflight.

  return {
    hasIssues: issues.length > 0,
    issues,
    hasWarnings: warnings.length > 0,
    warnings,
  };
};
