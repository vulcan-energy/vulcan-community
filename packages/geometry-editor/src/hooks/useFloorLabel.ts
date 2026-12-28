// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback } from 'react';
import { drawnBelowItsStorey } from '../lib/dwellingStorey';
import { fhsFloorLabelForCanvasFloor } from '../lib/storeySemantics';
import { useGeometryStore } from '../stores/geometryStore';
import { useModelRulesReady } from './useModelRulesReady';

/** A storey's label in this model: "F1: Ground", or "F1" for an upper flat drawn on F1 (`drawnBelowItsStorey`). */
export function useFloorLabel(): (zIndex: number) => string {
  // The labels are read again once the converter's rule is here.
  useModelRulesReady();
  const plain = useGeometryStore((s) => drawnBelowItsStorey(s.complianceSettings, s.elementsById));
  return useCallback((zIndex: number) => fhsFloorLabelForCanvasFloor(zIndex, plain), [plain]);
}
