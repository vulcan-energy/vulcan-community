// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import type { Element } from '../geometry/types';
import { ownsConstruction, storeyWallFinder, takeStoreyWallConstruction, constructionControlLabel } from '../lib/roofWallConstruction';
import { useGeometryStoreApi } from '../stores/geometryStore';
import { SourceNote } from './FieldSource';
import { ResetFieldButton } from './ResetFieldButton';

/** Where a roof's wall has its construction from: its storey wall, by name, or its own, with the control back to that wall. Nothing for any other element. */
export function RoofWallSource({ element, elements, onSelect }: { element: Element; elements: readonly Element[]; onSelect: (id: string) => void }) {
  const store = useGeometryStoreApi();
  const under = useMemo(() => storeyWallFinder(elements)(element), [element, elements]);
  if (!under) return null;
  if (!ownsConstruction(element)) {
    return <SourceNote link={under.name} title={`Select ${under.name}`} lightIds={[under.id]} onGo={() => onSelect(under.id)}>from</SourceNote>;
  }
  const label = constructionControlLabel(under.name);
  return <ResetFieldButton align="note" label={label} hint={label} ariaLabel={`Thermal values: use the construction of ${under.name}`} onClick={() => takeStoreyWallConstruction(store, element.id)} />;
}
