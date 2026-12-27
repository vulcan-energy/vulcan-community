// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import type { ElementType } from '../geometry/types';
import { useTargetRules } from '../hooks/useTargetRules';
import { useGeometryStore } from '../stores/geometryStore';
import { ELEMENT_TYPE_ORDER } from './elementTypeMetadata';
import { elementTypeAvailability } from './schemaCache';
import { pickerChoices, placementChoices, placementWait, targetChoicesFailed, type UnsupportedChoice } from './unsupportedChoices';

/**
 * The selected target's refused choices for the model's form (`unsupportedChoices.ts`), as every
 * picker reads them: while they are not known on a target that references products, every value
 * but the saved one is refused, with the reason (`pickerChoices`).
 */
export const useUnsupportedChoices = (): readonly UnsupportedChoice[] => {
  const { hemDatabaseProducts } = useTargetRules();
  return useGeometryStore((state) => pickerChoices(state, hemDatabaseProducts));
};

/**
 * The refused choices placing an element and the element type lists read (`placementChoices`): the element type
 * refusals are known before the whole list.
 */
export const usePlacementChoices = (): readonly UnsupportedChoice[] => useGeometryStore((state) => placementChoices(state).choices);

/** The types a type list offers: those the target takes, and the current one, which an element keeps. */
export const useElementTypeOptions = (current: ElementType | null): ElementType[] => {
  const schemaPort = useGeometrySchemaPort();
  const choices = usePlacementChoices();
  return useMemo(
    () => ELEMENT_TYPE_ORDER.filter((type) => type === current || elementTypeAvailability(schemaPort, type, choices).available),
    [current, schemaPort, choices],
  );
};

/**
 * After a failed read of the whole list, asks the host to read it again (an element type list opened); undefined
 * otherwise.
 */
export const useTargetChoicesRetry = (): (() => void) | undefined => {
  const { hemDatabaseProducts } = useTargetRules();
  const failed = useGeometryStore((state) => targetChoicesFailed(state, hemDatabaseProducts));
  const retry = useGeometryStore((state) => state.retryTargetChoices);
  return failed ? retry : undefined;
};

/**
 * Why placing an element waits (`placementWait`), and, after a failed read, `retry` to ask the
 * host to read again (a picker opened); undefined when placement can go ahead.
 */
export const usePlacementWait = (): { reason: string; retry?: () => void } | undefined => {
  const { hemDatabaseProducts } = useTargetRules();
  const reason = useGeometryStore((state) => placementWait(state, hemDatabaseProducts)?.reason);
  const failed = useGeometryStore((state) => placementWait(state, hemDatabaseProducts)?.failed === true);
  const retry = useGeometryStore((state) => state.retryTargetChoices);
  return useMemo(() => (reason === undefined ? undefined : { reason, ...(failed ? { retry } : {}) }), [reason, failed, retry]);
};
