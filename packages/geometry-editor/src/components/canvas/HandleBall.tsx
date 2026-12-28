// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A ball of a handle. It shows through the drawing, and `userData.isHandle` tells it from the drawing in a click. */
export function HandleBall({ radius, color, renderOrder, opacity = 1 }: { radius: number; color: string; renderOrder: number; opacity?: number }) {
  return (
    <mesh renderOrder={renderOrder} userData={{ isHandle: true }}>
      <sphereGeometry args={[radius, 20, 12]} />
      <meshBasicMaterial color={color} depthTest={false} depthWrite={false} toneMapped={false} transparent opacity={opacity} />
    </mesh>
  );
}
