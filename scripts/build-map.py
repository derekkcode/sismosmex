"""
Arma los archivos del mapa del monitor con datos oficiales y gratuitos:

  desing/map/geography.json        costas, fronteras, estados, distritos y lagos (TopoJSON)
  desing/map/sea-floor.webp        relieve del mar alrededor de México
  desing/map/sea-floor-world.webp  relieve del mar de todo el mundo (sismos internacionales)

Uso: python build-map.py CARPETA_DE_DESCARGAS desing/map     (necesita numpy, scipy, pillow y matplotlib)

La carpeta de descargas lleva:
  inegi/mgem_01.json … mgem_32.json   municipios, Marco Geoestadístico del INEGI
                                      https://gaia.inegi.org.mx/wscatgeo/v2/geo/mgem/01 … /32
  sader/Cierre_agricola_mun_2025.csv  distrito de desarrollo rural de cada municipio, Secretaría de Agricultura
                                      https://nube.agricultura.gob.mx (Cierre agrícola municipal)
  ne/ne_10m_admin_1_states_provinces.zip y ne/ne_10m_lakes.geojson   Natural Earth (dominio público)
                                      https://www.naturalearthdata.com
  noaa/mexico.dods y noaa/mundo.dods  profundidad del mar, ETOPO 2022 de la NOAA (dominio público)
                                      https://www.ngdc.noaa.gov/thredds/dodsC/global/ETOPO2022/60s/60s_surface_elev_netcdf/
                                      ETOPO_2022_v1_60s_N90W180_surface.nc.dods?z.z[5160:3:8339][2280:3:7319]   (mexico)
                                      ETOPO_2022_v1_60s_N90W180_surface.nc.dods?z.z[1500:15:10499][0:15:21599]  (mundo)
"""
import collections
import csv
import glob
import io
import json
import re
import struct
import sys
import zipfile

import numpy as np
from matplotlib.path import Path
from PIL import Image, ImageDraw
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]

KM_PER_DEG = 111.32
MAP_COS = np.cos(np.radians(22.75))  # la proyección del monitor (monitor-engine.js, mapProjection)

# Países con estaciones: van del mismo color que México y con sus departamentos
MAIN_COUNTRIES = {'MX', 'GT', 'BZ', 'SV', 'HN', 'NI', 'CR', 'PA'}
# Alrededores que se ven desde México; más lejos basta un contorno sencillo
NEARBY = (-130, 3, -70, 40)

TOLERANCE_DEG = {'main': 0.0035, 'nearby': 0.009, 'far': 0.06}  # cuánto se puede apartar una línea simplificada
MIN_ISLAND_KM2 = {'main': 1.5, 'nearby': 12, 'far': 2500}
SCALE = 0.001  # grados por unidad del archivo (unos 100 m)

# Nombres de los estados como los usa el monitor en las alertas de tsunami
STATE_NAMES = [
    None, 'Aguascalientes', 'Baja California', 'Baja California Sur', 'Campeche', 'Coahuila de Zaragoza', 'Colima',
    'Chiapas', 'Chihuahua', 'Ciudad de México', 'Durango', 'Guanajuato', 'Guerrero', 'Hidalgo', 'Jalisco', 'México',
    'Michoacán de Ocampo', 'Morelos', 'Nayarit', 'Nuevo León', 'Oaxaca', 'Puebla', 'Querétaro', 'Quintana Roo',
    'San Luis Potosí', 'Sinaloa', 'Sonora', 'Tabasco', 'Tamaulipas', 'Tlaxcala', 'Veracruz de Ignacio de la Llave',
    'Yucatán', 'Zacatecas',
]

SEA = None  # el otro lado de una costa


def km2(ring):
    """Área de un anillo, en km²"""
    x, y = (ring[:, 0] - ring[0, 0]) * np.cos(np.radians(ring[:, 1].mean())), ring[:, 1] - ring[0, 1]
    return abs((x * np.roll(y, -1) - np.roll(x, -1) * y).sum()) / 2 * KM_PER_DEG ** 2


# ---------------------------------------------------------------------------
# México: municipios del INEGI unidos por distrito
# ---------------------------------------------------------------------------

def read_municipalities():
    """Anillos de cada municipio y su clave (estado + municipio)"""
    codes, points, owner, sizes = [], [], [], []
    for path in sorted(glob.glob(f'{SRC}/inegi/mgem_*.json')):
        with open(path, encoding='utf-8') as file:
            features = json.load(file)['features']
        for feature in features:
            geometry = feature['geometry']
            for polygon in [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']:
                for ring in polygon:
                    points.append(np.array([p[:2] for p in ring]))
                    owner.append(len(codes))
                    sizes.append(len(ring))
            codes.append(feature['properties']['cvegeo'])
    return codes, np.concatenate(points), np.array(owner), np.array(sizes)


def read_districts(codes):
    """Distrito de cada municipio; 0 si el catálogo no lo trae"""
    with open(f'{SRC}/sader/Cierre_agricola_mun_2025.csv', encoding='latin1', newline='') as file:
        votes = collections.defaultdict(collections.Counter)
        for row in csv.DictReader(file):
            state = int(row['Idestado'])
            votes['%02d%03d' % (state, int(row['Idmunicipio']))][state * 1000 + int(row['Idddr'])] += 1
    return np.array([votes[c].most_common(1)[0][0] if c in votes else 0 for c in codes])


def mexico_segments():
    """
    Tramos que separan mar, estados y distritos: (punto, punto, lado, lado). Cada lado es ('MX', estado, distrito) o
    el mar. Los límites entre municipios del mismo distrito se quitan
    """
    codes, points, owner, sizes = read_municipalities()
    grid = np.round(points * 1e7).astype('i8')
    _, first, ids = np.unique((grid[:, 0] + 1_800_000_000) * 4_000_000_000 + grid[:, 1] + 900_000_000, return_index=True, return_inverse=True)
    xy = points[first]
    is_last = np.zeros(len(points), bool)
    is_last[np.cumsum(sizes) - 1] = True
    i = np.flatnonzero(~is_last)
    a, b, own = ids[i], ids[i + 1], np.repeat(owner, sizes)[i]
    real = a != b
    a, b, own = a[real], b[real], own[real]
    key = np.minimum(a, b).astype('i8') * len(xy) + np.maximum(a, b)
    order = np.argsort(key, kind='stable')
    key, a, b, own = key[order], a[order], b[order], own[order]
    start = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])
    uses = np.diff(np.r_[start, len(key)])
    a, b, m1 = a[start], b[start], own[start]
    m2 = np.where(uses > 1, own[np.minimum(start + 1, len(key) - 1)], -1)

    state = np.array([int(c[:2]) for c in codes])
    district = read_districts(codes)
    length = np.hypot((xy[a, 0] - xy[b, 0]) * MAP_COS, xy[a, 1] - xy[b, 1])
    # Un municipio sin distrito toma el del vecino de su estado con el que más frontera comparte
    while (district == 0).any():
        shared = collections.defaultdict(collections.Counter)
        for x, y, size in zip(m1[uses > 1], m2[uses > 1], length[uses > 1]):
            if state[x] == state[y]:
                if district[x] == 0 and district[y]: shared[x][district[y]] += size
                if district[y] == 0 and district[x]: shared[y][district[x]] += size
        if not shared: break
        for m, options in shared.items(): district[m] = options.most_common(1)[0][0]

    keep = (m2 < 0) | (district[m1] != district[m2])
    side = lambda m: SEA if m < 0 else ('MX', int(state[m]), int(district[m]))
    xy_list = list(map(tuple, xy.tolist()))
    return [(xy_list[p], xy_list[q], side(s), side(t)) for p, q, s, t in zip(a[keep], b[keep], m1[keep], m2[keep])]


def close_slits(segments):
    """
    Los vecinos no siempre calzan exacto en los mapas oficiales: entre algunos queda una rendija de centímetros que parece
    agua y cortaba el límite. De cada rendija se queda una sola orilla, como límite entre los dos lados
    """
    links = collections.defaultdict(list)
    for i, (p, q, _, two) in enumerate(segments):
        if two is SEA: links[p].append(i); links[q].append(i)
    seen, closed = set(), {}
    for origin in links:
        if origin in seen: continue
        seen.add(origin)
        pending, shore = [origin], set()
        while pending:
            for i in links[pending.pop()]:
                shore.add(i)
                for point in segments[i][:2]:
                    if point not in seen: seen.add(point); pending.append(point)
        # Los tramos de una misma orilla van todos en el mismo sentido: el área sale sin tener que ordenarlos
        p, q = (np.array([segments[i][end] for i in shore]) - origin for end in (0, 1))
        width = abs((p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]).sum()) / np.hypot(*(p - q).T).sum() * KM_PER_DEG
        if width > 0.02: continue  # una costa o una isla de verdad
        sides = collections.Counter(segments[i][2] for i in shore).most_common(2)
        for i in shore: closed[i] = sides[1][0] if len(sides) > 1 and segments[i][2] == sides[0][0] else None
    return [(p, q, one, closed.get(i, two)) for i, (p, q, one, two) in enumerate(segments) if closed.get(i, one)]


# ---------------------------------------------------------------------------
# Los demás países: provincias de Natural Earth
# ---------------------------------------------------------------------------

def read_provinces():
    """(país, provincia, anillos) de las provincias de América"""
    archive = zipfile.ZipFile(f'{SRC}/ne/ne_10m_admin_1_states_provinces.zip')
    shp = archive.read('ne_10m_admin_1_states_provinces.shp')
    dbf = archive.read('ne_10m_admin_1_states_provinces.dbf')
    _, header, record = struct.unpack('<IHH', dbf[4:12])
    fields, at, offset = {}, 32, 1
    while dbf[at] != 13:
        fields[dbf[at:at + 11].split(b'\0')[0].decode()] = (offset, dbf[at + 16])
        offset += dbf[at + 16]
        at += 32

    def value(row, name):
        start, size = fields[name]
        start += header + row * record
        return dbf[start:start + size].decode('utf-8', 'replace').strip(' \0')

    provinces, at, row = [], 100, 0
    while at < len(shp):
        body = at + 8
        if struct.unpack('<i', shp[body:body + 4])[0] == 5:
            west, south = struct.unpack('<2d', shp[body + 4:body + 20])
            count, total = struct.unpack('<ii', shp[body + 36:body + 44])
            parts = struct.unpack(f'<{count}i', shp[body + 44:body + 44 + 4 * count]) + (total,)
            points = np.frombuffer(shp, '<f8', total * 2, body + 44 + 4 * count).reshape(-1, 2)
            country = value(row, 'iso_a2')
            if west < -30 and south > -60 and country not in ('RU', 'NZ', 'FJ', 'TO', 'WS', 'AS', 'KI', 'PF', 'CK', 'WF', 'NU', 'TK', 'PN', 'PT', 'GS'):
                provinces.append((country, value(row, 'name'), [points[s:e] for s, e in zip(parts, parts[1:])]))
        at = body + struct.unpack('>i', shp[at + 4:at + 8])[0] * 2
        row += 1
    return provinces


def province_segments(provinces):
    """Como mexico_segments: los lados son ('GT', departamento) en los países con estaciones y ('US',) en los demás"""
    users = collections.defaultdict(list)
    for country, name, rings in provinces:
        side = (country, name) if country in MAIN_COUNTRIES else (country,)
        for ring in rings:
            points = list(map(tuple, ring.round(7).tolist()))
            for p, q in zip(points, points[1:]):
                if p != q: users[(p, q) if p < q else (q, p)].append(side)
    segments = []
    for (p, q), sides in users.items():
        one, two = sides[0], sides[1] if len(sides) > 1 else SEA
        if one != two: segments.append((p, q, one, two))
    return segments


# ---------------------------------------------------------------------------
# Unión de los dos mapas
# ---------------------------------------------------------------------------

def longest_ring(segments):
    """El contorno más largo que forman los tramos, como lista de puntos"""
    links = collections.defaultdict(list)
    for p, q, *_ in segments: links[p].append(q); links[q].append(p)
    best, seen = [], set()
    for origin in links:
        if origin in seen: continue
        ring, previous, point = [origin], None, origin
        seen.add(origin)
        while True:
            options = [q for q in links[point] if q != previous and q not in seen]
            if not options: break
            previous, point = point, options[0]
            seen.add(point)
            ring.append(point)
        if len(ring) > len(best): best = ring
    return best


def nearest(points, target):
    points = np.asarray(points)
    return int(np.hypot((points[:, 0] - target[0]) * MAP_COS, points[:, 1] - target[1]).argmin())


def merge_maps(mexico, others):
    """
    México sale del INEGI y los demás países de Natural Earth. Donde se tocan se usa la frontera del INEGI para los dos
    lados, así no quedan huecos. La bahía de Chetumal, que el INEGI cuenta como parte de los municipios, se vuelve mar
    """
    outline = longest_ring([s for s in mexico if SEA in s[2:]])
    border = collections.defaultdict(set)  # extremos de cada frontera de México según Natural Earth
    for p, q, one, two in others:
        if one is not SEA and two is not SEA and 'MX' in (one[0], two[0]) and one[0] != two[0]:
            other = two[0] if one[0] == 'MX' else one[0]
            border[other] ^= {p}
            border[other] ^= {q}
    west, east = sorted(border['US'], key=lambda p: p[0])[0], sorted(border['US'], key=lambda p: p[0])[-1]
    triple = min(border['GT'], key=lambda p: min(np.hypot(p[0] - q[0], p[1] - q[1]) for q in border['BZ']))
    south = min(border['GT'], key=lambda p: p[1])
    hondo = max(border['BZ'], key=lambda p: p[1])

    # Punta sur de la península de Xcalak, donde la bahía de Chetumal se junta con el Caribe
    coast = [s for s in others if SEA in s[2:] and 'MX' in (s[2] or s[3])[0]]
    bay = [s for s in coast if -88.45 < s[0][0] < -87.6 and 18 < s[0][1] < 19.2]
    path = longest_ring(bay)
    if path[0] != hondo and hondo in path: path = path[path.index(hondo):] if path.index(hondo) < len(path) / 2 else path[path.index(hondo)::-1]
    if np.hypot(path[-1][0] - hondo[0], path[-1][1] - hondo[1]) < np.hypot(path[0][0] - hondo[0], path[0][1] - hondo[1]): path = path[::-1]
    xcalak = int(np.argmin([p[1] if p[0] > -87.95 else 90 for p in path]))
    path = path[:xcalak + 1]

    index = {name: nearest(outline, p) for name, p in
             dict(west=west, east=east, south=south, triple=triple, hondo=hondo, xcalak=path[-1]).items()}
    size = len(outline)

    def run(start, end, avoid):
        """Tramos del contorno de `start` a `end` por el lado que no pasa por `avoid`"""
        forward = [(index[start] + k) % size for k in range((index[end] - index[start]) % size + 1)]
        if index[avoid] in forward: forward = [(index[start] - k) % size for k in range((index[start] - index[end]) % size + 1)]
        return {frozenset((outline[i], outline[j])) for i, j in zip(forward, forward[1:])}

    neighbor = {}
    for tramo in run('west', 'east', 'south'): neighbor[tramo] = ('US',)
    for tramo in run('south', 'triple', 'west'): neighbor[tramo] = ('GT', None)
    for tramo in run('triple', 'hondo', 'west'): neighbor[tramo] = ('BZ', None)
    at_sea = run('hondo', 'xcalak', 'west')

    segments = []
    for p, q, one, two in mexico:
        tramo = frozenset((p, q))
        if tramo in at_sea: continue
        if two is SEA and tramo in neighbor: two = neighbor[tramo]
        segments.append((p, q, one, two))
    # La orilla de la bahía es de Quintana Roo; el distrito no importa, solo separa mar y tierra
    quintana_roo = ('MX', 23, 23001)
    path = [outline[index['hondo']], *path[1:-1], outline[index['xcalak']]]
    segments += [(p, q, quintana_roo, SEA) for p, q in zip(path, path[1:])]

    moved = {name: outline[index[key]] for name, key in ((west, 'west'), (east, 'east'), (south, 'south'), (triple, 'triple'), (hondo, 'hondo'))}
    with_mexico = [s for s in others if 'MX' in ((s[2] or ' ')[0], (s[3] or ' ')[0])]
    abroad = [s for s in others if 'MX' not in ((s[2] or ' ')[0], (s[3] or ' ')[0])]
    # Los límites de los departamentos que llegan a la frontera terminan en la del INEGI
    frontier = {point for s in with_mexico if SEA not in s[2:] for point in s[:2]}
    for point in (frontier & {point for s in abroad for point in s[:2]}) - moved.keys():
        moved[point] = outline[nearest(outline, point)]
    segments += [(moved.get(p, p), moved.get(q, q), one, two) for p, q, one, two in abroad]
    return segments


# ---------------------------------------------------------------------------
# De tramos a líneas largas
# ---------------------------------------------------------------------------

def kind_of(one, two):
    """Clase de línea entre dos lados"""
    main = [s is not SEA and s[0] in MAIN_COUNTRIES for s in (one, two)]
    if SEA in (one, two): return 'coast' if any(main) else 'nearCoast'
    if one[0] != two[0]: return 'border' if any(main) else 'nearBorder'
    if one[0] == 'MX' and one[1] != two[1]: return 'state'
    return 'district'


def owner_of(side):
    """A quién pertenece una costa: el estado de México o el país"""
    return STATE_NAMES[side[1]] if side[0] == 'MX' else side[0]


def build_arcs(segments):
    """Une los tramos en líneas que solo se cortan donde se cruzan con otra: [(clase, dueños, puntos)]"""
    def tag(one, two):
        kind = kind_of(one, two)
        if kind in ('coast', 'nearCoast'): return kind, ((one or two)[0], owner_of(one or two))
        if kind in ('border', 'nearBorder'): return kind, tuple(sorted((one[0], two[0])))
        return kind, None

    tags = [tag(one, two) for _, _, one, two in segments]
    links = collections.defaultdict(list)
    for i, (p, q, *_) in enumerate(segments): links[p].append(i); links[q].append(i)
    nodes = {p for p, around in links.items() if len(around) != 2 or tags[around[0]] != tags[around[1]]}
    used, arcs = set(), []

    def walk(origin, i):
        path, point = [origin], origin
        while True:
            used.add(i)
            p, q = segments[i][:2]
            point = q if point == p else p
            path.append(point)
            if point in nodes or point == origin: return path
            i = next(j for j in links[point] if j != i)

    for origin in nodes:
        for i in links[origin]:
            if i not in used: arcs.append((*tags[i], np.array(walk(origin, i))))
    for i, segment in enumerate(segments):
        if i not in used: arcs.append((*tags[i], np.array(walk(segment[0], i))))
    return arcs


def zone_of(points):
    """Qué tan cerca se ve una línea: de ahí depende cuánto detalle lleva"""
    west, south, east, north = NEARBY
    inside = (points[:, 0] > west) & (points[:, 0] < east) & (points[:, 1] > south) & (points[:, 1] < north)
    return 'nearby' if inside.any() else 'far'


def simplify(points, tolerance):
    """Douglas-Peucker en la proyección del mapa; los extremos no se mueven"""
    flat = np.c_[points[:, 0] * MAP_COS, points[:, 1]]
    keep = np.zeros(len(points), bool)
    keep[[0, -1]] = True
    pending = [(0, len(points) - 1)]
    if (points[0] == points[-1]).all() and len(points) > 3:  # línea cerrada: se parte en su punto más lejano
        far = int(np.hypot(*(flat - flat[0]).T).argmax())
        keep[far] = True
        pending = [(0, far), (far, len(points) - 1)]
    while pending:
        i, j = pending.pop()
        if j - i < 2: continue
        base, chord = flat[i], flat[j] - flat[i]
        size = chord @ chord
        offset = flat[i + 1:j] - base
        along = np.clip(offset @ chord / size, 0, 1)[:, None] if size else 0
        distance = np.hypot(*(offset - along * chord).T)
        k = int(distance.argmax())
        if distance[k] > tolerance:
            keep[i + 1 + k] = True
            pending += [(i, i + 1 + k), (i + 1 + k, j)]
    return points[keep]


def rings_of(arcs, kinds):
    """Anillos que forman las líneas elegidas, como listas de números de línea (~i si va al revés)"""
    ends = collections.defaultdict(list)
    for i in kinds:
        ends[tuple(arcs[i][2][0])].append(i)
        ends[tuple(arcs[i][2][-1])].append(i)
    used, rings = set(), []
    for origin in kinds:
        if origin in used: continue
        used.add(origin)
        ring, start, point = [origin], tuple(arcs[origin][2][0]), tuple(arcs[origin][2][-1])
        while point != start:
            i = next(j for j in ends[point] if j not in used)
            used.add(i)
            forward = tuple(arcs[i][2][0]) == point
            ring.append(i if forward else ~i)
            point = tuple(arcs[i][2][-1 if forward else 0])
        rings.append(ring)
    return rings


def ring_points(arcs, ring):
    return np.concatenate([(arcs[i][2] if i >= 0 else arcs[~i][2][::-1])[:-1] for i in ring])


# ---------------------------------------------------------------------------
# Lagos y lagunas
# ---------------------------------------------------------------------------

def read_lakes():
    with open(f'{SRC}/ne/ne_10m_lakes.geojson', encoding='utf-8') as file:
        features = json.load(file)['features']
    lakes = []
    for feature in features:
        geometry = feature['geometry']
        for polygon in [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']:
            ring = np.array([p[:2] for p in polygon[0]])
            if ring[:, 0].min() > -170 and ring[:, 0].max() < -30: lakes.append((feature['properties'].get('scalerank') or 0, ring))
    return lakes


def coastal_lagoons(mexico_rings, provinces, lakes):
    """
    Lagunas costeras de México (Términos, Madre, Superior…): el INEGI las cuenta como tierra de los municipios y
    Natural Earth como mar o lago. Sale de comparar los dos mapas pintados en una cuadrícula de unos 300 m
    """
    west, south, east, north, cell = -118.6, 14.4, -86.5, 32.8, 0.003
    size = (int((east - west) / cell), int((north - south) / cell))

    def paint(rings):
        image = Image.new('1', size)
        draw = ImageDraw.Draw(image)
        for ring in rings: draw.polygon(list(zip((ring[:, 0] - west) / cell, (north - ring[:, 1]) / cell)), fill=1)
        return np.asarray(image)

    land = paint(mexico_rings)
    dry = paint([ring for country, _, rings in provinces if country in MAIN_COUNTRIES or country == 'US' for ring in rings])
    # Laguna Madre viene en el archivo de lagos; los lagos de tierra adentro se dibujan aparte, con su propia forma
    near_coast = [ring for _, ring in lakes if -98.2 < ring[:, 0].mean() < -97 and 22 < ring[:, 1].mean() < 26.2]
    water = land & (~dry | paint(near_coast))
    disk = np.hypot(*np.mgrid[-4:5, -4:5]) <= 4.2
    wide = ndimage.binary_opening(water, disk)  # las orillas que no coinciden dejan tiras angostas: se quitan
    labels, count = ndimage.label(wide)
    row_km2 = (cell * KM_PER_DEG) ** 2 * np.cos(np.radians(north - (np.arange(size[1]) + 0.5) * cell))
    area = np.bincount(labels.ravel(), np.broadcast_to(row_km2[:, None], labels.shape).ravel(), count + 1)
    big = np.flatnonzero(area > 22)
    big = big[big > 0]
    from matplotlib.figure import Figure
    lagoons = []
    for k, box in enumerate(ndimage.find_objects(labels), 1):
        if k not in big: continue
        rows, cols = (slice(max(0, s.start - 12), s.stop + 12) for s in box)
        shape = ndimage.binary_dilation(labels[rows, cols] == k, disk) & water[rows, cols]
        # No llega hasta la costa del INEGI: queda la barra de arena que separa la laguna del mar
        shape &= ndimage.binary_erosion(land[rows, cols], np.ones((3, 3)))
        soft = ndimage.gaussian_filter(shape.astype(float), 1.1)
        lines = Figure().subplots().contour(soft, [0.5]).allsegs[0]
        for line in lines:
            ring = np.c_[west + (cols.start + line[:, 0] + 0.5) * cell, north - (rows.start + line[:, 1] + 0.5) * cell]
            if len(ring) > 8 and km2(ring) > 12: lagoons.append(np.vstack([ring, ring[:1]]) if (ring[0] != ring[-1]).any() else ring)
    return lagoons


# ---------------------------------------------------------------------------
# Archivos
# ---------------------------------------------------------------------------

def quantize(points):
    """Enteros en milésimas de grado, sin puntos repetidos"""
    grid = np.round(points / SCALE).astype(int)
    return grid[np.r_[True, (np.diff(grid, axis=0) != 0).any(1)]]


def geography():
    provinces = read_provinces()
    segments = merge_maps(close_slits(mexico_segments()), close_slits(province_segments(provinces)))
    arcs = build_arcs(segments)
    lakes = read_lakes()

    is_main = lambda country: country in MAIN_COUNTRIES
    outline = {
        'main': [i for i, (kind, who, _) in enumerate(arcs) if kind == 'coast' or (kind == 'border' and sum(map(is_main, who)) == 1)],
        'near': [i for i, (kind, who, _) in enumerate(arcs) if kind == 'nearCoast' or (kind == 'border' and sum(map(is_main, who)) == 1)],
    }
    land, dropped = {}, set()
    for group, members in outline.items():
        land[group] = []
        for ring in rings_of(arcs, members):
            points = ring_points(arcs, ring)
            zone = 'main' if group == 'main' else zone_of(points)
            if km2(points) >= MIN_ISLAND_KM2[zone]: land[group].append(ring)
            else: dropped.update(i if i >= 0 else ~i for i in ring)

    main_land = Path(max((ring_points(arcs, r) for r in land['main']), key=len))
    lagoons = coastal_lagoons([ring_points(arcs, r) for r in land['main']], provinces, lakes)
    west, south, east, north = NEARBY
    water = [('main', ring) for ring in lagoons]
    for rank, ring in lakes:
        x, y = ring.mean(0)
        if -98.2 < x < -97 and 22 < y < 26.2: continue  # ya está entre las lagunas costeras
        if main_land.contains_point((x, y)): water.append(('main', ring))
        elif km2(ring) > (250 if west < x < east and south < y < north else 6000): water.append((zone_of(ring), ring))

    out, number = [], {}
    objects = collections.defaultdict(list)
    for i, (kind, who, points) in enumerate(arcs):
        if i in dropped: continue
        zone = 'main' if kind in ('coast', 'border', 'state', 'district') else zone_of(points)
        line = quantize(simplify(points, TOLERANCE_DEG[zone]))
        if len(line) < 2: line = np.vstack([line, line])
        number[i] = len(out)
        objects[kind].append((who, len(out)))
        out.append(line)
    lines = lambda kind: {'type': 'MultiLineString', 'arcs': [[n] for _, n in objects[kind]]}

    def coasts(kind):
        groups = collections.defaultdict(list)
        for (country, owner), n in objects[kind]: groups[country, owner].append([n])
        return [{'type': 'MultiLineString', 'properties': {'country': c, 'name': o}, 'arcs': a} for (c, o), a in sorted(groups.items())]

    renumber = lambda ring: [number[i] if i >= 0 else ~number[~i] for i in ring]
    polygons = {group: {'type': 'MultiPolygon', 'arcs': [[renumber(r)] for r in rings]} for group, rings in land.items()}
    lake_arcs = {'main': [], 'near': []}
    for zone, ring in water:
        if (ring[0] != ring[-1]).any(): ring = np.vstack([ring, ring[:1]])
        line = quantize(simplify(ring, TOLERANCE_DEG[zone]))
        if len(line) < 4: continue
        lake_arcs['main' if zone == 'main' else 'near'].append([[len(out)]])
        out.append(line)
    topology = {
        'type': 'Topology',
        'transform': {'scale': [SCALE, SCALE], 'translate': [0, 0]},
        'objects': {
            'land': polygons['main'], 'nearLand': polygons['near'],
            'lakes': {'type': 'MultiPolygon', 'arcs': lake_arcs['main']}, 'nearLakes': {'type': 'MultiPolygon', 'arcs': lake_arcs['near']},
            'coast': {'type': 'GeometryCollection', 'geometries': coasts('coast')},
            'nearCoast': {'type': 'GeometryCollection', 'geometries': coasts('nearCoast')},
            **{kind: lines(kind) for kind in ('border', 'state', 'district', 'nearBorder')},
        },
        'arcs': [np.vstack([line[:1], np.diff(line, axis=0)]).tolist() for line in out],
    }
    with open(f'{OUT}/geography.json', 'w', encoding='utf-8') as file: json.dump(topology, file, separators=(',', ':'), ensure_ascii=False)
    counts = {k: sum(len(out[n]) for _, n in v) for k, v in objects.items()}
    print('geography.json:', len(out), 'líneas,', sum(map(len, out)), 'puntos', counts, '| lagunas', len(lagoons), 'lagos', len(lake_arcs['main']), len(lake_arcs['near']))


# Qué tan oscuro es el mar según su profundidad en metros: 0 junto a la costa, 255 en las fosas. El monitor le pone los
# colores (SEA_SHADES en map-layers.js)
SEA_SHADE = [
    (150, 0), (350, 27), (750, 43), (1250, 71), (1750, 87), (2250, 103), (2750, 119), (3250, 141), (3750, 152), (4250, 179),
    (4750, 195), (5250, 206), (5750, 212), (6500, 222), (7500, 239), (8500, 255),
]


def sea_floor(source, name, blur, quality):
    with open(f'{SRC}/noaa/{source}.dods', 'rb') as file: raw = file.read()
    start = raw.index(b'\nData:\n') + 7
    rows, cols = [int(n) for n in re.findall(r'= (\d+)\]', raw[:start].decode())[:2]]
    height = np.frombuffer(raw, '>f4', rows * cols, start + 8).reshape(rows, cols)[::-1]  # viene de sur a norte
    depth = ndimage.gaussian_filter(np.maximum(0, -height.astype(float)), blur, mode='nearest')
    shade = np.interp(depth, *zip(*SEA_SHADE)).round().astype('u1')
    Image.fromarray(shade).save(f'{OUT}/{name}.webp', quality=quality, method=6)
    print(f'{name}.webp:', cols, 'x', rows)


if __name__ == '__main__':
    geography()
    sea_floor('mexico', 'sea-floor', 1.2, 90)
    sea_floor('mundo', 'sea-floor-world', 0.6, 90)
