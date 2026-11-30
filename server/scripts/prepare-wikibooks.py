#!/usr/bin/env python3
"""Prepare simplified Chinese display text, keeping downloaded revisions intact.

Install the optional build tool in the ignored project data directory:
python -m pip install --target server/data/catalog-tools opencc-python-reimplemented==0.1.7
This is a catalog build dependency only; the running server needs no Python.
"""
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
TOOLS = ROOT / 'server/data/catalog-tools'
sys.path.insert(0, str(TOOLS))
try:
    from opencc import OpenCC
except ImportError:
    raise SystemExit('Install opencc-python-reimplemented==0.1.7 into server/data/catalog-tools first.')

catalog = ROOT / 'server/catalog/wikibooks'
converter = OpenCC('t2s')
raw = catalog / 'raw/pages.json'
pages = json.loads(raw.read_text(encoding='utf-8'))
for page in pages:
    if hashlib.sha256(page['text'].encode('utf-8')).hexdigest() != page['sha256']:
        raise SystemExit(f'Source hash mismatch: {page["pageid"]}')
    page['simplifiedTitle'] = converter.convert(page['title'])
    page['simplifiedText'] = converter.convert(page['text'])
    page['simplifiedCategories'] = [converter.convert(value) for value in page['categories']]

names = {page['title'].split('/', 1)[1] for page in pages}
database = ROOT / 'server/data/recipes.db'
if database.exists():
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as connection:
        names.update(row[0] for row in connection.execute('SELECT name FROM recipes'))
aliases = {
    '蕃茄炒蛋': '番茄炒蛋', '西红柿炒鸡蛋': '番茄炒蛋',
    '西红柿炒蛋': '番茄炒蛋', '番茄炒鸡蛋': '番茄炒蛋', '番茄鸡蛋': '番茄炒蛋',
    '蛤蛎蒸蛋': '蛤蜊蒸蛋',
}
mapping = {}
for name in sorted(names):
    simplified = converter.convert(name).strip()
    mapping[name] = aliases.get(simplified, simplified)

def write(name, value):
    (catalog / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

write('prepared-pages.json', pages)
write('name-normalization.json', {
    'converter': 'OpenCC t2s / opencc-python-reimplemented 0.1.7',
    'rawPagesSha256': hashlib.sha256(raw.read_bytes()).hexdigest(),
    'aliases': aliases, 'names': mapping,
})
print(json.dumps({'preparedPages': len(pages), 'normalizedNames': len(mapping)}))
