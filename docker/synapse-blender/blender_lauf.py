# Blender-Bruecke Stufe 0: feste Operationen (info | vorschau | export) INNERHALB von Blender (-b).
# Aufruf (nur durch den Runner, fester Befehl): blender -b --factory-startup --disable-autoexec --python /opt/synapse/blender_lauf.py -- /arbeit/auftrag.json
# Das Skript fuehrt KEINEN Text eines Agenten aus: der Auftrag ist geprueftes JSON (core blender-bruecke.ts), Pfade sind fest (/arbeit, /ausgabe).
# Ergebnis: <ausgabe>/ergebnis.json (immer, auch bei Fehler) plus Ausgabedateien. Exit 0 = ok, 2 = Fehler (Text in ergebnis.json).
import bpy, sys, os, json, time, math, traceback

START = time.time()
MAX_OBJEKTE = 2000


def lies_auftrag():
    argv = sys.argv
    return json.load(open(argv[argv.index('--') + 1], encoding='utf-8'))


def schreibe_ergebnis(a, erg):
    erg['dauer_s'] = round(time.time() - START, 2)
    erg['blender'] = bpy.app.version_string
    os.makedirs(a['ausgabe'], exist_ok=True)
    with open(os.path.join(a['ausgabe'], 'ergebnis.json'), 'w', encoding='utf-8') as f:
        json.dump(erg, f, ensure_ascii=False, indent=1)


def datei_info(pfad):
    return {'name': os.path.basename(pfad), 'bytes': os.path.getsize(pfad)}


def oeffne(a):
    ende = a['endung']
    ein = a['eingabe']
    if ende == '.blend':
        bpy.ops.wm.open_mainfile(filepath=ein, load_ui=False)
        return
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import_wege = {
        '.fbx': lambda: bpy.ops.import_scene.fbx(filepath=ein),
        '.glb': lambda: bpy.ops.import_scene.gltf(filepath=ein),
        '.gltf': lambda: bpy.ops.import_scene.gltf(filepath=ein),
        '.obj': lambda: bpy.ops.wm.obj_import(filepath=ein),
        '.stl': lambda: bpy.ops.wm.stl_import(filepath=ein),
        '.ply': lambda: bpy.ops.wm.ply_import(filepath=ein),
        '.dae': lambda: bpy.ops.wm.collada_import(filepath=ein),
        '.usd': lambda: bpy.ops.wm.usd_import(filepath=ein),
        '.usda': lambda: bpy.ops.wm.usd_import(filepath=ein),
        '.usdc': lambda: bpy.ops.wm.usd_import(filepath=ein),
        '.usdz': lambda: bpy.ops.wm.usd_import(filepath=ein),
    }
    weg = import_wege.get(ende)
    if weg is None:
        raise RuntimeError('kein Import fuer ' + ende)
    try:
        weg()
    except AttributeError as e:
        raise RuntimeError('Importer fuer ' + ende + ' fehlt in diesem Blender: ' + str(e))


def szene():
    return bpy.context.scene


def objekte():
    return list(szene().objects)


def info(a):
    s = szene()
    obj = objekte()
    arten = {}
    for o in obj:
        arten[o.type] = arten.get(o.type, 0) + 1
    liste = []
    for o in obj[:MAX_OBJEKTE]:
        liste.append({
            'name': o.name, 'typ': o.type, 'eltern': o.parent.name if o.parent else None,
            'masse': [round(v, 4) for v in o.dimensions], 'ort': [round(v, 4) for v in o.location],
            'sichtbar_render': not o.hide_render,
        })
    return {
        'szene': s.name, 'frame_start': s.frame_start, 'frame_ende': s.frame_end, 'fps': s.render.fps,
        'render_engine': s.render.engine, 'aufloesung': [s.render.resolution_x, s.render.resolution_y],
        'kamera': s.camera.name if s.camera else None,
        'kameras': [o.name for o in obj if o.type == 'CAMERA'],
        'objekte_gesamt': len(obj), 'objekte_nach_art': arten, 'objekte': liste, 'objekte_gekappt': len(obj) > MAX_OBJEKTE,
        'materialien': [m.name for m in bpy.data.materials][:500], 'sammlungen': [c.name for c in bpy.data.collections][:500],
        'bilder': [os.path.basename(i.filepath) if i.filepath else i.name for i in bpy.data.images][:500],
        'animationen': len(bpy.data.actions),
    }


def umfang():
    """Achsenparallele Huelle aller Mesh-/Kurvenobjekte (Weltkoordinaten) fuer die automatische Kamera."""
    kleinst = [1e30] * 3
    groesst = [-1e30] * 3
    gefunden = False
    from mathutils import Vector
    for o in objekte():
        if o.type not in ('MESH', 'CURVE', 'SURFACE', 'META', 'FONT') or o.hide_render:
            continue
        for ecke in o.bound_box:
            p = o.matrix_world @ Vector(ecke)
            for i in range(3):
                kleinst[i] = min(kleinst[i], p[i])
                groesst[i] = max(groesst[i], p[i])
            gefunden = True
    return (kleinst, groesst) if gefunden else None


def kamera_und_licht(a):
    s = szene()
    if a.get('kamera'):
        k = bpy.data.objects.get(a['kamera'])
        if k is None or k.type != 'CAMERA':
            raise RuntimeError('Kamera nicht gefunden: ' + a['kamera'])
        s.camera = k
    u = umfang()
    if s.camera is None:
        if u is None:
            raise RuntimeError('keine renderbaren Objekte und keine Kamera')
        from mathutils import Vector
        mitte = Vector([(u[0][i] + u[1][i]) / 2 for i in range(3)])
        radius = max(max(u[1][i] - u[0][i] for i in range(3)) / 2, 0.01)
        cam = bpy.data.cameras.new('SynapseKamera')
        cam_o = bpy.data.objects.new('SynapseKamera', cam)
        s.collection.objects.link(cam_o)
        abstand = radius * 3.2
        cam_o.location = mitte + Vector((abstand * 0.8, -abstand, abstand * 0.6))
        richtung = mitte - cam_o.location
        cam_o.rotation_euler = richtung.to_track_quat('-Z', 'Y').to_euler()
        s.camera = cam_o
    if not any(o.type == 'LIGHT' for o in objekte()) and not (s.world and s.world.use_nodes and s.world.node_tree and len(s.world.node_tree.nodes) > 1):
        if u is not None:
            licht = bpy.data.lights.new('SynapseSonne', 'SUN')
            licht.energy = 3.0
            lo = bpy.data.objects.new('SynapseSonne', licht)
            s.collection.objects.link(lo)
            lo.rotation_euler = (math.radians(50), 0, math.radians(35))
        if s.world is None:
            s.world = bpy.data.worlds.new('SynapseWelt')
        s.world.use_nodes = True
        bg = s.world.node_tree.nodes.get('Background')
        if bg:
            bg.inputs[0].default_value = (0.35, 0.37, 0.42, 1.0)
            bg.inputs[1].default_value = 1.0


def vorschau(a):
    s = szene()
    if a.get('frame') is not None:
        s.frame_set(int(a['frame']))
    kamera_und_licht(a)
    s.render.resolution_x = a['breite']
    s.render.resolution_y = a['hoehe']
    s.render.resolution_percentage = 100
    s.render.image_settings.file_format = 'PNG'
    s.render.image_settings.color_mode = 'RGBA'
    if a['engine'] == 'workbench':
        s.render.engine = 'BLENDER_WORKBENCH'
    else:
        s.render.engine = 'CYCLES'
        s.cycles.device = 'CPU'
        s.cycles.samples = a['samples']
        s.cycles.use_adaptive_sampling = True
        s.cycles.use_denoising = True
        try:
            s.cycles.denoiser = 'OPENIMAGEDENOISE'
        except Exception:
            pass
        s.cycles.max_bounces = 4
    ziel = os.path.join(a['ausgabe'], 'vorschau.png')
    s.render.filepath = ziel
    os.makedirs(a['ausgabe'], exist_ok=True)
    bpy.ops.render.render(write_still=True)
    if not os.path.exists(ziel):
        raise RuntimeError('Render hat keine Datei geschrieben')
    return {'engine': s.render.engine, 'samples': a['samples'] if a['engine'] != 'workbench' else None, 'breite': a['breite'], 'hoehe': a['hoehe'], 'kamera': s.camera.name if s.camera else None}


def exportiere(a):
    ziel_dir = a['ausgabe']
    os.makedirs(ziel_dir, exist_ok=True)
    nur = bool(a.get('nur_auswahl'))
    if nur:
        # nur_auswahl ohne bestehende Auswahl waere leer: dann alle sichtbaren Objekte
        if not any(o.select_get() for o in objekte()):
            nur = False
    f = a['format']
    ziel = os.path.join(ziel_dir, 'export.' + ('usdc' if f == 'usd' else f))
    if f == 'glb':
        bpy.ops.export_scene.gltf(filepath=ziel, export_format='GLB', use_selection=nur)
    elif f == 'fbx':
        bpy.ops.export_scene.fbx(filepath=ziel, use_selection=nur)
    elif f == 'obj':
        bpy.ops.wm.obj_export(filepath=ziel, export_selected_objects=nur, export_materials=False)
    elif f == 'usd':
        bpy.ops.wm.usd_export(filepath=ziel, selected_objects_only=nur)
    else:
        raise RuntimeError('Exportformat unbekannt: ' + str(f))
    if not os.path.exists(ziel):
        raise RuntimeError('Export hat keine Datei geschrieben')
    return {'format': f, 'nur_auswahl': nur}


MAX_VERWEISE = 2000


def abhaengigkeiten(a):
    """Verweise der .blend auf andere Dateien, ROH wie gespeichert ('//..' = relativ zur .blend, sonst absolut). Es wird nichts gelesen oder geladen;
    der Server loest die Pfade auf und prueft sie (nur dasselbe Projekt, nie absolut folgen). Gepackte Daten und Daten aus verknuepften Bibliotheken zaehlen nicht."""
    verweise = []
    gesamt = [0]

    def ohne_bibliothek(d):
        # R3: Daten aus verknuepften Bibliotheken haben Pfade relativ zur BIBLIOTHEK, nicht zur Hauptdatei: nicht mitzaehlen
        return getattr(d, 'library', None) is None

    def folge(ist_folge):
        # R2: Folgen (Film, Cache, Volumen): Blender nennt nur EINEN Pfad, die uebrigen Dateien fehlen: als nicht unterstuetzt melden
        return {'nicht_unterstuetzt': 'folge'} if ist_folge else None

    def add(art, name, pfad, extra=None):
        if pfad and not pfad.startswith('<'):
            gesamt[0] += 1
            if len(verweise) < MAX_VERWEISE:
                eintrag = {'art': art, 'name': name, 'pfad': pfad[:600]}
                if extra:
                    eintrag.update(extra)
                verweise.append(eintrag)

    for i in bpy.data.images:
        if getattr(i, 'library', None) is None and i.source in ('FILE', 'SEQUENCE', 'MOVIE', 'TILED') and not i.packed_file:
            nu = {'nicht_unterstuetzt': 'bildfolge'} if i.source == 'SEQUENCE' else ({'nicht_unterstuetzt': 'udim'} if i.source == 'TILED' else None)
            add('bild', i.name, i.filepath, nu)
    for l in bpy.data.libraries:
        if getattr(l, 'parent', None) is None:
            add('bibliothek', l.name, l.filepath)
    for s in bpy.data.sounds:
        if getattr(s, 'library', None) is None and not s.packed_file:
            add('ton', s.name, s.filepath)
    for c in bpy.data.movieclips:
        if ohne_bibliothek(c):
            add('film', c.name, c.filepath, folge(getattr(c, 'source', 'MOVIE') == 'SEQUENCE'))
    for c in bpy.data.cache_files:
        if ohne_bibliothek(c):
            add('cache', c.name, c.filepath, folge(bool(getattr(c, 'is_sequence', False))))
    for f in bpy.data.fonts:
        if getattr(f, 'library', None) is None and not f.packed_file:
            add('schrift', f.name, f.filepath)
    for v in bpy.data.volumes:
        if ohne_bibliothek(v):
            add('volumen', v.name, v.filepath, folge(bool(getattr(v, 'is_sequence', False))))
    return {'verweise': verweise, 'gesamt': gesamt[0], 'gekappt': gesamt[0] > MAX_VERWEISE}


def main():
    a = lies_auftrag()
    erg = {'operation': a['operation'], 'ok': False, 'fehler': None, 'dateien': []}
    code = 0
    try:
        oeffne(a)
        if a['operation'] == 'info':
            erg['info'] = info(a)
            os.makedirs(a['ausgabe'], exist_ok=True)
            with open(os.path.join(a['ausgabe'], 'info.json'), 'w', encoding='utf-8') as f:
                json.dump(erg['info'], f, ensure_ascii=False, indent=1)
        elif a['operation'] == 'vorschau':
            erg['vorschau'] = vorschau(a)
        elif a['operation'] == 'export':
            erg['export'] = exportiere(a)
        elif a['operation'] == 'abhaengigkeiten':
            erg['abhaengigkeiten'] = abhaengigkeiten(a)
        else:
            raise RuntimeError('Operation unbekannt: ' + str(a['operation']))
        erg['ok'] = True
    except Exception as e:  # Fehlertext ohne Pfade des Hosts: Container-Pfade sind fest
        erg['fehler'] = str(e)[:500]
        erg['spur'] = traceback.format_exc()[-1500:]
        code = 2
    for name in sorted(os.listdir(a['ausgabe'])) if os.path.isdir(a['ausgabe']) else []:
        if name != 'ergebnis.json':
            erg['dateien'].append(datei_info(os.path.join(a['ausgabe'], name)))
    schreibe_ergebnis(a, erg)
    sys.exit(code)


main()
