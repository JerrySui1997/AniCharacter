"""Cross-section and vertex color for an authored solid lock."""

import numpy as np


# Section values are (full width, crown height, ridge offset, edge lift).
# Dimensions are in millimetres. Ridge offset is a fraction of the half width.
SECTIONS = ('root', 'body', 'tip')
SECTION_FIELDS = ('width', 'height', 'ridge', 'cup')
PRESETS = {
    'FEATHER': ('Swept Blade', ((14, 1.8, -.12, -.8), (26, 4.6, -.23, -2.8), (.45, .24, .24, 0)),
                ((0, 0, 0), (4, 1.5, -23), (18, 3, -52), (43, -1, -77), (74, -9, -88)), 1.22),
    'WAVE': ('Soft Wave', ((22, 3.5, .10, -.8), (33, 7.1, .16, -4.1), (.55, .28, -.25, 0)),
             ((0, 0, 0), (-10, -3, -24), (-6, -9, -52), (14, -6, -82), (24, 0, -107), (13, 4, -126)), .76),
    'ACCENT': ('Fine Flick', ((5, 1.1, -.10, -.2), (9, 2.7, .15, -.8), (.23, .14, .33, 0)),
               ((0, 0, 0), (1, -2, -18), (5, -5, -37), (16, -6, -52), (33, -2, -61)), 1.42),
    'MMD_RIBBON': ('Cupped Ribbon', ((4.2, .95, -.10, -.35), (29, 2.8, -.21, -1.9), (1.24, .32, .18, 0)),
                   ((0, 0, 0), (-3, -1, -22), (4, -5, -54), (20, -7, -90), (41, -12, -115)), 1.35),
    'MMD_BLADE': ('Ridged Bang', ((5.2, 1.6, .15, -.36), (26, 5.7, .30, -1.25), (1.45, .40, .40, 0)),
                  ((0, 0, 0), (9, -5, -18), (31, -9, -44), (49, -6, -74), (58, 1, -110)), .72),
}
PRESET_ITEMS = tuple((key, recipe[0], '') for key, recipe in PRESETS.items())
# Values are normalized widths at 70%, 82%, 90%, 95% and 98% of arc length.
TAPERS = {
    'GENE_LAYERED': ('Gene Layered', (.708, .523, .325, .178, .084)),
    'GLACIER_PONYTAIL': ('Glacier Ponytail', (.897, .661, .485, .272, .119)),
    'GROZA_FRINGE': ('Groza Fringe', (.686, .424, .260, .141, .066)),
    'GROZA_PONYTAIL': ('Groza Ponytail', (.772, .599, .357, .196, .090)),
}
TAPER_ITEMS = (('SMOOTH', 'Smooth', 'Original smooth taper between body and tip'),) + tuple(
    (key, name, 'Taper based on measured root-to-tip widths') for key, (name, _) in TAPERS.items())
TAPER_STATIONS = (np.array([.42, .70, .82, .90, .95, .98, 1.]) - .42) / .58
HARD_CREASE = .8
COMMON = dict(body_position=.43, underside=.28, root_roll=0., tip_roll=0.,
              taper_profile='SMOOTH', tip_roundness=0., ridge_crease=0.,
              root_color=(.025, .036, .074), tip_color=(.047, .074, .123),
              highlight_color=(.23, .42, .66), highlight_position=.43,
              highlight_width=.18, highlight_strength=.64, highlight_curve=.11, highlight_edge=.25)


def preset_values(key):
    _, sections, _, hardness = PRESETS[key]
    shaping = {
        'MMD_RIBBON': dict(body_position=.42, underside=.15, tip_roll=18., highlight_width=.14,
                           taper_profile='GENE_LAYERED', tip_roundness=.9, ridge_crease=.62),
        'MMD_BLADE': dict(body_position=.42, underside=.18, tip_roll=-14., highlight_width=.12,
                          taper_profile='GROZA_FRINGE', tip_roundness=1.1, ridge_crease=.93),
    }
    return {**COMMON, **shaping.get(key, {}), 'hardness': hardness,
            **{f'{station}_{field}': value for station, section in zip(SECTIONS, sections)
               for field, value in zip(SECTION_FIELDS, section)}}


DEFAULTS = preset_values('FEATHER')


def read_settings(obj):
    raw = getattr(obj, 'ani_strand', None)
    if not raw or not raw.get('enabled'):
        return None
    return {key: getattr(raw, key, value) if key == 'taper_profile' else raw.get(key, value)
            for key, value in DEFAULTS.items()}


def ridge_column(sides):
    return round(sides / 4)


def section_coordinates(style, t, x, y):
    stations = np.array([[style[f'{station}_{field}'] for field in SECTION_FIELDS] for station in SECTIONS])
    body = style['body_position']
    left = t <= body
    f = np.where(left, t / body, (t - body) / (1 - body))
    smooth = f*f*(3 - 2*f)
    taper = TAPERS.get(style.get('taper_profile', 'SMOOTH'))
    if taper:
        reduction = 1 - np.interp(f, TAPER_STATIONS, (1., *taper[1], 0.))
        smooth = np.where(left, smooth, reduction)
    f = smooth[:, None]
    i = (~left).astype(int)
    width, height, ridge, cup = (stations[i] * (1 - f) + stations[i + 1] * f).T[:, :, None]
    crease = style.get('ridge_crease', 0.)
    if crease and len(x) >= 4:
        # Pin a vertex row to the crest and retain both original edge positions.
        sample = x[ridge_column(len(x))]
        from_crest = x - sample
        direction = np.sign(from_crest)
        fraction = np.abs(from_crest) / (1 - direction * sample)
        fraction = fraction ** (1 + .55*crease)
        angular_x = ridge + direction * fraction * (1 - direction * ridge)
        alignment = min(1., crease / HARD_CREASE)
        x = np.where(y > 1e-8, x + alignment * (angular_x - x), x)
    crown_x = x - ridge
    edge = np.where(crown_x > 0, 1 - ridge, 1 + ridge)
    slope = np.clip(np.abs(crown_x) / edge, 0., 1.)
    curved = (1 - slope*slope) ** style['hardness']
    crown = curved * (1 - crease) + (1 - slope) * crease
    depth = np.where(y > 0, crown, y * style['underside'])
    return width * .0005 * x, .001 * (height * depth + cup * x**2)


def surface_colors(style, t, sides):
    a = np.arange(sides) * (2 * np.pi / sides)
    x, y = np.cos(a), np.sin(a)
    u = t[:, None]
    # Let the band arc across the lock so the highlights follow the volume.
    band_center = style['highlight_position'] + style['highlight_curve'] * (x*x - .45*x)
    distance = np.abs(u - band_center) / style['highlight_width']
    soft_band = np.exp(-distance**2)
    edge = np.clip((distance - .38) / .62, 0, 1)
    sharp_band = 1 - edge*edge*(3 - 2*edge)
    band = soft_band * (1 - style['highlight_edge']) + sharp_band * style['highlight_edge']
    crown = np.maximum(0, y)
    shoulder = np.exp(-((x + .27) / .45)**2)
    weight = style['highlight_strength'] * band * crown**.54 * (.48 + .52 * shoulder)
    blend = u*u*(3 - 2*u)
    base = (1 - blend) * np.asarray(style['root_color']) + blend * np.asarray(style['tip_color'])
    base = base[:, None, :] * (.57 + .43 * np.maximum(0, y)[None, :, None])
    return np.clip(base * (1 - weight[:, :, None]) +
                   np.asarray(style['highlight_color']) * weight[:, :, None], 0, 1)
