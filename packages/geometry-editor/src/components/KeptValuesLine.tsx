// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useMemo } from 'react';
import { useTargetRules } from '../hooks/useTargetRules';
import { useGeometryStore } from '../stores/geometryStore';
import type { Element } from '../geometry/types';
import './KeptValuesLine.css';
import { clearedPatch, keptItems, keptPlaces, keptTargetName, unusedByElement, unusedInputsKey, type KeptItem } from '../lib/keptValues';

/**
 * One line for the values the model keeps that the current target does not use (UI conventions §2): "Not used by
 * HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16. The model keeps it for other HEM versions." A
 * target switch clears nothing; Clear removes them in one undo step. `them` counts the values when one item names
 * several.
 */
export function KeptValuesLine({ target, items, onClear, them = items.length > 1 }: Readonly<{
  target: string;
  items: readonly KeptItem[];
  onClear?: () => void;
  them?: boolean;
}>) {
  if (items.length === 0) return null;
  return (
    <div className="kept-values-line" role="note" data-kept-values>
      Not used by {target}: {items.map((item, index) => (
        <React.Fragment key={item.key}>
          {index > 0 ? ', ' : ''}
          {item.label}
          {item.mixed ? <> <span title={item.mixed}>Mixed</span></> : item.value ? ` ${item.value}` : ''}
        </React.Fragment>
      ))}. The model keeps {them ? 'them' : 'it'} for other HEM versions.
      {onClear ? (
        <> <button type="button" className="btn btn-small btn-secondary" onClick={onClear}
          title={them ? 'Removes them from the model. A HEM version that uses them will not have them.' : 'Removes it from the model. A HEM version that uses it will not have it.'}>
          {them ? 'Clear them' : 'Clear it'}
        </button></>
      ) : null}
    </div>
  );
}

/**
 * The kept-values line of the selected elements, the last item of their fields: each value any of them states that
 * the target does not use. Clear removes them from every selected element in one undo step.
 */
export function ElementKeptValues({ elements }: Readonly<{ elements: readonly Element[] }>) {
  const rules = useTargetRules();
  // The last check's, only while the model is on the target and pathway it checked.
  const unused = useGeometryStore((state) => {
    const checked = state.targetValidation?.unusedInputs;
    return checked?.checkedFor === unusedInputsKey(state.targetBundleId, state.complianceSettings.IsExistingBuilding) ? checked.inputs : undefined;
  });
  const zones = useGeometryStore((state) => state.zones);
  const elementsById = useGeometryStore((state) => state.elementsById);
  const updateElement = useGeometryStore((state) => state.updateElement);
  // Resolved once for the model, not once per selected element.
  const byElement = useMemo(() => unusedByElement(unused, { zones, elements: Object.values(elementsById) }), [unused, zones, elementsById]);
  const placesById = useMemo(
    () => new Map(elements.map((element) => [element.id, keptPlaces(element, rules, byElement.get(element.id))])),
    [elements, rules, byElement],
  );
  const items = useMemo(() => keptItems(elements, placesById), [elements, placesById]);
  const clear = () => {
    const patches = elements.flatMap((element) => {
      const places = placesById.get(element.id) ?? [];
      return places.length ? [[element.id, clearedPatch(element, places)] as const] : [];
    });
    // One undo step: every change but the last skips its own history entry.
    patches.forEach(([id, patch], index) => updateElement(id, patch, index < patches.length - 1));
  };
  return <KeptValuesLine target={keptTargetName(rules)} items={items} onClear={clear} />;
}
