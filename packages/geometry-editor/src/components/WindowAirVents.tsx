// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementTransparent, Element } from '../geometry/types';
import { ventInWindow } from '../geometry/validation/partF/placement';
import { opensToOutsideAir } from '../lib/snapUtils';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { Tooltip } from './Tooltip';
import { LitButton } from './FieldSource';

const HINT = 'A trickle vent is an air vent in this window. Click Add trickle vent to put one in the window at its mid height, then enter its area.';
const BULK_HINT = 'A trickle vent is an air vent in a window. The button puts one in each selected window that has none, at its mid height. Then enter their area.';

/** The vents drawn in this window. */
const ventsIn = (window: Element, elementsById: Readonly<Record<string, Element>>) =>
  Object.values(elementsById).filter((e) => e.type === 'Vents' && e.parent_element === window.name);
/** A new vent in this window, with no area: the vent form asks for it. */
const newVent = (window: Element) => ({ name: '', type: 'Vents' as const, isPlaceholder: false, area_cm2: undefined, ...ventInWindow(window as BuildingElementTransparent) });

/**
 * The window form's Trickle vents row: the vents drawn in this window, each a link to its own form, and
 * Add trickle vent, which adds one in the window (`ventInWindow`, as the Part F row places one) and selects it,
 * so the vent form asks for its area. The vent form stays the one place a vent's values are entered.
 */
export function WindowAirVents({ window }: { window: Element }) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const vents = ventsIn(window, elementsById);
  const select = (id: string) => {
    store.getState().setSelectedElementIds([id]);
    store.getState().setSelection({ type: 'global', id });
  };
  const add = () => {
    const [id] = store.getState().addElements([newVent(window)]);
    if (id) select(id);
  };
  return (
    <>
      <div className="element-label"><Tooltip tier="field" label="Trickle vents" text={HINT} /></div>
      <div className="element-input" data-field-key="trickle_vents" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {vents.map((vent) => (
          <LitButton key={vent.id} className="field-source-note__link" lightIds={[vent.id]} onClick={() => select(vent.id)}>{vent.name}</LitButton>
        ))}
        <button type="button" className="btn btn-small btn-secondary" onClick={add}>Add trickle vent</button>
      </div>
    </>
  );
}

/**
 * The same row for the selected windows: how many have a vent, and one button that adds one to each that has none, as
 * one undo step, and selects the new vents, so that their area is typed once.
 */
export function SelectedWindowsAirVents({ windows }: { windows: readonly Element[] }) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const all = Object.values(elementsById);
  const taking = windows.filter((window) => opensToOutsideAir(window, all));
  if (taking.length === 0) return null;
  const without = taking.filter((window) => ventsIn(window, elementsById).length === 0);
  const add = () => {
    const ids = store.getState().addElements(without.map(newVent));
    if (ids.length > 0) store.getState().setSelectedElementIds(ids);
    if (ids.length === 1) store.getState().setSelection({ type: 'global', id: ids[0]! });
  };
  const count = (n: number) => `${n} ${n === 1 ? 'window' : 'windows'}`;
  return (
    <div className="multi-select-row">
      <div className="multi-select-row__label"><Tooltip tier="field" label="Trickle vents" text={BULK_HINT} /></div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span>{taking.length - without.length} of {count(taking.length)}</span>
        {without.length > 0 && <button type="button" className="btn btn-small btn-secondary" onClick={add}>Add trickle vent to {count(without.length)}</button>}
      </div>
    </div>
  );
}
