// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type React from 'react';
import { Html } from '@react-three/drei';
import type * as THREE from 'three';
import { modelXYToThreeXZ } from '../../lib/geometryTransform';

export type Geometry3DEditPointerEvent = {
  stopPropagation: () => void;
  pointerId?: number;
  clientY?: number;
  ray?: THREE.Ray;
  target?: { setPointerCapture?: (pointerId: number) => void; releasePointerCapture?: (pointerId: number) => void };
};

export type Geometry3DDragFeedback = {
  modelXY: { x: number; y: number };
  elevationM: number;
  text: string;
};

export function captureEditPointer(event: Geometry3DEditPointerEvent) {
  event.stopPropagation();
  if (event.pointerId !== undefined) {
    event.target?.setPointerCapture?.(event.pointerId);
  }
}

export function releaseEditPointer(event: Geometry3DEditPointerEvent) {
  event.stopPropagation();
  if (event.pointerId !== undefined) {
    event.target?.releasePointerCapture?.(event.pointerId);
  }
}

export const DragFeedbackLabel: React.FC<{
  feedback: Geometry3DDragFeedback;
}> = ({ feedback }) => {
  const [x, z] = modelXYToThreeXZ([feedback.modelXY.x, feedback.modelXY.y]);
  return (
    <Html position={[x, feedback.elevationM, z]} center style={{ pointerEvents: 'none' }}>
      <div className="geometry-canvas-3d-drag-feedback-label">
        {feedback.text}
      </div>
    </Html>
  );
};
