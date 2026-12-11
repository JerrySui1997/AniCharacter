"""Extract the authored body cage and per-corner UVs from a local Stylized Woman FBX."""
import argparse
import hashlib
from pathlib import Path
import sys
import bpy
import numpy as np

parser = argparse.ArgumentParser()
parser.add_argument('--source', type=Path, default=Path.home()/'Downloads/Stylized-Basemesh-Woman.fbx')
parser.add_argument('--output', type=Path, default=Path('.cache/standardize/stylized-body/source.npz'))
args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(args.source.resolve()), use_anim=False)
body = bpy.data.objects['Body']
mesh = body.data
mesh.calc_loop_triangles()
points = np.array([body.matrix_world @ v.co for v in mesh.vertices])
faces = np.array([t.vertices[:] for t in mesh.loop_triangles])
is_body = np.array([mesh.materials[t.material_index].name.lower()=='body' for t in mesh.loop_triangles])
uv = np.array([loop.uv[:] for loop in mesh.uv_layers.active.data])
uv[:,1] = 1-uv[:,1]
corners = np.array([t.loops[:] for t in mesh.loop_triangles])
args.output.parent.mkdir(parents=True,exist_ok=True)
np.savez(args.output,pos=points,tri=faces,uv=uv[corners],body_faces=is_body,
         polygon_id=np.array([t.polygon_index for t in mesh.loop_triangles]),
         source_sha256=hashlib.sha256(args.source.read_bytes()).hexdigest())
