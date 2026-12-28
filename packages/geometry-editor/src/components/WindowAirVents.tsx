// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementTransparent, Element } from '../geometry/types';
import { ventInWindow } from '../geometry/validation/partF/placement';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { Tooltip } from './Tooltip';
import { LitButton } from './FieldSource';

/**
 * The window form's Trickle vents row: the vents drawn in this window, each a link to its own form, and
 * Add trickle vent, which adds one in the window (`ventInWindow`, as the Part F row places one) and selects it,
 * so the vent form asks for its area. The vent form stays the one place a vent's values are entered.
 */
export function WindowAirVents({ window }: { window: Element }) {
  const store = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const vents = Object.values(elementsById).filter((e) => e.type === 'Vents' && e.parent_element === window.name);
  const select = (id: string) => {
    store.getState().setSelectedElementIds([id]);
    store.getState().setSelection({ type: 'global', id });
  };
  const add = () => {
    const [id] = store.getState().addElements([{ name: '', type: 'Vents', isPlaceholder: false, area_cm2: undefined, ...ventInWindow(window as BuildingElementTransparent) }]);
    if (id) select(id);
  };
  return (
    <>
      <div className="element-label"><Tooltip tier="field" label="Trickle vents" text="A trickle vent is an air vent in this window. Click Add trickle vent to put one in the window at its mid height, then enter its area." /></div>
      <div className="element-input" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {vents.map((vent) => (
          <LitButton key={vent.id} className="field-source-note__link" lightIds={[vent.id]} onClick={() => select(vent.id)}>{vent.name}</LitButton>
        ))}
        <button type="button" className="btn btn-small btn-secondary" onClick={add}>Add trickle vent</button>
      </div>
    </>
  );
}
