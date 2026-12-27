// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A selected wall's "+ Window" and "+ Door" chips (buttons over its canvas label, so they take
// hover, focus and a title), and the ghost opening that follows the cursor along the wall until a
// click drops it or Escape cancels it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Konva from 'konva';
import { Group, Layer, Line, Rect } from 'react-konva';
import type { Element } from '../../geometry/types';
import { quickAddPillText } from './wallQuickAddPill';
import { isCanvasKeydownTargetAFormControl } from '../../lib/canvasGeometryKeyboardPolicy';
import { getDrawModeTooltipPillWidth, DRAW_MODE_TOOLTIP_PILL_HEIGHT } from '../../lib/drawModeTooltipPill';
import { canvasToWorld, worldToCanvas } from '../../lib/shapeUtils';
import {
  placeQuickAddOpening,
  quickAddCoordinates,
  type QuickAddChip,
  type QuickAddKind,
  type QuickAddPlacement,
  type QuickAddSize,
} from '../../lib/wallQuickAdd';
import { renderDrawModeTooltipPill } from './DrawingPreview';
import type { DrawingCanvasPalette } from './drawingPreviewPalette';
import './WallQuickAdd.css';
import { Tooltip } from '../Tooltip';

type P = { x: number; y: number };

function ChipIcon({ kind }: { kind: QuickAddKind }) {
  return kind === 'window' ? (
    <svg viewBox="0 0 8 8" aria-hidden="true"><rect x="0.5" y="0.5" width="7" height="7" /><path d="M4 0.5V7.5M0.5 4H7.5" /></svg>
  ) : (
    <svg viewBox="0 0 6 8" aria-hidden="true"><rect x="0.5" y="0.5" width="5" height="7" /><circle cx="4" cy="4.4" r="0.5" /></svg>
  );
}

/** The chips, from `at` (where the label's metric pills end, in stage pixels). */
export function WallQuickAddChips({ chips, at, onStart }: {
  chips: readonly QuickAddChip[];
  at: P;
  onStart: (kind: QuickAddKind) => void;
}) {
  return (
    <div className="wall-quick-add-chips">
      {chips.map((chip) => (
        // Off for a reason: the hint gives it, and a click does nothing.
        <Tooltip key={chip.kind} tier="hint" text={chip.refusal ?? undefined}>
          <button
            type="button"
            className={`wall-quick-add-chip${chip.compact ? ' wall-quick-add-chip--compact' : ''}`}
            style={{ left: at.x + chip.offset, top: at.y, width: chip.width }}
            aria-label={chip.title}
            aria-disabled={chip.refusal !== null || undefined}
            data-wall-quick-add={chip.kind}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (chip.refusal !== null) return;
              event.currentTarget.blur();
              onStart(chip.kind);
            }}
          >
            {chip.compact ? <>+<ChipIcon kind={chip.kind} /></> : chip.text}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

const SNAP_PX = 10;

export interface WallQuickAddLayerProps {
  wall: Element;
  size: QuickAddSize;
  spans: ReadonlyArray<[number, number]>;
  scale: number;
  panOffset: P;
  canvasCenter: P;
  stageSize: { width: number; height: number };
  palette: DrawingCanvasPalette;
  ghostColor: string;
  refusalColor: string;
  onDrop: (placement: Extract<QuickAddPlacement, { ok: true }>) => void;
  onCancel: () => void;
}

/** The placing step: a hit layer over the stage, so nothing under it is selected meanwhile. */
export function WallQuickAddLayer({
  wall, size, spans, scale, panOffset, canvasCenter, stageSize, palette, ghostColor, refusalColor, onDrop, onCancel,
}: WallQuickAddLayerProps) {
  const toCanvas = (p: P) => worldToCanvas(p, scale, panOffset, canvasCenter);
  const [a, b] = wall.coordinates;
  const lengthM = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  // Starts at the wall centre, so the ghost shows before the pointer moves.
  const [cursor, setCursor] = useState<{ m: number; px: P } | null>(null);
  const cursorM = cursor?.m ?? lengthM / 2;
  const pxPerM = Math.hypot(toCanvas({ x: 1, y: 0 }).x - toCanvas({ x: 0, y: 0 }).x, toCanvas({ x: 1, y: 0 }).y - toCanvas({ x: 0, y: 0 }).y) || 1;
  const placeAt = useCallback((m: number) => placeQuickAddOpening({
    wall, spans, width: size.width, height: size.height, sill: size.sill, cursorM: m, snapTolM: SNAP_PX / pxPerM,
  }), [wall, spans, size, pxPerM]);
  const placement = useMemo(() => placeAt(cursorM), [placeAt, cursorM]);

  // Space held, as for panning while drawing: the stage pans, nothing drops.
  const spaceHeld = useRef(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === ' ') spaceHeld.current = event.type === 'keydown';
      if (event.type !== 'keydown' || event.key !== 'Escape') return;
      // Escape in a field or a modal is theirs.
      if (isCanvasKeydownTargetAFormControl(event.target) || document.querySelector('[data-suppress-canvas-keyboard]')) return;
      // Ahead of the canvas's own Escape, which would clear the selection too.
      event.stopPropagation();
      event.preventDefault();
      onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
  }, [onCancel]);

  /** The pointer's distance along the wall, or null off the stage. */
  const pointerAlong = (event: Konva.KonvaEventObject<Event>) => {
    const pointer = event.target.getStage()?.getPointerPosition();
    if (!pointer) return null;
    const world = canvasToWorld(pointer, scale, panOffset, canvasCenter);
    return { m: ((world.x - a!.x) * (b!.x - a!.x) + (world.y - a!.y) * (b!.y - a!.y)) / lengthM, px: pointer };
  };
  // A middle-button or Space drag pans the stage underneath; any other press stays here.
  const pans = (event: MouseEvent) => event.button === 1 || spaceHeld.current;
  const track = (event: Konva.KonvaEventObject<MouseEvent>) => {
    if (event.evt.buttons === 0) event.cancelBubble = true;
    const at = pointerAlong(event);
    if (at) setCursor(at);
  };
  const hold = (event: Konva.KonvaEventObject<MouseEvent>) => {
    if (!pans(event.evt)) event.cancelBubble = true;
  };
  const drop = (event: Konva.KonvaEventObject<MouseEvent>) => {
    // Never to the stage, whose click would clear the selection and end the placing.
    event.cancelBubble = true;
    if (event.evt.button !== 0 || spaceHeld.current) return;
    if (placement.ok) onDrop(placement);
  };
  // A tap has no hover first: it places where it lands.
  const tap = (event: Konva.KonvaEventObject<TouchEvent>) => {
    event.cancelBubble = true;
    const at = pointerAlong(event);
    if (!at) return;
    setCursor(at);
    const tapped = placeAt(at.m);
    if (tapped.ok) onDrop(tapped);
  };

  const pointer = cursor?.px ?? toCanvas({ x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
  // Snap and refusal pills in the draw tools' blue (refusal: warning); the gaps in the tooltip colours.
  const pill = (text: string, centre: P, key: string, colours: Partial<DrawingCanvasPalette> = {}) => {
    const width = getDrawModeTooltipPillWidth(text);
    return renderDrawModeTooltipPill(text, { x: centre.x - width / 2, y: centre.y - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2 },
      { ...palette, ...colours }, key);
  };
  const gapColours = { snap: palette.tooltipBg, snapText: palette.tooltipText };
  let body: React.ReactNode;
  if (placement.ok) {
    const [s, e] = quickAddCoordinates(wall, placement.startM, placement.endM).map(toCanvas);
    // The snap reads on one side of the wall, the gaps on the other.
    const along = { x: (e!.x - s!.x) || 1e-9, y: e!.y - s!.y };
    const len = Math.hypot(along.x, along.y) || 1;
    const normal = { x: along.y / len, y: -along.x / len };
    const off = (p: P, k: number) => ({ x: p.x + normal.x * k, y: p.y + normal.y * k });
    const mid = { x: (s!.x + e!.x) / 2, y: (s!.y + e!.y) / 2 };
    const startGap = placement.startM - placement.gap[0];
    const endGap = placement.gap[1] - placement.endM;
    const at = (m: number) => toCanvas(quickAddCoordinates(wall, m, m)[0]!);
    const snapText = quickAddPillText(placement);
    body = (
      <>
        <Line points={[s!.x, s!.y, e!.x, e!.y]} stroke={ghostColor} strokeWidth={8} opacity={0.9} lineCap="butt" listening={false} />
        {pill(snapText, off(mid, 22), 'quick-add-snap')}
        {startGap > 0.005 ? pill(`${startGap.toFixed(2)} m`, off(at(placement.gap[0] + startGap / 2), -18), 'quick-add-start', gapColours) : null}
        {endGap > 0.005 ? pill(`${endGap.toFixed(2)} m`, off(at(placement.endM + endGap / 2), -18), 'quick-add-end', gapColours) : null}
      </>
    );
  } else {
    body = pill(placement.reason, { x: pointer.x + getDrawModeTooltipPillWidth(placement.reason) / 2 + 14, y: pointer.y - 16 }, 'quick-add-refused', { snap: refusalColor });
  }
  return (
    <Layer name="wall-quick-add" listening>
      <Rect
        x={0}
        y={0}
        width={stageSize.width}
        height={stageSize.height}
        fill="rgba(0, 0, 0, 0)"
        onMouseEnter={(event) => {
          const container = event.target.getStage()?.container();
          if (container) container.style.cursor = 'copy';
        }}
        onMouseLeave={(event) => {
          const container = event.target.getStage()?.container();
          if (container) container.style.cursor = '';
        }}
        onMouseMove={track}
        onMouseDown={hold}
        onMouseUp={hold}
        onClick={drop}
        onTap={tap}
      />
      <Group listening={false}>{body}</Group>
    </Layer>
  );
}
