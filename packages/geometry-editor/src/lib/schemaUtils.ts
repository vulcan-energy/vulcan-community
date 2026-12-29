// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getSchemaObjectForMode } from './schemaCache';
import {
  asSchemaNode,
  isSchemaNode,
  schemaType,
  type SchemaNode,
} from './schemaTypes';
import { resolveRefChain, resolveSchemaRef } from './schemaRefResolver';
import { getContextPathForElementType, isElementKindSchemaDef, ownSchemaDefs } from './fieldTooltipMap';

type SchemaSearchMatch = { param: SchemaNode; paramId: string; path: string[] };

function resolveNode(value: SchemaNode, root: SchemaNode): SchemaNode | null {
  return resolveRefChain(root, value);
}

export interface ParameterInfo {
  name: string;
  title?: string;
  description?: string;
  type: string | string[];
  units?: string | null;
  constraints?: {
    min?: number;
    max?: number;
    enum?: unknown[];
  };
  jsonPath: string;
  parentKeys: string[];
  param: SchemaNode; // The full schema object for this parameter
  variants?: string[]; // Which oneOf/anyOf variants this property applies to
}

/** The smallest and largest pipe diameter (mm) that the target's schema takes in an existing building, when it states them. */
export function existingBuildingPipeLimits(rootSchema: unknown, key: string): { minimum: number; maximum: number } | undefined {
  const defs = (rootSchema as { $defs?: Record<string, SchemaNode> } | null | undefined)?.$defs ?? {};
  const [, hemie] = Object.entries(defs).find(([name]) => name.startsWith('hemie__') && name.endsWith('__WaterPipework')) ?? [];
  const { minimum, maximum } = (hemie?.properties?.[key] ?? {}) as { minimum?: number; maximum?: number };
  return minimum === undefined || maximum === undefined ? undefined : { minimum, maximum };
}

/**
 * Extract units from description text (e.g., "(unit: m²)")
 */
function extractUnitsFromDescription(description: string): string | null {
  const unitMatch = description.match(/\(unit:\s*([^)]+)\)/i);
  return unitMatch?.[1]?.trim() || null;
}

/**
 * Extract constraints (min, max, enum) from a parameter schema
 */
function extractConstraints(param: SchemaNode): {
  min?: number;
  max?: number;
  enum?: unknown[];
} {
  const constraints: { min?: number; max?: number; enum?: unknown[] } = {};

  if (typeof param.minimum === 'number') constraints.min = param.minimum;
  if (typeof param.maximum === 'number') constraints.max = param.maximum;
  if (Array.isArray(param.enum)) constraints.enum = param.enum;

  return constraints;
}

/**
 * Resolve $ref but preserve local metadata (e.g., description/title/default) from the referencing node.
 *
 * This is important for tooltips because many schemas use `$ref` for type/enum,
 * while attaching the human description to the referencing property.
 */
function resolveRefPreservingLocal(param: SchemaNode, root: SchemaNode): SchemaNode {
  const ref = param.$ref;
  if (!ref || typeof ref !== 'string') return param;

  const resolved = resolveRefChain(root, param);
  if (!resolved) return param;

  // Merge: resolved base first, then overlay local fields (but drop $ref itself to avoid confusion)
  const local = { ...(param as Record<string, unknown>) };
  delete local.$ref;
  return { ...resolved, ...local };
}

/**
 * Recursively search for a parameter, by its exact key, in schema properties and $defs. A node is read whole: its own
 * `properties`, and every branch it composes (`$ref`, `oneOf`, `anyOf`, `allOf`, `if`/`then`/`else`, `items`,
 * `additionalProperties`), so a node that has both `properties` and a `oneOf` (the FHS `ColdWaterSource`) is searched
 * in both. `blocked` names the `$defs` the search does not enter: another element kind's, so a field never takes the
 * text of a field of the same name on another element (a ground floor's edge insulation Depth is not a window
 * shading's Depth).
 */
function searchInObject(
  obj: SchemaNode,
  paramId: string,
  root: SchemaNode,
  path: string[] = [],
  results: SchemaSearchMatch[] = [],
  visitedRefs: Set<string> = new Set(),
  blocked: (defName: string) => boolean = () => false,
): void {
  if (obj.$ref) {
    const defName = /^#\/\$defs\/([^/]+)$/.exec(obj.$ref)?.[1];
    // Guard the active ref chain only: a repeated $ref along the current chain is a
    // cycle and must terminate, but the same $def reached again via a sibling path
    // is legitimate, so the ref is removed once its subtree has been searched.
    const resolved = (defName && blocked(defName)) || visitedRefs.has(obj.$ref) ? null : resolveSchemaRef(root, obj.$ref);
    if (resolved) {
      visitedRefs.add(obj.$ref);
      searchInObject(resolved, paramId, root, path, results, visitedRefs, blocked);
      visitedRefs.delete(obj.$ref);
    }
  }

  // Each option of a oneOf/anyOf.
  for (const options of [obj.oneOf, obj.anyOf]) {
    for (const option of Array.isArray(options) ? options : []) {
      searchInObject(option, paramId, root, path, results, visitedRefs, blocked);
    }
  }

  // Conditional / composed schemas, used heavily by the FHS fabric defs.
  if (Array.isArray(obj.allOf)) {
    for (let i = 0; i < obj.allOf.length; i++) {
      searchInObject(obj.allOf[i], paramId, root, [...path, 'allOf', String(i)], results, visitedRefs, blocked);
    }
  }
  if (obj.if) {
    searchInObject(obj.if, paramId, root, [...path, 'if'], results, visitedRefs, blocked);
  }
  if (obj.then) {
    searchInObject(obj.then, paramId, root, [...path, 'then'], results, visitedRefs, blocked);
  }
  if (obj.else) {
    searchInObject(obj.else, paramId, root, [...path, 'else'], results, visitedRefs, blocked);
  }

  // Search in properties
  if (obj.properties && typeof obj.properties === 'object') {
    for (const [key, value] of Object.entries(obj.properties)) {
      const newPath = [...path, key];
      const fullPath = newPath.join('.');

      // Exact match
      if (key === paramId || fullPath === paramId) {
        const param = value;
        // Resolve $ref but preserve local metadata (description/title/etc.)
        const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;
        if (resolvedParam) {
          results.push({ param: resolvedParam, paramId: key, path: newPath });
        }
      }

      // Recursively search nested properties
      if (value && typeof value === 'object') {
        searchInObject(value, paramId, root, newPath, results, visitedRefs, blocked);
      }
    }
  }

  // Search in items (for arrays)
  if (obj.items) {
    searchInObject(obj.items, paramId, root, path, results, visitedRefs, blocked);
  }

  // Search in additionalProperties
  if (isSchemaNode(obj.additionalProperties)) {
    searchInObject(obj.additionalProperties, paramId, root, path, results, visitedRefs, blocked);
  }
}

function elementTypeHasNoDefinition(root: SchemaNode, elementType: string): boolean {
  const defs = root.$defs ?? {};
  return !(elementType in defs) && !(`${elementType}FHS` in defs) && getContextPathForElementType(elementType) === undefined;
}

/**
 * Find a parameter in the schema by its exact key (or dot-separated path).
 * @param paramId - The parameter ID to search for
 * @param contextPath - Optional path to limit search scope (e.g., ['$defs', 'BuildingElement'])
 * @param elementType - The element kind whose field this is: the search reads only that kind's own definitions, or,
 *   for a kind with none (Global Settings), the schema's top-level inputs.
 */
// One answer per schema root and query: field labels and tooltips ask for the same
// parameters on every render, and the fallback searches walk the whole schema.
const parameterInfoByRoot = new WeakMap<SchemaNode, Map<string, ParameterInfo | null>>();

export function findParameterInSchema(
  paramId: string,
  contextPath?: string[],
  elementType?: string,
  useFHSSchema = false,
): ParameterInfo | null {
  const root = asSchemaNode(getSchemaObjectForMode(useFHSSchema));
  if (!root) return null;
  let cache = parameterInfoByRoot.get(root);
  if (!cache) parameterInfoByRoot.set(root, (cache = new Map()));
  const key = JSON.stringify([paramId, contextPath ?? null, elementType ?? null]);
  if (!cache.has(key)) cache.set(key, findParameterInRoot(root, paramId, contextPath, elementType));
  return cache.get(key)!;
}

function findParameterInRoot(
  root: SchemaNode,
  paramId: string,
  contextPath?: string[],
  elementType?: string,
): ParameterInfo | null {

  const results: SchemaSearchMatch[] = [];
  // An element kind's field is searched for in its own definitions only (its name, its FHS name, its context).
  const ownDefs = new Set([...(elementType ? ownSchemaDefs(elementType) : []), contextPath?.[contextPath.length - 1]]);
  const blocked = (defName: string) => elementType !== undefined && !ownDefs.has(defName)
    && !(elementType === 'BuildingElementGround' && defName.startsWith('BuildingElementGround')) && isElementKindSchemaDef(defName);

  // SIMPLE DIRECT LOOKUP: If we have elementType, directly look it up in $defs
  // This is much simpler and more reliable than navigating through contextPath
  // Works for both core schema (BuildingElementOpaque) and FHS schema (BuildingElementOpaqueFHS)
  if (elementType) {
  // Try FHS variant first when an FHS-flavoured definition exists.
    const fhsVariant = elementType + 'FHS';
    let elementTypeDef: SchemaNode | null = null;
    let actualElementTypeName = elementType;

    // Special case: WindowShading maps to WindowShadingObject in schema
    if (elementType === 'WindowShading') {
      actualElementTypeName = 'WindowShadingObject';
    }
    // Special case: Lighting maps to ZoneLighting in schema
    if (elementType === 'Lighting') {
      actualElementTypeName = 'ZoneLighting';
    }

    if (root.$defs?.[fhsVariant]) {
      elementTypeDef = root.$defs[fhsVariant];
      actualElementTypeName = fhsVariant;
    } else if (root.$defs?.[actualElementTypeName]) {
      elementTypeDef = root.$defs[actualElementTypeName];
    } else if (root.$defs?.[elementType]) {
      // Fall back to base name (for core schema)
      elementTypeDef = root.$defs[elementType];
      actualElementTypeName = elementType;
    }

    if (elementTypeDef) {
      // Resolve $ref if needed
      const resolvedDef = resolveNode(elementTypeDef, root);

      // Handle oneOf structures (like WindowShadingObject)
      if (resolvedDef && resolvedDef.oneOf && Array.isArray(resolvedDef.oneOf)) {
        for (const option of resolvedDef.oneOf) {
          const resolvedOption = resolveNode(option, root);
          if (resolvedOption && resolvedOption.properties && resolvedOption.properties[paramId]) {
            const param = resolvedOption.properties[paramId];
            const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;
            if (resolvedParam) {
              // Only add once per paramId to avoid duplicates from multiple oneOf options
              const pathStr = ['$defs', actualElementTypeName, paramId].join('.');
              if (!results.some(r => r.paramId === paramId && r.path.join('.') === pathStr)) {
                results.push({ param: resolvedParam, paramId, path: ['$defs', actualElementTypeName, paramId] });
              }
            }
          }
        }
      }

      // Handle normal properties structure
      if (resolvedDef && resolvedDef.properties && resolvedDef.properties[paramId]) {
        // Direct property lookup - this is the simplest and most reliable approach
        const param = resolvedDef.properties[paramId];
        const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;

        if (resolvedParam) {
          // Build path: ['$defs', actualElementTypeName, paramId]
          const elementTypePath = ['$defs', actualElementTypeName, paramId];
          results.push({ param: resolvedParam, paramId, path: elementTypePath });
          // Found it! Skip all the complex contextPath navigation
        }
      }

      // FHS fabric schemas often hide properties inside allOf/if/then branches.
      // Search within the resolved element definition as a fallback before giving up.
      if (results.length === 0 && resolvedDef) {
        searchInObject(resolvedDef, paramId, root, ['$defs', actualElementTypeName], results, new Set(), blocked);
      }

      // Special case: Lighting - count and power are in ZoneLightingBulbs (nested under bulbs.additionalProperties)
      if (elementType === 'Lighting' && (paramId === 'count' || paramId === 'power')) {
        const bulbsDef = root.$defs?.['ZoneLightingBulbs'];
        if (bulbsDef) {
          const resolvedBulbsDef = resolveNode(bulbsDef, root);
          if (resolvedBulbsDef && resolvedBulbsDef.properties && resolvedBulbsDef.properties[paramId]) {
            const param = resolvedBulbsDef.properties[paramId];
            const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;
            if (resolvedParam) {
              results.push({ param: resolvedParam, paramId, path: ['$defs', 'ZoneLightingBulbs', paramId] });
            }
          }
        }
      }

      // Special case: WindowShading in FHS schema - height and transparency are in WindowShadingObstacle
      // (In core schema, they're in WindowShadingObject.oneOf, but FHS schema splits them)
      if (elementType === 'WindowShading' && (paramId === 'height' || paramId === 'transparency')) {
        const obstacleDef = root.$defs?.['WindowShadingObstacle'];
        if (obstacleDef) {
          const resolvedObstacleDef = resolveNode(obstacleDef, root);
          if (resolvedObstacleDef && resolvedObstacleDef.properties && resolvedObstacleDef.properties[paramId]) {
            const param = resolvedObstacleDef.properties[paramId];
            const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;
            if (resolvedParam) {
              results.push({ param: resolvedParam, paramId, path: ['$defs', 'WindowShadingObstacle', paramId] });
            }
          }
        }
      }

    }

    // Special case: BuildingElementGround has conditional variants that live in separate $defs
    // (e.g. depth_basement_floor is only present under the Heated/Unheated basement variants),
    // but ElementCreator tooltips pass elementType='BuildingElementGround' with contextPath ['$defs','BuildingElement'].
    //
    // BuildingElementGround may not exist as a direct $defs entry, so we do this scan even when
    // `elementTypeDef` is missing.
    if (results.length === 0 && elementType === 'BuildingElementGround' && root.$defs && typeof root.$defs === 'object') {
      for (const defName of Object.keys(root.$defs)) {
        if (!defName.startsWith('BuildingElementGround')) continue;
        const def = root.$defs[defName];
        if (!def) continue;

        const resolvedVariant = resolveNode(def, root);

        if (resolvedVariant && resolvedVariant.properties && resolvedVariant.properties[paramId]) {
          const param = resolvedVariant.properties[paramId];
          const resolvedParam = param.$ref ? resolveRefPreservingLocal(param, root) : param;
          if (resolvedParam) {
            results.push({ param: resolvedParam, paramId, path: ['$defs', defName, paramId] });
          }
        }
      }
    }

    // If we found results via direct lookup, skip contextPath search entirely
    if (results.length > 0) {
      // We have a direct match, proceed to filtering and return
    } else if (contextPath && contextPath.length > 0) {
      // No direct match, fall back to contextPath search
    } else {
      // No elementType match and no contextPath, will do broad search below
    }
  }

  // If contextPath is provided and we haven't found results yet, search within that context
  if (results.length === 0 && contextPath && contextPath.length > 0) {
    let contextNode: SchemaNode | null = root;

    // Navigate to context
    for (const segment of contextPath) {
      if (contextNode) {
        contextNode = resolveNode(contextNode, root);
        if (!contextNode) break;

        // Handle special segments: '$defs' and 'properties' refer to the schema root
        if (segment === '$defs' && root.$defs) {
          contextNode = root.$defs as SchemaNode;
        } else if (segment === 'properties' && root.properties) {
          contextNode = root.properties as SchemaNode;
        } else if (contextNode.properties && contextNode.properties[segment]) {
          contextNode = contextNode.properties[segment];
        } else if (contextNode.$defs && contextNode.$defs[segment]) {
          contextNode = contextNode.$defs[segment];
        } else {
          // Direct property access (e.g., when already in $defs, access BuildingElement directly)
          contextNode = asSchemaNode(contextNode[segment]);
          if (!contextNode) break;
        }
      }
    }

    if (contextNode) {
      // Resolve $ref if needed
      contextNode = resolveNode(contextNode, root);

      // The search reads the node whole: its own properties, its oneOf options and its additionalProperties.
      if (contextNode) searchInObject(contextNode, paramId, root, contextPath, results, new Set(), blocked);
    }
  }

  // If no context or no results in context, search broadly
  // BUT: If contextPath was provided, we should have found results in that context
  // Only fall back to broad search if no contextPath was provided
  // This prevents finding wrong results (like PV pitch) when we have a valid context
  // A kind with no definition of its own (Global Settings, System) takes only a top-level input of that key: a
  // deeper one of the same name belongs to another object.
  const ownRootInput = elementType !== undefined && elementTypeHasNoDefinition(root, elementType) ? root.properties?.[paramId] : undefined;
  if (results.length === 0 && ownRootInput) {
    results.push({ param: ownRootInput.$ref ? resolveRefPreservingLocal(ownRootInput, root) : ownRootInput, paramId, path: [paramId] });
  } else if (results.length === 0 && elementType === undefined && (!contextPath || contextPath.length === 0)) {
    // Search in root properties
    if (root.properties) {
      searchInObject(root.properties, paramId, root, [], results);
    }

    // Search in $defs
    if (root.$defs) {
      searchInObject(root.$defs, paramId, root, [], results);
    }

    // If still no results, try searching the entire schema
    if (results.length === 0) {
      searchInObject(root, paramId, root, [], results);
    }
  }

  // Prefer exact matches, then shortest path matches
  if (results.length === 0) return null;

  // If contextPath was provided, filter to only results within that context
  let filteredResults = results;
  if (contextPath && contextPath.length > 0) {
    // If we have elementType and contextPath points to BuildingElement,
    // prioritize results from the elementType definition (direct lookup results)
    if (elementType && contextPath.length >= 2 && contextPath[contextPath.length - 1] === 'BuildingElement') {
      // Check if any result is from the elementType definition in $defs
      // These are results from our direct lookup above
      const elementTypeResults = results.filter(result => {
        // Result path should be like ['$defs', elementType, paramId] or ['$defs', elementType + 'FHS', paramId]
        if (result.path.length >= 2 && result.path[0] === '$defs') {
          const defName = result.path[1];
          // Check if this is the elementType or a variant (like BuildingElementOpaqueFHS)
          return defName === elementType || defName === elementType + 'FHS' || defName.startsWith(elementType);
        }
        return false;
      });

      // If we found elementType results from direct lookup, use those (highest priority)
      if (elementTypeResults.length > 0) {
        filteredResults = elementTypeResults;
      } else {
        // No direct lookup results, check context path matches
        const contextPrefix = contextPath.join('.');
        const contextResults = results.filter(result => {
          const resultPrefix = result.path.slice(0, contextPath.length).join('.');
          return resultPrefix === contextPrefix;
        });
        if (contextResults.length > 0) {
          filteredResults = contextResults;
        }
      }
    } else {
      // No elementType, just filter by contextPath
      // BUT: If we have elementType and found results via direct lookup (oneOf),
      // those results should be preserved even if contextPath filtering would remove them
      // This handles cases like WindowShading where oneOf results have path ['$defs', 'WindowShadingObject', paramId]
      // and contextPath is ['$defs', 'WindowShadingObject']
      if (elementType && results.length > 0) {
        // Check if any results are from direct elementType lookup (these should be preserved)
        const directLookupResults = results.filter(result => {
          if (result.path.length >= 2 && result.path[0] === '$defs') {
            const defName = result.path[1];
            // For WindowShading, actualElementTypeName would be 'WindowShadingObject'
            // For Lighting, actualElementTypeName would be 'ZoneLighting'
            let expectedDefName = elementType;
            if (elementType === 'WindowShading') {
              expectedDefName = 'WindowShadingObject';
            } else if (elementType === 'Lighting') {
              expectedDefName = 'ZoneLighting';
            }
            return defName === expectedDefName || defName === elementType;
          }
          return false;
        });

        if (directLookupResults.length > 0) {
          // Use direct lookup results (from oneOf or direct properties)
          filteredResults = directLookupResults;
        } else {
          // No direct lookup results, filter by contextPath
      const contextPrefix = contextPath.join('.');
      const contextResults = results.filter(result => {
        const resultPrefix = result.path.slice(0, contextPath.length).join('.');
        return resultPrefix === contextPrefix;
      });
      if (contextResults.length > 0) {
        filteredResults = contextResults;
          }
        }
      } else {
        // No elementType, just filter by contextPath
        const contextPrefix = contextPath.join('.');
        const contextResults = results.filter(result => {
          const resultPrefix = result.path.slice(0, contextPath.length).join('.');
          return resultPrefix === contextPrefix;
        });
        if (contextResults.length > 0) {
          filteredResults = contextResults;
        }
      }
    }
  }

  // If elementType is provided and we're searching within BuildingElement oneOf,
  // prefer results from the specific element type definition
  if (elementType && contextPath && contextPath.length >= 2 && contextPath[contextPath.length - 1] === 'BuildingElement') {
    // Prefer results that are from the specific element type definition in $defs
    // Results should have paths like ['$defs', elementType, 'properties', paramId] or similar
    const preferredResults = filteredResults.filter(result => {
      // Check if the path includes the elementType
      // Path could be: ['$defs', elementType, 'properties', paramId]
      // Or: ['$defs', 'BuildingElement', 'oneOf', index, 'properties', paramId] where the option resolves to elementType
      const pathStr = result.path.join('.');

      // Direct match: path includes $defs.elementType
      if (pathStr.includes(`$defs.${elementType}`) || pathStr.includes(`$defs/${elementType}`)) {
        return true;
      }

      // Check if this result is from a oneOf option that resolves to the elementType
      // We need to verify the param exists in the elementType definition
      if (root.$defs?.[elementType]) {
        const elementDef = resolveNode(root.$defs[elementType], root);
        if (elementDef && elementDef.properties && elementDef.properties[paramId]) {
          // The param exists in the elementType definition, so this result is valid
          // But we need to check if the result path actually points to this definition
          // For now, if the path starts with $defs and the param exists in elementType, prefer it
          if (result.path[0] === '$defs') {
            return true;
          }
        }
      }

      return false;
    });

    if (preferredResults.length > 0) {
      filteredResults = preferredResults;
    }
  }

  // Sort: exact name match first, then by path length
  filteredResults.sort((a, b) => {
    const aExact = a.paramId === paramId || a.path.join('.') === paramId;
    const bExact = b.paramId === paramId || b.path.join('.') === paramId;
    if (aExact && !bExact) return -1;
    if (!aExact && bExact) return 1;

    return a.path.length - b.path.length;
  });

  const bestMatch = filteredResults[0];
  const param = bestMatch.param;
  const jsonPath = `#/${bestMatch.path.join('/')}`;
  const description = param.description || '';
  const units = extractUnitsFromDescription(description);
  const constraints = extractConstraints(param);

  // Determine type
  const type = schemaType(param.type);

  return {
    name: bestMatch.paramId,
    title: param.title || bestMatch.paramId,
    description,
    type,
    units: units || undefined,
    constraints: Object.keys(constraints).length > 0 ? constraints : undefined,
    jsonPath,
    parentKeys: bestMatch.path.slice(0, -1),
    param,
  };
}
