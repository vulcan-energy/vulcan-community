// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';

/** An outline in the plane of the view, from `z` towards the viewer. In metres. */
export function ExtrudedSolid({ shape, depth, z, color, onClick }: {
  shape: THREE.Shape;
  depth: number;
  z: number;
  color: string;
  onClick: (event: ThreeEvent<MouseEvent>) => void;
}) {
  return (
    <mesh position={[0, 0, z]} onClick={onClick}>
      <extrudeGeometry args={[shape, { depth, bevelEnabled: false }]} />
      <meshLambertMaterial color={color} />
    </mesh>
  );
}
