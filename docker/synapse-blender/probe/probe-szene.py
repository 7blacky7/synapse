# Probe-Hilfsskript (nur Messung, Stufe 0): erzeugt eine kleine Testszene als <ordner>/probe.blend. Schreibt NUR in den angegebenen Ordner.
# Aufruf: blender -b --factory-startup --python docker/synapse-blender/probe/probe-szene.py -- <ordner>
import bpy, sys, os

ordner = sys.argv[sys.argv.index('--') + 1]
os.makedirs(ordner, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0))
bpy.ops.mesh.primitive_uv_sphere_add(location=(2.5, 0, 0.5))
bpy.ops.mesh.primitive_cone_add(location=(-2.5, 0, 0.5))
bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, -1))
mat = bpy.data.materials.new('Probe')
mat.diffuse_color = (0.8, 0.3, 0.1, 1)
for o in bpy.context.scene.objects:
    if o.type == 'MESH' and o.name != 'Plane':
        o.data.materials.append(mat)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ordner, 'probe.blend'))
print('probe.blend geschrieben')
