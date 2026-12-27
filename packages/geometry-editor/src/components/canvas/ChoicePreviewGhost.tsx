// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { memo } from 'react';
import { Line } from 'react-konva';
import { useChoicePreview } from '../../lib/useChoicePreview';
import { worldToCanvas } from '../../lib/shapeUtils';
import type { Element } from '../../geometry/types';
import { choicePreviewColour } from './choicePreviewPalette';
import '../HemieBundleEditor.css';

/**
 * The note at the top of the plan and 3D views while a choice's preview shows: what it shows and
 * that nothing changed yet. A click on the choice applies it (`usePreviewChoice`'s callers).
 */
export function ChoicePreviewNotice({ elementsById }: { elementsById: Record<string, Element> }) {
  const preview = useChoicePreview(elementsById);
  if (!preview) return null;
  return (
    <div className="roof-chips">
      <span role="status" className="choice-preview-notice">{`Preview: ${preview.label}. Click to apply.`}</span>
    </div>
  );
}

/**
 * The plan view's ghost of a choice's preview: the new roof's ridges, hips and valleys, dashed, as
 * a roof plan draws them (`roofPlanLines`). The 3D view shows the whole new roof.
 */
export const ChoicePreviewGhost = memo(function ChoicePreviewGhost({ scale, panOffset, canvasCenter, elementsById }: {
  scale: number;
  panOffset: { x: number; y: number };
  canvasCenter: { x: number; y: number };
  /** The model shown: a preview drawn from another (before an undo) is not shown. */
  elementsById: Record<string, Element>;
}) {
  const preview = useChoicePreview(elementsById);
  if (!preview) return null;
  // Shown with the roof's chips, which show only on its own plan.
  const lines = preview.lines ?? [];
  const colour = choicePreviewColour();
  const flat = (line: Array<{ x: number; y: number }>) => line.flatMap((q) => {
    const c = worldToCanvas(q, scale, panOffset, canvasCenter);
    return [c.x, c.y];
  });
  return (
    <>
      {lines.map((line) => (
        <Line key={JSON.stringify(line)} points={flat(line)} stroke={colour} strokeWidth={2.5} dash={[8, 5]} listening={false} />
      ))}
    </>
  );
});
