// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import type React from 'react';
import type { Element } from '../geometry/types';
import { generateUniqueElementName } from '../lib/elementAutoNaming';
import { collectHeatSourceWetNameLabelsFromProject, collectHeatSourceWetNamesFromProject, heatSourceTypes } from '../lib/heatSourceWetNamesFromProject';
import { defaultCoordsMarker } from '../lib/overrideProvenance';
import { besideOnStorey, clearOfPoints } from '../lib/roofPart';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { hotWaterRefusal } from './systemEditorUtils';
import { goToTarget } from './canvas/elementsZonesPanelModel';
import { LitButton } from './FieldSource';

const CREATE_HEAT_SOURCE_OPTION = '__create_heat_source__';

/**
 * The one list for a link to a heat source, on space heating and on hot water: the model's heat sources, a stored
 * name that none has (it reads as missing), and "Create heat source", which adds one beside the system, links it and
 * opens it. Only the assessor's own choice adds or links one.
 */
export type HeatSourceLink = Readonly<{
  options: (linked: string) => { value: string; label: string; disabled?: boolean }[];
  /** Takes the choice: a heat source's name, or the create option for `system`. `link` writes the name. */
  choose: (value: string, link: (name: string) => void) => void;
  /** The button that opens the linked heat source; null when the model has none by that name. */
  edit: (linked: string) => React.ReactNode;
}>;

export function useHeatSourceLink(system: Element | null | undefined): HeatSourceLink {
  const elementsById = useGeometryStore((state) => state.elementsById);
  const geometryStore = useGeometryStoreApi();
  return useMemo(() => {
    // The keys of the model's heat sources, also of one whose type is not chosen yet, and the name each shows.
    const labels = collectHeatSourceWetNameLabelsFromProject(elementsById);
    const names = collectHeatSourceWetNamesFromProject(elementsById);
    const types = heatSourceTypes(elementsById);
    // One that this hot water cannot take stays in the list, off, and its row says why: a browser shows no hint on a list's row.
    const option = (value: string) => {
      const refusal = hotWaterRefusal(system?.extra_json, types[value]);
      const label = labels[value] ?? value;
      return refusal ? { value, label: `${label} · ${refusal}`, disabled: true } : { value, label };
    };
    const create = (link: (name: string) => void) => {
      if (!system) return;
      const elements = Object.values(elementsById);
      const name = generateUniqueElementName('Heat source', elements.map((element) => element.name));
      const anchor = system.coordinates?.[0] ?? { x: 0, y: 0, z: 0 };
      const coordinates = [clearOfPoints(elements, '', besideOnStorey(elements, { ...anchor, z: anchor.z ?? 0 }, [{ x: 0.75, y: 0 }])[0]!, null)];
      const [id] = geometryStore.getState().addElement({
        name,
        type: 'System',
        subcategory: 'HeatSourceWet',
        zoneId: system.zoneId || undefined,
        floorId: system.floorId || undefined,
        parent_element: null,
        coordinates,
        // Vulcan chose this place: no pipe length is measured from it until the assessor moves it.
        extra_json: defaultCoordsMarker(coordinates),
      } as Omit<Element, 'id'>);
      const created = id === undefined ? undefined : geometryStore.getState().elementsById[id];
      if (!created) return;
      // The key of the entry that the store gave it (`withSystemKeys`).
      link(collectHeatSourceWetNamesFromProject({ [created.id]: created })[0]!);
      setTimeout(() => {
        const state = geometryStore.getState();
        if (!state.elementsById[created.id]) return;
        state.setSelection({ type: 'element', id: created.id });
        state.setSelectedElementIds([created.id]);
      }, 0);
    };
    return {
      options: (linked) => [
        names.length || linked ? { value: '', label: 'Choose' } : { value: '', label: 'Create a heat source first', disabled: true },
        ...names.map(option),
        ...(linked && !names.includes(linked) ? [{ value: linked, label: `${linked} (missing)`, disabled: true }] : []),
        ...(system ? [{ value: CREATE_HEAT_SOURCE_OPTION, label: 'Create heat source' }] : []),
      ],
      choose: (value, link) => (value === CREATE_HEAT_SOURCE_OPTION ? create(link) : link(value)),
      edit: (linked) => {
        const source = linked ? Object.values(elementsById).find((element) => collectHeatSourceWetNamesFromProject({ [element.id]: element }).includes(linked)) : undefined;
        return source ? (
          <LitButton
            className="btn editor-action-btn editor-action-btn--secondary element-editor-input-action"
            lightIds={[source.id]}
            onClick={() => goToTarget({ ...geometryStore.getState(), elementsById }, { elementId: source.id })}
          >
            Edit
          </LitButton>
        ) : null;
      },
    };
  }, [elementsById, geometryStore, system]);
}
