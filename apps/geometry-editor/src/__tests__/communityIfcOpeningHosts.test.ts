// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const parserPath = resolve(import.meta.dirname, '../assets/ifc/ifc_parser.py');

// Builds a small IFC (four external walls with Revit-style names, an internal wall), fills
// windows and doors into both, converts it, and checks that each opening's host names the wall
// row it sits in. A door that states no IsExternal is external only in an external wall.
const openingHostsContract = String.raw`
import contextlib, csv, io, runpy, sys
import ifcopenshell.api as api
import numpy as np

run = api.run
m = run('project.create_file', version='IFC4')
project = run('root.create_entity', m, ifc_class='IfcProject', name='P')
run('unit.assign_unit', m)
model = run('context.add_context', m, context_type='Model')
body = run('context.add_context', m, context_type='Model', context_identifier='Body',
           target_view='MODEL_VIEW', parent=model)
site = run('root.create_entity', m, ifc_class='IfcSite')
building = run('root.create_entity', m, ifc_class='IfcBuilding')
storey = run('root.create_entity', m, ifc_class='IfcBuildingStorey', name='Ground')
storey.Elevation = 0.0
run('aggregate.assign_object', m, relating_object=project, products=[site])
run('aggregate.assign_object', m, relating_object=site, products=[building])
run('aggregate.assign_object', m, relating_object=building, products=[storey])

def place(element, x, y, z, rotation):
    c, s = np.cos(rotation), np.sin(rotation)
    matrix = np.array([[c, -s, 0, x], [s, c, 0, y], [0, 0, 1, z], [0, 0, 0, 1]], dtype=float)
    run('geometry.edit_object_placement', m, product=element, matrix=matrix)

def solid(element, length, height):
    rep = run('geometry.add_wall_representation', m, context=body, length=length,
              height=height, thickness=0.3)
    run('geometry.assign_representation', m, product=element, representation=rep)

def pset(element, name, properties):
    run('pset.edit_pset', m, pset=run('pset.add_pset', m, product=element, name=name),
        properties=properties)

def wall(name, x, y, rotation, length, external):
    w = run('root.create_entity', m, ifc_class='IfcWall', name=name)
    run('spatial.assign_container', m, relating_structure=storey, products=[w])
    place(w, x, y, 0.0, rotation)
    solid(w, length, 2.5)
    pset(w, 'Pset_WallCommon', {'IsExternal': external})
    return w

def fill(ifc_class, name, host, x, y, z, rotation, width, height, external=None):
    opening = run('root.create_entity', m, ifc_class='IfcOpeningElement')
    place(opening, x, y, z, rotation)
    solid(opening, width, height)
    run('feature.add_feature', m, feature=opening, element=host)
    element = run('root.create_entity', m, ifc_class=ifc_class, name=name)
    run('spatial.assign_container', m, relating_structure=storey, products=[element])
    place(element, x, y, z, rotation)
    run('feature.add_filling', m, opening=opening, element=element)
    pset(element, 'Dimensions', {'Width': width, 'Height': height})
    if external is not None:
        pset(element, 'Pset_DoorCommon', {'IsExternal': external})

pi = np.pi
south = wall('Basic Wall:Ext, 300', 0, 0, 0, 8, True)
east = wall('Basic Wall:Ext, 300', 8, 0, pi / 2, 6, True)
north = wall('Basic Wall:Ext, 300', 8, 6, pi, 8, True)
west = wall('Basic Wall:Ext, 300', 0, 6, -pi / 2, 6, True)
partition = wall('Basic Wall:Int 100', 4, 0, pi / 2, 6, False)
fill('IfcWindow', 'South window', south, 2, 0, 0.9, 0, 1.2, 1.2)
fill('IfcWindow', 'North window', north, 6, 6, 0.9, pi, 1.2, 1.2)
fill('IfcDoor', 'East door', east, 8, 2, 0, pi / 2, 0.9, 2.1, external=True)
# Doors that state no IsExternal take it from their host wall
fill('IfcDoor', 'West door', west, 0, 4, 0, -pi / 2, 0.9, 2.1)
fill('IfcDoor', 'Partition door', partition, 4, 1.5, 0, pi / 2, 0.9, 2.1)
fill('IfcWindow', 'Partition window', partition, 4, 3, 0.9, pi / 2, 1.0, 1.0)

convert = runpy.run_path(sys.argv[1], run_name='ifc_parser')['convert_ifc_to_csv_browser']
with contextlib.redirect_stdout(io.StringIO()):
    output, _ = convert(m.to_string())

walls, openings, section, header = {}, {}, None, None
for row in csv.reader(io.StringIO(output)):
    if not any(row):
        section = None
    elif section is None:
        section, header = row[0], None
    elif header is None:
        header = row
    elif section in ('Exposed Elements', 'Window Elements'):
        r = dict(zip(header, row))
        line = [tuple(map(float, p.split(',')[:2])) for p in r['coords'].split('|')]
        if section == 'Window Elements':
            openings[r['Name'].split('_')[0]] = (r['linked_wall'], line)
        elif r.get('is_external_door') == 'TRUE':
            openings[r['Name'].split('_')[0]] = (r['parent_element'], line)
        else:
            walls[r['Name']] = line

assert set(openings) == {'South window', 'North window', 'East door', 'West door',
                         'Partition window'}, openings
assert openings['Partition window'][0] == '', 'an internal wall writes no row to host in'
for name, (host, line) in openings.items():
    if name == 'Partition window':
        continue
    assert host in walls, f'{name} host {host!r} is not a wall row'
    (ax, ay), (bx, by) = walls[host]
    for px, py in line:
        offset = abs((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / np.hypot(bx - ax, by - ay)
        assert offset <= 0.3 + 1e-9, f'{name} is not in {host}'  # within the wall's thickness
print('ok')
`;

const hasIfcOpenShell =
  spawnSync('python3', ['-c', 'import ifcopenshell.api, numpy']).status === 0;

describe('Community IFC opening hosts', () => {
  it.skipIf(!hasIfcOpenShell)(
    'names the wall row each window and door sits in',
    () => {
      const result = spawnSync('python3', ['-c', openingHostsContract, parserPath], {
        encoding: 'utf8',
      });

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe('ok');
    },
    60_000,
  );
});
