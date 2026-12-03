// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useState } from 'react';
import { useGeometryStore } from '../stores/geometryStore';
import { StandardInput } from './StandardInput';

/**
 * The living room area the assessor enters on the zone, when no space is labelled living room. The rest of the
 * dwelling follows from it (`restOfDwellingArea`). A blank clears it: the zone then asks for it.
 */
export function ZoneLivingRoomAreaInput({ zoneId }: { zoneId: string }) {
  const stored = useGeometryStore((state) => state.zones.find((zone) => zone.id === zoneId)?.livingroom_area);
  const updateZone = useGeometryStore((state) => state.updateZone);
  const shown = typeof stored === 'number' ? String(stored) : '';
  // The text typed since the stored value last changed: an undo, a label edit or another zone shows the stored value.
  const [typed, setTyped] = useState({ zoneId, shown, text: shown });
  const draft = typed.zoneId === zoneId && typed.shown === shown ? typed.text : shown;
  const setDraft = (text: string) => setTyped({ zoneId, shown, text });
  const commit = () => {
    const text = draft.trim();
    const value = text === '' ? undefined : Number(text);
    if (value !== undefined && !Number.isFinite(value)) return;
    if (value === stored) return;
    updateZone(zoneId, { livingroom_area: value });
  };
  return (
    <StandardInput
      type="number"
      aria-label="Living room area"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      min="0"
      step="0.1"
      unit="m²"
      variant="ghost"
      size="md"
    />
  );
}
