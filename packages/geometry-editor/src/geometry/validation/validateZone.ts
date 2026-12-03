// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Zone } from '../types';
import type { ValidationIssue, ValidationResult } from './types';
import { zoneHasDetailedThermalBridging } from './detectMissingElements';
import { getZoneFloorLevelsMissingTfa } from '../../lib/zoneDerivation';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';

export type ZoneValidationContext = {
  elementsById?: Record<string, Element>;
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
    issues.push(issue('Name is required', 'name'));
  }
  if (!isPositiveFinite(zone.floorArea)) {
    issues.push(issue('Floor Area cannot be 0', 'floorArea'));
  }
  if (!context.constructionBands && !isPositiveFinite(zone.height)) {
    issues.push(issue('Height cannot be 0', 'height'));
  }
  if (!context.constructionBands && !isPositiveFinite(zone.volume)) {
    issues.push(issue('Volume cannot be 0', 'volume'));
  }

  if (isPrimaryFhsZone) {
    const livingroomArea = zone.livingroom_area;
    const restOfDwellingArea = zone.restofdwelling_area;
    const hasLivingroomArea = typeof livingroomArea === 'number' && Number.isFinite(livingroomArea);
    const hasRestOfDwellingArea =
      typeof restOfDwellingArea === 'number' && Number.isFinite(restOfDwellingArea);

    // In the field's words (the zone's "Living" and "Rest of dwelling"), saying what to do (UI_Conventions §5).
    if (!hasLivingroomArea) {
      issues.push(fhsIssue('Enter the living area on the first zone.', 'livingroom_area'));
    }
    if (!hasRestOfDwellingArea) {
      issues.push(fhsIssue('Enter the rest of dwelling area on the first zone.', 'restofdwelling_area'));
    }
    if (hasLivingroomArea && livingroomArea! < 0) {
      issues.push(fhsIssue('Living area cannot be negative. Enter 0 or more.', 'livingroom_area'));
    }
    if (hasRestOfDwellingArea && restOfDwellingArea! < 0) {
      issues.push(fhsIssue('Rest of dwelling area cannot be negative. Enter 0 or more.', 'restofdwelling_area'));
    }
    if (hasLivingroomArea && hasRestOfDwellingArea) {
      const splitTotal = livingroomArea! + restOfDwellingArea!;
      if (typeof zone.floorArea === 'number' && Number.isFinite(zone.floorArea) && Math.abs(splitTotal - zone.floorArea) > 0.005) {
        issues.push(
          fhsIssue(
            `Living and rest of dwelling add up to ${splitTotal.toFixed(2)} m², but the treated floor is ${zone.floorArea.toFixed(2)} m². Make them add up to it.`,
            'restofdwelling_area',
          ),
        );
      }
    }
  }

  // In FHS mode the labels own this value, and validateSpaceLabels compares against them.
  if (!context.complianceValidationEnabled && zone._floorAreaUserOverride && zone._derivedFloorArea && zone._derivedFloorArea > 0) {
    const diff = Math.abs(zone.floorArea - zone._derivedFloorArea);
    if (diff > 0.005) {
      warnings.push(warn(
        `Floor area ${zone.floorArea} m² ≠ geometry ${zone._derivedFloorArea} m²`,
        'floorArea'
      ));
    }
  }

  if (!context.constructionBands && zone._heightUserOverride && zone._derivedHeight && zone._derivedHeight > 0) {
    const heightDiff = Math.abs(zone.height - zone._derivedHeight);
    if (heightDiff > 0.005) {
      warnings.push(warn(
        `Height ${zone.height} m ≠ storeys ${zone._derivedHeight} m`,
        'height'
      ));
    }
  }

  if (zone._groundFloorLevels && zone._groundFloorLevels.length > 1) {
    const levels = zone._groundFloorLevels.join(', ');
    warnings.push(warn(
      `Ground on multiple Z (${levels}) — area may double-count`,
      'floorArea'
    ));
  }

  if (context.elementsById) {
    const elements = Object.values(context.elementsById);
    const missingTfaZ = getZoneFloorLevelsMissingTfa(zone.id, elements);
    if (missingTfaZ.length > 0) {
      const codes = missingTfaZ.map(fhsFloorCodeForCanvasFloor);
      const one = codes.length === 1;
      const storeys = one ? codes[0] : `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}`;
      warnings.push(warn(
        // The kinds of floor that count as treated floor (getTreatedFloorElements).
        one ? `${storeys} has no treated floor. If ${storeys} is a storey, draw its floor: a ground floor, an exposed floor or an internal floor.`
          : `${storeys} have no treated floor. If they are storeys, draw their floors: ground floors, exposed floors or internal floors.`,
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
    issues.push(issue('This HEM version needs thermal bridges. Set Simplified thermal bridging to No, then click Add thermal bridges on the plan.', 'simplifiedThermalBridging'));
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
