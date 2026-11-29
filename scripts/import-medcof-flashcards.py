"""Convert the corrected MedCof export into a private planner ZIP."""

import argparse
import hashlib
import html
import json
import re
import sqlite3
import tempfile
import zipfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from urllib.parse import unquote

from playwright.sync_api import sync_playwright


TEMPLATE_HASH = "a6cf7dead41078c633c84750562c40eebb5a5d0d9e3a18368f38468b0a423847"
IMAGE = re.compile(r'(<img\b[^>]*?\bsrc\s*=\s*)(["\'])(.*?)\2', re.I | re.S)


def render_face(template, fields):
    for name, value in fields.items():
        section = r'{{#' + re.escape(name) + r'}}(.*?){{/' + re.escape(name) + r'}}'
        template = re.sub(section, lambda match: match[1] if value else '', template, flags=re.S)
    return re.sub(r'{{([^{}]+)}}', lambda match: fields.get(match[1], ''), template)


def convert(source, schedule, destination):
    lessons = {(item['block'], item['order']): item for item in schedule['items']}
    with tempfile.TemporaryDirectory() as work, zipfile.ZipFile(source) as anki:
        database = Path(anki.extract('collection.anki2', work))
        with closing(sqlite3.connect(database)) as connection:
            models, decks = map(json.loads, connection.execute('select models, decks from col').fetchone())
            rows = connection.execute('''
                select notes.guid, notes.mid, notes.tags, notes.flds, cards.did, cards.ord
                from cards join notes on notes.id = cards.nid order by cards.id
            ''').fetchall()
        media = {name: index for index, name in json.loads(anki.read('media')).items()}
        groups = defaultdict(list)
        scripts = {}
        fields_by_model = {}
        for guid, mid, tags, raw, did, ordinal in rows:
            model = models[str(mid)]
            if mid not in fields_by_model:
                fields_by_model[mid] = [item['name'] for item in model['flds']]
            template = model['tmpls'][ordinal]
            front_template = template['qfmt']
            back_template, script = re.split(r'<script>|</script>', template['afmt'])[:2]
            script_hash = hashlib.sha256(script.encode()).hexdigest()
            if script_hash != TEMPLATE_HASH:
                raise ValueError('Modelo de resposta diferente do export corrigido.')
            scripts[script_hash] = script
            deck = decks[str(did)]['name']
            match = re.search(r'::Semana (\d+) [^:]+::(\d+) - ', deck)
            key = tuple(map(int, match.groups())) if match else ()
            if key not in lessons:
                raise ValueError(f'Baralho sem aula correspondente: {deck}')
            fields = dict(zip(fields_by_model[mid], raw.split('\x1f'), strict=True))
            identifier = hashlib.sha256(f'{guid}:{ordinal}'.encode()).hexdigest()[:32]
            groups[key].append({
                'id': f'medcof-{key[0]:02d}-{key[1]:02d}-{identifier}',
                'front': render_face(front_template, fields),
                'back': render_face(back_template, fields),
                'tags': tags.split(), 'importDeck': deck,
            })
        manifest = {
            'version': 1, 'id': 'medcof-2026-revisao-ampliada',
            'title': 'MedCof 2026 · Revisão ampliada', 'source': source.name,
            'cardCount': len(rows), 'lessonCount': len(groups), 'lessons': [],
        }
        temporary = destination.with_suffix('.working.zip')
        try:
            with sync_playwright() as playwright, zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED, compresslevel=3) as output:
                browser = playwright.chromium.launch(channel='chrome')
                context = browser.new_context(offline=True, service_workers='block')
                page = context.new_page()
                page.set_content('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'none\'">')
                # First render the verified inline-cloze template. The exported
                # faces never contain executable code from the Anki template.
                page.evaluate(f'() => {{ window.renderMedcofAnswer = () => {{ {scripts[TEMPLATE_HASH]} }}; }}')
                cached_media = {}

                def replace_image(match):
                    name = unquote(html.unescape(match[3]))
                    if name not in cached_media:
                        contents = anki.read(media[name])
                        suffix = Path(name).suffix.lower()
                        path = f'media/{hashlib.sha256(contents).hexdigest()}{suffix}'
                        if path not in output.NameToInfo:
                            output.writestr(path, contents, compress_type=zipfile.ZIP_STORED)
                        cached_media[name] = path
                    return f'{match[1]}"{cached_media[name]}"'

                for (block, order), cards in sorted(groups.items()):
                    faces = page.evaluate('''faces => faces.map(face => {
                        document.body.innerHTML = face;
                        window.renderMedcofAnswer();
                        for (const node of document.querySelectorAll('.medcof-preenchida')) {
                            node.style.fontWeight = 'bold';
                        }
                        return document.body.innerHTML;
                    })''', [card['back'] for card in cards])
                    for card, face in zip(cards, faces, strict=True):
                        card['front'] = IMAGE.sub(replace_image, card['front'])
                        card['back'] = IMAGE.sub(replace_image, face)
                    key = f'{block:02d}-{order:02d}'
                    path = f'topics/{key}.json'
                    output.writestr(path, json.dumps({'cards': cards}, ensure_ascii=False))
                    manifest['lessons'].append({
                        'key': key, 'block': block, 'lessonOrder': order,
                        'title': lessons[block, order]['topic'], 'cardCount': len(cards), 'file': path,
                    })
                output.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False))
                browser.close()
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    print(f"{manifest['cardCount']} cards, {manifest['lessonCount']} aulas, {len(cached_media)} imagens")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--schedule', type=Path, default=Path('official_schedule.json'))
    args = parser.parse_args()
    convert(args.source, json.loads(args.schedule.read_text(encoding='utf-8-sig')), args.destination)
