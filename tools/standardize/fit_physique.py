"""Sculpt the private studio rest body in metres, preserving its original skin and UVs."""
import argparse
from pathlib import Path

import numpy as np

from face_glb import Glb


def ease(low, high, v):
    t = np.clip((v-low)/(high-low), 0, 1)
    return t*t*(3-2*t)


def section_curve(v, stations):
    """Shape-preserving cubic interpolation, constant beyond the end sections."""
    table = np.asarray(stations, dtype=float)
    level, values = table[:, 0], table[:, 1:]
    span = np.diff(level)[:, None]
    slope = np.diff(values, axis=0)/span
    tangent = np.zeros_like(values)
    a, b = slope[:-1], slope[1:]
    forward, back = 2*span[1:]+span[:-1], span[1:]+2*span[:-1]
    np.divide((forward+back)*a*b, forward*b+back*a, out=tangent[1:-1], where=a*b>0)
    i = np.clip(np.searchsorted(level, v, side='right')-1, 0, len(level)-2)
    t = np.clip((v-level[i])[:, None]/span[i], 0, 1)
    return (values[i]*(1+2*t)*(1-t)**2 + values[i+1]*t*t*(3-2*t)
            + span[i]*t*(1-t)*((1-t)*tangent[i]-t*tangent[i+1])).T


# At equal anatomical levels the reference has a flatter seat, a little less
# width across the hips and considerably more upper-chest depth. The waist is
# interrupted by costume openings, so preserve its original minimum section.
# y, transverse scale, posterior shift, front shift, paired chest projection.
TORSO = [
    (.82, .947, .006, .000, .000), (.90, .954, .010, .002, .000),
    (.965, .977, .017, .002, .000), (1.020, .948, .022, .003, .000),
    (1.055, .958, .020, .006, .000), (1.095, .976, .008, .007, .000),
    (1.153, 1.000, .000, .002, .000), (1.185, 1.000, .000, .006, .000),
    (1.218, .984, .001, .013, .001), (1.244, .986, .001, .013, .010),
    (1.264, .979, .001, .011, .023), (1.289, .979, .001, .010, .031),
    (1.307, .980, .001, .010, .035), (1.324, .983, .001, .009, .032),
    (1.345, .994, .001, .008, .022), (1.375, 1.0, .000, .002, .003),
    (1.404, 1.0, .000, .000, .000),
]

# y, center x/z, inward displacement, lateral and sagittal section scales.
# Centers are from Lan. The left and right skin share the same continuous field.
LEGS = [
    (.075, .068,-.071, .000, 1.00, 1.00), (.155,.068,-.073,-.006, .91,.88),
    (.245, .070,-.077,-.005, .99,.86), (.320,.070,-.075,-.003, 1.055,.92),
    (.397, .071,-.065,-.005, .92,.93), (.479,.068,-.046,-.008, 1.045,1.00),
    (.550, .070,-.046,-.005, 1.018,1.025), (.640,.076,-.048,-.005, .982,1.035),
    (.710, .081,-.049,-.007, .982,1.032), (.770,.085,-.050,-.008, .984,1.00),
    (.822, .086,-.050,-.008, .969,.952), (.862,.086,-.050,-.006, .949,.915),
    (.918, .085,-.050,-.003, .950,.95), (.965,.085,-.050, .000, .985,1.00),
]

# Distance from the midline, arm-axis y/z, vertical and depth scales.
ARMS = [
    (.114,1.378,-.043,1.00,1.00), (.153,1.380,-.041,.955,.90),
    (.206,1.380,-.044,.84,.81), (.248,1.378,-.046,.84,.825),
    (.321,1.377,-.051,.92,.90), (.382,1.376,-.054,.89,.87),
    (.433,1.375,-.053,1.075,.958), (.468,1.375,-.051,1.08,.976),
    (.510,1.375,-.049,1.00,.937), (.570,1.375,-.045,.86,.855),
    (.605,1.375,-.044,.85,.87), (.644,1.374,-.042,1.00,1.00),
]


def displacement(points):
    x, y, z = points.T
    lateral = np.abs(x)
    cx, cz, shift, width, depth = section_curve(y, LEGS)
    # Smooth around the inseam, including vertices shared by the two legs.
    side = x/np.sqrt(x*x+.012**2)
    leg_x = ((x-side*cx)*(width-1) + shift*side)*ease(0, .023, lateral)
    leg_z = (z-cz)*(depth-1)
    trunk = ease(.844, .961, y)
    width, back, front, chest = section_curve(y, TORSO)
    forward = ease(-.048, .036, z)
    paired = np.exp(-((x-.055)/.040)**2) + np.exp(-((x+.055)/.040)**2)
    trunk_x = x*(width-1)
    trunk_z = back*(1-ease(-.092, -.027, z)) + forward*(front + chest*paired)
    # Fade into the axilla. Do not carry chest projection along the arm.
    upper_sides = 1-ease(1.28, 1.345, y)*ease(.102, .153, lateral)
    dx = (1-trunk)*leg_x + trunk*upper_sides*trunk_x
    dz = (1-trunk)*leg_z + trunk*upper_sides*trunk_z
    arm_y, arm_z, height_scale, depth_scale = section_curve(lateral, ARMS)
    arm = ease(.114, .170, lateral)*ease(1.265, 1.335, y)
    dy = arm*(y-arm_y)*(height_scale-1)
    dz += arm*(z-arm_z)*(depth_scale-1)
    return np.stack((dx, dy, dz), axis=1)


def skin_color(pos, old_normals, normals, paint):
    # The fitter already mixed a diffuse term into the authored skin swatch.
    # Replace it in linear light so the new form has one coherent light source.
    old_light = np.clip(old_normals @ [-.25, .65, .72], 0, 1)
    albedo = paint/(.75+.25*old_light[:, None])
    lighting = normals @ [-.36, .62, .698]
    lit = .74*ease(-.27, .59, lighting) + .26*np.clip(.48+.52*lighting, 0, 1)
    shadow = np.array([.690, .549, .517])
    highlight = np.array([1.018, 1.000, .997])
    shaded = albedo*(shadow+(highlight-shadow)*lit[:,None])
    # Keep the head-matched gradient at the collar and all seam samples.
    x, y, _ = pos.T
    collar = ease(1.347, 1.410, y)*(1-ease(.042, .104, np.abs(x)))
    return np.clip(shaded*(1-collar[:,None])+paint*collar[:,None], 0, 1)


def replace_channel(g, index, values):
    a = g.doc['accessors'][index]
    v = g.doc['bufferViews'][a['bufferView']]
    if a['type'] != 'VEC3' or a['componentType'] != 5126 or len(values) != a['count']:
        raise ValueError('Expected a float VEC3 on the fitted StudioBody.')
    target = np.ndarray((a['count'],3), '<f4', buffer=g.view(a['bufferView']),
                        offset=a.get('byteOffset',0), strides=(v.get('byteStride',12),4))
    target[:] = values
    if 'min' in a:
        a.update(min=target.min(0).tolist(), max=target.max(0).tolist())


def bake(source, output):
    from fit_faces import warp_normals

    g = Glb(source)
    meta = g.doc['asset']['extras']['aniBody']
    if meta['source'] != 'Lan' or meta.get('physique'):
        raise ValueError('Start from the neutral, neck-fitted Lan body.')
    node = next(n for n in g.doc['nodes'] if n['name'] == 'StudioBody')
    primitive, = g.doc['meshes'][node['mesh']]['primitives']
    a = primitive['attributes']
    pos = g.read(a['POSITION']).astype(float)
    old_normals = g.read(a['NORMAL']).astype(float)
    delta = displacement(pos)
    normals = warp_normals(old_normals, pos, displacement, 1.)
    # Preserve the original float32 normals exactly on unaltered attachments.
    stationary = (np.abs(delta).sum(axis=1)==0) & (np.linalg.norm(normals-old_normals,axis=1)<1.e-6)
    normals[stationary] = old_normals[stationary]
    replace_channel(g, a['COLOR_0'], skin_color(pos,old_normals,normals,g.read(a['COLOR_0'])))
    replace_channel(g, a['NORMAL'], normals)
    replace_channel(g, a['POSITION'], pos+delta)
    meta['physique'] = {'id':'groza-study-v1','reference':'Groza','space':'rest',
                        'geometrySource':'Lan','regions':['chest','pelvis','upper legs','calves','arms']}
    g.doc['asset']['extras']['partCredits'][0]['source']['changes'] += (
        ' Reshaped the rest body from Groza silhouette measurements and revised its skin shading.')
    output.parent.mkdir(parents=True, exist_ok=True)
    g.save(output)
    print(f'{output}: {len(pos):,} vertices, max sculpt displacement {np.linalg.norm(delta,axis=1).max()*1000:.1f} mm.')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--source', type=Path, default=Path('.cache/standardize/body-compare/Lan-fitted.glb'))
    cli.add_argument('--output', type=Path, default=Path('.cache/standardize/groza-physique/Lan-studio.glb'))
    args = cli.parse_args()
    bake(args.source, args.output)
