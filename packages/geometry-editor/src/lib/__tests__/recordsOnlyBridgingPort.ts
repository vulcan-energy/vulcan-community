// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';

/**
 * The default HEM:FHS target (Rust a9) as a schema port: its pinned schema has the zones' `ThermalBridging` as records
 * only (`schemaPath`: community's `data/schemas/input_fhs.schema.json`), so it asks for each thermal bridge and a zone with simplified thermal bridging is a fault.
 */
export const recordsOnlyBridgingPort = (schemaPath: string): GeometrySchemaPort => {
  const a9 = JSON.parse(readFileSync(schemaPath, 'utf8'));
  a9.properties.Zone.additionalProperties.properties.ThermalBridging.type = 'object';
  return { ...canonicalGeometrySchemaPort, availability: 'available', targetSchemaMode: () => 'fhs', getRootSchema: () => a9 };
};
