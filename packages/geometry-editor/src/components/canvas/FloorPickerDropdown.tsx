// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { DeleteConfirmModal } from '../DeleteConfirmModal';
import { DraftSafeNumberInput } from '../DraftSafeNumberInput';
import { readNumberText } from '../numericDraftInput';
import { ValidationIndicator } from '../ValidationIndicator';
import { Tooltip } from '../Tooltip';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { deletionSet } from '../../lib/deletionSet';
import type { Element, Floor } from '../../geometry/types';
import type { ValidationIssue, ValidationResult } from '../../geometry/validation/types';
import {
  FLOOR_STACK_WARNING_FIELD_KEY,
  FLOOR_STACK_FLOOR_MESSAGE,
} from '../../geometry/validation/validateElement';
import {
  floorsWithEffectiveZones,
  getCumulativeBaseHeightsByFloorId,
  getStrictStoreyHeight,
  storeyCeilingHeight,
  storeyFloorZone,
  storeyUnderFloorAbove,
} from '../../lib/zoneDerivation';
import { useFabricPresetRulesVersion } from '../../hooks/useFabricPresetRulesVersion';
import { isStoreyCopyElement, isUnderRoof, storeyCopyTakesDoors } from '../../lib/storeyCopy';
import { DEFAULT_CEILING_HEIGHT } from '../../geometry/constants';
import {
  canvasFloorToFhsStorey,
  fhsFloorCodeForCanvasFloor,
  fhsFloorLabelForCanvasFloor,
  fhsStoreyToCanvasFloor,
} from '../../lib/storeySemantics';
import '../FilesDropdownPrimitives.css';
import './FloorPickerDropdown.css';
import { ContainedClickLabel } from '../ContainedClickLabel';

interface FloorPickerDropdownProps {
  currentFloorZ: number;
  floors: Floor[];
  elementsById: Record<string, Element>;
  /** The model's space labels: deleting a floor deletes the ones on it, which the confirmation says. */
  spaceLabelsById?: Readonly<Record<string, { storey: number }>>;
  onSelectFloor: (z: number) => void;
  onAddFloor: (z: number) => void;
  /** "Copy of F2": copy storey `fromZ` onto the new storey `toZ`. */
  onCopyFloor?: (fromZ: number, toZ: number) => void;
  onDeleteFloor: (id: string) => void;
  /**
   * Apply a floor patch when the user edits a floor's base (`baseHeight` + `baseHeightUserOverride`),
   * ceiling height (`height` + `heightUserOverride`) or floor zone (`floorZone`).
   */
  onUpdateFloor?: (floorId: string, updates: Partial<Floor>) => void;
  /** Create the internal floor record when the picker is used before any element exists. */
  onEnsureFloorForZ?: (z: number) => string;
  /** Reuse element validation to flag real floor-stack overlap/separation warnings. */
  getElementValidation?: (element: Element) => ValidationResult;
  addDisabled?: boolean;
  /** An existing building on HEM:EPC (construction bands): it takes the converter's floor zone, shown as fixed. */
  existingBuilding?: boolean;
  /** A storey's label in this model (`useFloorLabel`). */
  floorLabel?: (zIndex: number) => string;
}

type FloorRow = {
  floor: Floor;
  elementCount: number;
  childElements: Array<{ id: string; name: string; type: string }>;
};

const TOAST_DURATION_MS = 2400;
const FLOOR_STACK_WARNING = FLOOR_STACK_FLOOR_MESSAGE;

function isFloorStackWarning(warning: ValidationIssue): boolean {
  return warning.source === 'geometry' && warning.fieldKey === FLOOR_STACK_WARNING_FIELD_KEY;
}

function floorCountLabel(count: number): string {
  return `${count} element${count === 1 ? '' : 's'}`;
}

function roundMetres(m: number): number {
  return Math.round(m * 100) / 100;
}

function formatMetres(m: number): string {
  return roundMetres(m).toString();
}

/** A floor's heights in the floor list: the column name, the field's name and its hover title. */
export const FLOOR_FIELDS = {
  base: { name: 'Base', aria: 'Base height', title: 'Base' },
  height: { name: 'Ceiling height', aria: 'Ceiling height', title: 'Ceiling height (floor to ceiling)' },
  zone: { name: 'Floor zone', aria: 'Floor zone', title: 'Floor zone (ceiling to the floor above)' },
} as const;

export const FloorPickerDropdown: React.FC<FloorPickerDropdownProps> = ({
  currentFloorZ,
  floors,
  elementsById,
  spaceLabelsById,
  onSelectFloor,
  onAddFloor,
  onCopyFloor,
  onDeleteFloor,
  onUpdateFloor,
  onEnsureFloorForZ,
  getElementValidation,
  addDisabled = false,
  existingBuilding = false,
  floorLabel = fhsFloorLabelForCanvasFloor,
}) => {
  const addInputId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [newFloorZInput, setNewFloorZInput] = useState('');
  // The floor number's text is not a whole number: nothing is added and nothing is previewed.
  const [addUnreadable, setAddUnreadable] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [position, setPosition] = useState({ x: 0, bottom: 0, width: 0 });
  const [pendingDeleteFloor, setPendingDeleteFloor] = useState<FloorRow | null>(null);
  // Per-row drafts (keyed `base:<id>` / `height:<id>` / `zone:<id>`) so users can type freely; commit to store on blur/Enter.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);

  const sortedFloors = useMemo(() => [...floors].sort((a, b) => a.zIndex - b.zIndex), [floors]);
  // The floor zone comes with the converter's rules: the picker renders again when they arrive.
  useFabricPresetRulesVersion();
  const zoneFloors = useMemo(() => floorsWithEffectiveZones(floors, existingBuilding), [floors, existingBuilding]);
  const suggestedNextFloorZ = sortedFloors.length > 0 ? Math.max(...sortedFloors.map((floor) => floor.zIndex)) + 1 : 1;
  const suggestedNextStorey = canvasFloorToFhsStorey(suggestedNextFloorZ);
  const pendingAddTargetZ = useMemo(() => {
    const parsed = readNumberText(newFloorZInput, { integer: true });
    return typeof parsed === 'number' ? fhsStoreyToCanvasFloor(parsed) : suggestedNextFloorZ;
  }, [newFloorZInput, suggestedNextFloorZ]);
  const pendingAddLabel = floorLabel(pendingAddTargetZ);
  const pendingAddExists = sortedFloors.some((floor) => floor.zIndex === pendingAddTargetZ);
  const currentFloor = sortedFloors.find((floor) => floor.zIndex === currentFloorZ) ?? null;

  // Ground is the default drawing floor even before the first element has been created. Keep a
  // synthetic row in the picker until the store creates the real record via selection or editing.
  const pickerFloors = useMemo(() => {
    if (sortedFloors.some((floor) => floor.zIndex === 0)) return sortedFloors;
    return [
      { id: '__ground-floor-placeholder__', name: '0', zIndex: 0, height: 0, isRoofSpace: false },
      ...sortedFloors,
    ];
  }, [sortedFloors]);

  // All elements, used by strict floor-stack derivation.
  const allElements = useMemo(() => Object.values(elementsById), [elementsById]);

  const baseHeightsByFloorId = useMemo(() => {
    const baseHeights = getCumulativeBaseHeightsByFloorId(sortedFloors, allElements);
    // The synthetic ground row is a real zero elevation for display, but it must not make a
    // missing real lower floor look resolvable when calculating the base of an upper floor.
    if (!sortedFloors.some((floor) => floor.zIndex === 0)) {
      baseHeights.set('__ground-floor-placeholder__', 0);
    }
    return baseHeights;
  }, [sortedFloors, allElements]);

  const floorRows = useMemo<FloorRow[]>(() => {
    return pickerFloors.map((floor) => {
      const childElements = Object.values(elementsById)
        .filter((element) => {
          const floorZ = getElementCanvasFloorZValue(element, floors);
          return floorZ === floor.zIndex || element.floorId === floor.id;
        })
        .map((element) => ({
          id: element.id,
          name: element.name || 'Unnamed',
          type: element.type || 'Element',
        }));

      return {
        floor,
        elementCount: childElements.length,
        childElements,
      };
    });
  }, [elementsById, floors, pickerFloors]);

  // What deleting the pending floor removes: the same set the store's removeFloor takes, which can
  // reach parts on another floor (a bay's, or what a wall hosts).
  const pendingDeleteElements = useMemo(() => {
    if (!pendingDeleteFloor) return [];
    return deletionSet(elementsById, pendingDeleteFloor.childElements.map((child) => child.id)).ids.map((id) => ({
      name: elementsById[id].name || 'Unnamed',
      type: elementsById[id].type || 'Element',
    }));
  }, [elementsById, pendingDeleteFloor]);

  const floorStackWarningsByFloorId = useMemo(() => {
    const warningFloorIds = new Set<string>();
    if (!getElementValidation) return warningFloorIds;

    for (const row of floorRows) {
      let hasWarning = false;
      for (const childElement of row.childElements) {
        const element = elementsById[childElement.id];
        if (!element) continue;
        for (const warning of getElementValidation(element).warnings) {
          if (isFloorStackWarning(warning)) {
            hasWarning = true;
            break;
          }
        }
        if (hasWarning) break;
      }
      if (hasWarning) warningFloorIds.add(row.floor.id);
    }
    return warningFloorIds;
  }, [elementsById, floorRows, getElementValidation]);

  /**
   * Commit a typed base, ceiling height or floor zone to the edited floor. A number is the floor's
   * own; an emptied field goes back to the derived value (the placeholder). A typed height is the
   * ceiling height; the walls under a storey or a room in the roof take the floor zone on top of it
   * (`updateFloor`), and a new floor zone keeps it.
   */
  const commitFloorValue = useCallback(
    (rowFloor: Floor, field: 'base' | 'height' | 'zone') => {
      const key = `${field}:${rowFloor.id}`;
      const draft = drafts[key];
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      if (draft === undefined) return;
      const existing = sortedFloors.find((floor) => floor.zIndex === rowFloor.zIndex);
      if (draft.trim() === '') {
        if (!existing) return;
        if (field === 'base') onUpdateFloor?.(existing.id, { baseHeightUserOverride: false });
        else if (field === 'height') onUpdateFloor?.(existing.id, { heightUserOverride: false });
        else if (existing.floorZone !== undefined) onUpdateFloor?.(existing.id, { floorZone: undefined });
        return;
      }
      const parsed = Number.parseFloat(draft);
      if (!Number.isFinite(parsed) || (field === 'height' && parsed <= 0) || (field === 'zone' && parsed < 0)) return;
      const rounded = roundMetres(parsed);
      const targetFloorId = existing?.id ?? onEnsureFloorForZ?.(rowFloor.zIndex);
      if (!targetFloorId) {
        setToastMessage(`${FLOOR_FIELDS[field].name} cannot be saved until this floor exists`);
        return;
      }
      onUpdateFloor?.(
        targetFloorId,
        field === 'base'
          ? { baseHeight: rounded, baseHeightUserOverride: true }
          : field === 'height'
            ? { height: rounded, heightUserOverride: true }
            : { floorZone: rounded },
      );
    },
    [drafts, sortedFloors, onEnsureFloorForZ, onUpdateFloor],
  );

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    setPosition({
      x: rect.left,
      bottom: window.innerHeight - rect.top + 8,
      width: rect.width,
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(updatePosition, 10);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => addInputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  // "from the storey · F1" in a wall's Height opens the picker.
  useEffect(() => {
    const open = () => setIsOpen(true);
    window.addEventListener('open-floor-picker', open);
    return () => window.removeEventListener('open-floor-picker', open);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen]);

  // "Copy of F2" is offered for the storey above an existing one with something to copy, unless a
  // roof rises through the new storey's floor (it is the roof space).
  const copySourceZ = pendingAddTargetZ - 1;
  const copySourceFloor = sortedFloors.find((floor) => floor.zIndex === copySourceZ);
  const canCopy = useMemo(() => {
    if (!onCopyFloor || pendingAddExists || pendingAddTargetZ <= 0 || !copySourceFloor) return false;
    const withDoors = storeyCopyTakesDoors(allElements, copySourceZ);
    const copyable = allElements.filter((element) =>
      isStoreyCopyElement(element, withDoors) && getElementCanvasFloorZValue(element, floors) === copySourceZ);
    if (copyable.length === 0) return false;
    // The new storey's base as the floor stack places it.
    const sourceBase = baseHeightsByFloorId.get(copySourceFloor.id);
    const sourceHeight = getStrictStoreyHeight(copySourceFloor, allElements);
    const targetBase = typeof sourceBase === 'number' && sourceHeight > 0 ? sourceBase + sourceHeight : null;
    return targetBase === null || !isUnderRoof(targetBase, allElements, copyable);
  }, [onCopyFloor, pendingAddExists, pendingAddTargetZ, copySourceFloor, allElements, floors, copySourceZ, baseHeightsByFloorId]);

  const handleAddFloor = (copy: boolean) => {
    if (pendingAddExists) {
      setToastMessage(`${pendingAddLabel} already exists`);
      return;
    }
    if (copy) onCopyFloor?.(copySourceZ, pendingAddTargetZ);
    else onAddFloor(pendingAddTargetZ);
    setNewFloorZInput('');
    setIsOpen(false);
  };

  const handleDeleteConfirm = () => {
    if (!pendingDeleteFloor) return;
    onDeleteFloor(pendingDeleteFloor.floor.id);
    setPendingDeleteFloor(null);
    setIsOpen(false);
  };

  const dropdownElement = isOpen ? (
    <div
      ref={panelRef}
      className="floor-picker-panel"
      style={{
        left: position.x,
        bottom: position.bottom,
        width: Math.max(position.width, 600),
      }}
    >
      <div className="floor-picker-list" role="listbox" aria-label="Floors">
        {floorRows.map((row) => {
            const isActive = row.floor.zIndex === currentFloorZ;
            const isPlaceholderFloor = !sortedFloors.some((floor) => floor.id === row.floor.id);
            const baseElevation = baseHeightsByFloorId.get(row.floor.id) ?? null;
            // A typed value shows as the value; a derived one as the placeholder. Ground's 0 is the datum.
            const baseTyped = row.floor.baseHeightUserOverride === true && Number.isFinite(row.floor.baseHeight)
              ? formatMetres(row.floor.baseHeight!)
              : row.floor.zIndex === 0 && baseElevation === 0 ? '0' : '';
            // The floor zone lies only under a storey or a room in the roof: a roof is not a floor.
            const ceiling = storeyCeilingHeight(row.floor.zIndex, zoneFloors, allElements);
            const realFloor = isPlaceholderFloor ? undefined : row.floor;
            const hasZone = storeyUnderFloorAbove(row.floor.zIndex, allElements);
            // Undefined until the host has the converter's rules: the fields show none.
            const zone = hasZone ? storeyFloorZone(row.floor.zIndex, zoneFloors) : 0;
            const heightTyped = row.floor.heightUserOverride === true && row.floor.height > 0 ? formatMetres(row.floor.height) : '';
            const zoneTyped = !existingBuilding && typeof realFloor?.floorZone === 'number' ? formatMetres(realFloor.floorZone) : '';
            const hasFloorStackWarning = floorStackWarningsByFloorId.has(row.floor.id);
            const metric = (field: 'base' | 'height' | 'zone', typed: string, derived: number | null) => {
              const { name, aria, title } = FLOOR_FIELDS[field];
              const key = `${field}:${row.floor.id}`;
              return (
                <ContainedClickLabel
                  className="floor-picker-height-shell"
                  title={`${title} of ${floorLabel(row.floor.zIndex)}, in metres${field === 'height' && ceiling === 0 ? ' (default until typed or drawn)' : ''}`}
                >
                  <span className="floor-picker-metric-label">{name}</span>
                  <DraftSafeNumberInput
                    step="0.05"
                    className="floor-picker-height-input"
                    aria-label={`${aria} for ${floorLabel(row.floor.zIndex)} in metres`}
                    value={drafts[key] ?? typed}
                    placeholder={derived === null || (field === 'height' && derived <= 0) ? '—' : formatMetres(derived)}
                    onChange={(event) => setDrafts((prev) => ({ ...prev, [key]: event.target.value }))}
                    onBlur={() => commitFloorValue(row.floor, field)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        (event.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                  />
                  <span className="floor-picker-height-unit">m</span>
                </ContainedClickLabel>
              );
            };
            // HEM:EPC fixes an existing building's floor zone: it reads as text.
            const fixedZone = (
              <Tooltip tier="hint" text={`Floor zone of ${floorLabel(row.floor.zIndex)}: HEM:EPC fixes it for an existing building`}>
                <span
                  role="presentation"
                  className="floor-picker-height-shell floor-picker-height-shell-fixed"
                  onClick={(event) => event.stopPropagation()}
                >
                  <span className="floor-picker-metric-label">Floor zone</span>
                  <output className="floor-picker-metric-value" aria-label={`Floor zone for ${floorLabel(row.floor.zIndex)} in metres`}>{zone === undefined ? '—' : formatMetres(zone)}</output>
                  <span className="floor-picker-height-unit">m</span>
                </span>
              </Tooltip>
            );

            return (
              <div key={row.floor.id} className="floor-picker-row-shell">
                <Tooltip tier="hint" text={`Switch to ${floorLabel(row.floor.zIndex)}`}>
                  <button
                    type="button"
                    className={`floor-picker-row ${isActive ? 'floor-picker-row-active' : ''}`}
                    onClick={() => {
                      onSelectFloor(row.floor.zIndex);
                      setIsOpen(false);
                    }}
                    role="option"
                    aria-selected={isActive}
                  >
                    <div className="floor-picker-row-main">
                      <div className="floor-picker-row-summary">
                        <span className="floor-picker-row-title">{floorLabel(row.floor.zIndex)}</span>
                        <span className="floor-picker-row-meta">{floorCountLabel(row.elementCount)}</span>
                        {hasFloorStackWarning ? (
                          <ValidationIndicator
                            hasIssues
                            issues={[FLOOR_STACK_WARNING]}
                            variant="warning"
                            size="small"
                          />
                        ) : null}
                      </div>
                    </div>
                  </button>
                </Tooltip>
                {onUpdateFloor ? (
                  <>
                    {metric('base', baseTyped, baseElevation)}
                    {/* Before anything gives one, a storey's ceiling height is the default its first walls take. */}
                    {metric('height', heightTyped, ceiling === undefined ? null : ceiling > 0 ? ceiling : DEFAULT_CEILING_HEIGHT)}
                    {!hasZone ? null : existingBuilding ? fixedZone : metric('zone', zoneTyped, zone ?? null)}
                  </>
                ) : null}
                {!isPlaceholderFloor && <Tooltip tier="hint" text={row.elementCount > 0
                      ? `Delete ${floorLabel(row.floor.zIndex)} and ${floorCountLabel(row.elementCount)}`
                      : `Delete ${floorLabel(row.floor.zIndex)}`}><button
                  type="button"
                  className="files-dropdown-action-btn floor-picker-delete-btn"
                  aria-label={`Delete ${floorLabel(row.floor.zIndex)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setPendingDeleteFloor(row);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M3 6h18" stroke="currentColor" strokeWidth="2" />
                    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" stroke="currentColor" strokeWidth="2" />
                    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </button></Tooltip>}
              </div>
            );
          })}
      </div>

      <div className="floor-picker-divider" />

      <div className="floor-picker-footer">
        <div className="floor-picker-add-row">
          <label
            htmlFor={addInputId}
            className={`floor-picker-add-label ${addDisabled ? 'floor-picker-input-shell-disabled' : ''}`}
          >
            Add F
            <Tooltip tier="hint" text="Floor number: F1 is the ground floor. F0 is the first basement.">
            <DraftSafeNumberInput
              id={addInputId}
              ref={addInputRef}
              integer
              onUnreadableChange={setAddUnreadable}
              className="floor-picker-input"
              value={newFloorZInput}
              onChange={(event) => setNewFloorZInput(event.target.value)}
              placeholder={String(suggestedNextStorey)}
              aria-label="Floor number to add"
              disabled={addDisabled}
              style={{ width: `${Math.max(1, (newFloorZInput || String(suggestedNextStorey)).length) + 0.5}ch` }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !addDisabled) {
                  event.preventDefault();
                  handleAddFloor(false);
                }
              }}
            />
            </Tooltip>
          </label>
          <span className="floor-picker-add-preview floor-picker-add-preview-existing">
            {pendingAddExists && !addUnreadable ? `${pendingAddLabel} exists` : null}
          </span>
          <Tooltip tier="hint" text={addDisabled ? 'Switch to 2D view to add a floor' : `Add ${pendingAddLabel}, empty`}>
            <button
              type="button"
              className="btn btn-secondary btn-sm floor-picker-add-button"
              onClick={() => { if (!addDisabled && !addUnreadable) handleAddFloor(false); }}
              aria-disabled={addDisabled || addUnreadable || undefined}
            >
              Empty
            </button>
          </Tooltip>
          {canCopy ? (
            <Tooltip tier="hint" text={addDisabled ? 'Switch to 2D view to add a floor' : `Add ${pendingAddLabel} as a copy of ${fhsFloorCodeForCanvasFloor(copySourceZ)}`}>
              <button
                type="button"
                className="btn btn-primary btn-sm floor-picker-add-button"
                onClick={() => { if (!addDisabled && !addUnreadable) handleAddFloor(true); }}
                aria-disabled={addDisabled || addUnreadable || undefined}
              >
                {`Copy of ${fhsFloorCodeForCanvasFloor(copySourceZ)}`}
              </button>
            </Tooltip>
          ) : null}
        </div>
        {canCopy ? (
          <div className="floor-picker-note">
            Copies walls, windows and doors.
          </div>
        ) : null}
        {toastMessage && (
          <div className="floor-picker-toast" role="status" aria-live="polite">
            {toastMessage}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      <div className="floor-picker-container">
        <Tooltip tier="hint" text="Current floor">
          <button
            ref={triggerRef}
            type="button"
            className={`standard-dropdown standard-dropdown-sm standard-dropdown-ghost floor-picker-trigger ${isOpen ? 'floor-picker-trigger-open' : ''}`}
            onClick={() => {
              if (!isOpen) setNewFloorZInput('');
              setIsOpen(!isOpen);
            }}
            aria-expanded={isOpen}
            aria-haspopup="listbox"
          >
            <span className="floor-picker-trigger-label" title={currentFloor ? floorLabel(currentFloor.zIndex) : floorLabel(currentFloorZ)}>
              {currentFloor ? floorLabel(currentFloor.zIndex) : floorLabel(currentFloorZ)}
            </span>
            {floorStackWarningsByFloorId.size > 0 ? (
              <ValidationIndicator
                hasIssues
                issues={[FLOOR_STACK_WARNING]}
                variant="warning"
                size="small"
              />
            ) : null}
          </button>
        </Tooltip>
        {typeof window !== 'undefined' && dropdownElement ? ReactDOM.createPortal(dropdownElement, document.body) : null}
      </div>

      <DeleteConfirmModal
        isOpen={pendingDeleteFloor !== null}
        onClose={() => setPendingDeleteFloor(null)}
        onConfirm={handleDeleteConfirm}
        title="Delete floor"
        message={(() => {
          if (!pendingDeleteFloor) return 'Are you sure you want to delete this floor?';
          const labels = Object.values(spaceLabelsById ?? {}).filter((label) => label.storey === pendingDeleteFloor.floor.zIndex).length;
          const also = [
            pendingDeleteElements.length > 0 ? floorCountLabel(pendingDeleteElements.length) : '',
            labels > 0 ? `${labels} room label${labels === 1 ? '' : 's'}` : '',
          ].filter(Boolean).join(' and ');
          return `Are you sure you want to delete ${floorLabel(pendingDeleteFloor.floor.zIndex)}?${also ? ` This will also delete ${also} on this floor.` : ''}`;
        })()}
        itemName={pendingDeleteFloor ? floorLabel(pendingDeleteFloor.floor.zIndex) : ''}
        itemType="element"
        itemTypeLabel="floor"
        childElements={pendingDeleteElements}
        actionButtonText="Delete"
        hideIrreversibleWarning
      />
    </>
  );
};
