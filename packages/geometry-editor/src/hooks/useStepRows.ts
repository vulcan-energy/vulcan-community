// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import { runBlockerRows, runNoticeRows } from '../lib/buildErrorDisplay';
import { resolveIssueTarget } from '../lib/issueTarget';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { energyEditorIssue, panelElementEntries, stepRows, targetSteps, type StepRow } from '../components/canvas/elementsZonesPanelModel';
import type { BuildErrorItem } from '../types/buildErrors';
import { useGeometryStore } from '../stores/geometryStore';
import { useMissingElements } from './useMissingElements';
import { useTargetRules } from './useTargetRules';
import { usePresetAskedOf } from './useModelPresetChooser';

const NO_ITEMS: readonly BuildErrorItem[] = [];

/**
 * The one reading of the model's problems (`stepRows`): the Elements panel lists these rows, and its counts, the run
 * control's counts and blocked state, and the Run blockers list all read them, red and amber alike.
 * `reported`: a Save's own items, shown beside the live check's.
 */
export function useStepRows(reported: readonly BuildErrorItem[] = NO_ITEMS) {
  const zones = useGeometryStore((state) => state.zones);
  const elementIds = useGeometryStore((state) => state.elementIds);
  const elementsById = useGeometryStore((state) => state.elementsById);
  const targetValidation = useGeometryStore((state) => state.targetValidation);
  // Once the engine has checked the model, a Part F row is red only as the engine's own blocker (toAddBlocksRun).
  const engineChecked = !!targetValidation?.engineChecked;
  const unsetSettings = useGeometryStore((state) => state.unsetSettingsRows());
  const checks = useGeometryStore((state) => state.modelChecks());
  // The store's own element check: the converter's items have their own rows, so they are not merged into it.
  const validateElement = useGeometryStore((state) => state.validateElement);
  // An element the host flags (overheating) is checked again without its findings.
  const hostFindings = useGeometryStore((state) => state.hostValidationFindings);
  const validateElementOwn = useGeometryStore((state) => state.validateElementOwn);
  // The element checks' model-wide inputs (defaults, floors, labels, settings): the rows follow them.
  const validationContext = useGeometryStore((state) => state.getElementValidationContext());
  const missing = useMissingElements();
  const rules = useTargetRules();
  const epcForm = usesEpcGlobalValues(rules.requiredMetadataRows);
  const hideBridges = !!rules.constructionBands;
  const presetOf = usePresetAskedOf();
  return useMemo(() => {
    void validationContext;
    const model = { zones, elements: Object.values(elementsById) };
    const converter = [reported, targetValidation?.items, (path?: string) => resolveIssueTarget(path, model), { epcForm }] as const;
    const runBlockers = runBlockerRows(...converter);
    const hasDrawnElements = model.elements.some((element) => !element.isPlaceholder);
    const steps = targetSteps(checks.asks);
    const rows: StepRow[] = stepRows({
      steps, hasDrawnElements, runBlockers, notices: runNoticeRows(...converter), missing, engineChecked, unsetSettings,
      entries: panelElementEntries(elementIds, elementsById, hideBridges),
      energyIssueOf: (element) => energyEditorIssue(element, (e) => validateElement(e), hostFindings, validateElementOwn),
      warningsOf: (element) => validateElement(element).warnings,
      modelIssues: checks.issues, modelWarnings: checks.warnings, zones, epcForm, presetOf,
    });
    return { rows, steps, runBlockers, hasDrawnElements, epcForm, hideBridges };
  }, [validationContext, zones, elementIds, elementsById, reported, targetValidation, epcForm, checks, missing, engineChecked, unsetSettings,
    hideBridges, validateElement, hostFindings, validateElementOwn, presetOf]);
}
