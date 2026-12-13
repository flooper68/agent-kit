"""Original insert for the simulated Video Maker film. Render in Blender background mode."""
import bpy
import math
import os
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 8
scene.cycles.max_bounces = 3
scene.cycles.use_denoising = True
scene.render.resolution_x = 768
scene.render.resolution_y = 384
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = os.path.join(os.environ['AK_FRAMES'], 'shot-')
scene.render.fps = 12
scene.frame_end = 60
scene.world = bpy.data.worlds.new("Softbox")
scene.world.color = (.14, .16, .21)
scene.view_settings.view_transform = 'AgX'

def material(name, color, metal, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1)
    shader.inputs['Metallic'].default_value = metal
    shader.inputs['Roughness'].default_value = roughness
    return mat

shell = material("Brushed aluminium", (.42,.49,.59), .88,.25)
black = material("Graphite", (.016,.021,.036), .24,.33)
ivory = material("Porcelain", (.94,.96,1), .08,.23)
blue = material("Cobalt", (.014,.175,.94), .25,.18)

def block(name, loc, dims, radius, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    ob = bpy.context.object
    ob.name = name
    ob.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    ob.data.materials.append(mat)
    bevel = ob.modifiers.new("Machined edges", 'BEVEL')
    bevel.width = radius
    bevel.segments = 8
    ob.modifiers.new("Normals", 'WEIGHTED_NORMAL')

block("Case", (0,0,0), (4.8,2.7,.65),.23,shell)
block("Recess", (0,0,.303), (4.38,2.26,.14),.07,black)
block("Base", (0,0,-.31), (4.4,2.35,.2),.08,black)
for x, letter, cap, ink in [(-1.04,'A',ivory,black),(1.04,'K',blue,ivory)]:
    block(letter, (x,0,.67), (1.98,1.98,.83),.2,cap)
    bpy.ops.object.text_add(location=(x,0,1.09))
    text = bpy.context.object.data
    text.body = letter
    text.align_x = 'CENTER'
    text.align_y = 'CENTER'
    text.size = 1.36
    text.offset = .016
    text.extrude = .004
    text.materials.append(ink)

def point(ob):
    ob.rotation_euler = (Vector((0,0,.38)) - ob.location).to_track_quat('-Z','Y').to_euler()

for pos, size, power, color in [((-3,-4,7),5,850,(1,.96,.93)), ((1,5,4),3,980,(.7,.8,1)), ((5,-1,2),3,420,(1,.6,.4))]:
    bpy.ops.object.light_add(type='AREA', location=pos)
    lamp = bpy.context.object
    lamp.data.energy = power
    lamp.data.size = size
    lamp.data.color = color
    point(lamp)
bpy.ops.object.camera_add()
cam = scene.camera = bpy.context.object
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 10
for frame in range(1,61):
    t = (frame-1)/59
    angle = math.radians(33-57*t)
    cam.location = (9*math.sin(angle),-9*math.cos(angle),7+2*math.sin(t*math.pi))
    point(cam)
    cam.keyframe_insert(data_path='location',frame=frame)
    cam.keyframe_insert(data_path='rotation_euler',frame=frame)
if __name__ == '__main__':
    bpy.ops.render.render(animation=True)
