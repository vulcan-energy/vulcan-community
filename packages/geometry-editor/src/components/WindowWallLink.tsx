// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useId, useRef } from 'react';
import { useKeyedState } from '../hooks/useKeyedState';
import { FieldLabelWords, SourceNote } from './FieldSource';
import { FieldHelpWords } from './ResolvedFieldLabel';
import { resolveFieldPresentation } from '../lib/fieldPresentation';
import { ParentElementDropdown } from './ParentElementDropdown';
import { compassPoint } from '../lib/parentOrientation';
import { isVerticalPitch } from '../geometry/constants';
import type { Element, ElementType } from '../geometry/types';
import { Tooltip } from './Tooltip';


/**
 * "On Wall (S) · faces S", first on the panel of a window, door or vent: the element it is in (a link
 * that selects it), ▾ to move it to another one (it takes that host's pitch and orientation and,
 * stands on it: `openingMove.ts`), and "Detach". Where it cannot go on the one chosen, it says why and
 * stays. A window made wider than its wall later says so here. An element with no host shows the picker open, and its form
 * shows its own orientation and pitch straight after.
 */
export function WindowWallLink({ parentName, hostId, orientation360, pitch, tooWide, zoneId, selfId, onChange, onSelectHost,
  elementType = 'BuildingElementTransparent', hosts = 'wall or roof', accepts }: {
  parentName: string;
  /** What the window faces: its wall's (hostFacing). */
  orientation360?: number;
  pitch?: number;
  /** "2.00 m window on a 1.50 m wall". */
  tooWide?: string;
  zoneId: string;
  selfId: string;
  /** Moves it, or says why it cannot go there; the list then stays open for another. */
  onChange: (wallName: string) => string | null | void;
  /** The host `parentName` names, when the model holds it: its link selects it and lights it on hover or focus. */
  hostId?: string;
  onSelectHost: (id: string) => void;
  /** The hosted element's type, which sets the hosts offered (`getAvailableParentElements`). */
  elementType?: ElementType;
  /** What it can be in, as the move and put actions name it. */
  hosts?: string;
  /** Offer only the hosts this accepts (a door's: walls). */
  accepts?: (parent: Element) => boolean;
}) {
  const [picking, setPicking] = useKeyedState(selfId, false);
  const [refusal, setRefusal] = useKeyedState<string | null>(`${selfId}\n${parentName}`, null);
  const listId = useId();
  // ▾ opens the list of hosts at once: one click, not a closed list to click again.
  const openOnShow = useRef(false);
  useEffect(() => {
    if (!picking || !openOnShow.current) return;
    openOnShow.current = false;
    const list = document.getElementById(listId);
    if (!(list instanceof HTMLSelectElement)) return;
    list.focus();
    // Chromium opens it; without the click's activation it throws, and the focused list opens on a key or click.
    try { list.showPicker(); } catch { /* the list stays focused */ }
  }, [picking, listId]);
  const open = picking || !parentName;
  const on = <FieldHelpWords presentation={resolveFieldPresentation({ mode: 'fhs', propertyKey: 'parent_element', elementType })} words="On" />;
  const faces = orientation360 === undefined ? '' : ` · faces ${compassPoint(orientation360)}${pitch !== undefined && !isVerticalPitch(pitch) ? ` · pitch ${Math.round(pitch)}°` : ''}`;
  return (
    <div data-window-wall-link data-field-keys="parent_element parentElement" style={{ display: 'grid', gap: 6, marginBottom: 'var(--spacing-sm)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span className="element-label" style={{ margin: 0 }}>{open ? <FieldLabelWords htmlFor={listId}>{on}</FieldLabelWords> : on}</span>
        <span className="field-source-note" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {parentName ? (
            <span>
              <SourceNote link={parentName} onGo={hostId ? () => onSelectHost(hostId) : undefined} title={`Select ${parentName}`}
                lightIds={hostId ? [hostId] : undefined} />
              {faces}
            </span>
          ) : (
            <span>No wall</span>
          )}
          {parentName && <>
            <Tooltip tier="hint">
              <button type="button" className="field-source-note__link" aria-expanded={picking} onClick={() => { openOnShow.current = !picking; setRefusal(null); setPicking(!picking); }}
                aria-label={`Move to another ${hosts}`}>▾</button>
            </Tooltip>
            <Tooltip tier="hint" text="Keep its pitch and orientation as its own">
              <button type="button" className="field-source-note__link" onClick={() => onChange('')}>Detach</button>
            </Tooltip>
          </>}
        </span>
      </div>
      {tooWide && <div className="field-source-note" style={{ color: 'var(--status-warning-text)' }}>{tooWide}</div>}
      {open && (
        <ParentElementDropdown
          id={listId}
          value=""
          onChange={(value) => {
            if (!value || value === parentName) return;
            const problem = onChange(value) ?? null;
            setRefusal(problem);
            if (!problem) setPicking(false);
          }}
          elementType={elementType}
          zoneId={zoneId}
          placeholder={parentName ? `Move to another ${hosts}` : `Put on a ${hosts}`}
          selfId={selfId}
          only={(wall) => wall.name !== parentName && (!accepts || accepts(wall))}
        />
      )}
      {open && refusal && <div className="element-editor-message" role="alert">{refusal}</div>}
    </div>
  );
}
