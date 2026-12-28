// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { PanelTitleHelp } from '../Tooltip';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SpaceLabel } from '../../geometry/types';
import { getOpenToLivingRoomAdjacencyWarning } from '../../geometry/validation/validateSpaceLabels';
import { fingerprintInferenceWallSet } from '../../lib/spaceInference/inferSpacesFromWalls';
import {
  canSpaceLabelBeMarkedOpenToLivingRoom,
  DEFAULT_SPACE_LABEL_ROOM_REGISTRY,
  isSpaceLabelOpenToLivingRoom,
  SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY,
} from '../../lib/spaceLabelDerivation';
import { useGeometryStore } from '../../stores/geometryStore';
import type { GeometrySpaceLabelFieldsContribution } from '../../../../geometry-editor-host/src/inspectorContributions';
import { SPACE_LABEL_ROOM_TYPE_ATTR, SPACE_LABEL_ROW_ATTR } from '../../lib/canvasGeometryKeyboardPolicy';
import { StandardDropdown } from '../StandardDropdown';
import { roomTypeLabel } from '../../lib/spaceLabelNaming';
import { ValidationPill } from '../ValidationIndicator';
import { Tooltip } from '../Tooltip';

const ROOM_TYPE_OPTIONS = [{ value: '', label: roomTypeLabel('') }, ...Object.keys(DEFAULT_SPACE_LABEL_ROOM_REGISTRY)
  .map((value) => ({ value, label: roomTypeLabel(value) })).sort((a, b) => a.label.localeCompare(b.label))];

/** Trash bin — matches ConfigCard / BatchConfigBuilder delete stroke icons */
const DeleteSpaceIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
    <path
      d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export interface SpaceLabellerPanelProps {
  zoneId: string;
  onClose: () => void;
  /** Focus room type control for this label id until consumed (e.g. after adding a footprint). */
  expandLabelId?: string | null;
  onExpandLabelConsumed?: () => void;
  /** Double-click on the space id focuses the plan on that footprint (2D). */
  onCenterFootprintForLabel?: (labelId: string) => void;
  onStartDrawFootprint?: () => void;
  onCancelDrawFootprint?: () => void;
  isDrawingFootprint?: boolean;
  /** Host fields shown on every row, e.g. a task-specific toggle. */
  spaceLabelFields?: GeometrySpaceLabelFieldsContribution | null;
}

export const SpaceLabellerPanel: React.FC<SpaceLabellerPanelProps> = ({
  zoneId,
  onClose,
  expandLabelId = null,
  onExpandLabelConsumed,
  onCenterFootprintForLabel,
  onStartDrawFootprint,
  onCancelDrawFootprint,
  isDrawingFootprint = false,
  spaceLabelFields = null,
}) => {
  const zones = useGeometryStore((s) => s.zones);
  const zone = useMemo(() => zones.find((z) => z.id === zoneId), [zones, zoneId]);
  const spaceLabelIds = useGeometryStore((s) => s.spaceLabelIds);
  const spaceLabelsById = useGeometryStore((s) => s.spaceLabelsById);
  const elementIds = useGeometryStore((s) => s.elementIds);
  const elementsById = useGeometryStore((s) => s.elementsById);
  const floors = useGeometryStore((s) => s.floors);
  const syncInferredSpaceLabelsForZone = useGeometryStore((s) => s.syncInferredSpaceLabelsForZone);
  const writeAs = useGeometryStore((s) => s.writeAs);

  const wallFingerprint = useMemo(() => {
    const els = elementIds.map((id) => elementsById[id]).filter(Boolean);
    return fingerprintInferenceWallSet(els, zoneId, floors, 0.1);
  }, [elementIds, elementsById, zoneId, floors]);

  const [footprintNotice, setFootprintNotice] = useState<string | null>(null);

  // Spaces found again after a wall edit are the editor's write: they join the edit's undo step. A sync
  // that clears a room type or drops a space changes what the user entered: that is the user's write
  // (unsaved, undoable). So is a change when the labeller opens: opening a view never changes the model
  // silently (the sync writes nothing while the walls are those the labels were found from).
  const syncInferredSpaces = useCallback((opening = false): ReturnType<typeof syncInferredSpaceLabelsForZone> => {
    const plan = syncInferredSpaceLabelsForZone(zoneId, { dryRun: true });
    const discards = plan.changed && (plan.roomTypesCleared > 0 || plan.footprintCount < plan.previousCount);
    return writeAs(opening || discards ? 'user' : 'derived', () => syncInferredSpaceLabelsForZone(zoneId));
  }, [zoneId, syncInferredSpaceLabelsForZone, writeAs]);

  useLayoutEffect(() => {
    const r = syncInferredSpaces(true);
    if (r.changed && r.previousCount === 0 && r.footprintCount > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the notice reports the result of the store write this layout effect makes before paint; render cannot make that write.
      setFootprintNotice('Spaces inferred from walls — assign room types where needed.');
    } else if (r.changed && r.roomTypesCleared > 0) {
      setFootprintNotice(`Wall layout changed — re-check room types (${r.roomTypesCleared} unassigned).`);
    }
  }, [syncInferredSpaces]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      const r = syncInferredSpaces();
      if (r.changed) {
        setFootprintNotice(
          r.roomTypesCleared > 0
            ? `Wall layout changed — re-check room types (${r.roomTypesCleared} unassigned).`
            : 'Footprints updated from walls.',
        );
      }
    }, 420);
    return () => clearTimeout(t);
  }, [wallFingerprint, syncInferredSpaces]);

  useEffect(() => {
    if (!footprintNotice) return undefined;
    const u = window.setTimeout(() => setFootprintNotice(null), 5200);
    return () => clearTimeout(u);
  }, [footprintNotice]);

  const labels = useMemo(
    () =>
      spaceLabelIds
        .map((id) => spaceLabelsById[id])
        .filter((sl): sl is SpaceLabel => !!sl && sl.zoneId === zoneId),
    [spaceLabelIds, spaceLabelsById, zoneId],
  );

  const unlabeledFootprintCount = useMemo(
    () => labels.filter((sl) => !String(sl.room_type || '').trim()).length,
    [labels],
  );

  const openToLivingWarningsByLabelId = useMemo(() => {
    const byId = new Map<string, string[]>();
    for (const label of labels) {
      const message = getOpenToLivingRoomAdjacencyWarning(label, labels);
      if (message) byId.set(label.id, [message]);
    }
    return byId;
  }, [labels]);

  const HostHeader = spaceLabelFields?.header;

  return (
    <div className="space-labeller-panel">
      <h2 className="controls-label" style={{ marginBottom: 6 }}>
        <PanelTitleHelp id="space-labeller" title="Space Labeller" />
      </h2>

      <div className="space-labeller-panel__zone-draw-row">
        <span className="space-labeller-panel__zone-name" title={zone?.name}>
          {zone?.name ?? 'Zone'}
        </span>
        <Tooltip tier="hint" text="Find the room footprints from the walls again, as the automatic update does.">
          <button
            type="button"
            className="btn btn-nav btn-small"
            onClick={() => {
              const r = syncInferredSpaceLabelsForZone(zoneId, { force: true });
              if (r.changed || r.roomTypesCleared > 0) {
                setFootprintNotice(
                  r.roomTypesCleared > 0
                    ? `Footprints refreshed — re-check room types (${r.roomTypesCleared} unassigned).`
                    : 'Footprints refreshed from walls.',
                );
              }
            }}
          >
            Refresh footprints
          </button>
        </Tooltip>
        <Tooltip tier="hint" text={isDrawingFootprint ? 'Cancel drawing room footprint' : 'Draw a manual room footprint'}>
          <button
            type="button"
            className="btn btn-nav btn-small"
            onClick={() => {
              if (isDrawingFootprint) onCancelDrawFootprint?.();
              else onStartDrawFootprint?.();
            }}
          >
            {isDrawingFootprint ? 'Cancel draw' : 'Draw room'}
          </button>
        </Tooltip>
      </div>

      {HostHeader ? <div className="space-labeller-panel__header-host"><HostHeader /></div> : null}

      {unlabeledFootprintCount > 0 ? (
        <div style={{ marginBottom: 8 }}>
          <ValidationPill
            variant="error"
            message={
              unlabeledFootprintCount === 1
                ? '1 space is not yet labelled'
                : `${unlabeledFootprintCount} spaces are not yet labelled`
            }
          />
        </div>
      ) : null}

      {footprintNotice ? (
        <div
          className="space-labeller-panel__notice"
          role="status"
          style={{
            fontSize: 12,
            marginBottom: 8,
            padding: '6px 8px',
            borderRadius: 6,
            background: 'rgba(255, 193, 7, 0.12)',
            border: '1px solid rgba(255, 193, 7, 0.35)',
          }}
        >
          {footprintNotice}
        </div>
      ) : null}

      <div className="space-labeller-panel__scroll">
        <div className="space-labeller-panel__grid">
          {labels.length === 0 ? (
            <div className="space-labeller-panel__empty">
              No closed spaces detected from walls across the storeys in this dwelling — check each floor has a
              closed loop of walls, or use Refresh footprints after editing.
            </div>
          ) : (
            labels.map((sl, i) => (
              <SpaceLabelCompactRow
                key={sl.id}
                displayIndex={i + 1}
                label={sl}
                expandForRoomTypeId={expandLabelId}
                onExpandForRoomTypeConsumed={onExpandLabelConsumed}
                onCenterFootprintForLabel={onCenterFootprintForLabel}
                warnings={openToLivingWarningsByLabelId.get(sl.id) ?? []}
                spaceLabelFields={spaceLabelFields}
              />
            ))
          )}
        </div>
      </div>

      <div className="element-creator-sticky-footer space-labeller-panel__footer">
        <div className="form-actions element-editor-actions-row element-editor-actions-row--one">
          <button
            type="button"
            className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

function SpaceLabelCompactRow({
  displayIndex,
  label,
  expandForRoomTypeId,
  onExpandForRoomTypeConsumed,
  onCenterFootprintForLabel,
  warnings,
  spaceLabelFields,
}: {
  displayIndex: number;
  label: SpaceLabel;
  expandForRoomTypeId?: string | null;
  onExpandForRoomTypeConsumed?: () => void;
  onCenterFootprintForLabel?: (labelId: string) => void;
  warnings?: string[];
  spaceLabelFields: GeometrySpaceLabelFieldsContribution | null;
}) {
  const updateSpaceLabel = useGeometryStore((s) => s.updateSpaceLabel);
  const removeSpaceLabel = useGeometryStore((s) => s.removeSpaceLabel);
  const spaceLabellerSelectedLabelId = useGeometryStore((s) => s.spaceLabellerSelectedLabelId);
  const setSpaceLabellerSelectedLabelId = useGeometryStore((s) => s.setSpaceLabellerSelectedLabelId);
  const shown = useGeometryStore((s) => (s.spaceLabellerShownLabel?.labelId === label.id ? s.spaceLabellerShownLabel : null));
  const roomTypeSelectRef = useRef<HTMLSelectElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const isRowSelected = spaceLabellerSelectedLabelId === label.id;
  const canMarkOpenToLiving = canSpaceLabelBeMarkedOpenToLivingRoom(label);
  const isOpenToLiving = isSpaceLabelOpenToLivingRoom(label);

  const patchExtraJson = (update: (current: Record<string, unknown>) => Record<string, unknown>) => {
    const nextExtraJson = update({ ...(label.extra_json ?? {}) });
    updateSpaceLabel(label.id, {
      extra_json: Object.keys(nextExtraJson).length > 0 ? nextExtraJson : undefined,
    });
  };

  const setOpenToLivingRoom = (nextValue: boolean) => patchExtraJson((nextExtraJson) => {
    if (nextValue) {
      nextExtraJson[SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY] = true;
    } else {
      delete nextExtraJson[SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY];
    }
    return nextExtraJson;
  });
  const HostFields = spaceLabelFields?.render;

  // A selection made elsewhere (for example on the plan), or a room link, brings its row into view,
  // and its field when one is named. Host fields mark their control's wrapper with data-host-field-key.
  useLayoutEffect(() => {
    if (!shown) return;
    rowRef.current?.scrollIntoView?.({ block: 'nearest' });
    if (shown.fieldKey) {
      rowRef.current?.querySelector<HTMLElement>(`[data-host-field-key="${CSS.escape(shown.fieldKey)}"]`)
        ?.querySelector<HTMLElement>('input, select, textarea')?.focus();
    }
  }, [shown]);

  useLayoutEffect(() => {
    if (!expandForRoomTypeId || expandForRoomTypeId !== label.id) return;
    roomTypeSelectRef.current?.focus();
    onExpandForRoomTypeConsumed?.();
  }, [expandForRoomTypeId, label.id, onExpandForRoomTypeConsumed]);

  return (
    <div
      ref={rowRef}
      {...{ [SPACE_LABEL_ROW_ATTR]: label.id }}
      className={`space-labeller-panel__row${isRowSelected ? ' space-labeller-panel__row--selected' : ''}`}
    >
      <Tooltip tier="hint" text="Click to show it on the plan. Double-click to centre it and go to its floor.">
        <button
          type="button"
          className="space-labeller-panel__row-id"
          onClick={() => setSpaceLabellerSelectedLabelId(label.id)}
          onDoubleClick={(e) => {
            e.preventDefault();
            onCenterFootprintForLabel?.(label.id);
          }}
        >
          {displayIndex}
        </button>
      </Tooltip>
      <div
        role="presentation"
        className="space-labeller-panel__row-type"
        {...{ [SPACE_LABEL_ROOM_TYPE_ATTR]: label.id }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <StandardDropdown
          className="space-labeller-panel__dropdown-wrap"
          selectRef={roomTypeSelectRef}
          value={label.room_type || ''}
          onChange={(value) => updateSpaceLabel(label.id, { room_type: value })}
          options={ROOM_TYPE_OPTIONS}
          variant="ghost"
          size="sm"
        />
      </div>
      {canMarkOpenToLiving ? (
        <SpaceRowToggle
          checked={isOpenToLiving}
          onChange={setOpenToLivingRoom}
          label={<span>Open to living</span>}
          hint="Tick when no door separates this space from the living room. Its area then counts as living area."
        />
      ) : null}
      <Tooltip tier="hint">
        <button
          type="button"
          className="space-labeller-panel__icon-btn"
          aria-label={`Remove space ${displayIndex}`}
          onClick={(e) => {
            e.stopPropagation();
            removeSpaceLabel(label.id);
          }}
        >
          <DeleteSpaceIcon />
        </button>
      </Tooltip>
      {HostFields ? (
        <div
          role="presentation"
          className="space-labeller-panel__row-host"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <HostFields label={label} onPatchExtraJson={patchExtraJson} />
        </div>
      ) : null}
      {warnings && warnings.length > 0 ? (
        <div className="space-labeller-panel__row-warning">
          {warnings.map((message) => (
            <ValidationPill
              key={message}
              message={message}
              variant="warning"
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A tick on a space's row that marks a fact about the room (Open to living, and the host's room facts such as Ceiling
 * fan), with any field the fact opens beside it. A click on it never reaches the row.
 */
export function SpaceRowToggle({ checked, onChange, label, hint, ariaLabel, fieldKey, children }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The words beside the tick. */
  label: React.ReactNode;
  /** The tick's hint on hover and focus. */
  hint?: string;
  ariaLabel?: string;
  /** Names the toggle for a validation row that focuses it (data-host-field-key). */
  fieldKey?: string;
  children?: React.ReactNode;
}) {
  // The fields it opens sit outside the <label>, so a click on their unit or gap never unticks it.
  // The hint is the tick's: the fields beside it have their own.
  return (
    <span
      role="presentation"
      data-host-field-key={fieldKey}
      className={`space-labeller-panel__living-toggle${checked ? ' space-labeller-panel__living-toggle--on' : ''}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Tooltip tier="hint" text={hint ?? null}>
        <label className="space-labeller-panel__toggle-label">
          <input type="checkbox" aria-label={ariaLabel} checked={checked} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
      </Tooltip>
      {children}
    </span>
  );
}
