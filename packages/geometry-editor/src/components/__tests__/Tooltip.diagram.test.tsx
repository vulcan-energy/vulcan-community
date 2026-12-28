// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider, type GuideDiagramPort } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { Tooltip } from '../Tooltip';
import type { HelpDiagram } from '../../lib/helpRegistry';
import { markDiagramPart } from '../../lib/helpDiagram';

afterEach(cleanup);

// A stand-in diagram with the tags a host's diagram carries: a part per field, a drawn choice per option.
const SVG = `<svg viewBox="0 0 100 40">
  <text id="t-title">Title</text>
  <g data-help="Kind:width"><line id="t-width" x1="0" y1="0" x2="10" y2="0"/><text id="t-width-label" data-label="Width">Width</text></g>
  <g data-help="Kind:height Kind:depth"><line id="t-height"/></g>
  <g data-option="Kind:type=top"><rect id="t-top"/></g>
  <g data-option="Kind:type=bottom"><rect id="t-bottom"/></g>
</svg>`;

function open(diagram: HelpDiagram | undefined, port: GuideDiagramPort) {
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
      guideDiagram={port}>
      <Tooltip tier="field" label="Width" text="The width." diagram={diagram} />
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Help: Width' }));
  return screen.getByRole('dialog');
}

const faded = (id: string) => !!document.getElementById(id)?.closest('.help-diagram__faded');

describe('a diagram in field help', () => {
  it("shows the host's diagram with the field's part kept and the rest faded", () => {
    const tip = open({ id: 'sizes', part: 'Kind:width' }, (id) => (id === 'sizes' ? SVG : null));
    expect(tip.querySelector('.help-tip__diagram svg')).not.toBeNull();
    expect(faded('t-width')).toBe(false);
    expect(faded('t-width-label')).toBe(false);
    for (const id of ['t-height', 't-top', 't-bottom']) expect(faded(id), id).toBe(true);
    // A label never fades: faded, it would fall below 4.5:1 contrast.
    expect(faded('t-title')).toBe(false);
  });

  it('keeps a part named among several fields', () => {
    open({ id: 'sizes', part: 'Kind:depth' }, () => SVG);
    expect(faded('t-height')).toBe(false);
    expect(faded('t-width')).toBe(true);
  });

  it("keeps a choice field's chosen option and fades the other options", () => {
    open({ id: 'sizes', part: 'Kind:type', option: 'bottom' }, () => SVG);
    expect(faded('t-bottom')).toBe(false);
    expect(faded('t-top')).toBe(true);
    expect(faded('t-width')).toBe(true);
  });

  it('says when no choice is made, or the choice is not drawn, and fades nothing', () => {
    let tip = open({ id: 'sizes', part: 'Kind:type' }, () => SVG);
    expect(tip.querySelector('.help-tip__diagram-note')?.textContent).toBe('Choose a value to see it on the diagram.');
    for (const id of ['t-width', 't-top', 't-bottom']) expect(faded(id), id).toBe(false);
    cleanup();
    tip = open({ id: 'sizes', part: 'Kind:type', option: 'middle' }, () => SVG);
    expect(tip.querySelector('.help-tip__diagram-note')?.textContent).toBe('The diagram does not show the value you chose.');
    for (const id of ['t-width', 't-top', 't-bottom']) expect(faded(id), id).toBe(false);
    cleanup();
    tip = open({ id: 'sizes', part: 'Kind:type', option: 'bottom' }, () => SVG);
    expect(tip.querySelector('.help-tip__diagram-note')).toBeNull();
  });

  it('marks a diagram again from clean when the part changes', () => {
    const svg = new DOMParser().parseFromString(SVG, 'image/svg+xml').documentElement;
    markDiagramPart(svg, 'Kind:width');
    markDiagramPart(svg, 'Kind:depth');
    expect(svg.querySelector('#t-height')?.closest('.help-diagram__faded')).toBeNull();
    expect(svg.querySelector('#t-width')?.closest('.help-diagram__faded')).not.toBeNull();
  });

  it('shows the whole diagram, unfaded, when it has no such part', () => {
    const tip = open({ id: 'sizes', part: 'Kind:colour' }, () => SVG);
    expect(tip.querySelector('.help-diagram__faded')).toBeNull();
  });

  it('fails loudly when the host gives something that is not an SVG', () => {
    expect(() => open({ id: 'sizes', part: 'Kind:width' }, () => '<html>')).toThrow('Help diagram sizes is not an SVG');
  });

  it('asks the host for the field help cut to the part, or its chosen option', () => {
    const asked: Array<string | undefined> = [];
    open({ id: 'sizes', part: 'Kind:type', option: 'bottom' }, (id, part) => { asked.push(part); return SVG; });
    expect(asked.at(-1)).toBe('Kind:type=bottom');
  });

  it('shows no diagram when the host has none, or the field names none', () => {
    expect(open({ id: 'sizes', part: 'Kind:width' }, null).querySelector('.help-tip__diagram')).toBeNull();
    cleanup();
    expect(open({ id: 'sizes', part: 'Kind:width' }, () => null).querySelector('.help-tip__diagram')).toBeNull();
    cleanup();
    expect(open(undefined, () => SVG).querySelector('.help-tip__diagram')).toBeNull();
  });
});
