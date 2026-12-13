"""Generate the Agent Kit product illustrations using Cycles. See docs/workflow-demos.md."""
import bpy
import math
import os
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = int(os.getenv('SAMPLES', '12'))
scene.cycles.max_bounces = 9
scene.cycles.use_denoising = True
scene.render.resolution_x = scene.render.resolution_y = int(os.getenv('SIZE', '960'))
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.world = bpy.data.worlds.new("Softbox")
scene.world.color = (.28,.32,.4)
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.render.use_persistent_data = True
pi = math.pi

def material(name, color, metal=0, rough=.25, transmission=0, glow=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF').inputs
    b['Base Color'].default_value = (*color, 1)
    b['Metallic'].default_value = metal
    b['Roughness'].default_value = rough
    b['Transmission Weight'].default_value = transmission
    b['Emission Color'].default_value = (*color, 1)
    b['Emission Strength'].default_value = glow
    return m

steel = material('Pearl aluminium',(.73,.77,.84),.69,.31)
rim = material('Mirror edge',(.82,.88,.94),.95,.13)
dark = material('Graphite',(.026,.034,.052),.65,.24)
ink = material('Black ceramic',(.005,.007,.012),.22,.31)
ceramic = material('Ceramic',(.86,.87,.9),.18,.22)
gold = material('Contacts',(.97,.53,.18),.91,.22)
blue = material('Optical blue',(.003,.084,.95),.12,.1,.76)
cobalt = material('Cobalt',(.004,.05,.79),.44,.2,0,.3)
led = material('Activity',(.006,.21,1),.06,.22,0,3.8)
cyan = material('Signal',(.08,.64,1),.05,.25,0,3)
silver = material('Matte titanium',(.22,.255,.32),.84,.32)

def finish(o,mat,b=0):
    o.data.materials.append(mat)
    if b:
        m=o.modifiers.new('Chamfer','BEVEL')
        m.width=b
        m.segments=4
        m.limit_method='ANGLE'
        m.angle_limit=.4
        o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return o

def plate(name,x,y,z,w,d,h,r,mat,b=.014):
    vertices=[]
    for level in (-h/2,h/2):
        for i,(dx,dy) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
            for j in range(13):
                angle=(i+j/12)*pi/2
                vertices.append((dx*(w/2-r)+r*math.cos(angle),dy*(d/2-r)+r*math.sin(angle),level))
    n=len(vertices)//2
    faces=[list(range(n-1,-1,-1)),list(range(n,2*n))]
    faces.extend((i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n))
    mesh=bpy.data.meshes.new(name)
    mesh.from_pydata(vertices,[],faces)
    mesh.update()
    for poly in list(mesh.polygons)[2:]:
        poly.use_smooth=True
    o=bpy.data.objects.new(name,mesh)
    scene.collection.objects.link(o)
    o.location=(x,y,z)
    return finish(o,mat,b)

def disc(x,y,z,r,h,mat):
    bpy.ops.mesh.primitive_cylinder_add(vertices=48,radius=r,depth=h,location=(x,y,z))
    return finish(bpy.context.object,mat,min(.009,h/4))

def label(s,x,y,z,size,mat,front=False):
    bpy.ops.object.text_add(location=(x,y,z))
    o=bpy.context.object
    t=o.data
    t.body=s
    t.align_x='CENTER'
    t.align_y='CENTER'
    t.size=size
    t.extrude=.003
    t.bevel_depth=.0012
    if front:
        o.rotation_euler.x=pi/2
    return finish(o,mat)

def slots(side,z,start,count,step,length,mat):
    for i in range(count):
        y=start+step*i
        if side=='right':
            o=plate('Cooling port',2.231,y,z,length,.03,.012,.014,mat,.001)
            o.rotation_euler.y=pi/2
        else:
            o=plate('Cooling port',y,-2.231,z,.03,length,.012,.014,mat,.001)
            o.rotation_euler.x=pi/2

def screws(z,dist=1.89):
    for x in (-dist,dist):
        for y in (-dist,dist):
            disc(x,y,z,.082,.009,ink)
            disc(x,y,z+.004,.066,.015,rim)
            plate('Slot',x,y,z+.014,.08,.014,.006,.005,dark,0).rotation_euler.z=x*3+y*2

def aim(o):
    o.rotation_euler=(Vector((0,0,0))-o.location).to_track_quat('-Z','Y').to_euler()

def light(pos,size,power,tint,ratio=1):
    bpy.ops.object.light_add(type='AREA',location=pos)
    lamp=bpy.context.object
    lamp.data.energy=power
    lamp.data.color=tint
    lamp.data.shape='RECTANGLE'
    lamp.data.size=size
    lamp.data.size_y=size*ratio
    aim(lamp)

light((-5,-5,9),6,950,(1,.97,.94))
light((4,4,5),5,900,(.73,.85,1),.6)
light((1,-7,1),5,260,(.81,.9,1),.14)
light((7,-1,3),3,220,(1,1,1),.22)
light((-4,2,-1),4,440,(.35,.61,1),.24)
bpy.ops.object.camera_add(location=(6.3,-9,6.15))
cam=scene.camera=bpy.context.object
cam.data.type='ORTHO'
cam.data.ortho_scale=6.9
aim(cam)

def stack():
    # Compute base, vents, front-panel lights and a field of contacts
    plate('Feet',0,0,-.303,4.14,4.14,.11,.44,ink,.028)
    plate('Machined enclosure',0,0,-.025,4.46,4.46,.51,.5,dark,.055)
    plate('Polished edge',0,0,.234,4.42,4.42,.022,.49,rim,.006)
    plate('Socket',0,0,.258,4.28,4.28,.042,.46,ink,.009)
    plate('Receiver',0,0,.294,3.12,3.12,.048,.22,silver,.01)
    plate('Contact bed',0,0,.325,2.96,2.96,.025,.17,dark,.008)
    screws(.283,1.8)
    for n in range(17):
        for x,y in [((n-8)*.16,-1.69),(1.69,(n-8)*.16)]:
            disc(x,y,.303,.039,.037,gold)
    slots('right',-.03,-1.55,45,.069,.28,ink)
    slots('front',-.03,.42,19,.07,.27,ink)
    label('A G E N T    K I T',-1.10,-2.233,-.03,.15,steel,True)
    for n in range(3):
        plate('LED',-.34+.138*n,-2.232,-.018,.083,.012,.055,.005,led if n==0 else rim,.004)
    base=set(scene.objects)
    # Optical interposer with internal light rails
    plate('Core pane',0,0,0,4.4,4.4,.42,.49,blue,.055)
    plate('Optical wafer',0,0,0,4.21,4.21,.255,.43,cobalt,.04)
    plate('Light guide',0,0,-.05,4.24,4.24,.037,.43,led,.009)
    plate('Glass lid',0,0,.228,4.28,4.28,.042,.445,blue,.009)
    plate('Core inlay',0,0,.255,3.58,3.58,.03,.33,cobalt,.008)
    for n in range(26):
        pos=(n-12.5)*.117
        for x,y in [(pos,-1.91),(1.91,pos)]:
            plate('Circuit',x,y,.246,.056,.055,.012,.01,cyan if n%4==0 else rim,.002)
    screws(.244,1.88)
    plane=set(scene.objects)
    # Satin upper shell
    plate('Insulator',0,0,-.245,4.18,4.18,.09,.43,ink,.018)
    plate('Lower rim',0,0,-.198,4.38,4.38,.05,.47,rim,.014)
    plate('Control plane',0,0,.015,4.46,4.46,.41,.5,steel,.052)
    plate('Top bevel',0,0,.212,4.417,4.417,.04,.48,rim,.012)
    plate('Face',0,0,.238,4.38,4.38,.07,.471,ceramic,.028)
    mark=label('AK',0,0,.271,1.67,ink)
    mark.data.offset=.026
    mark.data.space_character=1.025
    slots('right',.015,-1.56,44,.071,.202,silver)
    plate('Indicator recess',-1.14,-2.232,.026,.87,.012,.082,.005,ink,.005)
    plate('Indicator strip',-1.14,-2.241,.026,.793,.012,.043,.005,led,.004)
    label('A K    /    0 1',1.22,-2.232,.024,.122,dark,True)
    for ob in set(scene.objects)-plane:
        for i,z in [(1,.58),(25,1.72)]:
            ob.location.z+=z
            ob.keyframe_insert(data_path='location',frame=i)
            ob.location.z-=z
    for ob in base:
        if ob.type in ('MESH', 'FONT'):
            for i,z in [(1,-.60),(25,-1.72)]:
                ob.location.z+=z
                ob.keyframe_insert(data_path='location',frame=i)
                ob.location.z-=z
    for i,angle in [(1,15),(25,35)]:
        cam.location=(11*math.sin(math.radians(angle)),-11*math.cos(math.radians(angle)),6.15)
        aim(cam)
        cam.keyframe_insert(data_path='location',frame=i)
        cam.keyframe_insert(data_path='rotation_euler',frame=i)

def gpu():
    plate('Backplate',0,0,-.34,5.3,2.50,.12,.19,dark)
    plate('Sink',0,0,-.12,5.24,2.42,.37,.11,ink)
    for i in range(75):
        plate('Fin',-2.37+i*.064,0,-.125,.025,2.49,.34,.009,silver,.003)
    plate('Seam',0,0,.055,5.28,2.53,.042,.19,led)
    plate('Titanium shroud',0,0,.176,5.42,2.62,.24,.28,steel,.052)
    for x in (-1.285,1.285):
        disc(x,0,.291,1.182,.041,rim)
        disc(x,0,.315,1.137,.023,ink)
        for i in range(15):
            a=2*pi*i/15
            blade=plate('Fan blade',x+.688*math.cos(a),.688*math.sin(a),.408,.793,.226,.084,.093,dark,.023)
            blade.rotation_euler=(.42,0,a+.28)
        disc(x,0,.412,.322,.207,silver)
        disc(x,0,.517,.29,.018,cobalt)
        label('AK',x,0,.529,.233,ceramic)
    for x in [-2.46,0,2.46]:
        for y in [-1.03,1.03]:
            disc(x,y,.304,.056,.02,ink)
            disc(x,y,.315,.04,.022,rim)
    plate('Rail',-.54,-1.34,-.324,3.8,.4,.06,.02,ink)
    for i in range(51):
        if i!=7:plate('Pad',-2.317+i*.071,-1.415,-.29,.047,.212,.02,.006,gold,.004)
    plate('Bracket',-2.732,0,-.044,.088,2.88,.8,.03,rim,.02)
    cam.location=(5,-9,9)
    aim(cam)
    cam.data.ortho_scale=7.6

def cloud():
    for idx in [-1,0,1]:
        z=idx*.65
        plate('Chassis',0,0,z,4.54,2.98,.48,.245,steel if idx else cobalt,.044)
        plate('Inset',0,-1.487,z,4.008,.028,.36,.013,dark,.01)
        plate('Rail',0,0,z-.27,4.24,2.78,.07,.17,ink)
        for n in range(31):
            plate('Vent',-1.76+n*.071,-1.51,z,.035,.025,.245,.01,ink,.006)
        for n in range(4):
            plate('Signal',1.23+n*.16,-1.51,z,.095,.023,.049,.008,led if n<=idx+1 else silver,.004)
        for n in range(16):
            plate('Vent',2.269,-.94+n*.076,z,.012,.038,.286,.005,dark,.005)
    label('AK',0,0,.893,1.22,ink)
    cam.data.ortho_scale=7.85

def desktop():
    plate('Case',0,0,-.31,4.68,3.04,.24,.22,steel,.055)
    plate('Keywell',0,0,-.161,4.32,2.68,.125,.15,ink)
    keys=[('AK',-1.23),('>',0),('_',1.23)]
    for i,(l,x) in enumerate(keys):
        for j in [0,1]:
            y=.599 if j else -.599
            plate('Key',x,y,.08,1.145,1.09,.49,.147,ceramic if j or i!=2 else cobalt,.088)
            if j:label(l,x,y,.33,.448,dark)
            elif i==2:label('run',x,y,.33,.345,ceramic)
            else:label(['{','}'][i],x,y,.33,.464,dark)
    cam.location=(6,-9,9)
    aim(cam)
    cam.data.ortho_scale=7.34

model=os.getenv('MODEL','stack')
if model=='stack':
    stack()
    scene.frame_start=int(os.getenv('FIRST','25'))
    scene.frame_end=int(os.getenv('LAST','25'))
    scene.render.filepath=os.path.join(os.environ['AK_STUDIO'],'stack-')
    bpy.ops.render.render(animation=True)
else:
    {'gpu':gpu,'cloud':cloud,'desktop':desktop}[model]()
    scene.render.resolution_y=int(scene.render.resolution_x*.68)
    scene.render.filepath=os.path.join(os.environ['AK_STUDIO'],model+'.png')
    bpy.ops.render.render(write_still=True)
