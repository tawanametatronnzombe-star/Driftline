#!/usr/bin/env python3
"""One command to release: python3 tools/bump.py 7.5.0
Writes the same version into version.json, sw.js (cache name) and index.html (script and stylesheet addresses),
so every cache is replaced and every user receives the new code. Run it from the repo root."""
import re, sys, json, pathlib
if len(sys.argv) != 2 or not re.fullmatch(r'\d+\.\d+\.\d+', sys.argv[1]):
    sys.exit('usage: python3 tools/bump.py 7.5.0')
v = sys.argv[1]; root = pathlib.Path(__file__).resolve().parent.parent
def edit(name, fn):
    p = root / name; s = p.read_text(encoding='utf-8'); n = fn(s)
    if n == s: print('unchanged', name)
    p.write_text(n, encoding='utf-8'); print('updated  ', name)
(root / 'version.json').write_text(json.dumps({'version': v}) .replace('{', '{ ').replace('}', ' }') + '\n'); print('updated   version.json')
edit('sw.js', lambda s: re.sub(r"const VERSION = '[^']+';", "const VERSION = '%s';" % v, s, count=1))
def idx(s):
    s = re.sub(r'window\.DL_BUILD="[^"]+"', 'window.DL_BUILD="%s"' % v, s, count=1)
    return re.sub(r'styles\.css\?v=[0-9.]+', 'styles.css?v=%s' % v, s, count=1)
edit('index.html', idx)
print('Version is now', v, '. Upload version.json, sw.js, index.html and whatever you changed.')
