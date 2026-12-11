"""Shared source credits for private model derivatives."""
import hashlib
import json
from pathlib import Path

SOURCES = Path('assets/local/morph-sources')
REGISTRY = json.loads(Path(__file__).with_name('sources.json').read_text(encoding='utf-8-sig'))

def source_path(name):
    return SOURCES / name / REGISTRY[name]['original']

def sha(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()

def credit(name, changes, donor_face=None):
    source = dict(REGISTRY[name], name=name, changes=changes, sourceSha256=sha(source_path(name)))
    if donor_face is not None:
        source['donorFaceSha256'] = sha(donor_face)
    return {'copyright': name + ' by ' + source['author'], 'source': source}
