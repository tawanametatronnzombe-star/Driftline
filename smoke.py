#!/usr/bin/env python3
"""Pre-release check: python3 tools/smoke.py
Calls every outside service Driftline relies on, from YOUR network, and prints PASS or FAIL for each.
Needs Python 3.8+ and internet. Nothing is installed or sent anywhere except the test requests below."""
import json, socket, sys, time, urllib.request, urllib.error, urllib.parse
UA = {'User-Agent': 'Driftline-smoke/1.0'}
def get(url, data=None, headers=None, method=None, timeout=15):
    req = urllib.request.Request(url, data=data, headers=dict(UA, **(headers or {})), method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, r.read(4000)
def tcp(host, port):
    socket.create_connection((host, port), timeout=8).close(); return 200, b''
tests = [
 ('Pollinations openai-fast (chat)', lambda: get('https://text.pollinations.ai/openai', json.dumps({'model': 'openai-fast', 'messages': [{'role': 'user', 'content': 'Say OK'}], 'max_tokens': 5}).encode(), {'Content-Type': 'application/json'})),
 ('Pollinations openai (chat)', lambda: get('https://text.pollinations.ai/openai', json.dumps({'model': 'openai', 'messages': [{'role': 'user', 'content': 'Say OK'}], 'max_tokens': 5}).encode(), {'Content-Type': 'application/json'})),
 ('Pollinations model list', lambda: get('https://text.pollinations.ai/models')),
 ('Wikipedia search', lambda: get('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&list=search&srsearch=zimbabwe&srlimit=1')),
 ('Hacker News (Algolia)', lambda: get('https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=1&query=python')),
 ('Open-Meteo geocoding', lambda: get('https://geocoding-api.open-meteo.com/v1/search?count=1&name=Harare')),
 ('Open-Meteo forecast', lambda: get('https://api.open-meteo.com/v1/forecast?latitude=-17.8&longitude=31.0&current=temperature_2m')),
 ('Open Trivia DB', lambda: get('https://opentdb.com/api.php?amount=1&type=multiple')),
 ('DuckDuckGo instant answers', lambda: get('https://api.duckduckgo.com/?q=zimbabwe&format=json&no_html=1')),
 ('r.jina.ai page reader', lambda: get('https://r.jina.ai/https://example.com')),
 ('allorigins proxy (fallback)', lambda: get('https://api.allorigins.win/raw?url=' + urllib.parse.quote('https://example.com'))),
 ('ntfy.sh', lambda: get('https://ntfy.sh/v1/health')),
 ('Supabase project', lambda: get('https://jshdfmuyktqogsklpecr.supabase.co/rest/v1/', headers={'apikey': 'public-check'})),
 ('PeerJS TURN eu-0 (TCP 3478)', lambda: tcp('eu-0.turn.peerjs.com', 3478)),
 ('PeerJS TURN us-0 (TCP 3478)', lambda: tcp('us-0.turn.peerjs.com', 3478)),
 ('Open Relay TURN (TCP 443)', lambda: tcp('openrelay.metered.ca', 443)),
 ('Hugging Face: offline AI small', lambda: get('https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/resolve/main/tokenizer.json', headers={'Range': 'bytes=0-64'})),
 ('Hugging Face: offline AI better', lambda: get('https://huggingface.co/HuggingFaceTB/SmolLM2-360M-Instruct/resolve/main/tokenizer.json', headers={'Range': 'bytes=0-64'})),
 ('Hugging Face: voices (Kokoro)', lambda: get('https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/tokenizer.json', headers={'Range': 'bytes=0-64'})),
 ('Hugging Face: listening (Whisper)', lambda: get('https://huggingface.co/onnx-community/whisper-tiny.en/resolve/main/tokenizer.json', headers={'Range': 'bytes=0-64'})),
 ('jsDelivr: transformers.js', lambda: get('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1', headers={'Range': 'bytes=0-64'})),
 ('jsDelivr: kokoro-js', lambda: get('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/+esm', headers={'Range': 'bytes=0-64'})),
 ('Google Fonts', lambda: get('https://fonts.googleapis.com/css2?family=Fredoka:wght@400&display=swap')),
]
bad = 0
for name, fn in tests:
    t = time.time()
    try:
        code, _ = fn(); ok = code < 400; note = 'HTTP %s' % code
    except urllib.error.HTTPError as e:
        ok = e.code in (401, 403) and 'Supabase' in name; note = 'HTTP %s' % e.code
    except Exception as e:
        ok = False; note = type(e).__name__ + ': ' + str(e)[:60]
    bad += 0 if ok else 1
    print('%-4s %-38s %s (%.1fs)' % ('PASS' if ok else 'FAIL', name, note, time.time() - t))
print('\n%d of %d passed' % (len(tests) - bad, len(tests)))
sys.exit(1 if bad else 0)
