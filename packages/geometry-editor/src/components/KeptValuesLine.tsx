// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useMemo } from 'react';
import { useTargetRules } from '../hooks/useTargetRules';
import { useGeometryStore } from '../stores/geometryStore';
import type { Element } from '../geometry/types';
import './KeptValuesLine.css';
import type { GeometryUnusedKeysContribution } from '../../../geometry-editor-host/src/inspectorContributions';
import { GROUND_FLOOR_TYPE_LABELS } from '../lib/groundFloor';
import { listed } from '../lib/openNoticeLine';
import { clearedPatch, hostKeptPlaces, keptFromFloorType, keptItems, keptPlaces, keptTargetName, unusedByElement, unusedInputsKey, type KeptItem } from '../lib/keptValues';
import { Tooltip } from './Tooltip';

/**
 * One line for the values the model keeps that the current target does not use (UI conventions §2): "Not used by
 * HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16. The model keeps it for other HEM versions." A
 * target switch clears nothing; Clear removes them in one undo step. `them` counts the values when one item names
 * several. `floorType`: the target is a floor type, not a HEM version. `reason` (a host's: "overheating is off") replaces the target: "Overheating is off, so the calculation does not use: ...".
 */
export function KeptValuesLine({ target, reason, items, onClear, them = items.length > 1, floorType = false }: Readonly<{
  /** Absent or null (`keptTargetName` while HEM:EPC's pathway is not chosen) with no `reason`: no line. */
  target?: string | null;
  reason?: string;
  items: readonly KeptItem[];
  onClear?: () => void;
  them?: boolean;
  floorType?: boolean;
}>) {
  if (items.length === 0 || (!reason && !target)) return null;
  return (
    <div className="kept-values-line" role="note" data-kept-values>
      {reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}, so the calculation does not use` : `Not used by ${target}`}: {items.map((item, index) => (
        <React.Fragment key={item.key}>
          {index > 0 ? ', ' : ''}
          {item.label}
          {item.mixed ? <> <span title={item.mixed}>({item.mixed.split(':')[0]})</span></> : item.value ? ` ${item.value}` : ''}
        </React.Fragment>
      ))}. The model keeps {them ? 'them' : 'it'}{reason ? ' for when you turn overheating on' : ` for other ${floorType ? 'floor types' : 'HEM versions'}`}.
      {onClear ? (
        <> <Tooltip tier="hint" text={`Removes ${them ? 'them' : 'it'} from the model. ${reason ? 'Overheating' : `A ${floorType ? 'floor type' : 'HEM version'} that uses ` + (them ? 'them' : 'it')} will not have ${them ? 'them' : 'it'}${reason ? ' when you turn it on' : ''}.`}>
          <button type="button" className="btn btn-small btn-secondary" onClick={onClear}>
            {them ? 'Clear them' : 'Clear it'}
          </button>
        </Tooltip></>
      ) : null}
    </div>
  );
}

/**
 * The kept-values lines of the selected elements, the last item of their fields: each value any of them states that
 * the target does not use, then those of another floor type, then each of the host's own that it does not use now (`unusedKeys`). Clear removes a
 * line's values from every selected element in one undo step.
 */
export function ElementKeptValues({ elements, unusedKeys }: Readonly<{ elements: readonly Element[]; unusedKeys?: GeometryUnusedKeysContribution | null }>) {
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
  // A value of another floor type has a line of its own: the target does use it, on that type.
  const [placesById, floorPlacesById] = useMemo(() => {
    const places = elements.map((element) => ({ element, all: keptPlaces(element, rules, byElement.get(element.id)) }));
    return [false, true].map((floorType) => new Map(places.map(({ element, all }) =>
      [element.id, all.filter((place) => keptFromFloorType(element, place, byElement.get(element.id)) === floorType)])));
  }, [elements, rules, byElement]);
  const hostPlacesById = useMemo(
    () => new Map(elements.map((element) => [element.id, hostKeptPlaces(element, unusedKeys)])),
    [elements, unusedKeys],
  );
  const items = useMemo(() => keptItems(elements, placesById), [elements, placesById]);
  const floorItems = useMemo(() => keptItems(elements, floorPlacesById), [elements, floorPlacesById]);
  const floorTypes = [...new Set(elements.flatMap((element) => (element.type === 'BuildingElementGround' && element.floor_type && floorPlacesById.get(element.id)?.length
    ? [GROUND_FLOOR_TYPE_LABELS[element.floor_type]] : [])))];
  const hostItems = useMemo(() => keptItems(elements, hostPlacesById, unusedKeys), [elements, hostPlacesById, unusedKeys]);
  const clearer = (byId: ReadonlyMap<string, readonly ReturnType<typeof keptPlaces>[number][]>) => () => {
    const patches = elements.flatMap((element) => {
      const places = byId.get(element.id) ?? [];
      return places.length ? [[element.id, clearedPatch(element, places)] as const] : [];
    });
    // One undo step: every change but the last skips its own history entry.
    patches.forEach(([id, patch], index) => updateElement(id, patch, index < patches.length - 1));
  };
  return (
    <>
      <KeptValuesLine target={keptTargetName(rules)} items={items} onClear={clearer(placesById)} />
      <KeptValuesLine target={`the floor type ${listed(floorTypes)}`} floorType items={floorItems} onClear={clearer(floorPlacesById)} />
      <KeptValuesLine reason={unusedKeys?.reason} items={hostItems} onClear={clearer(hostPlacesById)} />
    </>
  );
}
