// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useKeyedState } from '../hooks/useKeyedState';
import { ParentElementDropdown } from './ParentElementDropdown';
import { compassPoint } from '../lib/parentOrientation';
import { isVerticalPitch } from '../geometry/constants';
import type { Element, ElementType } from '../geometry/types';


/**
 * "On Wall (S) · faces S", first on the panel of a window, door or vent: the element it is in (a link
 * that selects it), ▾ to move it to another one (it takes that host's pitch and orientation and,
 * on a wall, moves onto the wall's line), and "Detach". A window wider than its wall says so
 * here; nothing is moved or resized. An element with no host shows the picker open, and its form
 * shows its own orientation and pitch straight after.
 */
export function WindowWallLink({ parentName, orientation360, pitch, tooWide, zoneId, selfId, onChange, onSelectWall,
  elementType = 'BuildingElementTransparent', hosts = 'wall or roof', accepts }: {
  parentName: string;
  /** What the window faces: its wall's (hostFacing). */
  orientation360?: number;
  pitch?: number;
  /** "2.00 m window on a 1.50 m wall". */
  tooWide?: string;
  zoneId: string;
  selfId: string;
  onChange: (wallName: string) => void;
  onSelectWall: () => void;
  /** The hosted element's type, which sets the hosts offered (`getAvailableParentElements`). */
  elementType?: ElementType;
  /** What it can be in, as the move and put actions name it. */
  hosts?: string;
  /** Offer only the hosts this accepts (a door's: walls). */
  accepts?: (parent: Element) => boolean;
}) {
  const [picking, setPicking] = useKeyedState(selfId, false);
  const open = picking || !parentName;
  const faces = orientation360 === undefined ? '' : ` · faces ${compassPoint(orientation360)}${pitch !== undefined && !isVerticalPitch(pitch) ? ` · pitch ${Math.round(pitch)}°` : ''}`;
  return (
    <div data-window-wall-link data-field-keys="parent_element parentElement" style={{ display: 'grid', gap: 6, marginBottom: 'var(--spacing-sm)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span className="element-label" style={{ margin: 0 }}>On</span>
        <span className="field-source-note" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {parentName ? (
            <span>
              <button type="button" className="field-source-note__link" onClick={onSelectWall} title={`Select ${parentName}`}>{parentName}</button>
              {faces}
            </span>
          ) : (
            <span>No wall</span>
          )}
          {parentName && <>
            <button type="button" className="field-source-note__link" aria-expanded={picking} onClick={() => setPicking(!picking)}
              aria-label={`Move to another ${hosts}`} title={`Move to another ${hosts}`}>▾</button>
            <button type="button" className="field-source-note__link" onClick={() => onChange('')} title="Keep its pitch and orientation as its own">Detach</button>
          </>}
        </span>
      </div>
      {tooWide && <div className="field-source-note" style={{ color: 'var(--status-warning-text)' }}>{tooWide}</div>}
      {open && (
        <ParentElementDropdown
          value=""
          onChange={(value) => { if (value && value !== parentName) { onChange(value); setPicking(false); } }}
          elementType={elementType}
          zoneId={zoneId}
          placeholder={parentName ? `Move to another ${hosts}` : `Put on a ${hosts}`}
          selfId={selfId}
          only={(wall) => wall.name !== parentName && (!accepts || accepts(wall))}
        />
      )}
    </div>
  );
}
