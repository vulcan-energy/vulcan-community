// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import './HideElementsDropdown.css';
import type { Element } from '../../geometry/types';
import { placeBelowAnchor, type PopoverPlacement } from '../../lib/anchoredPopover';
import {
  ELEMENT_CATEGORY_GHOST_OPTIONS,
  type ElementCategoryGhostKey,
  type ElementCategoryGhostState,
} from '../../lib/elementCategoryVisibility';
import { ContainedClickLabel } from '../ContainedClickLabel';

type HideElementsDropdownProps = {
  categoryGhost: ElementCategoryGhostState;
  onToggle: (key: ElementCategoryGhostKey) => void;
  hiddenElementIds: ReadonlySet<string>;
  elementsById: Record<string, Element>;
  onUnhideElement: (id: string) => void;
  buttonText?: string;
};

export const HideElementsDropdown: React.FC<HideElementsDropdownProps> = ({
  categoryGhost,
  onToggle,
  hiddenElementIds,
  elementsById,
  onUnhideElement,
  buttonText = 'Hide elements',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState<PopoverPlacement>({ left: 0, top: 0, maxHeight: 0 });
  const [isPositioned, setIsPositioned] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const hiddenCategoryCount = Object.values(categoryGhost).filter(Boolean).length;
  const individualHiddenCount = hiddenElementIds.size;
  const totalHiddenCount = hiddenCategoryCount + individualHiddenCount;

  const buttonLabel =
    totalHiddenCount > 0
      ? `${buttonText} (${totalHiddenCount} hidden on view)`
      : buttonText;

  const updatePosition = useCallback(() => {
    if (!buttonRef.current) return;
    setDropdownPosition(placeBelowAnchor(buttonRef.current.getBoundingClientRect(), { width: dropdownRef.current?.offsetWidth ?? 200 }));
    setIsPositioned(true);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(updatePosition, 0);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const handle = (e: MouseEvent) => {
      if (buttonRef.current?.contains(e.target as Node)) return;
      if (dropdownRef.current?.contains(e.target as Node)) return;
      setIsOpen(false);
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const sortedIndividualIds = useMemo(() => [...hiddenElementIds].sort(), [hiddenElementIds]);

  const dropdown = isOpen ? (
    <div
      ref={dropdownRef}
      className="files-dropdown hide-elements-dropdown"
      style={{
        ...(isPositioned ? dropdownPosition : { left: -9999, top: -9999 }),
        position: 'fixed',
        zIndex: 10000,
        opacity: isPositioned ? 1 : 0,
        pointerEvents: isPositioned ? 'auto' : 'none',
        maxHeight: isPositioned ? Math.min(dropdownPosition.maxHeight, 420) : 420,
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
      }}
    >
      <div className="files-dropdown-content hide-elements-dropdown__content" style={{ overflowY: 'auto', flex: 1 }}>
        <div className="hide-elements-dropdown__section-title">
          By category
        </div>
        {ELEMENT_CATEGORY_GHOST_OPTIONS.map(({ key, label }) => (
          <ContainedClickLabel
            key={key}
            className="files-dropdown-item hide-elements-dropdown__row"
          >
            {/* react-doctor-disable-next-line react-doctor/control-has-associated-label -- the ContainedClickLabel around it is a <label>; React Doctor does not read it as one. */}
            <input type="checkbox" checked={categoryGhost[key]} onChange={() => onToggle(key)} />
            <span style={{ fontSize: 11, flex: 1, minWidth: 0 }}>{label}</span>
          </ContainedClickLabel>
        ))}

        <div className="hide-elements-dropdown__divider" />

        <div className="hide-elements-dropdown__section-title">
          Hidden individually ({individualHiddenCount})
        </div>
        {individualHiddenCount === 0 ? (
          <div className="hide-elements-dropdown__empty">No elements hidden from the list.</div>
        ) : (
          sortedIndividualIds.map((id) => {
            const el = elementsById[id];
            const label = el?.name || el?.type || id;
            return (
              <ContainedClickLabel
                key={id}
                className="files-dropdown-item hide-elements-dropdown__row"
                title={`${label} — unchecked shows on canvas`}
              >
                {/* react-doctor-disable-next-line react-doctor/control-has-associated-label -- the ContainedClickLabel around it is a <label>; React Doctor does not read it as one. */}
                <input
                  type="checkbox"
                  checked
                  onChange={(e) => {
                    if (!e.target.checked) onUnhideElement(id);
                  }}
                />
                <span className="hide-elements-dropdown__individual-label">{label}</span>
              </ContainedClickLabel>
            );
          })
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="hide-control-button-wrap">
      <button
        type="button"
        ref={buttonRef}
        className={`draw-button hide-elements-button hide-control-button${totalHiddenCount > 0 ? ' hide-elements-button--active' : ''}`}
        aria-expanded={isOpen}
        aria-label={buttonLabel}
        onClick={() => {
          if (!isOpen) setIsPositioned(false);
          setIsOpen(!isOpen);
        }}
      >
        <span className="hide-elements-button__label">{buttonText}</span>
        {totalHiddenCount > 0 ? (
          <span aria-hidden="true" className="hide-elements-count">
            {totalHiddenCount}
          </span>
        ) : null}
      </button>
      {typeof document !== 'undefined' && dropdown ? ReactDOM.createPortal(dropdown, document.body) : null}
    </div>
  );
};
