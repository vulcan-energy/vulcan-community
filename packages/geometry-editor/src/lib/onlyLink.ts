// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import {
  hotWaterLinkedExtraJson, hotWaterRefusal, spaceHeatSystemUsesHeatSourceWet, SYSTEM_SOURCE_META_KEY, updateSpaceHeatSystemHeatSourceNameInExtraJson,
} from '../components/systemEditorUtils';
import { collectHeatSourceWetNameLabelsFromProject, collectHeatSourceWetNamesFromProject, heatSourceTypes } from './heatSourceWetNamesFromProject';
import { readRecord } from './jsonTypes';
import { mvhrUnits } from './mvhrRoles';
import { inverterChoice, SHARED_PREFIX, sharedInverterOptions, withInverterChoice } from './pvInverter';
import { heatingCircuits } from './spaceHeatSystemSync';
import { adjacentUnconditionedZone, unconditionedZoneNames, withUnconditionedZone } from './unconditionedZones';

/** A link to the model's only candidate: its name, as the assessor sees it, the button's words, and the change that makes the link. */
export type OnlyLink = Readonly<{ name: string; label: string; patch: Partial<Element> }>;

/**
 * What an element links to: the candidates the model has (each by its stored name, and its name as the assessor sees
 * it), what one is called, and the change that links one, or null when it is linked already. The change is the one the
 * element's picker writes.
 */
type Linking = Readonly<{
  candidates: readonly { key: string; name: string }[];
  /** One candidate and several, in words: "MVHR unit", "MVHR units". */
  words: readonly [string, string];
  patch: (key: string) => Partial<Element> | null;
  label?: (name: string) => string;
}>;

function linking(element: Element, all: readonly Element[], fieldKey?: string): Linking | null {
  const extra = readRecord(element.extra_json);
  const named = (keys: readonly string[]) => keys.map((key) => ({ key, name: key }));
  switch (element.type) {
    case 'WetEmitter': return {
      candidates: named(heatingCircuits(all)), words: ['space heating system', 'space heating systems'],
      patch: (key) => (element.space_heat_system === key ? null : { space_heat_system: key } as Partial<Element>),
    };
    case 'MechanicalVentilationDuctwork':
    case 'MechanicalVentilationTerminal': return {
      candidates: named(mvhrUnits(all).map((unit) => unit.name)), words: ['MVHR unit', 'MVHR units'],
      patch: (key) => (element.parent_element === key ? null : { parent_element: key } as Partial<Element>),
    };
    case 'OnSiteGeneration': {
      // Only an array that shares an inverter: one with its own has other choices.
      const choice = inverterChoice(extra);
      if (!choice.startsWith(SHARED_PREFIX)) return null;
      return {
        candidates: named(sharedInverterOptions(element.name, all).map((option) => option.value.slice(SHARED_PREFIX.length))),
        words: ['PV array with its own inverter', 'PV arrays with their own inverter'],
        patch: (key) => (choice === `${SHARED_PREFIX}${key}` ? null : { extra_json: withInverterChoice(extra, `${SHARED_PREFIX}${key}`) } as Partial<Element>),
        label: (name) => `Use the inverter of '${name}'`,
      };
    }
    case 'BuildingElementAdjacentUnconditionedSpace_Simple': {
      // Only an element next to a zone: one next to an unheated space by its resistance names none.
      const zone = adjacentUnconditionedZone(element);
      if (zone === undefined) return null;
      return {
        candidates: named(unconditionedZoneNames(all)), words: ['unconditioned zone', 'unconditioned zones'],
        patch: (key) => (zone === key ? null : { extra_json: withUnconditionedZone(extra, key) } as Partial<Element>),
      };
    }
    case 'System': {
      // The heat sources a link may name (`onlyHeatSourceName` reads the same keys).
      const byId = Object.fromEntries(all.map((e) => [e.id, e]));
      const labels = collectHeatSourceWetNameLabelsFromProject(byId);
      const candidates = collectHeatSourceWetNamesFromProject(byId).map((key) => ({ key, name: labels[key] ?? key }));
      const words = ['heat source', 'heat sources'] as const;
      if (element.subcategory === 'SpaceHeatSystem' && spaceHeatSystemUsesHeatSourceWet(extra)) {
        return {
          candidates, words,
          // As the editor's Heat source picker sets it (`handleSpaceHeatSystemHeatSourceChange`).
          patch: (key) => {
            const next = updateSpaceHeatSystemHeatSourceNameInExtraJson(extra, element.name || 'Space heating', key);
            return JSON.stringify(next.SpaceHeatSystem) === JSON.stringify(extra.SpaceHeatSystem)
              ? null : { extra_json: { ...next, [SYSTEM_SOURCE_META_KEY]: 'custom' } } as Partial<Element>;
          },
        };
      }
      if (element.subcategory === 'HotWaterSource') {
        const types = heatSourceTypes(byId);
        return {
          candidates: candidates.filter(({ key }) => !hotWaterRefusal(extra, types[key])), words,
          patch: (key) => {
            const next = hotWaterLinkedExtraJson(extra, key, fieldKey);
            return next === extra ? null : { extra_json: next } as Partial<Element>;
          },
        };
      }
      return null;
    }
    default: return null;
  }
}

/**
 * The link an element names wrongly or not at all, to the one candidate the model has for it (UI conventions §2): a
 * wet emitter's space heating, an MVHR duct's or terminal's unit, a space heating's or hot water's heat source, a PV
 * array's shared inverter, or an unheated space's unconditioned zone. Null with no candidate or two or more, and when
 * the link already names the one. `fieldKey` is the field that asks: a tank has a link for each coil.
 */
export function onlyLink(element: Element, all: readonly Element[], fieldKey?: string): OnlyLink | null {
  const link = linking(element, all, fieldKey);
  const one = link?.candidates.length === 1 ? link.candidates[0]! : null;
  const patch = one && link!.patch(one.key);
  return one && patch ? { name: one.name, label: link!.label?.(one.name) ?? `Link '${one.name}'`, patch } : null;
}

/** Why a Link click found no one candidate: none, or several, with the fix. Null when the link is made already. */
export function noOnlyLink(element: Element, all: readonly Element[]): string | null {
  const link = linking(element, all);
  if (!link) return null;
  const [one, many] = link.words;
  if (link.candidates.length === 0) return `The model has no ${one}. Add one.`;
  if (link.candidates.length > 1) return `The model now has ${link.candidates.length} ${many}. Choose one.`;
  return null;
}
