// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

const at = { x: 1, y: 0, z: 0 };
const model = (vent_type?: string) => Object.fromEntries([
  { id: 'w', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, width: 4, height: 2.4, base_height: 0, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] },
  { id: 'u', name: 'Unit', type: 'MechanicalVentilation', zoneId: 'z', vent_type, parent_element: 'Wall', coordinates: [at] },
  { id: 'd', name: 'Duct', type: 'MechanicalVentilationDuctwork', zoneId: 'z', parent_element: 'Unit', coordinates: [at, { x: 1, y: 2, z: 0 }] },
  { id: 't', name: 'Terminal', type: 'MechanicalVentilationTerminal', zoneId: 'z', parent_element: 'Unit', coordinates: [at] },
].map((e) => [e.id, e])) as unknown as Record<string, Element>;
const onLink = (id: string, vent_type?: string) => {
  const elementsById = model(vent_type);
  const { issues, warnings } = validateElementCore(elementsById[id]!, { schemaPort: unavailableGeometrySchemaPort, elementsById });
  return [...issues, ...warnings].filter((i) => i.fieldKey === 'parent_element').map((i) => i.message);
};

describe('a ventilation system whose type is not chosen', () => {
  it('is asked for its type only: its wall, and the ducts and terminals on it, wait for that', () => {
    for (const id of ['u', 'd', 't']) expect(onLink(id), id).toEqual([]);
    const { issues } = validateElementCore(model().u!, { schemaPort: unavailableGeometrySchemaPort, elementsById: model() });
    expect(issues).toContainEqual(expect.objectContaining({ fieldKey: 'vent_type', message: expect.stringContaining('Choose the ventilation type.') }));
  });

  it('once chosen, each link is checked', () => {
    expect(onLink('u', 'MVHR')).toEqual([expect.stringContaining('Only an MEV fan sits in a wall or roof.')]);
    for (const id of ['d', 't']) expect(onLink(id, 'Intermittent MEV'), id).toEqual([expect.stringContaining("'Unit' is not an MVHR unit.")]);
  });
});
