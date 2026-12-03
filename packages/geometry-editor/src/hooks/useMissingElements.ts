// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import { useGeometryStore } from '../stores/geometryStore';
import type { MissingElement } from '../geometry/validation/types';

/**
 * What the model lacks: the To add rows of the Elements panel, which the Run blockers list's rows also open. A zone's
 * thermal bridging is its own field, not a row. The store keeps one list while nothing it reads changes; the schema
 * port re-renders when the target's schema loads.
 */
export function useMissingElements(): MissingElement[] {
  useGeometrySchemaPort();
  const all = useGeometryStore((s) => s.detectMissingElements());
  return useMemo(() => all.filter((missing) => !missing.path.endsWith('/ThermalBridging')), [all]);
}
