// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parent Element Dropdown Component. Moved verbatim from ElementCreator.tsx so
// extracted elementForms modules can use it without importing the orchestrator.

import React from 'react';
import type { Element, ElementType } from '../geometry/types';
import { useGeometryStore } from '../stores/geometryStore';
import { StandardDropdown } from './StandardDropdown';
import { ELEMENT_TYPE_COMPACT_LABELS } from '../lib/elementTypeMetadata';
import { Tooltip } from './Tooltip';

interface ParentElementDropdownProps {
  value: string;
  onChange: (value: string) => void;
  elementType: ElementType;
  zoneId: string;
  placeholder: string;
  selfId?: string;
  /** Offer only the parents this accepts; their names then stand alone, as the type is known. */
  only?: (parent: Element) => boolean;
  /** Offer only the parents this accepts, each still named with its type. */
  filter?: (parent: Element) => boolean;
  /** The list's id, for its field label. */
  id?: string;
}

export const ParentElementDropdown: React.FC<ParentElementDropdownProps> = ({
  value,
  onChange,
  elementType,
  zoneId,
  placeholder,
  selfId,
  only,
  filter,
  id,
}) => {
  const getAvailableParentElements = useGeometryStore((s) => s.getAvailableParentElements);
  const availableParents = getAvailableParentElements(elementType, zoneId, selfId).filter((parent) => (!only || only(parent)) && (!filter || filter(parent)));
  // A saved host the list does not offer (a window saved on a door) shows by its name, and says why.
  const unoffered = !!value && !availableParents.some((parent) => parent.name === value);

  return (
    <div className="element-input" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
      {/* A long host name shrinks the dropdown, never pushes Unlink out of the panel. */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <StandardDropdown
          id={id}
          value={value}
          onChange={onChange}
          options={[
            { value: '', label: placeholder },
            ...(unoffered ? [{ value, label: `${value} (it cannot hold this: choose another)`, disabled: true }] : []),
            ...availableParents.map((parent) => ({
              value: parent.name,
              label: only ? parent.name || '(Unnamed)' : `${parent.name || '(Unnamed)'} (${ELEMENT_TYPE_COMPACT_LABELS[parent.type as ElementType] ?? parent.type})`
            }))
          ]}
          variant="ghost"
          size="md"
        />
      </div>
      {value && !only && (
        <Tooltip tier="hint" text="Unlink parent element">
          <button
            type="button"
            className="btn editor-action-btn editor-action-btn--secondary element-editor-input-action"
            style={{ flexShrink: 0 }}
            onClick={() => onChange('')}
          >
            Unlink
          </button>
        </Tooltip>
      )}
    </div>
  );
};
