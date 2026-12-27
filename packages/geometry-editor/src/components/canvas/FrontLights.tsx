// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The front is the brightest, then the tops, then the left side. */
export function FrontLights() {
  return (
    <>
      <ambientLight intensity={0.42 * Math.PI} />
      <directionalLight position={[-0.09, 0.32, 0.58]} intensity={0.67 * Math.PI} />
    </>
  );
}
