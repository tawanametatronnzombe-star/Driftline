/* Driftline offline packs. Everything here downloads onto the person's own device when they ask for it,
   then runs without internet. Loaded after app.js and uses its globals (Settings, LS, toast, Call, PipCall...). */
"use strict";
(function(){
  var A = window.DlApp; if (!A) return;
  var LS = A.LS, state = A.state, Call = A.Call, PipCall = A.PipCall, toast = A.toast, saveSettings = A.saveSettings, edById = A.edById, svgClose = A.svgClose, bindModalClose = A.bindModalClose, copyText = A.copyText;
  var Settings = new Proxy({}, { get:function(_, k){ return A.Settings[k]; }, set:function(_, k, v){ A.Settings[k] = v; return true; } });
  var audioCtx = null;
  var TF_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1';
  var KO_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/+esm';
  var EMOJI_CSS = 'https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=swap';
  var VOICES = [['af_heart','Heart','US woman, warm'],['af_bella','Bella','US woman, bright'],['af_nicole','Nicole','US woman, soft'],['af_sky','Sky','US woman, light'],['am_michael','Michael','US man, steady'],['am_fenrir','Fenrir','US man, deep'],['bf_emma','Emma','UK woman, clear'],['bm_george','George','UK man, calm']];
  var PACKS = [
    { id:'llm_s', title:'Offline AI', size:'about 200 MB', model:'HuggingFaceTB/SmolLM2-135M-Instruct', key:'SmolLM2-135M', dtype:'q4', desc:'Eddies and Pip keep answering with no internet. It is a small model, so replies are short and simple.' },
    { id:'llm_b', title:'Offline AI, better', size:'about 420 MB', model:'HuggingFaceTB/SmolLM2-360M-Instruct', key:'SmolLM2-360M', dtype:'q4', desc:'A larger model that follows instructions and keeps a character more reliably. Needs a newer phone.' },
    { id:'tts', title:'Offline voices', size:'about 100 MB', model:'onnx-community/Kokoro-82M-v1.0-ONNX', key:'Kokoro-82M', dtype:'q8', desc:'Eight natural voices that read replies aloud and speak on Pip calls, with or without a connection. Each Eddy gets its own voice.' },
    { id:'stt', title:'Offline listening', size:'about 45 MB', model:'onnx-community/whisper-tiny.en', key:'whisper-tiny.en', dtype:'q8', desc:'Turns voice notes into text and lets Pip hear you on a call without internet. English.' },
    { id:'emoji', title:'Emoji style', size:'about 10 MB', key:'emoji', desc:'The same colourful emoji on every phone and computer, kept on this device.' }
  ];
  var pack = function(id){ return PACKS.filter(function(p){ return p.id === id; })[0]; };
  var rec = function(){ return LS.get('dl.packs', {}) || {}; };
  var ready = function(id){ return !!rec()[id]; };
  var mem = {}, loading = {}, job = {}, lastErr = {};
  var mb = function(b){ return b >= 1048576 ? (b / 1048576).toFixed(b > 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; };
  var hash = function(s){ var h = 0; s = String(s); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
  var T = null, K = null;
  function tf(){ if (T) return Promise.resolve(T); return import(TF_URL).then(function(m){ T = m; try{ T.env.allowLocalModels = true; T.env.localModelPath = new URL('models/', document.baseURI).href; T.env.useBrowserCache = true; }catch(e){} return T; }); }

  function tracker(id){
    var files = {};
    return function(p){
      if (!p || !p.file) return;
      var f = files[p.file] || (files[p.file] = { l:0, t:0 });
      if (p.total) f.t = p.total;
      if (typeof p.loaded === 'number') f.l = p.loaded;
      if (p.status === 'done') f.l = f.t || f.l;
      var l = 0, t = 0; for (var k in files){ l += files[k].l; t += files[k].t; }
      if (job[id]){ job[id].loaded = l; job[id].total = t; paint(); }
    };
  }

  /* ---- loaders: each returns a ready-to-use model, reading from the on-device cache after the first download ---- */
  function loadLLM(id, cb){
    var P = pack(id);
    return tf().then(function(M){
      var go = function(dev){ return M.pipeline('text-generation', P.model, { dtype:P.dtype, device:dev, progress_callback:cb }); };
      return (navigator.gpu ? go('webgpu').catch(function(){ return go('wasm'); }) : go('wasm'));
    });
  }
  function loadSTT(id, cb){ var P = pack('stt'); return tf().then(function(M){ return M.pipeline('automatic-speech-recognition', P.model, { dtype:P.dtype, device:'wasm', progress_callback:cb }); }); }
  function loadTTS(id, cb){
    var P = pack('tts');
    return import(KO_URL).then(function(m){ K = m; try{ if (K.env){ K.env.allowLocalModels = true; K.env.localModelPath = new URL('models/', document.baseURI).href; } }catch(e){} return K.KokoroTTS.from_pretrained(P.model, { dtype:P.dtype, device:'wasm', progress_callback:cb }); });
  }
  var loaders = { llm_s:loadLLM, llm_b:loadLLM, stt:loadSTT, tts:loadTTS };

  function get(id){
    if (mem[id]) return Promise.resolve(mem[id]);
    if (!ready(id)) return Promise.reject(new Error('This pack is not downloaded yet'));
    if (loading[id]) return loading[id];
    loading[id] = loaders[id](id, function(){}).then(function(m){ mem[id] = m; delete loading[id]; return m; }, function(e){ delete loading[id]; throw e; });
    return loading[id];
  }
  function llmId(){ var r = rec(); return r.llm_b ? 'llm_b' : (r.llm_s ? 'llm_s' : null); }

  /* ---- install and remove ---- */
  function save(id, extra){ var r = rec(); r[id] = Object.assign({ at:Date.now() }, extra || {}); LS.set('dl.packs', r); }
  function install(id){
    if (job[id]) return;
    job[id] = { loaded:0, total:0 }; lastErr[id] = ''; paint();
    try{ if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); }catch(e){}
    var done = function(extra){ save(id, extra); toast(pack(id).title + ' is ready'); };
    var p;
    if (id === 'emoji'){ p = installEmoji().then(function(b){ done({ bytes:b }); }); }
    else {
      p = loaders[id](id, tracker(id)).then(function(m){
        mem[id] = m;
        if (id === 'tts'){
          return VOICES.reduce(function(chain, v, i){ return chain.then(function(){ job[id].note = 'Fetching voice ' + (i + 1) + ' of ' + VOICES.length; paint(); return m.generate('Hello.', { voice:v[0] }); }); }, Promise.resolve());
        }
      }).then(function(){ done({ bytes:job[id] ? job[id].loaded : 0 }); });
    }
    p.catch(function(e){
      lastErr[id] = (e && e.message) ? e.message : String(e); delete mem[id];
      toast('Download did not finish. Check your connection and try again.');
    }).then(function(){ delete job[id]; paint(); });
  }
  function remove(id){
    var P = pack(id);
    var work = Promise.resolve();
    if (id === 'emoji'){ Settings.emojiPack = false; saveSettings(); var s = document.getElementById('dlEmojiFont'); if (s) s.remove(); resetFontVars(); }
    else work = Promise.all(['transformers-cache', 'driftline-models'].map(function(n){ return caches.open(n).then(function(c){ return c.keys().then(function(ks){ return Promise.all(ks.filter(function(k){ return k.url.indexOf(P.key) >= 0; }).map(function(k){ return c.delete(k); })); }); }); })).catch(function(){});
    work.then(function(){ delete mem[id]; var r = rec(); delete r[id]; LS.set('dl.packs', r); toast(P.title + ' removed'); paint(); });
  }

  /* ---- offline AI: answers the same request the online engine would get ---- */
  var genChain = Promise.resolve();
  function plain(c){ return Array.isArray(c) ? c.map(function(x){ return typeof x === 'string' ? x : (x && x.text) || ''; }).join(' ') : String(c == null ? '' : c); }
  function shrink(messages){
    var sys = '', rest = [];
    messages.forEach(function(m){ if (m.role === 'system') sys += (sys ? '\n' : '') + plain(m.content); else rest.push({ role:m.role === 'assistant' ? 'assistant' : 'user', content:plain(m.content).slice(0, 900) }); });
    var out = [];
    if (sys) out.push({ role:'system', content:sys.slice(0, 1400) });
    return out.concat(rest.slice(-8));
  }
  function generate(messages, o){
    o = o || {};
    var run = function(){
      var id = llmId(); if (!id) return Promise.reject(new Error('No offline AI downloaded'));
      return get(id).then(function(g){
        return tf().then(function(M){
          var text = '', stop = M.InterruptableStoppingCriteria ? new M.InterruptableStoppingCriteria() : null;
          if (o.signal){ if (o.signal.aborted) return ''; o.signal.addEventListener('abort', function(){ try{ if (stop) stop.interrupt(); }catch(e){} }); }
          var streamer = new M.TextStreamer(g.tokenizer, { skip_prompt:true, skip_special_tokens:true, callback_function:function(t){ text += t; if (o.onDelta) o.onDelta(text); } });
          var opt = { max_new_tokens:o.max || 260, do_sample:true, temperature:0.7, top_p:0.9, repetition_penalty:1.1, streamer:streamer };
          if (stop) opt.stopping_criteria = stop;
          return g(shrink(messages), opt).then(function(){ return text.trim(); });
        });
      });
    };
    var p = genChain.then(run, run); genChain = p.catch(function(){}); return p;
  }
  function localResponse(init){
    var body = {}; try{ body = JSON.parse(init.body); }catch(e){}
    var msgs = body.messages || [], sig = init.signal, max = Math.min(body.max_tokens || 300, 400);
    if (!body.stream){
      return generate(msgs, { max:max, signal:sig }).then(function(t){ return new Response(JSON.stringify({ choices:[{ message:{ role:'assistant', content:t }, finish_reason:'stop' }] }), { headers:{ 'Content-Type':'application/json' } }); });
    }
    var enc = new TextEncoder(), sent = 0, beat;
    return Promise.resolve(new Response(new ReadableStream({
      start: function(c){
        beat = setInterval(function(){ try{ c.enqueue(enc.encode(': working\n\n')); }catch(e){} }, 4000);
        generate(msgs, { max:max, signal:sig, onDelta:function(full){ var d = full.slice(sent); sent = full.length; if (d) c.enqueue(enc.encode('data: ' + JSON.stringify({ choices:[{ delta:{ content:d } }] }) + '\n\n')); } })
          .then(function(){ clearInterval(beat); c.enqueue(enc.encode('data: ' + JSON.stringify({ choices:[{ delta:{}, finish_reason:'stop' }] }) + '\n\ndata: [DONE]\n\n')); c.close(); })
          .catch(function(e){ clearInterval(beat); try{ c.error(e); }catch(x){} });
      },
      cancel: function(){ clearInterval(beat); }
    }), { headers:{ 'Content-Type':'text/event-stream' } }));
  }
  var isAI = function(u){ u = String(u); return /^https:\/\/text\.pollinations\.ai\/openai/.test(u) || (Settings.provider === 'custom' && Settings.customUrl && u === Settings.customUrl); };
  var wantLocalAI = function(){ var m = Settings.offlineAI || 'auto'; return !!llmId() && (m === 'always' || (m === 'auto' && !navigator.onLine)); };
  var realFetch = window.fetch.bind(window);
  window.fetch = function(input, init){
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (init && init.body && isAI(url) && (Settings.offlineAI || 'auto') !== 'off' && llmId()){
      if (wantLocalAI()) return localResponse(init);
      return realFetch(input, init).catch(function(e){ if (e && e.name === 'AbortError') throw e; return localResponse(init); });
    }
    return realFetch(input, init);
  };

  /* ---- offline voices ---- */
  var V = { q:[], busy:false, gen:0, el:null, url:null };
  var nativeSpeak = null, nativeCancel = null;
  var wantVoice = function(){ var m = Settings.offlineVoice || 'auto'; return ready('tts') && (m === 'always' || (m === 'auto' && !navigator.onLine)); };
  function voiceFor(){
    try{
      if (typeof PipCall !== 'undefined' && PipCall.on) return Settings.pipKVoice || 'af_heart';
      var id = String(state.activeChatId || '');
      if (id.indexOf('e-') === 0){ var ed = edById(id.slice(2)); if (ed) return ed.voice || VOICES[hash(ed.id) % VOICES.length][0]; }
    }catch(e){}
    return Settings.pipKVoice || 'af_heart';
  }
  function wav(f32, rate){
    var n = f32.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = function(o, s){ for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++){ var s = Math.max(-1, Math.min(1, f32[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true); }
    return new Blob([b], { type:'audio/wav' });
  }
  function synth(text, voice){
    return get('tts').then(function(t){ return t.generate(String(text).slice(0, 500), { voice:voice }); }).then(function(a){ return a.toBlob ? a.toBlob() : wav(a.audio, a.sampling_rate || 24000); });
  }
  function fire(u, type){ try{ u.dispatchEvent(new Event(type)); }catch(e){} }
  function pump(){
    if (V.busy) return; V.busy = true; var my = V.gen;
    (function next(){
      if (my !== V.gen || !V.q.length){ V.busy = false; return; }
      var u = V.q.shift();
      (u.__p || synth(u.text, u.__v || voiceFor())).then(function(blob){
        if (my !== V.gen) { V.busy = false; return; }
        if (V.q.length && !V.q[0].__p){ V.q[0].__v = voiceFor(); V.q[0].__p = synth(V.q[0].text, V.q[0].__v).catch(function(){ return null; }); }
        var url = URL.createObjectURL(blob), a = new Audio(url); V.el = a; V.url = url;
        a.playbackRate = Math.max(0.6, Math.min(1.6, u.rate || 1));
        var fin = function(err){ try{ URL.revokeObjectURL(url); }catch(e){} if (V.el === a) V.el = null; fire(u, err ? 'error' : 'end'); next(); };
        a.onended = function(){ fin(false); }; a.onerror = function(){ fin(true); };
        fire(u, 'start');
        a.play().catch(function(){ fin(true); });
      }).catch(function(){ V.busy = false; if (my === V.gen && nativeSpeak){ nativeSpeak.call(speechSynthesis, u); if (V.q.length) pump(); } });
    })();
  }
  try{
    nativeSpeak = speechSynthesis.speak.bind(speechSynthesis); nativeCancel = speechSynthesis.cancel.bind(speechSynthesis);
    speechSynthesis.speak = function(u){
      if (!wantVoice() || !u || !u.text) return nativeSpeak(u);
      V.q.push(u); pump();
    };
    speechSynthesis.cancel = function(){ V.gen++; V.q.length = 0; V.busy = false; try{ if (V.el){ V.el.pause(); V.el = null; } }catch(e){} return nativeCancel(); };
  }catch(e){}

  /* ---- offline listening: voice notes, and Pip calls with no speech service ---- */
  function transcribe(blob){
    return get('stt').then(function(asr){
      return blob.arrayBuffer().then(function(buf){
        var AC = window.AudioContext || window.webkitAudioContext, ac = new AC({ sampleRate:16000 });
        return ac.decodeAudioData(buf.slice(0)).then(function(ab){ try{ ac.close(); }catch(e){} return asr(ab.getChannelData(0), { chunk_length_s:30, stride_length_s:5 }); });
      });
    }).then(function(o){ return String((o && o.text) || '').trim(); });
  }
  var junk = /^(\[.*\]|\(.*\)|\s*)$/;
  function wantLocalSTT(){ var m = Settings.offlineSTT || 'auto'; var SR = window.SpeechRecognition || window.webkitSpeechRecognition; return ready('stt') && (m === 'always' || (m === 'auto' && (!navigator.onLine || !SR))); }
  function listenLocal(call){
    get('stt').catch(function(){});
    var done = false, speaking = false, rec, chunks = [], ac, t0 = Date.now(), lastVoice = 0;
    var stop = function(){ done = true; try{ if (rec && rec.state !== 'inactive') rec.stop(); }catch(e){} try{ if (ac) ac.close(); }catch(e){} };
    call._loc = { stop:stop };
    (call._locStream ? Promise.resolve(call._locStream) : navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:true, noiseSuppression:true } }).then(function(s){ call._locStream = s; return s; }))
      .then(function(stream){
        if (done) return;
        var AC = window.AudioContext || window.webkitAudioContext; ac = new AC();
        var an = ac.createAnalyser(); an.fftSize = 1024; ac.createMediaStreamSource(stream).connect(an);
        rec = new MediaRecorder(stream); rec.ondataavailable = function(e){ if (e.data && e.data.size) chunks.push(e.data); };
        var finish = function(has){
          if (done) return; var mime = rec.mimeType; done = true;
          rec.onstop = function(){
            try{ ac.close(); }catch(e){}
            if (!has || !call.on){ if (call.on && !call.muted && call.phase === 'listening') setTimeout(function(){ call.listen(); }, 200); return; }
            call.line('Working out what you said');
            transcribe(new Blob(chunks, { type:mime })).then(function(t){ if (!call.on) return; if (junk.test(t)) return call.listen(); call.turn(t); }).catch(function(){ if (call.on) call.listen(); });
          };
          try{ rec.stop(); }catch(e){ rec.onstop(); }
        };
        rec.start();
        var buf = new Uint8Array(an.fftSize);
        (function tick(){
          if (done) return;
          an.getByteTimeDomainData(buf); var m = 0; for (var i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i] - 128));
          var now = Date.now();
          if (m / 128 > 0.07){ lastVoice = now; speaking = true; }
          if (speaking && now - lastVoice > 1000) return finish(true);
          if (!speaking && now - t0 > 12000) return finish(false);
          if (now - t0 > 25000) return finish(speaking);
          setTimeout(tick, 80);
        })();
      }).catch(function(){ toast('Microphone access is blocked. Allow it and call again.'); try{ call.end(); }catch(e){} });
  }
  try{
    var _listen = PipCall.listen, _stop = PipCall.stopListen, _end = PipCall.end;
    PipCall.listen = function(){ if (!this.on || this.muted) return; if (wantLocalSTT()){ this.setPhase('listening'); this.partial = ''; return listenLocal(this); } return _listen.apply(this, arguments); };
    PipCall.stopListen = function(){ if (this._loc){ try{ this._loc.stop(); }catch(e){} this._loc = null; } return _stop.apply(this, arguments); };
    PipCall.end = function(){ var r = _end.apply(this, arguments); try{ if (this._locStream){ this._locStream.getTracks().forEach(function(t){ t.stop(); }); this._locStream = null; } }catch(e){} return r; };
  }catch(e){}
  try{
    var _mi = A.get('dlMsgItems');
    A.hook('dlMsgItems', function(chat, m, items){
      _mi.apply(this, arguments);
      if (m && m.kind === 'audio' && m.dataUrl) items.push({ label:'Turn into text', sub:ready('stt') ? 'Works on this device, no internet needed.' : 'Needs the Offline listening pack.', fn:function(){ transcribeNote(m); } });
    });
  }catch(e){}
  function transcribeNote(m){
    if (!ready('stt')){ toast('Download Offline listening in Settings first'); try{ A.get('edRenderSettings')(document.getElementById('chatMain'), 'packs'); }catch(e){} return; }
    var show = function(t){
      var root = document.getElementById('modalRoot'); if (!root) return;
      root.innerHTML = '<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">' + svgClose() + '</button><h3>Voice note</h3><p class="desc" id="vnTxt" style="white-space:pre-wrap;user-select:text"></p><div style="display:flex;gap:8px;margin-top:12px"><button class="btn ghost" id="vnCopy" type="button">Copy text</button></div></div></div>';
      document.getElementById('vnTxt').textContent = t; bindModalClose();
      document.getElementById('vnCopy').onclick = function(){ copyText(t).then(function(){ toast('Copied'); }); };
    };
    if (m.transcript) return show(m.transcript);
    toast('Listening to the note');
    fetch(m.dataUrl).then(function(r){ return r.blob(); }).then(transcribe).then(function(t){ m.transcript = t || ''; show(t || 'No speech was found in this note.'); }).catch(function(){ toast('Could not read that voice note'); });
  }

  /* ---- emoji style: Noto Color Emoji, kept on the device ---- */
  var fontBase = null;
  function resetFontVars(){ var r = document.documentElement; if (fontBase){ r.style.removeProperty('--font-body'); r.style.removeProperty('--font-display'); } }
  function emojiCss(){
    return realFetch(EMOJI_CSS).then(function(r){ if (!r.ok) throw new Error('Could not load the emoji font list'); return r.text(); }).then(function(css){
      var blocks = css.split('@font-face').slice(1).map(function(b){ return '@font-face' + b; });
      var keep = [], urls = [];
      blocks.forEach(function(b){
        b = b.replace(/font-family:\s*['"]?Noto Color Emoji['"]?/i, "font-family:'DlEmoji'");
        b = b.replace(/unicode-range:\s*([^;]+);/i, function(_, r){
          var toks = r.split(',').map(function(x){ return x.trim(); }).filter(function(x){ return !/^U\+0*(23|2a|30-39|a9|ae)$/i.test(x); });
          return toks.length ? 'unicode-range: ' + toks.join(', ') + ';' : 'unicode-range: U+10FFFF;';
        });
        if (/unicode-range: U\+10FFFF;/.test(b)) return;
        keep.push(b); var m = b.match(/url\(([^)]+)\)/); if (m) urls.push(m[1].replace(/['"]/g, ''));
      });
      return { css:keep.join('\n'), urls:urls };
    });
  }
  function applyEmoji(css){
    var s = document.getElementById('dlEmojiFont'); if (!s){ s = document.createElement('style'); s.id = 'dlEmojiFont'; document.head.appendChild(s); }
    s.textContent = css;
    var r = document.documentElement, cs = getComputedStyle(r);
    if (!fontBase) fontBase = { body:cs.getPropertyValue('--font-body'), display:cs.getPropertyValue('--font-display') };
    if (fontBase.body) r.style.setProperty('--font-body', "'DlEmoji'," + fontBase.body);
    if (fontBase.display) r.style.setProperty('--font-display', "'DlEmoji'," + fontBase.display);
  }
  function installEmoji(){
    return emojiCss().then(function(o){
      var total = 0, i = 0;
      return caches.open('driftline-fonts').then(function(c){
        var worker = function(){
          if (i >= o.urls.length) return Promise.resolve();
          var u = o.urls[i++];
          return realFetch(u).then(function(r){ var cp = r.clone(); return r.arrayBuffer().then(function(b){ total += b.byteLength; job.emoji.loaded = total; job.emoji.total = Math.max(total, (pack('emoji') ? 10485760 : 0)); paint(); return c.put(u, cp); }); }).then(worker);
        };
        return Promise.all([worker(), worker(), worker(), worker()]);
      }).then(function(){ Settings.emojiPack = true; saveSettings(); applyEmoji(o.css); return total; });
    });
  }
  function bootEmoji(){ if (Settings.emojiPack && ready('emoji')) emojiCss().then(function(o){ applyEmoji(o.css); }).catch(function(){}); }

  /* ---- sounds: made on the device, nothing to download ---- */
  var TONES = {
    chime:{ n:'Chime', s:[[880,0,.16,'sine'],[1175,.09,.18,'sine']] },
    pop:{ n:'Pop', s:[[620,0,.09,'triangle',420]] },
    drop:{ n:'Drop', s:[[1000,0,.2,'sine',420]] },
    bell:{ n:'Bell', s:[[1320,0,.5,'sine'],[1980,0,.35,'sine',null,.4]] },
    tick:{ n:'Tick', s:[[1800,0,.035,'square',null,.5]] },
    marimba:{ n:'Marimba', s:[[523,0,.22,'triangle'],[659,.1,.24,'triangle']] },
    off:{ n:'Silent', s:[] }
  };
  var RINGS = {
    classic:{ n:'Classic', gap:1800, s:[[880,0,.15,'sine'],[1175,.18,.17,'sine']] },
    soft:{ n:'Soft', gap:2600, s:[[523,0,.45,'sine'],[659,.25,.45,'sine'],[784,.5,.5,'sine']] },
    pulse:{ n:'Pulse', gap:2100, s:[[740,0,.1,'triangle'],[740,.2,.1,'triangle'],[740,.4,.1,'triangle']] },
    bright:{ n:'Bright', gap:2000, s:[[523,0,.14,'triangle'],[659,.12,.14,'triangle'],[784,.24,.14,'triangle'],[1047,.36,.25,'triangle']] },
    lullaby:{ n:'Lullaby', gap:3000, s:[[392,0,.55,'sine'],[494,.4,.55,'sine'],[587,.8,.7,'sine']] }
  };
  function play(list, shift){
    try{
      var ctx = audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume();
      var t = ctx.currentTime;
      list.forEach(function(x){
        var o = ctx.createOscillator(), g = ctx.createGain(), f = x[0] * (shift || 1), vol = 0.06 * (x[5] || 1), at = t + x[1];
        o.type = x[3] || 'sine'; o.frequency.setValueAtTime(f, at); if (x[4]) o.frequency.exponentialRampToValueAtTime(x[4] * (shift || 1), at + x[2]);
        o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, at + x[2] + 0.06);
        o.start(at); o.stop(at + x[2] + 0.1);
      });
    }catch(e){}
  }
  try{
    A.hook('edBeep', function(kind){
      if (!Settings.sound) return;
      var t = TONES[Settings.toneMsg || 'chime'] || TONES.chime;
      play(t.s, kind === 'send' ? 0.78 : 1);
    });
    Call.ringStart = function(){
      var r = RINGS[Settings.toneRing || 'classic'] || RINGS.classic, self = this;
      var tick = function(){ if (Settings.sound) play(r.s, 1); };
      tick(); clearInterval(this.ring); this.ring = setInterval(tick, r.gap);
      if (navigator.vibrate) try{ navigator.vibrate([300, 150, 300]); }catch(e){}
    };
  }catch(e){}

  /* ---- settings screen ---- */
  var css = document.createElement('style'); css.id = 'dlpk';
  css.textContent = '.pk{border:1.5px solid var(--border);border-radius:16px;padding:14px;margin:10px 0;background:var(--surface)}.pk-t{display:flex;justify-content:space-between;gap:10px;align-items:baseline}.pk-t b{font-size:calc(15px * var(--fs,1))}.pk-t span{font-size:12px;opacity:.7;white-space:nowrap}.pk-d{font-size:13px;opacity:.8;margin:6px 0 10px;line-height:1.45}.pk-bar{height:6px;border-radius:4px;background:var(--border);overflow:hidden;margin:6px 0}.pk-bar i{display:block;height:100%;background:var(--accent);transition:width .25s}.pk-s{font-size:12.5px;opacity:.85}.pk-s.err{color:#c0392b;opacity:1}.pk-a{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}.pk-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.pk-row .sel{flex:1;min-width:140px}';
  document.head.appendChild(css);

  var opt = function(list, cur){ return list.map(function(x){ return '<option value="' + x[0] + '"' + (x[0] === cur ? ' selected' : '') + '>' + x[1] + '</option>'; }).join(''); };
  var modes = [['auto', 'Automatic, only when offline'], ['always', 'Always'], ['off', 'Never']];
  function cards(){
    var r = rec();
    return PACKS.map(function(P){
      var j = job[P.id], inst = r[P.id], pct = j && j.total ? Math.min(100, Math.round(j.loaded / j.total * 100)) : 0, status, act;
      if (j){ status = (j.note ? j.note + '. ' : '') + (j.total ? 'Downloading ' + pct + '% (' + mb(j.loaded) + ' of ' + mb(j.total) + ')' : 'Starting the download'); act = '<button class="btn ghost sm" disabled>Downloading</button>'; }
      else if (inst){ status = 'Ready on this device' + (inst.bytes ? ', ' + mb(inst.bytes) : ''); act = (P.id === 'tts' ? '<button class="btn ghost sm" data-pk="' + P.id + '" data-act="test">Hear a voice</button>' : '') + '<button class="btn ghost sm" data-pk="' + P.id + '" data-act="rm">Remove</button>'; }
      else { status = lastErr[P.id] ? 'Last try failed: ' + lastErr[P.id] : 'Not downloaded'; act = '<button class="btn primary sm" data-pk="' + P.id + '" data-act="get">Download</button>'; }
      return '<div class="pk"><div class="pk-t"><b>' + P.title + '</b><span>' + P.size + '</span></div><div class="pk-d">' + P.desc + '</div>' + (j ? '<div class="pk-bar"><i style="width:' + pct + '%"></i></div>' : '') + '<div class="pk-s' + (lastErr[P.id] && !inst && !j ? ' err' : '') + '">' + status + '</div><div class="pk-a">' + act + '</div></div>';
    }).join('');
  }
  function paint(){ var el = document.getElementById('pkList'); if (el) el.innerHTML = cards(); }
  function usage(){ var el = document.getElementById('pkUse'); if (!el || !navigator.storage || !navigator.storage.estimate) return; navigator.storage.estimate().then(function(e){ el.textContent = 'Using ' + mb(e.usage || 0) + (e.quota ? ' of about ' + mb(e.quota) + ' available' : ''); }); }
  function section(){
    var S = Settings;
    return '<section class="panel set-sec" id="s-packs"><h4>Offline packs</h4><p class="hint">Download extra features onto this phone. Each one runs without internet after it finishes. Nothing downloads until you tap Download, and you can remove a pack at any time.</p>' +
      '<div id="pkList">' + cards() + '</div>' +
      '<div class="step-note" id="pkUse">Checking space</div>' +
      '<div class="fld"><span class="lb">Use offline AI</span><select class="sel" id="pkAI">' + opt(modes, S.offlineAI || 'auto') + '</select></div>' +
      '<div class="fld"><span class="lb">Use offline voices</span><select class="sel" id="pkVoice">' + opt(modes, S.offlineVoice || 'auto') + '</select></div>' +
      '<div class="fld"><span class="lb">Pip\'s voice</span><div class="pk-row"><select class="sel" id="pkPip">' + opt(VOICES.map(function(v){ return [v[0], v[1] + ', ' + v[2]]; }), S.pipKVoice || 'af_heart') + '</select></div><div class="step-note">Eddies each have their own voice. This one is for Pip.</div></div>' +
      '<div class="fld"><span class="lb">Use offline listening on Pip calls</span><select class="sel" id="pkSTT">' + opt(modes, S.offlineSTT || 'auto') + '</select></div>' +
      '<div class="fld"><span class="lb">Message sound</span><div class="pk-row"><select class="sel" id="pkTone">' + opt(Object.keys(TONES).map(function(k){ return [k, TONES[k].n]; }), S.toneMsg || 'chime') + '</select><button class="btn ghost sm" id="pkToneT" type="button">Play</button></div></div>' +
      '<div class="fld"><span class="lb">Call ringtone</span><div class="pk-row"><select class="sel" id="pkRing">' + opt(Object.keys(RINGS).map(function(k){ return [k, RINGS[k].n]; }), S.toneRing || 'classic') + '</select><button class="btn ghost sm" id="pkRingT" type="button">Play</button></div></div></section>';
  }
  function bind(root){
    root.addEventListener('click', function(e){
      var b = e.target.closest && e.target.closest('[data-pk]'); if (!b) return;
      var id = b.dataset.pk, act = b.dataset.act;
      if (act === 'get') install(id);
      else if (act === 'rm'){ if (confirm('Remove ' + pack(id).title + ' from this device? You can download it again later.')) remove(id); }
      else if (act === 'test'){ var u = new SpeechSynthesisUtterance('Hi, this is how I sound. I can read your messages aloud.'); u.__v = Settings.pipKVoice || 'af_heart'; V.gen++; V.q.length = 0; V.busy = false; V.q.push(u); pump(); }
    });
    var on = function(id, fn){ var el = root.querySelector('#' + id); if (el) el.onchange = fn; };
    on('pkAI', function(e){ Settings.offlineAI = e.target.value; saveSettings(); });
    on('pkVoice', function(e){ Settings.offlineVoice = e.target.value; saveSettings(); });
    on('pkSTT', function(e){ Settings.offlineSTT = e.target.value; saveSettings(); });
    on('pkPip', function(e){ Settings.pipKVoice = e.target.value; saveSettings(); });
    on('pkTone', function(e){ Settings.toneMsg = e.target.value; saveSettings(); var w = Settings.sound; Settings.sound = true; edBeep('recv'); Settings.sound = w; });
    on('pkRing', function(e){ Settings.toneRing = e.target.value; saveSettings(); var r = RINGS[e.target.value]; if (r) play(r.s, 1); });
    var t1 = root.querySelector('#pkToneT'); if (t1) t1.onclick = function(){ var w = Settings.sound; Settings.sound = true; edBeep('recv'); Settings.sound = w; };
    var t2 = root.querySelector('#pkRingT'); if (t2) t2.onclick = function(){ var r = RINGS[Settings.toneRing || 'classic']; if (r) play(r.s, 1); };
  }
  try{
    var _rs = A.get('edRenderSettings');
    A.hook('edRenderSettings', function(main, sec){
      _rs.apply(this, arguments);
      try{
        var inner = main.querySelector('.view-inner'), about = main.querySelector('#s-about');
        if (inner && !main.querySelector('#s-packs')){
          var tmp = document.createElement('div'); tmp.innerHTML = section(); var el = tmp.firstChild;
          if (about) inner.insertBefore(el, about); else inner.appendChild(el);
          var nav = main.querySelector('#setNav');
          if (nav){ var nb = document.createElement('button'); nb.dataset.s = 'packs'; nb.textContent = 'Offline packs'; var ab = nav.querySelector('[data-s="about"]'); if (ab) nav.insertBefore(nb, ab); else nav.appendChild(nb); nb.onclick = function(){ el.scrollIntoView({ behavior:'smooth', block:'start' }); Array.prototype.forEach.call(nav.querySelectorAll('button'), function(x){ x.classList.toggle('on', x === nb); }); }; }
          bind(el); usage();
          if (sec === 'packs') setTimeout(function(){ el.scrollIntoView({ behavior:'smooth', block:'start' }); }, 80);
        }
      }catch(e){}
    });
  }catch(e){}

  bootEmoji();
  window.DlPacks = { ready:ready, install:install, remove:remove, generate:generate, transcribe:transcribe, voices:VOICES, speak:function(t, v){ var u = new SpeechSynthesisUtterance(t); u.__v = v; V.q.push(u); pump(); } };
})();
