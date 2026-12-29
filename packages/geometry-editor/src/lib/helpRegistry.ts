// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What help shows beyond a field's text: its guide link and its diagram. A field's text stays in
// `TOOLTIP_OVERRIDES` (`schemaDescriptionOverrides.ts`) and the target schema; a panel's text is here, as no other
// place holds it. Each guide link is a literal `/docs/<guide>#<heading>` path, so the app's docs-link check
// checks it against the website's headings in the gate.

import type { GuidePath } from '../../../geometry-editor-host/src/editorServicePorts';
import type { ResolvedFieldPresentation } from './fieldPresentation';

/**
 * A topic diagram with this field's part marked: `part` is the `<Kind>:<key>` its `data-help` and `data-option` tags
 * name; `option`, the choice a choice field holds now. The host holds the diagrams (`GuideDiagramPort`); without one,
 * help shows none.
 */
export interface HelpDiagram { id: string; part: string; option?: string }

/**
 * A field's links: keyed by its `TOOLTIP_OVERRIDES` key, by `<Kind>:<key>` (the element kind and the field), or
 * `<Kind>:*` for every field of a part kind. A field takes each that applies; the closer key wins.
 */
export interface FieldHelpLinks { guide?: GuidePath; diagram?: HelpDiagram }

/** A panel's help, opened from its title. `lead` is the first sentence, shown in bold. */
export interface PanelHelp { lead: string; text: string; guide: GuidePath; diagram?: HelpDiagram }

const diagram = (id: string, ...parts: string[]): Record<string, FieldHelpLinks> =>
  Object.fromEntries(parts.map((part) => [part, { diagram: { id, part } }]));

export const FIELD_HELP: Readonly<Record<string, FieldHelpLinks>> = {
  // A blank floor area: which system heats what (method note `epc-service-areas`).
  heated_floor_area: { guide: '/docs/hem-epc-assumptions#heating-and-hot-water-existing-building' },
  'Bay:*': { guide: '/docs/build-geometry-section-guide#set-up-a-bay-window-or-conservatory' },
  'Conservatory:*': { guide: '/docs/build-geometry-section-guide#set-up-a-bay-window-or-conservatory' },
  'Dormer:*': { guide: '/docs/hem-epc-guide#dormers' },
  'Global:_vulcan_ui_distant_shading_band': { guide: '/docs/hem-epc-guide#distant-shading' },
  'Global:_vulcan_ui_distant_shading_roof': { guide: '/docs/hem-epc-guide#distant-shading' },
  // Each field with help text that a guide diagram tags (`data-help`, `data-option`); the web app's diagram check holds the two equal.
  ...diagram('orientation-and-pitch', 'BuildingElementOpaque:orientation360', 'BuildingElementOpaque:pitch'),
  ...diagram('storey-heights', 'Global:Ventilation_ventilation_zone_base_height', 'Global:AirPermeability_ventilation_zone_height'),
  ...diagram('party-wall-types', 'BuildingElementPartyWall:party_wall_cavity_type', 'BuildingElementPartyWall:u_value',
    'BuildingElementPartyWall:thermal_resistance_construction', 'BuildingElementPartyWall:party_wall_lining_type'),
  ...diagram('window-areas', 'BuildingElementTransparent:width', 'BuildingElementTransparent:height', 'BuildingElementTransparent:free_area_height',
    'BuildingElementTransparent:base_height', 'BuildingElementTransparent:mid_height', 'BuildingElementTransparent:frame_area_fraction',
    'BuildingElementTransparent:_vulcan_ui_opening_part'),
  ...diagram('window-opening-types', 'BuildingElementTransparent:window_sections'),
  // A conservatory's glazing takes three of the same types, so its help marks them on the same drawing.
  'Conservatory:glazingOpens': { diagram: { id: 'window-opening-types', part: 'BuildingElementTransparent:window_sections' } },
  ...diagram('window-shading', 'WindowShading:depth', 'WindowShading:distance', 'WindowShading:height', 'WindowShading:shading_type'),
  ...diagram('distant-shading', 'ContextShading:height', 'ContextShading:distance', 'ContextShading:parent_element',
    'ContextShading:start_angle', 'ContextShading:end_angle', 'ContextShading:shading_type'),
  ...diagram('ground-floor-types', 'BuildingElementGround:thickness_walls', 'BuildingElementGround:edge_insulation',
    'BuildingElementGround:height_upper_surface', 'BuildingElementGround:depth_basement_floor', 'BuildingElementGround:height_basement_walls',
    'BuildingElementGround:perimeter', 'BuildingElementGround:total_area', 'BuildingElementGround:floor_type'),
  ...diagram('room-in-roof', 'Roof:roomWalls', 'Roof:roomWidth', 'Roof:kneeWallHeight', 'Roof:maxCeilingHeight', 'Roof:ceilingWidth',
    'Roof:fullWidth', 'Roof:length', 'Roof:roomPitch', 'Roof:gables'),
  ...diagram('thermal-bridge-junctions', 'ThermalBridgeLinear:length', 'ThermalBridgeLinear:linear_thermal_transmittance',
    'ThermalBridgeLinear:junction_type'),
};

/** A bay's or a conservatory's guide on an existing building, which HEM:EPC takes in simple shapes only. */
export const EXISTING_PART_GUIDE: GuidePath = '/docs/hem-epc-guide#bay-windows-and-conservatories';

/** The panels whose title opens help. */
export const PANEL_HELP = {
  'element-editor': {
    lead: 'Change the selected element.',
    text: 'Set its name and floor at the top. Choose a preset, a type and a shape on the second row. Enter its values below.',
    guide: '/docs/build-geometry-section-guide#edit-one-element',
  },
  'zone-editor': {
    lead: 'Change the selected zone.',
    text: 'Enter its floor area and height. Vulcan finds its volume from them.',
    guide: '/docs/build-geometry-section-guide#set-up-the-zone-and-label-rooms',
  },
  'multi-select': {
    lead: 'Change all the selected elements at once.',
    text: 'Each field shows the value that they share, or how many values they have. A value that you enter goes to each element that takes it.',
    guide: '/docs/build-geometry-section-guide#edit-several-elements-at-once',
  },
  dormer: {
    lead: 'Change the selected dormer.',
    text: 'Set its size, its roof and its windows. Vulcan draws the walls, roof and windows of the dormer from them.',
    guide: '/docs/build-geometry-section-guide#add-a-dormer',
  },
  'roof-part': {
    lead: 'Change the selected roof.',
    text: 'Set its shape, pitch and use. Each change fits the roof again.',
    guide: '/docs/build-geometry-section-guide#fit-a-roof',
  },
  'bay-part': {
    lead: 'Change the selected bay window.',
    text: 'Enter its sizes and choices. Vulcan draws its elements from them.',
    guide: '/docs/build-geometry-section-guide#set-up-a-bay-window-or-conservatory',
  },
  'conservatory-part': {
    lead: 'Change the selected conservatory.',
    text: 'Enter its sizes and choices. Vulcan draws its elements from them.',
    guide: '/docs/build-geometry-section-guide#set-up-a-bay-window-or-conservatory',
  },
  file: {
    lead: 'Name and save the model.',
    text: 'Type a name, then choose Save. When the model has errors, choose the error chip to go to each one.',
    guide: '/docs/build-geometry-section-guide#save-the-model',
  },
  draw: {
    lead: 'Draw new elements.',
    text: 'Choose an element type, then draw the element on the plan.',
    guide: '/docs/build-geometry-section-guide#draw-elements',
  },
  zones: {
    lead: 'The zones of the model.',
    text: 'Each zone shows its floor area and how many elements it has. Choose a zone to edit it.',
    guide: '/docs/build-geometry-section-guide#set-up-the-zone-and-label-rooms',
  },
  elements: {
    lead: 'The elements of the model.',
    text: 'Search by name or type, and choose an element to edit it. A badge shows an element that has issues.',
    guide: '/docs/build-geometry-section-guide#find-elements-and-fix-validation-issues',
  },
  overlay: {
    lead: 'Show a floor plan under the drawing.',
    text: 'Select an image or PDF file, then calibrate it. Draw over it, or let Vulcan draw the walls, windows and doors of a floor from it.',
    guide: '/docs/build-geometry-section-guide#trace-a-floor-plan',
  },
  compass: {
    lead: 'Set where north is.',
    text: 'Turn the arrow, or type the angle from the top of the plan to north, clockwise. The orientation of each element follows it.',
    guide: '/docs/build-geometry-section-guide#set-the-orientation',
  },
  'space-labeller': {
    lead: 'Label the rooms of the zone.',
    text: 'Vulcan finds the room footprints from the walls. Give each room its type. The living room area comes from these labels.',
    guide: '/docs/build-geometry-section-guide#label-the-rooms-in-space-labeller',
  },
  'thermal-bridge-junction': {
    lead: 'Calculate the ψ value of this junction.',
    text: 'Compare the drawing with your construction detail, then choose Solve. The website guide lists the steps, and the mouse and keyboard controls.',
    guide: '/docs/thermal-bridges-guide#calculate-the-value-of-one-junction',
  },
} as const satisfies Record<string, PanelHelp>;

export type PanelHelpId = keyof typeof PANEL_HELP;

/**
 * A field's links: its kind's, then its tooltip key's, then its own (`<Kind>:<key>`), the closer one winning. `value`
 * is the field's value now: a choice field's diagram marks that option.
 */
export function fieldHelpLinks(presentation: Pick<ResolvedFieldPresentation, 'overrideMetadata' | 'context'>, value?: unknown): FieldHelpLinks | undefined {
  const key = presentation.overrideMetadata?.key;
  const kind = presentation.context.elementType;
  const found = [kind ? FIELD_HELP[`${kind}:*`] : undefined, key ? FIELD_HELP[key] : undefined,
    kind ? FIELD_HELP[`${kind}:${presentation.context.propertyKey}`] : undefined].filter((links) => links !== undefined);
  if (!found.length) return undefined;
  const links: FieldHelpLinks = Object.assign({}, ...found);
  return links.diagram && typeof value === 'string' && value !== '' ? { ...links, diagram: { ...links.diagram, option: value } } : links;
}
