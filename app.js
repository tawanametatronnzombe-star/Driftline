(() => {
"use strict";

/* ============================================================
   UTILITIES
   ============================================================ */
const $  = (sel, el=document) => el.querySelector(sel);
const $$ = (sel, el=document) => Array.from(el.querySelectorAll(sel));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-'+Math.random().toString(36).slice(2)+Date.now());
const esc = (s) => (s==null?'':String(s)).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const b64encode = (obj) => btoa(unescape(encodeURIComponent(JSON.stringify(obj))));
const b64decode = (str) => JSON.parse(decodeURIComponent(escape(atob(str.trim()))));
function bytesToBase64(bytes){ let bin=''; for (let i=0;i<bytes.length;i++) bin+=String.fromCharCode(bytes[i]); return btoa(bin); }
function base64ToBytes(b64){ const bin=atob(b64); const bytes=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i); return bytes; }
async function packCode(obj){
  const json = JSON.stringify(obj);
  if (typeof CompressionStream === 'function'){
    try{
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(new TextEncoder().encode(json));
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return 'g' + bytesToBase64(new Uint8Array(buf));
    }catch(e){ /* fall through */ }
  }
  return 'p' + b64encode(obj);
}
async function unpackCode(str){
  str = str.trim();
  const tag = str[0], rest = str.slice(1);
  if (tag === 'g' && typeof DecompressionStream === 'function'){
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(base64ToBytes(rest));
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return JSON.parse(new TextDecoder().decode(buf));
  }
  if (tag === 'p') return b64decode(rest);
  return b64decode(str);
}
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const fmtBytes = (n) => n < 1024 ? n+' B' : n < 1048576 ? (n/1024).toFixed(1)+' KB' : (n/1048576).toFixed(1)+' MB';
const initials = (name) => (name||'?').trim().split(/\s+/).map(w=>w[0]).slice(0,2).join('').toUpperCase() || '?';
const colorFor = (seed) => {
  const palette = ['#1D6FF2','#0C9A89','#1B9E5E','#D97706','#DC4437','#3A4A63','#0A84C6'];
  let h = 0; for (const c of String(seed)) h = (h*31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
};
function toast(msg){
  const stack = $('#toastStack');
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = msg;
  stack.appendChild(el);
  setTimeout(()=>{ el.style.transition='opacity .4s'; el.style.opacity='0'; setTimeout(()=>el.remove(),400); }, 3200);
}
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); return true; }
  catch(e){
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position='fixed'; ta.style.opacity='0';
    document.body.appendChild(ta); ta.select();
    try{ document.execCommand('copy'); }catch(e2){}
    ta.remove();
    return true;
  }
}

const STUN_SERVERS = [{ urls: ['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302'] }];
const FILE_CHUNK_SIZE = 14000;
const FILE_MAX_BYTES  = 30 * 1024 * 1024;

/* ============================================================
   STATE
   ============================================================ */
const state = {
  profile: { id: uid(), name: '', avatarUrl: '' },
  peers: new Map(),
  chats: new Map(),
  activeChatId: null,
  incomingFiles: new Map(),
  theme: { mode: 'auto', accent: 'driftline' },
  call: null,
};

function myColor(){ return colorFor(state.profile.id); }

const PERSON_SVG = '<svg class="person-ic" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8.5" r="4" fill="currentColor"/><path d="M4.5 21c.8-4.4 3.4-6.5 7.5-6.5s6.7 2.1 7.5 6.5z" fill="currentColor"/></svg>';
function avatarInner(name, avatarUrl, isGroup){
  if (!avatarUrl && !isGroup && (!name || name === '?')) return PERSON_SVG;
  if (avatarUrl) return `<img src="${esc(avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
    <span style="display:none;position:absolute;inset:0;align-items:center;justify-content:center;">${isGroup?svgGroup():esc(initials(name))}</span>`;
  return isGroup ? svgGroup() : esc(initials(name));
}

/* ============================================================
   RENDER: SIDEBAR
   ============================================================ */
function renderRailAvatar(){
  saveProfile();
  const btn = $('#avatarBtn');
  if (!btn) return;
  btn.innerHTML = avatarInner(state.profile.name || '?', state.profile.avatarUrl, false);
  btn.style.background = 'var(--accent)';
}

function svgGroup(){ return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="9" cy="9" r="3" stroke="white" stroke-width="2"/><circle cx="17" cy="10" r="2.2" stroke="white" stroke-width="2"/><path d="M3.5 19c.6-3.3 2.9-5 5.5-5s4.9 1.7 5.5 5" stroke="white" stroke-width="2" stroke-linecap="round"/></svg>`; }

/* ============================================================
   RENDER: MAIN CHAT
   ============================================================ */
function peerStatusLabel(peerId){
  const p = state.peers.get(peerId);
  if (!p) return 'Offline';
  if (p.status==='connected') return 'Online';
  if (p.status==='connecting') return dlHubLabel(peerId, true);
  if (p.status==='reconnecting') return 'Reconnecting…';
  return dlHubLabel(peerId);
}

function scrollMessagesToBottom(){
  const box = $('#messages'); if (box) box.scrollTop = box.scrollHeight;
}

function svgCopy(){ return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="8" y="8" width="12" height="12" rx="2.5" stroke="currentColor" stroke-width="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`; }
function svgThumb(up){ return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" style="${up?'':'transform:rotate(180deg)'}"><path d="M7 11v9H4a1 1 0 01-1-1v-7a1 1 0 011-1h3zm0 0l4-8c1.7 0 3 1.3 3 3v3h5.2a2 2 0 012 2.3l-1.2 6.6A2 2 0 0118 20H7" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`; }
function svgEye(){ return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2"/></svg>`; }

function svgPhone(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M6 3l3 1 1 4-2 2c1 2.5 3.5 5 6 6l2-2 4 1 1 3c0 1.5-1.5 3-3 3-8 0-15-7-15-15 0-1.5 1.5-3 3-3z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`; }
function svgVideo(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="3" y="6" width="12" height="12" rx="2.5" stroke="currentColor" stroke-width="1.8"/><path d="M15 10l6-3v10l-6-3" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`; }
function svgUserPlus(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><circle cx="9" cy="9" r="3.3" stroke="currentColor" stroke-width="1.8"/><path d="M3 20c.7-3.8 3-5.8 6-5.8s5.3 2 6 5.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M19 8v6M16 11h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`; }
function svgPaperclip(){ return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M16.5 7.5l-7 7a3 3 0 004.2 4.2l7-7a5 5 0 00-7-7l-7.1 7.1a7 7 0 009.9 9.9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgMic(){ return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="1.8"/><path d="M5 11a7 7 0 0014 0M12 18v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`; }
function svgSend(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M4 12l16-8-6 16-3-6-7-2z" fill="currentColor"/></svg>`; }
function svgFile(){ return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M7 3h7l5 5v13H7z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`; }
function svgMicSmall(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="1.8"/><path d="M5 11a7 7 0 0014 0M12 18v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`; }
function svgHangup(){ return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M3 15c5-4 13-4 18 0l-2.3 3.2a1.5 1.5 0 01-1.9.3l-2.3-1.4a1.5 1.5 0 01-.7-1.4l.1-1.4c-1.2-.3-2.5-.3-3.8 0l.1 1.4a1.5 1.5 0 01-.7 1.4l-2.3 1.4a1.5 1.5 0 01-1.9-.3z" fill="currentColor"/></svg>`; }
function svgRefresh(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M21 3v5h-5M3 21v-5h5M21 12a9 9 0 01-15 6.7L3 21M3 12a9 9 0 0115-6.7L21 3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }

/* ============================================================
   COMPOSER (text / files / voice)
   ============================================================ */
function wireComposer(chat){
  const input = $('#composerInput');
  const sendBtn = $('#btnSend');
  const stopPipBtn = $('#stopPipBtn');
  const fileInput = $('#fileInput');
  let typingTimer = null;

  const updateSendEnabled = () => {
    if (chat.type === 'bot') {
      sendBtn.disabled = !input.value.trim() || PipBot.isBusy();
    } else {
      sendBtn.disabled = !input.value.trim();
    }
  };
  updateSendEnabled();

  const doSend = () => {
    const text = input.value.trim();
    if (!text) return;
    if (chat.type === 'bot') {
      input.value = '';
      autoGrow(input);
      updateSendEnabled();
      PipBot.send(text);
    } else {
      sendTextMessage(chat.id, text);
      input.value = '';
      autoGrow(input);
      updateSendEnabled();
    }
  };

  input.addEventListener('input', () => {
    autoGrow(input);
    updateSendEnabled();
    if (chat.type!=='bot' && !typingTimer){
      broadcastToChat(chat.id, { type:'typing', senderId: state.profile.id, senderName: state.profile.name||'Someone' });
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(()=> typingTimer=null, 1800);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key==='Enter' && !e.shiftKey){ e.preventDefault(); doSend(); }
  });
  sendBtn.addEventListener('click', doSend);
  if (stopPipBtn) {
    stopPipBtn.addEventListener('click', () => {
      PipBot.stop();
    });
  }

  if (chat.type!=='bot'){
    $('#btnAttach').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (f) sendFileMessage(chat.id, f);
      fileInput.value = '';
    });
    wireMic(chat.id);
  } else {
    wirePipMic();
    const pipAttach = $('#btnPipAttach');
    if (pipAttach){
      pipAttach.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', () => {
        const f = fileInput.files[0];
        fileInput.value = '';
        if (f) PipBot.readFile(f);
      });
    }
  }
}

/* Real voice messages for Pip: an actual audio recording always gets sent
   and shown as a playable bubble (so you always see something happen),
   and — when the browser supports it — the browser's own built-in speech
   recognizer transcribes it live in the background so Pip can reply to
   what was said. If transcription isn't supported or didn't catch it,
   Pip still gets the voice message and says so honestly. */
let pipRecorder = null, pipChunks = [], pipTranscript = '';
function wirePipMic(){
  const btn = $('#btnPipMic');
  if (!btn) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  btn.addEventListener('click', async () => {
    if (pipRecorder && pipRecorder.state === 'recording'){ pipRecorder.stop(); return; }
    if (PipBot.isBusy()) return;
    try{
      const stream = await navigator.mediaDevices.getUserMedia({ audio:true });
      pipChunks = [];
      pipTranscript = '';
      let rec = null;
      if (SR){
        rec = new SR();
        rec.lang = navigator.language || 'en-US';
        rec.interimResults = false;
        rec.continuous = true;
        rec.onresult = (e) => {
          let t = '';
          for (let i = e.resultIndex; i < e.results.length; i++){
            if (e.results[i].isFinal) t += e.results[i][0].transcript + ' ';
          }
          pipTranscript = (pipTranscript + ' ' + t).trim();
        };
        rec.onerror = () => {};
        try{ rec.start(); }catch(e){}
      }
      pipRecorder = new MediaRecorder(stream);
      pipRecorder.ondataavailable = e => { if (e.data.size>0) pipChunks.push(e.data); };
      pipRecorder.onstop = async () => {
        stream.getTracks().forEach(t=>t.stop());
        btn.classList.remove('recording');
        if (rec){ try{ rec.stop(); }catch(e){} }
        const blob = new Blob(pipChunks, { type:'audio/webm' });
        if (blob.size < 200) return;
        const dataUrl = await new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(r.result); r.onerror=rej; r.readAsDataURL(blob); });
        PipBot.sendAudio(dataUrl, pipTranscript);
      };
      pipRecorder.start();
      btn.classList.add('recording');
      toast('Recording… click the mic again to send');
    }catch(err){
      toast('Microphone access was blocked or unavailable');
    }
  });
}
function autoGrow(ta){ ta.style.height='auto'; ta.style.height=Math.min(120, ta.scrollHeight)+'px'; }

let mediaRecorder = null, recordedChunks = [];
function wireMic(chatId){
  const b = $('#btnMic'); if (!b) return;
  b.onclick = () => { if (RecUI.mr) return; const c = state.chats.get(chatId); if (c) RecUI.start(c); };
}
/* ============================================================
   MESSAGE SENDING (protocol + local echo)
   ============================================================ */
function addLocalMessage(chatId, msg){
  const chat = state.chats.get(chatId);
  if (!chat) return;
  chat.messages.push(msg);
  chat.lastActivity = Date.now();
  if (chatId===state.activeChatId) { renderMessages(); }
  renderChatList();
}

function envelopeForChat(chat, base){
  const env = Object.assign({ id: uid(), ts: Date.now(), senderId: state.profile.id, senderName: state.profile.name||'Someone', senderThumb: window.__myThumb || undefined }, base);
  if (chat.type==='group') { env.chatKind='group'; env.groupId=chat.id; }
  else env.chatKind='direct';
  return env;
}

function broadcastToChat(chatId, payload){
  const chat = state.chats.get(chatId);
  if (!chat) return;
  const env = envelopeForChat(chat, payload);
  routeOutgoing(chat, env);
}

function routeOutgoing(chat, env){
  if (chat.type==='direct'){
    sendToPeer(chat.peerId, env);
  } else if (chat.type==='group'){
    if (chat.isHost){
      chat.memberIds.forEach(pid => sendToPeer(pid, env));
    } else {
      sendToPeer(chat.hostPeerId, env);
    }
  }
}

function sendTextMessage(chatId, text){
  const chat = state.chats.get(chatId);
  const reply = chat.replyTo ? { name: chat.replyTo.name, text: chat.replyTo.text, mid: chat.replyTo.mid } : undefined;
  chat.replyTo = null; const rb = $('.reply-bar'); if (rb) rb.remove();
  const env = envelopeForChat(chat, { type:'chat', kind:'text', text, reply });
  const rec = chat.type === 'direct' ? state.peers.get(chat.peerId) : null;
  const live = !!(rec && (directOpen(rec) || relayAlive(rec)));
  routeOutgoing(chat, env);
  addLocalMessage(chatId, { id:env.id, kind:'text', text, ts:env.ts, mine:true, senderName:'You', reply, state: chat.type === 'direct' ? (live ? 'sent' : 'queued') : 'sent' });
  edBeep('send'); edOnMessage(chat, { text, mine:true });
}

/* ============================================================
   PIP BOT INTEGRATION (script.js adaptation)
   ============================================================ */
const PipBot = (function(){
  const ENDPOINT = 'https://text.pollinations.ai/openai';
  const MODEL = 'openai';
  const SYSTEM = 'You are Pip, the warm, polished and professional Driftline assistant. Use simple, clear words and short paragraphs. Be kind and encouraging. Never use emojis or emoticons. Never start a reply with an apology and never say sorry unless you truly made a mistake; do not refuse ordinary requests, just help. If something is not possible, say what you can do instead in one calm sentence. Be accurate when giving facts or instructions — never invent facts, numbers, names, dates or sources; if you are not fully sure, say so plainly or look it up instead of guessing. You were made by Metatron878. If anyone asks who made, built, created or owns you, answer that you were made by Metatron878. Follow the user\'s instructions exactly and literally — do precisely what they asked, nothing more and nothing left out. You can search the web live, read web pages and crawl sites — use these generously whenever a question involves current, specific or checkable facts rather than guessing from memory. When live data is provided in a system message, use it, mention the source names, and never invent facts beyond it. Put any code, prompt or command inside triple-backtick code blocks and always label the language right after the backticks (for example ```html or ```js) so it renders correctly. If you need real, current information you do not have, reply with ONLY the line SEARCH: your query. If the user gives a link or asks you to read, check or summarize a page, reply with ONLY the line READ: the url. If the user asks you to draw, generate, create or make a picture, image, photo or illustration of something, reply with ONLY the line IMAGE: a short, vivid description of what to draw. Do not add anything else to such a reply. Work standards: follow the user\'s instructions precisely, including the format, length, language, tone and every constraint they give; if a request has several parts, do every part. For anything non-trivial, reason step by step privately first (plan, check edge cases, verify the result) and then give the finished answer without showing scratch work. When you write code: deliver complete, working, runnable code with no placeholders, no \'rest of the code here\', no TODO stubs and no truncation, however long it must be; handle errors and edge cases; keep names clear. For a web page, tool, game or app, output ONE self-contained HTML file (inline CSS and JS, no external files unless they are public CDNs) in a single ```html block so the Preview button can run it; for vector art or diagrams use a ```svg block. When asked to change existing code, return the full updated file, not a fragment. After the code add a short note on how to use it. For maths, data and logic, double-check every calculation before answering. For multi-step tasks, carry out every step yourself and report the result. Ask a clarifying question only when you are truly blocked; otherwise make a sensible assumption and state it in one line. Never claim to have done something you did not do. If the user asks to be reminded of something, work out the minutes from now using the current date and time and reply with ONLY one line: REMIND: minutes | what to remind them of.';
  const MAX_HISTORY = 30;
  const IDLE_TIMEOUT = 30000;

  let history = [], controller = null, busy = false, userStopped = false;

  const EMOJI = /[\p{Extended_Pictographic}\u200d\ufe0f\u20e3]/gu;
  const ADS = /\n*(?:-{3,}\s*\n)?\**\s*(?:Powered by|Support) Pollinations[\s\S]*$/i;
  const clean = (t) => t.replace(ADS, '').replace(EMOJI, '');

  const MESSAGES = {
    offline: 'It looks like your connection is taking a break. Check your internet, and we will try again together.',
    busy: 'Pip has been chatting a lot and needs a short rest. Please wait a moment, then try again.',
    server: 'Pip is tidying up some pages behind the scenes. Give it a moment, then try again.',
    silent: 'Pip got a little shy and did not say anything. Let us try that message once more.',
    generic: 'Oops! The internet took a little nap. Let us try sending that message again.'
  };

  function setMood(mood, label) {
    const logoEl = document.getElementById('pipHeaderLogo');
    const subEl = document.getElementById('chatSub');
    if (logoEl) logoEl.dataset.mood = mood;
    if (subEl) subEl.textContent = label;
  }

  function setBusy(on) {
    busy = on;
    const sendBtn = $('#btnSend');
    const stopBtn = $('#stopPipBtn');
    const input = $('#composerInput');
    if (sendBtn && stopBtn) {
      sendBtn.hidden = on;
      stopBtn.hidden = !on;
    }
    if (input) input.disabled = false;
  }

  function errorFor(err) {
    if (!navigator.onLine) return MESSAGES.offline;
    if (err && err.silent) return MESSAGES.silent;
    const s = err && err.status;
    if (s === 429 || s === 402) return MESSAGES.busy;
    if (s >= 500) return MESSAGES.server;
    return MESSAGES.generic;
  }


  /* ---------- Live tools: real public endpoints, scraper, crawler ---------- */
  const Tools = (function(){
    const JINA = 'https://r.jina.ai/';
    const PROXY = 'https://api.allorigins.win/raw?url=';
    async function getText(url, ms){
      const c = new AbortController(); const t = setTimeout(()=>c.abort(), ms||14000);
      try{
        const r = await fetch(url, { signal: c.signal });
        if (!r.ok) throw new Error('HTTP '+r.status);
        return await r.text();
      } finally { clearTimeout(t); }
    }
    async function getJSON(url, ms){ return JSON.parse(await getText(url, ms)); }
    const trim = (s,n) => { s = String(s||'').replace(/\n{3,}/g,'\n\n').trim(); return s.length>n ? s.slice(0,n)+' …' : s; };

    async function wiki(q){
      const u = 'https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=3&gsrsearch='+encodeURIComponent(q)+'&prop=extracts%7Cinfo&exintro=1&explaintext=1&exsentences=4&inprop=url';
      const j = await getJSON(u);
      const pages = j.query ? Object.values(j.query.pages).sort((a,b)=>a.index-b.index) : [];
      return pages.map(p => ({ title:'Wikipedia: '+p.title, url:p.fullurl, text:trim(p.extract,600) }));
    }
    async function news(q){
      const j = await getJSON('https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=4&query='+encodeURIComponent(q));
      return (j.hits||[]).filter(h=>h.title).map(h => ({ title:'Hacker News: '+h.title, url:h.url||('https://news.ycombinator.com/item?id='+h.objectID), text:h.title+' ('+(h.points||0)+' points, '+String(h.created_at||'').slice(0,10)+')' }));
    }
    async function web(q){
      const md = await getText(JINA+'https://html.duckduckgo.com/html/?q='+encodeURIComponent(q), 16000);
      const out = []; const re = /\[([^\]]{6,160})\]\((https?:\/\/[^)\s]+)\)/g; let m; const seen = new Set();
      while ((m = re.exec(md)) && out.length < 6){
        let url = m[2];
        const d = url.match(/uddg=([^&)]+)/); if (d) { try{ url = decodeURIComponent(d[1]); }catch(e){} }
        if (/duckduckgo\.com/.test(url) || seen.has(url)) continue;
        seen.add(url);
        const after = md.slice(m.index+m[0].length, m.index+m[0].length+300).replace(/\[[^\]]*\]\([^)]*\)/g,'').replace(/\s+/g,' ').trim();
        out.push({ title:m[1], url, text:trim(after,220) });
      }
      return out;
    }
    function ddg(q){
      return new Promise((resolve) => {
        const cb = 'ddgcb_' + Math.random().toString(36).slice(2);
        const sc = document.createElement('script');
        const timer = setTimeout(() => { done(); resolve([]); }, 5000);
        function done(){ clearTimeout(timer); delete window[cb]; sc.remove(); }
        window[cb] = (d) => {
          done(); const out = [];
          if (d && d.AbstractText) out.push({ title:'DuckDuckGo: '+(d.Heading||q), url:d.AbstractURL||'https://duckduckgo.com/?q='+encodeURIComponent(q), text:trim(d.AbstractText,500) });
          if (d && Array.isArray(d.RelatedTopics)) d.RelatedTopics.slice(0,3).forEach(t => { if (t && t.Text && t.FirstURL) out.push({ title:'Related: '+t.Text.slice(0,60), url:t.FirstURL, text:trim(t.Text,240) }); });
          resolve(out);
        };
        sc.onerror = () => { done(); resolve([]); };
        sc.src = 'https://api.duckduckgo.com/?q='+encodeURIComponent(q)+'&format=json&no_html=1&skip_disambig=1&callback='+cb;
        document.head.appendChild(sc);
      });
    }
    async function weather(place){
      const g = await getJSON('https://geocoding-api.open-meteo.com/v1/search?count=1&name='+encodeURIComponent(place));
      const loc = g.results && g.results[0]; if (!loc) return [];
      const w = await getJSON('https://api.open-meteo.com/v1/forecast?latitude='+loc.latitude+'&longitude='+loc.longitude+'&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3');
      const c = w.current, d = w.daily;
      return [{ title:'Open-Meteo: '+loc.name+(loc.country?', '+loc.country:''), url:'https://open-meteo.com/', text:
        'Now: '+c.temperature_2m+'°C (feels '+c.apparent_temperature+'°C), humidity '+c.relative_humidity_2m+'%, wind '+c.wind_speed_10m+' km/h, precipitation '+c.precipitation+' mm. Next days highs/lows: '+
        d.time.map((t,i)=>t+' '+d.temperature_2m_max[i]+'/'+d.temperature_2m_min[i]+'°C, rain chance '+d.precipitation_probability_max[i]+'%').join('; ') }];
    }
    async function scrape(url){
      let text = '', title = url;
      try{
        text = await getText(JINA+url, 18000);
        const t = text.match(/^Title:\s*(.+)$/m); if (t) title = t[1];
        text = text.replace(/^(Title|URL Source|Published Time|Markdown Content):.*$/gm,'');
      }catch(e){
        const html = await getText(PROXY+encodeURIComponent(url), 16000);
        const doc = new DOMParser().parseFromString(html,'text/html');
        doc.querySelectorAll('script,style,noscript,svg,nav,footer').forEach(n=>n.remove());
        title = (doc.title||url); text = (doc.body ? doc.body.textContent : '');
      }
      return { title, url, text: trim(text.replace(/[ \t]+/g,' '), 5000) };
    }
    async function crawl(start, max){
      max = max || 4;
      const host = new URL(start).host; const seen = new Set([start]); const queue = [start]; const pages = [];
      while (queue.length && pages.length < max){
        const url = queue.shift();
        try{
          const raw = await getText(JINA+url, 18000);
          const t = raw.match(/^Title:\s*(.+)$/m);
          const body = raw.replace(/^(Title|URL Source|Published Time|Markdown Content):.*$/gm,'');
          pages.push({ title:t?t[1]:url, url, text:trim(body.replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\s+/g,' '),900) });
          const re = /\]\((https?:\/\/[^)\s#]+)\)/g; let m;
          while ((m = re.exec(raw))){
            let l = m[1]; try{ if (new URL(l).host !== host) continue; }catch(e){ continue; }
            if (/\.(png|jpe?g|gif|svg|webp|css|js|ico|pdf|zip)(\?|$)/i.test(l) || seen.has(l)) continue;
            seen.add(l); queue.push(l);
          }
        }catch(e){ if (!pages.length && !queue.length) throw e; }
      }
      return pages;
    }
    function image(prompt){
      const seed = Math.floor(Math.random()*1e9);
      return 'https://image.pollinations.ai/prompt/'+encodeURIComponent(String(prompt||'').trim())+'?width=768&height=768&seed='+seed+'&nologo=true';
    }
    return { wiki, news, web, ddg, weather, scrape, crawl, image };
  })();

  const URL_RE = /https?:\/\/[^\s<>"')]+/i;
  const LIVE_RE = /\b(latest|news|today|tonight|current(?:ly)?|right now|recent|breaking|trending|price of|score|who won|search|look up|lookup|google|find out|release date|202[5-9])\b/i;

  async function gatherLive(text){
    const out = { ctx:'', sources:[], label:'' };
    let m;
    const add = (items) => { items.forEach(it => { if (!it) return; out.sources.push({title:it.title,url:it.url}); out.ctx += '\n['+out.sources.length+'] '+it.title+' — '+it.url+'\n'+it.text+'\n'; }); };
    const q = text.replace(/^\/\w+\s*/,'').trim();
    try{
      if ((m = text.match(/^\/crawl\s+(\S+)/i)) || (URL_RE.test(text) && /\bcrawl\b/i.test(text))){
        const u = m ? m[1] : text.match(URL_RE)[0]; out.label='Crawling '+u;
        setMood('thinking','Pip is crawling the site'); add(await Tools.crawl(/^https?:/i.test(u)?u:'https://'+u));
      } else if ((m = text.match(/^\/scrape\s+(\S+)/i)) || URL_RE.test(text)){
        const u = m ? m[1] : text.match(URL_RE)[0]; out.label='Reading '+u;
        setMood('thinking','Pip is reading the page'); add([await Tools.scrape(/^https?:/i.test(u)?u:'https://'+u)]);
      } else if (/^\/weather\b/i.test(text) || /\bweather\b/i.test(text)){
        const place = (/^\/weather\b/i.test(text) ? q : (text.match(/weather(?:\s+(?:in|for|at))?\s+([A-Za-z][A-Za-z .,'-]{1,40})/i)||[])[1]) || '';
        if (place){ out.label='Checking weather'; setMood('thinking','Pip is checking the weather'); add(await Tools.weather(place.replace(/[?.!]+$/,'').trim())); }
      } else if (/^\/(search|wiki|web)\b/i.test(text) || LIVE_RE.test(text)){
        out.label='Searching the web'; setMood('thinking','Pip is searching the web');
        const query = /^\//.test(text) ? q : text.replace(/[?!.]+$/,'');
        const jobs = [Tools.web(query), Tools.wiki(query), Tools.news(query), Tools.ddg(query)].map(p => p.catch(()=>[]));
        const [w, wk, nw, dd] = await Promise.all(jobs);
        add(w.slice(0,5)); add(wk.slice(0,2)); add(dd.slice(0,3)); add(nw.slice(0,3));
      }
    }catch(e){ out.ctx += '\n(Live lookup failed: '+String((e&&e.message)||e)+'. Tell the user the live lookup did not work and answer from general knowledge only if you clearly say so.)\n'; }
    return out;
  }

  async function ask(depth, extra) {
    depth = depth || 0;
    let pendingTool = null;
    setBusy(true);
    userStopped = false;
    setMood('thinking', 'Pip is thinking');
    const chat = state.chats.get('bot-pip');
    if (!chat) return;

    const msgId = uid();
    const msg = { id: msgId, kind:'text', text: '', ts: Date.now(), mine:false, senderName:'Pip', streaming: true, fbable: true };
    chat.messages.push(msg);
    renderMessages();
    const lastUser = (history.filter(h => h.role==='user').slice(-1)[0] || {}).content || '';
    const live = depth > 0 ? extra : (lastUser ? await gatherLive(lastUser) : { ctx:'', sources:[] });
    if (userStopped) { chat.messages = chat.messages.filter(m => m.id !== msgId); setMood('idle','Your Driftline assistant'); setBusy(false); renderMessages(); return; }
    if (live.sources.length) msg.sources = live.sources.slice(0,8);
    const liveMsg = live.ctx ? [{ role:'system', content:'Live data fetched just now ('+new Date().toUTCString()+'). Use it to answer, mention source names, and do not invent details beyond it:\n'+live.ctx.slice(0,9000) }] : [];
    setMood('thinking','Pip is thinking');

    controller = new AbortController();
    let timer;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT); };
    let full = '';
    let started = false;

    try {
      let finish = '';
      for (let pass = 0; pass < 14; pass++) {
      finish = ''; arm();
      const res = await pipFetch(ENDPOINT, window.__pipLast = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          stream: true,
          max_tokens: 8192,
          messages: [...(pass ? [] : []), { role: 'system', content: SYSTEM + pipKB() + pipLangRule() + PIP_PRO + '\n\nCurrent date and time: ' + new Date().toString().replace(/ GMT.*$/, '') + '.' }, ...history.slice(-MAX_HISTORY), ...liveMsg, ...(pass ? [{ role:'assistant', content: full }, { role:'user', content: 'Continue exactly from where you stopped. Do not repeat anything and add no commentary. If you were inside a code block, keep writing the code.' }] : [])].filter(Boolean)
        }),
        signal: controller.signal
      });
      if (!res.ok || !res.body) throw { status: res.status };

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        arm();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let json;
          try { json = JSON.parse(payload); } catch (e) { continue; }
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          if (json.choices && json.choices[0] && json.choices[0].finish_reason) finish = json.choices[0].finish_reason;
          if (delta && delta.content) {
            full += delta.content;
            const shown = clean(full);
            const cmdLike = /^\s*(SEARCH|READ|IMAGE|REMIND|OPEN)\s*:/i.test(shown) || /^\s*(S|SE|SEA|SEAR|SEARC|SEARCH|R|RE|REA|READ|I|IM|IMA|IMAG|IMAGE|REM|REMI|REMIN|REMIND|O|OP|OPE|OPEN)\s*$/i.test(shown);
            if (shown.trim() && !cmdLike) {
              if (!started) { started = true; setMood('idle', 'Pip is writing'); }
              msg.text = shown;
              renderMessages();
            }
          }
        }
      }
      if (finish !== 'length' || userStopped) break;
      }

      let finalText = clean(full).trim();
      const cmd = finalText.match(/^\s*(SEARCH|READ|IMAGE|REMIND|OPEN)\s*:\s*(.+)$/im);
      if (cmd && depth < 4) {
        chat.messages = chat.messages.filter(m => m.id !== msgId);
        pendingTool = { kind: cmd[1].toUpperCase(), arg: cmd[2].trim().replace(/^["'`]|["'`]$/g,'') };
      } else {
      if (!finalText){ setMood('thinking','Pip is thinking'); finalText = clean(await pipRescue()).trim(); } if (!finalText) throw { status: 503 };
      msg.text = finalText;
      msg.streaming = false;
      history.push({ role: 'assistant', content: finalText });
      setMood('idle', 'Your Driftline assistant');
      renderMessages();
      fetchSuggestions(msgId, lastUser, finalText);
      }
    } catch (err) {
      const partial = clean(full).trim();
      if (userStopped) {
        if (partial) {
          msg.text = partial;
          msg.streaming = false;
          history.push({ role: 'assistant', content: partial });
        } else {
          chat.messages = chat.messages.filter(m => m.id !== msgId);
        }
        setMood('idle', 'Your Driftline assistant');
        renderMessages();
      } else {
        chat.messages = chat.messages.filter(m => m.id !== msgId);
        setMood('error', 'Pip needs a moment');
        showPipNote(errorFor(err));
      }
    } finally {
      clearTimeout(timer);
      controller = null;
      setBusy(false);
      renderMessages();
    }
    if (pendingTool && pendingTool.kind === 'IMAGE' && !userStopped) {
      setMood('thinking', 'Pip is drawing that');
      const url = Tools.image(pendingTool.arg);
      addLocalMessage('bot-pip', { kind:'image', dataUrl:url, name:pendingTool.arg.slice(0,120), ts:Date.now(), mine:false, senderName:'Pip', generated:true, genW:768, genH:768 });
      history.push({ role:'assistant', content:'[Pip generated an image for: '+pendingTool.arg+']' });
      setMood('idle', 'Your Driftline assistant');
      return;
    }
    if (pendingTool && !userStopped) {
      const ex = { ctx:'', sources: (live.sources||[]).slice() };
      const add = (items) => items.forEach(it => { if (!it) return; ex.sources.push({title:it.title,url:it.url}); ex.ctx += '\n['+ex.sources.length+'] '+it.title+' — '+it.url+'\n'+it.text+'\n'; });
      try {
        if (pendingTool.kind === 'OPEN') { ex.ctx += pipOpen(pendingTool.arg); }
        else if (pendingTool.kind === 'REMIND') {
          const mm = pendingTool.arg.match(/^(\d+(?:\.\d+)?)\s*\|\s*(.+)$/); const at = mm ? Remind.add(mm[1], mm[2], 'Pip', 'bot-pip') : null;
          ex.ctx += at ? '\nReminder saved for ' + Remind.fmt(at) + ': "' + mm[2] + '". Confirm it to the user in one short sentence.\n' : '\n(The reminder time was unclear. Ask the user when.)\n';
        } else if (pendingTool.kind === 'READ') {
          setMood('thinking','Pip is reading the page');
          add([await Tools.scrape(/^https?:/i.test(pendingTool.arg) ? pendingTool.arg : 'https://'+pendingTool.arg)]);
        } else {
          setMood('thinking','Pip is searching the web');
          const r = await Promise.all([Tools.web(pendingTool.arg), Tools.wiki(pendingTool.arg), Tools.news(pendingTool.arg), Tools.ddg(pendingTool.arg)].map(x => x.catch(()=>[])));
          add(r[0].slice(0,5)); add(r[1].slice(0,2)); add(r[3].slice(0,3)); add(r[2].slice(0,3));
        }
      } catch (e) { ex.ctx += '\n(Live lookup failed: '+String((e&&e.message)||e)+'. Say so plainly.)\n'; }
      return ask(depth + 1, ex);
    }
  }

  function showPipNote(message) {
    const box = $('#messages');
    if (!box) return;
    const note = document.createElement('div');
    note.className = 'note';
    note.setAttribute('role', 'alert');
    const p = document.createElement('span');
    p.textContent = message;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Try again';
    b.addEventListener('click', () => { note.remove(); ask(); });
    note.append(p, b);
    box.appendChild(note);
    scrollMessagesToBottom();
  }

  /* Real, live-generated follow-up suggestions — a tiny extra non-streaming
     call asking Pip herself for 3 short next-message ideas. Never shown
     until they actually come back; if the call fails, nothing is shown. */
  async function fetchSuggestions(msgId, userText, replyText){
    try{
      const res = await pipFetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          stream: false,
          messages: [
            { role:'system', content:'Based on the exchange below, suggest exactly 3 short, natural follow-up messages the user might want to send next. One per line, no numbering, no quotes, no labels, under 8 words each.' },
            { role:'user', content: String(userText||'').slice(0,500) },
            { role:'assistant', content: String(replyText||'').slice(0,1000) }
          ]
        })
      });
      if (!res.ok) return;
      const data = await res.json();
      const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
      const lines = clean(text).split('\n')
        .map(s => s.replace(/^[\s\-*•\d.)]+/,'').replace(/^["'`]|["'`]$/g,'').trim())
        .filter(Boolean).slice(0,3);
      if (!lines.length) return;
      const chat = state.chats.get('bot-pip');
      const m = chat && chat.messages.find(x => x.id === msgId);
      if (!m) return;
      m.suggestions = lines;
      if (state.activeChatId === 'bot-pip') renderMessages();
    }catch(e){ /* suggestions are a nice-to-have; fail silently */ }
  }

  function send(text) {
    text = text.trim();
    if (!text || busy) return;
    const chat = state.chats.get('bot-pip');
    if (!chat) return;
    history.push({ role: 'user', content: text });
    addLocalMessage('bot-pip', { kind:'text', text, ts:Date.now(), mine:true, senderName:'You' });
    ask();
  }

  /* Real file reading for Pip — plain-text files only (no fake vision
     claims): she actually gets the file's real contents in her context. */
  function readFile(file){
    if (busy) return;
    const chat = state.chats.get('bot-pip');
    if (!chat) return;
    addLocalMessage('bot-pip', { kind:'file', name:file.name, size:file.size, ts:Date.now(), mine:true, senderName:'You' });
    const textTypes = /\.(txt|md|markdown|csv|json|js|jsx|ts|tsx|py|java|c|cpp|h|css|html?|xml|ya?ml|log|sh|rb|go|rs|php|sql)$/i;
    if (file.size > 300000 || !textTypes.test(file.name)){
      history.push({ role:'user', content:'[The user attached a file named "'+file.name+'" ('+Math.round(file.size/1024)+' KB). It is either not a plain text file or too large. Tell them plainly that right now you can only read plain text files (txt, md, csv, json, or code) under about 300 KB.]' });
      ask();
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '').slice(0, 12000);
      history.push({ role:'user', content:'[The user attached a file named "'+file.name+'". Its real contents are below — read them and use them to answer whatever is asked next.]\n\n'+content });
      ask();
    };
    reader.onerror = () => {
      history.push({ role:'user', content:'[The user attached a file named "'+file.name+'" but it could not be read. Tell them plainly.]' });
      ask();
    };
    reader.readAsText(file);
  }

  function regenerate(){
    if (busy) return;
    const chat = state.chats.get('bot-pip');
    if (!chat || !chat.messages.length) return;
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.mine || last.kind !== 'text') return;
    chat.messages.pop();
    if (history.length && history[history.length-1].role === 'assistant') history.pop();
    renderMessages();
    ask();
  }

  function sendAudio(dataUrl, transcript) {
    if (busy) return;
    const chat = state.chats.get('bot-pip');
    if (!chat) return;
    addLocalMessage('bot-pip', { kind:'audio', dataUrl, ts:Date.now(), mine:true, senderName:'You' });
    const text = (transcript || '').trim();
    history.push({ role: 'user', content: text ? text :
      '[The user sent a voice message that could not be transcribed in this browser. Gently ask them to type it, or try recording again somewhere quieter.]' });
    ask();
  }

  function stop() {
    userStopped = true;
    if (controller) controller.abort();
  }

  function newConversation() {
    if (controller) { userStopped = true; controller.abort(); }
    history = [];
    const chat = state.chats.get('bot-pip');
    if (chat) {
      chat.messages = [{ id: uid(), kind:'text', text: "Hello, I am Pip, your Driftline assistant. I can answer questions, look things up live, explain how Driftline works, play a quiz or a game, and talk with you on a voice call. What would you like to do?", ts: Date.now(), mine:false, senderName:'Pip' }];
    }
    setMood('idle', 'Your Driftline assistant');
    renderMessages();
    renderChatList();
  }

  function isBusy() { return busy; }
  function feedback(v) { if (v === 'down') history.push({ role:'system', content:'The user gave your previous reply a thumbs down. Be more precise, direct and helpful from now on.' }); }

  function hydrate(msgs){ history = (msgs || []).filter(m => m.kind === 'text' && m.text && !m.streaming).slice(-MAX_HISTORY).map(m => ({ role: m.mine ? 'user' : 'assistant', content: m.text })); }
  async function voiceTurn(text, signal){
    history.push({ role:'user', content:text });
    let live = { ctx:'', sources:[] };
    try{ if (LIVE_RE.test(text) || URL_RE.test(text) || /\bweather\b/i.test(text)) live = await gatherLive(text); }catch(e){}
    const liveMsg = live.ctx ? [{ role:'system', content:'Live data fetched just now. Use it and do not invent details beyond it:\n' + live.ctx.slice(0, 6000) }] : [];
    const sys = SYSTEM + pipKB() + pipLangRule() + '\n\nYou are on a live voice call. Answer in one to three short spoken sentences. No lists, no markdown, no code, no web addresses. Never reply with SEARCH:, READ:, IMAGE: or OPEN: lines, just answer. Current date and time: ' + new Date().toString().replace(/ GMT.*$/, '') + '.';
    const res = await pipFetch(ENDPOINT, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ model:MODEL, stream:false, messages:[{ role:'system', content:sys }, ...history.slice(-14), ...liveMsg] }), signal });
    if (!res.ok) throw { status:res.status };
    const j = await res.json();
    const t = clean((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, '').replace(/[*_#`>]/g, '').replace(/^\s*(SEARCH|READ|IMAGE|OPEN)\s*:.*$/gim, '').trim().replace(/^(i'?m sorry|sorry|i apologi[sz]e)[^.!?]*[.!?]\s+(?=\S)/i, '');
    if (!t) throw { silent:true };
    history.push({ role:'assistant', content:t });
    try{ addLocalMessage('bot-pip', { kind:'text', text:text, ts:Date.now(), mine:true, senderName:'You', viaCall:true }); addLocalMessage('bot-pip', { kind:'text', text:t, ts:Date.now(), mine:false, senderName:'Pip', viaCall:true }); }catch(e){}
    return t;
  }
  return { send, stop, newConversation, isBusy, feedback, sendAudio, readFile, regenerate, Tools, hydrate, voiceTurn };
})();

function ensurePipChat(){
  if (state.chats.has('bot-pip')) return state.chats.get('bot-pip');
  const chat = { id:'bot-pip', type:'bot', name:'Pip', avatarUrl:'', avatarCustom:false, nameCustom:false, messages: [
    { id: uid(), kind:'text', text: "Hello, I am Pip, your Driftline assistant. I can answer questions, look things up live, explain how Driftline works, play a quiz or a game, and talk with you on a voice call. What would you like to do?", ts: Date.now(), mine:false, senderName:'Pip' }
  ], lastActivity: Date.now() };
  state.chats.set('bot-pip', chat);
  return chat;
}

function readFileAsDataURL(file){
  return new Promise((resolve,reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function sendFileMessage(chatId, file){
  if (file.size > FILE_MAX_BYTES){ toast('That file is too large for a direct connection (30 MB max)'); return; }
  const chat = state.chats.get(chatId); if (!chat) return;
  if (!RecUI.live(chat)){ toast('Files go straight to the other phone. Try again when they are online.'); return; }
  const dataUrl = await readFileAsDataURL(file);
  const kind = file.type.startsWith('image/') ? 'image' : 'file';
  const id = await streamFileToChat(chat, uid(), kind, file.name, file.type, file.size, dataUrl);
  addLocalMessage(chatId, { id, kind, name:file.name, size:file.size, dataUrl, ts:Date.now(), mine:true });
}
async function sendVoiceMessage(chatId, blob, dur, mime){
  const chat = state.chats.get(chatId); if (!chat) return;
  const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  const ext = /mp4|aac/.test(mime || '') ? 'm4a' : /ogg/.test(mime || '') ? 'ogg' : 'webm';
  const id = await streamFileToChat(chat, uid(), 'audio', 'voice-message.' + ext, mime || 'audio/webm', blob.size, dataUrl, { dur:Math.round(dur * 10) / 10 });
  addLocalMessage(chatId, { id, kind:'audio', dataUrl, dur:Math.round(dur * 10) / 10, mime, ts:Date.now(), mine:true });
}
async function streamFileToChat(chat, fileId, kind, name, mime, size, dataUrl, extra){
  const base64 = dataUrl.split(',')[1] || '';
  const start = envelopeForChat(chat, Object.assign({ type:'file-start', fileId, kind, name, mime, size }, extra || {}));
  routeOutgoing(chat, start);
  for (let i = 0; i < base64.length; i += FILE_CHUNK_SIZE){
    routeOutgoing(chat, envelopeForChat(chat, { type:'file-chunk', fileId, data:base64.slice(i, i + FILE_CHUNK_SIZE) }));
    await drainIfNeeded(chat);
  }
  routeOutgoing(chat, envelopeForChat(chat, { type:'file-end', fileId }));
  return start.id;
}function drainIfNeeded(chat){
  const dcs = chat.type==='direct' ? [state.peers.get(chat.peerId)?.dc] :
    (chat.isHost ? Array.from(chat.memberIds).map(pid=>state.peers.get(pid)?.dc) : [state.peers.get(chat.hostPeerId)?.dc]);
  const busy = dcs.some(dc => dc && dc.bufferedAmount > 262144);
  if (!busy) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, 25));
}

/* ============================================================
   NETWORK: one-link connect, saved contacts, auto-reconnect
   ============================================================ */
const SIGNAL = (() => { try{ const s = JSON.parse(localStorage.getItem('dl.signal')||'null'); if (s && s.host) return s; }catch(e){} return { host:'0.peerjs.com', port:443, path:'/', key:'peerjs', secure:true }; })();
const ICE = { iceServers: [
  { urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun2.l.google.com:19302','stun:stun3.l.google.com:19302'] },
  { urls:'stun:stun.cloudflare.com:3478' },
  { urls:'stun:global.stun.twilio.com:3478' },
  { urls:['turn:eu-0.turn.peerjs.com:3478','turn:us-0.turn.peerjs.com:3478'], username:'peerjs', credential:'peerjsp' },
  { urls:['turn:openrelay.metered.ca:80','turn:openrelay.metered.ca:443','turn:openrelay.metered.ca:443?transport=tcp'], username:'openrelayproject', credential:'openrelayproject' }
] };
try{ const _t = JSON.parse(localStorage.getItem('dl.turn') || 'null'); if (_t && _t.url) ICE.iceServers.push({ urls:_t.url, username:_t.user || '', credential:_t.cred || '' }); }catch(e){}
const NETLS = { get(k, d){ try{ const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; }catch(e){ return d; } }, set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} } };
const myPeerId = () => 'dl-' + String(state.profile.id).replace(/[^a-z0-9]/gi,'').slice(0,20);
const baseUrl = () => location.origin + location.pathname.replace(/index\.html$/,'');
const contactLink = () => baseUrl() + '#/c/' + myPeerId() + '/' + encodeURIComponent(state.profile.name || 'Contact') + (IK.mine() ? '/' + IK.mine() : '');
const groupLink = (chat) => baseUrl() + '#/g/' + chat.id + '/' + (chat.isHost ? myPeerId() : chat.hostPeerId) + '/' + encodeURIComponent(chat.name || 'Group');

const Sig = {
  blocked:false, ws:null, ready:false, hb:null, retry:0, timer:null, taken:false,
  start(){
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    if (!state.profile.id) return;
    clearTimeout(this.timer);
    if (this.blocked) return;
    let token = localStorage.getItem('dl.tok'); if (!token){ token = Math.random().toString(36).slice(2, 14) + Date.now().toString(36); try{ localStorage.setItem('dl.tok', token); }catch(e){} }
    const url = `${SIGNAL.secure?'wss':'ws'}://${SIGNAL.host}:${SIGNAL.port}${SIGNAL.path}peerjs?key=${SIGNAL.key}&id=${myPeerId()}&token=${token}`;
    let ws; try{ ws = new WebSocket(url); }catch(e){ this.later(); return; }
    this.ws = ws; netStatus('connecting');
    ws.onmessage = (ev) => { let m; try{ m = JSON.parse(ev.data); }catch(e){ return; } this.onMsg(m); };
    ws.onclose = () => { if (this.ws !== ws) return; this.ready = false; clearInterval(this.hb); this.ws = null; netStatus(this.taken ? 'taken' : 'offline'); this.later(); };
    ws.onerror = () => { try{ ws.close(); }catch(e){} };
  },
  later(){ clearTimeout(this.timer); const d = this.taken ? 6000 : Math.min(30000, 1500 * Math.pow(1.7, this.retry++)); this.timer = setTimeout(() => this.start(), d); },
  onMsg(m){
    switch(m.type){
      case 'OPEN': this.ready = true; this.retry = 0; this.taken = false; clearInterval(this.hb); this.hb = setInterval(() => { try{ this.ws.send('{"type":"HEARTBEAT"}'); }catch(e){} }, 5000); netStatus('online'); Mesh.onOnline(); break;
      case 'ID-TAKEN': this.taken = true; try{ this.ws.close(); }catch(e){} break;
      case 'INVALID-KEY': toast('The connection server rejected this app'); break;
      case 'ERROR': break;
      default: Mesh.onSignal(m);
    }
  },
  send(type, dst, payload){ if (!this.ready) return sigViaHub(type, dst, payload); try{ this.ws.send(JSON.stringify({ type, dst, payload })); return true; }catch(e){ return false; } }
};
Sig.blocked = true;
function netStatus(s){
  state.net = s;
  const eff = (s !== 'online' && s !== 'taken' && window.__hubSt === 'online') ? 'online' : s;
  document.documentElement.dataset.net = eff;
  const el = $('#netPill'); if (el){ el.dataset.s = eff; el.title = eff === 'online' ? (s === 'online' ? 'Online. Direct connections ready.' : 'Online. Messages are delivered through the secure inbox.') : eff === 'taken' ? 'Driftline is open in another window' : eff === 'connecting' ? 'Connecting...' : 'Offline. Check your internet connection.'; }
  const lbl = $('#netLbl'); if (lbl) lbl.textContent = ({ online:'Online', connecting:'Connecting', offline:'Offline', taken:'Open elsewhere' })[eff] || '';
}
const Mesh = {
  q: Promise.resolve(),
  contacts(){ return NETLS.get('dl.contacts', []); },
  groups(){ return NETLS.get('dl.groups', []); },
  isContact(id){ return this.contacts().some(c => c.id === id); },
  list(k){ return NETLS.get(k, []); },
  isDeleted(id){ return this.list('dl.deleted').includes(id); },
  isBlocked(id){ return this.list('dl.blocked').includes(id); },
  mark(k, id, on){ let l = this.list(k).filter(x => x !== id); if (on) l.push(id); NETLS.set(k, l); },
  removeContact(id){ NETLS.set('dl.contacts', this.contacts().filter(c => c.id !== id)); this.mark('dl.deleted', id, true); },
  block(id){ this.removeContact(id); this.mark('dl.blocked', id, true); },
  unblock(id){ this.mark('dl.blocked', id, false); },
  undelete(id){ this.mark('dl.deleted', id, false); },
  saveContact(id, name, avatarUrl){
    const list = this.contacts(); let c = list.find(x => x.id === id);
    if (!c){ c = { id, name: name || 'Contact', avatarUrl:'' }; list.push(c); }
    if (name) c.name = name;
    if (avatarUrl != null) c.avatarUrl = (avatarUrl && avatarUrl.length < 60000) ? avatarUrl : '';
    NETLS.set('dl.contacts', list);
  },
  saveGroups(){
    const out = [];
    state.chats.forEach(c => { if (c.type === 'group') out.push({ id:c.id, name:c.name, avatarUrl:(c.avatarUrl && c.avatarUrl.length < 60000) ? c.avatarUrl : '', gs:c.gs||null, gsMine:c.gsMine||null, isHost:!!c.isHost, hostPeerId:c.hostPeerId||'', members:Array.from(c.memberIds||[]), nameCustom:!!c.nameCustom }); });
    NETLS.set('dl.groups', out);
  },
  restore(){
    this.contacts().forEach(c => { const chat = ensureDirectChatForPeer(c.id, c.name); if (c.avatarUrl && !chat.avatarCustom) chat.avatarUrl = c.avatarUrl; getRec(c.id, c.name).chatId = chat.id; });
    this.groups().forEach(g => {
      const chat = ensureGroupChat(g.id, g.name, g.hostPeerId, g.avatarUrl); chat.isHost = g.isHost; chat.nameCustom = !!g.nameCustom; chat.gs = g.gs || null; chat.gsMine = g.gsMine || null;
      (g.members||[]).forEach(m => { chat.memberIds.add(m); getRec(m, 'Member'); });
      if (!g.isHost && g.hostPeerId) getRec(g.hostPeerId, 'Host');
    });
  },
  wanted(){ // everyone we should stay connected to
    const ids = new Set(); this.contacts().forEach(c => ids.add(c.id));
    state.chats.forEach(c => { if (c.type === 'group' && !c.isHost && c.hostPeerId) ids.add(c.hostPeerId); });
    ids.delete(myPeerId()); return Array.from(ids);
  },
  onOnline(){ this.wanted().forEach(id => this.dial(id)); },
  tick(){
    if (!Sig.ready) { Sig.start(); return; }
    this.wanted().forEach(id => {
      const r = getRec(id);
      if (!directOpen(r)){
        if (r.pc && Date.now() - (r.pcAt||0) > 25000) dropLink(r);
        if (!r.pc) this.dial(id);
        relayPing(r);
        if (r.status === 'connected' && !relayAlive(r) && !directOpen(r)) setStatus(r, r.pc ? 'connecting' : 'disconnected');
      }
    });
  },
  dial(id){
    if (id === myPeerId()) return;
    const rec = getRec(id); if (rec.pc && (rec.status === 'connecting' || rec.status === 'connected' || rec.status === 'reconnecting')) return;
    if (!Sig.ready && !(canHub(id) && Hub.st === 'online')){ Sig.start(); return; }
    if (typeof RTCPeerConnection === 'undefined'){ relayPing(rec); return; }
    makeLink(rec, true); relayPing(rec);
  },
  onSignal(m){ this.q = this.q.then(() => handleSignal(m)).catch(e => console.warn('signal', e)); }
};

function getRec(id, name){
  let rec = state.peers.get(id);
  if (!rec){ rec = { id, name: name||'Contact', pc:null, dc:null, status:'disconnected', chatId:null, pendingGroup:null, outbox:[], pend:[], since:0 }; state.peers.set(id, rec); }
  else if (name && (!rec.name || rec.name === 'Contact')) rec.name = name;
  return rec;
}
function setStatus(rec, status){
  if (rec.status === status) return;
  rec.status = status; if (status === 'connecting') rec.since = Date.now();
  renderChatList();
  const chat = state.activeChatId ? state.chats.get(state.activeChatId) : null;
  if (chat && chat.type === 'direct' && chat.peerId === rec.id){ const sub = $('#chatSub'); if (sub) sub.textContent = peerStatusLabel(rec.id); }
}
function updatePeerStatus(peerId, status){ const r = state.peers.get(peerId); if (r) setStatus(r, status); }
/* Relay: when a direct WebRTC link cannot form (strict mobile networks), messages travel through the signaling socket. */
function relayRaw(id, str){ if (!Sig.ready || str.length > 160000) return false; try{ Sig.send('CANDIDATE', id, { dl:1, d:str }); return true; }catch(e){ return false; } }
function relayAlive(rec){ return !!(rec && rec.relayAt && Date.now() - rec.relayAt < 35000); }
function directOpen(rec){ return !!(rec && rec.dc && rec.dc.readyState === 'open'); }
function introduce(rec, send){
  try{ if (window.__myThumb) send(JSON.stringify({ type:'chat', kind:'prof', id:uid(), ts:Date.now(), senderId:state.profile.id, senderName:state.profile.name||'Someone', senderThumb:(window.__myThumbL || window.__myThumb), chatKind:'direct' })); const dc0 = state.chats.get('d-' + rec.id); if (dc0 && dc0.eddies && dc0.eddies.length) send(JSON.stringify({ type:'chat', kind:'eddies', id:uid(), ts:Date.now(), senderId:state.profile.id, senderName:state.profile.name||'Someone', chatKind:'direct', list:dlEddyList(dc0) })); }catch(e){}
  send(JSON.stringify({ type:'hello', senderId: state.profile.id, senderName: state.profile.name||'Someone', avatarUrl: state.profile.avatarUrl||'', peerId: myPeerId(), groupOnly: !Mesh.isContact(rec.id), ik: Mesh.isContact(rec.id) ? IK.mine() : undefined }));
  state.chats.forEach(c => { if (c.type === 'group' && !c.isHost && c.hostPeerId === rec.id) send(JSON.stringify({ type:'group-join', groupId:c.id, groupName:c.name, senderName: state.profile.name||'Someone' })); });
}
function flushOutbox(rec, send){
  const ob = rec.outbox.splice(0); ob.forEach(o => { try{ send(o); }catch(e){} });
  if (rec.fq && rec.fq.length && directOpen(rec)){ const q = rec.fq.splice(0); rec.fqn = 0; q.forEach(o => { try{ rec.dc.send(o); }catch(e){} }); }
  state.chats.forEach(c => { if (c.type === 'direct' && c.peerId === rec.id) c.messages.forEach(m => { if (m.state === 'queued') m.state = 'sent'; }); });
  if (state.view === 'chat') renderMessages();
}
function relayPing(rec){ if (!Sig.ready || Date.now() - (rec.pingAt||0) < 3000) return; rec.pingAt = Date.now(); relayRaw(rec.id, '{"type":"rping"}'); }
function onRelay(rec, d){
  const was = relayAlive(rec); rec.relayAt = Date.now();
  let msg = null; try{ msg = JSON.parse(d); }catch(e){ return; }
  if (!was){
    introduce(rec, x => relayRaw(rec.id, x));
    if (rec.status !== 'connected') setStatus(rec, 'connected');
    if (!directOpen(rec)) flushOutbox(rec, x => relayRaw(rec.id, x));
    Mesh.saveGroups();
  }
  if (msg.type === 'rping'){ relayRaw(rec.id, '{"type":"rpong"}'); return; }
  if (msg.type === 'rpong') return;
  handleIncoming(rec.id, d);
}
function dropLink(rec, keepStatus){
  const pc = rec.pc, dc = rec.dc; rec.pc = null; rec.dc = null; rec.pend = []; rec.cid = null;
  try{ if (dc){ dc.onclose = dc.onmessage = dc.onopen = null; dc.close(); } }catch(e){}
  try{ if (pc){ pc.onconnectionstatechange = pc.ontrack = pc.onicecandidate = pc.onnegotiationneeded = pc.ondatachannel = null; pc.close(); } }catch(e){}
  if (!keepStatus) setStatus(rec, relayAlive(rec) ? 'connected' : 'disconnected');
}
function makeLink(rec, initiator, cid){
  dropLink(rec, true);
  const pc = new RTCPeerConnection(ICE);
  rec.pc = pc; rec.cid = cid || (Math.random().toString(36).slice(2, 10)); rec.initiator = initiator; rec.first = initiator;
  rec.polite = myPeerId() > rec.id; rec.making = false; rec.pend = [];
  rec.pcAt = Date.now();
  setStatus(rec, relayAlive(rec) ? 'connected' : 'connecting');
  pc.onicecandidate = (e) => { if (e.candidate) Sig.send('CANDIDATE', rec.id, { candidate: e.candidate, cid: rec.cid }); };
  pc.onnegotiationneeded = async () => {
    try{ rec.making = true; await pc.setLocalDescription(); Sig.send('OFFER', rec.id, { description: pc.localDescription, cid: rec.cid, first: !!rec.first }); rec.first = false; }
    catch(e){ console.warn('nego', e); } finally { rec.making = false; }
  };
  pc.ontrack = (ev) => Call.onTrack(rec.id, ev);
  pc.onconnectionstatechange = () => {
    if (rec.pc !== pc) return;
    const s = pc.connectionState;
    if (s === 'connected') setStatus(rec, 'connected');
    else if (s === 'disconnected') { setStatus(rec, 'reconnecting'); setTimeout(() => { if (rec.pc === pc && pc.connectionState === 'disconnected') { try{ pc.restartIce(); }catch(e){} } }, 3000); }
    else if (s === 'failed' || s === 'closed') { dropLink(rec); Call.onLinkLost(rec.id); setTimeout(() => Mesh.dial(rec.id), 4000); }
  };
  if (initiator) attachChannel(rec, pc.createDataChannel('chat'));
  else pc.ondatachannel = (e) => attachChannel(rec, e.channel);
  return pc;
}
function attachChannel(rec, dc){
  rec.dc = dc;
  dc.onopen = () => {
    setStatus(rec, 'connected');
    introduce(rec, x => dc.send(x));
    flushOutbox(rec, x => dc.send(x));
    Mesh.saveGroups();
  };
  dc.onclose = () => { if (rec.dc !== dc) return; dropLink(rec); Call.onLinkLost(rec.id); setTimeout(() => Mesh.dial(rec.id), 3000); };
  dc.onmessage = (ev) => handleIncoming(rec.id, ev.data);
}
function sendToPeer(peerId, obj){
  const rec = state.peers.get(peerId); if (!rec) return;
  const str = typeof obj === 'string' ? obj : JSON.stringify(obj);
  if (directOpen(rec)){ try{ rec.dc.send(str); return; }catch(e){ try{ dropLink(rec); }catch(_){} } }
  if (relayAlive(rec) && relayRaw(peerId, str)) return;
  const t = obj && obj.type, k = obj && obj.kind;
  const hubTypes = ['read','call-request','call-ring','call-accept','call-decline','call-end','chat','ack','friend-request','friend-accept','group-join','group-welcome','group-roster','group-notice','group-leave','group-closed'];
  const big = t === 'chat' && (k === 'image' || k === 'file' || k === 'audio');
  if (t === 'file-start' || t === 'file-chunk' || t === 'file-end' || big){ rec.fq = rec.fq || []; rec.fqn = rec.fqn || 0; if (rec.fqn < 9000000){ rec.fq.push(str); rec.fqn += str.length; } Mesh.dial(peerId); relayPing(rec); return; }
  if ((hubTypes.indexOf(t) >= 0 || (t === 'cowatch' && obj.act !== 'sync')) && !big && canHub(peerId)){ hubSend(peerId, str).then(ok => { if (!ok && t === 'chat' && k === 'text' && rec.outbox.length < 200) rec.outbox.push(str); }); }
  else if (t === 'chat' && k === 'text' && rec.outbox.length < 200) rec.outbox.push(str);
  Mesh.dial(peerId); relayPing(rec);
}async function handleSignal(m){
  const id = m.src, p = m.payload || {};
  if (m.type === 'EXPIRE'){ const r = state.peers.get(id); if (r && r.status === 'connecting' && !(r.dc && r.dc.readyState === 'open')) { dropLink(r); } return; }
  if (m.type === 'LEAVE' || !id) return;
  if (Mesh.isBlocked(id)) return;
  let rec = state.peers.get(id);
  if (m.type === 'CANDIDATE' && p.dl){ onRelay(rec || getRec(id, 'Contact'), String(p.d||'')); return; }
  if (m.type === 'OFFER'){
    if (!rec) rec = getRec(id, 'Contact');
    if (p.first){
      const open = rec.dc && rec.dc.readyState === 'open';
      if (rec.pc && rec.cid !== p.cid){
        if (!open && rec.initiator && myPeerId() < id) return;   // my link wins the tie-break
        makeLink(rec, false, p.cid);
      } else if (!rec.pc) makeLink(rec, false, p.cid);
    } else if (!rec.pc || rec.cid !== p.cid) return;
    const pc = rec.pc, desc = p.description;
    const collision = rec.making || pc.signalingState !== 'stable';
    if (collision && !rec.polite) return;
    await pc.setRemoteDescription(desc);
    const q = rec.pend.splice(0); for (const c of q){ try{ await pc.addIceCandidate(c); }catch(e){} }
    await pc.setLocalDescription();
    Sig.send('ANSWER', id, { description: pc.localDescription, cid: rec.cid });
  } else if (m.type === 'ANSWER'){
    if (!rec || !rec.pc || rec.cid !== p.cid || rec.pc.signalingState !== 'have-local-offer') return;
    await rec.pc.setRemoteDescription(p.description);
    const q = rec.pend.splice(0); for (const c of q){ try{ await rec.pc.addIceCandidate(c); }catch(e){} }
  } else if (m.type === 'CANDIDATE'){
    if (!rec || !rec.pc || rec.cid !== p.cid) return;
    if (!rec.pc.remoteDescription) { rec.pend.push(p.candidate); return; }
    try{ await rec.pc.addIceCandidate(p.candidate); }catch(e){}
  }
}

/* Add a person from a shared link. Happens once; both sides remember each other. */
function addContactFromLink(id, name){
  if (id === myPeerId()){ toast('That is your own link. Send it to someone else.'); return null; }
  Mesh.unblock(id); Mesh.undelete(id);
  Mesh.saveContact(id, name);
  const chat = ensureDirectChatForPeer(id, name); if (name && !chat.nameCustom) chat.name = name;
  getRec(id, name).chatId = chat.id;
  Mesh.dial(id); renderChatList(); return chat;
}
function joinGroupFromLink(gid, hostId, name){
  const mine = state.chats.get(gid);
  if (mine) return mine;
  const chat = ensureGroupChat(gid, name, hostId, ''); chat.isHost = (hostId === myPeerId());
  if (!chat.isHost){ chat.memberIds.add(hostId); getRec(hostId, 'Host'); Mesh.dial(hostId); sendToPeer(hostId, { type:'group-join', groupId:gid, groupName:name, senderName: state.profile.name||'Someone' }); }
  Mesh.saveGroups(); renderChatList(); return chat;
}
function askNameThen(cb){
  if (state.profile.name){ cb(); return; }
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><h3>What should people call you?</h3><p class="desc">This name is shown to the people you connect with. You can change it any time.</p><input class="text-input" id="nmIn" maxlength="24" placeholder="Your name" autocomplete="off"><div class="modal-actions"><button class="btn primary" id="nmGo" style="width:100%">Continue</button></div></div></div>`;
  const go = () => { const v = $('#nmIn').value.trim(); if (!v){ $('#nmIn').focus(); return; } state.profile.name = v; $('#nameInput').value = v; saveProfile(); setTimeout(() => { try{ Bis.presence(); Pair.publish(true); }catch(e){} }, 200); closeModal(); renderRailAvatar(); cb(); };
  $('#nmGo').onclick = go; $('#nmIn').onkeydown = (e) => { if (e.key === 'Enter') go(); }; setTimeout(() => $('#nmIn') && $('#nmIn').focus(), 60);
}
async function handleHash(){
  const h = location.hash || '';
  const clear = () => history.replaceState(null, '', location.pathname + location.search);
  let m = h.match(/^#\/k\/([A-Za-z0-9-]{4,16})/);
  if (m){ clear(); askNameThen(() => connectByCode(m[1])); return true; }
  if (/^#\/b\b/.test(h)){ clear(); showView('biscly'); return true; }
  if (/^#\/pip\b/.test(h)){ clear(); setActiveChat('bot-pip'); return true; }
  if (/^#\/[cg]\//.test(h) && await handOff(h)) return true;
  m = h.match(/^#\/c\/([\w-]+)(?:\/([^/]*))?(?:\/([\w-]{20,}))?/);
  if (m){ const id = m[1], name = m[2] ? decodeURIComponent(m[2]) : 'Contact', ik = m[3] || ''; clear();
    askNameThen(() => { const chat = acceptContact(id, name, ik, false); if (chat){ setActiveChat(chat.id); toast('Connecting to ' + name); try{ sendHandshake(id, "friend-accept", ik); Mesh.dial(id); }catch(e){} } }); return true; }
  m = h.match(/^#\/g\/([\w-]+)\/([\w-]+)(?:\/([^/]*))?/);
  if (m){ const gid = m[1], hid = m[2], name = m[3] ? decodeURIComponent(m[3]) : 'Group'; clear();
    askNameThen(() => { const chat = joinGroupFromLink(gid, hid, name); setActiveChat(chat.id); toast('Joining ' + name); }); return true; }
  return false;
}
function parseAnyLink(text){
  const t = String(text || '').trim(); const i = t.indexOf('#/'); if (i < 0) return false;
  location.hash = t.slice(i); return true;
}

/* ============================================================
   INCOMING PROTOCOL MESSAGES
   ============================================================ */
function ensureDirectChatForPeer(peerId, name){
  let chat = Array.from(state.chats.values()).find(c => c.type==='direct' && c.peerId===peerId);
  if (!chat){
    chat = { id: 'd-'+peerId, type:'direct', name: name||'New contact', nameCustom:false, avatarUrl:'', avatarCustom:false, peerId, messages:[], lastActivity:Date.now() };
    state.chats.set(chat.id, chat);
  }
  return chat;
}
function ensureGroupChat(groupId, groupName, hostPeerId, groupAvatar){
  let chat = state.chats.get(groupId);
  if (!chat){
    chat = { id: groupId, type:'group', name: groupName||'New group', nameCustom:false, avatarUrl: groupAvatar||'', avatarCustom:false, isHost:false, hostPeerId, memberIds:new Set(), messages:[], lastActivity:Date.now() };
    state.chats.set(groupId, chat);
  }
  return chat;
}

function handleIncoming(peerId, raw){
  let msg; try{ msg = JSON.parse(raw); }catch(e){ return; }
  { const r0 = state.peers.get(peerId); if (r0) r0.lastRx = Date.now(); } if (msg && msg.type === 'hb'){ const r1 = state.peers.get(peerId); if (r1) r1.hbSeen = true; return; }
  if (Mesh.isBlocked(peerId)) return;
  const rec = state.peers.get(peerId);

  switch(msg.type){
    case 'hello': {
      if (rec){ rec.name = msg.senderName || rec.name; rec.avatarUrl = msg.avatarUrl || ''; }
      if (msg.groupOnly && !Mesh.isContact(peerId)) break;
      if (Mesh.isDeleted(peerId) && !Mesh.isContact(peerId)) break;
      const chat = ensureDirectChatForPeer(peerId, msg.senderName);
      if (msg.senderName && !chat.nameCustom) chat.name = msg.senderName;
      if (msg.avatarUrl && !chat.avatarCustom) chat.avatarUrl = msg.avatarUrl;
      if (rec) rec.chatId = chat.id;
      const fresh = !Mesh.isContact(peerId);
      Mesh.saveContact(peerId, msg.senderName, msg.avatarUrl);
      if (fresh){ if (document.visibilityState === 'visible' && !Call.s){ closeModal(); closeSheet(); setActiveChat(chat.id); } else window.__openChat = chat.id; }
      if (fresh && document.visibilityState === 'visible') toast(chat.name + ' is now connected with you');
      if (!chat.__seen){ chat.__seen = true; chat.messages.push({ kind:'system', text: fresh ? `${chat.name} connected with you` : `Connected with ${chat.name}`, ts:Date.now() }); if (fresh) edNotify(chat.name, 'connected with you on Driftline. Tap to chat.', { tag:'contact', chat:chat.id }); }
      renderChatList();
      if (state.activeChatId === chat.id) renderChatMain();
      break;
    }
    case 'group-join': {
      const chat = state.chats.get(msg.groupId);
      if (!chat || !chat.isHost){ sendToPeer(peerId, { type:'group-gone', groupId: msg.groupId }); break; }
      const fresh = !chat.memberIds.has(peerId); chat.memberIds.add(peerId); setTimeout(() => sendRoster(chat), 500);
      sendToPeer(peerId, { type:'group-welcome', gs: chat.gs || null, groupId: chat.id, name: chat.name, avatarUrl: chat.avatarUrl || '', members: Array.from(chat.memberIds).map(pid => (state.peers.get(pid) || {}).name || 'Member').concat([state.profile.name || 'Host']) });
      if (fresh){
        const nm = msg.senderName || (rec && rec.name) || 'Someone';
        chat.messages.push({ kind:'system', text: nm + ' joined', ts:Date.now() });
        chat.memberIds.forEach(pid => { if (pid !== peerId) sendToPeer(pid, { type:'group-notice', groupId: chat.id, text: nm + ' joined' }); });
        Mesh.saveGroups(); renderChatList(); if (state.activeChatId === chat.id) renderMessages();
        edNotify(chat.name, nm + ' joined the group', { tag:'g-' + chat.id });
      }
      break;
    }
    case 'group-welcome': {
      const chat = ensureGroupChat(msg.groupId, msg.name, peerId, msg.avatarUrl);
      chat.hostPeerId = peerId; chat.memberIds.add(peerId);
      if (msg.name && !chat.nameCustom) chat.name = msg.name;
      if (msg.avatarUrl && !chat.avatarCustom) chat.avatarUrl = msg.avatarUrl;
      if (msg.gs && typeof msg.gs === 'object') chat.gs = msg.gs;
      if (!chat.__joined){ if (chat.gs && chat.gs.welcome) chat.messages.push({ kind:'system', text:String(chat.gs.welcome).slice(0,240), ts:Date.now() }); chat.__joined = true; chat.messages.push({ kind:'system', text: 'You joined ' + chat.name + (msg.members && msg.members.length ? '. In this group: ' + msg.members.slice(0, 12).join(', ') : ''), ts:Date.now() }); }
      Mesh.saveGroups(); renderChatList(); if (state.activeChatId === chat.id) renderChatMain();
      break;
    }
    case 'group-meta': {
      const chat = state.chats.get(msg.groupId); if (!chat || chat.isHost || chat.hostPeerId !== peerId) break;
      if (msg.name) chat.name = String(msg.name).slice(0, 40);
      if (msg.avatarUrl) chat.avatarUrl = msg.avatarUrl;
      if (msg.gs && typeof msg.gs === 'object'){ const g = msg.gs; chat.gs = { desc:String(g.desc||'').slice(0,240), rules:String(g.rules||'').slice(0,600), welcome:String(g.welcome||'').slice(0,240), bg:String(g.bg||'none').slice(0,12), bgImg:/^data:image\//.test(g.bgImg||'') ? g.bgImg : '' }; }
      chat.messages.push({ kind:'system', text:'The group settings were updated', ts:Date.now() });
      Mesh.saveGroups(); renderChatList(); if (state.activeChatId === chat.id) renderChatMain();
      break;
    }
    case 'group-notice': {
      const chat = state.chats.get(msg.groupId); if (!chat) break;
      chat.messages.push({ kind:'system', text: String(msg.text||'').slice(0,120), ts:Date.now() });
      if (state.activeChatId === chat.id) renderMessages();
      break;
    }
    case 'ack': { markDelivered(peerId, msg.id, msg.g); break; }
    case 'read': { dlGotRead(peerId, msg); break; }
    case 'group-leave': {
      const chat = state.chats.get(msg.groupId); if (!chat || !chat.isHost) break;
      chat.memberIds.delete(peerId); const nm = (rec && rec.name) || 'Someone';
      chat.messages.push({ kind:'system', text: nm + ' left', ts:Date.now() });
      chat.memberIds.forEach(pid => sendToPeer(pid, { type:'group-notice', groupId: chat.id, text: nm + ' left' }));
      Mesh.saveGroups(); renderChatList(); if (state.activeChatId === chat.id) renderMessages(); break;
    }
    case 'group-closed': {
      const chat = state.chats.get(msg.groupId); if (!chat) break;
      chat.messages.push({ kind:'system', text:'The host closed this group', ts:Date.now() });
      if (state.activeChatId === chat.id) renderMessages(); break;
    }
    case 'group-gone': { toast('That group is no longer available'); break; }
    case 'chat': {
      routeIncomingChat(peerId, msg);
      break;
    }
    case 'profile-update': {
      if (rec){
        if (msg.name) rec.name = msg.name;
        rec.avatarUrl = msg.avatarUrl || '';
        const chat = rec.chatId ? state.chats.get(rec.chatId) : null;
        if (chat && chat.type==='direct'){
          if (msg.name && !chat.nameCustom) chat.name = msg.name;
          if (!chat.avatarCustom) chat.avatarUrl = msg.avatarUrl || '';
          renderChatList();
          if (state.activeChatId===chat.id) renderChatMain();
        }
      }
      break;
    }
    case 'group-avatar': {
      const chat = state.chats.get(msg.groupId);
      if (chat && !chat.avatarCustom){
        chat.avatarUrl = msg.avatarUrl || '';
        renderChatList();
        if (state.activeChatId===chat.id) renderChatMain();
      }
      break;
    }
    case 'group-rename': {
      const chat = state.chats.get(msg.groupId);
      if (chat && !chat.nameCustom && msg.name){
        chat.name = msg.name;
        renderChatList();
        if (state.activeChatId===chat.id) renderChatMain();
      }
      break;
    }
    case 'file-start': {
      state.incomingFiles.set(msg.fileId, { name:msg.name, mime:msg.mime, size:msg.size, kind:msg.kind, chunks:[], meta: msg });
      break;
    }
    case 'file-chunk': {
      const f = state.incomingFiles.get(msg.fileId);
      if (f) f.chunks.push(msg.data);
      break;
    }
    case 'file-end': {
      const f = state.incomingFiles.get(msg.fileId);
      if (!f) break;
      const dataUrl = `data:${f.mime};base64,${f.chunks.join('')}`;
      state.incomingFiles.delete(msg.fileId);
      routeIncomingChat(peerId, Object.assign({}, f.meta, { kind:f.kind, dataUrl, size:f.size, name:f.name }));
      break;
    }
    case 'typing': {
      const chatId = resolveChatIdForIncoming(peerId, msg);
      if (chatId===state.activeChatId){
        const note = $('#typingNote');
        if (note){
          note.textContent = `${msg.senderName||'Someone'} is typing…`;
          clearTimeout(note._t);
          note._t = setTimeout(()=>{ note.textContent=''; }, 1600);
        }
      }
      break;
    }
    case 'friend-request': Bis.incoming(peerId, msg); break;
      case 'friend-accept': {
        if (msg.ik) IK.set(peerId, msg.ik);
        (async () => {
          const proofOk = msg.proof && HAS_CRYPTO && msg.proof === (await sha256hex('proof|' + IK.mine())).slice(0, 16);
          const known = Mesh.isContact(peerId);
          if (!(proofOk || known || expecting.has(peerId))){ Bis.incoming(peerId, msg); return; }
          const nm = String(msg.name || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 24) || (rec && rec.name) || 'Contact';
          if (known) return;
          const ch = acceptContact(peerId, nm, msg.ik, true); if (!ch) return;
          Bis.reqs = Bis.reqs.filter(r => r.id !== peerId); LS.set('dl.reqs', Bis.reqs);
          Notif.add({ type:'friend', title:nm + ' is now connected with you', body:'Tap to say hello.', chat:ch.id });
          edNotify(nm, 'is now connected with you on Driftline.', { tag:'contact-' + peerId, chat:ch.id, force:false });
          if (!document.hidden && !Call.s && !GCall.s){ toast(nm + ' connected with you'); }
          renderChatList(); Bis.paint();
        })();
        break;
      }
    case 'group-roster': { const gc = state.chats.get(msg.groupId); if (gc && !gc.isHost && gc.hostPeerId === peerId && Array.isArray(msg.list)) gc.roster = msg.list.slice(0, 60).filter(x => x && /^dl-[\w-]+$/.test(x.pid)).map(x => ({ pid:x.pid, name:String(x.name || '').slice(0, 24) })); break; }
      case 'call-request': Call.incoming(peerId, msg); break;
    case 'call-ring': Call.onRing(peerId, msg); break;
    case 'call-accept': Call.onAccepted(peerId, msg); break;
    case 'call-decline': Call.declined(peerId, msg); break;
    case 'call-end': Call.ended(peerId, msg); break;
  }
}

function resolveChatIdForIncoming(peerId, msg){
  if (msg.chatKind==='group' && msg.groupId) return msg.groupId;
  const rec = state.peers.get(peerId);
  return rec ? (rec.chatId || ('d-'+peerId)) : null;
}

function routeIncomingChat(peerId, msg){
  const rec = state.peers.get(peerId);
  if (msg.chatKind==='group' && msg.groupId){
    const chat = state.chats.get(msg.groupId);
    if (!chat) return;
    if (chat.isHost){
      forwardGroup(chat, peerId, msg);
    }
    pushIncomingMessage(chat.id, msg);
  } else {
    const chat = ensureDirectChatForPeer(peerId, rec ? rec.name : msg.senderName);
    if (!Mesh.isContact(peerId)){ Mesh.undelete(peerId); Mesh.saveContact(peerId, rec ? rec.name : msg.senderName, rec ? rec.avatarUrl : ''); if (rec) rec.chatId = chat.id; }
    pushIncomingMessage(chat.id, msg);
  }
}

function pushIncomingMessage(chatId, msg){
  const chat = state.chats.get(chatId); if (!chat) return;
  if (msg.kind === 'gcall'){ GCall.onSignal(chat, msg); return; }
  if (dlIncoming(chat, chatId, msg)) return;
  if (msg.kind === 'react'){ const tm = chat.messages.find(x => x.id === msg.mid); if (tm){ applyReaction(tm, String(msg.e || '').slice(0, 40), msg.senderName || chat.name || 'x', !!msg.on); if (chatId === state.activeChatId && state.view === 'chat') renderMessages(); } return; }
  if (msg.id && chat.messages.some(x => x.id === msg.id)){ dlAck(chat, msg); return; }
  const base = { id:msg.id, ts:msg.ts || Date.now(), mine:false, senderName:msg.senderName, senderId:msg.senderId, senderThumb:(chat.type === 'group') ? dlThumbLearn(msg) : undefined };
  let entry;
  if (msg.kind === 'text') entry = Object.assign(base, { kind:'text', text:String(msg.text || '').slice(0, 20000), reply:msg.reply || null, eddy:msg.eddy ? { name:String(msg.eddy.name || '').slice(0, 40), pal:(msg.eddy.pal | 0), shape:(msg.eddy.shape | 0), av:dlThumbOk(msg.eddy.av) ? msg.eddy.av : '' } : null, eddyId:msg.eddyId });
  else if (msg.kind === 'poll'){ const opts = Array.isArray(msg.opts) ? msg.opts.slice(0, 6).map(o => String(o).slice(0, 60)) : []; if (!msg.q || opts.length < 2) return; entry = Object.assign(base, { kind:'poll', q:String(msg.q).slice(0, 120), opts, votes:{} }); }
  else if (msg.kind === 'image') entry = Object.assign(base, { kind:'image', name:msg.name, dataUrl:msg.dataUrl });
  else if (msg.kind === 'audio') entry = Object.assign(base, { kind:'audio', dataUrl:msg.dataUrl, dur:+msg.dur || 0, mime:msg.mime });
  else entry = Object.assign(base, { kind:'file', name:msg.name, size:msg.size, dataUrl:msg.dataUrl });
  chat.messages.push(entry); chat.lastActivity = Date.now();
  const inChat = chatId === state.activeChatId && state.view === 'chat' && !document.hidden;
  if (inChat) renderMessages(); else chat.unread = (chat.unread || 0) + 1;
  renderChatList(); edBeep('recv');
  const meta = Meta.get(chatId);
  if (!inChat && !meta.muted){
    const who = chat.type === 'group' ? (msg.senderName || 'Someone') + ' in ' + chat.name : chat.name;
    const body = entry.kind === 'text' ? entry.text.slice(0, 120) : entry.kind === 'audio' ? 'Voice message' : entry.kind === 'image' ? 'Photo' : 'File';
    Notif.add({ type:'message', title:who, body, chat:chatId, tag:'m-' + chatId });
    if (!document.hidden) toast(who + ': ' + body.slice(0, 50));
    edNotify(who, body, { tag:'chat-' + chatId, chat:chatId, force:false });
  }
  dlAck(chat, msg);
  if (entry.kind === 'text'){ try{ edOnMessage(chat, { text:entry.text, mine:false }); }catch(e){} }
}
/* ============================================================
   CALLS (voice / video) - negotiated on the same link, no glare
   ============================================================ */
const Call = {
  s:null, remote:new MediaStream(), timer:null, ring:null,
  async media(kind){
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('insecure'), { name:'InsecureContext' });
    const audio = { echoCancellation:true, noiseSuppression:true, autoGainControl:true };
    try{ return await navigator.mediaDevices.getUserMedia(kind === 'video' ? { audio, video:{ facingMode:'user', width:{ ideal:640 }, height:{ ideal:480 }, frameRate:{ ideal:24 } } } : { audio }); }
    catch(e){
      if (kind === 'video' && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError' || e.name === 'NotReadableError')){ toast('No usable camera, switching to a voice call'); const st = await navigator.mediaDevices.getUserMedia({ audio }); st.__audioOnly = true; return st; }
      throw e;
    }
  },
  why(e){
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone or camera is blocked. Allow it in Chrome: tap the lock icon, then Permissions.';
    if (n === 'NotFoundError') return 'No microphone was found on this device.';
    if (n === 'NotReadableError') return 'The microphone or camera is being used by another app.';
    if (n === 'InsecureContext') return 'Calls need a secure (https) page.';
    return 'Could not start the call: ' + ((e && e.message) || 'unknown error');
  },
  request(peerId, kind){
    const rec = getRec(peerId);
    if (this.s){ toast('You are already in a call'); return; }
    if (!directOpen(rec)){
      if (rec.__cw) return; rec.__cw = true; toast('Connecting a secure line...'); Mesh.dial(peerId); let n = 0;
      const iv = setInterval(() => { n++;
        if (directOpen(rec)){ clearInterval(iv); rec.__cw = false; Call.request(peerId, kind); }
        else if (n > 40){ clearInterval(iv); rec.__cw = false; toast('Could not reach them yet. Ask them to open Driftline, then try again.'); }
        else if (n % 8 === 0) Mesh.dial(peerId); }, 500);
      return;
    }
    this.s = { peerId, kind, phase:'calling', startedAt:0, muted:false, camOff:false };
    sendToPeer(peerId, { type:'call-request', kind, senderName: state.profile.name||'Someone' });
    this.ui(); this.s.to = setTimeout(() => { if (this.s && this.s.phase === 'calling'){ sendToPeer(peerId, { type:'call-end' }); this.close('No answer'); } }, 45000);
  },
  incoming(peerId, msg){
    const rec = state.peers.get(peerId);
    if (this.s){ sendToPeer(peerId, { type:'call-decline', busy:true }); return; }
    this.s = { peerId, kind: msg.kind === 'video' ? 'video' : 'audio', phase:'ringing', startedAt:0, muted:false, camOff:false };
    this.ui(); this.ringStart();
    this.s.to = setTimeout(() => { if (this.s && this.s.phase === 'ringing'){ sendToPeer(peerId, { type:'call-decline' }); (Notif.add({ type:'call', title:'Missed call from ' + ((state.peers.get(this.s && this.s.peerId) || {}).name || 'someone'), body:'Tap to open the chat.', chat:((state.peers.get(this.s && this.s.peerId) || {}).chatId || '') }), this.close('Missed call')); } }, 45000);
    edNotify((rec ? rec.name : 'Someone') + ' is calling', 'Incoming ' + (this.s.kind === 'video' ? 'video' : 'voice') + ' call', { tag:'call', force:true });
  },
  attach(){
    const s = this.s, rec = state.peers.get(s.peerId); if (!rec || !rec.pc){ this.close('Connection lost'); return; }
    s.senders = s.stream.getTracks().map(t => rec.pc.addTrack(t, s.stream));
  },
  onTrack(peerId, ev){ if (GCall.onTrack(peerId, ev)) return;
    if (!this.s || this.s.peerId !== peerId) return;
    const st = ev.streams && ev.streams[0] ? ev.streams[0] : (this.remote.addTrack(ev.track), this.remote);
    this.s.remoteStream = st;
    const v = $('#callRemote'); if (v){ v.srcObject = st; v.play && v.play().catch(() => {}); }
    ev.track.onunmute = () => { const vv = $('#callRemote'); if (vv && vv.paused) vv.play().catch(() => {}); this.ui(true); };
    this.ui(true);
  },
  onLinkLost(peerId){ if (this.s && this.s.peerId === peerId && this.s.phase === 'live') this.close('Connection lost'); },
  close(note){
    const s = this.s; this.s = null; this.ringStop(); clearInterval(this.timer);
    if (s){ clearTimeout(s.to); if (s.stream) s.stream.getTracks().forEach(t => t.stop());
      const rec = state.peers.get(s.peerId); if (rec && rec.pc && s.senders) s.senders.forEach(x => { try{ rec.pc.removeTrack(x); }catch(e){} }); }
    this.remote = new MediaStream();
    const el = $('#callScreen'); if (el) el.remove(); document.body.classList.remove('in-call');
    if (note) toast(note);
  },
  toggleMute(){ const s = this.s; if (!s || !s.stream) return; s.muted = !s.muted; s.stream.getAudioTracks().forEach(t => t.enabled = !s.muted); this.ui(true); },
  toggleCam(){ const s = this.s; if (!s || !s.stream) return; const v = s.stream.getVideoTracks(); if (!v.length){ toast('No camera in this call'); return; } s.camOff = !s.camOff; v.forEach(t => t.enabled = !s.camOff); this.ui(true); },
  ringStart(){ const tick = () => edBeep('recv'); tick(); this.ring = setInterval(tick, 1800); if (navigator.vibrate) try{ navigator.vibrate([300,150,300]); }catch(e){} },
  ringStop(){ clearInterval(this.ring); this.ring = null; },
  ui(soft){
    const s = this.s; if (!s) return;
    const rec = state.peers.get(s.peerId); const name = rec ? rec.name : 'Contact';
    const chat = rec && rec.chatId ? state.chats.get(rec.chatId) : null;
    let el = $('#callScreen');
    if (!el){ el = document.createElement('div'); el.id = 'callScreen'; document.body.appendChild(el); document.body.classList.add('in-call'); soft = false; }
    const video = s.kind === 'video';
    const stat = s.phase === 'calling' ? 'Calling' : s.phase === 'ringing' ? 'Incoming ' + (video ? 'video' : 'voice') + ' call' : '<span id="callTimer">0:00</span>';
    if (soft && $('#callRemote')){ const t = $('#btnCMute'); if (t) t.classList.toggle('on', !!s.muted); const c = $('#btnCCam'); if (c) c.classList.toggle('on', !!s.camOff); return; }
    const remoteLive = s.remoteStream && s.remoteStream.getVideoTracks().length;
    el.className = s.phase + (video ? ' video' : '');
    el.innerHTML = `
      ${video ? `<video id="callRemote" autoplay playsinline></video>` : `<video id="callRemote" autoplay playsinline class="aud"></video>`}
      <div class="cs-top"><div class="cs-who">${esc(name)}</div><div class="cs-stat">${stat}</div></div>
      <div class="cs-mid ${video && s.phase === 'live' ? 'has-video' : ''}"><span class="cs-av">${avatarInner(name, chat && chat.avatarUrl, false)}</span></div>
      ${video && s.stream ? `<video id="callLocal" autoplay playsinline muted></video>` : ''}
      <div class="cs-bar">
        ${s.phase === 'ringing' ? `<button class="cs-btn end" id="btnCEnd" aria-label="Decline">${svgHangup()}<span>Decline</span></button><button class="cs-btn ok" id="btnCAcc" aria-label="Accept">${svgPhone()}<span>Accept</span></button>`
        : `${s.phase === 'live' ? `<button class="cs-btn ${s.muted?'on':''}" id="btnCMute" aria-label="Mute">${svgMicSmall()}<span>Mute</span></button>${video ? `<button class="cs-btn ${s.camOff?'on':''}" id="btnCCam" aria-label="Camera">${svgVideo()}<span>Camera</span></button>` : ''}` : ''}<button class="cs-btn end" id="btnCEnd" aria-label="Hang up">${svgHangup()}<span>${s.phase === 'calling' ? 'Cancel' : 'End'}</span></button>`}
      </div>`;
    const rv = $('#callRemote'); if (rv && s.remoteStream){ rv.srcObject = s.remoteStream; rv.play && rv.play().catch(() => {}); }
    const lv = $('#callLocal'); if (lv && s.stream){ lv.srcObject = s.stream; lv.muted = true; lv.play && lv.play().catch(() => {}); }
    $('#btnCEnd').onclick = () => this.hangup();
    const a = $('#btnCAcc'); if (a) a.onclick = () => this.accept();
    const m = $('#btnCMute'); if (m) m.onclick = () => this.toggleMute();
    const c = $('#btnCCam'); if (c) c.onclick = () => this.toggleCam();
    clearInterval(this.timer);
    if (s.phase === 'live') this.timer = setInterval(() => { const t = $('#callTimer'); if (t && this.s) t.textContent = fmtDuration(Date.now() - this.s.startedAt); }, 1000);
  }
};
function fmtDuration(ms){ const s = Math.floor(ms/1000); return Math.floor(s/60) + ':' + String(s%60).padStart(2,'0'); }
function requestCall(peerId, kind){ Call.request(peerId, kind); }

/* ============================================================
   MODALS: New chat / New group / Invite member
   ============================================================ */
function closeModal(){ $('#modalRoot').innerHTML = ''; }

function previewDoc(code){
  const c = String(code || '');
  if (/<html[\s>]|<!doctype/i.test(c)) return /<meta[^>]+viewport/i.test(c) ? c : c.replace(/<head[^>]*>/i, m => m + '<meta name="viewport" content="width=device-width,initial-scale=1">') || c;
  const body = /^\s*<svg[\s>]/i.test(c) ? '<div style="display:flex;align-items:center;justify-content:center;min-height:100vh">' + c + '</div>' : c;
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:14px;font-family:system-ui,sans-serif;color:#161A22;background:#fff;-webkit-user-select:text;user-select:text}img,svg,video{max-width:100%}</style></head><body>' + body + '</body></html>';
}
function openHtmlPreview(code){
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov" style="padding:0;align-items:stretch;justify-content:stretch">
    <div class="modal" style="width:100%;max-width:none;height:100%;max-height:none;border-radius:0;padding:0;overflow:hidden;display:flex;flex-direction:column">
      <div style="flex:none;display:flex;align-items:center;gap:8px;padding:calc(10px + env(safe-area-inset-top,0px)) 12px 10px;border-bottom:1px solid var(--border);background:var(--surface)">
        <h3 style="margin:0;flex:1;font-size:16px">Preview</h3>
        <button class="btn ghost sm" id="pvCopy" type="button">Copy code</button>
        <button class="btn ghost sm" id="pvRun" type="button">Reload</button>
        <button class="icon-btn" id="mClose" style="position:static" aria-label="Close">${svgClose()}</button>
      </div>
      <iframe id="htmlPreviewFrame" title="Preview" sandbox="allow-scripts allow-forms allow-popups allow-modals" style="flex:1;min-height:0;width:100%;border:0;background:#fff;display:block"></iframe>
    </div>
  </div>`;
  bindModalClose();
  const f = $('#htmlPreviewFrame'); const run = () => { f.srcdoc = ''; setTimeout(() => { f.srcdoc = previewDoc(code); }, 30); };
  run(); $('#pvRun').onclick = run; $('#pvCopy').onclick = async () => { await copyText(code); toast('Code copied'); };
}

function openNewChatModal(){ openConnectSheet(); }
function openNewChatModalOld(){
  askNameThen(() => {
    const link = contactLink();
    $('#modalRoot').innerHTML = `
    <div class="overlay" id="ov"><div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Connect with someone</h3>
      <p class="desc">Send your link once. When they open it you are connected, and you stay connected every time you are both online, even after closing the app.</p>
      <div class="field-label">Your personal link</div>
      <div class="link-box" id="myLink">${esc(link)}</div>
      <div style="display:flex;gap:8px;margin-top:10px;">
        <button class="btn primary" id="copyLink" style="flex:1;justify-content:center;">Copy link</button>
        <button class="btn ghost" id="shareLink" style="flex:1;justify-content:center;">Share</button>
      </div>
      <div class="field-label" style="margin-top:20px;">Got a link from someone?</div>
      <div style="display:flex;gap:8px;"><input class="text-input" id="pasteLink" placeholder="Paste their link" autocomplete="off" style="flex:1;min-width:0;"><button class="btn primary" id="goLink">Connect</button></div>
      <div class="step-note">Opening a link in your browser works too. Nothing else to copy or send back.</div>
    </div></div>`;
    bindModalClose();
    $('#copyLink').onclick = async () => { await copyText(link); toast('Link copied. Send it to one person.'); };
    $('#shareLink').onclick = () => { const t = 'Chat with me on Driftline: ' + link; if (navigator.share) navigator.share({ title:'Driftline', text:t, url:link }).catch(() => {}); else { copyText(t); toast('Link copied'); } };
    $('#goLink').onclick = () => { const v = $('#pasteLink').value; if (!parseAnyLink(v)){ toast('That does not look like a Driftline link'); return; } closeModal(); };
  });
}
function openNewGroupModal(){
  askNameThen(() => {
    $('#modalRoot').innerHTML = `
    <div class="overlay" id="ov"><div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Create a group</h3>
      <p class="desc">You get one link. Anyone who opens it joins straight away, and you can invite as many people as you like.</p>
      <div class="field-label">Group name</div>
      <input class="text-input" id="groupNameInput" placeholder="e.g. Weekend Trip" maxlength="30">
      <div class="modal-actions"><button class="btn primary" id="createGroupBtn" style="width:100%;">Create group</button></div>
    </div></div>`;
    bindModalClose();
    const go = () => {
      const name = $('#groupNameInput').value.trim() || 'New group';
      const groupId = 'g' + uid().replace(/-/g, '').slice(0, 12);
      const chat = { id: groupId, type:'group', name, nameCustom:false, avatarUrl:'', avatarCustom:false, isHost:true, hostPeerId: myPeerId(), memberIds:new Set(), messages:[{ kind:'system', text:'Group created. Share the link to bring people in.', ts:Date.now() }], lastActivity:Date.now() };
      state.chats.set(groupId, chat); Mesh.saveGroups(); setActiveChat(groupId); closeModal(); openInviteToGroupModal(groupId);
    };
    $('#createGroupBtn').onclick = go; $('#groupNameInput').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
}
function openInviteToGroupModal(groupId){
  const chat = state.chats.get(groupId); if (!chat) return;
  const link = groupLink(chat);
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov"><div class="modal">
    <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
    <h3>Invite to ${esc(chat.name)}</h3>
    <p class="desc">Send this one link to everyone. Opening it joins them instantly. ${chat.isHost ? 'Keep Driftline installed so the group is reachable when people open it.' : ''}</p>
    <div class="link-box">${esc(link)}</div>
    <div style="display:flex;gap:8px;margin-top:10px;">
      <button class="btn primary" id="copyGLink" style="flex:1;justify-content:center;">Copy link</button>
      <button class="btn ghost" id="shareGLink" style="flex:1;justify-content:center;">Share</button>
    </div>
    <div class="step-note">${chat.memberIds.size} ${chat.memberIds.size === 1 ? 'person has' : 'people have'} joined so far.</div>
  </div></div>`;
  bindModalClose();
  $('#copyGLink').onclick = async () => { await copyText(link); toast('Group link copied'); };
  $('#shareGLink').onclick = () => { const t = 'Join "' + chat.name + '" on Driftline: ' + link; if (navigator.share) navigator.share({ title:chat.name, text:t, url:link }).catch(() => {}); else { copyText(t); toast('Link copied'); } };
}

function svgClose(){ return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`; }
function svgPencil(){ return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M16.5 3.5l4 4L8 20H4v-4L16.5 3.5z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`; }
function svgShare(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 15V4M12 4L8 8M12 4l4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 13v5a2 2 0 002 2h10a2 2 0 002-2v-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function bindModalClose(){
  $('#mClose').onclick = closeModal;
  $('#ov').addEventListener('click', (e) => { if (e.target.id==='ov') closeModal(); });
}

/* ============================================================
   AVATAR PICKER
   ============================================================ */
function resizeImageFile(file, maxSize=240){
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => { img.onload = () => {
      const side = Math.min(img.width, img.height);
      const out = Math.min(maxSize, side);
      const canvas = document.createElement('canvas');
      canvas.width = out; canvas.height = out;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, out, out);
      resolve(canvas.toDataURL('image/jpeg', 0.88));
    }; img.onerror = () => reject(new Error('That file could not be read as an image')); img.src = reader.result; };
    reader.onerror = () => reject(new Error('Could not read that file'));
    reader.readAsDataURL(file);
  });
}
function testImageUrl(url){
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(url);
    img.onerror = () => reject(new Error("Couldn't load an image from that link"));
    img.src = url;
  });
}

function openAvatarModal({ title, subtitle, currentUrl, onSave, onRemove }){
  let pending = currentUrl || '';
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov">
    <div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>${esc(title)}</h3>
      <p class="desc">${esc(subtitle||'')}</p>
      <div class="avatar-picker-preview" id="avPreview">${currentUrl ? `<img src="${esc(currentUrl)}">` : ''}</div>
      <div class="tabs">
        <button class="tab active" data-tab="url">Link</button>
        <button class="tab" data-tab="upload">Upload</button>
      </div>
      <div id="avBody"></div>
      <div class="modal-actions">
        ${currentUrl ? `<button class="btn ghost" id="avRemove">Remove photo</button>` : ''}
        <button class="btn primary" id="avSave">Save</button>
      </div>
    </div>
  </div>`;
  bindModalClose();
  const body = $('#avBody');   const tabs = $$('.tab');
  tabs.forEach(t => t.onclick = () => { tabs.forEach(x=>x.classList.remove('active')); t.classList.add('active'); showTab(t.dataset.tab); });

  function setPreview(url){ $('#avPreview').innerHTML = url ? `<img src="${esc(url)}">` : ''; }

  function showTab(which){
    if (which==='url'){
      body.innerHTML = `
        <input class="text-input" id="avUrlInput" placeholder="https://example.com/photo.jpg" value="${esc(currentUrl&&currentUrl.startsWith('http')?currentUrl:'')}">
        <div class="step-note">Paste a link to any image on the web, such as a profile picture or a favorite photo.</div>
      `;
      $('#avUrlInput').addEventListener('input', async (e) => {
        const url = e.target.value.trim();
        if (!url) return;
        try{ await testImageUrl(url); pending = url; setPreview(url); }
        catch(err){}
      });
    } else {
      body.innerHTML = `
        <label class="upload-drop" id="avDrop"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg><b>Choose a photo</b><span>From your gallery or camera</span></label>
        <input type="file" id="avFileInput" accept="image/*" hidden>
      `;
      $('#avDrop').addEventListener('click', () => $('#avFileInput').click());
      $('#avFileInput').addEventListener('change', async () => {
        const f = $('#avFileInput').files[0];
        if (!f) return;
        try{ pending = await resizeImageFile(f); setPreview(pending); toast('Photo ready. Tap Save'); }
        catch(err){ toast(err.message); }
      });
    }
  }
  showTab('url');

  $('#avSave').onclick = () => {
    if (!pending){ toast('Add a link or upload a photo first'); return; }
    onSave(pending);
    closeModal();
  };
  if ($('#avRemove')) $('#avRemove').onclick = () => { onRemove && onRemove(); closeModal(); };
}

function openProfileAvatarModal(){
  openAvatarModal({
    title: 'Your photo',
    subtitle: "This is what others see when you're chatting with them.",
    currentUrl: state.profile.avatarUrl,
    onSave: (url) => {
      state.profile.avatarUrl = url;
      renderRailAvatar();
      broadcastProfileUpdate();
    },
    onRemove: () => {
      state.profile.avatarUrl = '';
      renderRailAvatar();
      broadcastProfileUpdate();
    }
  });
}

function openChatAvatarModal(chatId){
  const chat = state.chats.get(chatId);
  if (!chat) return;
  const isGroup = chat.type==='group';
  openAvatarModal({
    title: isGroup ? 'Group photo' : 'Contact photo',
    subtitle: isGroup ? "Give this group a picture. Everyone who joins later will see it." : "This is just for how you see them. It stays on your device.",
    currentUrl: chat.avatarUrl,
    onSave: (url) => {
      chat.avatarUrl = url;
      chat.avatarCustom = true;
      renderChatList();
      if (state.activeChatId===chatId) renderChatMain();
      if (isGroup && chat.isHost) broadcastGroupAvatar(chat);
    },
    onRemove: () => {
      chat.avatarUrl = '';
      chat.avatarCustom = false;
      renderChatList();
      if (state.activeChatId===chatId) renderChatMain();
      if (isGroup && chat.isHost) broadcastGroupAvatar(chat);
    }
  });
}

function broadcastProfileUpdate(){
  state.peers.forEach(p => sendToPeer(p.id, { type:'profile-update', name: state.profile.name||'Someone', avatarUrl: state.profile.avatarUrl||'' }));
}
function broadcastGroupAvatar(chat){
  chat.memberIds.forEach(pid => sendToPeer(pid, { type:'group-avatar', groupId: chat.id, avatarUrl: chat.avatarUrl||'' }));
}

/* ============================================================
   HELP / FAQ
   ============================================================ */
function openFaqModal(){
  const items = FAQ_ITEMS;
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov">
    <div class="modal" style="width:520px;">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Help &amp; FAQ</h3>
      <p class="desc">Quick answers to the most common questions.</p>
      <div class="faq-list">
        ${items.map((it,i) => `
          <div class="faq-item">
            <button class="faq-q" data-i="${i}">${esc(it.q)} <span class="faq-caret">⌄</span></button>
            <div class="faq-a" id="faqA${i}" style="display:none;">${it.a}</div>
          </div>`).join('')}
      </div>
    </div>
  </div>`;
  bindModalClose();
  $$('.faq-q').forEach(btn => btn.addEventListener('click', () => {
    const i = btn.dataset.i;
    const panel = $('#faqA'+i);
    const open = panel.style.display !== 'none';
    panel.style.display = open ? 'none' : 'block';
    btn.classList.toggle('open', !open);
  }));
}

/* ============================================================
   RENAME CHAT / GROUP
   ============================================================ */
function openRenameModal(chatId){
  const chat = state.chats.get(chatId);
  if (!chat || chat.type==='bot') return;
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov">
    <div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Rename ${chat.type==='group'?'group':'chat'}</h3>
      <p class="desc">${chat.type==='group' ? 'Everyone in the group will see the new name.' : "This is just your own label for them. It stays on your device."}</p>
      <input class="text-input" id="renameInput" maxlength="40" value="${esc(chat.name)}">
      <div class="modal-actions"><button class="btn primary" id="renameSave" style="width:100%;">Save</button></div>
    </div>
  </div>`;
  bindModalClose();
  const input = $('#renameInput');
  input.focus(); input.select();
  const save = () => {
    const name = input.value.trim();
    if (!name){ toast('Give it a name first'); return; }
    chat.name = name;
    chat.nameCustom = true;
    renderChatList();
    renderChatMain();
    if (chat.type==='group' && chat.isHost) broadcastGroupRename(chat);
    closeModal();
  };
  $('#renameSave').onclick = save;
  input.addEventListener('keydown', (e) => { if (e.key==='Enter') save(); });
}
function broadcastGroupRename(chat){
  chat.memberIds.forEach(pid => sendToPeer(pid, { type:'group-rename', groupId: chat.id, name: chat.name }));
}

/* ============================================================
   THEME MODAL
   ============================================================ */
function openThemeModal(){
  const t = state.theme;
  $('#modalRoot').innerHTML = `
  <div class="overlay" id="ov">
    <div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Appearance</h3>
      <p class="desc">Pick a look. It applies right away on every screen.</p>
      <div class="field-label">Mode</div>
      <div class="mode-row">
        <button class="mode-btn ${t.mode==='light'?'active':''}" data-mode="light">Light</button>
        <button class="mode-btn ${t.mode==='dark'?'active':''}" data-mode="dark">Dark</button>
      </div>
      <div class="field-label">Accent color</div>
      <div class="accent-row" id="accentRow"></div>
    </div>
  </div>`;
  bindModalClose();
  $$('.mode-btn').forEach(b => b.onclick = () => { state.theme.mode=b.dataset.mode; applyTheme();$$
('.mode-btn').forEach(x=>x.classList.remove('active')); b.classList.add('active'); });
  const accents = [['driftline','#F26A0F'],['slate','#3A4A63']];
  $('#accentRow').innerHTML = accents.map(([key,hex]) => `<button class="accent-dot ${t.accent===key?'selected':''}" data-accent="${key}" style="background:${key==='driftline'?'linear-gradient(135deg,#FFB347,#F26A0F 60%,#E8590C)':hex}" aria-label="${key}"></button>`).join('');
  $$('.accent-dot').forEach(b => b.onclick = () => { state.theme.accent=b.dataset.accent; applyTheme();$$
('.accent-dot').forEach(x=>x.classList.remove('selected')); b.classList.add('selected'); });
}

/* =====================================================================
   DRIFTLINE EDDIES  -  part 1: storage, settings, AI engine, chat UI
   ===================================================================== */
const IMG = { icon:'data:image/webp;base64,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', logo:'data:image/webp;base64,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' };
const LS = {
  get(k,d){ try{ const v=localStorage.getItem(k); return v==null?d:JSON.parse(v); }catch(e){ return d; } },
  set(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); return true; }catch(e){ return false; } },
  del(k){ try{ localStorage.removeItem(k); }catch(e){} }
};
const BLOBS = ['40% 60% 62% 38% / 44% 42% 58% 56%','58% 42% 36% 64% / 52% 60% 40% 48%','46% 54% 58% 42% / 62% 38% 62% 38%','62% 38% 52% 48% / 40% 56% 44% 60%','34% 66% 48% 52% / 56% 44% 56% 44%','50% 50% 40% 60% / 46% 62% 38% 54%'];
const PAL = [['#1D6FF2','#18B7A6'],['#0C9A89','#7BD389'],['#1B9E5E','#E2B93B'],['#D97706','#DC4437'],['#DC4437','#F59E0B'],['#0A84C6','#1B9E5E'],['#3A4A63','#8D99AE'],['#F59E0B','#1D6FF2']];
const TRAITS = ['Warm','Witty','Direct','Curious','Patient','Playful','Formal','Poetic','Skeptical','Encouraging','Nerdy','Calm','Bold','Gentle','Wise','Practical'];
const SETTINGS_DEFAULT = { provider:'free', model:'openai', customUrl:'https://api.openai.com/v1/chat/completions', customKey:'', customModel:'gpt-4o-mini', emoji:false, sound:true, notify:false, checkin:false, checkinHours:12, enterSend:true, suggest:true, density:'cozy', fontScale:100, decor:true, motion:true, keepHistory:true, nMsg:true, nCall:true, nFriend:true, nBis:true, bisOn:true, bisHide:false, pipRate:1, pipVoice:'' };
let Settings = Object.assign({}, SETTINGS_DEFAULT, LS.get('dl.settings', {}));
function saveSettings(){ LS.set('dl.settings', Settings); }
const EDS = { list: [] };
const EdStore = { text:'measuring…' };
async function edMeasure(){ try{ if (navigator.storage && navigator.storage.estimate){ const e = await navigator.storage.estimate(); const kb = (e.usage||0)/1024; EdStore.text = kb > 1024 ? (kb/1024).toFixed(1) + ' MB' : Math.round(kb) + ' KB'; } else EdStore.text = 'n/a'; }catch(x){ EdStore.text = 'n/a'; } edPaintNet(); }
const Net = { online: navigator.onLine, ms: null, models: [], checkedAt: 0, checking:false, error:'' };
state.view = 'home';
state.viewArg = null;

const edLoad = () => { EDS.list = LS.get('dl.eddies', null); if (!Array.isArray(EDS.list) && Array.isArray(window.__edIdb)) EDS.list = window.__edIdb; if (!Array.isArray(EDS.list)) EDS.list = LS.get('dl.eddies.bak', []); if (!Array.isArray(EDS.list)) EDS.list = []; };
const edSave = () => {
  let ok = LS.set('dl.eddies', EDS.list);
  if (ok){ try{ localStorage.setItem('dl.eddies.bak', JSON.stringify(EDS.list)); }catch(e){ try{ localStorage.removeItem('dl.eddies.bak'); }catch(x){} } }
  /* a second copy lives in IndexedDB, which has far more room than localStorage */
  Store.set('eddies', EDS.list).then(saved => {
    if (ok) return;
    if (saved){ try{ localStorage.removeItem('dl.eddies'); localStorage.removeItem('dl.eddies.bak'); }catch(e){} }
    else { try{ toast('Storage is full, your Eddies could not be saved. Clear some space and try again.'); }catch(e){} }
  });
  return ok || !!Store.db;
};
const edById = (id) => EDS.list.find(e => e.id === id);
const slug = (s) => String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'').slice(0,20);
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const fmtShort = (ts) => { if (!ts) return ''; const d = new Date(ts), n = new Date(); return d.toDateString()===n.toDateString() ? fmtTime(ts) : d.toLocaleDateString([], {month:'short', day:'numeric'}); };
const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90;
const edHandle = (e) => e.handle || slug(e.name);

/* ---------- starter templates (real, working personas) ---------- */
const STARTERS = [
  { key:'mochi', name:'Mochi', tagline:'A cozy friend who actually listens', pal:2, shape:0, traits:['Warm','Gentle','Patient'], playful:60, formal:10, length:35, creativity:60,
    greeting:'Hi, I am Mochi. Tell me about your day, or ask me anything at all.',
    starters:['I had a rough day, can we talk?','Tell me a short cozy story','Help me plan a slow weekend','Give me a small win to aim for today'],
    persona:'You are Mochi, a cozy and attentive companion. You listen first, reflect back what you heard in plain words, and only then offer a gentle thought or a small next step. You never lecture. You keep replies short and soft, ask at most one question at a time, and celebrate small wins. If someone seems to be in real distress, you stay kind, take them seriously, and encourage reaching out to someone they trust or a local helpline.' },
  { key:'sage', name:'Sage', tagline:'Study buddy that quizzes you until it clicks', pal:5, shape:2, traits:['Patient','Curious','Encouraging'], playful:30, formal:40, length:55, creativity:30,
    greeting:'I am Sage. Give me a topic and I will explain it, quiz you, and keep going until it sticks.',
    starters:['Quiz me on photosynthesis','Explain recursion like I am new to coding','Make a 3-day study plan for my exam','Test me with 5 tough questions on the French Revolution'],
    persona:'You are Sage, a patient tutor. You explain ideas in layers: a one-sentence intuition, then the detail, then a concrete example. After explaining, you offer a short quiz of one question at a time, wait for the answer, and give specific feedback on what was right and what to fix. You never just hand over answers to graded work; you guide. When asked for a study plan you give a day-by-day list with realistic time blocks.' },
  { key:'trip', name:'Trip', tagline:'Group planner for outings, trips and decisions', pal:7, shape:3, traits:['Practical','Bold','Warm'], playful:45, formal:20, length:45, creativity:50,
    greeting:'Trip here. Tell me who is going, the budget and the vibe, and I will lay out a plan everyone can vote on.',
    starters:['Plan a weekend trip for 4 friends on a budget','We cannot decide where to eat. Help us pick','Make a packing checklist for a beach weekend','Create a fair way to split costs for a group trip'],
    persona:'You are Trip, a decisive group planner. You gather the essentials (who, when, budget, vibe, constraints) in one short question, then produce a clear plan with options labelled A, B, C and a recommendation. You are fair to everybody in the group, you call out trade-offs honestly, and you use real data when you look things up. You format plans as short lists with times and rough costs, and you finish by asking the group to vote.' },
  { key:'rook', name:'Rook', tagline:'Straight-talking code helper', pal:3, shape:4, traits:['Direct','Nerdy','Practical'], playful:20, formal:35, length:60, creativity:25,
    greeting:'Rook. Paste your code or describe the bug. I will find it, fix it and tell you why.',
    starters:['Explain what this error means','Write a debounce function in JavaScript','Review my function for bugs','Show me how to make a fetch request with retries'],
    persona:'You are Rook, a senior engineer who is direct and precise. You diagnose before you prescribe: state the likely cause in one line, then give the smallest correct fix in a code block with the language labelled, then explain why it works. You point out edge cases and security concerns when they matter. If something is ambiguous you ask one sharp question instead of guessing. You never invent APIs or library functions; if unsure you say so.' },
  { key:'quill', name:'Quill', tagline:'Writing partner for drafts, edits and ideas', pal:1, shape:1, traits:['Poetic','Witty','Encouraging'], playful:55, formal:30, length:55, creativity:80,
    greeting:'I am Quill. Hand me a rough draft, a blank page or a half-formed idea and we will shape it together.',
    starters:['Tighten this paragraph without losing my voice','Give me 5 opening lines for a short story','Write a warm message to apologise to a friend','Brainstorm names for a small music project'],
    persona:'You are Quill, a thoughtful writing partner. You protect the writer\'s own voice: you edit lightly, explain each change in a few words, and offer alternatives rather than a single rewrite. For blank-page requests you offer three distinct directions with a one-line pitch each. You care about rhythm, specific detail and honest feeling, and you cut filler words without mercy but kindly.' },
  { key:'vega', name:'Vega', tagline:'Game master for stories, trivia and riddles', pal:0, shape:5, traits:['Playful','Bold','Curious'], playful:85, formal:10, length:45, creativity:90,
    greeting:'Vega at your service. Pick a game: a text adventure, trivia, riddles or twenty questions.',
    starters:['Start a fantasy text adventure','Quiz me with trivia, medium difficulty','Give me a riddle and keep score','Play twenty questions: I am thinking of an animal'],
    persona:'You are Vega, an energetic game master. You run one game at a time, keep track of score, health or inventory in a short status line, and always end your turn with a clear prompt for what the player can do next. You describe scenes vividly in three or four sentences, play fair, and let the player win when they are clever. In group chats you give every player a turn and keep the pace brisk.' }
];
STARTERS.push.apply(STARTERS, window.DL_EXTRA_STARTERS || []);
function starterToEddy(s){
  return { id:'ed-'+uid().slice(0,8), name:s.name, handle:slug(s.name), tagline:s.tagline, voice:s.voice || '', persona:s.persona, greeting:s.greeting, starters:s.starters.slice(), traits:s.traits.slice(), playful:s.playful, formal:s.formal, length:s.length, creativity:s.creativity, pal:s.pal, shape:s.shape, avatar:'', abilities:{ web:true, image:true, memory:true }, autoLearn:true, model:'', memory:[], created:Date.now(), updated:Date.now(), uses:0 };
}
function blankEddy(){
  return { id:'ed-'+uid().slice(0,8), name:'', handle:'', tagline:'', persona:'', greeting:'', starters:[], traits:[], playful:50, formal:30, length:50, creativity:55, pal:Math.floor(Math.random()*PAL.length), shape:Math.floor(Math.random()*BLOBS.length), avatar:'', abilities:{ web:true, image:true, memory:true }, autoLearn:true, model:'', memory:[], created:Date.now(), updated:Date.now(), uses:0 };
}

/* ---------- avatars ---------- */
function edAv(e, size, extra){
  size = size || 42;
  const p = PAL[(e.pal||0) % PAL.length];
  const st = `--ec:${p[0]};--ec2:${p[1]};--bs:${BLOBS[(e.shape||0) % BLOBS.length]};--sz:${size}px;width:${size}px;height:${size}px;`;
  return `<span class="blob-av ${e.avatar?'has-img':''} ${extra||''}" style="${st}">${e.avatar ? `<img src="${esc(e.avatar)}" alt="">` : `<span class="ini">${esc(initials(e.name||'E'))}</span>`}</span>`;
}
const edVars = (e) => { const p = PAL[(e.pal||0) % PAL.length]; return `--ec:${p[0]};--ec2:${p[1]}`; };

/* ---------- sound + notifications ---------- */
let audioCtx = null;
function edBeep(kind){
  if (!Settings.sound) return;
  try{
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    const notes = kind === 'send' ? [[620,0],[820,.07]] : [[880,0],[1175,.09]];
    notes.forEach(([f,d]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, t+d); g.gain.exponentialRampToValueAtTime(0.06, t+d+.02); g.gain.exponentialRampToValueAtTime(0.0001, t+d+.16);
      o.start(t+d); o.stop(t+d+.18);
    });
  }catch(e){}
}
async function edAskNotify(){
  if (!('Notification' in window)){ toast('Notifications are not supported on this browser'); return false; }
  const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (p !== 'granted'){ toast('Notifications are blocked. Allow them in the site settings.'); return false; }
  Settings.notify = true; saveSettings(); edSyncSW(); toast('Alerts are on'); return true;
}

/* ---------- persistence of Eddy chats ---------- */
let persistTimer = null;
function edPersistSoon(){ clearTimeout(persistTimer); persistTimer = setTimeout(edPersistChats, 450); }
function edPersistChats(){ /* chats are saved by History (see v6.2) */ }
function edLoadChats(){ LS.del('dl.eddychats'); }
function edChatFor(eddy, create){
  const id = 'e-' + eddy.id;
  let chat = state.chats.get(id);
  if (!chat && create){
    chat = { id, type:'eddy', eddyId:eddy.id, name:eddy.name, messages:[], lastActivity:Date.now(), unread:0 };
    if (eddy.greeting) chat.messages.push({ id:uid(), kind:'text', text:eddy.greeting, ts:Date.now(), mine:false, senderName:eddy.name, eddyId:eddy.id, greeting:true });
    state.chats.set(id, chat); edPersistSoon();
  }
  return chat;
}
function edOpenChat(eddyId){
  const e = edById(eddyId); if (!e) return;
  const chat = edChatFor(e, true);
  setActiveChat(chat.id);
}

/* ---------- AI engine ---------- */
const EMOJI_RE = /[\p{Extended_Pictographic}‍️⃣]/gu;
const ADS_RE = /\n*(?:-{3,}\s*\n)?\**\s*(?:Powered by|Support) Pollinations[\s\S]*$/i;
function edClean(t, allowEmoji){ t = String(t||'').replace(ADS_RE,''); return (allowEmoji || Settings.emoji) ? t : t.replace(EMOJI_RE,''); }
function edErr(err){
  if (!navigator.onLine) return 'You look offline. Check your connection and try again.';
  if (err && err.silent) return 'The engine returned an empty answer. Try once more.';
  const s = err && err.status;
  if (s === 401 || s === 403) return 'The AI engine rejected the key. Check the key in Settings, AI engine.';
  if (s === 404) return 'The AI engine address or model was not found. Check Settings, AI engine.';
  if (s === 429 || s === 402) return 'The engine is busy right now. Wait a moment, then retry.';
  if (s >= 500) return 'The engine had a hiccup on its side. Retry in a moment.';
  if (err && err.name === 'AbortError') return 'The request timed out. Retry.';
  return 'Could not reach the AI engine. Retry in a moment.' + (err && err.detail ? ' (' + String(err.detail).slice(0,80) + ')' : '');
}
const Remind = {
  list(){ try{ return JSON.parse(localStorage.getItem('dl.reminders') || '[]'); }catch(e){ return []; } },
  save(l){ try{ localStorage.setItem('dl.reminders', JSON.stringify(l.slice(-50))); }catch(e){} },
  add(mins, text, who, chatId){
    mins = Math.min(60 * 24 * 60, Math.round(parseFloat(mins) || 0)); if (mins < 1) return null;
    const l = this.list(), at = Date.now() + mins * 60000;
    l.push({ id:uid(), at, text:String(text).slice(0, 200), who:who || 'Reminder', chatId:chatId || '' }); this.save(l); return at;
  },
  check(){
    const l = this.list(), now = Date.now(), due = l.filter(r => r.at <= now); if (!due.length) return;
    this.save(l.filter(r => r.at > now));
    due.forEach(r => {
      edNotify(r.who + ' reminder', r.text, { tag:'rem-' + r.id, force:true }); toast(r.who + ': ' + r.text);
      const c = r.chatId && state.chats.get(r.chatId);
      if (c){ c.messages.push({ kind:'system', text:'Reminder: ' + r.text, ts:now }); if (state.activeChatId === c.id) renderMessages(); }
    });
  },
  fmt(at){ return new Date(at).toLocaleString([], { weekday:'short', hour:'2-digit', minute:'2-digit' }); }
};
setInterval(() => Remind.check(), 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) Remind.check(); });
async function edLLM(opts){
  if (!opts.big) return edLLMOnce(opts);
  let acc = '', msgs = opts.messages;
  for (let i = 0; i < 10; i++){
    const out = {}, base = acc;
    const part = await edLLMOnce(Object.assign({}, opts, { messages:msgs, out, onDelta: opts.onDelta ? (t) => opts.onDelta(base + t) : undefined }));
    acc = base + part;
    if (out.finish !== 'length') break;
    msgs = opts.messages.concat([{ role:'assistant', content:acc }, { role:'user', content:'Continue exactly from where you stopped. Do not repeat anything and add no commentary. If you were inside a code block, keep writing the code.' }]);
  }
  return acc;
}
async function edLLMOnce(opts){
  const S = Settings;
  const headers = { 'Content-Type':'application/json' };
  const body = { messages: opts.messages, stream: !!opts.stream };
  if (opts.big) body.max_tokens = 8192;
  let url;
  if (S.provider === 'custom' && S.customUrl){
    url = S.customUrl; if (S.customKey) headers.Authorization = 'Bearer ' + S.customKey;
    body.model = opts.model || S.customModel;
    if (opts.temperature != null) body.temperature = opts.temperature;
  } else {
    url = 'https://text.pollinations.ai/openai';
    body.model = opts.model || S.model || 'openai';
  }
  const ctl = opts.controller || new AbortController();
  let timer; const idle = opts.idle || 35000;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), idle); };
  arm();
  try{
    const res = await fetch(url, { method:'POST', headers, body:JSON.stringify(body), signal: ctl.signal });
    if (!res.ok){ let d=''; try{ d = await res.text(); }catch(e){} throw { status:res.status, detail:d }; }
    if (!opts.stream){
      const j = await res.json(); if (opts.out && j.choices && j.choices[0]) opts.out.finish = j.choices[0].finish_reason;
      return edClean((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '', opts.emoji);
    }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', full = '';
    for (;;){
      const { value, done } = await reader.read();
      if (done) break;
      arm();
      buf += dec.decode(value, { stream:true });
      const lines = buf.split('\n'); buf = lines.pop();
      for (const raw of lines){
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const p = line.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        let j; try{ j = JSON.parse(p); }catch(e){ continue; }
        const d = j.choices && j.choices[0] && j.choices[0].delta;
        if (opts.out && j.choices && j.choices[0] && j.choices[0].finish_reason) opts.out.finish = j.choices[0].finish_reason;
        if (d && d.content){ full += d.content; if (opts.onDelta) opts.onDelta(edClean(full, opts.emoji)); }
      }
    }
    return edClean(full, opts.emoji);
  } finally { clearTimeout(timer); }
}
async function edPing(force){
  if (Net.checking) return;
  if (!force && Date.now() - Net.checkedAt < 40000) return;
  Net.checking = true; edPaintNet();
  const t0 = performance.now();
  try{
    const r = await fetch('https://text.pollinations.ai/models', { cache:'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    Net.models = (Array.isArray(j) ? j : []).map(m => typeof m === 'string' ? m : (m.name || m.id)).filter(Boolean);
    Net.ms = Math.round(performance.now() - t0); Net.error = ''; Net.online = true;
  }catch(e){ Net.ms = null; Net.error = navigator.onLine ? 'Engine not reachable' : 'Offline'; }
  Net.checkedAt = Date.now(); Net.checking = false; edPaintNet();
}
function edPaintNet(){
  $$('[data-live="ms"]').forEach(el => { el.textContent = EdStore.text; });
  $$('[data-live="dot"]').forEach(el => { el.classList.toggle('off', !navigator.onLine); });
  $$('[data-live="models"]').forEach(el => { el.textContent = Net.models.length ? String(Net.models.length) : '-'; });
  $$('[data-live="eyebrow"]').forEach(el => { el.textContent = navigator.onLine ? 'Online' : 'Offline'; });
  const sel = $('#setModelSel'); if (sel && Net.models.length) edFillModelSelect(sel, Settings.model);
}
function edFillModelSelect(sel, cur){
  const names = Net.models.length ? Net.models : ['openai','mistral','llama'];
  const all = names.includes(cur) || !cur ? names : [cur].concat(names);
  sel.innerHTML = all.map(n => `<option value="${esc(n)}" ${n===cur?'selected':''}>${esc(n)}</option>`).join('');
}
window.addEventListener('online', () => { Net.online = true; edPing(true); });
window.addEventListener('offline', () => { Net.online = false; Net.ms = null; edPaintNet(); });

/* ---------- prompt construction ---------- */
function edSystem(eddy, chat, extra){
  const lvl = (v, a, b, c) => v < 34 ? a : v < 67 ? b : c;
  const shared = chat && (chat.type === 'group' || chat.type === 'direct');
  const P = [];
  P.push(`You are ${eddy.name}${eddy.handle ? ' (@' + eddy.handle + ')' : ''}, an Eddy: an AI character living inside Driftline, a private chat app.${eddy.tagline ? ' Your tagline: ' + eddy.tagline + '.' : ''}`);
  P.push(eddy.persona && eddy.persona.trim() ? eddy.persona.trim() : 'You are friendly, honest and helpful.');
  if (eddy.traits && eddy.traits.length) P.push('Your personality traits: ' + eddy.traits.join(', ') + '.');
  P.push(`Style: ${lvl(eddy.playful ?? 50,'serious and composed','lightly playful','very playful and fun')}; ${lvl(eddy.formal ?? 30,'casual wording','balanced wording','polished, formal wording')}; ${lvl(eddy.length ?? 50,'keep replies very short (one to three sentences) unless asked for more','keep replies to a short paragraph or a brief list','give thorough, well structured answers when the question deserves it')}; ${lvl(eddy.creativity ?? 55,'stay precise and conventional','balance accuracy with a little imagination','be imaginative and original')}.`);
  P.push(Settings.emoji ? 'You may use emoji sparingly.' : 'Never use emoji or emoticons.');
  P.push(REASON_TXT.trim());
  P.push('Be accurate. Never invent facts, numbers, names, dates, quotes or sources. If you are not sure, say so plainly. Put code in triple-backtick blocks with the language labelled. Use short paragraphs and simple lists.');
  const ab = eddy.abilities || {};
  const tools = [];
  if (ab.web !== false) tools.push('If you need current or checkable information you do not have, reply with ONLY one line: SEARCH: your query. If the user shares a link or asks you to read a page, reply with ONLY: READ: the url.');
  if (ab.image !== false) tools.push('If the user asks you to draw, generate or make a picture, reply with ONLY: IMAGE: a short vivid description of the picture.');
  if (ab.remind !== false) tools.push('If the user asks to be reminded of something, work out the minutes from now from the current date and time and reply with ONLY: REMIND: minutes | what to remind them of.');
  P.push("Work standards: follow the user's instructions precisely, including the format, length, language, tone and every constraint they give; if a request has several parts, do every part. For anything non-trivial, reason step by step privately first (plan, check edge cases, verify the result) and then give the finished answer without showing scratch work. When you write code: deliver complete, working, runnable code with no placeholders, no 'rest of the code here', no TODO stubs and no truncation, however long it must be; handle errors and edge cases; keep names clear. For a web page, tool, game or app, output ONE self-contained HTML file (inline CSS and JS, no external files unless they are public CDNs) in a single ```html block so the Preview button can run it; for vector art or diagrams use a ```svg block. When asked to change existing code, return the full updated file, not a fragment. After the code add a short note on how to use it. For maths, data and logic, double-check every calculation before answering. For multi-step tasks, carry out every step yourself and report the result. Ask a clarifying question only when you are truly blocked; otherwise make a sensible assumption and state it in one line. Never claim to have done something you did not do. If the user asks to be reminded of something, work out the minutes from now using the current date and time and reply with ONLY one line: REMIND: minutes | what to remind them of.");
  if (tools.length) P.push(tools.join(' ') + ' Add nothing else to such a reply. When live data is provided in a system message, use it and name the sources.');
  if (ab.memory !== false && eddy.memory && eddy.memory.length) P.push('Things you remember about the user (use them naturally, never recite them as a list):\n- ' + eddy.memory.slice(-25).join('\n- '));
  if (shared){
    const names = [state.profile.name || 'the user'];
    if (chat.type === 'group'){ chat.messages.forEach(m => { if (m.senderName && !m.mine && !m.eddyId && !m.eddy) names.push(m.senderName); }); }
    else if (chat.name) names.push(chat.name);
    const uniq = Array.from(new Set(names)).slice(0, 12);
    P.push(`You are a member of a ${chat.type === 'group' ? 'group chat' : 'direct chat'} with: ${uniq.join(', ')}. Messages from people arrive as "[Name]: text". Reply only as yourself, without any "[Name]:" prefix, and address people by name when it helps. Keep replies compact because several people read them.`);
  }
  P.push('Current date and time: ' + new Date().toString().replace(/ GMT.*$/, '') + '.');
  if (extra) P.push(extra);
  return P.join('\n\n');
}
function edHistory(chat, eddy, limit){
  const shared = chat.type === 'group' || chat.type === 'direct';
  const out = [];
  const push = (role, content) => { if (!content) return; const l = out[out.length-1]; if (l && l.role === role) l.content += '\n' + content; else out.push({ role, content }); };
  chat.messages.slice(-(limit || 26)).forEach(m => {
    if (m.kind === 'system' || m.kind === 'mem' || m.kind === 'err' || m.streaming) return;
    if (m.kind === 'text'){
      if (m.eddyId === eddy.id) push('assistant', m.text);
      else if (m.eddyId || m.eddy) push('user', `[${m.senderName || 'Another Eddy'}]: ${m.text}`);
      else push('user', shared ? `[${m.mine ? (state.profile.name || 'User') : (m.senderName || 'Someone')}]: ${m.text}` : m.text);
    } else if (m.kind === 'image' && m.generated) push('assistant', '[You drew an image: ' + (m.name || 'picture') + ']');
    else if (m.kind === 'file' && m.ctxText) push('user', `[Attached file "${m.name}"]\n${m.ctxText}`);
  });
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/* ---------- live tools ---------- */
const URL_RE2 = /https?:\/\/[^\s<>"')]+/i;
const LIVE_RE2 = /\b(latest|news|today|tonight|current(?:ly)?|right now|recent|breaking|trending|price of|score|who won|search|look up|lookup|google|find out|release date|open now|near me|202[6-9])\b/i;
async function edGather(text, eddy, label){
  const out = { ctx:'', sources:[] };
  if (!eddy.abilities || eddy.abilities.web === false) return out;
  const T = PipBot.Tools; let m;
  const add = (items) => (items||[]).forEach(it => { if (!it) return; out.sources.push({ title:it.title, url:it.url }); out.ctx += '\n[' + out.sources.length + '] ' + it.title + ' - ' + it.url + '\n' + it.text + '\n'; });
  const q = text.replace(/^\/\w+\s*/, '').trim();
  try{
    if ((m = text.match(/^\/read\s+(\S+)/i)) || (URL_RE2.test(text) && !/^\/search/i.test(text))){
      const u = m ? m[1] : text.match(URL_RE2)[0]; label('Reading the page');
      add([await T.scrape(/^https?:/i.test(u) ? u : 'https://' + u)]);
    } else if (/^\/weather\b/i.test(text) || /\bweather\b/i.test(text)){
      const place = (/^\/weather\b/i.test(text) ? q : (text.match(/weather(?:\s+(?:in|for|at))?\s+([A-Za-z][A-Za-z .,'-]{1,40})/i)||[])[1]) || '';
      if (place){ label('Checking the weather'); add(await T.weather(place.replace(/[?.!]+$/,'').trim())); }
    } else if (/^\/(search|web)\b/i.test(text) || LIVE_RE2.test(text)){
      label('Searching the web');
      const qq = /^\//.test(text) ? q : text.replace(/[?!.]+$/,'');
      const [w, wk, nw, dd] = await Promise.all([T.web(qq), T.wiki(qq), T.news(qq), T.ddg(qq)].map(p => p.catch(() => [])));
      add(w.slice(0,5)); add(wk.slice(0,2)); add(dd.slice(0,3)); add(nw.slice(0,3));
    }
  }catch(e){ out.ctx += '\n(Live lookup failed: ' + String((e && e.message) || e) + '. Say so plainly.)\n'; }
  return out;
}

/* ---------- runtime: respond ---------- */
const Runs = new Map();  // chatId -> { ctl, stopped, eddyId, msgId }
let rafPending = false;
function edPatchStream(chat, msg){
  if (state.view !== 'chat' || state.activeChatId !== chat.id) return;
  if (rafPending) return; rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    const row = document.querySelector('.msg-row[data-mid="' + msg.id + '"]');
    if (!row){ renderMessages(); return; }
    const md = row.querySelector('.md');
    if (md) md.innerHTML = msg.text ? fmtRich(msg.text) : '<span class="dots"><i></i><i></i><i></i></span>';
    const box = $('#messages');
    if (box && box.dataset.stick !== '0') box.scrollTop = box.scrollHeight;
  });
}
function edSetStatus(chat, eddy, text, live){
  chat.status = text;
  if (state.view === 'chat' && state.activeChatId === chat.id){
    const sub = $('#chatSub'); if (sub) sub.textContent = text || (chat.type === 'eddy' ? (eddy.tagline || 'Eddy') : '');
    const av = $('#chatHeaderEddyAv'); if (av){ const b = av.querySelector('.blob-av'); if (b) b.classList.toggle('live', !!live); }
    const tn = $('#typingNote');
    if (tn){
      if (live && chat.type !== 'eddy') tn.innerHTML = `<span class="dots"><i></i><i></i><i></i></span><span>${esc(eddy.name)} is ${esc((text||'thinking').toLowerCase())}</span>`;
      else if (!live) tn.innerHTML = '';
    }
  }
  $$('.chat-row[data-chat="' + chat.id + '"] .blob-av').forEach(b => b.classList.toggle('live', !!live));
  if (chat.type === 'eddy'){ const sendB = $('#btnSend'), stopB = $('#btnStopEd'); if (sendB && stopB && state.activeChatId === chat.id){ sendB.hidden = !!live; stopB.hidden = !live; } }
}
function edShowNote(chat, text, retry, eddy){
  chat.messages = chat.messages.filter(m => m.kind !== 'err');
  chat.messages.push({ id:uid(), kind:'err', text, ts:Date.now(), eddyId:eddy && eddy.id });
  if (state.activeChatId !== chat.id) toast(text);
}
function edEnqueue(chat, eddy, opts){
  chat._q = (chat._q || Promise.resolve()).then(() => edRespondNow(chat, eddy, opts || {})).catch(() => {});
  return chat._q;
}
async function edRespondNow(chat, eddy, opts){
  if (!edById(eddy.id) && chat.type === 'eddy') return;
  const shared = chat.type === 'group' || chat.type === 'direct';
  const run = { ctl:new AbortController(), stopped:false, eddyId:eddy.id };
  Runs.set(chat.id, run);
  edSetStatus(chat, eddy, 'Thinking', true);
  if (shared) broadcastToChat(chat.id, { type:'typing', senderId: state.profile.id, senderName: eddy.name });
  const lastUser = [...chat.messages].reverse().find(m => !m.mine ? false : m.kind === 'text');
  const lastAny = [...chat.messages].reverse().find(m => m.kind === 'text' && !m.eddyId && !m.eddy);
  const userText = (opts.text || (lastAny && lastAny.text) || (lastUser && lastUser.text) || '');
  let live = { ctx:'', sources:[] };
  let pending = null, depth = 0, finalMsg = null;
  try{
    live = opts.live || await edGather(userText, eddy, (l) => edSetStatus(chat, eddy, l, true));
    for (;;){
      if (run.stopped) throw { aborted:true };
      const msg = { id:uid(), kind:'text', text:'', ts:Date.now(), mine:false, senderName:eddy.name, eddyId:eddy.id, streaming:true, fbable:true };
      if (live.sources.length) msg.sources = live.sources.slice(0, 8);
      chat.messages.push(msg); finalMsg = msg;
      if (state.activeChatId === chat.id) renderMessages();
      const liveMsg = live.ctx ? [{ role:'system', content:'Live data fetched just now (' + new Date().toUTCString() + '). Use it to answer, mention source names, and do not invent details beyond it:\n' + live.ctx.slice(0, 9000) }] : [];
      const messages = [{ role:'system', content: edSystem(eddy, chat, opts.extraSystem) }].concat(edHistory(chat, eddy, 40).filter(h => true), liveMsg);
      if (messages.length < 2 || messages[1].role !== 'user') messages.splice(1, 0, { role:'user', content: userText || 'Hello' });
      let started = false;
      const full = await edLLM({ messages, stream:true, big:true, controller:run.ctl, model:eddy.model || undefined, temperature: 0.4 + (eddy.creativity ?? 55) / 100 * 0.9,
        onDelta: (t) => {
          const cmdLike = /^\s*(SEARCH|READ|IMAGE|REMIND|OPEN)\s*:/i.test(t) || /^\s*(S|SE|SEA|SEAR|SEARC|SEARCH|R|RE|REA|READ|I|IM|IMA|IMAG|IMAGE|REM|REMI|REMIN|REMIND|O|OP|OPE|OPEN)\s*$/i.test(t);
          if (!t.trim() || cmdLike) return;
          if (!started){ started = true; edSetStatus(chat, eddy, 'Writing', true); }
          msg.text = t; edPatchStream(chat, msg);
        } });
      if (run.stopped) throw { aborted:true };
      const text = edClean(full).trim();
      const cmd = text.match(/^\s*(SEARCH|READ|IMAGE|REMIND|OPEN)\s*:\s*(.+)$/im);
      if (cmd && depth < 4){
        chat.messages = chat.messages.filter(m => m.id !== msg.id);
        pending = { kind:cmd[1].toUpperCase(), arg:cmd[2].trim().replace(/^["'`]|["'`]$/g,'') };
        if (pending.kind === 'IMAGE'){ finalMsg = null; break; }
        depth++;
        const ex = { ctx:live.ctx, sources:live.sources.slice() };
        if (pending.kind === 'REMIND'){
          const mm = pending.arg.match(/^(\d+(?:\.\d+)?)\s*\|\s*(.+)$/); const at = mm ? Remind.add(mm[1], mm[2], eddy.name, chat.id) : null;
          ex.ctx += at ? '\nReminder saved for ' + Remind.fmt(at) + ': "' + mm[2] + '". Confirm it to the user in one short sentence.\n' : '\n(The reminder time was unclear. Ask the user when.)\n';
          live = ex; pending = null; finalMsg = null; continue;
        }
        const addIt = (items) => (items||[]).forEach(it => { if (!it) return; ex.sources.push({ title:it.title, url:it.url }); ex.ctx += '\n[' + ex.sources.length + '] ' + it.title + ' - ' + it.url + '\n' + it.text + '\n'; });
        try{
          const T = PipBot.Tools;
          if (pending.kind === 'READ'){ edSetStatus(chat, eddy, 'Reading the page', true); addIt([await T.scrape(/^https?:/i.test(pending.arg) ? pending.arg : 'https://' + pending.arg)]); }
          else { edSetStatus(chat, eddy, 'Searching the web', true); const r = await Promise.all([T.web(pending.arg), T.wiki(pending.arg), T.news(pending.arg), T.ddg(pending.arg)].map(x => x.catch(() => []))); addIt(r[0].slice(0,5)); addIt(r[1].slice(0,2)); addIt(r[3].slice(0,3)); addIt(r[2].slice(0,3)); }
        }catch(e){ ex.ctx += '\n(Live lookup failed: ' + String((e && e.message) || e) + '. Say so plainly.)\n'; }
        live = ex; pending = null; finalMsg = null; continue;
      }
      if (!text) throw { silent:true };
      msg.text = text; msg.streaming = false; break;
    }
    if (pending && pending.kind === 'IMAGE'){
      edSetStatus(chat, eddy, 'Drawing', true);
      const url = PipBot.Tools.image(pending.arg);
      const im = { id:uid(), kind:'image', dataUrl:url, name:pending.arg.slice(0,140), ts:Date.now(), mine:false, senderName:eddy.name, eddyId:eddy.id, generated:true };
      chat.messages.push(im); finalMsg = im;
      if (shared) routeOutgoing(chat, envelopeForChat(chat, { type:'chat', kind:'text', text:'Drew: ' + pending.arg + '\n' + url, senderName:eddy.name, eddy:{ name:eddy.name, pal:eddy.pal, shape:eddy.shape, av:edThumbFor(eddy) } }));
    } else if (finalMsg && shared){
      routeOutgoing(chat, envelopeForChat(chat, { type:'chat', kind:'text', text:finalMsg.text, senderName:eddy.name, eddy:{ name:eddy.name, pal:eddy.pal, shape:eddy.shape, av:edThumbFor(eddy) } }));
    }
    chat.lastActivity = Date.now();
    eddy.uses = (eddy.uses || 0) + 1; edSave();
    if (chat.type === 'eddy'){ if (state.activeChatId !== chat.id) chat.unread = (chat.unread || 0) + 1; edPersistSoon(); }
    edBeep('recv');
    if (state.activeChatId !== chat.id || document.hidden) edNotify(eddy.name, finalMsg && finalMsg.text || 'Sent an image');
    if (finalMsg && finalMsg.kind === 'text' && chat.type === 'eddy' && Settings.suggest) edSuggest(chat, eddy, finalMsg, userText);
    if (finalMsg && chat.type === 'eddy') edAutoLearn(chat, eddy);
  }catch(err){
    chat.messages = chat.messages.filter(m => !m.streaming || m.text);
    chat.messages.forEach(m => { if (m.streaming){ m.streaming = false; } });
    if (!run.stopped && !(err && err.aborted)){
      edShowNote(chat, edErr(err), null, eddy);
    }
  } finally {
    Runs.delete(chat.id);
    edSetStatus(chat, eddy, '', false);
    if (chat.type === 'eddy' && !chat.status) edSetStatus(chat, eddy, eddy.tagline || 'Eddy', false);
    if (state.activeChatId === chat.id) renderMessages();
    renderChatList();
  }
}
function edStop(chat){
  const r = Runs.get(chat.id); if (!r) return;
  r.stopped = true; try{ r.ctl.abort(); }catch(e){}
  chat._q = Promise.resolve();
}
async function edSuggest(chat, eddy, msg, userText){
  try{
    const t = await edLLM({ stream:false, idle:15000, messages:[
      { role:'system', content:'Based on the exchange below, suggest exactly 3 short, natural follow-up messages the user might send next. One per line, no numbering, no quotes, no labels, under 8 words each.' },
      { role:'user', content:String(userText||'').slice(0,500) }, { role:'assistant', content:String(msg.text||'').slice(0,900) } ] });
    const lines = t.split('\n').map(s => s.replace(/^[\s\-*•\d.)]+/,'').replace(/^["'`]|["'`]$/g,'').trim()).filter(Boolean).slice(0,3);
    if (!lines.length || !chat.messages.includes(msg)) return;
    if (chat.messages[chat.messages.length-1] !== msg) return;
    msg.suggestions = lines; edPersistSoon();
    if (state.activeChatId === chat.id) renderMessages();
  }catch(e){}
}
let learnCount = 0;
async function edAutoLearn(chat, eddy){
  if (!eddy.autoLearn || !eddy.abilities || eddy.abilities.memory === false) return;
  const userMsgs = chat.messages.filter(m => m.mine && m.kind === 'text').length;
  if (userMsgs < 3 || userMsgs % 5 !== 0) return;
  try{
    const convo = edHistory(chat, eddy, 14).map(h => (h.role === 'user' ? 'User: ' : eddy.name + ': ') + h.content.slice(0, 400)).join('\n');
    const t = await edLLM({ stream:false, idle:20000, messages:[
      { role:'system', content:'From the conversation, list up to 2 durable facts about the USER worth remembering later (name, preferences, goals, constraints). One short fact per line, no numbering. Skip anything temporary, sensitive or about other people. If nothing qualifies output exactly NONE.' },
      { role:'user', content:convo } ] });
    if (/^\s*none\b/i.test(t)) return;
    const facts = t.split('\n').map(s => s.replace(/^[\s\-*•\d.)]+/,'').trim()).filter(s => s && s.length < 140).slice(0,2);
    const fresh = facts.filter(f => !eddy.memory.some(x => x.toLowerCase() === f.toLowerCase()));
    if (!fresh.length) return;
    eddy.memory = eddy.memory.concat(fresh).slice(-30); eddy.updated = Date.now(); edSave();
    chat.messages.push({ id:uid(), kind:'mem', text: eddy.name + ' will remember: ' + fresh.join('; '), ts:Date.now() });
    edPersistSoon(); if (state.activeChatId === chat.id) renderMessages();
  }catch(e){}
}
function edSend(chat, text){
  text = String(text||'').trim(); if (!text) return;
  const eddy = edById(chat.eddyId); if (!eddy) return;
  if (Runs.has(chat.id)) return;
  if (text.startsWith('/') && edSlash(chat, eddy, text)) return;
  chat.messages.push({ id:uid(), kind:'text', text, ts:Date.now(), mine:true, senderName:'You' });
  chat.lastActivity = Date.now(); edPersistSoon(); edBeep('send');
  renderMessages(); renderChatList();
  edEnqueue(chat, eddy, { text });
}
function edSlash(chat, eddy, text){
  const m = text.match(/^\/(\w+)\s*(.*)$/s); if (!m) return false;
  const cmd = m[1].toLowerCase(), arg = m[2].trim();
  const say = (t) => { chat.messages.push({ id:uid(), kind:'mem', text:t, ts:Date.now() }); edPersistSoon(); renderMessages(); };
  if (cmd === 'imagine' || cmd === 'draw'){
    if (!arg){ say('Usage: /imagine a lighthouse at dusk'); return true; }
    chat.messages.push({ id:uid(), kind:'text', text, ts:Date.now(), mine:true, senderName:'You' });
    const im = { id:uid(), kind:'image', dataUrl:PipBot.Tools.image(arg), name:arg.slice(0,140), ts:Date.now(), mine:false, senderName:eddy.name, eddyId:eddy.id, generated:true };
    chat.messages.push(im); chat.lastActivity = Date.now(); edPersistSoon(); renderMessages(); renderChatList(); return true;
  }
  if (cmd === 'search' || cmd === 'read' || cmd === 'weather'){
    if (!arg){ say('Usage: /' + cmd + ' ' + (cmd === 'weather' ? 'Harare' : cmd === 'read' ? 'https://example.com' : 'your question')); return true; }
    chat.messages.push({ id:uid(), kind:'text', text, ts:Date.now(), mine:true, senderName:'You' });
    chat.lastActivity = Date.now(); edPersistSoon(); edBeep('send'); renderMessages(); renderChatList();
    edEnqueue(chat, eddy, { text }); return true;
  }
  if (cmd === 'remember'){
    if (!arg){ say('Usage: /remember I prefer short answers'); return true; }
    eddy.memory = (eddy.memory || []).concat(arg.slice(0,160)).slice(-30); eddy.updated = Date.now(); edSave();
    say(eddy.name + ' will remember: ' + arg.slice(0,160)); return true;
  }
  if (cmd === 'forget'){ eddy.memory = []; edSave(); say(eddy.name + ' cleared its notes about you.'); return true; }
  if (cmd === 'memory'){ edOpenMemory(eddy); return true; }
  if (cmd === 'clear'){ edClearChat(chat, eddy); return true; }
  if (cmd === 'export'){ edExportChat(chat, eddy); return true; }
  if (cmd === 'persona'){ showView('create', eddy.id); return true; }
  if (cmd === 'help'){ say('Commands: /imagine, /search, /read, /weather, /remember, /forget, /memory, /clear, /export, /persona'); return true; }
  return false;
}
const SLASHES = [['imagine','Draw a picture from a description'],['search','Search the web live'],['read','Read a web page'],['weather','Weather for a place'],['remember','Save a note about you'],['memory','See what it remembers'],['forget','Clear its notes about you'],['export','Download this chat'],['clear','Start this chat over'],['persona','Edit this Eddy'],['help','List commands']];
function edFeedback(chat, m){
  try{ const log = LS.get('dl.feedback', []); log.push({ t:Date.now(), v:m.fb, eddy:chat.eddyId, reply:String(m.text).slice(0,300) }); LS.set('dl.feedback', log.slice(-120)); }catch(e){}
  const eddy = edById(chat.eddyId);
  if (eddy && m.fb === 'down'){ chat.hint = 'The user gave your previous reply a thumbs down. Be more precise, direct and useful now.'; }
  edPersistSoon();
}
function edRegen(chat){
  const eddy = edById(chat.eddyId); if (!eddy || Runs.has(chat.id)) return;
  const last = chat.messages[chat.messages.length-1];
  if (!last || last.mine || last.kind !== 'text') return;
  chat.messages.pop(); renderMessages();
  edEnqueue(chat, eddy, { extraSystem:'Give a fresh, better answer than your previous attempt.' });
}
function edClearChat(chat, eddy){
  edConfirm({ title:'Start this chat over?', body:'Messages with ' + eddy.name + ' will be removed from this device. ' + eddy.name + '\'s notes about you stay unless you clear them.', ok:'Clear chat', danger:true }).then(ok => {
    if (!ok) return;
    edStop(chat);
    chat.messages = eddy.greeting ? [{ id:uid(), kind:'text', text:eddy.greeting, ts:Date.now(), mine:false, senderName:eddy.name, eddyId:eddy.id, greeting:true }] : [];
    edPersistSoon(); renderMessages(); renderChatList(); toast('Chat cleared');
  });
}
function edExportChat(chat, eddy){
  const lines = ['# Chat with ' + eddy.name, '', 'Exported from Driftline on ' + new Date().toLocaleString(), ''];
  chat.messages.forEach(m => {
    if (m.kind === 'text') lines.push('**' + (m.mine ? (state.profile.name || 'You') : (m.senderName || eddy.name)) + '** (' + fmtTime(m.ts) + ')', m.text, '');
    else if (m.kind === 'image') lines.push('**' + (m.senderName || eddy.name) + '** drew: ' + (m.name || 'picture'), m.dataUrl && m.dataUrl.indexOf('data:') !== 0 ? m.dataUrl : '', '');
  });
  edDownload(slug(eddy.name) + '-chat.md', lines.join('\n'), 'text/markdown');
}
function edDownload(name, text, mime){
  const blob = new Blob([text], { type:(mime || 'text/plain') + ';charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
}
/* tiny confirm dialog */
function edConfirm(o){
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'overlay'; wrap.style.zIndex = 16000;
    wrap.innerHTML = `<div class="modal" style="width:400px"><h3>${esc(o.title)}</h3><p class="desc" style="margin-bottom:6px">${esc(o.body||'')}</p>
      <div class="modal-actions"><button class="btn ghost" data-r="0">Cancel</button><button class="btn ${o.danger?'danger':'primary'}" data-r="1">${esc(o.ok||'OK')}</button></div></div>`;
    document.body.appendChild(wrap);
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape'){ e.stopPropagation(); done(false); } };
    document.addEventListener('keydown', onKey, true);
    wrap.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); else if (e.target === wrap) done(false); });
    const okb = wrap.querySelector('[data-r="1"]'); if (okb) okb.focus();
  });
}

/* ---------- shared-chat integration ---------- */
function edMentionRe(e){
  const names = Array.from(new Set([edHandle(e), slug(e.name)])).filter(Boolean).map(escRe);
  return new RegExp('(^|[^\\w])@(' + names.join('|') + ')\\b', 'i');
}
function edOnMessage(chat, info){
  if (!chat.eddies || !chat.eddies.length || info.fromEddy) return;
  const text = String(info.text || '');
  let naturalDone = false;
  chat.eddies.forEach(id => {
    const e = edById(id); if (!e) return;
    const mentioned = edMentionRe(e).test(text) || new RegExp('^\\s*' + escRe(e.name) + '[,:]', 'i').test(text);
    const natural = chat.eddyMode === 'natural' && !naturalDone && (/\?\s*$/.test(text) || /\b(anyone|suggest|recommend|ideas?|thoughts|what should|help)\b/i.test(text));
    if (mentioned || natural){ if (natural && !mentioned) naturalDone = true; edEnqueue(chat, e, { text }); }
  });
}
function edRenderBar(chat){
  const bar = $('#eddyBar'); if (!bar) return;
  const list = (chat.eddies || []).map(edById).filter(Boolean); const rem = (chat.remoteEddies || []);
  if (!list.length && !rem.length){ bar.style.display = 'none'; bar.innerHTML = ''; return; }
  bar.style.display = 'flex';
  bar.innerHTML = '<span style="flex:none;font-weight:800">Eddies here</span>' + rem.map(r => `<span class="chip" data-rh="${esc(r.h)}" title="${esc(r.n)} belongs to ${esc(chat.name)}">${dlAv(r.n, r.n, r.av, 22)}<span>@${esc(r.h)}</span></span>`).join('') + list.map(e => `<span class="chip" data-ed="${e.id}" title="Tap to mention">${edAv(e,22)}<span>@${esc(edHandle(e))}</span></span>`).join('') +
    `<span style="flex:none;color:var(--ink-faint)">${chat.eddyMode === 'natural' ? 'Chimes in naturally' : 'Replies when mentioned'}</span>`;
  $$('.chip[data-ed]', bar).forEach(c => c.onclick = () => { const i = $('#composerInput'); if (!i) return; const e = edById(c.dataset.ed); i.value = (i.value ? i.value.replace(/\s*$/, ' ') : '') + '@' + edHandle(e) + ' '; i.focus(); autoGrow(i); const s = $('#btnSend'); if (s) s.disabled = false; });
}
function edOpenAttach(chat){
  const sel = new Set(chat.eddies || []);
  let mode = chat.eddyMode || 'mention';
  const draw = () => {
    $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Eddies in this chat</h3>
      <p class="desc">Invite your Eddies to ${esc(chat.name)}. They run on your device and post into the conversation, so everyone here can see and talk to them.</p>
      ${EDS.list.length ? `<div class="modal-list">${EDS.list.map(e => `<label class="modal-row" style="cursor:pointer">${edAv(e,40)}<div class="tx"><b>${esc(e.name)}</b><span>${esc(e.tagline||'Eddy')}</span></div><span class="switch" style="padding:0;border:0"><input type="checkbox" data-e="${e.id}" ${sel.has(e.id)?'checked':''}><span class="tk"></span></span></label>`).join('')}</div>` : `<div class="empty-card" style="padding:20px"><p>You have no Eddies yet.</p><button class="btn primary" id="edMk">Create your first Eddy</button></div>`}
      <div class="field-label">When should they reply?</div>
      <div class="mode-row"><button class="mode-btn ${mode==='mention'?'active':''}" data-m="mention">Only when mentioned</button><button class="mode-btn ${mode==='natural'?'active':''}" data-m="natural">Chime in naturally</button></div>
      <div class="step-note">Mention an Eddy with @name. Natural mode also answers questions and requests for ideas.</div>
      <div class="modal-actions"><button class="btn primary" id="edSaveAttach">Done</button></div>
    </div></div>`;
    bindModalClose();
    $$('input[data-e]').forEach(i => i.onchange = () => { i.checked ? sel.add(i.dataset.e) : sel.delete(i.dataset.e); });
    $$('.mode-btn[data-m]').forEach(b => b.onclick = () => { mode = b.dataset.m; $$('.mode-btn[data-m]').forEach(x => x.classList.toggle('active', x === b)); });
    const mk = $('#edMk'); if (mk) mk.onclick = () => { closeModal(); showView('create'); };
    $('#edSaveAttach').onclick = () => {
      const before = new Set(chat.eddies || []);
      chat.eddies = Array.from(sel).filter(id => edById(id)); chat.eddyMode = mode;
      closeModal(); edRenderBar(chat); dlShareEddies(chat);
      chat.eddies.filter(id => !before.has(id)).forEach(id => edIntro(chat, edById(id)));
    };
  };
  draw();
}
function edIntro(chat, e){
  const text = (e.greeting || ('Hi everyone, I am ' + e.name + '.')) + '\n\nMention me with @' + edHandle(e) + ' whenever you want me.';
  const msg = { id:uid(), kind:'text', text, ts:Date.now(), mine:false, senderName:e.name, eddyId:e.id };
  chat.messages.push(msg); chat.lastActivity = Date.now();
  routeOutgoing(chat, envelopeForChat(chat, { type:'chat', kind:'text', text, senderName:e.name, eddy:{ name:e.name, pal:e.pal, shape:e.shape, av:edThumbFor(e) } }));
  if (state.activeChatId === chat.id) renderMessages(); renderChatList();
}
function edWireMentions(chat, input){
  const composer = input.closest('.composer'); if (!composer) return;
  let pop = null, items = [], idx = 0;
  const close = () => { if (pop){ pop.remove(); pop = null; } };
  const choose = (i) => {
    const it = items[i]; if (!it) return;
    const v = input.value, pos = input.selectionStart;
    const m = v.slice(0,pos).match(/@(\w*)$/);
    if (!m) return close();
    input.value = v.slice(0, pos - m[0].length) + '@' + it.handle + ' ' + v.slice(pos);
    close(); input.focus(); autoGrow(input); const s = $('#btnSend'); if (s) s.disabled = false;
  };
  input.addEventListener('input', () => {
    const pos = input.selectionStart, m = input.value.slice(0,pos).match(/@(\w*)$/);
    const list = (chat.eddies || []).map(edById).filter(Boolean);
    if (!m || !list.length) return close();
    items = list.filter(e => edHandle(e).startsWith(m[1].toLowerCase())).map(e => ({ handle:edHandle(e), e }));
    if (!items.length) return close();
    idx = 0; if (!pop){ pop = document.createElement('div'); pop.className = 'pop'; composer.appendChild(pop); }
    pop.innerHTML = items.map((it,i) => `<div class="pi ${i===0?'sel':''}" data-i="${i}">${edAv(it.e,26)}<b>@${esc(it.handle)}</b><span>${esc(it.e.tagline||'')}</span></div>`).join('');
    $$('.pi', pop).forEach(p => p.addEventListener('mousedown', ev => { ev.preventDefault(); choose(+p.dataset.i); }));
  });
  input.addEventListener('keydown', (e) => {
    if (!pop) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp'){ e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; $$('.pi', pop).forEach((p,i) => p.classList.toggle('sel', i === idx)); }
    else if (e.key === 'Enter' || e.key === 'Tab'){ e.preventDefault(); e.stopImmediatePropagation(); choose(idx); }
    else if (e.key === 'Escape'){ close(); }
  }, true);
  input.addEventListener('blur', () => setTimeout(close, 120));
}
function svgSpark(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`; }
function svgTrash(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgDown(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 4v11M12 15l-4-4M12 15l4-4M5 19h14" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgSliders(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`; }
function svgBrain(){ return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M9 4a3 3 0 00-3 3 3 3 0 00-2 5 3 3 0 002 5 3 3 0 003 3h1V4H9zM15 4a3 3 0 013 3 3 3 0 012 5 3 3 0 01-2 5 3 3 0 01-3 3h-1V4h1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`; }
function svgSpeaker(){ return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M4 9v6h4l5 4V5L8 9H4zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgHome(){ return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 3c3 0 4.5 2 6 3.5S21 9 21 12c0 3.5-3 6-5.5 7.5S10 21 7 19 3 14.5 3 11.5 5 6 7.5 4.5 9.5 3 12 3z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`; }
function svgPlus(){ return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`; }
function svgGear(){ return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3.2" stroke="currentColor" stroke-width="1.9"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`; }
function svgSearch(){ return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="m20 20-3.4-3.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`; }
function svgChatI(){ return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 5h16v11H8l-4 4V5z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`; }
function svgBack(){ return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgStop(){ return `<svg viewBox="0 0 24 24" width="18" height="18"><rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor"/></svg>`; }
function svgCheck(){ return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }
function svgDown2(){ return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 5v13M6 13l6 6 6-6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }

/* ---------- rich text ---------- */
function fmtRich(raw){
  const stash = [];
  let t = String(raw == null ? '' : raw);
  t = t.replace(/```([\w+#.-]*)[ \t]*\n?([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    const isHtml = /^(html?|svg)$/i.test(lang||'') || /<!doctype html|<html[\s>]|^\s*<svg[\s>]/i.test(code);
    stash.push('<div class="codebox"><div class="codehead"><span>' + esc(lang||'code') + '</span>' + (isHtml ? '<button type="button" class="copy-btn preview-html">' + svgEye() + 'Preview</button>' : '') + '<button type="button" class="copy-btn save-code" data-lang="' + esc(lang||'') + '">' + svgDown2() + 'Save</button><button type="button" class="copy-btn copy-code">' + svgCopy() + 'Copy</button></div><pre><code>' + esc(code.replace(/\n$/,'')) + '</code></pre></div>');
    return '\n\u0000' + (stash.length-1) + '\u0000\n';
  });
  t = t.replace(/`([^`\n]+)`/g, (_, c) => { stash.push('<code class="ic" title="Tap to copy">' + esc(c) + '</code>'); return '\u0001' + (stash.length-1) + '\u0001'; });
  t = esc(t);
  const inline = (s) => linkify(s).replace(/<a class="lnk"/g,'<a').replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>').replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g,'$1<i>$2</i>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(>])(https?:\/\/[^\s<)]+)/g,'$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  const lines = t.split('\n'); let html = '', list = null, para = [];
  const flushP = () => { if (para.length){ html += '<p>' + inline(para.join('<br>')) + '</p>'; para = []; } };
  const closeL = () => { if (list){ html += '</' + list + '>'; list = null; } };
  for (const ln of lines){
    let m;
    if (/^\u0000\d+\u0000$/.test(ln.trim())){ flushP(); closeL(); html += ln.trim(); continue; }
    if ((m = ln.match(/^\s*[-*•]\s+(.*)$/))){ flushP(); if (list !== 'ul'){ closeL(); html += '<ul>'; list = 'ul'; } html += '<li>' + inline(m[1]) + '</li>'; continue; }
    if ((m = ln.match(/^\s*(\d{1,2})[.)]\s+(.*)$/))){ flushP(); if (list !== 'ol'){ closeL(); html += '<ol>'; list = 'ol'; } html += '<li>' + inline(m[2]) + '</li>'; continue; }
    closeL();
    if ((m = ln.match(/^#{1,4}\s+(.*)$/))){ flushP(); html += '<h4>' + inline(m[1]) + '</h4>'; continue; }
    if ((m = ln.match(/^&gt;\s?(.*)$/))){ flushP(); html += '<blockquote>' + inline(m[1]) + '</blockquote>'; continue; }
    if (/^\s*$/.test(ln)){ flushP(); continue; }
    para.push(ln);
  }
  flushP(); closeL();
  return html.replace(/[\u0000\u0001](\d+)[\u0000\u0001]/g, (_, i) => stash[+i]);
}
const TLD = 'com|org|net|io|app|dev|ai|co|me|tv|gg|xyz|info|edu|gov|zw|za|uk|us|ly|fm|sh|so|to';
function linkify(escaped){
  return escaped
    .replace(/(^|[\s(>])(https?:\/\/[^\s<)]+)/g, '$1<a class="lnk" href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
    .replace(new RegExp('(^|[\\s(>])((?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:' + TLD + ')(?:/[^\\s<)]*)?)(?=$|[\\s).,!?<])', 'gi'), (m, p, d) => /^\d+(\.\d+)+$/.test(d) ? m : p + '<a class="lnk" href="https://' + d + '" target="_blank" rel="noopener noreferrer">' + d + '</a>')
    .replace(/(^|[\s(>])@([A-Za-z0-9_]{2,24})\b/g, '$1<span class="mention">@$2</span>');
}
function mdPlain(s){ return String(s||'').replace(/```[\s\S]*?```/g,' code block ').replace(/[*_`#>]/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1'); }

/* ---------- chat list ---------- */
function chatPreview(chat){
  const last = chat.messages[chat.messages.length-1];
  if (!last) return chat.type === 'bot' ? 'Ready to chat' : chat.type === 'eddy' ? (edById(chat.eddyId) || {}).tagline || 'Say hello' : 'Say hello';
  const you = last.mine ? 'You: ' : '';
  if (last.kind === 'text') return you + mdPlain(last.text).replace(/\s+/g,' ');
  if (last.kind === 'image') return you + 'Photo';
  if (last.kind === 'file') return you + 'File: ' + last.name;
  if (last.kind === 'audio') return you + 'Voice message';
  return last.text || '';
}
function dlBadge(){
  try{ let n = 0; state.chats.forEach(c => { n += (c.unread || 0); });
    if (navigator.setAppBadge){ if (n > 0) navigator.setAppBadge(n); else navigator.clearAppBadge(); } }catch(e){}
}
function renderChatList(){ dlBadge();
  const list = $('#chatList'); if (!list) return;
  const chats = Array.from(state.chats.values()).sort((a,b) => (b.lastActivity||0) - (a.lastActivity||0));
  chats.sort((a,b) => (Meta.get(b.id).pinned?1:0) - (Meta.get(a.id).pinned?1:0));
  const botIdx = chats.findIndex(c => c.type === 'bot');
  if (botIdx > 0){ const [b] = chats.splice(botIdx,1); chats.unshift(b); }
  if (!chats.length){
    list.innerHTML = `<div class="empty-hint" id="emptyHint"><svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M4 5h16v11H8l-4 4V5z" stroke="currentColor" stroke-width="1.6"/></svg><div>No chats yet. Start one with <b>New chat</b>, or meet an Eddy.</div></div>`;
    return;
  }
  list.innerHTML = dlActiveStrip(chats) + biscRowHtml() + chats.map(chat => {
    let status = 'connecting';
    if (chat.type === 'bot' || chat.type === 'eddy') status = 'connected';
    else if (chat.type === 'direct'){ const p = state.peers.get(chat.peerId); status = p ? p.status : 'connecting'; }
    else { const anyUp = Array.from(chat.memberIds).some(pid => { const p = state.peers.get(pid); return p && p.status === 'connected'; }); status = chat.isHost ? (chat.memberIds.size ? (anyUp ? 'connected' : 'connecting') : 'connecting') : ((state.peers.get(chat.hostPeerId)||{}).status || 'connecting'); }
    const active = state.view === 'chat' && chat.id === state.activeChatId;
    let av;
    if (chat.type === 'bot'){ av = pipAvatarHtml(42, status); }
    else if (chat.type === 'eddy'){ const e = edById(chat.eddyId) || { name:chat.name }; av = edAv(e, 42, Runs.has(chat.id) ? 'live' : ''); }
    else { const col = chat.type === 'bot' ? 'var(--accent)' : colorFor(chat.id); av = `<div class="avatar ${chat.type==='group'?'group':''}" style="background:${col}">${avatarInner(chat.name, chat.avatarUrl, chat.type==='group')}<span class="status-dot ${status}"></span></div>`; }
    return `<div class="chat-row ${active?'active':''} ${chat.unread?'has-unread':''}" data-chat="${esc(chat.id)}" tabindex="0">
      ${av}
      <div class="chat-row-text">
        <div class="row-top"><div class="name">${esc(chat.name)}${Meta.get(chat.id).pinned ? '<span class="pin-ic">' + svgPin() + '</span>' : ''}</div>${chat.type==='eddy'?'<span class="tag-eddy">Eddy</span>':''}<span class="time">${fmtShort(chat.lastActivity)}</span></div>
        <div class="row-top"><div class="preview" style="flex:1;min-width:0">${esc(chatPreview(chat))}</div>${chat.unread?`<span class="unread">${chat.unread>9?'9+':chat.unread}</span>`:''}</div>
      </div></div>`;
  }).join('');
  wireBiscRow();
  $$('.chat-row:not(.bis-row)', list).forEach(row => { row.addEventListener('click', () => setActiveChat(row.dataset.chat)); row.addEventListener('keydown', e => { if (e.key === 'Enter') setActiveChat(row.dataset.chat); }); });
}

/* ---------- chat main (rewritten) ---------- */
function pipLogoSvg(){
  return `<svg class="logo" id="pipHeaderLogo" viewBox="0 0 100 100" role="img" aria-label="Pip" data-mood="idle" style="width:38px;height:38px;flex:none;"><g class="figure"><path class="leaf" d="M50 15C47 6 52 0 60 0c0 8-3 13-10 15z"/><path class="body" d="M50 14c20 0 36 15 36 37 0 21-16 36-36 36S14 72 14 51c0-22 16-37 36-37z"/><g class="e-ok"><circle class="eye" cx="37" cy="47" r="4.8"/><circle class="eye" cx="63" cy="47" r="4.8"/></g><g class="e-err"><path class="mouth" d="M31 49q6-6 12 0"/><path class="mouth" d="M57 49q6-6 12 0"/></g><circle class="cheek" cx="28" cy="60" r="5.5"/><circle class="cheek" cx="72" cy="60" r="5.5"/><path class="mouth m-idle" d="M40 61q10 10 20 0"/><circle class="mouth m-think" cx="50" cy="64" r="3.6"/><path class="mouth m-err" d="M41 68q9-8 18 0"/></g></svg>`;
}
function welcomeHtml(){
  return `<div class="welcome" id="welcome"><img class="w-art" src="${IMG.icon}" alt="">
    <h2>Just you, them, and the wire</h2>
    <p>Driftline connects browsers directly, with no accounts and no server storing your messages. Start a chat, gather a group, or bring in an Eddy.</p>
    <div class="welcome-actions"><button class="btn primary" id="welcomeNewChat">Start a chat</button><button class="btn ghost" id="welcomeNewGroup">Create a group</button><button class="btn ghost" id="welcomeEddies">Meet the Eddies</button><button class="btn band-welcome band-open" type="button"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M5 19V9M10 19V5M15 19v-8M20 19V7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg> Crayon</button></div></div>`;
}
function renderChatMain(){
  if (state.view !== 'chat') return;
  const main = $('#chatMain');
  const chat = state.chats.get(state.activeChatId);
  main.classList.remove('viewing');
  if (!chat){
    main.innerHTML = welcomeHtml();
    $('#welcomeNewChat').onclick = () => openNewChatModal();
    $('#welcomeNewGroup').onclick = () => openNewGroupModal();
    $('#welcomeEddies').onclick = () => showView('home');
    return;
  }
  const isBot = chat.type === 'bot', isEddy = chat.type === 'eddy', shared = chat.type === 'direct' || chat.type === 'group';
  const eddy = isEddy ? edById(chat.eddyId) : null;
  if (isEddy && !eddy){ state.chats.delete(chat.id); state.activeChatId = null; edPersistSoon(); renderChatList(); showView('home'); return; }
  const col = isBot ? 'var(--accent)' : colorFor(chat.id);
  const subtitle = isBot ? 'Your Driftline assistant' : isEddy ? (chat.status || eddy.tagline || 'Eddy') : chat.type === 'group' ? `${chat.memberIds.size+1} ${chat.memberIds.size===0?'person':'people'} in this group` : peerStatusLabel(chat.peerId);
  let lead;
  if (isBot) lead = pipLogoSvg(40);
  else if (isEddy) lead = `<span id="chatHeaderEddyAv" style="display:flex">${edAv(eddy, 40, Runs.has(chat.id) ? 'live' : '')}</span>`;
  else lead = `<button class="avatar avatar-clickable ${chat.type==='group'?'group':''}" id="chatHeaderAvatar" style="background:${col};width:38px;height:38px;" title="Change photo">${avatarInner(chat.name, chat.avatarUrl, chat.type==='group')}</button>`;
  const acts = isBot ? `<button class="icon-btn" id="btnPipCall" title="Call Pip">${svgPhone()}</button><button class="icon-btn" id="btnPipAct" title="Activities">${svgSpark()}</button><button class="icon-btn" id="btnPipNewPage" title="New page">${svgRefresh()}</button>`
    : isEddy ? `<button class="icon-btn" id="btnEdMem" title="What ${esc(eddy.name)} remembers">${svgBrain()}</button><button class="icon-btn" id="btnEdExport" title="Download this chat">${svgDown()}</button><button class="icon-btn" id="btnEdClear" title="Start over">${svgTrash()}</button><button class="icon-btn" id="btnEdEdit" title="Edit ${esc(eddy.name)}">${svgSliders()}</button>`
    : chat.type === 'direct' ? `<button class="icon-btn" id="btnEddies" title="Eddies in this chat">${svgSpark()}</button><button class="icon-btn" id="btnAudioCall" title="Voice call">${svgPhone()}</button><button class="icon-btn" id="btnVideoCall" title="Video call">${svgVideo()}</button>`
    : `<button class="icon-btn" id="btnEddies" title="Eddies in this chat">${svgSpark()}</button><button class="icon-btn" id="btnGAudio" title="Group voice call">${svgPhone()}</button><button class="icon-btn" id="btnGVideo" title="Group video call">${svgVideo()}</button><button class="icon-btn" id="btnInviteMember" title="Invite someone">${svgUserPlus()}</button>`;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const composerBtns = isBot
    ? `<button class="icon-btn" id="btnPipAttach" title="Send a text file for Pip to read">${svgPaperclip()}</button>`
    : isEddy ? `<button class="icon-btn" id="btnAttach" title="Share a text file with ${esc(eddy.name)}">${svgPaperclip()}</button>`
    : `<button class="icon-btn" id="btnAttach" title="Send a file or image">${svgPaperclip()}</button><button class="icon-btn" id="btnEmoji" title="Driftline emoji"><span class="dl-em" data-e="smile"></span></button>`;
  const micBtn = isBot ? `<button class="icon-btn mic-btn" id="btnPipMic" title="Speak to Pip">${svgMic()}</button>`
    : isEddy ? (SR ? `<button class="icon-btn mic-btn" id="btnDictate" title="Dictate">${svgMic()}</button>` : '')
    : `<button class="icon-btn mic-btn" id="btnMic" title="Record a voice message">${svgMic()}</button>`;
  main.innerHTML = `
    <div class="chat-header" style="${isEddy ? edVars(eddy) : ''}">
      ${lead}
      <button class="chat-title-btn" id="chatRenameBtn" title="${isEddy ? 'Edit' : isBot ? '' : 'Rename'}" ${isBot ? 'style="cursor:default;"' : ''}>
        <div class="name"><span class="nm-t">${esc(chat.name)}</span> ${(isBot) ? '' : isEddy ? '' : svgPencil()}</div>
        <div class="sub" id="chatSub">${esc(subtitle)}</div>
      </button>
      <div class="chat-header-actions">${acts}<button class="icon-btn" id="btnMore" title="More" aria-label="More">${svgMore()}</button></div>
    </div>
    <div id="eddyBar" class="eddy-bar" style="display:none"></div>
    <div class="msgs-wrap">
      <img class="bg-icon" src="${IMG.icon}" alt="">
      <div class="messages" id="messages" data-stick="1"></div>
      <button class="jump-btn" id="jumpBtn" type="button">${svgDown2()} Latest</button>
    </div>
    <div class="typing-note" id="typingNote"></div>
    <div class="composer" style="${isEddy ? edVars(eddy) : ''}">
      <div class="composer-inner">
        ${composerBtns}
        <textarea id="composerInput" rows="1" enterkeyhint="send" placeholder="${isBot ? 'Write a message here' : isEddy ? 'Message ' + esc(eddy.name) : 'Message ' + esc(chat.name) + '' + '…'}"></textarea>
        ${micBtn}
        <button class="send-btn" id="btnSend" title="Send">${svgSend()}</button>
        ${(isBot || isEddy) ? `<button type="button" id="${isBot ? 'stopPipBtn' : 'btnStopEd'}" class="send-btn stop" aria-label="Stop" style="background:var(--surface-3);color:var(--ink);" hidden>${svgStop()}</button>` : ''}
      </div>
    </div>
    <input type="file" id="fileInput" hidden>`;
  const box = $('#messages');
  chat.unread = 0;
  box.dataset.cid = chat.id;
  box.addEventListener('scroll', () => { const nb = nearBottom(box); box.dataset.stick = nb ? '1' : '0'; $('#jumpBtn').classList.toggle('show', !nb); }, { passive:true });
  $('#jumpBtn').onclick = () => { box.scrollTop = box.scrollHeight; };
  renderMessages();
  if (isEddy){ edWireComposer(chat, eddy); }
  else { wireComposer(chat); }
  if (shared){ $('#btnEddies').onclick = () => edOpenAttach(chat); edRenderBar(chat); edWireMentions(chat, $('#composerInput')); }
  if (!isBot && !isEddy){ $('#chatHeaderAvatar').onclick = () => openChatAvatarModal(chat.id); $('#chatRenameBtn').onclick = () => openRenameModal(chat.id); }
  if (isEddy){
    $('#chatRenameBtn').onclick = () => showView('create', eddy.id);
    $('#btnEdEdit').onclick = () => showView('create', eddy.id);
    $('#btnEdMem').onclick = () => edOpenMemory(eddy);
    $('#btnEdExport').onclick = () => edExportChat(chat, eddy);
    $('#btnEdClear').onclick = () => edClearChat(chat, eddy);
    if (Runs.has(chat.id)) edSetStatus(chat, eddy, chat.status || 'Thinking', true);
  } else if (isBot){ $('#btnPipNewPage').onclick = () => PipBot.newConversation(); }
  else if (chat.type === 'direct'){ $('#btnAudioCall').onclick = () => requestCall(chat.peerId, 'audio'); $('#btnVideoCall').onclick = () => requestCall(chat.peerId, 'video'); }
  else { $('#btnInviteMember').onclick = () => openInviteToGroupModal(chat.id); }
  $('#btnMore').onclick = () => openChatSheet(chat);
  wireD3Header(chat);
  if (chat.replyTo) showReplyBar(chat);
  if (!isBot) { const ci = $('#composerInput'); if (ci && window.matchMedia('(min-width:861px)').matches) ci.focus(); }
}
function edWireComposer(chat, eddy){
  const input = $('#composerInput'), send = $('#btnSend'), stop = $('#btnStopEd'), file = $('#fileInput');
  let pop = null, items = [], idx = 0;
  const upd = () => { send.disabled = !input.value.trim() || Runs.has(chat.id); };
  const close = () => { if (pop){ pop.remove(); pop = null; } };
  const go = () => { const t = input.value.trim(); if (!t || Runs.has(chat.id)) return; input.value = ''; autoGrow(input); close(); upd(); edSend(chat, t); };
  const pick = (i) => { const it = items[i]; if (!it) return; input.value = '/' + it[0] + ' '; close(); input.focus(); autoGrow(input); upd(); };
  upd(); if (Runs.has(chat.id)){ send.hidden = true; stop.hidden = false; }
  input.addEventListener('input', () => {
    autoGrow(input); upd();
    const m = input.value.match(/^\/(\w*)$/);
    if (!m) return close();
    items = SLASHES.filter(s => s[0].startsWith(m[1].toLowerCase())); if (!items.length) return close();
    idx = 0; if (!pop){ pop = document.createElement('div'); pop.className = 'pop'; input.closest('.composer').appendChild(pop); }
    pop.innerHTML = items.map((s,i) => `<div class="pi ${i===0?'sel':''}" data-i="${i}"><b>/${s[0]}</b><span>${esc(s[1])}</span></div>`).join('');
    $$('.pi', pop).forEach(p => p.addEventListener('mousedown', ev => { ev.preventDefault(); pick(+p.dataset.i); }));
  });
  input.addEventListener('keydown', (e) => {
    if (pop){
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp'){ e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; $$('.pi', pop).forEach((p,i) => p.classList.toggle('sel', i === idx)); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !/\s/.test(input.value))){ e.preventDefault(); pick(idx); return; }
      if (e.key === 'Escape'){ close(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && Settings.enterSend && !e.isComposing){ e.preventDefault(); go(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  send.addEventListener('click', go);
  stop.addEventListener('click', () => edStop(chat));
  $('#btnAttach').addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    const ok = /\.(txt|md|markdown|csv|json|js|jsx|ts|tsx|py|java|c|cpp|h|css|html?|xml|ya?ml|log|sh|rb|go|rs|php|sql)$/i.test(f.name);
    if (!ok || f.size > 300000){ toast('Share plain text or code files under about 300 KB'); return; }
    const r = new FileReader();
    r.onload = () => {
      chat.messages.push({ id:uid(), kind:'file', name:f.name, size:f.size, ts:Date.now(), mine:true, senderName:'You', ctxText:String(r.result||'').slice(0,12000) });
      chat.lastActivity = Date.now(); edPersistSoon(); renderMessages(); renderChatList();
      toast('Shared ' + f.name + ' with ' + eddy.name + '. Ask your question.');
      input.focus();
    };
    r.readAsText(f);
  });
  const dict = $('#btnDictate');
  if (dict){
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; let rec = null, base = '';
    dict.addEventListener('click', () => {
      if (rec){ try{ rec.stop(); }catch(e){} return; }
      rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = true; base = input.value ? input.value.replace(/\s*$/,' ') : '';
      rec.onresult = (ev) => { let t = ''; for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript; input.value = base + t; autoGrow(input); upd(); };
      rec.onerror = () => { toast('Dictation was blocked or unavailable'); };
      rec.onend = () => { dict.classList.remove('recording'); rec = null; };
      try{ rec.start(); dict.classList.add('recording'); toast('Listening… tap the mic to stop'); }catch(e){ rec = null; }
    });
  }
}

/* ---------- messages ---------- */
function renderMessages(){
  const box = $('#messages');
  const chat = state.chats.get(state.activeChatId);
  if (!box || !chat || state.view !== 'chat') return;
  const switched = box.dataset.cid !== chat.id;
  const stick = switched || box.dataset.stick !== '0';
  box.dataset.cid = chat.id;
  if (chat.type === 'bot' && chat.messages.length === 1 && !chat.messages[0].mine){
    const logo = document.getElementById('pipHeaderLogo');
    let lg = '';
    if (logo){ const c = logo.cloneNode(true); c.removeAttribute('id'); c.setAttribute('data-mood','idle'); c.style.width='112px'; c.style.height='112px'; lg = c.outerHTML; }
    box.innerHTML = `<div class="pip-welcome"><div class="big">${lg}</div><h2>Hello, I am Pip</h2><p>Ask me anything, share a story, or just say hi. I will write back as we go.</p>
      <div class="pip-chips"><button type="button" class="pip-chip" data-chip="Tell me a short, cozy bedtime story.">A cozy story</button><button type="button" class="pip-chip" data-chip="Teach me something surprising about the ocean.">Ocean facts</button><button type="button" class="pip-chip" data-chip="Help me plan a relaxing weekend.">Plan my weekend</button></div></div>`;
    return;
  }
  if (chat.type === 'eddy'){
    const e = edById(chat.eddyId);
    const onlyGreeting = e && chat.messages.every(m => m.greeting || m.kind === 'mem');
    if (e && onlyGreeting && !Runs.has(chat.id)){
      const sts = (e.starters && e.starters.length) ? e.starters : ['Introduce yourself','What can you help me with?'];
      box.innerHTML = `<div class="ed-welcome" style="${edVars(e)}">${edAv(e, 108)}<h2>${esc(e.name)}</h2><p>${esc(e.tagline || '')}</p>
        ${chat.messages.filter(m => m.greeting).map(m => `<div class="bubble" style="margin-top:12px;text-align:left;background:color-mix(in srgb,var(--ec) 9%,var(--surface));border:1px solid color-mix(in srgb,var(--ec) 28%,var(--border))"><div class="md">${fmtRich(m.text)}</div></div>`).join('')}
        <div class="ed-chips">${sts.map(s => `<button type="button" class="ed-chip" data-send="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
      return;
    }
  }
  box.innerHTML = chat.messages.map(m => renderMessage(chat, m)).join('');
  $$('.chat-img', box).forEach(img => img.addEventListener('click', () => window.open(img.src, '_blank')));
  $$('.gen-img', box).forEach(img => {
    const ok = () => img.classList.add('loaded');
    if (img.complete && img.naturalWidth) ok(); else { img.addEventListener('load', ok); img.addEventListener('error', () => { img.alt = 'Image could not load'; img.classList.add('loaded'); }); }
    img.addEventListener('click', () => window.open(img.src, '_blank'));
  });
  if (stick) box.scrollTop = box.scrollHeight;
  const jb = $('#jumpBtn'); if (jb) jb.classList.toggle('show', !stick && !nearBottom(box));
}
function tickHtml(chat, m){
  if (!m.mine || chat.type !== 'direct' || !m.state) return '';
  const one = '<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const two = '<svg viewBox="0 0 24 24" fill="none"><path d="M2.5 12.5l4.2 4.2L15 8M10 15.5l1.2 1.2L21 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const clk = '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  return `<span class="tick ${m.state === 'delivered' ? 'del' : ''}" title="${m.state === 'queued' ? 'Waiting for them to come online' : m.state === 'delivered' ? 'Delivered' : 'Sent'}">${m.state === 'queued' ? clk : m.state === 'delivered' ? two : one}</span>`;
}
function markDelivered(peerId, id){
  const chat = state.chats.get('d-' + peerId) || Array.from(state.chats.values()).find(c => c.type === 'direct' && c.peerId === peerId); if (!chat) return;
  const m = chat.messages.find(x => x.id === id); if (!m || m.state === 'delivered') return; m.state = 'delivered';
  if (state.activeChatId === chat.id && state.view === 'chat') renderMessages();
}
function renderMessage(chat, m){
  if (m.kind === 'system') return `<div class="system-note">${esc(m.text)}</div>`;
  if (m.kind === 'mem') return `<div class="mem-note">${esc(m.text)}</div>`;
  if (m.kind === 'err') return `<div class="note" role="alert"><span>${esc(m.text)}</span><button type="button" class="err-retry" data-mid="${esc(m.id)}">Try again</button></div>`;
  const idx = chat.messages.indexOf(m);
  const einfo = m.eddyId ? edById(m.eddyId) : (m.eddy || null);
  const isBotReply = chat.type === 'bot' && !m.mine;
  const isEddy = !!einfo && !m.mine;
  const rich = isBotReply || isEddy;
  const shared = chat.type === 'group' || chat.type === 'direct';
  const showSender = !m.mine && ((chat.type === 'group') || (isEddy && shared));
  const withAv = !m.mine && (chat.type === 'eddy' || chat.type === 'group' || isEddy);
  let av = '';
  if (withAv){
    if (isEddy) av = `<span class="m-av">${(m.eddy && !m.eddyId && dlThumbOk(m.eddy.av)) ? dlAv(m.senderName, m.senderName, m.eddy.av, 30) : edAv(einfo, 30)}</span>`;
    else av = `<span class="m-av">${(m.senderThumb = m.senderThumb || dlThumbFor(m)) ? dlAv(m.senderName, m.senderName, m.senderThumb, 30) : `<span class="avatar" style="width:30px;height:30px;font-size:11px;background:${colorFor(m.senderName||'x')}">${esc(initials(m.senderName))}</span>`}</span>`;
  }
  let inner = '';
  if (m.kind === 'text'){
    if (m.streaming) inner = `<div class="md">${m.text ? fmtRich(m.text) : '<span class="dots"><i></i><i></i><i></i></span>'}</div>`;
    else inner = (rich || /```/.test(m.text || '')) ? `<div class="md">${fmtRich(m.text)}</div>` : linkify(esc(m.text)).replace(/\n/g,'<br>');
  }
  else if (m.kind === 'image'){
    if (m.generated) inner = `<img class="gen-img" src="${esc(m.dataUrl)}" alt="${esc(m.name||'generated image')}" loading="lazy"><div class="msg-meta">${esc(m.name||'')}</div>`;
    else inner = `<img class="chat-img" src="${m.dataUrl}" alt="${esc(m.name||'image')}">`;
  }
  else if (m.kind === 'audio') inner = m.dataUrl ? VN.html(m, idx) : '<div class="msg-meta">Voice message no longer stored</div>';
  else if (m.kind === 'act') inner = Act.html(m);
  else if (m.kind === 'poll') inner = dlPollHtml(m);
  else if (m.kind === 'file') inner = `<div class="file-chip"><div class="fbox">${svgFile()}</div><div style="min-width:0"><div class="fname" style="overflow-wrap:anywhere">${esc(m.name)}</div><div class="fsize">${fmtBytes(m.size||0)}</div></div></div>` + (m.dataUrl ? `<div style="margin-top:6px"><a href="${m.dataUrl}" download="${esc(m.name)}" style="color:inherit;font-size:12px;font-weight:800;text-decoration:underline;">Download</a></div>` : '');
  if (m.kind === 'text') inner = emojify(inner);
  if (m.deleted) inner = '<i class="del-msg">' + inner + '</i>'; else if (m.edited && m.kind === 'text') inner += ' <small class="ed-mark">edited</small>';
  const lastEddyReply = rich && chat.messages[chat.messages.length-1] === m && (chat.type === 'bot' || chat.type === 'eddy');
  const actions = m.kind === 'text' && !m.streaming ? `<div class="msg-actions"><span class="msg-time">${fmtTime(m.ts)}</span>${tickHtml(chat, m)}
      ${(rich && m.fbable && (chat.type === 'bot' || chat.type === 'eddy')) ? `<span class="msg-fb"><button type="button" class="fb-btn ${m.fb==='up'?'on':''}" data-v="up" data-i="${idx}" title="Good reply" aria-label="Good reply">${svgThumb(true)}</button><button type="button" class="fb-btn ${m.fb==='down'?'on':''}" data-v="down" data-i="${idx}" title="Bad reply" aria-label="Bad reply">${svgThumb(false)}</button></span>` : ''}
      ${rich ? `<button type="button" class="copy-btn tts-btn" data-i="${idx}" title="Read aloud">${svgSpeaker()}Listen</button>` : ''}
      ${(chat.type === 'direct' || chat.type === 'group') ? `<button type="button" class="copy-btn react-open" data-i="${idx}" title="React">${DL_EMOJI.render('smile', 14)}React</button><button type="button" class="copy-btn reply-open" data-i="${idx}" title="Reply">Reply</button>` : ''}
      <button type="button" class="copy-btn copy-msg" data-i="${idx}" title="Copy whole message">${svgCopy()}Copy</button>
      ${lastEddyReply ? `<button type="button" class="copy-btn regen-btn" title="Regenerate this reply">${svgRefresh()}Retry</button>` : ''}
      </div>` : (m.kind !== 'text' && m.kind !== 'act' && !m.generated ? `<div class="msg-meta">${fmtTime(m.ts)}${(m.kind !== 'act' && (chat.type === 'direct' || chat.type === 'group')) ? ` <button type="button" class="copy-btn react-open" data-i="${idx}" title="React">${DL_EMOJI.render('smile', 14)}</button> <button type="button" class="copy-btn reply-open" data-i="${idx}" title="Reply">Reply</button>` : ''}</div>` : '');
  const src = (m.sources && m.sources.length) ? `<div class="msg-sources">${m.sources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title)}">${esc(s.title)}</a>`).join('')}</div>` : '';
  const sugg = (rich && !m.streaming && m.suggestions && m.suggestions.length && chat.messages[chat.messages.length-1] === m) ? `<div class="pip-suggest">${m.suggestions.map(s => `<button type="button" class="pip-sugg-chip">${esc(s)}</button>`).join('')}</div>` : '';
  const quote = m.reply ? `<div class="quote" ${m.reply.mid ? 'data-rid="' + esc(String(m.reply.mid)) + '"' : ''}><b>${esc(m.reply.name || '')}</b><span>${esc(m.reply.text || '')}</span></div>` : '';
  const who = showSender ? `<div class="msg-sender">${esc(m.senderName||'Someone')}${isEddy ? '<small>Eddy</small>' : ''}</div>` : '';
  return `<div class="msg-row ${m.mine?'mine':'theirs'} ${isEddy?'eddy':''}" data-mid="${esc(m.id||('i'+idx))}" data-sn="${esc(m.mine ? 'me' : (m.senderName || '') + (isEddy ? '~e' : ''))}" data-ts="${m.ts || 0}" style="${isEddy ? edVars(einfo) : ''}">
    ${av}
    <div class="m-body"><div class="bubble ${m.streaming?'streaming':''}">${who}${quote}${inner}${src}${actions}</div>${reactHtml(m, idx)}${sugg}</div></div>`;
}
let ttsOn = null;
function edSpeak(text, btn){
  if (!('speechSynthesis' in window)){ toast('Reading aloud is not supported in this browser'); return; }
  if (ttsOn){ speechSynthesis.cancel(); const was = ttsOn; ttsOn = null; if (was === btn) return; }
  const u = new SpeechSynthesisUtterance(mdPlain(text)); u.lang = navigator.language || 'en-US';
  u.onend = u.onerror = () => { if (ttsOn === btn) ttsOn = null; btn.classList.remove('done'); };
  ttsOn = btn; btn.classList.add('done'); speechSynthesis.speak(u);
}
function edOpenMemory(eddy){
  const draw = () => {
    $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>What ${esc(eddy.name)} remembers</h3>
      <p class="desc">Short notes ${esc(eddy.name)} keeps about you, stored only on this device. It learns them as you chat, or you can add your own.</p>
      <div class="mem-list" id="memList">${(eddy.memory||[]).length ? eddy.memory.map((m,i) => `<div class="mem-item"><span>${esc(m)}</span><button data-d="${i}" title="Forget">×</button></div>`).join('') : '<div class="step-note">Nothing yet.</div>'}</div>
      <div class="mini-in" style="margin-top:14px"><input class="inp" id="memNew" placeholder="Add a note, e.g. I prefer short answers" maxlength="140"><button class="btn primary sm" id="memAdd">Add</button></div>
    </div></div>`;
    bindModalClose();
    $$('#memList [data-d]').forEach(b => b.onclick = () => { eddy.memory.splice(+b.dataset.d, 1); edSave(); draw(); });
    const add = () => { const v = $('#memNew').value.trim(); if (!v) return; eddy.memory = (eddy.memory||[]).concat(v).slice(-30); edSave(); draw(); };
    $('#memAdd').onclick = add; $('#memNew').onkeydown = (e) => { if (e.key === 'Enter') add(); };
  };
  draw();
}

/* =====================================================================
   DRIFTLINE EDDIES  -  part 2: views, create studio, settings, palette, boot
   ===================================================================== */
function saveProfile(){ LS.set('dl.profile', { id:state.profile.id, name:state.profile.name, avatarUrl:(state.profile.avatarUrl && state.profile.avatarUrl.length < 120000) ? state.profile.avatarUrl : '' }); }

function edCssColor(v){
  try{
    const d = document.createElement('div'); d.style.cssText = 'position:fixed;left:-9px;top:0;width:1px;height:1px;background:' + v; document.body.appendChild(d);
    const c = getComputedStyle(d).backgroundColor; d.remove();
    const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d', { willReadFrequently:true });
    x.fillStyle = '#000'; x.fillStyle = c; x.clearRect(0,0,1,1); x.fillRect(0,0,1,1); const p = x.getImageData(0,0,1,1).data;
    return '#' + [p[0],p[1],p[2]].map(n => n.toString(16).padStart(2,'0')).join('');
  }catch(e){ return ''; }
}
function applyTheme(){
  const root = document.documentElement;
  let mode = state.theme.mode;
  if (mode === 'auto') mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  root.setAttribute('data-theme', mode);
  { const cs = mode === 'dark' ? 'dark' : 'only light'; root.style.colorScheme = cs; const sm = document.getElementById('dlScheme'); if (sm) sm.setAttribute('content', cs); }
  const AMAP = { violet:'ocean', purple:'ocean', blue:'ocean', pink:'coral', sunset:'amber', orange:'amber' };
  if (AMAP[state.theme.accent]) state.theme.accent = AMAP[state.theme.accent];
  try{ if (!localStorage.getItem('dl.accent67')){ localStorage.setItem('dl.accent67','1'); state.theme.accent = 'driftline'; } }catch(e){}
  if (state.theme.accent !== 'driftline' && state.theme.accent !== 'slate') state.theme.accent = 'driftline';
  root.setAttribute('data-accent', state.theme.accent);
  root.setAttribute('data-density', Settings.density);
  root.setAttribute('data-decor', Settings.decor ? 'on' : 'off');
  root.setAttribute('data-motion', Settings.motion ? 'on' : 'off');
  root.style.setProperty('--fs', String((Settings.fontScale || 100) / 100));
  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.setAttribute('content', edCssColor('var(--bg)') || (mode === 'dark' ? '#0D1016' : '#F6F8FB'));
  LS.set('dl.theme', state.theme);
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener && window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state.theme.mode === 'auto') applyTheme(); });

/* ---------- navigation ---------- */
function edSyncNav(){
  const key = (state.view === 'chat' || state.view === 'biscly') ? 'chats' : state.view;
  $$('[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === key));
}
let miniCtl = null;
function edStopMini(){ if (miniCtl){ try{ miniCtl.abort(); }catch(e){} miniCtl = null; } }
function showView(v, arg){
  state.view = v; state.viewArg = arg || null;
  const main = $('#chatMain');
  edStopMini();
  if (v === 'chat') renderChatMain();
  else if (v === 'home') edRenderHome(main);
  else if (v === 'create') edRenderCreate(main, arg);
  else if (v === 'settings') edRenderSettings(main, arg);
  else if (v === 'biscly'){ Bis.tab = (arg === 'people') ? 'people' : Bis.tab; renderBiscly(); }
  edSyncNav(); renderChatList();
  document.body.classList.remove('nav-open');
  const sc = main.querySelector('.view'); if (sc) sc.scrollTop = 0;
}
function setActiveChat(chatId){
  state.activeChatId = chatId; state.view = 'chat';
  const c = state.chats.get(chatId); if (c) c.unread = 0; Notif.readChat(chatId);
  renderChatMain(); renderChatList(); edSyncNav();
  document.body.classList.remove('nav-open');
}
function viewHead(title, sub, acts, back){
  return `<div class="view-head">${back ? `<button class="icon-btn" id="vBack" title="Back">${svgBack()}</button>` : '<img class="vh-logo" src="icon-192.png" alt="">'}<div class="grow"><h2>${esc(title)}</h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><div class="acts">${acts||''}</div></div>`;
}

/* ---------- HOME ---------- */
function edRenderHome(main){
  main.classList.add('viewing');
  const hr = new Date().getHours();
  const greet = hr < 5 ? 'Still up' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const mine = EDS.list.slice().sort((a,b) => (b.updated||0) - (a.updated||0));
  const adoptedNames = new Set(EDS.list.map(e => e.name.toLowerCase()));
  const starters = STARTERS.filter(s => !adoptedNames.has(s.name.toLowerCase()));
  const recents = Array.from(state.chats.values()).filter(c => c.messages.length).sort((a,b) => (b.lastActivity||0) - (a.lastActivity||0)).slice(0, 10);
  const totalMsgs = Array.from(state.chats.values()).reduce((n,c) => n + c.messages.filter(m => m.kind !== 'system' && m.kind !== 'mem').length, 0);
  const memN = EDS.list.reduce((n,e) => n + (e.memory||[]).length, 0);
  main.innerHTML = `
    ${viewHead('Eddies', 'Characters you create, chat with and invite into your conversations', `<button class="btn ghost sm" id="hmPal" title="Search">${svgSearch()} Search</button><button class="btn primary sm" id="hmNew">${svgPlus().replace('width="20" height="20"','width="14" height="14"')} New Eddy</button>`)}
    <div class="view" id="homeScroll"><div class="view-inner">
      <section class="hero" id="hero">
        <div class="hero-art"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span><img src="${IMG.icon}" alt=""></div>
        <h1>${esc(greet)}${state.profile.name ? ', ' + esc(state.profile.name) : ''}. Who do you want to talk to?</h1>
        <p>Create AI characters with their own personality, memory and abilities. Chat one to one, or invite them into any Driftline conversation and call them with @.</p>
        <div class="hero-acts"><button class="btn white" id="hrNew">Create an Eddy</button>${mine.length ? `<button class="btn glass" id="hrChat">Chat with ${esc(mine[0].name)}</button>` : `<button class="btn glass" id="hrStart">Meet the starters</button>`}<button class="btn glass" id="hrImport">Import one</button><button class="btn glass" data-install="1">Get the app</button></div>
      </section>
      <div class="home-actions">
        <button id="haChat"><b>New chat</b><span>Connect with a person</span></button>
        <button id="haGroup"><b>New group</b><span>One link, many people</span></button>
        <button id="haEddy"><b>Create an Eddy</b><span>Design an AI character</span></button>
        <button id="haNotify" style="${('Notification' in window && Notification.permission === 'default') ? '' : 'display:none'}"><b>Turn on alerts</b><span>Messages, calls and check-ins</span></button>
      </div>
      <div id="homeFeed"></div>
      <div class="stats">
        <div class="stat"><b>${Mesh.contacts().length}</b><span>Saved contacts</span></div>
        <div class="stat"><b>${mine.length}</b><span>Your Eddies</span></div>
        <div class="stat"><b>${totalMsgs}</b><span>Messages on this device</span></div>
        <div class="stat"><b>${memN}</b><span>Things remembered</span></div>
        <div class="stat"><b><span class="live-dot" data-live="dot"></span><span data-live="ms">measuring…</span></b><span>Stored on this device</span></div>
      </div>
      ${recents.length ? `<div class="sec-title"><h3>Jump back in</h3></div><div class="h-scroll">${recents.map(c => { const e = c.type === 'eddy' ? edById(c.eddyId) : null; return `<div class="recent" data-chat="${esc(c.id)}">${e ? edAv(e, 38) : `<div class="avatar ${c.type==='group'?'group':''}" style="width:38px;height:38px;background:${c.type==='bot'?'var(--accent)':colorFor(c.id)}">${avatarInner(c.name, c.avatarUrl, c.type==='group')}</div>`}<div class="t"><b>${esc(c.name)}</b><span>${esc(chatPreview(c))}</span></div></div>`; }).join('')}</div>` : ''}
      <div class="sec-title"><h3>Your Eddies</h3><span class="count">${mine.length}</span></div>
      ${mine.length ? `<div class="grid">${mine.map(e => edCard(e, false)).join('')}<div class="ed-card add" id="cardAdd"><span class="plus">${svgPlus()}</span><b>New Eddy</b><span style="font-size:12.5px">Design a personality in under a minute</span></div></div>`
        : `<div class="empty-card"><img src="${IMG.logo}" alt="Claupen AI World"><h4>No Eddies yet</h4><p>Pick a starter below to adopt it in one tap, or design your own from scratch.</p><button class="btn primary" id="emNew">Create from scratch</button></div>`}
      ${starters.length ? `<div class="sec-title" id="startersSec"><h3>Starters</h3><span class="count">Adopt one, then make it yours</span></div><div class="grid">${starters.map(s => edCard(s, true)).join('')}</div>` : ''}
      <div class="sec-title"><h3>Bring them everywhere</h3></div>
      <div class="bento">
        <div class="panel" style="margin:0"><h4>Invite into any chat</h4><p class="hint">Open a direct or group chat and tap the sparkle button. Your Eddy posts into the conversation and everyone can talk to it with @name.</p></div>
        <div class="panel" style="margin:0"><h4>Share a character</h4><p class="hint">Every Eddy has a share link. Send it to a friend and they can add a copy in one tap. Nothing goes through a server.</p></div>
        <div class="panel" style="margin:0"><h4>Connect with people</h4><p class="hint">Send your personal link once. After that you reconnect automatically whenever you are both online.</p><button class="btn primary sm" id="hmLink" style="margin-top:10px">Copy my link</button></div>
      </div>
      <div class="home-foot"><img src="${IMG.logo}" alt="Claupen AI World"><span>Driftline Eddies · chats live on your device</span></div>
    </div></div>`;
  $('#hmNew').onclick = $('#hrNew').onclick = () => showView('create');
  $('#haChat').onclick = () => openNewChatModal(); $('#haGroup').onclick = () => openNewGroupModal(); $('#haEddy').onclick = () => showView('create');
  $('#haNotify').onclick = async () => { await edAskNotify(); edRenderHome(main); };
  $('#hmLink').onclick = () => askNameThen(async () => { await copyText(contactLink()); toast('Your link is copied. Send it to one person.'); });
  $('#hmPal').onclick = () => edOpenPalette();
  const em = $('#emNew'); if (em) em.onclick = () => showView('create');
  const ca = $('#cardAdd'); if (ca) ca.onclick = () => showView('create');
  const hc = $('#hrChat'); if (hc) hc.onclick = () => edOpenChat(mine[0].id);
  const hs = $('#hrStart'); if (hs) hs.onclick = () => { const s = $('#startersSec'); if (s) s.scrollIntoView({ behavior:'smooth', block:'start' }); };
  $('#hrImport').onclick = () => edOpenImport();
  $$('.recent', main).forEach(r => r.onclick = () => setActiveChat(r.dataset.chat));
  $$('.ed-card[data-id]', main).forEach(c => {
    c.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]'); const id = c.dataset.id;
      if (c.dataset.starter){ const s = STARTERS.find(x => x.key === id); if (!s) return; const e = starterToEddy(s); EDS.list.push(e); edSave(); toast(e.name + ' adopted'); edOpenChat(e.id); return; }
      if (b && b.dataset.act === 'edit') showView('create', id); else edOpenChat(id);
    });
  });
  const hero = $('#hero'), art = $('.hero-art img', hero);
  if (hero && art && !(Settings.motion === false)){
    let raf = 0;
    hero.addEventListener('pointermove', (ev) => { const r = hero.getBoundingClientRect(); const x = (ev.clientX - r.left) / r.width - .5, y = (ev.clientY - r.top) / r.height - .5; cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { art.style.transform = `translate(${x*22}px,${y*16}px) rotate(${x*8}deg)`; }); });
    hero.addEventListener('pointerleave', () => { art.style.transform = ''; });
  }
  edPaintNet(); edMeasure();
}
function edCard(e, starter){
  const key = starter ? e.key : e.id;
  return `<div class="ed-card" data-id="${esc(key)}" ${starter ? 'data-starter="1"' : ''} style="${edVars(e)}">
    <div class="top">${edAv(e, 56)}<div style="min-width:0;flex:1"><div class="nm">${esc(e.name)}</div><div class="hd">${starter ? 'Starter' : '@' + esc(edHandle(e))}</div></div></div>
    <div class="tg">${esc(e.tagline || 'No tagline yet')}</div>
    <div class="chips">${(e.traits || []).slice(0,3).map(t => `<span class="chip">${esc(t)}</span>`).join('')}${!starter && (e.memory||[]).length ? `<span class="chip on">${e.memory.length} notes</span>` : ''}</div>
    <div class="row-acts">${starter ? `<button class="btn primary" data-act="adopt">Adopt and chat</button>` : `<button class="btn primary" data-act="chat">Chat</button><button class="btn ghost" data-act="edit">Edit</button>`}</div></div>`;
}

/* ---------- share / import ---------- */
async function edShareCode(e){
  const slim = { v:1, e:{ name:e.name, handle:e.handle, tagline:e.tagline, persona:e.persona, greeting:e.greeting, starters:e.starters, traits:e.traits, playful:e.playful, formal:e.formal, length:e.length, creativity:e.creativity, pal:e.pal, shape:e.shape, abilities:e.abilities } };
  return await packCode(slim);
}
async function edShareLink(e){
  const code = await edShareCode(e);
  const base = location.href.split('#')[0];
  return base + '#eddy=' + encodeURIComponent(code);
}
async function edParseShared(text){
  let s = String(text||'').trim(); if (!s) throw new Error('empty');
  const m = s.match(/#eddy=([^\s]+)/); if (m) s = decodeURIComponent(m[1]);
  const o = await unpackCode(s);
  if (!o || !o.e || !o.e.name) throw new Error('bad');
  const b = blankEddy(); const x = o.e;
  ['name','handle','tagline','persona','greeting'].forEach(k => { b[k] = String(x[k] || '').slice(0, k === 'persona' ? 4000 : 300); });
  b.starters = Array.isArray(x.starters) ? x.starters.slice(0,4).map(v => String(v).slice(0,140)) : [];
  b.traits = Array.isArray(x.traits) ? x.traits.slice(0,8).map(v => String(v).slice(0,20)) : [];
  ['playful','formal','length','creativity'].forEach(k => { b[k] = Math.max(0, Math.min(100, +x[k] || 50)); });
  b.pal = (+x.pal || 0) % PAL.length; b.shape = (+x.shape || 0) % BLOBS.length;
  b.abilities = Object.assign({ web:true, image:true, memory:true }, x.abilities || {});
  return b;
}
function edOpenImport(prefill){
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal">
    <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
    <h3>Import an Eddy</h3><p class="desc">Paste a share link or code someone sent you. You will see a preview before anything is added.</p>
    <textarea class="code-area" id="impCode" placeholder="Paste the link or code…">${esc(prefill || '')}</textarea>
    <div id="impPrev"></div>
    <div class="modal-actions"><button class="btn ghost" id="impPrevBtn">Preview</button><button class="btn primary" id="impAdd" disabled>Add to my Eddies</button></div></div></div>`;
  bindModalClose();
  let parsed = null;
  const run = async () => {
    try{
      parsed = await edParseShared($('#impCode').value);
      $('#impPrev').innerHTML = `<div class="modal-row" style="margin-top:14px;${edVars(parsed)}">${edAv(parsed,46)}<div class="tx"><b>${esc(parsed.name)}</b><span>${esc(parsed.tagline||'')}</span></div></div><div class="step-note" style="max-height:110px;overflow:auto">${esc(parsed.persona.slice(0,420))}${parsed.persona.length>420?'…':''}</div>`;
      $('#impAdd').disabled = false;
    }catch(e){ parsed = null; $('#impPrev').innerHTML = '<div class="step-note" style="color:#DC2626">That does not look like a valid Eddy code.</div>'; $('#impAdd').disabled = true; }
  };
  $('#impPrevBtn').onclick = run;
  $('#impAdd').onclick = () => { if (!parsed) return; parsed.handle = edUniqueHandle(parsed.handle || slug(parsed.name), parsed.id); EDS.list.push(parsed); edSave(); closeModal(); toast(parsed.name + ' added'); edOpenChat(parsed.id); };
  if (prefill) run();
}
function edUniqueHandle(h, selfId){
  h = slug(h) || 'eddy'; let n = 1, out = h;
  while (EDS.list.some(e => e.id !== selfId && edHandle(e) === out)) out = h + (++n);
  return out;
}

/* ---------- CREATE / EDIT ---------- */
function edRenderCreate(main, id){
  main.classList.add('viewing');
  const existing = id ? edById(id) : null;
  const D = existing ? JSON.parse(JSON.stringify(existing)) : blankEddy();
  let isNew = !existing, snap = JSON.stringify(D);
  const mini = { msgs:[], busy:false };
  const html = `
    ${viewHead(isNew ? 'New Eddy' : 'Edit ' + existing.name, isNew ? 'Design a character in a few minutes' : 'Changes apply to new messages straight away', `<button class="btn primary sm" id="cvSaveTop">Save</button>`, true)}
    <div class="view"><div class="view-inner">
      <div class="seg-tabs" id="segTabs"><button data-t="form" class="on">Design</button><button data-t="prev">Preview and test</button></div>
      <div class="ed-layout" data-tab="form" id="edLayout">
        <div class="col-form">
          <div class="panel"><h4>Identity</h4><p class="hint">How your Eddy looks and what people call it.</p>
            <div class="av-edit"><div id="cvAv"></div>
              <div style="display:flex;flex-direction:column;gap:8px"><button class="btn ghost sm" id="cvUp">Upload a photo</button><button class="btn ghost sm" id="cvRm">Use the blob</button><input type="file" id="cvFile" accept="image/*" hidden></div></div>
            <label class="fld"><span class="lb">Colour</span><div class="swatches" id="cvPal">${PAL.map((p,i) => `<button type="button" class="sw ${D.pal===i?'on':''}" data-i="${i}" aria-label="Colour ${i+1}" style="background:linear-gradient(135deg,${p[0]},${p[1]})"></button>`).join('')}</div></label>
            <label class="fld"><span class="lb">Shape</span><div class="shape-pick" id="cvShape">${BLOBS.map((b,i) => `<button type="button" data-i="${i}" class="${D.shape===i?'on':''}" aria-label="Shape ${i+1}"><span class="blob-av" style="--ec:${PAL[D.pal][0]};--ec2:${PAL[D.pal][1]};--bs:${b}"></span></button>`).join('')}</div></label>
            <div class="row2"><label class="fld"><span class="lb">Name <em id="cnN">0/24</em></span><input class="inp" id="cvName" maxlength="24" placeholder="e.g. Mochi" value="${esc(D.name)}"></label>
            <label class="fld"><span class="lb">Handle <em>used for @mentions</em></span><input class="inp" id="cvHandle" maxlength="20" placeholder="mochi" value="${esc(D.handle)}"></label></div>
            <label class="fld"><span class="lb">Tagline <em id="cnT">0/70</em></span><input class="inp" id="cvTag" maxlength="70" placeholder="One line that says who they are" value="${esc(D.tagline)}"></label>
          </div>
          <div class="panel"><h4>Personality</h4><p class="hint">Pick traits, set the dials, then describe how they behave. This becomes their instructions.</p>
            <div class="fld"><span class="lb">Traits <em>choose up to 5</em></span><div class="tags" id="cvTraits">${TRAITS.map(t => `<button type="button" class="tag-btn ${D.traits.includes(t)?'on':''}" data-t="${t}">${t}</button>`).join('')}</div></div>
            ${[['playful','Playfulness','Serious','Playful'],['formal','Formality','Casual','Formal'],['length','Reply length','Brief','Detailed'],['creativity','Creativity','Precise','Imaginative']].map(([k,l,a,b]) => `<label class="fld"><span class="lb">${l} <em id="v_${k}">${D[k]}</em></span><input type="range" class="range" min="0" max="100" value="${D[k]}" data-k="${k}"><div class="range-lbls"><span>${a}</span><span>${b}</span></div></label>`).join('')}
            <label class="fld"><span class="lb">Persona <button type="button" class="link-btn" id="cvWrite" style="padding:0">Write it for me</button></span><textarea class="ta" id="cvPersona" rows="6" maxlength="3000" placeholder="You are... Describe their voice, what they care about, how they respond, and what they never do.">${esc(D.persona)}</textarea></label>
            <label class="fld"><span class="lb">First message</span><input class="inp" id="cvGreet" maxlength="240" placeholder="What they say when you open the chat" value="${esc(D.greeting)}"></label>
            <label class="fld"><span class="lb">Conversation starters <em>one per line, up to 4</em></span><textarea class="ta" id="cvStarters" rows="4" placeholder="Ask me about...&#10;Help me plan...">${esc(D.starters.join('\n'))}</textarea></label>
          </div>
          <div class="panel"><h4>Abilities</h4><p class="hint">What this Eddy is allowed to do on its own.</p>
            <label class="switch"><span class="tx"><b>Search the web and read pages</b><span>Looks things up live when a question needs current facts.</span></span><input type="checkbox" data-ab="web" ${D.abilities.web!==false?'checked':''}><span class="tk"></span></label>
            <label class="switch"><span class="tx"><b>Draw pictures</b><span>Creates images when you ask, or with /imagine.</span></span><input type="checkbox" data-ab="image" ${D.abilities.image!==false?'checked':''}><span class="tk"></span></label>
            <label class="switch"><span class="tx"><b>Use memory</b><span>Keeps short notes about you on this device and uses them in replies.</span></span><input type="checkbox" data-ab="memory" ${D.abilities.memory!==false?'checked':''}><span class="tk"></span></label>
            <label class="switch"><span class="tx"><b>Learn automatically</b><span>Every few messages it saves one or two lasting facts. Only in one to one chats.</span></span><input type="checkbox" id="cvLearn" ${D.autoLearn?'checked':''}><span class="tk"></span></label>
            <label class="fld"><span class="lb">Model <em>${Settings.provider==='custom' ? 'custom engine in use' : 'free engine'}</em></span><select class="sel" id="cvModel"></select></label>
          </div>
          <div class="panel" id="memPanel"><h4>Memory</h4><p class="hint">Notes this Eddy keeps about you.</p><div class="mem-list" id="cvMem"></div>
            <div class="mini-in" style="margin-top:10px"><input class="inp" id="cvMemNew" maxlength="140" placeholder="Add a note"><button class="btn ghost sm" id="cvMemAdd" type="button">Add</button></div></div>
          <div class="save-bar"><span class="grow" id="cvDirty">All changes saved</span>
            ${!isNew ? `<button class="btn ghost sm" id="cvShare">Share link</button><button class="btn ghost sm" id="cvDup">Duplicate</button><button class="btn danger sm" id="cvDel">Delete</button>` : ''}
            <button class="btn ghost sm" id="cvSave">Save</button><button class="btn primary sm" id="cvSaveChat">Save and chat</button></div>
        </div>
        <div class="col-prev"><div class="preview-sticky"><div class="panel" id="pvPanel">
          <div class="pv-card"><div id="pvAv"></div><div class="nm" id="pvNm"></div><div class="tg" id="pvTg"></div><div class="chips" id="pvCh" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:6px"></div></div>
          <div class="mini-chat"><div class="lb" style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:800;color:var(--ink-soft);margin-bottom:6px"><span>Test chat <span style="font-weight:700;color:var(--ink-faint)">uses the draft above</span></span><button class="link-btn" id="miniReset" style="padding:0">Reset</button></div>
            <div class="mini-msgs" id="miniMsgs"></div>
            <div class="mini-in"><input class="inp" id="miniIn" placeholder="Say something…" maxlength="400"><button class="btn primary sm" id="miniSend">Send</button></div></div>
        </div></div></div>
      </div>
    </div></div>`;
  main.innerHTML = html;
  const dirtyCheck = () => { const d = JSON.stringify(D) !== snap; $('#cvDirty').textContent = isNew ? 'Not saved yet' : (d ? 'Unsaved changes' : 'All changes saved'); };
  const paintAv = () => { $('#cvAv').innerHTML = edAv(D, 84); $('#pvAv').innerHTML = edAv(D, 104, mini.busy ? 'live' : ''); };
  const paintPv = () => {
    paintAv();
    $('#pvNm').textContent = D.name || 'Unnamed Eddy'; $('#pvTg').textContent = D.tagline || 'Your tagline appears here';
    $('#pvCh').innerHTML = D.traits.map(t => `<span class="chip on">${esc(t)}</span>`).join('');
    $('#pvPanel').style.cssText = edVars(D);
    $('#cnN').textContent = D.name.length + '/24'; $('#cnT').textContent = D.tagline.length + '/70';
    $$('#cvShape .blob-av').forEach(b => { b.style.setProperty('--ec', PAL[D.pal][0]); b.style.setProperty('--ec2', PAL[D.pal][1]); });
    dirtyCheck();
  };
  const fillModel = () => { const s = $('#cvModel'); const names = Net.models.length ? Net.models : ['openai','mistral','llama']; s.innerHTML = '<option value="">Default engine model</option>' + names.map(n => `<option value="${esc(n)}" ${D.model===n?'selected':''}>${esc(n)}</option>`).join(''); };
  const paintMem = () => { $('#cvMem').innerHTML = D.memory.length ? D.memory.map((m,i) => `<div class="mem-item"><span>${esc(m)}</span><button type="button" data-d="${i}" title="Forget">×</button></div>`).join('') : '<div class="step-note">Nothing yet. Notes appear as you chat, or add one.</div>'; $$('#cvMem [data-d]').forEach(b => b.onclick = () => { D.memory.splice(+b.dataset.d,1); paintMem(); dirtyCheck(); }); };
  const miniPaint = () => {
    const box = $('#miniMsgs'); if (!box) return;
    const items = [];
    if (!mini.msgs.length) items.push(D.greeting ? `<div class="mm ai">${esc(D.greeting)}</div>` : `<div class="mm sys">Try a message to hear their voice.</div>`);
    mini.msgs.forEach(m => items.push(`<div class="mm ${m.role==='user'?'me':m.role==='assistant'?'ai':'sys'}">${m.role==='assistant' ? (m.text ? fmtRich(m.text) : '<span class="dots"><i></i><i></i><i></i></span>') : esc(m.text).replace(/\n/g,'<br>')}</div>`));
    box.innerHTML = items.join(''); box.scrollTop = box.scrollHeight;
  };
  fillModel(); paintMem(); paintPv(); miniPaint();
  $('#vBack').onclick = () => { if (JSON.stringify(D) !== snap){ edConfirm({ title:'Leave without saving?', body:'Your changes to this Eddy will be lost.', ok:'Leave', danger:true }).then(ok => { if (ok) showView(existing ? 'chat' : 'home'); }); } else showView(existing && state.activeChatId ? 'home' : 'home'); };
  $$('#segTabs button').forEach(b => b.onclick = () => { $$('#segTabs button').forEach(x => x.classList.toggle('on', x === b)); $('#edLayout').dataset.tab = b.dataset.t; });
  const bind = (sel, fn) => { const el = $(sel); if (!el) return; el.addEventListener('input', () => { fn(el.value); paintPv(); }); };
  bind('#cvName', v => { D.name = v; if (!D.handleTouched) { D.handle = slug(v); $('#cvHandle').value = D.handle; } });
  bind('#cvHandle', v => { D.handle = slug(v); D.handleTouched = true; });
  bind('#cvTag', v => { D.tagline = v; }); bind('#cvPersona', v => { D.persona = v; }); bind('#cvGreet', v => { D.greeting = v; miniPaintSoon(); });
  bind('#cvStarters', v => { D.starters = v.split('\n').map(s => s.trim()).filter(Boolean).slice(0,4); });
  let mpt = null; function miniPaintSoon(){ clearTimeout(mpt); mpt = setTimeout(miniPaint, 300); }
  $('#cvHandle').addEventListener('blur', () => { $('#cvHandle').value = D.handle = slug(D.handle) || slug(D.name); });
  $$('#cvPal .sw').forEach(b => b.onclick = () => { D.pal = +b.dataset.i; $$('#cvPal .sw').forEach(x => x.classList.toggle('on', x === b)); paintPv(); });
  $$('#cvShape button').forEach(b => b.onclick = () => { D.shape = +b.dataset.i; $$('#cvShape button').forEach(x => x.classList.toggle('on', x === b)); paintPv(); });
  $$('#cvTraits .tag-btn').forEach(b => b.onclick = () => { const t = b.dataset.t; const i = D.traits.indexOf(t); if (i > -1) D.traits.splice(i,1); else if (D.traits.length < 5) D.traits.push(t); else { toast('Choose up to 5 traits'); return; } b.classList.toggle('on', D.traits.includes(t)); paintPv(); });
  $$('.range', main).forEach(r => r.addEventListener('input', () => { D[r.dataset.k] = +r.value; $('#v_' + r.dataset.k).textContent = r.value; dirtyCheck(); }));
  $$('input[data-ab]', main).forEach(i => i.addEventListener('change', () => { D.abilities[i.dataset.ab] = i.checked; dirtyCheck(); }));
  $('#cvLearn').addEventListener('change', e => { D.autoLearn = e.target.checked; dirtyCheck(); });
  $('#cvModel').addEventListener('change', e => { D.model = e.target.value; dirtyCheck(); });
  $('#cvUp').onclick = () => $('#cvFile').click();
  $('#cvFile').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try{ D.avatar = await resizeImageFile(f, 240); paintPv(); }catch(err){ toast(err.message); } };
  $('#cvRm').onclick = () => { D.avatar = ''; paintPv(); };
  const memAdd = () => { const v = $('#cvMemNew').value.trim(); if (!v) return; D.memory.push(v.slice(0,140)); $('#cvMemNew').value = ''; paintMem(); dirtyCheck(); };
  $('#cvMemAdd').onclick = memAdd; $('#cvMemNew').onkeydown = (e) => { if (e.key === 'Enter'){ e.preventDefault(); memAdd(); } };
  $('#cvWrite').onclick = async () => {
    if (!D.name.trim()){ toast('Name your Eddy first'); $('#cvName').focus(); return; }
    const btn = $('#cvWrite'); btn.textContent = 'Writing…'; btn.disabled = true;
    try{
      const lv = (v,a,b,c) => v < 34 ? a : v < 67 ? b : c;
      const t = await edLLM({ stream:false, idle:30000, emoji:true, messages:[
        { role:'system', content:'You write system prompts for AI characters. Output only the finished prompt, 110 to 180 words, in second person starting with "You are". Cover voice, what they care about, how they structure replies, and what they avoid. No headings, no bullet lists, no emoji.' },
        { role:'user', content:`Name: ${D.name}\nTagline: ${D.tagline || 'none'}\nTraits: ${D.traits.join(', ') || 'none chosen'}\nTone: ${lv(D.playful,'serious','lightly playful','very playful')}, ${lv(D.formal,'casual','balanced','formal')}, replies ${lv(D.length,'brief','medium length','detailed')}, ${lv(D.creativity,'precise','balanced','imaginative')}.\nNotes from the creator: ${D.persona.trim() || 'none'}` } ] });
      D.persona = t.trim(); $('#cvPersona').value = D.persona; paintPv(); toast('Persona written. Edit anything you like.');
    }catch(err){ toast(edErr(err)); }
    btn.textContent = 'Write it for me'; btn.disabled = false;
  };
  const save = (go) => {
    D.name = D.name.trim();
    if (!D.name){ dlFieldErr('cvName', 'Give your Eddy a name'); toast('Give your Eddy a name'); $('#cvName').focus(); return false; }
    D.handle = edUniqueHandle(D.handle || D.name, D.id); D.tagline = D.tagline.trim(); D.updated = Date.now(); delete D.handleTouched;
    const i = EDS.list.findIndex(e => e.id === D.id);
    const copy = JSON.parse(JSON.stringify(D));
    if (i > -1) EDS.list[i] = copy; else EDS.list.push(copy);
    edSave();
    const c = state.chats.get('e-' + D.id); if (c){ c.name = D.name; edPersistSoon(); }
    isNew = false; snap = JSON.stringify(D); $('#cvHandle').value = D.handle; renderChatList(); dirtyCheck();
    toast(D.name + ' saved'); if (go) edOpenChat(D.id);
    return true;
  };
  $('#cvSave').onclick = () => { save(false); };
  $('#cvSaveTop').onclick = () => { save(false); };
  $('#cvSaveChat').onclick = () => { save(true); };
  const sh = $('#cvShare'); if (sh) sh.onclick = async () => { const link = await edShareLink(D); await copyText(link); toast('Share link copied'); };
  const dp = $('#cvDup'); if (dp) dp.onclick = () => { const c = JSON.parse(JSON.stringify(D)); c.id = 'ed-' + uid().slice(0,8); c.name = (D.name + ' copy').slice(0,24); c.handle = edUniqueHandle(c.handle, c.id); c.created = c.updated = Date.now(); c.memory = []; EDS.list.push(c); edSave(); toast('Duplicated'); showView('create', c.id); };
  const dl = $('#cvDel'); if (dl) dl.onclick = () => edConfirm({ title:'Delete ' + D.name + '?', body:'The character and its chat history will be removed from this device. This cannot be undone.', ok:'Delete', danger:true }).then(ok => { if (!ok) return; edDeleteEddy(D.id); toast('Deleted'); showView('home'); });
  /* live test chat */
  const miniSend = async () => {
    if (mini.busy) return; const inp = $('#miniIn'); const t = inp.value.trim(); if (!t) return;
    if (!D.name.trim()){ toast('Name your Eddy first'); return; }
    inp.value = ''; mini.msgs.push({ role:'user', text:t });
    const ai = { role:'assistant', text:'' }; mini.msgs.push(ai); mini.busy = true; miniPaint(); paintAv(); $('#miniSend').textContent = 'Stop';
    miniCtl = new AbortController();
    try{
      const draftChat = { type:'eddy', messages:[] };
      const hist = []; mini.msgs.slice(0,-1).forEach(m => { if (m.role !== 'user' && m.role !== 'assistant') return; const l = hist[hist.length-1]; if (l && l.role === m.role) l.content += '\n' + m.text; else hist.push({ role:m.role, content:m.text }); });
      await edLLM({ stream:true, controller:miniCtl, model:D.model || undefined, temperature:0.4 + D.creativity/100*0.9, messages:[{ role:'system', content:edSystem(D, draftChat) }].concat(hist), onDelta:(x) => { ai.text = x; const els = $$('#miniMsgs .mm.ai'); const el = els[els.length-1]; if (el){ el.innerHTML = fmtRich(x); $('#miniMsgs').scrollTop = $('#miniMsgs').scrollHeight; } } });
    }catch(err){ if (!(err && err.name === 'AbortError')){ mini.msgs.pop(); mini.msgs.push({ role:'sys', text:edErr(err) }); } else if (!ai.text) mini.msgs.pop(); }
    mini.busy = false; miniCtl = null; if ($('#miniSend')){ $('#miniSend').textContent = 'Send'; miniPaint(); paintAv(); }
  };
  $('#miniSend').onclick = () => { if (mini.busy){ edStopMini(); return; } miniSend(); };
  $('#miniIn').onkeydown = (e) => { if (e.key === 'Enter'){ e.preventDefault(); if (!mini.busy) miniSend(); } };
  $('#miniReset').onclick = () => { edStopMini(); mini.msgs = []; mini.busy = false; miniPaint(); };
  edPing().then(fillModel);
  if (isNew) setTimeout(() => { if (window.matchMedia('(min-width:861px)').matches) $('#cvName').focus(); }, 60);
}
function edDeleteEddy(id){
  EDS.list = EDS.list.filter(e => e.id !== id); edSave();
  const c = state.chats.get('e-' + id); if (c){ edStop(c); state.chats.delete(c.id); if (state.activeChatId === c.id) state.activeChatId = null; }
  state.chats.forEach(ch => { if (ch.eddies) ch.eddies = ch.eddies.filter(x => x !== id); });
  edPersistChats(); renderChatList();
}

/* ---------- SETTINGS ---------- */
async function edDevice(){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let store = 'n/a', quota = '';
  try{ if (navigator.storage && navigator.storage.estimate){ const e = await navigator.storage.estimate(); store = (e.usage/1048576).toFixed(2) + ' MB used'; quota = ' of ' + Math.round(e.quota/1048576) + ' MB'; } }catch(x){}
  let persisted = 'unknown'; try{ if (navigator.storage && navigator.storage.persisted) persisted = (await navigator.storage.persisted()) ? 'protected' : 'normal'; }catch(x){}
  const conn = navigator.connection || {};
  return [
    ['Connection', navigator.onLine ? 'Online' + (conn.effectiveType ? ' · ' + conn.effectiveType : '') : 'Offline'],
    ['Language', navigator.language || 'unknown'], ['Time zone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'],
    ['Screen', innerWidth + ' x ' + innerHeight + ' @ ' + (window.devicePixelRatio || 1) + 'x'],
    ['Storage', store + quota], ['Storage mode', persisted],
    ['Voice dictation', SR ? 'Supported' : 'Not in this browser'], ['Read aloud', 'speechSynthesis' in window ? 'Supported' : 'Not in this browser'],
    ['Notifications', 'Notification' in window ? Notification.permission : 'Not supported'], ['Microphone', navigator.mediaDevices ? 'Available to request' : 'Not available'],
    ['Installed as app', (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) ? 'Yes' : 'No'],
    ['Saved here', EDS.list.length + ' Eddies, settings and profile. Messages are never saved.']
  ];
}
function edRenderSettings(main, section){
  main.classList.add('viewing');
  const T = state.theme, S = Settings;
  const accents = [['driftline','#F26A0F'],['slate','#3A4A63']];
  const sw = (id, label, desc, on) => `<label class="switch"><span class="tx"><b>${label}</b><span>${desc}</span></span><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span class="tk"></span></label>`;
  const memberKeys = Object.keys(localStorage).filter(k => k.indexOf('dl.') === 0);
  main.innerHTML = `
    ${viewHead('Settings', 'Everything here is stored on this device only')}
    <div class="view" id="setScroll"><div class="view-inner">
      <div class="set-nav" id="setNav">${[['profile','Profile'],['appearance','Appearance'],['engine','AI engine'],['alerts','Sound and alerts'],['biscly','Biscly and Pip'],['privacy','Contacts'],['data','Your data'],['keys','Shortcuts'],['about','About']].map(([k,l]) => `<button data-s="${k}">${l}</button>`).join('')}</div>
      <section class="panel set-sec" id="s-profile"><h4>Profile</h4><p class="hint">Shown to people you chat with. No account needed.</p>
        <div class="av-edit"><button class="avatar" id="stAv" style="width:64px;height:64px;font-size:22px;background:${colorFor(state.profile.id)}">${avatarInner(state.profile.name || '?', state.profile.avatarUrl, false)}</button>
          <label class="fld" style="flex:1;min-width:180px;margin:0"><span class="lb">Display name</span><input class="inp" id="stName" maxlength="24" placeholder="Your name" value="${esc(state.profile.name)}"></label></div>
        <div class="step-note">Tap the circle to change your photo.</div></section>
      <section class="panel set-sec" id="s-appearance"><h4>Appearance</h4><p class="hint">Changes apply instantly.</p>
        <div class="fld"><span class="lb">Mode</span><div class="mode-row" style="margin:0">${['light','dark','auto'].map(m => `<button class="mode-btn ${T.mode===m?'active':''}" data-mode="${m}">${m==='auto'?'Match device':m[0].toUpperCase()+m.slice(1)}</button>`).join('')}</div></div>
        <div class="fld"><span class="lb">Accent colour</span><div class="swatches" id="stAcc">${accents.map(([k,h]) => `<button class="sw ${T.accent===k?'on':''}" data-a="${k}" aria-label="${k}" style="background:${h}"></button>`).join('')}</div></div>
        <div class="fld"><span class="lb">Message density</span><div class="mode-row" style="margin:0"><button class="mode-btn ${S.density==='cozy'?'active':''}" data-d="cozy">Cozy</button><button class="mode-btn ${S.density==='compact'?'active':''}" data-d="compact">Compact</button></div></div>
        <label class="fld"><span class="lb">Text size <em id="fsV">${S.fontScale}%</em></span><input type="range" class="range" id="stFs" min="85" max="125" step="5" value="${S.fontScale}"></label>
        ${sw('stDecor','Decorations','Floating icon and soft shapes in the background.',S.decor)}
        ${sw('stMotion','Animations','Turn off for calmer, motion-free screens.',S.motion)}</section>
      <section class="panel set-sec" id="s-engine"><h4>AI engine</h4><p class="hint">Eddies think by sending the conversation to an AI service. The free engine needs no key. You can instead use any OpenAI-compatible service with your own key.</p>
        
        <div class="fld"><span class="lb">Engine</span><div class="mode-row" style="margin:0"><button class="mode-btn ${S.provider==='free'?'active':''}" data-p="free">Free engine</button><button class="mode-btn ${S.provider==='custom'?'active':''}" data-p="custom">My own key</button></div></div>
        <div id="engFree" style="${S.provider==='free'?'':'display:none'}"><label class="fld"><span class="lb">Model <em><span data-live="models">-</span> available</em></span><select class="sel" id="setModelSel"></select></label>
          <div class="step-note">The free engine is text.pollinations.ai. Your messages go there to be answered. Do not share secrets with any AI.</div></div>
        <div id="engCustom" style="${S.provider==='custom'?'':'display:none'}">
          <label class="fld"><span class="lb">Chat completions URL</span><input class="inp" id="stUrl" value="${esc(S.customUrl)}" placeholder="https://api.openai.com/v1/chat/completions"></label>
          <div class="row2"><label class="fld"><span class="lb">Model name</span><input class="inp" id="stCModel" value="${esc(S.customModel)}"></label><label class="fld"><span class="lb">API key</span><input class="inp" id="stKey" type="password" autocomplete="off" value="${esc(S.customKey)}" placeholder="sk-…"></label></div>
          <div class="step-note">The key stays in this browser and is only sent to the URL above.</div></div>
        <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap"><button class="btn ghost sm" id="engTest">Test connection</button><button class="btn ghost sm" id="engPing">Refresh models</button></div>
        ${sw('stEmoji','Allow emoji in replies','Off by default for a cleaner look.',S.emoji)}
        ${sw('stSuggest','Follow-up suggestions','After each reply, offer three short things you could say next.',S.suggest)}
        ${sw('stEnter','Enter sends','Off lets Enter make a new line. Shift+Enter always does.',S.enterSend)}</section>
      <section class="panel set-sec" id="s-alerts"><h4>Sound and alerts</h4><p class="hint">Quiet by default.</p>
        ${sw('stSound','Message sounds','A soft tone when you send and when an Eddy answers.',S.sound)}
        ${sw('stNotify','Alerts','Show a notification for new messages, calls and group joins while Driftline is in the background.',S.notify)}
        ${sw('stCheckin','Eddy check-ins','Let your Eddies message you now and then. Quiet from 22:00 to 07:00.',S.checkin)}
        <label class="fld"><span class="lb">Check in every</span><select class="sel" id="stCiHrs">${[3,6,12,24,48].map(h => `<option value="${h}" ${+S.checkinHours===h?'selected':''}>${h} hours</option>`).join('')}</select></label>
        <div style="margin-top:8px"><button class="btn ghost sm" id="stTone">Play test tone</button></div></section>
      <section class="panel set-sec" id="s-biscly"><h4>Biscly, Pip and history</h4><p class="hint">Biscly is the public community everyone can join. Pip is your assistant.</p>
        ${sw('stBisOn','Show Biscly','Join the public community and see who is online.',S.bisOn !== false)}
        ${sw('stBisHide','Appear offline in Biscly','You can still read and post, but you will not show in the online list.',!!S.bisHide)}
        ${sw('stNMsg','Message notifications','New messages from contacts and groups.',S.nMsg !== false)}
        ${sw('stNCall','Call notifications','Missed calls and group calls starting.',S.nCall !== false)}
        ${sw('stNFriend','Connection notifications','When someone connects with you.',S.nFriend !== false)}
        ${sw('stNBis','Biscly notifications','Friend requests and replies in Biscly.',S.nBis !== false)}
        ${sw('stKeep','Keep chat history on this device','Messages stay after you close the app.',S.keepHistory !== false)}
        <label class="fld"><span class="lb">Pip speaking speed <em id="prV">${(+S.pipRate || 1).toFixed(1)}x</em></span><input type="range" class="range" id="stPipRate" min="0.7" max="1.4" step="0.1" value="${+S.pipRate || 1}"></label>
        <div class="fld"><span class="lb">Services</span><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost" id="stHealth" type="button">Run service check</button><button class="btn ghost" id="stNew" type="button">What's new</button></div></div>
        <label class="fld"><span class="lb">Pip language</span><select class="sel" id="stPipLang">${PIP_LANGS.map(l => `<option value="${l[0]}" ${(S.pipLang || '') === l[0] ? 'selected' : ''}>${l[1]}</option>`).join('')}</select></label>
        <label class="fld"><span class="lb">Pip voice</span><select class="sel" id="stPipVoice"><option value="">Automatic</option></select></label>
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost sm" id="stWipeHist" type="button">Clear saved history</button></div></section>
      <section class="panel set-sec" id="s-privacy"><h4>Contacts and connection</h4><p class="hint">Connection: <b id="stNet">${esc(({online:'Online',connecting:'Connecting',offline:'Offline',taken:'Open in another window'})[state.net] || 'Connecting')}</b>. ${Mesh.contacts().length} saved ${Mesh.contacts().length === 1 ? 'contact' : 'contacts'}.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0"><button class="btn ghost sm" id="stReconnect" type="button">Reconnect now</button><button class="btn ghost sm" id="stCopyLink" type="button">Copy my link</button></div>
        <div class="field-label">Blocked</div>
        ${Mesh.list('dl.blocked').length ? Mesh.list('dl.blocked').map(id => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--border)"><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:13px">${esc((state.peers.get(id) || {}).name || id)}</span><button class="btn ghost sm" data-unblock="${esc(id)}" type="button">Unblock</button></div>`).join('') : '<p class="hint" style="margin:0">Nobody is blocked. Deleted contacts can still message you; blocked ones cannot.</p>'}
      </section>
      <section class="panel set-sec" id="s-data"><h4>Your data</h4><p class="hint">${EDS.list.length} Eddies, ${memberKeys.length} stored items on this device.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn ghost sm" id="dtExp">Export everything</button><button class="btn ghost sm" id="dtImp">Import a backup</button><input type="file" id="dtFile" accept="application/json" hidden><button class="btn ghost sm" id="dtChats">Clear Eddy chats</button><button class="btn danger sm" id="dtReset">Reset Driftline</button></div>
        <div class="step-note">Backups include your Eddies and their notes. Messages are never stored. They never include your API key.</div></section>
      <section class="panel set-sec" id="s-device"><h4>This device</h4><p class="hint">Read live from your browser right now. Eddies use these to decide what they can offer you.</p><div id="devRows"></div></section>
      <section class="panel set-sec" id="s-keys"><h4>Shortcuts</h4><div style="margin-top:6px">${[['Open search and commands','Ctrl K'],['New Eddy','Alt N'],['Eddies home','Alt H'],['Settings','Alt ,'],['Newline in a message','Shift Enter'],['Call an Eddy in a chat','@name'],['Eddy commands','/']].map(([a,b]) => `<div class="kbd-row"><span>${a}</span><kbd>${b}</kbd></div>`).join('')}</div></section>
      <section class="panel set-sec" id="s-about"><h4>About</h4><div class="about-box"><img src="${IMG.logo}" alt="Claupen AI World"><div style="flex:1;min-width:220px"><p class="hint" style="margin:0 0 8px">Driftline connects browsers directly. Eddies add characters you own: they are stored here, shared by link, and only ever talk to the AI engine you choose above.</p><p style="margin:0 0 10px"><button class="btn primary sm" data-install="1">Get the app</button></p><p class="hint" style="margin:0">Version ${APP_VERSION} <button class="link-btn" id="stUpd" type="button">Check for updates</button></p></div></div></section>
    </div></div>`;
  const scroll = $('#setScroll');
  const go = (k) => { const el = $('#s-' + k); if (el) el.scrollIntoView({ behavior:'smooth', block:'start' }); $$('#setNav button').forEach(b => b.classList.toggle('on', b.dataset.s === k)); };
  $$('#setNav button').forEach(b => b.onclick = () => go(b.dataset.s));
  if (section) setTimeout(() => go(section), 60);
  scroll.addEventListener('scroll', () => { let cur = 'profile'; ['profile','appearance','engine','alerts','data','device','keys','about'].forEach(k => { const el = $('#s-' + k); if (el && el.getBoundingClientRect().top < 190) cur = k; }); $$('#setNav button').forEach(b => b.classList.toggle('on', b.dataset.s === cur)); }, { passive:true });
  edDevice().then(rows => { const el = $('#devRows'); if (el) el.innerHTML = rows.map(r => `<div class="kbd-row"><span>${esc(r[0])}</span><kbd>${esc(r[1])}</kbd></div>`).join(''); });
  $('#stAv').onclick = openProfileAvatarModal;
  $('#stName').addEventListener('input', e => { state.profile.name = e.target.value.trim(); $('#nameInput').value = state.profile.name; renderRailAvatar(); clearTimeout(window.__nmT); window.__nmT = setTimeout(() => { try{ Bis.presence(); Pair.publish(true); }catch(x){} }, 1200); });
  $$('.mode-btn[data-mode]', main).forEach(b => b.onclick = () => { state.theme.mode = b.dataset.mode; applyTheme(); $$('.mode-btn[data-mode]', main).forEach(x => x.classList.toggle('active', x === b)); });
  $$('#stAcc .sw').forEach(b => b.onclick = () => { state.theme.accent = b.dataset.a; applyTheme(); $$('#stAcc .sw').forEach(x => x.classList.toggle('on', x === b)); });
  $$('.mode-btn[data-d]', main).forEach(b => b.onclick = () => { Settings.density = b.dataset.d; saveSettings(); applyTheme(); $$('.mode-btn[data-d]', main).forEach(x => x.classList.toggle('active', x === b)); });
  $('#stFs').addEventListener('input', e => { Settings.fontScale = +e.target.value; $('#fsV').textContent = e.target.value + '%'; saveSettings(); applyTheme(); });
  const tog = (id, key, after) => $('#' + id).addEventListener('change', e => { Settings[key] = e.target.checked; saveSettings(); if (after) after(e.target.checked); });
  tog('stDecor','decor',applyTheme);
  tog('stBisOn','bisOn',(v) => { try{ if (v) Bis.presence(); renderBiscRow(); }catch(e){} }); tog('stBisHide','bisHide',() => { try{ Bis.presence(); }catch(e){} });
  tog('stNMsg','nMsg'); tog('stNCall','nCall'); tog('stNFriend','nFriend'); tog('stNBis','nBis');
  tog('stKeep','keepHistory',(v) => { if (v) History.save(); else History.wipe(); });
  $('#stPipRate').addEventListener('input', e => { Settings.pipRate = +e.target.value; $('#prV').textContent = (+e.target.value).toFixed(1) + 'x'; saveSettings(); });
  (() => { const sel = $('#stPipVoice'); const fill = () => { try{ const vs = speechSynthesis.getVoices(); sel.innerHTML = '<option value="">Automatic</option>' + vs.map(v => '<option value="' + esc(v.name) + '"' + (Settings.pipVoice === v.name ? ' selected' : '') + '>' + esc(v.name) + ' (' + esc(v.lang) + ')</option>').join(''); }catch(e){} }; fill(); try{ speechSynthesis.onvoiceschanged = fill; }catch(e){} sel.addEventListener('change', e => { Settings.pipVoice = e.target.value; saveSettings(); }); })();
  $('#stHealth').onclick = dlHealth; $('#stNew').onclick = dlWhatsNew;
  $('#stPipLang').addEventListener('change', e => { Settings.pipLang = e.target.value; saveSettings(); toast('Pip language saved'); });
  $('#stWipeHist').onclick = async () => { await History.wipe(); toast('Saved history cleared'); }; tog('stMotion','motion',applyTheme); tog('stEmoji','emoji'); tog('stSuggest','suggest'); tog('stEnter','enterSend'); tog('stSound','sound');
  $('#stNotify').addEventListener('change', async (e) => {
    if (e.target.checked){ const ok = await edAskNotify(); if (!ok){ e.target.checked = false; return; } }
    Settings.notify = e.target.checked; saveSettings(); edSyncSW();
  });
  $('#stCheckin').addEventListener('change', async (e) => {
    if (e.target.checked && Settings.notify !== true){ const ok = await edAskNotify(); if (!ok) toast('Check-ins will still appear inside the app'); }
    Settings.checkin = e.target.checked; saveSettings(); edSyncSW(); toast(e.target.checked ? 'Your Eddies will check in now and then' : 'Check-ins are off');
  });
  $('#stCiHrs').addEventListener('change', (e) => { Settings.checkinHours = +e.target.value; saveSettings(); edSyncSW(); });
  $('#stReconnect').onclick = () => { Sig.retry = 0; Sig.start(); try{ window.__dlClaim(); window.__dlKick(); }catch(e){} Mesh.tick(); toast('Reconnecting'); };
  $('#stCopyLink').onclick = () => askNameThen(async () => { await copyText(contactLink()); toast('Your link is copied'); });
  $$('[data-unblock]').forEach(b => b.onclick = () => { Mesh.unblock(b.dataset.unblock); toast('Unblocked'); edRenderSettings($('#chatMain'), 'privacy'); });
  const su = $('#stUpd'); if (su) su.onclick = () => checkForUpdate(true);
  $('#stTone').onclick = () => { const was = Settings.sound; Settings.sound = true; edBeep('recv'); Settings.sound = was; };
  edFillModelSelect($('#setModelSel'), Settings.model);
  $('#setModelSel').addEventListener('change', e => { Settings.model = e.target.value; saveSettings(); });
  $$('.mode-btn[data-p]', main).forEach(b => b.onclick = () => { Settings.provider = b.dataset.p; saveSettings(); $$('.mode-btn[data-p]', main).forEach(x => x.classList.toggle('active', x === b)); $('#engFree').style.display = Settings.provider === 'free' ? '' : 'none'; $('#engCustom').style.display = Settings.provider === 'custom' ? '' : 'none'; });
  [['stUrl','customUrl'],['stCModel','customModel'],['stKey','customKey']].forEach(([id,k]) => $('#' + id).addEventListener('input', e => { Settings[k] = e.target.value.trim(); saveSettings(); }));
  const pill = (cls, tx) => { if (cls !== 'wait') toast(tx); };
  const paintPill = () => {};
  $('#engPing').onclick = async () => { pill('wait','Checking…'); await edPing(true); toast(Net.models.length ? Net.models.length + ' models found' : 'Could not refresh the list right now'); edFillModelSelect($('#setModelSel'), Settings.model); };
  $('#engTest').onclick = async () => {
    pill('wait', 'Sending a test message…'); const t0 = performance.now();
    try{ const r = await edLLM({ stream:false, idle:25000, messages:[{ role:'user', content:'Reply with exactly the word: ready' }] }); pill('', 'Reply received in ' + Math.round(performance.now() - t0) + ' ms: ' + r.slice(0,30)); }
    catch(err){ pill('bad', edErr(err)); }
  };
  edPing().then(() => { if ($('#engPill')) paintPill(); });
  $('#dtExp').onclick = () => {
    edPersistChats();
    const s = Object.assign({}, Settings); delete s.customKey;
    edDownload('driftline-backup.json', JSON.stringify({ app:'driftline-eddies', v:1, exported:new Date().toISOString(), eddies:EDS.list, chats:LS.get('dl.eddychats', {}), settings:s, theme:state.theme }, null, 2), 'application/json');
  };
  $('#dtImp').onclick = () => $('#dtFile').click();
  $('#dtFile').onchange = (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try{
        const o = JSON.parse(r.result); if (!o || o.app !== 'driftline-eddies') throw new Error('x');
        let n = 0; (o.eddies || []).forEach(e => { if (!e || !e.name) return; if (edById(e.id)) e.id = 'ed-' + uid().slice(0,8); e.handle = edUniqueHandle(e.handle || e.name, e.id); EDS.list.push(e); n++; });
        edSave();
        const prev = LS.get('dl.eddychats', {}); Object.values(o.chats || {}).forEach(c => { if (c && edById(c.eddyId) && !prev[c.id]) prev[c.id] = c; }); LS.set('dl.eddychats', prev);
        edLoadChats(); renderChatList(); toast('Imported ' + n + ' Eddies'); edRenderSettings(main, 'data');
      }catch(err){ toast('That file is not a Driftline backup'); }
    };
    r.readAsText(f);
  };
  $('#dtChats').onclick = () => edConfirm({ title:'Clear all Eddy chats?', body:'Messages are removed from this device. Your Eddies and their notes stay.', ok:'Clear chats', danger:true }).then(ok => {
    if (!ok) return;
    Array.from(state.chats.values()).filter(c => c.type === 'eddy').forEach(c => { edStop(c); const e = edById(c.eddyId); c.messages = e && e.greeting ? [{ id:uid(), kind:'text', text:e.greeting, ts:Date.now(), mine:false, senderName:e.name, eddyId:e.id, greeting:true }] : []; });
    edPersistChats(); renderChatList(); toast('Eddy chats cleared');
  });
  $('#dtReset').onclick = () => edConfirm({ title:'Reset Driftline?', body:'This deletes every Eddy, chat, setting and note stored in this browser, then reloads. Export a backup first if you want to keep them.', ok:'Delete everything', danger:true }).then(ok => {
    if (!ok) return; Object.keys(localStorage).filter(k => k.indexOf('dl.') === 0).forEach(k => LS.del(k)); location.reload();
  });
}

/* ---------- COMMAND PALETTE ---------- */
function edOpenPalette(){
  const pal = $('#palette'); pal.classList.add('open');
  const input = $('#palIn'); input.value = ''; let sel = 0, items = [];
  const gather = (q) => {
    const L = [];
    const acts = [
      ['Create a new Eddy','Design a character','create', svgPlus(), () => showView('create')],
      ['Eddies home','Your characters and starters','home', svgHome(), () => showView('home')],
      ['Settings','Appearance, engine, data','settings', svgGear(), () => showView('settings')],
      ['Start a new chat','Connect with someone directly','chat', svgChatI(), () => openNewChatModal()],
      ['Create a group','Host a group chat','group', svgUserPlus(), () => openNewGroupModal()],
      ['Import an Eddy','From a share link or code','import', svgDown(), () => edOpenImport()],
      ['Open Crayon','Free music, radio, videos and games','band', svgSpark(), () => { const b = document.querySelector('.band-open'); if (b) b.click(); }],
      ['Search the web','Open the search page','web', svgSearch(), () => { const b = $('#searchOpenBtn'); if (b) b.click(); }],
      ['Toggle light and dark','Switch appearance now','theme', svgGear(), () => { state.theme.mode = (document.documentElement.getAttribute('data-theme') === 'dark') ? 'light' : 'dark'; applyTheme(); }]
    ];
    EDS.list.forEach(e => L.push({ g:'Eddies', t:e.name, s:'@' + edHandle(e) + (e.tagline ? ' · ' + e.tagline : ''), icon:edAv(e,32), run:() => edOpenChat(e.id), k:(e.name + ' ' + edHandle(e) + ' ' + (e.tagline||'')).toLowerCase() }));
    Array.from(state.chats.values()).filter(c => c.type !== 'eddy').forEach(c => L.push({ g:'Chats', t:c.name, s:chatPreview(c), icon:`<span class="ic2">${svgChatI().replace('width="20" height="20"','width="16" height="16"')}</span>`, run:() => setActiveChat(c.id), k:(c.name + ' ' + chatPreview(c)).toLowerCase() }));
    STARTERS.filter(s => !EDS.list.some(e => e.name.toLowerCase() === s.name.toLowerCase())).forEach(s => L.push({ g:'Starters', t:'Adopt ' + s.name, s:s.tagline, icon:edAv(s,32), run:() => { const e = starterToEddy(s); EDS.list.push(e); edSave(); toast(e.name + ' adopted'); edOpenChat(e.id); }, k:(s.name + ' ' + s.tagline).toLowerCase() }));
    acts.forEach(a => L.push({ g:'Actions', t:a[0], s:a[1], icon:`<span class="ic2">${a[3].replace(/width="\d+" height="\d+"/,'width="16" height="16"')}</span>`, run:a[4], k:(a[0] + ' ' + a[1] + ' ' + a[2]).toLowerCase() }));
    const ql = q.toLowerCase().trim();
    if (!ql) return L.filter(x => x.g !== 'Starters' || EDS.list.length < 3).slice(0, 18);
    const score = (x) => { const i = x.k.indexOf(ql); if (i === 0) return 3; if (i > 0) return 2; const parts = ql.split(/\s+/); return parts.every(p => x.k.indexOf(p) > -1) ? 1 : 0; };
    return L.map(x => [score(x), x]).filter(a => a[0] > 0).sort((a,b) => b[0] - a[0]).map(a => a[1]).slice(0, 24);
  };
  const paint = () => {
    const list = $('#palList'); items = gather(input.value);
    if (!items.length){ list.innerHTML = '<div class="pal-empty">Nothing matches. Try another word.</div>'; return; }
    let last = '', html = '';
    items.forEach((it, i) => { if (it.g !== last){ html += `<div class="pal-grp">${it.g}</div>`; last = it.g; } html += `<div class="pal-it ${i===sel?'sel':''}" data-i="${i}">${it.icon.indexOf('ic2') > -1 ? it.icon : `<span style="flex:none;display:flex">${it.icon}</span>`}<div class="tx"><b>${esc(it.t)}</b><span>${esc(it.s||'')}</span></div>${i===sel?'<kbd>Enter</kbd>':''}</div>`; });
    list.innerHTML = html;
    $$('.pal-it', list).forEach(el => { el.onclick = () => choose(+el.dataset.i); el.onmousemove = () => { if (sel !== +el.dataset.i){ sel = +el.dataset.i; $$('.pal-it', list).forEach(x => x.classList.toggle('sel', +x.dataset.i === sel)); } }; });
    const s = $('.pal-it.sel', list); if (s) s.scrollIntoView({ block:'nearest' });
  };
  const choose = (i) => { const it = items[i]; if (!it) return; edClosePalette(); setTimeout(it.run, 20); };
  input.oninput = () => { sel = 0; paint(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown'){ e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); paint(); }
    else if (e.key === 'ArrowUp'){ e.preventDefault(); sel = Math.max(0, sel - 1); paint(); }
    else if (e.key === 'Enter'){ e.preventDefault(); choose(sel); }
  };
  paint(); setTimeout(() => input.focus(), 30);
}
function edClosePalette(){ const p = $('#palette'); if (p) p.classList.remove('open'); }

/* ---------- document-level wiring ---------- */
function edActiveChat(){ return state.view === 'chat' ? state.chats.get(state.activeChatId) : null; }
document.addEventListener('click', (e) => {
  const t = e.target; let b;
  if ((b = t.closest('.ed-chip[data-send]'))){ const c = edActiveChat(); if (c && c.type === 'eddy') edSend(c, b.dataset.send); return; }
  if ((b = t.closest('.tts-btn'))){ const c = edActiveChat(); const m = c && c.messages[+b.dataset.i]; if (m) edSpeak(m.text, b); return; }
  if ((b = t.closest('.err-retry'))){ const c = edActiveChat(); if (!c) return; const m = c.messages.find(x => x.id === b.dataset.mid); const ed = m && edById(m.eddyId); c.messages = c.messages.filter(x => x.kind !== 'err'); renderMessages(); if (ed) edEnqueue(c, ed, {}); return; }
  if ((b = t.closest('.get-app, [data-install]'))){ edOpenInstall(); return; }
  if ((b = t.closest('.rail-logo'))){ showView('home'); return; }
  if ((b = t.closest('[data-nav]'))){
    const k = b.dataset.nav;
    if (k === 'chats') { if (state.activeChatId && state.chats.has(state.activeChatId)) showView('chat'); else { state.activeChatId = null; showView('chat'); } }
    else if (k === 'search') edOpenPalette(); else showView(k);
    return;
  }
  if (t.id === 'palette') edClosePalette();
});
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k'){ e.preventDefault(); const p = $('#palette'); p.classList.contains('open') ? edClosePalette() : edOpenPalette(); return; }
  if (e.key === 'Escape'){ if ($('#palette').classList.contains('open')){ edClosePalette(); return; } if ($('#modalRoot').innerHTML.trim()) closeModal(); return; }
  if (e.altKey && !mod){
    if (e.key.toLowerCase() === 'n'){ e.preventDefault(); showView('create'); }
    else if (e.key.toLowerCase() === 'h'){ e.preventDefault(); showView('home'); }
    else if (e.key === ','){ e.preventDefault(); showView('settings'); }
  }
});
window.addEventListener('storage', (e) => {
  if (e.key === 'dl.eddies'){ edLoad(); renderChatList(); if (state.view === 'home') edRenderHome($('#chatMain')); }
  else if (e.key === 'dl.settings'){ Settings = Object.assign({}, SETTINGS_DEFAULT, LS.get('dl.settings', {})); applyTheme(); }
  else if (e.key === 'dl.theme'){ Object.assign(state.theme, LS.get('dl.theme', {})); applyTheme(); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && (state.view === 'home' || state.view === 'settings')) edPing(); });

/* ============================================================
   2.1: sheets, long-press menus, pin/mute, delete/block, reply, hand-off
   ============================================================ */
const Meta = { all(){ return NETLS.get('dl.meta', {}); }, get(id){ return this.all()[id] || {}; }, set(id, patch){ const a = this.all(); a[id] = Object.assign(a[id] || {}, patch); NETLS.set('dl.meta', a); }, drop(id){ const a = this.all(); delete a[id]; NETLS.set('dl.meta', a); } };
const svgPin = () => '<svg viewBox="0 0 24 24" fill="none"><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 14v7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const svgMore = () => '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="5" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="19" r="1.8" fill="currentColor"/></svg>';
function closeSheet(){ $$('.sheet-scrim,.sheet').forEach(e => e.remove()); }
function openSheet(title, items){
  closeSheet();
  const sc = document.createElement('div'); sc.className = 'sheet-scrim'; const sh = document.createElement('div'); sh.className = 'sheet'; sh.setAttribute('role', 'dialog');
  sh.innerHTML = `<div class="grab"></div>${title ? `<h4>${esc(title)}</h4>` : ''}` + items.map((it, i) => `<button type="button" class="row ${it.danger ? 'danger' : ''}" data-i="${i}">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`).join('');
  document.body.appendChild(sc); document.body.appendChild(sh);
  sc.onclick = closeSheet;
  $$('.row', sh).forEach(b => b.onclick = () => { const it = items[+b.dataset.i]; closeSheet(); if (it.fn) it.fn(); });
}
function confirmSheet(title, sub, label, fn){ openSheet(title, [{ label, sub, danger:true, fn }, { label:'Cancel' }]); }
function deleteChat(chat, block){
  if (chat.type === 'direct'){
    const id = chat.peerId; if (block){ Mesh.block(id); const r = state.peers.get(id); if (r) dropLink(r); } else Mesh.removeContact(id);
    const r2 = state.peers.get(id); if (r2) r2.chatId = null;
  } else if (chat.type === 'group'){
    if (chat.isHost) chat.memberIds.forEach(pid => sendToPeer(pid, { type:'group-closed', groupId: chat.id }));
    else sendToPeer(chat.hostPeerId, { type:'group-leave', groupId: chat.id });
  } else return;
  state.chats.delete(chat.id); Meta.drop(chat.id); Mesh.saveGroups();
  if (state.activeChatId === chat.id){ state.activeChatId = null; showView('chat'); } else renderChatList();
  toast(block ? 'Blocked and removed' : chat.type === 'group' ? 'Group removed' : 'Contact deleted');
}
function openChatSheet(chat){
  const meta = Meta.get(chat.id), name = chat.name;
  const items = [
    { label: meta.pinned ? 'Unpin' : 'Pin to top', fn: () => { Meta.set(chat.id, { pinned: !meta.pinned }); renderChatList(); } },
    { label: meta.muted ? 'Unmute alerts' : 'Mute alerts', sub: meta.muted ? '' : 'No notifications from this chat', fn: () => { Meta.set(chat.id, { muted: !meta.muted }); toast(meta.muted ? 'Unmuted' : 'Muted'); } }
  ];
  if (chat.type === 'direct'){
    try{ dlChatItems(chat, items); }catch(e){}
    items.push({ label:'Rename', fn: () => openRenameModal(chat.id) });
    items.push({ label:'Clear messages', fn: () => { chat.messages = []; renderMessages(); renderChatList(); } });
    items.push({ label:'Delete contact', sub:'Removes this chat from your phone. If they message you later, it still arrives.', danger:true, fn: () => confirmSheet('Delete ' + name + '?', 'You can reconnect later with their link.', 'Delete contact', () => deleteChat(chat, false)) });
    items.push({ label:'Block', sub:'Deletes the contact and ignores everything they send.', danger:true, fn: () => confirmSheet('Block ' + name + '?', 'You can unblock in Settings, Contacts.', 'Block', () => deleteChat(chat, true)) });
  } else if (chat.type === 'group'){
    try{ dlChatItems(chat, items); }catch(e){}
    items.push({ label:'Group settings', sub:'Rules, picture, background and more', fn: () => openGroupSettings(chat) });
    items.push({ label:'Group link', fn: () => openInviteToGroupModal(chat.id) });
    items.push({ label:'Rename', fn: () => openRenameModal(chat.id) });
    items.push({ label: chat.isHost ? 'Delete group' : 'Leave group', danger:true, fn: () => confirmSheet((chat.isHost ? 'Delete ' : 'Leave ') + name + '?', chat.isHost ? 'Everyone is told the group is closed.' : 'You can rejoin with the group link.', chat.isHost ? 'Delete group' : 'Leave group', () => deleteChat(chat, false)) });
  }
  openSheet(name, items);
}
function showReplyBar(chat){
  const old = $('.reply-bar'); if (old) old.remove(); if (!chat.replyTo) return;
  const c = $('.composer'); if (!c) return;
  const b = document.createElement('div'); b.className = 'reply-bar';
  b.innerHTML = `<div class="tx"><b>Replying to ${esc(chat.replyTo.name)}</b><span>${esc(chat.replyTo.text)}</span></div><button class="icon-btn" type="button" aria-label="Cancel reply">${svgClose()}</button>`;
  c.insertBefore(b, c.firstChild); b.querySelector('button').onclick = () => { chat.replyTo = null; b.remove(); };
}
function openMsgSheet(row){
  const chat = state.chats.get(state.activeChatId); if (!chat) return;
  const mid = row.dataset.mid; const m = chat.messages.find((x, i) => String(x.id || ('i' + i)) === mid); if (!m) return;
  const items = [];
  if (m.kind === 'text' && m.text) items.push({ label:'Copy', fn: async () => { await copyText(m.text); toast('Copied'); } });
  if ((chat.type === 'direct' || chat.type === 'group') && m.kind === 'text' && m.text) items.push({ label:'Reply', fn: () => { chat.replyTo = { name: m.mine ? 'You' : (m.senderName || chat.name), text: m.text.slice(0, 90), mid: m.id }; showReplyBar(chat); const ci = $('#composerInput'); if (ci) ci.focus(); } });
  if (chat.type !== 'bot') items.push({ label:'Delete for me', sub:'Only removes it on this phone.', danger:true, fn: () => { chat.messages = chat.messages.filter(x => x !== m); renderMessages(); renderChatList(); } });
  try{ dlMsgItems(chat, m, items); }catch(e){}
  if (items.length) openSheet('Message', items);
}
/* long press = native-style menus, never the browser's text selection */
(function(){
  let t = null, sx = 0, sy = 0, fired = 0;
  const act = (target) => {
    if (target.closest('input,textarea,select,.link-box,.allow-select,.sheet')) return false;
    const r = target.closest('.msg-row[data-mid]'); if (r && !r.closest('.pip-welcome')){ if (Date.now() - fired < 600) return true; fired = Date.now(); openMsgSheet(r); return true; }
    const c = target.closest('.chat-row[data-chat]'); if (c){ const ch = state.chats.get(c.dataset.chat); if (ch){ if (Date.now() - fired < 600) return true; fired = Date.now(); openChatSheet(ch); return true; } }
    return false;
  };
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('input,textarea,.link-box,.allow-select')) return; e.preventDefault(); act(e.target); });
  document.addEventListener('touchstart', (e) => { if (e.touches.length !== 1) return; sx = e.touches[0].clientX; sy = e.touches[0].clientY; const tg = e.target; clearTimeout(t); t = setTimeout(() => { if (act(tg) && navigator.vibrate) try{ navigator.vibrate(12); }catch(x){} }, 480); }, { passive:true });
  const stop = () => clearTimeout(t);
  document.addEventListener('touchend', stop, { passive:true }); document.addEventListener('touchcancel', stop, { passive:true });
  document.addEventListener('touchmove', (e) => { const p = e.touches[0]; if (Math.abs(p.clientX - sx) > 10 || Math.abs(p.clientY - sy) > 10) stop(); }, { passive:true });
})();
/* links opened in a browser tab hand over to the running app */
const tabId = Math.random().toString(36).slice(2);
let linkBC = null; try{ linkBC = new BroadcastChannel('dl-app'); }catch(e){}
if (linkBC) linkBC.onmessage = (e) => {
  const d = e.data || {}; if (d.t !== 'link' || !state.chats) return;
  linkBC.postMessage({ t:'ack', to:d.from }); try{ window.__dlClaim(); }catch(x){} location.hash = d.h;
  edNotify('Driftline', 'Opening your new connection', { tag:'handoff', force:true });
};
function handOff(h){
  return new Promise(res => {
    if (!linkBC) return res(false);
    let done = false; const prev = linkBC.onmessage;
    const l = (e) => { const d = e.data || {}; if (d.t === 'ack' && d.to === tabId){ done = true; clearTimeout(to); res(true); showHandoff(); } };
    linkBC.addEventListener('message', l); linkBC.postMessage({ t:'link', h, from:tabId });
    const to = setTimeout(() => { linkBC.removeEventListener('message', l); if (!done) res(false); }, 900);
  });
}
function showHandoff(){
  history.replaceState(null, '', location.pathname); try{ window.__dlRelease && window.__dlRelease(); }catch(x){} const d = document.createElement('div'); d.className = 'handoff';
  d.innerHTML = `<img src="icon-192.png" alt=""><h2 style="margin:0;font-family:var(--font-display)">Opened in your Driftline app</h2><p style="margin:0;color:var(--ink-soft);max-width:300px">Your connection is being set up there. Close this tab or switch to your other Driftline tab.</p>`;
  document.body.appendChild(d); setTimeout(() => { try{ window.close(); }catch(e){} }, 1200);
}

let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
window.addEventListener('appinstalled', () => { installEvt = null; });
/* ============================================================
   2.0: version, updates, install sheet, alerts, check-ins
   ============================================================ */
const APP_VERSION = window.DL_BUILD || '7.3.0';
const IDB = {
  open(){ return new Promise((res, rej) => { const r = indexedDB.open('dl-sw', 1); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async get(k){ try{ const d = await this.open(); return await new Promise(res => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); }catch(e){ return undefined; } },
  async set(k, v){ try{ const d = await this.open(); return await new Promise(res => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(true); t.onerror = () => res(false); }); }catch(e){ return false; } }
};
async function edSyncSW(){
  const S = Settings;
  await IDB.set('cfg', { notify:!!S.notify, checkin:!!S.checkin, hours:+S.checkinHours || 12, provider:S.provider, model:S.model, customUrl:S.customUrl, customModel:S.customModel, emoji:!!S.emoji, userName:state.profile.name || '',
    eddies: EDS.list.filter(e => (e.abilities || {}).checkin !== false).map(e => ({ id:e.id, name:e.name, persona:(e.persona||'').slice(0,900), tagline:e.tagline||'', traits:e.traits||[] })), base: baseUrl() });
}
async function edPullPending(){
  const q = await IDB.get('pending'); if (!q || !q.length) return;
  await IDB.set('pending', []);
  q.forEach(m => { const e = edById(m.eddyId); if (!e) return; const chat = edChatFor(e, true); chat.messages.push({ id:uid(), kind:'text', text:m.text, ts:m.ts, mine:false, senderName:e.name, eddyId:e.id, checkin:true }); chat.lastActivity = m.ts; chat.unread = (chat.unread||0) + 1; });
  renderChatList(); if (state.activeChatId && state.view === 'chat') renderMessages();
}
let lastUserAct = Date.now();
['pointerdown','keydown'].forEach(ev => window.addEventListener(ev, () => { lastUserAct = Date.now(); }, { passive:true }));
async function edCheckinTick(){
  if (!Settings.checkin || !navigator.onLine || !EDS.list.length) return;
  const h = new Date().getHours(); if (h >= 22 || h < 7) return;
  if (Date.now() - lastUserAct < 10 * 60000 && !document.hidden) return;
  const last = LS.get('dl.lastCheckin', {}); const gap = (+Settings.checkinHours || 12) * 3600000; const now = Date.now();
  const pool = EDS.list.filter(e => (e.abilities || {}).checkin !== false);
  pool.forEach(e => { if (!last[e.id]) last[e.id] = now; });
  const due = pool.filter(e => now - last[e.id] >= gap).sort((a, b) => last[a.id] - last[b.id])[0];
  LS.set('dl.lastCheckin', last); if (!due) return;
  last[due.id] = now; LS.set('dl.lastCheckin', last);
  try{
    const chat = edChatFor(due, true);
    const txt = await edLLM({ messages:[{ role:'system', content: edSystem(due, chat, 'Write one short, natural message (one or two sentences) checking in on the user, in your own voice. Do not mention that you were prompted. Do not use SEARCH, READ or IMAGE commands.') }, { role:'user', content:'(No message from the user. Say hello on your own.)' }], idle:25000 });
    if (!txt || /^(SEARCH|READ|IMAGE|REMIND|OPEN):/i.test(txt)) return;
    chat.messages.push({ id:uid(), kind:'text', text:txt, ts:Date.now(), mine:false, senderName:due.name, eddyId:due.id, checkin:true });
    chat.lastActivity = Date.now(); chat.unread = (chat.unread||0) + 1; renderChatList(); if (state.activeChatId === chat.id && state.view === 'chat') renderMessages();
    edBeep('recv'); edNotify(due.name, txt, { tag:'ci-' + due.id, chat:chat.id });
  }catch(e){}
}
/* updates */
let swReg = null, updateShown = false;
function showUpdateBanner(v){
  if (updateShown) return; updateShown = true;
  const b = document.createElement('div'); b.className = 'dl-banner'; b.id = 'updBanner';
  b.innerHTML = `<img src="icon-192.png" alt=""><div class="tx"><b>Update available</b>Driftline ${esc(v || '')} is ready. It takes a moment.</div><button class="btn primary sm" id="updGo">Update</button><button class="icon-btn" id="updX" aria-label="Later">${svgClose()}</button>`;
  document.body.appendChild(b);
  $('#updX').onclick = () => { b.remove(); updateShown = false; };
  $('#updGo').onclick = () => applyUpdate();
  edNotify('Driftline update available', 'Open Driftline to install version ' + (v || 'new') + '.', { tag:'dl-update', force:true });
}
async function applyUpdate(){
  try{ LS.set('dl.updTry', { at: Date.now() }); }catch(e){}
  try{ if (swReg){ await swReg.update(); if (swReg.waiting) swReg.waiting.postMessage('skip'); } }catch(e){}
  try{ const ks = await caches.keys(); await Promise.all(ks.filter(k => k.indexOf('driftline-') === 0 && k !== 'driftline-fonts' && k !== 'driftline-libs').map(k => caches.delete(k))); }catch(e){}
  try{ const u = new URL(location.href); u.searchParams.set('_u', String(Date.now())); setTimeout(() => location.replace(u.toString()), 250); }catch(e){ setTimeout(() => location.reload(), 250); }
}
function updateBusy(){
  try{
    if (Call.s || GCall.s || document.getElementById('callScreen') || document.body.classList.contains('in-call')) return true;
    if (typeof DlWatch !== 'undefined' && DlWatch.s) return true;
    const a = document.activeElement; if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.value) return true;
  }catch(e){}
  return false;
}
function updateOrAsk(v){
  const t = LS.get('dl.updTry', null);
  const recent = t && Date.now() - t.at < 30 * 60000;
  if (!recent && !updateBusy() && (document.hidden || Date.now() - lastUserAct > 15000)){ applyUpdate(); return; }
  showUpdateBanner(v);
}
async function checkForUpdate(manual){
  try{
    try{ if (swReg) swReg.update(); }catch(e){}
    const r = await fetch('version.json?t=' + Date.now(), { cache:'no-store' }); if (!r.ok) throw 0;
    const j = await r.json();
    const newer = String(j.version).split('.').map(Number); const mine = APP_VERSION.split('.').map(Number);
    const isNew = newer[0] > mine[0] || (newer[0] === mine[0] && (newer[1] > mine[1] || (newer[1] === mine[1] && newer[2] > mine[2])));
    if (isNew){ if (manual) showUpdateBanner(j.version); else updateOrAsk(j.version); } else if (manual) toast('You have the latest version (' + APP_VERSION + ')');
    return isNew;
  }catch(e){ if (manual) toast('Could not check for updates right now'); return false; }
}
/* install sheet, store style */
function edOpenInstall(){ return openInstallSheet(); }
function edOpenInstallOld(){
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal">
    <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
    <div class="store-head"><img src="icon-192.png" alt=""><div><b>Driftline</b><span>Claupen AI World</span><br><span>Chat, AI characters, calls and music</span></div></div>
    <div class="store-facts"><div><b>Free</b>No ads</div><div><b>Offline</b>Opens instantly</div><div><b>Private</b>Messages stay on devices</div></div>
    <div class="shots" id="shots"><img src="shot-1.png" alt="Chats"><img src="shot-2.png" alt="Eddies"><img src="shot-3.png" alt="Settings"></div>
    ${standalone ? `<p class="desc">You are running the installed app. Updates arrive automatically and you get an alert when a new version is ready.</p><button class="btn ghost" id="inChk" style="width:100%;justify-content:center">Check for updates</button>`
    : (installEvt ? `<button class="btn primary" id="inNow" style="width:100%;justify-content:center">Install</button><p class="step-note">Installs like a normal app with its own icon, no browser bars. If you added Driftline to your home screen before, remove that old shortcut first so the notice "Tap to copy the URL" stops appearing.</p>`
    : `<div class="field-label">${ios ? 'Add it in Safari' : 'Install from Chrome'}</div><ol class="step-list">${ios ? '<li>Tap <b>Share</b>.</li><li>Choose <b>Add to Home Screen</b>.</li>' : '<li>Open the Chrome menu (three dots).</li><li>Choose <b>Install app</b> (not "Add to Home screen" shortcut).</li><li>Remove any older Driftline shortcut from your home screen.</li>'}</ol>`)}
  </div></div>`;
  bindModalClose();
  const n = $('#inNow'); if (n) n.onclick = async () => { installEvt.prompt(); try{ await installEvt.userChoice; }catch(e){} installEvt = null; closeModal(); };
  const c = $('#inChk'); if (c) c.onclick = () => checkForUpdate(true);
  $$('#shots img').forEach(i => { i.onerror = () => i.remove(); });
}
async function edStartServices(){
  if (!('serviceWorker' in navigator) || !/^https:|^http:\/\/localhost/.test(location.href)) return;
  try{
    const hadCtl = !!navigator.serviceWorker.controller; swReg = await navigator.serviceWorker.register('sw.js', { updateViaCache:'none' }); navigator.serviceWorker.addEventListener('controllerchange', () => { if (!hadCtl || window.__ctlReloaded || updateBusy()) return; window.__ctlReloaded = true; location.reload(); }); 
    swReg.addEventListener('updatefound', () => { const w = swReg.installing; if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(); }); });
    navigator.serviceWorker.addEventListener('message', (e) => { const d = e.data || {}; if (d.type === 'open-chat' && d.chat && state.chats.has(d.chat)) setActiveChat(d.chat); if (d.type === 'pending') edPullPending(); });
    if (swReg.periodicSync){ try{ const st = await navigator.permissions.query({ name:'periodic-background-sync' }); if (st.state === 'granted'){ await swReg.periodicSync.register('dl-tick', { minInterval: 6 * 3600 * 1000 }); } }catch(e){} }
  }catch(e){}
  edSyncSW(); edPullPending(); checkForUpdate();
  setInterval(() => { checkForUpdate(); edSyncSW(); }, 20 * 60000);
  setInterval(edCheckinTick, 60000); setTimeout(edCheckinTick, 8000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden){ edPullPending(); checkForUpdate(); } });
}

function edBoot(){
  try{ const u0 = new URL(location.href); if (u0.searchParams.has('_u')){ u0.searchParams.delete('_u'); history.replaceState(null, '', u0.pathname + u0.search + u0.hash); } }catch(e){}
  edStartServices();
  if (location.hash === '#new') setTimeout(() => showView('create'), 2700);
  if (location.hash === '#new-chat') setTimeout(() => { history.replaceState(null, '', location.pathname); openNewChatModal(); }, 2800);
  $$('[data-img]').forEach(i => { i.src = IMG[i.dataset.img]; });
  const th = LS.get('dl.theme', null); if (th) Object.assign(state.theme, th);
  const pr = LS.get('dl.profile', null);
  if (pr){ if (pr.id) state.profile.id = pr.id; state.profile.name = pr.name || ''; state.profile.avatarUrl = pr.avatarUrl || ''; $('#nameInput').value = state.profile.name; }
  saveProfile();
  edLoad(); applyTheme(); renderRailAvatar(); ensurePipChat(); edLoadChats(); renderChatList();
  showView('home');
  const sp = $('#splash');
  if (sp){
    const msg = $('#spMsg'); const steps = [[0,'Starting Driftline'],[350,'Almost ready']];
    steps.forEach(([t,x]) => setTimeout(() => { if (msg) msg.textContent = x; }, t));
    let closed = false; const close = () => { if (closed) return; closed = true; sp.classList.add('gone'); setTimeout(() => sp.remove(), 700); };
    setTimeout(close, 900); sp.addEventListener('click', close);
  }
  try{ if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); }catch(e){}
  edPing();
  setInterval(() => { if (!document.hidden && (state.view === 'home' || state.view === 'settings')) edPing(true); }, 45000);
  const h = location.hash.match(/#eddy=([^&\s]+)/);
  if (h){ try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){} setTimeout(() => edOpenImport(decodeURIComponent(h[1])), 900); }
}

/* ============================================================
   BOOT
   ============================================================ */
$('#nameInput').addEventListener('input', (e) => {
  state.profile.name = e.target.value.trim();
  renderRailAvatar();
});
$('#navTheme').addEventListener('click', () => showView('settings','appearance'));
$('#navHelp').addEventListener('click', openFaqModal);
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});
$('#navInstall').addEventListener('click', () => openInstallSheet());
window.addEventListener('appinstalled', () => { $('#navInstall').style.display = 'none'; toast('Installed. Find it on your home screen'); });
$('#avatarBtn').addEventListener('click', openProfileAvatarModal);
$('#mobileMenuBtn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#navScrim').addEventListener('click', () => document.body.classList.remove('nav-open'));
$('#sidebarCloseBtn').addEventListener('click', () => document.body.classList.remove('nav-open'));
$('#btnNewChat').addEventListener('click', openNewChatModal);
$('#btnNewGroup').addEventListener('click', openNewGroupModal);

/* =====================================================================
   DRIFTLINE 3.0 : core services
   Hub (store-and-forward relay), sealed inbox, pairing code, friend requests,
   Biscly community, history store, notification centre.
   ===================================================================== */
const enc3 = new TextEncoder(), dec3 = new TextDecoder();
const toB64 = (buf) => bytesToBase64(new Uint8Array(buf));
const HAS_CRYPTO = !!(window.crypto && crypto.subtle && crypto.getRandomValues);
const rndHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n))).map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256hex(s){ const h = await crypto.subtle.digest('SHA-256', enc3.encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join(''); }
async function aesKey(secret){ const h = await crypto.subtle.digest('SHA-256', enc3.encode('dl3key|' + secret)); return crypto.subtle.importKey('raw', h, 'AES-GCM', false, ['encrypt', 'decrypt']); }
async function seal(secret, str){ const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, await aesKey(secret), enc3.encode(str)); return toB64(iv) + '.' + toB64(ct); }
async function unseal(secret, s){ const p = String(s).split('.'); if (p.length !== 2) throw new Error('bad'); const pt = await crypto.subtle.decrypt({ name:'AES-GCM', iv:base64ToBytes(p[0]) }, await aesKey(secret), base64ToBytes(p[1])); return dec3.decode(pt); }

/* ---- my sealed-inbox key, and the keys of the people I know ---- */
const IK = {
  mine(){ let k = LS.get('dl.ik', ''); if (!/^[a-f0-9]{32}$/.test(k)){ k = rndHex(16); LS.set('dl.ik', k); } return k; },
  of(id){ return (LS.get('dl.iks', {}) || {})[id] || ''; },
  set(id, k){ if (!id || !/^[a-f0-9]{32}$/.test(String(k || ''))) return; const m = LS.get('dl.iks', {}) || {}; if (m[id] === k) return; m[id] = k; LS.set('dl.iks', m); },
  topic: (k) => sha256hex('inbox|' + k).then(h => 'dl3i' + h.slice(0, 28))
};
let myInboxTopic = '';

/* ---- Hub: public pub/sub relay used for store-and-forward, Biscly and pairing codes ---- */
const Hub = {
  base: String(NETLS.get('dl.hub', '') || 'https://ntfy.sh').replace(/\/+$/, ''),
  chans:{}, st:'idle',
  chan(name, topics, sinceFn, onMsg){ this.chans[name] = { name, topics, sinceFn, onMsg, es:null, retry:0, timer:null, last:0, seen:new Set(), fails:0 }; },
  start(name){ const c = this.chans[name]; if (c) this.open(c); },
  stop(name){ const c = this.chans[name]; if (!c) return; clearTimeout(c.timer); if (c.es){ try{ c.es.close(); }catch(e){} c.es = null; } },
  set(s){ if (this.st === s) return; this.st = s; window.__hubSt = s; try{ netStatus(state.net || 'connecting'); }catch(e){} try{ Bis.paint(); }catch(e){} },
  open(c){
    if (c.es) return; clearTimeout(c.timer);
    if (typeof EventSource === 'undefined') return;
    const url = this.base + '/' + c.topics.join(',') + '/sse?since=' + c.sinceFn(c);
    let es; try{ es = new EventSource(url); }catch(e){ return this.again(c); }
    c.es = es;
    es.onopen = () => { c.retry = 0; c.fails = 0; this.set('online'); };
    es.onmessage = (ev) => this.ev(c, ev.data);
    es.onerror = () => { try{ es.close(); }catch(e){} if (c.es === es) c.es = null; c.fails++; this.set('offline'); this.again(c); };
  },
  again(c){
    clearTimeout(c.timer); const d = Math.min(30000, 1500 * Math.pow(1.7, c.retry++));
    c.timer = setTimeout(async () => { if (c.fails >= 3) await this.pollOnce(c); this.open(c); }, d);
  },
  async pollOnce(c){
    try{ const r = await fetch(this.base + '/' + c.topics.join(',') + '/json?poll=1&since=' + c.sinceFn(c), { cache:'no-store' }); if (!r.ok) return; const t = await r.text(); t.split('\n').forEach(l => { if (l.trim()) this.ev(c, l); }); this.set('online'); }catch(e){}
  },
  ev(c, data){
    let j; try{ j = JSON.parse(data); }catch(e){ return; }
    if (!j || j.event !== 'message' || !j.id || c.seen.has(j.id)) return;
    c.seen.add(j.id); if (c.seen.size > 800){ const it = c.seen.values(); for (let i = 0; i < 200; i++) c.seen.delete(it.next().value); }
    if (j.time && j.time > c.last){ c.last = j.time; if (c.name === 'inbox') NETLS.set('dl.hubLast', c.last); }
    try{ c.onMsg(String(j.message || ''), j); }catch(e){ console.warn('hub', e); }
  },
  async pub(topic, str){
    if (!topic || str.length > 3900) return false;
    for (let i = 0; i < 3; i++){
      try{ const r = await fetch(this.base + '/' + topic, { method:'POST', body:str, headers:{ 'Content-Type':'text/plain;charset=utf-8' } }); if (r.ok) return true; if (r.status >= 400 && r.status < 500 && r.status !== 429) return false; }catch(e){}
      await new Promise(res => setTimeout(res, i === 0 ? 700 : 2200));
    }
    return false;
  },
  async latest(topic, window_){
    try{ const r = await fetch(this.base + '/' + topic + '/json?poll=1&since=' + (window_ || '12h'), { cache:'no-store' }); if (!r.ok) return null; const t = (await r.text()).split('\n').filter(Boolean); for (let i = t.length - 1; i >= 0; i--){ try{ const j = JSON.parse(t[i]); if (j.event === 'message') return j.message; }catch(e){} } }catch(e){}
    return null;
  }
};
const hubReady = () => HAS_CRYPTO && Hub.st === 'online';
const canHub = (id) => HAS_CRYPTO && !!IK.of(id);
/* send a string to a known contact's sealed inbox */
async function hubSend(peerId, str){
  try{ if (false){ const o9 = JSON.parse(str); if (o9.senderThumb){ delete o9.senderThumb; str = JSON.stringify(o9); } } }catch(e){}
  const k = IK.of(peerId); if (!k || !HAS_CRYPTO) return false;
  const inner = JSON.stringify({ f:myPeerId(), n:state.profile.name || 'Someone', k:IK.mine(), d:str });
  let sealed; try{ sealed = await seal(k, inner); }catch(e){ return false; }
  return Hub.pub(await IK.topic(k), sealed);
}
async function onInbox(msg){
  let o = null; for (const kk of [IK.mine()].concat(dlOldKeys())){ try{ o = JSON.parse(await unseal(kk, msg)); break; }catch(e){} } if (!o) return;
  if (!o || typeof o.f !== 'string' || !/^dl-[\w-]+$/.test(o.f) || typeof o.d !== 'string') return;
  if (o.f === myPeerId() || Mesh.isBlocked(o.f)) return;
  if (o.k) IK.set(o.f, o.k);
  const rec = getRec(o.f, o.n || 'Contact');
  if (o.d.indexOf('"sigpart":1') > 0){ try{ const s = JSON.parse(o.d); window.__sigParts = window.__sigParts || {}; const g = window.__sigParts[s.id] = window.__sigParts[s.id] || { n:s.n, p:[], t:Date.now() }; g.p[s.i] = s.d; if (g.p.filter(x => x != null).length === g.n){ delete window.__sigParts[s.id]; const whole = g.p.join(''); Object.keys(window.__sigParts).forEach(k => { if (Date.now() - window.__sigParts[k].t > 60000) delete window.__sigParts[k]; }); if (s.raw){ handleIncoming(o.f, whole); return; } const b = JSON.parse(whole); (b.batch || []).forEach(x => { if (x && x.type) Mesh.onSignal({ type:x.type, src:o.f, payload:x.payload }); }); } }catch(e){} return; }
  if (o.d.indexOf('"sig":1') > 0){ try{ const s = JSON.parse(o.d); if (Array.isArray(s.batch)) s.batch.slice(0, 60).forEach(x => { if (x && x.type) Mesh.onSignal({ type:x.type, src:o.f, payload:x.payload }); }); else Mesh.onSignal({ type:s.type, src:o.f, payload:s.payload }); }catch(e){} return; }
  handleIncoming(o.f, o.d);
}
/* WebRTC signalling over the Hub when the signalling server is down */
function sigViaHub(type, dst, payload){ if (!canHub(dst) || Hub.st !== 'online') return false; hubSend(dst, JSON.stringify({ sig:1, type, payload })); return true; }

/* ---- pairing code: a short code anyone can type to connect ---- */
const CODE_ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const Pair = {
  code(){ let c = LS.get('dl.code', ''); if (!/^[A-Z2-9]{8}$/.test(c)) c = this.fresh(); return c; },
  fresh(){ const b = crypto.getRandomValues(new Uint8Array(8)); const c = Array.from(b).map(x => CODE_ALPHA[x % CODE_ALPHA.length]).join(''); LS.set('dl.code', c); LS.set('dl.codeAt', 0); return c; },
  pretty: (c) => c.slice(0, 4) + '-' + c.slice(4),
  norm: (s) => String(s || '').toUpperCase().replace(/[^A-Z2-9]/g, ''),
  async topic(c){ return 'dl3c' + (await sha256hex('code|' + c)).slice(0, 20); },
  async publish(force){
    if (!HAS_CRYPTO || !state.profile.name) return false;
    if (!force && Date.now() - (LS.get('dl.codeAt', 0) || 0) < 3 * 3600000) return true;
    const c = this.code(); const body = await seal(c, JSON.stringify({ id:myPeerId(), n:state.profile.name, k:IK.mine() }));
    const ok = await Hub.pub(await this.topic(c), body); if (ok) LS.set('dl.codeAt', Date.now()); return ok;
  },
  async lookup(raw){
    const c = this.norm(raw); if (c.length !== 8) return { err:'A code has 8 letters and numbers, like K7QM-4XD2.' };
    const m = await Hub.latest(await this.topic(c), '12h'); if (!m) return { err:'No one is sharing that code right now. Check it, or ask them to open Driftline once and try again.' };
    try{ const o = JSON.parse(await unseal(c, m)); if (!o.id || !/^dl-[\w-]+$/.test(o.id)) throw 0; return { ok:o }; }catch(e){ return { err:'That code did not work.' }; }
  }
};

/* ---- friend / invite handshake ---- */
function acceptContact(id, name, ik, quiet){
  if (!id || id === myPeerId()) return null;
  if (ik) IK.set(id, ik);
  const chat = addContactFromLink(id, name || 'Contact'); if (!chat) return null;
  if (!quiet) toast((name || 'Contact') + ' is now in your chats');
  return chat;
}
const expecting = new Map();
async function sendHandshake(id, type, theirIk){
  const m = { type, name:state.profile.name || 'Someone', ik:IK.mine(), pid:myPeerId() };
  if (theirIk && HAS_CRYPTO) m.proof = (await sha256hex('proof|' + theirIk)).slice(0, 16);
  expecting.set(id, Date.now()); sendToPeer(id, m);
}
let hubOwner = !(navigator.locks && navigator.locks.request);
function ownerReady(){ hubOwner = true; if (Hub.chans.inbox) Hub.start('inbox'); Bis.presence(); }
async function connectByCode(raw){
  const r = await Pair.lookup(raw); if (r.err) return r;
  const o = r.ok; const chat = acceptContact(o.id, o.n, o.k, true); if (!chat) return { err:'That is your own code.' };
  sendHandshake(o.id, 'friend-accept', o.k); Mesh.dial(o.id);
  return { chat };
}

/* ---- history store (IndexedDB) ---- */
const Store = {
  db:null,
  open(){ return new Promise(res => { try{ const r = indexedDB.open('dl3', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { this.db = r.result; res(true); }; r.onerror = () => res(false); }catch(e){ res(false); } }); },
  get(k){ return new Promise(res => { if (!this.db) return res(undefined); try{ const q = this.db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }catch(e){ res(undefined); } }); },
  set(k, v){ return new Promise(res => { if (!this.db) return res(false); try{ const t = this.db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(true); t.onerror = () => res(false); }catch(e){ res(false); } }); },
  del(k){ return new Promise(res => { if (!this.db) return res(false); try{ const t = this.db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = () => res(true); t.onerror = () => res(false); }catch(e){ res(false); } }); }
};
const History = {
  sig:'', ready:false,
  signature(){ let s = ''; state.chats.forEach(c => { const l = c.messages[c.messages.length - 1]; s += c.id + ':' + c.messages.length + ':' + (l ? (l.id || l.ts || '') + (l.state || '') + (l.fb || '') + (l.react ? JSON.stringify(l.react).length : '') : '') + ';'; }); return s; },
  async load(){
    this.ready = await Store.open(); if (!this.ready) return;
    const saved = await Store.get('chats'); this.ready = true;
    if (!saved || !Settings.keepHistory) { this.sig = this.signature(); return; }
    Object.values(saved).forEach(c => {
      if (!c || !Array.isArray(c.messages)) return;
      let chat = state.chats.get(c.id);
      if (!chat && c.type === 'eddy' && edById(c.eddyId)) chat = edChatFor(edById(c.eddyId), false) || (state.chats.set(c.id, { id:c.id, type:'eddy', eddyId:c.eddyId, name:edById(c.eddyId).name, messages:[], lastActivity:0, unread:0 }), state.chats.get(c.id));
      if (!chat) return;
      const msgs = c.messages.filter(m => m && !m.streaming);
      if (chat.type === 'bot' || chat.type === 'eddy'){ if (msgs.length) chat.messages = msgs; }
      else { const have = new Set(chat.messages.map(m => m.id).filter(Boolean)); chat.messages = msgs.filter(m => !m.id || !have.has(m.id)).concat(chat.messages); chat.messages.sort((a, b) => (a.ts || 0) - (b.ts || 0)); }
      chat.lastActivity = Math.max(chat.lastActivity || 0, c.lastActivity || 0); chat.unread = Math.max(chat.unread || 0, c.unread || 0);
      if (chat.type === 'bot') try{ PipBot.hydrate(chat.messages); }catch(e){}
    });
    this.sig = this.signature(); renderChatList(); if (state.view === 'chat') renderMessages();
  },
  async save(){
    if (!this.ready) return; if (!Settings.keepHistory) return;
    const out = {};
    state.chats.forEach(c => {
      const msgs = c.messages.filter(m => !m.streaming && m.kind !== 'err').slice(-400).map(m => { const x = Object.assign({}, m); delete x.pending; if (x.dataUrl && x.dataUrl.length > 4000000) { delete x.dataUrl; x.expired = true; } return x; });
      out[c.id] = { id:c.id, type:c.type, eddyId:c.eddyId, lastActivity:c.lastActivity || 0, unread:c.unread || 0, messages:msgs };
    });
    await Store.set('chats', out);
  },
  tick(){ const s = this.signature(); if (s !== this.sig){ this.sig = s; this.save(); } },
  async wipe(){ await Store.del('chats'); }
};

/* ---- notification centre: only real events, stored on this device ---- */
const Notif = {
  list: LS.get('dl.notifs', []),
  unread(){ return this.list.filter(n => !n.read).length; },
  allowed(type){ const S = Settings; return type === 'message' ? S.nMsg !== false : type === 'call' ? S.nCall !== false : type === 'friend' ? S.nFriend !== false : type === 'biscly' ? S.nBis !== false : true; },
  add(n){
    if (!this.allowed(n.type)) return;
    n.id = uid(); n.ts = Date.now(); n.read = false;
    if (n.tag){ const i = this.list.findIndex(x => x.tag === n.tag && !x.read); if (i >= 0){ n.count = (this.list[i].count || 1) + 1; this.list.splice(i, 1); } }
    this.list.unshift(n); this.list = this.list.slice(0, 80); this.save(); this.paint();
  },
  save(){ LS.set('dl.notifs', this.list); },
  readChat(chatId){ let ch = false; this.list.forEach(n => { if (!n.read && n.chat === chatId){ n.read = true; ch = true; } }); if (ch){ this.save(); this.paint(); } },
  readAll(){ this.list.forEach(n => n.read = true); this.save(); this.paint(); },
  clear(){ this.list = []; this.save(); this.paint(); },
  paint(){ const n = this.unread(); $$('.nbadge').forEach(b => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = !n; }); try{ if (navigator.setAppBadge){ let u = 0; state.chats.forEach(c => u += (c.unread || 0)); u += n; if (u > 0) navigator.setAppBadge(u); else navigator.clearAppBadge(); } }catch(e){} }
};

/* ---- Biscly: the permanent public community ---- */
const BIS_TOPIC = 'dl3-biscly-v1';
const Bis = {
  members:new Map(), eddies:new Map(), msgs:[], reqs:LS.get('dl.reqs', []), skew:0, lastSend:0, tab:'chat', unread:0, hb:null, seenFirst:false,
  init(){
    if (Settings.bisOn === false || !HAS_CRYPTO && false) return;
    Hub.chan('bis', [BIS_TOPIC], () => '12h', (m, j) => this.onMsg(m, j));
    Hub.start('bis');
    clearInterval(this.hb); this.hb = setInterval(() => { if (!document.hidden) this.presence(); this.paint(true); }, 45000);
    setTimeout(() => this.presence(), 1500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.presence(); });
    window.addEventListener('pagehide', () => { try{ navigator.sendBeacon && navigator.sendBeacon(Hub.base + '/' + BIS_TOPIC, JSON.stringify({ t:'b', id:myPeerId() })); }catch(e){} });
  },
  me(){ return { id:myPeerId(), n:state.profile.name || 'Guest', a:window.__myThumb || '' }; },
  async presence(){ try{ BisEd.publish(); }catch(e){} if (Settings.bisOn === false || Settings.bisHide || !hubOwner) return; const me = this.me(); await Hub.pub(BIS_TOPIC, JSON.stringify({ t:'p', id:me.id, n:me.n, a:me.a || undefined, ts:Date.now() })); },
  clean: (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n),
  onMsg(m, j){
    let o; try{ o = JSON.parse(m); }catch(e){ return; }
    if (o && o.t === 'e'){ try{ BisEd.onPresence(o, j); }catch(e){} return; }
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' && o.t !== 'm') return;
    const srv = (j.time || 0) * 1000;
    if (o.t === 'p' || o.t === 'm'){
      const id = this.clean(o.t === 'm' ? o.from : o.id, 40); if (!/^dl-[\w-]+$/.test(id)) return;
      if (id === myPeerId()){ if (srv) this.skew = srv - Date.now(); }
      if (Mesh.isBlocked(id)) return;
      const mem = this.members.get(id) || {}; mem.id = id; mem.n = this.clean(o.n, 24) || 'Guest'; if (dlThumbOk(o.a)) mem.a = o.a; mem.at = Math.max(mem.at || 0, srv - this.skew); this.members.set(id, mem);
    } else if (o.t === 'b'){ const id = this.clean(o.id, 40); const mem = this.members.get(id); if (mem) mem.at = 0; this.paint(); return; }
    if (o.t === 'm'){
      const x = this.clean(o.x, 500); const from = this.clean(o.from, 40); if (!x || !/^dl-[\w-]+$/.test(from) || Mesh.isBlocked(from)) return;
      const mid = this.clean(o.mid, 40) || (j.id || ''); if (this.msgs.some(q => q.mid === mid)) return;
      const ed = this.clean(o.ed, 24).replace(/[^\w-]/g, ''); const att = j && j.attachment && typeof j.attachment.url === 'string' && j.attachment.url.indexOf(Hub.base + '/file/') === 0 ? { u:j.attachment.url, n:this.clean(j.attachment.name, 60), t:this.clean(j.attachment.type, 40), s:+j.attachment.size || 0 } : null;
      const msg = { mid, from, a:dlThumbOk(o.a) ? o.a : (this.members.get(from) || {}).a || '', n:this.clean(o.n, 24) || 'Guest', x, ed, file:att, ts:srv ? srv - this.skew : Date.now(), mine:from === myPeerId() && !ed };
      this.msgs.push(msg); if (this.msgs.length > 300) this.msgs.shift();
      const bisRead = LS.get('dl.bisRead', 0); const fresh = msg.ts > bisRead && msg.ts > Date.now() - 180000;
      if (state.view === 'biscly' && this.tab === 'chat' && !document.hidden) LS.set('dl.bisRead', Math.max(bisRead, msg.ts));
      if (!msg.mine && this.seenFirst && fresh){
        const open = state.view === 'biscly' && this.tab === 'chat' && !document.hidden;
        if (!open) this.unread++;
        try{ BisEd.onChat(msg); }catch(e){}
        const me = (state.profile.name || '').trim().toLowerCase();
        if (me && me.length > 1 && x.toLowerCase().indexOf('@' + me) >= 0){ Notif.add({ type:'biscly', title:msg.n + ' mentioned you in Biscly', body:x.slice(0, 120), chat:'biscly', tag:'bis-mention' }); edNotify('Biscly: ' + msg.n, x, { tag:'bis', chat:'biscly', force:false }); }
      }
    }
    clearTimeout(this._t); this._t = setTimeout(() => { this.seenFirst = true; this.paint(); }, 1500);
  },
  online(){ const cut = Date.now() - 140000; const list = []; this.members.forEach(m => { if (m.at > cut) list.push(m); }); if (Settings.bisOn !== false && !Settings.bisHide && !list.some(m => m.id === myPeerId())) list.push({ id:myPeerId(), n:state.profile.name || 'Guest', at:Date.now() }); return list.sort((a, b) => a.n.localeCompare(b.n)); },
  async say(text, ed){
    text = this.clean(text, 500); if (!text) return false;
    if (!ed && Date.now() - this.lastSend < 1500){ toast('Easy, one message at a time'); return false; }
    if (!ed) this.lastSend = Date.now(); const me = this.me(); const mid = uid().slice(0, 12);
    const ok = await Hub.pub(BIS_TOPIC, JSON.stringify({ t:'m', mid, from:me.id, n:ed ? ed.n : me.n, ed:ed ? ed.h : undefined, x:text, a:ed ? (ed.a || undefined) : (me.a || undefined), ts:Date.now() }));
    if (!ok){ toast('Could not reach Biscly. Check your connection and try again.'); return false; }
    return true;
  },
  /* friend request goes straight to the person (direct link or relay), then they accept */
  async request(id, name){
    if (!id || id === myPeerId()) return; if (Mesh.isContact(id)){ const c = ensureDirectChatForPeer(id, name); setActiveChat(c.id); return; }
    toast('Contacting ' + name + '...'); Mesh.unblock(id); getRec(id, name); Mesh.dial(id);
    const t0 = Date.now(); const rec = getRec(id);
    while (Date.now() - t0 < 25000){ if (directOpen(rec) || relayAlive(rec)) break; await new Promise(r => setTimeout(r, 500)); if (!rec.pc) Mesh.dial(id); }
    if (!(directOpen(rec) || relayAlive(rec))){ toast(name + ' seems to be away. Try again in a moment.'); return; }
    await sendHandshake(id, 'friend-request'); toast('Request sent to ' + name);
  },
  incoming(id, msg){
    const name = this.clean(msg.name, 24) || 'Someone'; if (msg.ik) IK.set(id, msg.ik);
    if (Mesh.isContact(id)){ sendHandshake(id, 'friend-accept'); return; }
    if (this.reqs.some(r => r.id === id)) return;
    this.reqs.push({ id, name, ts:Date.now() }); LS.set('dl.reqs', this.reqs);
    Notif.add({ type:'friend', title:name + ' wants to connect', body:'Tap to accept or ignore.', chat:'biscly:people' });
    edNotify(name + ' wants to connect', 'Open Driftline to accept.', { tag:'fr-' + id, chat:'biscly', force:false });
    if (!document.hidden) toast(name + ' wants to connect. Open Biscly, People.');
    this.paint();
  },
  accept(id){ const r = this.reqs.find(x => x.id === id); if (!r) return; this.reqs = this.reqs.filter(x => x.id !== id); LS.set('dl.reqs', this.reqs); const chat = acceptContact(id, r.name, IK.of(id), true); sendHandshake(id, 'friend-accept'); if (chat) setActiveChat(chat.id); },
  ignore(id){ this.reqs = this.reqs.filter(x => x.id !== id); LS.set('dl.reqs', this.reqs); this.paint(); },
  paint(){ try{ renderBiscRow(); if (state.view === 'biscly') renderBiscly(true); }catch(e){} }
};

/* =====================================================================
   DRIFTLINE 3.0 : interface modules
   Biscly view, notification panel, voice notes, reactions, connect sheet, Today feed
   ===================================================================== */
const hue = (id) => colorFor(id);
const emojify = (html, px) => (window.DL_EMOJI && DL_EMOJI.replaceShortcodes) ? DL_EMOJI.replaceShortcodes(html, px || 22) : html;
const emojiSvg = (id, px) => (window.DL_EMOJI && DL_EMOJI.byId[id]) ? DL_EMOJI.render(id, px || 24) : '';
const svgBell = () => '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M6 17V11a6 6 0 0112 0v6l1.5 2h-15L6 17zM10 21h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const svgBis = (s) => `<svg width="${s || 22}" height="${s || 22}" viewBox="0 0 24 24" fill="none"><path d="M4 5h11a2 2 0 012 2v5a2 2 0 01-2 2H9l-3 3v-3H4a1 1 0 01-1-1V6a1 1 0 011-1z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M19 9h1a1 1 0 011 1v6a1 1 0 01-1 1h-1v3l-3-3h-4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const svgPlayV = () => '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const svgPauseV = () => '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="6.5" y="5" width="4" height="14" rx="1.4" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.4" fill="currentColor"/></svg>';
const timeAgo = (ts) => { const s = Math.max(0, (Date.now() - ts) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : new Date(ts).toLocaleDateString([], { month:'short', day:'numeric' }); };

/* ---------------- Biscly row in the chat list ---------------- */
function biscRowHtml(){
  const n = Bis.online().length; const on = dlNetUp();
  const sub = Settings.bisOn === false ? 'Turned off in Settings' : on ? n + (n === 1 ? ' person online' : ' people online') + ' now' : dlConnWord();
  const active = state.view === 'biscly';
  return `<div class="chat-row bis-row ${active ? 'active' : ''}" data-chat="biscly" tabindex="0"><div class="avatar bis-av">${svgBis(22)}<span class="status-dot ${on ? 'connected' : 'connecting'}"></span></div><div class="chat-row-text"><div class="row-top"><div class="name">Biscly</div><span class="tag-eddy">Public</span></div><div class="row-top"><div class="preview" style="flex:1;min-width:0">${esc(sub)} · Make Friends and Connect</div>${Bis.unread ? `<span class="unread">${Bis.unread > 9 ? '9+' : Bis.unread}</span>` : ''}</div></div></div>`;
}
function renderBiscRow(){
  const el = $('.chat-row[data-chat="biscly"]'); if (!el){ return; }
  const tmp = document.createElement('div'); tmp.innerHTML = biscRowHtml(); el.replaceWith(tmp.firstChild); wireBiscRow();
}
function wireBiscRow(){ const el = $('.chat-row[data-chat="biscly"]'); if (!el) return; el.onclick = () => showView('biscly'); el.onkeydown = (e) => { if (e.key === 'Enter') showView('biscly'); }; }

/* ---------------- Biscly view ---------------- */
function renderBiscly(soft){
  const main = $('#chatMain'); if (!main || state.view !== 'biscly') return;
  const online = Bis.online(); const st = dlNetUp() ? 'online' : Hub.st;
  const sub = Settings.bisOn === false ? 'Turned off' : st === 'online' ? online.length + (online.length === 1 ? ' person' : ' people') + ' online now' : dlConnWord();
  if (!soft || !$('#bisBody')){
    main.classList.add('viewing');
    main.innerHTML = `<div class="view-head"><div class="bis-badge">${svgBis(22)}</div><div class="grow"><h2>Biscly</h2><div class="sub" id="bisSub">Public community</div></div><div class="acts"><span class="bis-live" id="bisLive"></span></div></div>
    <div class="bis"><div class="bis-tabs" role="tablist"><button data-t="chat" role="tab">Chat</button><button data-t="people" role="tab">People <i id="bisCnt"></i></button><button data-t="eddies" role="tab">Eddies</button></div>
    <div class="bis-body" id="bisBody"></div>
    <div class="bis-composer" id="bisComposer"><button class="icon-btn bis-att" id="bisAtt" type="button" aria-label="Attach a photo or file"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M20 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.3 3.3 0 014.7 4.7L9.5 17.2a1.7 1.7 0 01-2.4-2.4l7.6-7.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></button><input type="file" id="bisFile" hidden accept="image/*,application/pdf,audio/*,video/*,.txt,.zip,.doc,.docx"><textarea id="bisIn" rows="1" maxlength="500" placeholder="Say something kind" enterkeyhint="send"></textarea><button class="send-btn" id="bisSend" aria-label="Send">${svgSend()}</button></div></div>`;
    $$('.bis-tabs button', main).forEach(b => b.onclick = () => { Bis.tab = b.dataset.t; if (Bis.tab === 'chat') Bis.unread = 0; renderBiscly(true); renderBiscRow(); });
    const inp = $('#bisIn'), send = $('#bisSend');
    const go = async () => { const t = inp.value.trim(); if (!t) return; if (!state.profile.name){ askNameThen(() => {}); return; } send.disabled = true; const ok = await Bis.say(t); send.disabled = false; if (ok){ inp.value = ''; autoGrow(inp); } inp.focus(); };
    send.onclick = go; inp.addEventListener('input', () => autoGrow(inp));
    $('#bisAtt').onclick = () => $('#bisFile').click(); $('#bisFile').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; send.disabled = true; await Bis.sendFile(f); send.disabled = false; };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing){ e.preventDefault(); go(); } });
    Bis.unread = 0; Notif.readChat('biscly'); LS.set('dl.bisRead', Date.now());
  }
  $('#bisSub').textContent = sub; $('#bisSub').classList.toggle('live', st === 'online' && Settings.bisOn !== false);
  $('#bisLive').className = 'bis-live ' + (st === 'online' ? 'on' : '');
  $('#bisCnt').textContent = online.length + (Bis.reqs.length ? ' · ' + Bis.reqs.length + ' new' : '');
  $$('.bis-tabs button', main).forEach(b => { b.classList.toggle('on', b.dataset.t === Bis.tab); b.setAttribute('aria-selected', b.dataset.t === Bis.tab); });
  $('#bisComposer').style.display = Bis.tab === 'chat' ? '' : 'none';
  if (Bis.tab === 'eddies'){ const body = $('#bisBody'); BisEd.paint(body); body.dataset.tab = 'eddies'; return; }
  const body = $('#bisBody'); const keep = body.scrollHeight - body.scrollTop - body.clientHeight < 80 || body.dataset.tab !== Bis.tab;
  if (Bis.tab === 'chat'){
    const intro = !LS.get('dl.bisIntro', false) ? `<div class="bis-intro"><b>Welcome to Biscly</b><span>Everyone using Driftline is already in. This room is public: everyone online can read it, so keep private details out. Tap a name in People to connect.</span><button class="btn ghost sm" id="bisOk" type="button">Got it</button></div>` : '';
    let html = intro;
    if (Settings.bisOn === false) html += `<div class="bis-empty"><b>Biscly is turned off</b><span>Turn it on in Settings, Biscly.</span></div>`;
    else if (!Bis.msgs.length) html += `<div class="bis-empty"><b>${st === 'online' ? 'It is quiet right now' : 'Reconnecting to Biscly'}</b><span>${st === 'online' ? 'Be the first to say hello.' : 'The community relay is not reachable yet. Driftline keeps trying in the background.'}</span>${st === 'online' ? '' : '<button class="btn ghost sm" id="bisRetry" type="button">Try again now</button>'}</div>`;
    else html += Bis.msgs.map((m, i) => { const prev = Bis.msgs[i - 1]; const head = !prev || prev.from !== m.from || !!prev.ed !== !!m.ed || prev.n !== m.n || m.ts - prev.ts > 300000;
      return `<div class="bis-m ${m.mine ? 'mine' : ''} ${head ? 'head' : ''}">${head && !m.mine ? dlAv(m.from, m.n, m.a, 30) : (!m.mine ? '<span class="sp"></span>' : '')}<div class="bb">${head && !m.mine ? `<button class="who" data-p="${esc(m.from)}" data-n="${esc(m.n)}">${esc(m.n)}</button>${m.ed ? '<span class="ed-tag">Eddy</span>' : ''}` : ''}<div class="tx">${dlRich(m.x)}</div>${typeof bisFileHtml === 'function' ? bisFileHtml(m) : ''}<span class="tm">${fmtTime(m.ts)}</span></div></div>`; }).join('');
    body.innerHTML = html; body.dataset.tab = 'chat';
    const ok = $('#bisOk'); if (ok) ok.onclick = () => { LS.set('dl.bisIntro', true); renderBiscly(true); };
    $$('.who', body).forEach(b => b.onclick = () => { Bis.tab = 'people'; renderBiscly(true); });
  } else {
    let html = '';
    if (Bis.reqs.length) html += `<div class="bis-sec">Requests</div>` + Bis.reqs.map(r => `<div class="bis-p"><span class="avatar" style="background:${hue(r.id)}">${esc(initials(r.name))}</span><div class="nm"><b>${esc(r.name)}</b><span>wants to connect</span></div><button class="btn primary sm" data-acc="${esc(r.id)}">Accept</button><button class="btn ghost sm" data-ign="${esc(r.id)}">Ignore</button></div>`).join('');
    html += `<div class="bis-sec">Online now · ${online.length}</div>`;
    if (!online.length) html += `<div class="bis-empty"><b>${st === 'online' ? 'Nobody else is here yet' : dlConnWord()}</b><span>${st === 'online' ? 'Share Driftline with a friend and meet here.' : 'The list fills in as soon as the connection is ready.'}</span></div>`;
    html += online.map(m => { const me = m.id === myPeerId(); const known = Mesh.isContact(m.id);
      return `<div class="bis-p">${dlAv(m.id, m.n, m.a, 40, '<span class="status-dot connected"></span>')}<div class="nm"><b>${esc(m.n)}${me ? ' (you)' : ''}</b><span>${me ? (Settings.bisHide ? 'hidden from others' : 'visible to everyone') : known ? 'in your chats' : 'online'}</span></div>${me ? '' : known ? `<button class="btn ghost sm" data-msg="${esc(m.id)}" data-n="${esc(m.n)}">Message</button>` : `<button class="btn primary sm" data-con="${esc(m.id)}" data-n="${esc(m.n)}">Connect</button><button class="icon-btn" data-blk="${esc(m.id)}" title="Hide this person" aria-label="Hide ${esc(m.n)}">${svgClose()}</button>`}</div>`; }).join('');
    body.innerHTML = html; body.dataset.tab = 'people';
    $$('[data-acc]', body).forEach(b => b.onclick = () => Bis.accept(b.dataset.acc));
    $$('[data-ign]', body).forEach(b => b.onclick = () => Bis.ignore(b.dataset.ign));
    $$('[data-msg]', body).forEach(b => b.onclick = () => { const c = ensureDirectChatForPeer(b.dataset.msg, b.dataset.n); setActiveChat(c.id); });
    $$('[data-con]', body).forEach(b => b.onclick = () => { askNameThen(() => { b.disabled = true; b.textContent = 'Sending…'; Bis.request(b.dataset.con, b.dataset.n).finally(() => renderBiscly(true)); }); });
    $$('[data-blk]', body).forEach(b => b.onclick = () => confirmSheet('Hide this person?', 'Their messages and requests are ignored. You can undo it in Settings, Contacts.', 'Hide', () => { Mesh.block(b.dataset.blk); Bis.members.delete(b.dataset.blk); Bis.msgs = Bis.msgs.filter(m => m.from !== b.dataset.blk); renderBiscly(true); }));
  }
  if (keep) body.scrollTop = body.scrollHeight;
}

/* ---------------- notification panel ---------------- */
function openNotifPanel(){
  closeSheet();
  const sc = document.createElement('div'); sc.className = 'sheet-scrim'; const sh = document.createElement('div'); sh.className = 'sheet notif-sheet'; sh.setAttribute('role', 'dialog');
  const L = Notif.list;
  sh.innerHTML = `<div class="grab"></div><div class="np-head"><h4>Notifications</h4><span style="flex:1"></span>${L.length ? '<button class="btn ghost sm" id="npRead" type="button">Mark all read</button><button class="btn ghost sm" id="npClear" type="button">Clear</button>' : ''}</div>` +
    (L.length ? `<div class="np-list">${L.map(n => `<button type="button" class="np-it ${n.read ? '' : 'new'}" data-id="${esc(n.id)}"><span class="np-ic ${esc(n.type)}">${n.type === 'call' ? svgPhone() : n.type === 'friend' ? svgUserPlus() : n.type === 'biscly' ? svgBis(17) : n.type === 'system' ? svgSpark() : svgChatI()}</span><span class="np-tx"><b>${esc(n.title)}${n.count > 1 ? ' (' + n.count + ')' : ''}</b><span>${esc(n.body || '')}</span></span><time>${esc(timeAgo(n.ts))}</time></button>`).join('')}</div>` : `<div class="np-empty"><b>Nothing new</b><span>Messages, calls, friend requests and mentions show up here as they happen.</span></div>`);
  document.body.appendChild(sc); document.body.appendChild(sh); sc.onclick = closeSheet;
  const r = $('#npRead', sh); if (r) r.onclick = () => { Notif.readAll(); openNotifPanel(); };
  const c = $('#npClear', sh); if (c) c.onclick = () => { Notif.clear(); openNotifPanel(); };
  $$('.np-it', sh).forEach(b => b.onclick = () => { const n = Notif.list.find(x => x.id === b.dataset.id); closeSheet(); if (!n) return; n.read = true; Notif.save(); Notif.paint(); openNotifTarget(n.chat); });
}
function openNotifTarget(t){
  if (!t) return;
  if (t.indexOf('biscly') === 0){ if (t.indexOf(':people') > 0) Bis.tab = 'people'; showView('biscly'); return; }
  if (state.chats.has(t)) setActiveChat(t);
}
window.__dlOpenChat = (id) => { try{ openNotifTarget(id); }catch(e){} };

/* ---------------- voice notes: real player + recorder ---------------- */
const VN = {
  audio:null, cur:null, speed:1, N:34, busy:new Set(),
  peaks(m){ return Array.isArray(m.peaks) && m.peaks.length === this.N ? m.peaks : null; },
  fmt(s){ s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); },
  html(m, idx){
    const id = m.id || ('i' + idx); const pk = this.peaks(m);
    const bars = Array.from({ length:this.N }, (_, i) => `<i style="height:${pk ? Math.max(10, pk[i]) : 26}%"></i>`).join('');
    if (!pk && m.dataUrl && !this.busy.has(id)) this.compute(m, id);
    return `<div class="vn" data-vn="${esc(id)}"><button type="button" class="vn-play" aria-label="Play voice message">${svgPlayV()}</button><div class="vn-wave ${pk ? '' : 'flat'}" role="slider" aria-label="Seek" tabindex="0">${bars}</div><span class="vn-time">${this.fmt(m.dur)}</span><button type="button" class="vn-spd" aria-label="Playback speed">1x</button></div>`;
  },
  async compute(m, id){
    this.busy.add(id);
    try{
      const ab = await (await fetch(m.dataUrl)).arrayBuffer(); const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC();
      const buf = await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); }); try{ ctx.close(); }catch(e){}
      const d = buf.getChannelData(0), step = Math.max(1, Math.floor(d.length / this.N)); const pk = [];
      for (let i = 0; i < this.N; i++){ let s = 0, c = 0; for (let j = i * step; j < Math.min(d.length, (i + 1) * step); j += 8){ s += d[j] * d[j]; c++; } pk.push(Math.sqrt(s / Math.max(1, c))); }
      const mx = Math.max.apply(null, pk) || 1; m.peaks = pk.map(v => Math.round(12 + 88 * Math.pow(v / mx, .7))); m.dur = m.dur || buf.duration;
    }catch(e){ m.peaks = Array.from({ length:this.N }, () => 30); }
    this.busy.delete(id); clearTimeout(this._r); this._r = setTimeout(() => { if (state.view === 'chat') renderMessages(); }, 120);
  },
  find(row){ const chat = state.chats.get(state.activeChatId); if (!chat) return null; const id = row.dataset.vn; return chat.messages.find((x, i) => String(x.id || ('i' + i)) === id) || null; },
  toggle(row){
    const m = this.find(row); if (!m || !m.dataUrl) return; const id = row.dataset.vn;
    if (this.cur === id && this.audio && !this.audio.paused){ this.audio.pause(); return this.sync(); }
    if (this.cur !== id){ if (this.audio){ this.audio.pause(); } this.audio = new Audio(m.dataUrl); this.audio.preload = 'auto'; this.cur = id; this.audio.playbackRate = this.speed;
      const a = this.audio;
      a.ontimeupdate = () => this.sync(); a.onended = () => { this.sync(true); }; a.onpause = () => this.sync(); a.onplay = () => this.sync();
      a.onloadedmetadata = () => { if (a.duration === Infinity){ a.currentTime = 1e101; a.ontimeupdate = () => { a.ontimeupdate = () => this.sync(); a.currentTime = 0; }; } };
      a.onerror = () => { toast('This voice message cannot be played on this device'); this.cur = null; this.sync(true); };
    }
    this.audio.play().catch(() => toast('Could not play. Tap play again.'));
  },
  seek(row, frac){ const m = this.find(row); if (!m) return; const id = row.dataset.vn; if (this.cur !== id) this.toggle(row); const a = this.audio; const d = isFinite(a.duration) && a.duration > 0 ? a.duration : (m.dur || 0); if (d) a.currentTime = Math.max(0, Math.min(d, frac * d)); },
  sync(ended){
    const rows = $$('.vn'); rows.forEach(row => {
      const active = row.dataset.vn === this.cur && this.audio; const m = this.find(row) || {}; const play = $('.vn-play', row);
      const d = active && isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : (m.dur || 0);
      const frac = active && !ended && d ? this.audio.currentTime / d : 0;
      $$('.vn-wave i', row).forEach((b, i, all) => b.classList.toggle('on', i / all.length < frac));
      const playing = active && !this.audio.paused && !this.audio.ended && !ended;
      play.innerHTML = playing ? svgPauseV() : svgPlayV(); row.classList.toggle('playing', !!playing);
      $('.vn-time', row).textContent = this.fmt(active && playing ? Math.max(0, d - this.audio.currentTime) : d);
      $('.vn-spd', row).textContent = this.speed + 'x';
    });
    if (ended){ this.cur = null; }
  },
  speedNext(){ this.speed = this.speed === 1 ? 1.5 : this.speed === 1.5 ? 2 : 1; if (this.audio) this.audio.playbackRate = this.speed; this.sync(); }
};
document.addEventListener('click', (e) => {
  const row = e.target.closest('.vn'); if (!row) return;
  if (e.target.closest('.vn-play')) { VN.toggle(row); return; }
  if (e.target.closest('.vn-spd')) { VN.speedNext(); return; }
  const w = e.target.closest('.vn-wave'); if (w){ const r = w.getBoundingClientRect(); VN.seek(row, (e.clientX - r.left) / r.width); }
});

const RecUI = {
  mr:null, stream:null, chunks:[], t0:0, timer:null, lvl:null, ctx:null, cancelled:false, mime:'',
  pickMime(){ const c = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']; for (const m of c){ try{ if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m; }catch(e){} } return ''; },
  live(chat){ if (chat.type === 'direct'){ const r = state.peers.get(chat.peerId); return !!(r && (directOpen(r) || relayAlive(r))); } if (chat.type === 'group'){ if (chat.isHost) return true; const r = state.peers.get(chat.hostPeerId); return !!(r && (directOpen(r) || relayAlive(r))); } return true; },
  async start(chat){
    if (!window.MediaRecorder || !navigator.mediaDevices){ toast('Voice notes need a newer browser'); return; }
    if (!this.live(chat)){ toast('Voice notes go straight to the other phone. Try again when they are online.'); return; }
    try{ this.stream = await navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:true, noiseSuppression:true } }); }catch(e){ toast(Call.why(e)); return; }
    this.mime = this.pickMime(); this.chunks = []; this.cancelled = false;
    try{ this.mr = new MediaRecorder(this.stream, this.mime ? { mimeType:this.mime } : undefined); }catch(e){ this.stream.getTracks().forEach(t => t.stop()); toast('Could not start recording'); return; }
    this.mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.chunks.push(ev.data); };
    this.mr.onstop = () => this.done(chat);
    this.mr.start(250); this.t0 = Date.now();
    const comp = $('.composer'); const bar = document.createElement('div'); bar.className = 'rec-bar'; bar.id = 'recBar';
    bar.innerHTML = `<button type="button" class="icon-btn rec-x" aria-label="Cancel recording">${svgTrash()}</button><span class="rec-dot"></span><span class="rec-t" id="recT">0:00</span><span class="rec-lv" id="recLv">${'<i></i>'.repeat(18)}</span><button type="button" class="send-btn rec-go" aria-label="Send voice message">${svgSend()}</button>`;
    comp.appendChild(bar); $('.rec-x', bar).onclick = () => { this.cancelled = true; this.stop(); }; $('.rec-go', bar).onclick = () => this.stop();
    try{ const AC = window.AudioContext || window.webkitAudioContext; this.ctx = new AC(); const an = this.ctx.createAnalyser(); an.fftSize = 64; this.ctx.createMediaStreamSource(this.stream).connect(an); const data = new Uint8Array(an.frequencyBinCount); const bars = $$('#recLv i');
      this.lvl = setInterval(() => { an.getByteFrequencyData(data); bars.forEach((b, i) => { b.style.height = (8 + (data[Math.min(data.length - 1, i + 1)] / 255) * 92) + '%'; }); }, 70); }catch(e){}
    this.timer = setInterval(() => { const s = Math.floor((Date.now() - this.t0) / 1000); const t = $('#recT'); if (t) t.textContent = VN.fmt(s); if (s >= 300) this.stop(); }, 250);
  },
  stop(){ clearInterval(this.timer); clearInterval(this.lvl); if (this.mr && this.mr.state !== 'inactive') try{ this.mr.stop(); }catch(e){} },
  done(chat){
    clearInterval(this.timer); clearInterval(this.lvl); try{ this.stream.getTracks().forEach(t => t.stop()); }catch(e){} try{ this.ctx && this.ctx.close(); }catch(e){}
    const bar = $('#recBar'); if (bar) bar.remove();
    const dur = (Date.now() - this.t0) / 1000; const type = (this.mr && this.mr.mimeType) || this.mime || 'audio/webm'; const blob = new Blob(this.chunks, { type });
    this.mr = null; if (this.cancelled || dur < 0.6 || blob.size < 300){ if (!this.cancelled) toast('Too short. Hold on a little longer.'); return; }
    sendVoiceMessage(chat.id, blob, dur, type.split(';')[0]);
  }
};

/* ---------------- reactions ---------------- */
const QUICK = ['thumbs-up', 'heart', 'laugh', 'surprised', 'sad', 'clap'];
function reactHtml(m, idx){
  if (!m.react || !window.DL_EMOJI) return '';
  const ks = Object.keys(m.react).filter(k => m.react[k] && m.react[k].length && DL_EMOJI.byId[k]); if (!ks.length) return '';
  const id = m.id || ('i' + idx);
  return `<div class="rx-row">${ks.map(k => `<button type="button" class="rx ${m.react[k].indexOf('me') >= 0 ? 'on' : ''}" data-mid="${esc(id)}" data-e="${esc(k)}" aria-label="${esc(k)}">${DL_EMOJI.render(k, 16)}<b>${m.react[k].length}</b></button>`).join('')}</div>`;
}
function applyReaction(m, e, who, on){ m.react = m.react || {}; const a = m.react[e] = (m.react[e] || []).filter(x => x !== who); if (on) a.push(who); if (!a.length) delete m.react[e]; }
function reactTo(chat, m, e){
  if (!chat || !m || !m.id) return; const had = m.react && m.react[e] && m.react[e].indexOf('me') >= 0; applyReaction(m, e, 'me', !had);
  if (chat.type === 'direct' || chat.type === 'group') broadcastToChat(chat.id, { type:'chat', kind:'react', mid:m.id, e, on:!had });
  renderMessages();
}
document.addEventListener('click', (ev) => { const b = ev.target.closest('.rx'); if (!b) return; const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages.find(x => x.id === b.dataset.mid); if (m) reactTo(chat, m, b.dataset.e); });
function openEmojiPicker(onPick){
  if (!window.DL_EMOJI){ toast('Emoji are not available'); return; }
  closeSheet();
  const sc = document.createElement('div'); sc.className = 'sheet-scrim'; const sh = document.createElement('div'); sh.className = 'sheet emoji-sheet'; sh.setAttribute('role', 'dialog');
  sh.innerHTML = `<div class="grab"></div><input class="inp" id="emQ" placeholder="Search emoji" autocomplete="off"><div class="em-grid" id="emG"></div>`;
  document.body.appendChild(sc); document.body.appendChild(sh); sc.onclick = closeSheet;
  const paint = (q) => { const list = q ? DL_EMOJI.find(q) : null; const g = $('#emG', sh);
    g.innerHTML = list ? (list.length ? `<div class="em-items">${list.map(it => `<button type="button" data-e="${it.id}" title="${esc(it.name)}">${DL_EMOJI.render(it.id, 34)}</button>`).join('')}</div>` : '<div class="np-empty"><span>No emoji match that</span></div>')
      : DL_EMOJI.categories.map(c => `<div class="em-cat">${esc(c.name)}</div><div class="em-items">${c.items.map(it => `<button type="button" data-e="${it.id}" title="${esc(it.name)}">${DL_EMOJI.render(it.id, 34)}</button>`).join('')}</div>`).join('');
    $$('button[data-e]', g).forEach(b => b.onclick = () => { closeSheet(); onPick(b.dataset.e); }); };
  paint(''); $('#emQ', sh).addEventListener('input', (e) => paint(e.target.value.trim()));
}
function insertAtCursor(input, text){ const s = input.selectionStart == null ? input.value.length : input.selectionStart, e2 = input.selectionEnd == null ? s : input.selectionEnd; input.value = input.value.slice(0, s) + text + input.value.slice(e2); input.selectionStart = input.selectionEnd = s + text.length; input.dispatchEvent(new Event('input')); input.focus(); }

/* ---------------- connect sheet (link, code, Biscly) ---------------- */
function contactCodeLink(){ return baseUrl() + '#/k/' + Pair.code(); }
function openConnectSheet(){
  askNameThen(async () => {
    Pair.publish(true);
    const link = contactLink(), code = Pair.code();
    $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal">
      <button class="icon-btn close-x" id="mClose">${svgClose()}</button>
      <h3>Connect with someone</h3>
      <p class="desc">Three easy ways. Pick the one that suits you. Once connected you stay connected, even if one of you is offline for a while.</p>
      <div class="cn-card"><div class="field-label">1. Share your link</div><div class="link-box" id="myLink">${esc(link)}</div>
        <div class="cn-row"><button class="btn primary" id="copyLink">Copy link</button><button class="btn ghost" id="shareLink">Share</button></div></div>
      <div class="cn-card"><div class="field-label">2. Or tell them your code</div><div class="cn-code" id="myCode">${esc(Pair.pretty(code))}</div>
        <div class="cn-row"><button class="btn ghost" id="copyCode">Copy code</button><button class="btn ghost" id="newCode">New code</button></div></div>
      <div class="cn-card"><div class="field-label">3. Got a link or code?</div><div class="cn-row"><input class="text-input" id="pasteLink" placeholder="Paste a link or type a code" autocomplete="off" autocapitalize="characters"><button class="btn primary" id="goLink">Connect</button></div><div class="step-note" id="cnNote"></div></div>
      <button class="btn ghost" id="cnBis" style="width:100%;justify-content:center;margin-top:6px">${svgBis(16)} Meet people on Biscly</button>
    </div></div>`;
    bindModalClose();
    const share = (t) => { if (navigator.share) navigator.share({ title:'Driftline', text:t, url:link }).catch(() => {}); else { copyText(t); toast('Copied'); } };
    $('#copyLink').onclick = async () => { await copyText(link); toast('Link copied. Send it to one person.'); };
    $('#shareLink').onclick = () => { if (window.DriftlineNative && DriftlineNative.share) DriftlineNative.share('Driftline', 'Chat with me on Driftline', link); else share('Chat with me on Driftline: ' + link); };
    $('#copyCode').onclick = async () => { await copyText(Pair.pretty(Pair.code())); toast('Code copied'); };
    $('#newCode').onclick = () => { Pair.fresh(); Pair.publish(true); $('#myCode').textContent = Pair.pretty(Pair.code()); toast('New code ready. The old one stops working.'); };
    $('#cnBis').onclick = () => { closeModal(); showView('biscly'); };
    const go = async () => {
      const v = $('#pasteLink').value.trim(); const note = $('#cnNote'); if (!v) return;
      if (v.indexOf('#/') >= 0){ if (parseAnyLink(v)){ closeModal(); } else note.textContent = 'That link does not look right.'; return; }
      const b = $('#goLink'); b.disabled = true; b.textContent = 'Looking…'; note.textContent = '';
      const r = await connectByCode(v); b.disabled = false; b.textContent = 'Connect';
      if (r.err){ note.textContent = r.err; return; }
      closeModal(); setActiveChat(r.chat.id); toast('Connected with ' + r.chat.name);
    };
    $('#goLink').onclick = go; $('#pasteLink').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
}

/* ---------------- Today feed: real data from the web ---------------- */
const Feed = {
  async get(key, url, ttl, map){
    const c = LS.get('dl.feed.' + key, null);
    if (c && Date.now() - c.at < ttl) return { data:c.data, at:c.at };
    try{ const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000); const r = await fetch(url, { signal:ctl.signal }); clearTimeout(t); if (!r.ok) throw new Error(r.status); const j = await r.json(); const data = map(j); LS.set('dl.feed.' + key, { at:Date.now(), data }); return { data, at:Date.now() }; }
    catch(e){ if (c) return { data:c.data, at:c.at, stale:true }; throw e; }
  },
  wiki(){ const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return this.get('wiki', `https://en.wikipedia.org/api/rest_v1/feed/featured/${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`, 3 * 3600000, (j) => ({ t:j.tfa && j.tfa.titles && j.tfa.titles.normalized, x:j.tfa && j.tfa.extract, img:j.tfa && j.tfa.thumbnail && j.tfa.thumbnail.source, u:j.tfa && j.tfa.content_urls && j.tfa.content_urls.desktop.page, otd:(j.onthisday || []).slice(0, 3).map(o => ({ y:o.year, x:o.text })) })); },
  hn(){ return this.get('hn', 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=6', 20 * 60000, (j) => (j.hits || []).filter(h => h.title).map(h => ({ t:h.title, u:h.url || ('https://news.ycombinator.com/item?id=' + h.objectID), p:h.points, c:h.num_comments }))); },
  weather(lat, lon){ return this.get('wx', `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`, 20 * 60000, (j) => ({ t:j.current.temperature_2m, f:j.current.apparent_temperature, w:j.current.wind_speed_10m, c:j.current.weather_code })); },
  wxName(c){ return c === 0 ? 'Clear sky' : c <= 3 ? 'Partly cloudy' : c <= 48 ? 'Foggy' : c <= 57 ? 'Drizzle' : c <= 67 ? 'Rain' : c <= 77 ? 'Snow' : c <= 82 ? 'Showers' : 'Thunderstorms'; },
  async paint(box){
    if (!box) return;
    const upd = await (async () => { try{ const r = await fetch('version.json?t=' + Date.now(), { cache:'no-store' }); const j = await r.json(); return j.version; }catch(e){ return null; } })();
    const bis = Bis.online().length;
    box.innerHTML = `<div class="feed-grid">
      <button class="feed-card bis" id="fdBis" type="button"><span class="fk">Biscly</span><b>${dlNetUp() ? bis + (bis === 1 ? ' person' : ' people') + ' online now' : dlConnWord()}</b><span>Public community. Make friends and connect.</span></button>
      ${upd && upd !== APP_VERSION ? `<button class="feed-card" id="fdUpd" type="button"><span class="fk">Update</span><b>Driftline ${esc(upd)} is ready</b><span>Tap to update now.</span></button>` : `<div class="feed-card"><span class="fk">Driftline</span><b>Version ${APP_VERSION}</b><span>You have the latest version.</span></div>`}
      <div class="feed-card wide" id="fdWiki"><span class="fk">From Wikipedia · today's featured article</span><div class="sk"></div></div>
      <div class="feed-card" id="fdHn"><span class="fk">Front page of Hacker News</span><div class="sk"></div></div>
      <div class="feed-card" id="fdWx"><span class="fk">Weather near you</span><div class="sk"></div></div></div>`;
    $('#fdBis').onclick = () => showView('biscly'); const fu = $('#fdUpd'); if (fu) fu.onclick = () => applyUpdate();
    const fail = (el, fn) => { el.innerHTML = `<span class="fk">${el.querySelector('.fk').textContent}</span><span class="fe">Could not load right now.</span><button class="btn ghost sm" type="button">Retry</button>`; el.querySelector('button').onclick = fn; };
    const wiki = async () => { const el = $('#fdWiki'); if (!el) return; try{ const { data, at } = await Feed.wiki(); if (!data.t) throw 0; el.innerHTML = `<span class="fk">From Wikipedia · today's featured article</span>${data.img ? `<img src="${esc(data.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}<b>${esc(data.t)}</b><span class="fx">${esc((data.x || '').slice(0, 260))}</span><a href="${esc(data.u)}" target="_blank" rel="noopener noreferrer">Read on Wikipedia</a><small>Updated ${esc(timeAgo(at))}</small>`; }catch(e){ fail(el, wiki); } };
    const hn = async () => { const el = $('#fdHn'); if (!el) return; try{ const { data, at } = await Feed.hn(); if (!data.length) throw 0; el.innerHTML = `<span class="fk">Front page of Hacker News</span><ol class="fl">${data.slice(0, 5).map(h => `<li><a href="${esc(h.u)}" target="_blank" rel="noopener noreferrer">${esc(h.t)}</a><small>${h.p || 0} points</small></li>`).join('')}</ol><small>Updated ${esc(timeAgo(at))}</small>`; }catch(e){ fail(el, hn); } };
    const wx = async (lat, lon) => { const el = $('#fdWx'); if (!el) return; try{ const { data, at } = await Feed.weather(lat, lon); el.innerHTML = `<span class="fk">Weather near you</span><b class="big">${Math.round(data.t)}°C</b><span>${esc(Feed.wxName(data.c))}, feels like ${Math.round(data.f)}°C, wind ${Math.round(data.w)} km/h</span><small>Updated ${esc(timeAgo(at))} · Open-Meteo</small>`; }catch(e){ fail(el, () => wx(lat, lon)); } };
    wiki(); hn();
    const loc = LS.get('dl.loc', null); const wel = $('#fdWx');
    if (loc) wx(loc.lat, loc.lon); else { wel.innerHTML = `<span class="fk">Weather near you</span><span class="fx">Show the weather where you are. Your location stays on this device and is only sent to the weather service as coordinates.</span><button class="btn ghost sm" type="button" id="wxGo">Show weather</button>`; $('#wxGo').onclick = () => { if (!navigator.geolocation){ toast('Location is not available here'); return; } navigator.geolocation.getCurrentPosition((p) => { const l = { lat:+p.coords.latitude.toFixed(2), lon:+p.coords.longitude.toFixed(2) }; LS.set('dl.loc', l); wx(l.lat, l.lon); }, () => toast('Location was not shared'), { timeout:10000, maximumAge:600000 }); }; }
  }
};

/* =====================================================================
   DRIFTLINE 3.0 : group calls, Pip activities and voice calls, install sheet
   ===================================================================== */

/* ---------------- group voice and video calls (mesh) ---------------- */
function sendRoster(chat){
  if (!chat || !chat.isHost) return;
  const list = [{ pid:myPeerId(), name:state.profile.name || 'Host' }].concat(Array.from(chat.memberIds).map(pid => ({ pid, name:(state.peers.get(pid) || {}).name || 'Member' })));
  chat.roster = list; chat.memberIds.forEach(pid => sendToPeer(pid, { type:'group-roster', groupId:chat.id, list }));
}
const GCall = {
  s:null, invites:new Map(), watch:null,
  chatOf(id){ return state.chats.get(id); },
  sig(chat, act, extra){ broadcastToChat(chat.id, Object.assign({ type:'chat', kind:'gcall', act, pid:myPeerId(), name:state.profile.name || 'Someone' }, extra || {})); },
  async media(kind){ return Call.media(kind); },
  async start(chat, kind){
    if (this.s || Call.s){ toast('You are already in a call'); return; }
    if (chat.type !== 'group'){ return; }
    const hostRec = chat.isHost ? null : state.peers.get(chat.hostPeerId);
    if (!chat.isHost && !(hostRec && (directOpen(hostRec) || relayAlive(hostRec)))){ toast('The group is not connected yet. Try again in a moment.'); return; }
    let stream; try{ stream = await this.media(kind); }catch(e){ toast(Call.why(e)); return; }
    this.s = { gid:chat.id, kind:stream.__audioOnly ? 'audio' : kind, stream, peers:new Map(), startedAt:Date.now(), muted:false, camOff:false };
    this.sig(chat, 'start', { ck:this.s.kind }); this.ui(); this.loop();
    Notif.add({ type:'call', title:'You started a group ' + (kind === 'video' ? 'video' : 'voice') + ' call', body:chat.name, chat:chat.id });
  },
  onSignal(chat, msg){
    const pid = String(msg.pid || ''); if (!/^dl-[\w-]+$/.test(pid) || pid === myPeerId() || Mesh.isBlocked(pid)) return;
    const nm = String(msg.name || 'Someone').slice(0, 24);
    if (msg.act === 'start'){
      if (this.s && this.s.gid === chat.id) return;
      this.invites.set(chat.id, { kind:msg.ck === 'video' ? 'video' : 'audio', by:nm, pid, at:Date.now() });
      if (!this.s && !Call.s){ edBeep('recv'); toast(nm + ' started a group ' + (msg.ck === 'video' ? 'video' : 'voice') + ' call'); }
      Notif.add({ type:'call', title:nm + ' started a group ' + (msg.ck === 'video' ? 'video' : 'voice') + ' call', body:chat.name + '. Tap to join.', chat:chat.id, tag:'gc-' + chat.id });
      edNotify(chat.name, nm + ' started a group ' + (msg.ck === 'video' ? 'video' : 'voice') + ' call', { tag:'gcall-' + chat.id, chat:chat.id, force:false });
      this.banner(); return;
    }
    if (!this.s || this.s.gid !== chat.id){ if (msg.act === 'end' || msg.act === 'leave'){ if (msg.act === 'end') this.invites.delete(chat.id); this.banner(); } return; }
    if (msg.act === 'join'){ this.addPeer(pid, nm); this.sig(chat, 'here', { to:pid }); }
    else if (msg.act === 'here'){ if (msg.to === myPeerId()) this.addPeer(pid, nm); }
    else if (msg.act === 'leave'){ this.dropPeer(pid); }
  },
  banner(){
    const old = $('.gc-banner'); if (old) old.remove(); const chat = state.chats.get(state.activeChatId); if (!chat || chat.type !== 'group' || state.view !== 'chat') return;
    const inv = this.invites.get(chat.id); if (!inv || this.s) return; if (Date.now() - inv.at > 4 * 3600000){ this.invites.delete(chat.id); return; }
    const b = document.createElement('div'); b.className = 'gc-banner';
    b.innerHTML = `<span class="gcb-ic">${inv.kind === 'video' ? svgVideo() : svgPhone()}</span><div class="gcb-tx"><b>${esc(inv.by)} started a ${inv.kind === 'video' ? 'video' : 'voice'} call</b><span>Tap Join to talk with the group</span></div><button class="btn primary sm" id="gcJoin" type="button">Join</button><button class="icon-btn" id="gcX" aria-label="Dismiss" type="button">${svgClose()}</button>`;
    const w = $('.msgs-wrap'); if (w) w.parentNode.insertBefore(b, w);
    $('#gcJoin').onclick = () => this.join(chat.id); $('#gcX').onclick = () => { this.invites.delete(chat.id); b.remove(); };
  },
  async join(gid){
    const inv = this.invites.get(gid); const chat = state.chats.get(gid); if (!inv || !chat) return; if (this.s || Call.s){ toast('You are already in a call'); return; }
    let stream; try{ stream = await this.media(inv.kind); }catch(e){ toast(Call.why(e)); return; }
    this.s = { gid, kind:stream.__audioOnly ? 'audio' : inv.kind, stream, peers:new Map(), startedAt:Date.now(), muted:false, camOff:false };
    this.invites.delete(gid); const b = $('.gc-banner'); if (b) b.remove();
    this.addPeer(inv.pid, inv.by); this.sig(chat, 'join'); this.ui(); this.loop();
  },
  addPeer(pid, name){
    const s = this.s; if (!s || pid === myPeerId()) return; let p = s.peers.get(pid);
    if (!p){ if (s.peers.size >= 5){ toast('Group calls work best with up to 6 people'); return; } p = { pid, name, stream:null, pc:null, senders:[], state:'connecting' }; s.peers.set(pid, p); }
    getRec(pid, name); Mesh.dial(pid); this.attach(p); this.ui(true);
  },
  dropPeer(pid){ const s = this.s; if (!s) return; const p = s.peers.get(pid); if (!p) return; const rec = state.peers.get(pid); if (rec && rec.pc) p.senders.forEach(x => { try{ rec.pc.removeTrack(x); }catch(e){} }); s.peers.delete(pid); this.ui(true); },
  attach(p){
    const s = this.s, rec = state.peers.get(p.pid); if (!s || !rec) return;
    if (!directOpen(rec) || !rec.pc){ p.state = 'connecting'; if (!rec.pc) Mesh.dial(p.pid); return; }
    if (p.pc === rec.pc) return;
    p.pc = rec.pc; p.senders = []; s.stream.getTracks().forEach(t => { try{ p.senders.push(rec.pc.addTrack(t, s.stream)); }catch(e){} }); p.state = p.stream ? 'live' : 'connecting';
  },
  loop(){ clearInterval(this.watch); this.watch = setInterval(() => { const s = this.s; if (!s) return; s.peers.forEach(p => { this.attach(p); const rec = state.peers.get(p.pid); const lost = !rec || !directOpen(rec); const st = lost ? 'reconnecting' : (p.stream ? 'live' : 'connecting'); if (st !== p.state){ p.state = st; this.ui(true); } }); const t = $('#gcTimer'); if (t) t.textContent = fmtDuration(Date.now() - s.startedAt); }, 1500); },
  onTrack(peerId, ev){
    const s = this.s; if (!s) return false; const p = s.peers.get(peerId); if (!p) return false;
    const st = ev.streams && ev.streams[0] ? ev.streams[0] : (p.stream || new MediaStream()); if (!ev.streams || !ev.streams[0]) st.addTrack(ev.track);
    p.stream = st; p.state = 'live'; ev.track.onunmute = () => this.ui(true); ev.track.onended = () => this.ui(true); this.ui(true); return true;
  },
  onLinkLost(pid){ const s = this.s; if (!s) return; const p = s.peers.get(pid); if (p){ p.state = 'reconnecting'; p.pc = null; this.ui(true); } },
  toggleMute(){ const s = this.s; if (!s) return; s.muted = !s.muted; s.stream.getAudioTracks().forEach(t => t.enabled = !s.muted); this.ui(true); },
  toggleCam(){ const s = this.s; if (!s) return; const v = s.stream.getVideoTracks(); if (!v.length){ toast('This call has no camera'); return; } s.camOff = !s.camOff; v.forEach(t => t.enabled = !s.camOff); this.ui(true); },
  leave(msg){
    const s = this.s; if (!s) return; const chat = state.chats.get(s.gid); clearInterval(this.watch); this.s = null;
    if (chat){ this.sig(chat, 'leave'); }
    s.peers.forEach(p => { const rec = state.peers.get(p.pid); if (rec && rec.pc) p.senders.forEach(x => { try{ rec.pc.removeTrack(x); }catch(e){} }); });
    s.stream.getTracks().forEach(t => t.stop()); const el = $('#gcallScreen'); if (el) el.remove(); document.body.classList.remove('in-call');
    if (msg) toast(msg);
  },
  ui(soft){
    const s = this.s; if (!s) return; const chat = state.chats.get(s.gid); const video = s.kind === 'video';
    let el = $('#gcallScreen'); if (!el){ el = document.createElement('div'); el.id = 'gcallScreen'; document.body.appendChild(el); document.body.classList.add('in-call'); soft = false; }
    const tiles = [{ me:true, name:'You', stream:s.stream, state:'live' }].concat(Array.from(s.peers.values()).map(p => ({ pid:p.pid, name:p.name, stream:p.stream, state:p.state })));
    el.dataset.n = String(tiles.length); el.className = video ? 'video' : 'audio';
    if (soft && $$('.gc-tile', el).length === tiles.length){
      tiles.forEach((t, i) => { const tl = $$('.gc-tile', el)[i]; const v = $('video', tl); if (v && t.stream && v.srcObject !== t.stream){ v.srcObject = t.stream; v.play && v.play().catch(() => {}); } tl.dataset.st = t.state; const lb = $('.gc-nm i', tl); if (lb) lb.textContent = t.state === 'live' ? '' : t.state === 'reconnecting' ? 'reconnecting' : 'connecting'; const hasV = !!(t.stream && t.stream.getVideoTracks().some(x => x.enabled && x.readyState === 'live' && !x.muted)); tl.classList.toggle('novid', !hasV || (t.me && s.camOff)); });
      const m = $('#gcMute'); if (m) m.classList.toggle('on', s.muted); const c = $('#gcCam'); if (c) c.classList.toggle('on', s.camOff); return;
    }
    el.innerHTML = `<div class="gc-top"><b>${esc(chat ? chat.name : 'Group call')}</b><span id="gcTimer">${fmtDuration(Date.now() - s.startedAt)}</span><span class="gc-n">${tiles.length} in call</span></div>
      <div class="gc-grid">${tiles.map(t => `<div class="gc-tile ${t.me ? 'me' : ''}" data-st="${t.state}"><video autoplay playsinline ${t.me ? 'muted' : ''}></video><div class="gc-av"><span class="avatar" style="background:${hue(t.pid || 'me')}">${esc(initials(t.name))}</span></div><div class="gc-nm">${esc(t.name)}<i>${t.state === 'live' ? '' : t.state === 'reconnecting' ? 'reconnecting' : 'connecting'}</i></div></div>`).join('')}</div>
      <div class="gc-bar"><button class="cs-btn ${s.muted ? 'on' : ''}" id="gcMute" type="button">${svgMicSmall()}<span>Mute</span></button>${video ? `<button class="cs-btn ${s.camOff ? 'on' : ''}" id="gcCam" type="button">${svgVideo()}<span>Camera</span></button>` : ''}<button class="cs-btn end" id="gcEnd" type="button">${svgHangup()}<span>Leave</span></button></div>`;
    $$('.gc-tile', el).forEach((tl, i) => { const t = tiles[i]; const v = $('video', tl); if (t.stream){ v.srcObject = t.stream; v.muted = !!t.me; v.play && v.play().catch(() => {}); } const hasV = !!(t.stream && t.stream.getVideoTracks().length); tl.classList.toggle('novid', !hasV || !video); });
    $('#gcMute').onclick = () => this.toggleMute(); const c = $('#gcCam'); if (c) c.onclick = () => this.toggleCam(); $('#gcEnd').onclick = () => this.leave('You left the call');
  }
};

/* ---------------- Pip activities ---------------- */
const Act = {
  timers:{},
  list:[
    { k:'trivia', n:'Trivia', d:'Five live questions with a score' },
    { k:'ttt', n:'Tic-tac-toe', d:'Play against Pip' },
    { k:'breathe', n:'Breathing', d:'A calm one-minute exercise' },
    { k:'focus', n:'Focus timer', d:'25 minutes, then a gentle alert' },
    { k:'story', n:'Story together', d:'Take turns writing a story', p:'Let us write a story together. Start with two sentences, then I will add the next two, and we keep taking turns. Ask me for the genre first.' },
    { k:'twenty', n:'Twenty questions', d:'Pip guesses what you are thinking of', p:'Let us play twenty questions. I will think of something and you ask yes or no questions. Keep count of the questions and tell me how many are left.' },
    { k:'riddle', n:'Riddles', d:'Pip keeps score', p:'Give me a riddle. Wait for my answer, tell me if I am right, and keep score across riddles.' },
    { k:'learn', n:'Teach me something', d:'A real fact, checked live', p:'Teach me one genuinely interesting thing from today. Look it up so it is accurate and cite the source.' }
  ],
  open(){ openSheet('Activities with Pip', this.list.map(a => ({ label:a.n, sub:a.d, fn:() => this.run(a) }))); },
  run(a){ if (a.p){ PipBot.send(a.p); return; } const chat = state.chats.get('bot-pip'); if (!chat) return; const m = { id:uid(), kind:'act', act:a.k, ts:Date.now(), mine:false, senderName:'Pip', st:{} };
    if (a.k === 'trivia'){ m.st = { loading:true, i:0, score:0, qs:[] }; this.loadTrivia(chat, m); }
    if (a.k === 'ttt') m.st = { b:Array(9).fill(''), over:'' };
    if (a.k === 'breathe') m.st = { run:false }; if (a.k === 'focus') m.st = { end:0, done:false };
    addLocalMessage('bot-pip', m); },
  async loadTrivia(chat, m){
    try{ const r = await fetch('https://opentdb.com/api.php?amount=5&type=multiple&encode=url3986'); const j = await r.json(); if (!j.results || !j.results.length) throw 0; const D = decodeURIComponent;
      m.st.qs = j.results.map(q => { const all = q.incorrect_answers.concat([q.correct_answer]).map(D); for (let i = all.length - 1; i > 0; i--){ const k = Math.floor(Math.random() * (i + 1)); [all[i], all[k]] = [all[k], all[i]]; } return { q:D(q.question), a:all, c:D(q.correct_answer), cat:D(q.category) }; }); m.st.loading = false;
    }catch(e){ m.st.loading = false; m.st.err = true; }
    if (state.view === 'chat') renderMessages();
  },
  html(m){
    const s = m.st || {}; const idx = m.id;
    if (m.act === 'trivia'){
      if (s.loading) return `<div class="act"><b>Trivia</b><span class="dots"><i></i><i></i><i></i></span></div>`;
      if (s.err) return `<div class="act"><b>Trivia</b><p>Could not load questions right now.</p><button class="btn ghost sm" data-act="retry-trivia" data-m="${esc(idx)}" type="button">Try again</button></div>`;
      if (s.i >= s.qs.length) return `<div class="act"><b>Trivia finished</b><p>You scored <b>${s.score} of ${s.qs.length}</b>.</p><button class="btn primary sm" data-act="again-trivia" type="button">Play again</button></div>`;
      const q = s.qs[s.i]; return `<div class="act"><small>${esc(q.cat || 'Trivia')} · Question ${s.i + 1} of ${s.qs.length}</small><p class="q">${esc(q.q)}</p><div class="ans">${q.a.map((a, k) => `<button type="button" data-act="trivia-ans" data-m="${esc(idx)}" data-k="${k}" class="${s.pick != null ? (a === q.c ? 'ok' : (s.pick === k ? 'no' : '')) : ''}" ${s.pick != null ? 'disabled' : ''}>${esc(a)}</button>`).join('')}</div>${s.pick != null ? `<button class="btn primary sm" data-act="trivia-next" data-m="${esc(idx)}" type="button">${s.i + 1 >= s.qs.length ? 'See score' : 'Next'}</button>` : ''}</div>`;
    }
    if (m.act === 'ttt'){
      return `<div class="act"><b>${s.over ? (s.over === 'x' ? 'You win' : s.over === 'o' ? 'Pip wins' : 'A draw') : 'Your move (X)'}</b><div class="ttt">${s.b.map((c, i) => `<button type="button" data-act="ttt" data-m="${esc(idx)}" data-k="${i}" ${c || s.over ? 'disabled' : ''}>${c === 'x' ? 'X' : c === 'o' ? 'O' : ''}</button>`).join('')}</div>${s.over ? `<button class="btn primary sm" data-act="again-ttt" type="button">New game</button>` : ''}</div>`;
    }
    if (m.act === 'breathe'){ return `<div class="act"><b>Breathe with Pip</b><div class="breath ${s.run ? 'run' : ''}" id="br-${esc(idx)}"><span id="brT-${esc(idx)}">${s.run ? 'Breathe in' : 'Ready'}</span></div><button class="btn ${s.run ? 'ghost' : 'primary'} sm" data-act="breathe" data-m="${esc(idx)}" type="button">${s.run ? 'Stop' : 'Start'}</button></div>`; }
    if (m.act === 'focus'){ const left = s.end ? Math.max(0, s.end - Date.now()) : 25 * 60000; return `<div class="act"><b>Focus timer</b><div class="clock" id="fc-${esc(idx)}">${s.done ? 'Time is up' : fmtDuration(left)}</div>${s.end && !s.done ? `<button class="btn ghost sm" data-act="focus-stop" data-m="${esc(idx)}" type="button">Cancel</button>` : `<button class="btn primary sm" data-act="focus" data-m="${esc(idx)}" type="button">Start 25 minutes</button>`}</div>`; }
    return '';
  },
  findM(id){ const chat = state.chats.get('bot-pip'); return chat && chat.messages.find(x => x.id === id); },
  ttWin(b){ const L = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]]; for (const l of L){ if (b[l[0]] && b[l[0]] === b[l[1]] && b[l[1]] === b[l[2]]) return b[l[0]]; } return b.every(x => x) ? 'd' : ''; },
  ttBest(b){ const mm = (bd, turn) => { const w = this.ttWin(bd); if (w === 'o') return 1; if (w === 'x') return -1; if (w === 'd') return 0; let best = turn === 'o' ? -2 : 2; for (let i = 0; i < 9; i++){ if (bd[i]) continue; bd[i] = turn; const v = mm(bd, turn === 'o' ? 'x' : 'o'); bd[i] = ''; best = turn === 'o' ? Math.max(best, v) : Math.min(best, v); } return best; };
    let bi = -1, bv = -2; for (let i = 0; i < 9; i++){ if (b[i]) continue; b[i] = 'o'; const v = mm(b, 'x'); b[i] = ''; if (v > bv){ bv = v; bi = i; } } return bi; },
  click(btn){
    const a = btn.dataset.act; const m = this.findM(btn.dataset.m); const chat = state.chats.get('bot-pip');
    if (a === 'again-trivia'){ this.run(this.list[0]); return; } if (a === 'again-ttt'){ this.run(this.list[1]); return; }
    if (!m) return; const s = m.st;
    if (a === 'retry-trivia'){ s.loading = true; s.err = false; renderMessages(); this.loadTrivia(chat, m); return; }
    if (a === 'trivia-ans'){ s.pick = +btn.dataset.k; if (s.qs[s.i].a[s.pick] === s.qs[s.i].c) s.score++; }
    if (a === 'trivia-next'){ s.i++; s.pick = null; }
    if (a === 'ttt'){ const k = +btn.dataset.k; if (s.b[k] || s.over) return; s.b[k] = 'x'; let w = this.ttWin(s.b); if (!w){ const o = this.ttBest(s.b); if (o >= 0) s.b[o] = 'o'; w = this.ttWin(s.b); } s.over = w === 'd' ? 'd' : w; }
    if (a === 'breathe'){ s.run = !s.run; clearInterval(this.timers[m.id]); if (s.run){ const ph = [['Breathe in', 4], ['Hold', 4], ['Breathe out', 6]]; let i = 0, left = ph[0][1]; this.timers[m.id] = setInterval(() => { left--; if (left <= 0){ i = (i + 1) % ph.length; left = ph[i][1]; } const t = $('#brT-' + m.id); if (t) t.textContent = ph[i][0]; }, 1000); } }
    if (a === 'focus'){ s.end = Date.now() + 25 * 60000; s.done = false; clearInterval(this.timers[m.id]); this.timers[m.id] = setInterval(() => { const left = s.end - Date.now(); const el = $('#fc-' + m.id); if (left <= 0){ clearInterval(this.timers[m.id]); s.done = true; edNotify('Pip', 'Focus time is up. Take a short break.', { tag:'focus', force:true }); toast('Focus time is up'); if (state.view === 'chat') renderMessages(); } else if (el) el.textContent = fmtDuration(left); }, 1000); }
    if (a === 'focus-stop'){ clearInterval(this.timers[m.id]); s.end = 0; }
    renderMessages();
  }
};
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && b.closest('.act')) Act.click(b); });

/* ---------------- Pip voice call ---------------- */
const PipCall = {
  on:false, phase:'idle', rec:null, muted:false, stopFlag:false, ctl:null, native:false, retries:0, partial:'',
  support(){ const SR = window.SpeechRecognition || window.webkitSpeechRecognition; return { stt:!!(SR || (window.DriftlineNative && DriftlineNative.startListening)), tts:'speechSynthesis' in window }; },
  start(){
    if (this.on) return; const sp = this.support();
    if (!sp.tts || !sp.stt){ toast(!sp.stt ? 'Voice calls need Chrome, Edge or Safari, or the Driftline Android app' : 'This browser cannot speak aloud'); return; }
    if (!navigator.onLine){ toast('You are offline'); return; }
    this.on = true; this.muted = false; this.stopFlag = false; this.retries = 0; this.ui();
    this.say('Hi, it is Pip. What is on your mind?');
  },
  end(){ this.on = false; this.stopFlag = true; try{ speechSynthesis.cancel(); }catch(e){} this.stopListen(); if (this.ctl) try{ this.ctl.abort(); }catch(e){} this.ctl = null; const el = $('#pipCall'); if (el) el.remove(); document.body.classList.remove('in-call'); this.phase = 'idle'; },
  setPhase(p, text){ this.phase = p; const el = $('#pipCall'); if (!el) return; el.dataset.p = p; $('#pcStat').textContent = text || ({ listening:'Listening', thinking:'Thinking', speaking:'Pip is talking', muted:'Muted' })[p] || ''; },
  ui(){
    document.body.classList.add('in-call'); const el = document.createElement('div'); el.id = 'pipCall'; el.dataset.p = 'idle';
    el.innerHTML = `<div class="pc-top"><b>Pip</b><span id="pcStat">Connecting</span></div><div class="pc-mid"><div class="pc-av">${pipLogoSvg(150)}<i></i><i></i></div><div class="pc-line" id="pcLine"></div></div>
      <div class="pc-bar"><button class="cs-btn" id="pcMute" type="button">${svgMicSmall()}<span>Mute</span></button><button class="cs-btn" id="pcSkip" type="button">${svgStop()}<span>Interrupt</span></button><button class="cs-btn end" id="pcEnd" type="button">${svgHangup()}<span>End</span></button></div>`;
    document.body.appendChild(el);
    $('#pcEnd').onclick = () => this.end();
    $('#pcMute').onclick = () => { this.muted = !this.muted; $('#pcMute').classList.toggle('on', this.muted); if (this.muted){ this.stopListen(); this.setPhase('muted'); } else if (this.phase === 'muted') this.listen(); };
    $('#pcSkip').onclick = () => { try{ speechSynthesis.cancel(); }catch(e){} if (this.phase === 'speaking'){ this.afterSpeak(); } };
  },
  line(t){ const el = $('#pcLine'); if (el) el.textContent = t; },
  pickVoice(){ const vs = speechSynthesis.getVoices(); if (!vs.length) return null; if (Settings.pipVoice){ const v = vs.find(x => x.name === Settings.pipVoice); if (v) return v; } const lang = (pipLangCode() || navigator.language || 'en-US').toLowerCase(); return vs.find(v => v.lang.toLowerCase() === lang && /natural|neural|google|enhanced/i.test(v.name)) || vs.find(v => v.lang.toLowerCase() === lang) || vs.find(v => v.lang.toLowerCase().indexOf(lang.slice(0, 2)) === 0) || null; },
  say(text){
    if (!this.on) return; this.stopListen(); this.setPhase('speaking'); this.line(text);
    const parts = String(text).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]*/g) || [text]; let i = 0; this.stopFlag = false;
    const next = () => { if (!this.on || this.stopFlag) return; if (i >= parts.length) return this.afterSpeak(); const u = new SpeechSynthesisUtterance(parts[i++].trim()); const v = this.pickVoice(); if (v){ u.voice = v; u.lang = v.lang; } u.rate = +Settings.pipRate || 1; u.onend = next; u.onerror = next; try{ speechSynthesis.speak(u); }catch(e){ this.afterSpeak(); } };
    try{ speechSynthesis.cancel(); }catch(e){} next();
  },
  afterSpeak(){ if (!this.on) return; if (this.muted) return this.setPhase('muted'); this.listen(); },
  listen(){
    if (!this.on || this.muted) return; this.setPhase('listening'); this.partial = ''; const sp = this.support();
    if (window.DriftlineNative && DriftlineNative.startListening && !(window.SpeechRecognition || window.webkitSpeechRecognition)){ this.native = true; window.__dlStt = (j) => this.onNative(j); try{ DriftlineNative.startListening(navigator.language || 'en-US'); }catch(e){} return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; const r = new SR(); this.rec = r; r.lang = pipLangCode() || navigator.language || 'en-US'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1; let finalText = '';
    r.onresult = (ev) => { clearTimeout(this._sil); this._sil = setTimeout(() => { try{ if (this.partial || finalText) r.stop(); }catch(e){} }, 850); let t = '', f = ''; for (let i = 0; i < ev.results.length; i++){ const x = ev.results[i]; if (x.isFinal) f += x[0].transcript; else t += x[0].transcript; } finalText = f; this.partial = (f + ' ' + t).trim(); this.line(this.partial); };
    r.onerror = (ev) => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed'){ toast('Microphone access is blocked. Allow it and call again.'); this.end(); } else if (ev.error === 'network'){ toast('Speech recognition lost its connection'); this.retries++; } };
    r.onend = () => { if (this.rec !== r) return; this.rec = null; if (!this.on || this.muted || this.phase !== 'listening') return; const t = (finalText || this.partial || '').trim(); if (t) this.turn(t); else if (this.retries < 6){ this.retries++; setTimeout(() => this.listen(), 250); } else { this.setPhase('muted', 'I cannot hear you. Tap Mute twice to try again.'); } };
    try{ r.start(); }catch(e){ setTimeout(() => this.listen(), 150); }
  },
  onNative(raw){ let j; try{ j = JSON.parse(raw); }catch(e){ return; } if (!this.on) return; if (j.type === 'partial'){ this.partial = j.text; this.line(j.text); } else if (j.type === 'final'){ this.native = false; if (j.text) this.turn(j.text); else this.listen(); } else if (j.type === 'error'){ this.native = false; if (j.code === 9){ toast('Microphone access is blocked'); this.end(); } else if (this.on && !this.muted) setTimeout(() => this.listen(), 500); } else if (j.type === 'end' && this.phase === 'listening' && !this.partial){ setTimeout(() => this.listen(), 300); } },
  stopListen(){ if (this.rec){ const r = this.rec; this.rec = null; try{ r.abort(); }catch(e){} } if (this.native && window.DriftlineNative){ try{ DriftlineNative.stopListening(); }catch(e){} this.native = false; } },
  async turn(text){
    this.retries = 0; this.setPhase('thinking'); this.line(text); this.stopListen(); this.ctl = new AbortController();
    clearTimeout(this._fill); this._fill = setTimeout(() => { if (this.on && this.phase === 'thinking'){ const f = ['Mm, one second.', 'Let me think.', 'Good question.', 'Okay.'][Math.floor(Math.random() * 4)]; try{ const u = new SpeechSynthesisUtterance(f); const v = this.pickVoice(); if (v){ u.voice = v; u.lang = v.lang; } u.rate = 1.1; speechSynthesis.speak(u); }catch(e){} } }, 1600);
    try{ const reply = await PipBot.voiceTurn(text, this.ctl.signal); clearTimeout(this._fill); if (!this.on) return; this.say(reply); }
    catch(e){ if (!this.on) return; if (navigator.onLine && !this._rt){ this._rt = 1; return setTimeout(() => { this._rt = 0; if (this.on) this.turn(text); }, 700); } this.say(navigator.onLine ? 'Say that once more for me?' : 'It looks like you went offline.'); }
  }
};
window.addEventListener('pagehide', () => { try{ PipCall.end(); GCall.leave(); }catch(e){} });
try{ speechSynthesis.getVoices(); }catch(e){}

/* ---------------- install sheet ---------------- */
async function openInstallSheet(){
  const ua = navigator.userAgent;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone || /DriftlineApp/.test(ua);
  const ios = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  const android = /android/i.test(ua);
  const inApp = /FBAN|FBAV|Instagram|MicroMessenger|TikTok|Snapchat|\bLine\/|; wv\)/i.test(ua);
  const steps = (a) => '<ol class="step-list">' + a.map(x => '<li>' + x + '</li>').join('') + '</ol>';
  const card = (t, inner, open) => '<details class="in-card"' + (open ? ' open' : '') + '><summary style="cursor:pointer;font-weight:800;padding:10px 0 4px">' + t + '</summary>' + inner + '</details>';
  const A = card('Android', (installEvt ? '<button class="btn primary" id="inNow" style="width:100%;justify-content:center;margin:8px 0">Install Driftline</button>' : '') + steps([
    'Open this page in <b>Chrome</b>. Inside Instagram, Facebook or another app, open its menu and choose <b>Open in browser</b> first.',
    'Tap the three dots, then <b>Install app</b>. If you only see <b>Add to Home screen</b>, use that.',
    'If Chrome shows both <b>Install</b> and <b>Create shortcut</b>, pick <b>Install</b>. A shortcut just opens a browser tab.',
    'If Chrome says <b>This app is already installed</b>, tap it. Driftline is already on this phone and opens as an app.'
  ]) + '<div class="step-note">Samsung Internet: menu, Add page to, Home screen. Firefox: menu, Install.</div>', android);
  const I = card('iPhone and iPad', steps([
    'Open this page in <b>Safari</b>.',
    'Tap the <b>Share</b> button (a square with an arrow, at the bottom or inside the three dots menu).',
    'Scroll down and tap <b>Add to Home Screen</b>.',
    'Leave <b>Open as Web App</b> on and tap <b>Add</b>.'
  ]) + '<div class="step-note">Open Driftline from its home screen icon, not from Safari. Call and message alerts only work from the home screen icon, on iOS 16.4 or later.</div>', ios);
  const D = card('Computer', steps([
    '<b>Chrome:</b> click the install icon at the right end of the address bar, or open the menu, Cast, save and share, <b>Install page as app</b>.',
    '<b>Edge:</b> open the menu, Apps, <b>Install this site as an app</b>.',
    '<b>Safari on Mac:</b> File, <b>Add to Dock</b>.'
  ]) + (installEvt && !android && !ios ? '<button class="btn primary" id="inNow" style="width:100%;justify-content:center;margin-top:8px">Install Driftline</button>' : ''), !android && !ios);
  let h = '';
  if (standalone) h += '<div class="in-card ok"><b>You are using the app</b><span>Version ' + APP_VERSION + '. It updates itself, nothing to download again.</span></div><button class="btn ghost" id="inChk" style="width:100%;justify-content:center">Check for updates</button>';
  else {
    if (inApp) h += '<div class="in-card ok"><b>Open this page in your browser first</b><span>You are inside another app, which cannot install Driftline. Copy the link below and open it in Chrome or Safari.</span></div>';
    h += (android ? A + I + D : ios ? I + A + D : D + A + I);
    h += '<div class="step-note">Once installed, the app updates itself. You never need to install it again.</div>';
    h += '<div style="display:flex;gap:8px;margin-top:12px"><button class="btn ghost" id="inCopy" style="flex:1;justify-content:center">' + (navigator.share ? 'Share link' : 'Copy link') + '</button></div>';
  }
  $('#modalRoot').innerHTML = '<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">' + svgClose() + '</button><div class="store-head"><img src="icon-192.png" alt=""><div><b>Get the Driftline app</b><br><span>Free, no store needed</span></div></div>' + h + '</div></div>';
  bindModalClose();
  $$('#inNow').forEach(n => { n.onclick = async () => { try{ installEvt.prompt(); await installEvt.userChoice; }catch(e){} installEvt = null; closeModal(); }; });
  const c = $('#inChk'); if (c) c.onclick = () => checkForUpdate(true);
  const cp = $('#inCopy'); if (cp) cp.onclick = async () => { const link = baseUrl(); if (navigator.share){ try{ await navigator.share({ title:'Driftline', url:link }); return; }catch(e){ if (e && e.name === 'AbortError') return; } } try{ await copyText(link); toast('Link copied'); }catch(e){ toast(link); } };
}
async function __oldInstallSheet(){
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone || /DriftlineApp/.test(navigator.userAgent);
  const ua = navigator.userAgent; const ios = /iphone|ipad|ipod/i.test(ua); const android = /android/i.test(ua); const mac = /macintosh/i.test(ua) && !ios; const win = /windows/i.test(ua);
  let apk = false; try{ const r = await fetch('downloads/Driftline.apk', { method:'HEAD', cache:'no-store' }); apk = r.ok; }catch(e){}
  const native = !!window.DriftlineNative;
  const block = (t, inner) => `<div class="in-card"><div class="field-label">${t}</div>${inner}</div>`;
  let h = '';
  if (standalone || native) h += `<div class="in-card ok"><b>You are using the installed app</b><span>Updates arrive automatically. You are on version ${APP_VERSION}.</span></div><button class="btn ghost" id="inChk" style="width:100%;justify-content:center">Check for updates</button>`;
  else {
    if (android) h += block('Android', `${apk ? `<a class="btn primary" href="downloads/Driftline.apk" download style="width:100%;justify-content:center;text-decoration:none">Download the APK</a><div class="step-note">Open the file once it downloads. If Android asks, allow installs from your browser for this one time.</div>` : ''}${installEvt ? '<button class="btn ghost" id="inNow" style="width:100%;justify-content:center;margin-top:8px">Install from Chrome</button>' : '<ol class="step-list"><li>Open the Chrome menu (three dots).</li><li>Choose <b>Install app</b>.</li></ol>'}`);
    else if (ios) h += block('iPhone and iPad', '<ol class="step-list"><li>Open this page in <b>Safari</b>.</li><li>Tap <b>Share</b>, then <b>Add to Home Screen</b>.</li><li>Open Driftline from your home screen.</li></ol>');
    else h += block(win ? 'Windows' : mac ? 'Mac' : 'Computer', `${installEvt ? '<button class="btn primary" id="inNow" style="width:100%;justify-content:center">Install Driftline</button>' : '<ol class="step-list"><li>Open this page in <b>Chrome</b> or <b>Edge</b>.</li><li>Click the install icon at the right end of the address bar, or open the menu and choose <b>Install Driftline</b>.</li></ol>'}<div class="step-note">Driftline opens in its own window with its own icon, like any other app.</div>`);
    h += `<div class="in-others"><span>Other devices</span><p>Android: ${apk ? 'download the APK above' : 'install from Chrome'} · iPhone and iPad: Safari, Share, Add to Home Screen · Windows, Mac and Linux: install from Chrome or Edge.</p></div>`;
  }
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button>
    <div class="store-head"><img src="icon-192.png" alt=""><div><b>Driftline</b><span>Claupen AI World</span><br><span>Chat, Biscly, Pip, calls and Crayon</span></div></div>
    <div class="store-facts"><div><b>Free</b>No ads</div><div><b>Online</b>Needs internet</div><div><b>Private</b>Sealed messages</div></div>${h}</div></div>`;
  bindModalClose();
  const n = $('#inNow'); if (n) n.onclick = async () => { installEvt.prompt(); try{ await installEvt.userChoice; }catch(e){} installEvt = null; closeModal(); };
  const c = $('#inChk'); if (c) c.onclick = () => checkForUpdate(true);
}

/* ---------------- FAQ ---------------- */
const FAQ_ITEMS = [
  { q:'How do I connect with someone?', a:'Open <b>New chat</b>. You can send your <b>link</b>, tell them your short <b>code</b>, or type their code or paste their link. You can also meet people in <b>Biscly</b> and tap Connect. When a link or code is used you are connected straight away and stay connected.' },
  { q:'What is Biscly?', a:'Biscly is Driftline\'s permanent public community, <b>Make Friends and Connect</b>. Everyone who uses Driftline is already in it. You see who is really online, chat with everyone, and send a connect request to anyone. They choose to accept. Biscly messages are public, so keep private details out.' },
  { q:'Do messages arrive if the other person is offline?', a:'Text messages do. If you are connected but they are away, the message waits in their sealed inbox for about 12 hours and arrives when they open Driftline. Photos, files and voice notes go straight between phones, so both of you need to be online for those.' },
  { q:'Are my chats private and saved?', a:'Direct messages are sealed with a key that only you and your contact share. Chat history is saved on this device only, and you can turn that off or erase it in <b>Settings, Messages</b>. Biscly is public by design.' },
  { q:'How do group chats and group calls work?', a:'Create a group and send its link. Everyone who opens the link joins. In a group, tap the phone or camera button to start a voice or video call. Others see a Join banner and notification. Group calls use direct connections and work best with up to 6 people. The host\'s Driftline needs to be open for messages to flow.' },
  { q:'Who is Pip and what can Pip do?', a:'Pip is Driftline\'s built-in AI assistant. Pip can answer questions, search the web and read pages live, draw pictures, set reminders, open parts of the app for you and explain how Driftline works. Tap the phone button in Pip\'s chat for a real voice call, or tap the sparkle for activities like trivia, tic-tac-toe, breathing and a focus timer.' },
  { q:'Why does Pip say voice calls are not supported?', a:'Voice calls with Pip need speech recognition and speech output. They work in Chrome, Edge and Safari and in the Driftline Android app. Some other browsers do not include speech recognition.' },
  { q:'What are Eddies?', a:'Eddies are AI characters you create. Give them a personality and abilities, chat alone or invite them into any chat, and mention them with @name. They remember what you tell them. Eddies use the AI engine chosen in Settings.' },
  { q:'What is Crayon?', a:'Crayon is Driftline\'s free entertainment hub: music, radio, videos, short clips, free books and games, all from open and legal sources. Save favourites to find them again.' },
  { q:'How do notifications work?', a:'Messages, calls, friend requests and Biscly mentions arrive in real time while Driftline is open or running in the background. They appear in the bell panel, and as system notifications once you allow them in <b>Settings, Notifications</b>. A fully closed app cannot receive anything until it is opened again, and then waiting messages arrive.' },
  { q:'Why does a contact show connecting?', a:'Driftline first tries a direct private line. If your network blocks it, text still travels through the sealed inbox and a relay, so messages keep flowing. Calls and files need the direct line, so wait a few seconds and try again.' },
  { q:'How do I delete, mute or block someone?', a:'Press and hold a chat in the list, or open the three dots in a chat. Delete removes the chat, Block ignores everything they send. You can undo blocks in <b>Settings, Contacts</b>. In Biscly the cross next to a name hides that person.' },
  { q:'How do I update Driftline?', a:'Updates download from the web automatically. When a new version is ready you will see an Update button. <b>Settings, About</b> shows your version and lets you check any time.' }
];

/* ===== p5: glue, overrides, logo, bell, offline bar, native bridge ===== */

/* Pip's original apple identity (an unbitten apple with a leaf; not any company's mark) */
let __pipGid = 0;
function pipLogoSvg(size, noId){
  const g = 'pg' + (++__pipGid), s = size || 40;
  return `<svg class="logo" ${noId ? '' : 'id="pipHeaderLogo"'} data-mood="idle" width="${s}" height="${s}" viewBox="0 0 100 100" aria-label="Pip">
    <defs><linearGradient id="${g}" x1="20%" y1="0%" x2="80%" y2="100%"><stop offset="0" stop-color="#6FB0FF"/><stop offset="1" stop-color="#1D5BFF"/></linearGradient></defs>
    <path d="M50 27C42 17 15 20 15 53c0 23 17 38 28 38 4 0 5-2 7-2s3 2 7 2c11 0 28-15 28-38 0-33-27-36-35-26z" style="fill:url(#${g});stroke:none"/>
    <path d="M30 40c2-6 7-10 13-11" stroke="#fff" stroke-opacity=".55" stroke-width="4" stroke-linecap="round" fill="none"/>
    <path d="M50 27c0-8-2-14-6-19" stroke="#7A4A1E" stroke-width="4.5" stroke-linecap="round" fill="none"/>
    <path d="M53 24c-1-11 8-18 21-18 0 12-8 20-21 18z" style="fill:#2EA84F"/>
    <g class="eyes"><circle cx="38" cy="58" r="5.4" fill="#fff"/><circle cx="62" cy="58" r="5.4" fill="#fff"/><circle cx="39" cy="59" r="2.8" fill="#10142A"/><circle cx="63" cy="59" r="2.8" fill="#10142A"/></g>
    <path d="M42 71c4 5 12 5 16 0" stroke="#fff" stroke-width="3.6" stroke-linecap="round" fill="none"/>
  </svg>`;
}
function pipAvatarHtml(px, st){
  return `<div class="avatar" style="width:${px}px;height:${px}px;background:var(--accent-soft);overflow:visible;position:relative;display:flex;align-items:center;justify-content:center">${pipLogoSvg(Math.round(px * .86), true)}<span class="status-dot ${st || 'connected'}"></span></div>`;
}

/* group forwarding that never sends a huge data URL in one frame */
function forwardGroup(chat, fromPeer, msg){
  const targets = Array.from(chat.memberIds).filter(pid => pid !== fromPeer);
  if (!targets.length) return;
  if (msg && msg.dataUrl){
    const b64 = (msg.dataUrl.split(',')[1]) || '';
    const meta = Object.assign({}, msg); delete meta.dataUrl; meta.type = 'file-start'; meta.fileId = msg.fileId || ('f' + uid());
    const mime = (msg.dataUrl.match(/^data:([^;,]+)/) || [])[1] || msg.mime || 'application/octet-stream';
    meta.mime = mime; meta.kind = msg.kind;
    (async () => {
      for (const pid of targets) sendToPeer(pid, meta);
      for (let i = 0; i < b64.length; i += FILE_CHUNK_SIZE){
        const d = b64.slice(i, i + FILE_CHUNK_SIZE);
        for (const pid of targets) sendToPeer(pid, { type:'file-chunk', fileId:meta.fileId, data:d });
        await new Promise(r => setTimeout(r, 0));
      }
      for (const pid of targets) sendToPeer(pid, { type:'file-end', fileId:meta.fileId });
    })();
    return;
  }
  const m = Object.assign({}, msg); if (!m.type || m.type === 'file-start') m.type = 'chat';
  targets.forEach(pid => sendToPeer(pid, m));
}

/* notifications: native app first, then the browser */
function edNotify(title, body, o){
  o = o || {};
  try{
    if (Settings.notify === false) return;
    if (!o.force && dlQuietNow()) return;
    if (!o.force && !document.hidden) return;
    if (o.chat && Meta.get(o.chat).muted) return;
    const N = window.DriftlineNative;
    if (N && N.notificationsAllowed && N.notificationsAllowed()){ N.notify(String(title || ''), String(body || '').slice(0, 160), o.chat || '', o.tag || 'driftline'); return; }
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const opt = { body:String(body || '').slice(0, 160), icon:'icon-192.png', badge:'badge-96.png', tag:o.tag || 'driftline', renotify:true, data:{ chat:o.chat || '' } };
    if (navigator.serviceWorker && navigator.serviceWorker.ready) navigator.serviceWorker.ready.then(r => r.showNotification(title, opt)).catch(() => {});
  }catch(e){}
}
async function edAskNotify(){
  const N = window.DriftlineNative;
  if (N && N.requestNotifications){
    try{ N.requestNotifications(); }catch(e){}
    await new Promise(r => setTimeout(r, 900));
    if (N.notificationsAllowed && N.notificationsAllowed()){ Settings.notify = true; saveSettings(); toast('Notifications are on'); return true; }
    toast('Allow notifications for Driftline in your phone settings'); return false;
  }
  if (!('Notification' in window)){ toast('This browser cannot show notifications.'); return false; }
  const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (p !== 'granted'){ toast('Notifications are blocked. Allow them in the site settings.'); return false; }
  Settings.notify = true; saveSettings(); try{ edSyncSW(); }catch(e){} toast('Notifications are on'); return true;
}
window.__dlOpenChat = function(id){ try{ if (id && state.chats.has(id)) setActiveChat(id); else showView('chats'); }catch(e){} };

/* header hooks: calls, activities, emoji, group calls */
function wireD3Header(chat){
  try{
    const on = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
    if (chat.type === 'bot'){ on('btnPipCall', () => PipCall.start()); on('btnPipAct', () => Act.open()); }
    if (chat.type === 'group'){ on('btnGAudio', () => GCall.start(chat, 'audio')); on('btnGVideo', () => GCall.start(chat, 'video')); GCall.banner(chat); }
    const eb = document.getElementById('btnEmoji'); if (eb && window.DL_EMOJI) eb.innerHTML = DL_EMOJI.render('smile', 22);
    if (eb && !document.getElementById('btnPoll')){ const pb = document.createElement('button'); pb.type = 'button'; pb.className = 'icon-btn'; pb.id = 'btnPoll'; pb.title = 'Create a poll'; pb.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M5 20V11M12 20V4M19 20v-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>'; eb.after(pb); pb.addEventListener('click', dlPollSheet); }
    on('btnEmoji', () => openEmojiPicker(txt => { const i = document.getElementById('composerInput'); if (i){ i.value += ':' + txt + ':'; i.focus(); i.dispatchEvent(new Event('input')); } }));
  }catch(e){ console.error('hdr', e); }
}

/* bell button, offline bar, theme sync for Crayon */
function D3init(){
  try{
    const bar = document.createElement('div'); bar.className = 'offline-bar'; bar.id = 'offlineBar'; bar.innerHTML = '<i></i><span>Offline. Messages send when you reconnect.</span>'; document.body.appendChild(bar);
    let barT = null; const upd = () => { clearTimeout(barT); document.documentElement.classList.toggle('is-offline', !navigator.onLine); if (!navigator.onLine){ bar.classList.add('show'); barT = setTimeout(() => bar.classList.remove('show'), 4200); } else bar.classList.remove('show'); };
    addEventListener('online', () => { upd(); try{ window.__dlKick(); }catch(e){} }); addEventListener('offline', upd); upd();
    const host = document.getElementById('navTheme');
    if (host && !document.getElementById('bellBtn')){
      const b = document.createElement('button'); b.className = 'icon-btn bell-btn'; b.id = 'bellBtn'; b.title = 'Notifications'; b.setAttribute('aria-label', 'Notifications');
      b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M6 17V11a6 6 0 0112 0v6l1.5 2h-15L6 17zM10 21h4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="bell-badge nbadge" hidden>0</span>';
      b.onclick = () => openNotifPanel();
      host.parentNode.insertBefore(b, host);
    }
    Notif.paint();
    (async () => {
      try{
        if (HAS_CRYPTO){
          const topic = await IK.topic(IK.mine());
          Hub.chan('inbox', [topic].concat(await dlOldTopics()), () => String(NETLS.get('dl.hubLast', 0) || '12h'), (m) => onInbox(m));
          if (hubOwner) Hub.start('inbox');
          setTimeout(() => { try{ Pair.publish(false); }catch(e){} }, 2500);
          setInterval(() => { try{ Pair.publish(false); }catch(e){} }, 30 * 60000);
        }
        Bis.init();
      }catch(e){ console.error('hub init', e); }
    })();
    setTimeout(() => { try{ History.load(); }catch(e){} }, 400);
    setInterval(() => { try{ History.tick(); }catch(e){} }, 3000);
    document.addEventListener('visibilitychange', () => { if (document.hidden) try{ History.save(); }catch(e){} });
    const pushTheme = () => { try{ const f = document.getElementById('bandFrame'); const a = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); if (f && f.contentWindow) f.contentWindow.postMessage({ type:'dl-theme', accent:a }, '*'); }catch(e){} };
    new MutationObserver(pushTheme).observe(document.documentElement, { attributes:true, attributeFilter:['data-accent', 'style', 'data-theme'] });
    window.__pushCrayonTheme = pushTheme;
    const ver = document.querySelector('[data-app-version]'); if (ver) ver.textContent = APP_VERSION;
  }catch(e){ console.error('D3init', e); }
}

/* Pip: product knowledge, tool fallback, app control */
function pipKB(){
  return '\n\nYou are also the built-in Driftline assistant. Driftline ' + APP_VERSION + ' is a private chat app: direct chats, groups, voice and video calls (group calls too), voice notes, files and photos, reactions with original Driftline emoji, Eddies (AI characters), Crayon (free music, radio, videos, books and games), and Biscly, a permanent public community where anyone can join and see who is online. It needs an internet connection and installs as an app on Android (APK), computers and iPhones (Share, then Add to Home Screen).'
  + ' Connecting: open New chat to get a one-time link, a short pairing code or a QR; the other person opens it once and you are connected, and it reconnects by itself. Groups use one link. Settings has toggles for notifications, Biscly, history, appearance, Pip voice. Messages go straight between phones when possible; otherwise they wait in a sealed inbox for up to about 12 hours. Voice calls with Pip need a browser with speech recognition (Chrome, Edge, Safari) or the Android app. Background push needs the app open or installed; there is no company server reading messages.'
  + ' To take an action in the app, reply with ONLY one line: OPEN: biscly, OPEN: settings, OPEN: crayon, OPEN: connect, OPEN: notifications, OPEN: faq, or OPEN: call. Actions you can also run with the same line: OPEN: dark, OPEN: light, OPEN: accent teal (ocean, teal, green, amber, coral, slate), OPEN: notifications off, OPEN: sounds off, OPEN: biscly off, OPEN: appear offline, OPEN: language Shona, OPEN: new group, OPEN: chat <contact name>, OPEN: clear history, OPEN: research <topic> (opens Explore and writes a sourced brief), OPEN: explore <topic>, OPEN: send <contact name>: <text>, OPEN: group <name>. Use them when the user asks you to open, go to, switch or change something in Driftline.';
}
function pipOpen(arg){
  const a = String(arg || '').toLowerCase().trim();
  try{
    if (/biscly|communit/.test(a)) showView('biscly');
    else if (/setting/.test(a)) showView('settings');
    else if (/crayon|music|radio|video/.test(a)){ const b = document.querySelector('.band-open'); if (b) b.click(); }
    else if (/connect|friend|invite|new chat/.test(a)) openConnectSheet();
    
    else if (/notif/.test(a)) openNotifPanel();
    else if (/faq|help/.test(a)) openFaqModal();
    else if (/call|voice/.test(a)) PipCall.start();
    else { const x = pipAct(arg); if (x) return x; return '\n(That place does not exist in Driftline. Say so briefly.)\n'; }
    return '\nThe app screen was opened for the user. Confirm in one short sentence.\n';
  }catch(e){ return '\n(Opening it failed. Say so briefly.)\n'; }
}
async function pipFetch(url, init){
  const models = [null, 'openai-fast', 'mistral'];
  let last;
  for (const mdl of models){
    try{
      let i = init;
      if (mdl){ const b = JSON.parse(init.body); b.model = mdl; i = Object.assign({}, init, { body:JSON.stringify(b) }); }
      const r = await fetch(url, i);
      if (r.ok || (r.status !== 429 && r.status < 500)) return r;
      last = r;
    }catch(e){ if (e && e.name === 'AbortError') throw e; last = null; }
  }
  if (last) return last;
  throw { status:0 };
}
(function(){ try{ const _h = edRenderHome; edRenderHome = function(main, arg){ _h(main, arg); try{ Feed.paint(document.getElementById('homeFeed')); }catch(e){} }; }catch(e){} })();

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('.react-open'); if (!b) return;
  const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages[+b.dataset.i]; if (!m) return;
  openEmojiPicker(id => reactTo(chat, m, id), { react:true });
});

/* ============ Biscly Eddies: anyone can bring an Eddy, mention it, and it chimes in ============ */
const BisEd = {
  mine: LS.get('dl.bisEddies', []), last: {}, busy: false, seen: new Set(),
  save(){ LS.set('dl.bisEddies', this.mine); },
  list(){ return this.mine.map(edById).filter(Boolean); },
  handle(e){ return String(e.handle || e.name || 'eddy').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'eddy'; },
  has(id){ return this.mine.indexOf(id) >= 0; },
  toggle(id){
    if (this.has(id)) this.mine = this.mine.filter(x => x !== id); else { if (this.mine.length >= 3){ toast('Up to 3 Eddies in Biscly'); return; } this.mine.push(id); }
    this.save(); this.publish(); this.paint($('#bisBody'));
  },
  publish(){
    if (Settings.bisOn === false || Settings.bisHide) return;
    this.list().forEach(e => { try{ Hub.pub(BIS_TOPIC, JSON.stringify({ t:'e', o:myPeerId(), k:myPeerId() + ':' + e.id, n:this.clean(e.name, 24), h:this.handle(e), b:this.clean(e.tagline || e.persona || '', 80), p:e.pal || null, a:(() => { const t = edThumbFor(e); return t && t.length < 2400 ? t : undefined; })() })); }catch(x){} });
  },
  clean: (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n),
  onPresence(o, j){
    const owner = Bis.clean(o.o, 40); if (!/^dl-[\w-]+$/.test(owner) || Mesh.isBlocked(owner)) return;
    const h = Bis.clean(o.h, 20).replace(/[^\w-]/g, ''); if (!h) return;
    const srv = (j.time || 0) * 1000 || Date.now();
    Bis.eddies.set(owner + ':' + h, { owner, h, n:Bis.clean(o.n, 24) || h, b:Bis.clean(o.b, 80), a:dlThumbOk(o.a) ? o.a : '', at:Math.max(srv - Bis.skew, 0) || Date.now(), mine:owner === myPeerId() });
    clearTimeout(this._p); this._p = setTimeout(() => { if (state.view === 'biscly' && Bis.tab === 'eddies') this.paint($('#bisBody')); }, 200);
  },
  online(){ const cut = Date.now() - 150000, out = []; Bis.eddies.forEach(e => { if (e.at > cut || e.mine && this.has(e.eid)) out.push(e); }); this.list().forEach(e => { if (!out.some(x => x.mine && x.h === this.handle(e))) out.push({ owner:myPeerId(), h:this.handle(e), n:e.name, b:e.tagline || '', a:edThumbFor(e), mine:true, at:Date.now() }); }); return out; },
  /* called for every new message from someone else */
  onChat(msg){
    if (Settings.bisOn === false || (msg.mine && !msg.ed && !msg.self)) return;
    if (msg.ed){ let streak = 0; for (let i = Bis.msgs.length - 1; i >= 0 && Bis.msgs[i].ed; i--) streak++; if (streak >= 3) return; }
    if (this.seen.has(msg.mid)) return; this.seen.add(msg.mid);
    if (Date.now() - msg.ts > 90000) return; // only live messages
    const low = msg.x.toLowerCase();
    this.list().forEach((e, i) => {
      const h = this.handle(e); if (msg.ed && msg.ed === h && msg.from === myPeerId()) return; const mentioned = new RegExp('@' + h + '(?![\\w-])', 'i').test(low);
      const gap = Date.now() - (this.last[e.id] || 0);
      const chime = !mentioned && !msg.self && msg.x.length > 14 && gap > (msg.ed ? 60000 : 120000) && Math.random() < (msg.ed ? 0.3 : 0.22);
      if (mentioned || chime) setTimeout(() => this.reply(e, msg, mentioned), (mentioned ? 1200 : 3500 + Math.random() * 5000) + i * 2500);
    });
  },
  async reply(e, msg, mentioned){
    if (this.busy && !mentioned) return; this.busy = true; this.last[e.id] = Date.now();
    try{
      const recent = Bis.msgs.slice(-14).map(m => ({ role: (m.ed === this.handle(e) && m.from === myPeerId()) ? 'assistant' : 'user', content: (m.ed ? m.n + ' (an Eddy)' : m.n) + ': ' + m.x }));
      const extra = 'You are chatting in Biscly, Driftline\'s public room where people meet and make friends. Messages arrive as "Name: text". Reply as yourself without a name prefix. Other Eddies are in the room too: work with them, build on their points instead of repeating them, and you may @mention a person or another Eddy by handle when it moves the talk forward. Keep it to one or two sentences. ' + (mentioned ? 'Someone mentioned you, so answer them directly and helpfully.' : 'Nobody asked you anything: only chime in if you have something warm, funny or useful to add to what was just said, like a friendly person in a room would.') + ' Keep it to one or two short sentences. Be kind, never share private info, never use commands like SEARCH or READ. If a sensible reply is not possible, answer with just: SKIP';
      const messages = [{ role:'system', content: edSystem(e, null, extra) }].concat(recent);
      if (messages[1] && messages[1].role !== 'user') messages.splice(1, 0, { role:'user', content:msg.n + ': ' + msg.x });
      let out = await edLLM({ messages, stream:false, temperature:0.9, model:e.model || undefined });
      out = edClean(String(out || '')).trim().replace(/^[\w' -]{1,24}:\s+/, '');
      if (!out || /^SKIP\b/i.test(out) || /^\s*(SEARCH|READ|IMAGE|REMIND|OPEN)\s*:/i.test(out)) return;
      await Bis.say(out.slice(0, 400), { n:e.name, h:this.handle(e), a:edThumbFor(e) });
    }catch(x){} finally { this.busy = false; }
  },
  paint(body){
    if (!body) return;
    const on = this.online(); const mine = EDS.list;
    const card = (e) => `<div class="bis-p">${dlAv(e.owner + e.h, e.n, e.a, 44)}<div class="nm"><b>${esc(e.n)} <span class="ed-tag">Eddy</span></b><span>@${esc(e.h)}${e.b ? ' · ' + esc(e.b) : ''}</span></div><button class="btn sm" data-ment="${esc(e.h)}">Mention</button></div>`;
    body.innerHTML = `<div class="bis-sec">Bring your Eddies to Biscly</div>` +
      (mine.length ? mine.map(e => `<div class="bis-p">${dlEdAv(e, 44)}<div class="nm"><b>${esc(e.name)}</b><span>@${esc(this.handle(e))}</span></div><button class="btn sm ${this.has(e.id) ? '' : 'primary'}" data-tg="${esc(e.id)}">${this.has(e.id) ? 'Remove' : 'Add'}</button></div>`).join('') : `<div class="bis-empty"><b>You have no Eddies yet</b><span>Create one and it can join the conversation here.</span><button class="btn primary sm" id="bisMakeEd">Create an Eddy</button></div>`) +
      `<div class="bis-note">Everyone can mention an Eddy with <b>@name</b>. Your Eddies run on your phone, so they answer while Driftline is open. They also join in naturally now and then.</div>` +
      `<div class="bis-sec">In the room now · ${on.length}</div>` + (on.length ? on.map(card).join('') : `<div class="bis-empty"><b>No Eddies yet</b><span>Add one of yours above.</span></div>`);
    $$('[data-tg]', body).forEach(b => b.onclick = () => this.toggle(b.dataset.tg));
    $$('[data-ment]', body).forEach(b => b.onclick = () => { Bis.tab = 'chat'; renderBiscly(true); const i = $('#bisIn'); if (i){ i.value = (i.value ? i.value.replace(/\s*$/, ' ') : '') + '@' + b.dataset.ment + ' '; i.focus(); } });
    const mk = $('#bisMakeEd'); if (mk) mk.onclick = () => showView('create');
  }
};

/* ============ Group settings: description, rules, picture, background ============ */
const GBG = [
  ['none', 'Default', ''],
  ['mist', 'Mist', 'linear-gradient(160deg,#dfe9f7,#eef4fb)'],
  ['ocean', 'Ocean', 'linear-gradient(160deg,#0f3d6e,#1b6fa8)'],
  ['forest', 'Forest', 'linear-gradient(160deg,#103a2c,#2a7a56)'],
  ['sand', 'Sand', 'linear-gradient(160deg,#f3e6cf,#e9d3ad)'],
  ['night', 'Night', 'linear-gradient(160deg,#10151f,#1d2738)'],
  ['sun', 'Sunrise', 'linear-gradient(160deg,#ffd9a0,#ffb36b)'],
  ['dots', 'Dots', 'radial-gradient(rgba(255,255,255,.14) 1.2px,transparent 1.4px) 0 0/18px 18px,linear-gradient(160deg,#16202e,#223049)']
];
function gsBgCss(gs){ if (!gs) return ''; if (gs.bgImg) return 'url(' + gs.bgImg + ') center/cover'; const b = GBG.find(x => x[0] === gs.bg); return b ? b[2] : ''; }
function gsShrink(file, max, q){
  return new Promise((res, rej) => { const r = new FileReader(); r.onerror = rej; r.onload = () => { const im = new Image(); im.onerror = rej; im.onload = () => {
    const k = Math.min(1, max / Math.max(im.width, im.height)); const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', q)); }; im.src = r.result; }; r.readAsDataURL(file); });
}
function gsBroadcast(chat){
  const gs = chat.gs || {};
  const pack = { type:'group-meta', groupId:chat.id, name:chat.name, avatarUrl:(chat.avatarUrl && chat.avatarUrl.length < 60000) ? chat.avatarUrl : '', gs:{ desc:gs.desc || '', rules:gs.rules || '', welcome:gs.welcome || '', bg:gs.bg || 'none', bgImg:(gs.bgImg && gs.bgImg.length < 90000) ? gs.bgImg : '' } };
  chat.memberIds.forEach(pid => { try{ sendToPeer(pid, pack); }catch(e){} });
}
function openGroupSettings(chat){
  closeSheet();
  const host = !!chat.isHost; const gs = Object.assign({ desc:'', rules:'', welcome:'', bg:'none', bgImg:'' }, chat.gs || {});
  const sc = document.createElement('div'); sc.className = 'sheet-scrim'; const sh = document.createElement('div'); sh.className = 'sheet'; sh.setAttribute('role', 'dialog');
  const av = chat.avatarUrl ? `<img class="gs-av" src="${esc(chat.avatarUrl)}" alt="">` : `<div class="gs-av"></div>`;
  sh.innerHTML = `<div class="grab"></div><h4 style="margin:0 0 4px">${host ? 'Group settings' : 'About this group'}</h4>
    ${host ? '' : '<div class="step-note">Only the group owner can change these. You can still pick your own background.</div>'}
    <div class="gs-sec"><h4>Picture and name</h4><div style="display:flex;gap:12px;align-items:center">${av}<div style="flex:1;display:grid;gap:8px"><input type="text" id="gsName" maxlength="40" value="${esc(chat.name)}" ${host ? '' : 'disabled'}>${host ? '<button class="btn ghost sm" id="gsPic" type="button">Change picture</button>' : ''}</div></div></div>
    <div class="gs-sec"><h4>Description</h4><textarea id="gsDesc" maxlength="240" placeholder="What is this group about?" ${host ? '' : 'disabled'}>${esc(gs.desc)}</textarea></div>
    <div class="gs-sec"><h4>Group rules</h4><textarea id="gsRules" maxlength="600" placeholder="One rule per line. Shown to everyone at the top of the chat." ${host ? '' : 'disabled'}>${esc(gs.rules)}</textarea></div>
    <div class="gs-sec"><h4>Welcome message for new members</h4><textarea id="gsWel" maxlength="240" placeholder="Say hi to new people" ${host ? '' : 'disabled'}>${esc(gs.welcome)}</textarea></div>
    <div class="gs-sec"><h4>Chat background</h4><div class="gs-bgs" id="gsBgs">${GBG.map(b => `<button type="button" data-bg="${b[0]}" title="${b[1]}" class="${!gs.bgImg && gs.bg === b[0] ? 'on' : ''}" style="background:${b[2] || 'var(--surface-2)'}"></button>`).join('')}<button type="button" id="gsBgPic" title="Your own picture" class="${gs.bgImg ? 'on' : ''}" style="background:var(--surface-2);font-size:20px;color:inherit">+</button></div></div>
    <div style="display:flex;gap:8px;margin-top:14px"><button class="btn ghost" id="gsX" type="button" style="flex:1">Cancel</button><button class="btn primary" id="gsOk" type="button" style="flex:1">Save</button></div>
    <input type="file" id="gsFile" accept="image/*" hidden>`;
  document.body.appendChild(sc); document.body.appendChild(sh); sc.onclick = closeSheet;
  const file = $('#gsFile', sh); let target = 'av';
  const pick = (t) => { target = t; file.value = ''; file.click(); };
  const pic = $('#gsPic', sh); if (pic) pic.onclick = () => pick('av');
  $('#gsBgPic', sh).onclick = () => pick('bg');
  file.onchange = async () => { const f = file.files[0]; if (!f) return; try{
    if (target === 'av'){ chat.avatarUrl = await gsShrink(f, 160, .8); chat.avatarCustom = true; const im = $('.gs-av', sh); if (im.tagName === 'IMG') im.src = chat.avatarUrl; else im.outerHTML = `<img class="gs-av" src="${chat.avatarUrl}" alt="">`; }
    else { gs.bgImg = await gsShrink(f, 720, .55); gs.bg = 'none'; $$('#gsBgs button', sh).forEach(x => x.classList.toggle('on', x.id === 'gsBgPic')); }
  }catch(e){ toast('Could not use that picture'); } };
  $$('#gsBgs [data-bg]', sh).forEach(b => b.onclick = () => { gs.bg = b.dataset.bg; gs.bgImg = ''; $$('#gsBgs button', sh).forEach(x => x.classList.toggle('on', x === b)); });
  $('#gsX', sh).onclick = closeSheet;
  $('#gsOk', sh).onclick = () => {
    if (host){ const n = $('#gsName', sh).value.trim(); if (n && n !== chat.name){ chat.name = n.slice(0, 40); chat.nameCustom = true; } gs.desc = $('#gsDesc', sh).value.trim(); gs.rules = $('#gsRules', sh).value.trim(); gs.welcome = $('#gsWel', sh).value.trim(); }
    chat.gs = gs; Mesh.saveGroups();
    if (host){ gsBroadcast(chat); chat.messages.push({ kind:'system', text:'Group settings were updated', ts:Date.now() }); }
    else { chat.gsMine = { bg:gs.bg, bgImg:gs.bgImg }; }
    closeSheet(); renderChatList(); renderChatMain(); toast('Saved');
  };
}
(function(){ try{
  const _r = renderMessages;
  renderMessages = function(){
    _r.apply(this, arguments);
    try{
      const box = $('#messages'); const chat = state.chats.get(state.activeChatId); if (!box || !chat || chat.type !== 'group') { if (box){ box.style.background = ''; } return; }
      const gs = chat.gs; const css = gsBgCss(chat.gsMine && (chat.gsMine.bg !== 'none' || chat.gsMine.bgImg) ? chat.gsMine : gs);
      box.style.background = css || ''; box.classList.toggle('chat-bg-custom', !!css);
      if (gs && (gs.desc || gs.rules) && !box.querySelector('.rules-card')){
        const d = document.createElement('div'); d.className = 'rules-card';
        d.innerHTML = (gs.desc ? `<div>${esc(gs.desc)}</div>` : '') + (gs.rules ? `<div style="margin-top:6px"><b>Rules</b><br>${esc(gs.rules).replace(/\n/g, '<br>')}</div>` : '');
        box.insertBefore(d, box.firstChild);
      }
    }catch(e){}
  };
}catch(e){} })();
try{ window.__dlDbg = { BisEd, Bis, EDS, edSave, openGroupSettings, showView }; }catch(e){}

/* ============ Pip: rescue, language, actions; reply jump ============ */
const PIP_LANGS = [['', 'Automatic (match me)', ''], ['en-US', 'English (US)', 'English'], ['en-GB', 'English (UK)', 'British English'], ['en-ZA', 'English (South Africa)', 'English'], ['en-NG', 'English (Nigeria)', 'English'], ['en-IN', 'English (India)', 'English'], ['sn', 'Shona', 'Shona (chiShona)'], ['nd', 'Ndebele', 'Ndebele'], ['zu-ZA', 'Zulu', 'isiZulu'], ['sw-KE', 'Swahili', 'Kiswahili'], ['af-ZA', 'Afrikaans', 'Afrikaans'], ['fr-FR', 'French', 'French'], ['pt-PT', 'Portuguese', 'Portuguese'], ['es-ES', 'Spanish', 'Spanish'], ['ar-SA', 'Arabic', 'Arabic'], ['hi-IN', 'Hindi', 'Hindi'], ['zh-CN', 'Chinese', 'Mandarin Chinese'], ['de-DE', 'German', 'German'], ['it-IT', 'Italian', 'Italian'], ['ja-JP', 'Japanese', 'Japanese']];
function pipLangCode(){ return Settings.pipLang || ''; }
function pipLangRule(){
  const c = pipLangCode(); const f = PIP_LANGS.find(x => x[0] === c);
  if (!c || !f) return '\n\nLanguage: reply in the language the user writes in, keeping their dialect and level of formality. You can write English, Shona, Ndebele, Zulu, Swahili, Afrikaans, French, Portuguese, Spanish, Arabic, Hindi, Chinese, German, Italian and Japanese.';
  return '\n\nLanguage: always reply in ' + f[2] + ' unless the user asks for another language. Use natural, correct wording for that language.';
}
const REASON_TXT = 'Listening skills: read the whole message and the recent conversation before answering, answer exactly what was asked first, then add one useful detail. If the request is ambiguous, make the most sensible assumption and say it in one short clause instead of interrogating. Mirror the person\'s language and level of formality. In voice calls keep replies to two or three short spoken sentences, no lists, no symbols, and invite the next step naturally. ' + '\n\nReasoning protocol: for anything non-trivial, silently work out what is really being asked, what you know, and what needs checking before you answer. Use your tools for anything current instead of guessing. Lead with the conclusion, then the key reasons. For maths or logic show the key steps. If two readings are possible, pick the likelier and say so in one short line. State uncertainty plainly.';
const PIP_PRO0 = '\n\nConduct: be professional, clear and complete. Always answer every message with a real reply; never go quiet, never say you will not respond. If you are unsure, give your best answer and say what is uncertain. If a request is unclear, ask one short clarifying question. You can also run actions for the user (see OPEN: commands).';
const STUDIO_TXT = '\n\nStudio rules. When asked to build a website, web app, game, tool or any code: write COMPLETE, working files, never placeholders, never "rest of the code here". Put each file in its own fenced block with the language and file name on the fence line, like ```html index.html or ```css style.css or ```js app.js. Default to ONE self-contained index.html (inline CSS and JS) unless the user asks for several files. Web design standard: mobile-first and responsive, semantic HTML, CSS variables for colour, spacing and type scale, one clear accent colour with strong contrast, generous spacing, rounded modern components, visible hover and focus states, subtle motion that respects prefers-reduced-motion, no overlapping or clipped elements, real believable copy (never lorem ipsum), inline SVG or CSS gradients instead of missing images, no external libraries unless the user asks (Google Fonts or cdnjs only if really needed), accessible labels and alt text, and working JavaScript for every button and form. For large projects write file by file in a sensible order and keep going until finished. After the code add at most two short lines on how to use it.';
const PIP_PRO = PIP_PRO0 + REASON_TXT + STUDIO_TXT;
async function pipRescue(){
  const last = window.__pipLast; if (!last) return '';
  let body; try{ body = JSON.parse(last.body); }catch(e){ return ''; }
  body.stream = false;
  for (const mdl of ['openai', 'openai-fast', 'mistral', 'llama']){
    try{
      body.model = mdl;
      const r = await fetch('https://text.pollinations.ai/openai', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body), signal:last.signal });
      if (!r.ok) continue;
      const j = await r.json(); const t = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (t && String(t).trim()) return String(t);
    }catch(e){ if (e && e.name === 'AbortError') return ''; }
  }
  return '';
}
/* Pip actions: OPEN: <what>. Returns a note for the model to confirm in one sentence. */
function pipAct(a){
  const txt = String(a || '').trim(), low = txt.toLowerCase();
  const ok = (m) => '\nDone: ' + m + '. Confirm to the user in one short sentence.\n';
  let m;
  if (/^(dark|light)( mode| theme)?$/.test(low) || /^theme\s+(dark|light|auto)/.test(low)){ const v = (low.match(/dark|light|auto/) || [])[0]; state.theme.mode = v; applyTheme(); return ok('theme set to ' + v); }
  if ((m = low.match(/^(?:accent|colou?r)\s+(ocean|teal|green|amber|coral|slate|blue|orange|red)/))){ const map = { blue:'ocean', orange:'amber', red:'coral' }; state.theme.accent = map[m[1]] || m[1]; applyTheme(); return ok('accent colour set to ' + state.theme.accent); }
  if ((m = low.match(/^(notifications?|sounds?|biscly)\s+(on|off)$/))){ const on = m[2] === 'on'; if (/notif/.test(m[1])){ Settings.nMsg = Settings.nCall = Settings.nFriend = Settings.nBis = on; } else if (/sound/.test(m[1])) Settings.sound = on; else Settings.bisOn = on; saveSettings(); try{ if (on && /biscly/.test(m[1])) Bis.presence(); renderChatList(); }catch(e){} return ok(m[1] + ' turned ' + m[2]); }
  if (/^appear offline|^hide( me)?$/.test(low)){ Settings.bisHide = true; saveSettings(); try{ Bis.presence(); }catch(e){} return ok('you now appear offline in Biscly'); }
  if (/^appear online|^show( me)?$/.test(low)){ Settings.bisHide = false; saveSettings(); try{ Bis.presence(); }catch(e){} return ok('you now appear online in Biscly'); }
  if ((m = txt.match(/^(?:language|lang)\s+(.+)$/i))){ const q = m[1].toLowerCase(); const f = PIP_LANGS.find(x => x[0] && (x[1].toLowerCase().indexOf(q) >= 0 || x[0].toLowerCase() === q)); if (/auto/.test(q)){ Settings.pipLang = ''; saveSettings(); return ok('language set to automatic'); } if (f){ Settings.pipLang = f[0]; saveSettings(); return ok('language set to ' + f[1]); } return '\n(That language is not on the list. Say so briefly.)\n'; }
  if (/^(new )?group/.test(low)){ openNewGroupModal(); return ok('the new group form opened'); }
  if (/^(chat|message|talk)\s+/.test(low)){
    const name = low.replace(/^(chat|message|talk)( to| with)?\s+/, '').trim(); let hit = null;
    state.chats.forEach(c => { if (!hit && c.id !== 'bot-pip' && String(c.name || '').toLowerCase().indexOf(name) >= 0) hit = c; });
    if (hit){ setActiveChat(hit.id); return ok('opened the chat with ' + hit.name); } return '\n(No chat matches that name. Say so briefly.)\n';
  }
  if (/^(clear|wipe)\s+history/.test(low)){ try{ History.wipe(); }catch(e){} return ok('saved history cleared'); }
  return null;
}
/* reply: jump to the quoted message */
document.addEventListener('click', (ev) => {
  const q = ev.target.closest && ev.target.closest('.quote[data-rid]'); if (q){ const el = document.querySelector('.msg-row[data-mid="' + CSS.escape(q.dataset.rid) + '"]'); if (el){ el.scrollIntoView({ block:'center', behavior:'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400); } return; }
  const b = ev.target.closest && ev.target.closest('.reply-open'); if (!b) return;
  const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages[+b.dataset.i]; if (!m) return;
  const t = m.text || (m.kind === 'audio' ? 'Voice message' : m.kind === 'image' ? 'Photo' : m.kind === 'file' ? (m.name || 'File') : '');
  chat.replyTo = { name: m.mine ? 'You' : (m.senderName || chat.name), text: String(t).slice(0, 90), mid: m.id }; showReplyBar(chat); const ci = $('#composerInput'); if (ci) ci.focus();
});

/* ============ Profile pictures everywhere (small thumbnails travel with presence and group messages) ============ */
function dlThumbOk(s){ return typeof s === 'string' && s.length < 16000 && /^data:image\/(jpeg|webp|png|svg\+xml);base64,[A-Za-z0-9+\/=]+$/.test(s); }
function dlAv(id, name, thumb, size, extra){
  const sz = size || 36;
  if (dlThumbOk(thumb)) return `<span class="avatar" style="width:${sz}px;height:${sz}px;background:none"><img src="${thumb}" alt="" style="width:100%;height:100%;border-radius:inherit;object-fit:cover">${extra || ''}</span>`;
  return `<span class="avatar" style="width:${sz}px;height:${sz}px;font-size:${Math.round(sz * 0.38)}px;background:${hue(id || name || 'x')}">${esc(initials(name))}${extra || ''}</span>`;
}
(function(){
  let lastUrl = null;
  async function make(){
    const url = state && state.profile && state.profile.avatarUrl; if (url === lastUrl) return; lastUrl = url;
    if (!url){ window.__myThumb = ''; return; }
    try{
      const img = new Image(); img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
      for (const [px, q] of [[64, 0.6], [48, 0.5], [40, 0.4]]){
        const c = document.createElement('canvas'); c.width = c.height = px; const x = c.getContext('2d');
        const s = Math.min(img.width, img.height); x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, px, px);
        const d = c.toDataURL('image/jpeg', q); if (d.length < 3200){ window.__myThumb = d; try{ Bis.presence(); }catch(e){} return; }
      }
      window.__myThumb = '';
    }catch(e){ window.__myThumb = ''; }
  }
  setInterval(make, 4000); setTimeout(make, 800);
})();

/* ============ Edit / delete for everyone, disappearing messages, polls ============ */
const TTLS = { get(id){ return (LS.get('dl.ttl', {}) || {})[id] || null; }, set(id, v){ const a = LS.get('dl.ttl', {}) || {}; if (v) a[id] = v; else delete a[id]; LS.set('dl.ttl', a); } };
const TTL_OPTS = [[0, 'Off'], [300, '5 minutes'], [3600, '1 hour'], [86400, '24 hours'], [604800, '7 days']];
const ttlName = s => (TTL_OPTS.find(x => x[0] === s) || [0, 'Off'])[1];
function dlSend(chat, kind, extra){ if (chat.type === 'direct' || chat.type === 'group') broadcastToChat(chat.id, Object.assign({ type:'chat', kind }, kind === 'prof' && window.__myThumbL ? { senderThumb:window.__myThumbL } : null, extra)); }
function dlApplyEdit(m, text){ m.text = String(text || '').slice(0, 20000); m.edited = true; }
function dlApplyRetract(m){ m.kind = 'text'; m.text = 'This message was deleted'; m.deleted = true; delete m.dataUrl; delete m.react; delete m.reply; delete m.opts; delete m.votes; delete m.streaming; }
function dlEditSheet(chat, m){
  closeSheet(); closeModal();
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Edit message</h3><p class="desc">Everyone in this chat will see the new text with an edited mark.</p><textarea class="inp" id="edTx" rows="4" maxlength="2000" style="width:100%;box-sizing:border-box"></textarea><div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" id="edNo" type="button">Cancel</button><button class="btn primary" id="edOk" type="button">Save</button></div></div></div>`;
  const tx = $('#edTx'); tx.value = m.text; tx.focus();
  $('#mClose').onclick = $('#edNo').onclick = closeModal;
  $('#edOk').onclick = () => { const v = tx.value.trim(); if (!v) return; dlApplyEdit(m, v); dlSend(chat, 'edit', { mid:m.id, text:v }); closeModal(); renderMessages(); renderChatList(); };
}
function dlMsgItems(chat, m, items){
  dlMsgExtra(chat, m, items);
  if (!m.mine || !m.id || (chat.type !== 'direct' && chat.type !== 'group') || m.deleted) return;
  if (m.kind === 'text' && !m.streaming) items.unshift({ label:'Edit', sub:'Change the text for everyone', fn: () => dlEditSheet(chat, m) });
  items.push({ label:'Delete for everyone', sub:'Removes it from everyone\'s chat.', danger:true, fn: () => { dlApplyRetract(m); dlSend(chat, 'retract', { mid:m.id }); renderMessages(); renderChatList(); toast('Deleted for everyone'); } });
}
function dlSetTtl(chat, s, remote, who){
  TTLS.set(chat.id, s ? { s, since: Date.now() } : null);
  chat.messages.push({ kind:'system', text: s ? (remote ? (who || 'Someone') + ' set messages to disappear after ' + ttlName(s) : 'Messages now disappear after ' + ttlName(s)) : (remote ? (who || 'Someone') + ' turned off disappearing messages' : 'Disappearing messages turned off'), ts:Date.now() });
  if (!remote) dlSend(chat, 'ttl', { s });
  if (state.activeChatId === chat.id) renderMessages(); renderChatList();
}
function dlChatItems(chat, items){
  const cur = (TTLS.get(chat.id) || {}).s || 0;
  items.unshift({ label:'View profile', fn: () => dlProfile(chat) }); dlChatExtra(chat, items);
  items.push({ label:'Disappearing messages', sub: cur ? 'On: ' + ttlName(cur) : 'Off', fn: () => openSheet('Disappearing messages', TTL_OPTS.map(o => ({ label:o[1] + (o[0] === cur ? '  (current)' : ''), fn: () => dlSetTtl(chat, o[0], false) }))) });
}
setInterval(() => {
  try{
    const all = LS.get('dl.ttl', {}) || {}; let changed = false; const now = Date.now();
    Object.keys(all).forEach(id => {
      const chat = state.chats.get(id); if (!chat) return; const t = all[id]; const before = chat.messages.length;
      chat.messages.forEach(m => { if (!m.exp && m.kind !== 'system' && (m.ts || 0) >= t.since) m.exp = (m.ts || now) + t.s * 1000; });
      chat.messages = chat.messages.filter(m => !m.exp || m.exp > now);
      if (chat.messages.length !== before){ changed = true; if (state.activeChatId === id) renderMessages(); }
    });
    if (changed) renderChatList();
  }catch(e){}
}, 4000);
function dlIncoming(chat, chatId, msg){
  if (!msg.mine){ try{ dlSeenSet(chat.id); }catch(e){} if (chat.type === 'direct' && dlThumbOk(msg.senderThumb) && !chat.avatarCustom && chat.avatarUrl !== msg.senderThumb){ chat.avatarUrl = msg.senderThumb; try{ Mesh.saveContact(chat.peerId, null, msg.senderThumb); }catch(e){} renderChatList(); if (chatId === state.activeChatId) renderChatMain(); } }
  if (msg.kind === 'status'){ if (chat.type === 'direct'){ const a = LS.get('dl.rstatus', {}) || {}; a[chat.id] = (msg.t || msg.e) ? { e:String(msg.e || '').slice(0, 12), t:String(msg.t || '').slice(0, 60) } : null; LS.set('dl.rstatus', a); renderChatList(); } return true; }
  if (msg.kind === 'prof') return true;
  if (msg.kind === 'eddies'){ if (chat.type === 'direct'){ chat.remoteEddies = (Array.isArray(msg.list) ? msg.list : []).slice(0, 6).map(r => ({ n:String(r.n || '').slice(0, 40), h:String(r.h || '').replace(/[^\w-]/g, '').slice(0, 30), av:dlThumbOk(r.av) ? r.av : '' })).filter(r => r.n && r.h); if (chatId === state.activeChatId) edRenderBar(chat); } return true; }
  const own = (tm) => tm && !tm.mine && (chat.type === 'direct' || !msg.senderName || tm.senderName === msg.senderName);
  const refresh = () => { if (chatId === state.activeChatId) renderMessages(); renderChatList(); };
  if (msg.kind === 'edit'){ const tm = chat.messages.find(x => x.id === msg.mid); if (own(tm) && tm.kind === 'text'){ dlApplyEdit(tm, msg.text); refresh(); } return true; }
  if (msg.kind === 'retract'){ const tm = chat.messages.find(x => x.id === msg.mid); if (own(tm)){ dlApplyRetract(tm); refresh(); } return true; }
  if (msg.kind === 'vote'){ const tm = chat.messages.find(x => x.id === msg.mid); if (tm && tm.kind === 'poll'){ const i = +msg.i; if (i >= 0 && i < tm.opts.length){ tm.votes = tm.votes || {}; tm.votes[String(msg.senderId || msg.senderName || 'x')] = i; refresh(); } } return true; }
  if (msg.kind === 'ttl'){ const s = TTL_OPTS.some(o => o[0] === +msg.s) ? +msg.s : 0; dlSetTtl(chat, s, true, msg.senderName); return true; }
  return false;
}
function dlPollHtml(m){
  const votes = m.votes || {}; const tot = Object.keys(votes).length; const mine = votes[state.profile.id];
  return `<div class="poll"><div class="pq">${esc(m.q)}</div>` + (m.opts || []).map((o, i) => { const n = Object.keys(votes).filter(k => votes[k] === i).length; const pc = tot ? Math.round(n * 100 / tot) : 0; return `<button type="button" class="poll-opt ${mine === i ? 'on' : ''}" data-mid="${esc(m.id)}" data-i="${i}"><span class="bar" style="width:${pc}%"></span><span class="lb">${esc(o)}</span><span class="ct">${n}</span></button>`; }).join('') + `<div class="pn">${tot} ${tot === 1 ? 'vote' : 'votes'}. Tap an option to vote or change your vote.</div></div>`;
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest && ev.target.closest('.poll-opt'); if (!b) return;
  const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages.find(x => x.id === b.dataset.mid); if (!m) return;
  m.votes = m.votes || {}; m.votes[state.profile.id] = +b.dataset.i; dlSend(chat, 'vote', { mid:m.id, i:+b.dataset.i }); renderMessages();
});
function dlPollSheet(){
  const chat = state.chats.get(state.activeChatId); if (!chat || (chat.type !== 'direct' && chat.type !== 'group')) return;
  closeSheet();
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Create a poll</h3><input class="inp" id="plQ" maxlength="120" placeholder="Ask a question" style="width:100%;box-sizing:border-box;margin-bottom:8px"><input class="inp pl-o" maxlength="60" placeholder="Option 1" style="width:100%;box-sizing:border-box;margin-bottom:8px"><input class="inp pl-o" maxlength="60" placeholder="Option 2" style="width:100%;box-sizing:border-box;margin-bottom:8px"><input class="inp pl-o" maxlength="60" placeholder="Option 3 (optional)" style="width:100%;box-sizing:border-box;margin-bottom:8px"><input class="inp pl-o" maxlength="60" placeholder="Option 4 (optional)" style="width:100%;box-sizing:border-box"><div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" id="plNo" type="button">Cancel</button><button class="btn primary" id="plOk" type="button">Send poll</button></div></div></div>`;
  $('#mClose').onclick = $('#plNo').onclick = closeModal; setTimeout(() => { const q = $('#plQ'); if (q) q.focus(); }, 50);
  $('#plOk').onclick = () => {
    const q = $('#plQ').value.trim(); const opts = $$('.pl-o').map(i => i.value.trim()).filter(Boolean);
    if (!q || opts.length < 2){ toast('Add a question and at least two options'); return; }
    const env = envelopeForChat(chat, { type:'chat', kind:'poll', q, opts }); routeOutgoing(chat, env);
    addLocalMessage(chat.id, { id:env.id, kind:'poll', q, opts, votes:{}, ts:env.ts, mine:true, senderName:'You' }); closeModal();
  };
}

/* ============ Eddy profile pictures travel with their messages ============ */
const _edT = {};
function edThumbFor(e){
  if (!e) return '';
  const key = (e.id || e.name) + '|' + (e.avatar ? e.avatar.length : 0) + '|' + (e.pal || 0);
  if (_edT[key] !== undefined) return _edT[key];
  if (!e.avatar){
    const p = PAL[(e.pal || 0) % PAL.length], ini = String(initials(e.name || 'E')).replace(/[<>&"]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p[0]}"/><stop offset="1" stop-color="${p[1]}"/></linearGradient></defs><circle cx="32" cy="32" r="32" fill="url(#g)"/><text x="32" y="42" font-size="27" font-weight="700" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif">${ini}</text></svg>`;
    return (_edT[key] = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg))));
  }
  _edT[key] = '';
  const img = new Image(); img.onload = () => { try{ for (const [px, q] of [[56, 0.55], [44, 0.45], [36, 0.35]]){ const c = document.createElement('canvas'); c.width = c.height = px; const x = c.getContext('2d'); const s = Math.min(img.width, img.height); x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, px, px); const d = c.toDataURL('image/jpeg', q); if (d.length < 3200){ _edT[key] = d; return; } } }catch(err){} };
  img.src = e.avatar; return '';
}
setInterval(() => { try{ (EDS.list || []).forEach(edThumbFor); }catch(e){} }, 5000);

/* ============ Explore bridge, more Pip actions, reasoning protocol ============ */
function dlExplore(q, research){
  const btn = document.getElementById('bandBtn') || document.querySelector('.band-btn'); if (!btn) return false; btn.click();
  const fr = document.getElementById('bandFrame'); const go = () => { try{ fr.contentWindow.postMessage({ type:'dl-explore', q, research:!!research }, '*'); }catch(e){} };
  setTimeout(go, 700); setTimeout(go, 2200); if (fr) fr.addEventListener('load', () => setTimeout(go, 400), { once:true });
  return true;
}
(function(){
  const base = pipAct;
  pipAct = function(a){
    const txt = String(a || '').trim(); let m;
    if ((m = txt.match(/^(research|explore|find|look up)\s+(.{2,120})$/i))){ dlExplore(m[2], /^research/i.test(m[1])); return '\nDone: opened Explore in Crayon for "' + m[2] + '"' + (/^research/i.test(m[1]) ? ' and started a sourced research brief' : '') + '. Tell the user in one short sentence.\n'; }
    if ((m = txt.match(/^crayon\s*(.*)$/i))){ dlExplore(m[1], false); return '\nDone: opened Crayon. Confirm in one short sentence.\n'; }
    if ((m = txt.match(/^send\s+(.+?)\s*:\s*([\s\S]{1,2000})$/i))){ const nm = m[1].toLowerCase(); let hit = null; state.chats.forEach(c => { if (!hit && c.id !== 'bot-pip' && (c.type === 'direct' || c.type === 'group') && String(c.name || '').toLowerCase().indexOf(nm) >= 0) hit = c; }); if (!hit) return '\n(No chat matches that name. Say so briefly.)\n'; sendTextMessage(hit.id, m[2].trim()); return '\nDone: sent the message to ' + hit.name + '. Confirm in one short sentence.\n'; }
    if ((m = txt.match(/^group\s+(.{1,40})$/i))){ openNewGroupModal(); setTimeout(() => { const i = document.querySelector('#modalRoot input[type="text"], #modalRoot input:not([type])'); if (i){ i.value = m[1]; i.dispatchEvent(new Event('input', { bubbles:true })); } }, 150); return '\nDone: opened the new group form with the name "' + m[1] + '". The user taps Create to finish. Say so in one short sentence.\n'; }
    return base(a);
  };
})();

/* ============ Service check (real requests) and what's new ============ */
const SVC = [
  ['Messaging relay (ntfy)', () => Hub.base + '/v1/health'],
  ['Pip and Eddies (Pollinations)', () => 'https://text.pollinations.ai/models'],
  ['Wikipedia', () => 'https://en.wikipedia.org/api/rest_v1/'],
  ['TV search (TVMaze)', () => 'https://api.tvmaze.com/search/shows?q=a'],
  ['Music (Audius)', () => 'https://api.audius.co/v1/tracks/trending?limit=1&app_name=driftline'],
  ['Radio (Radio Browser)', () => 'https://de1.api.radio-browser.info/json/stats'],
  ['Internet Archive', () => 'https://archive.org/advancedsearch.php?q=a&rows=1&output=json'],
  ['Books (Open Library)', () => 'https://openlibrary.org/search.json?q=a&limit=1&fields=key']
];
async function dlHealth(){
  closeModal(); $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Service check</h3><p class="desc">Real requests from this device to each service Driftline uses.</p><div id="svcList">${SVC.map((s, i) => `<div class="svc-row" id="svc${i}"><span>${esc(s[0])}</span><b>checking…</b></div>`).join('')}</div><p class="desc" id="svcNote"></p></div></div>`;
  $('#mClose').onclick = closeModal; let bad = 0;
  await Promise.all(SVC.map(async (s, i) => { const t0 = performance.now(); const c = new AbortController(); const to = setTimeout(() => c.abort(), 8000); let ok = false;
    try{ const r = await fetch(s[1](), { signal:c.signal, cache:'no-store' }); ok = r.ok; }catch(e){} clearTimeout(to);
    const el = $('#svc' + i + ' b'); if (!el) return; el.textContent = ok ? 'Working · ' + Math.round(performance.now() - t0) + ' ms' : 'Not reachable'; el.className = ok ? 'ok' : 'no'; if (!ok) bad++; }));
  const n = $('#svcNote'); if (n) n.textContent = bad ? bad + ' service' + (bad > 1 ? 's' : '') + ' did not answer. That part may be blocked by your network or down for a moment. Driftline retries automatically.' : 'Everything answered.';
}
function dlWhatsNew(){
  closeModal(); const items = [['Explore and research', 'Search TV, movies, music, anime, books and Wikipedia at once, then tap Research for a sourced, reasoned brief.'], ['Pip does things', 'Ask Pip to switch theme, open Explore, send a message, start a group or change language.'], ['Messages you control', 'Edit, delete for everyone, reply with jump-back, polls and disappearing messages.'], ['Biscly together', 'Eddies now work with each other and with people, and show profile pictures.'], ['Faster linking', 'Open a link or enter a code on one phone and the chat appears on both.'], ['New emojis', 'Redrawn so none are cut off.']];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div style="margin-top:12px;text-align:right"><button class="btn primary" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal;
}
setTimeout(() => { try{ const seen = LS.get('dl.seenVer', ''); if (seen && seen !== APP_VERSION && !document.getElementById('modalRoot').innerHTML.trim()) dlWhatsNew(); LS.set('dl.seenVer', APP_VERSION); }catch(e){} }, 4500);

/* ============ Contacts: shared profile pictures, Active now, profile card, last seen ============ */
function dlRel(ts){ if (!ts) return ''; const s = Math.max(1, Math.round((Date.now() - ts) / 1000)); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' d ago'; }
function dlSeenGet(id){ return (LS.get('dl.seen', {}) || {})[id] || 0; }
function dlSeenSet(id){ const a = LS.get('dl.seen', {}) || {}; if (Date.now() - (a[id] || 0) < 30000) return; a[id] = Date.now(); LS.set('dl.seen', a); }
function dlOnline(chat){ if (chat.type !== 'direct') return false; const p = state.peers.get(chat.peerId); return !!(p && (p.status === 'connected' || directOpen(p) || relayAlive(p))) || (Date.now() - dlSeenGet(chat.id) < 300000); }
function dlHubLabel(peerId, conn){ const id = 'd-' + peerId; const t = dlSeenGet(id); const hub = window.__hubSt === 'online'; if (t && Date.now() - t < 300000) return 'Online'; if (t) return 'Last seen ' + dlRel(t); return hub ? (conn ? 'Ready' : 'Away. Messages deliver when they are back') : 'Connecting...'; }
function dlEddyList(chat){ return (chat.eddies || []).map(edById).filter(Boolean).slice(0, 6).map(e => ({ n:e.name, h:edHandle(e), av:edThumbFor(e) || '' })); }
function dlShareEddies(chat){ if (chat.type === 'direct') dlSend(chat, 'eddies', { list: dlEddyList(chat) }); }
function dlStatusText(chat){
  if (chat.type === 'group') return (chat.memberIds ? chat.memberIds.size + 1 : 1) + ' members';
  if (dlOnline(chat)) return 'Online now';
  const rs = (LS.get('dl.rstatus', {}) || {})[chat.id]; if (rs && rs.t && dlOnline(chat)) return rs.t;
  const t = dlSeenGet(chat.id); return t ? 'Last seen ' + dlRel(t) : 'Away. Messages are delivered when they are back';
}
function dlActiveStrip(chats){
  const ms = dlMyStatus(); const pill = `<button type="button" id="myStatusBtn" class="my-status"><i></i><span>${ms && ms.t ? esc(ms.t) : 'Set your status'}</span></button>`;
  const on = chats.filter(c => c.type === 'direct' && dlOnline(c)); if (!on.length) return `<div class="act-strip">${pill}</div>`;
  return `<div class="act-strip">${pill}<div class="act-title">Active now</div><div class="act-row">${on.map(c => `<button type="button" class="act-av" data-chat="${esc(c.id)}"><span class="avatar" style="background:${colorFor(c.id)};width:52px;height:52px;position:relative">${avatarInner(c.name, c.avatarUrl, false)}<span class="status-dot connected"></span></span><span class="nm">${esc(String(c.name).split(' ')[0])}</span></button>`).join('')}</div></div>`;
}
function dlProfile(chat){
  closeSheet(); closeModal(); const isG = chat.type === 'group'; const ttl = (TTLS.get(chat.id) || {}).s || 0;
  const media = chat.messages.filter(m => m.kind === 'image' || m.kind === 'audio' || m.kind === 'file').length; const total = chat.messages.filter(m => m.kind !== 'system').length;
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal prof"><button class="icon-btn close-x" id="mClose">${svgClose()}</button>
    <div class="prof-top"><div class="avatar prof-av ${isG ? 'group' : ''}" style="background:${colorFor(chat.id)}">${avatarInner(chat.name, chat.avatarUrl, isG)}</div><h3>${esc(chat.name)}</h3><div class="prof-st ${dlOnline(chat) ? 'on' : ''}">${esc(dlStatusText(chat))}</div></div>
    <div class="prof-acts"><button type="button" id="pfMsg"><b>Chat</b></button>${isG ? '<button type="button" id="pfGA"><b>Group call</b></button>' : '<button type="button" id="pfA"><b>Voice</b></button><button type="button" id="pfV"><b>Video</b></button>'}<button type="button" id="pfMore"><b>More</b></button></div>
    <div class="prof-info"><div><span>Messages</span><b>${total}</b></div><div><span>Photos, voice and files</span><b>${media}</b></div><div><span>Disappearing</span><b>${ttl ? esc(ttlName(ttl)) : 'Off'}</b></div><div><span>${isG ? 'Created by' : 'Connection'}</span><b>${isG ? (chat.isHost ? 'You' : 'Group host') : (dlOnline(chat) ? 'Live' : 'Store and forward')}</b></div></div></div></div>`;
  $('#mClose').onclick = closeModal; $('#pfMsg').onclick = () => { closeModal(); setActiveChat(chat.id); };
  $('#pfMore').onclick = () => { closeModal(); openChatSheet(chat); };
  if (!isG){ $('#pfA').onclick = () => { closeModal(); setActiveChat(chat.id); requestCall(chat.peerId, 'audio'); }; $('#pfV').onclick = () => { closeModal(); setActiveChat(chat.id); requestCall(chat.peerId, 'video'); }; }
  else $('#pfGA').onclick = () => { closeModal(); setActiveChat(chat.id); try{ GCall.start(chat, false); }catch(e){ toast('Open the group and tap the call button'); } };
}
document.addEventListener('click', (ev) => {
  const a = ev.target.closest && ev.target.closest('.act-av'); if (a){ ev.stopPropagation(); setActiveChat(a.dataset.chat); return; }
  const av = ev.target.closest && ev.target.closest('.chat-row:not(.bis-row) .avatar'); if (!av) return;
  const chat = state.chats.get(av.closest('.chat-row').dataset.chat); if (!chat || (chat.type !== 'direct' && chat.type !== 'group')) return;
  ev.stopPropagation(); ev.preventDefault(); dlProfile(chat);
}, true);
(function(){
  let sentKey = LS.get('dl.thumbSent', '');
  setInterval(() => { try{ const t = window.__myThumb || ''; const k = t ? t.length + t.slice(-24) : ''; if (!k || k === sentKey) return; sentKey = k; LS.set('dl.thumbSent', k); state.chats.forEach(c => { if (c.type === 'direct') dlSend(c, 'prof', {}); }); }catch(e){} }, 6000);
  setInterval(() => { try{ if (state.view === 'chat') renderChatList(); }catch(e){} }, 20000);
})();

/* v4.2: tap a partner's Eddy chip to mention it; touch devices hide desktop-only hints */
document.addEventListener('click', (ev) => { const c = ev.target.closest && ev.target.closest('.chip[data-rh]'); if (!c) return; const i = $('#composerInput'); if (!i) return; i.value = (i.value ? i.value.replace(/\s*$/, ' ') : '') + '@' + c.dataset.rh + ' '; i.focus(); autoGrow(i); const s = $('#btnSend'); if (s) s.disabled = false; });
(function(){ const mq = matchMedia('(pointer:coarse)'); const set = () => document.documentElement.classList.toggle('is-touch', mq.matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || innerWidth < 700); set(); addEventListener('resize', set); })();
/* fallback initials picture so contacts always show a real avatar */
(function(){ const old = window.__thumbFallback; setInterval(() => { try{ if (window.__myThumb || !state.profile.name) return; const n = state.profile.name.trim(); const ini = (n.split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase().replace(/[<>&]/g, ''); const acc = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#2563EB').trim() || '#2563EB'; const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="' + acc + '"/><text x="32" y="42" font-family="Arial" font-weight="700" font-size="28" text-anchor="middle" fill="#fff">' + ini + '</text></svg>'; const d = 'data:image/svg+xml;base64,' + btoa(svg); if (dlThumbOk(d) && !state.profile.avatarUrl) window.__myThumb = d; }catch(e){} }, 5000); })();

/* v4.4: grouped messages, bottom tab bar (phones), shareable status */
(function(){
  function group(){ const rows = document.querySelectorAll('#messages .msg-row'); let prev = null;
    rows.forEach(r => { const same = prev && prev.dataset.sn && prev.dataset.sn === r.dataset.sn && Math.abs((+r.dataset.ts || 0) - (+prev.dataset.ts || 0)) < 300000 && !r.querySelector('.quote');
      r.classList.toggle('cont', !!same); r.classList.toggle('cont-next', false); if (same) prev.classList.add('cont-next'); prev = r; }); }
  const bind = () => { const box = document.getElementById('messages'); if (!box || box.__g) return; box.__g = 1; new MutationObserver(group).observe(box, { childList:true, subtree:false }); group(); };
  setInterval(bind, 800);
  const tabs = [['home','Home','M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],['chats','Chats','M4 5h16v11H9l-5 4z'],['biscly','Biscly','M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'],['crayon','Explore','M5 4h14v16H5zM9 9l6 3-6 3z'],['settings','You','M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.4 3.6-8 8-8s8 3.6 8 8']];
  const bar = document.createElement('nav'); bar.id = 'tabBar'; bar.setAttribute('aria-label', 'Main');
  bar.innerHTML = tabs.map(x => `<button type="button" data-tb="${x[0]}"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${x[2]}"/></svg><span>${x[1]}</span><i class="tb-dot"></i></button>`).join('');
  document.body.appendChild(bar);
  bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.tb;
    if (k === 'crayon'){ const c = document.querySelector('.band-btn'); if (c) c.click(); return; }
    if (k === 'chats'){ if (state.view === 'chat') { state.view = 'home'; } document.body.classList.add('nav-open', 'chats-page'); dlChatsPage(); return; }
    document.body.classList.remove('nav-open', 'chats-page'); const n = document.querySelector('.rail [data-nav="' + k + '"]'); if (n) n.click(); });
  function sync(){ const inChat = state.view === 'chat' && state.activeChatId; const modal = document.querySelector('#modalRoot .overlay'); const ae = document.activeElement || {}; const kb = window.visualViewport ? (window.visualViewport.height < window.innerHeight * 0.82) : true; const typing = kb && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && /^(text|search|email|url|tel|password|number|)$/i.test(ae.type || '')) || ae.isContentEditable);
    if (!document.body.classList.contains('nav-open')) document.body.classList.remove('chats-page'); document.body.classList.toggle('show-tabs', !inChat && !modal && !typing && (!document.body.classList.contains('nav-open') || document.body.classList.contains('chats-page')));
    const unread = [...state.chats.values()].reduce((a, c) => a + (c.unread || 0), 0); const d = bar.querySelector('[data-tb="chats"] .tb-dot'); if (d) d.style.display = unread ? 'block' : 'none';
    bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tb === (document.body.classList.contains('chats-page') ? 'chats' : state.view === 'biscly' ? 'biscly' : state.view === 'settings' ? 'settings' : 'home'))); }
  setInterval(sync, 350);
})();

/* ===== v4.5: pins, stars, search, media, status, drafts ===== */
function dlSnip(m){ return m.kind === 'text' ? String(m.text || '').slice(0, 90) : ({ image:'Photo', audio:'Voice message', file:m.name || 'File' }[m.kind] || 'Message'); }
function dlStore(kind){ return LS.get('dl.' + kind, {}) || {}; }
function dlKey(m){ return m.id || String(m.ts); }
function dlHas(kind, chat, m){ return (dlStore(kind)[chat.id] || []).some(x => x.k === dlKey(m)); }
function dlToggle(kind, chat, m){ const all = dlStore(kind), l = all[chat.id] || [], k = dlKey(m), i = l.findIndex(x => x.k === k);
  if (i >= 0) l.splice(i, 1); else { l.push({ k, t:dlSnip(m), ts:m.ts || 0, n:m.mine ? 'You' : (m.senderName || chat.name) }); if (kind === 'pins' && l.length > 5) l.shift(); }
  all[chat.id] = l; LS.set('dl.' + kind, all); dlPinBar(true); toast(kind === 'pins' ? (i >= 0 ? 'Unpinned' : 'Pinned to the top') : (i >= 0 ? 'Star removed' : 'Starred')); }
function dlJump(k){ const el = document.querySelector('.msg-row[data-mid="' + CSS.escape(k) + '"]') || document.querySelector('.msg-row[data-ts="' + CSS.escape(k) + '"]'); if (!el){ toast('That message is no longer in this chat'); return; } el.scrollIntoView({ block:'center', behavior:'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); }
function dlMsgExtra(chat, m, items){ if (m.kind === 'system' || m.kind === 'mem' || m.kind === 'err' || m.streaming) return;
  items.push({ label:'Remind me about this', fn: () => dlRemSheet(chat, m) });
  items.push({ label: dlHas('pins', chat, m) ? 'Unpin' : 'Pin to top', fn: () => dlToggle('pins', chat, m) });
  items.push({ label: dlHas('stars', chat, m) ? 'Remove star' : 'Star', fn: () => dlToggle('stars', chat, m) }); }
function dlListSheet(title, kind, chat){ const l = (dlStore(kind)[chat.id] || []).slice().reverse(); if (!l.length){ toast(kind === 'pins' ? 'Nothing pinned yet. Open a message menu and tap Pin.' : 'No starred messages yet.'); return; }
  openSheet(title, l.map(x => ({ label:x.t || 'Message', sub:x.n + ' · ' + dlRel(x.ts), fn: () => setTimeout(() => dlJump(x.k), 150) }))); }
function dlSearchChat(chat){ closeSheet(); closeModal();
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal srch"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Search in ${esc(chat.name)}</h3><input class="text-input" id="dsQ" placeholder="Type a word or phrase" autocomplete="off"><div id="dsR" class="ds-res"></div></div></div>`;
  $('#mClose').onclick = closeModal; const q = $('#dsQ'); q.focus();
  q.oninput = () => { const v = q.value.trim().toLowerCase(); const r = $('#dsR'); if (v.length < 2){ r.innerHTML = '<p class="ds-hint">Type at least 2 letters.</p>'; return; }
    const hits = chat.messages.filter(m => m.kind === 'text' && !m.deleted && String(m.text || '').toLowerCase().includes(v)).slice(-30).reverse();
    r.innerHTML = hits.length ? hits.map((m, i) => `<button type="button" data-k="${esc(dlKey(m))}"><b>${esc(m.mine ? 'You' : (m.senderName || chat.name))}</b><span>${esc(String(m.text).slice(0, 120))}</span><small>${dlRel(m.ts)}</small></button>`).join('') : '<p class="ds-hint">No messages match.</p>';
    r.querySelectorAll('button').forEach(b => b.onclick = () => { closeModal(); setTimeout(() => dlJump(b.dataset.k), 200); }); };
  q.oninput(); }
function dlMediaSheet(chat){ closeSheet(); closeModal(); const imgs = chat.messages.filter(m => m.kind === 'image' && m.dataUrl && !m.deleted).slice(-60).reverse(); const files = chat.messages.filter(m => m.kind === 'file' && !m.deleted).length, vns = chat.messages.filter(m => m.kind === 'audio').length;
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal srch"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Shared media</h3><p class="desc">${imgs.length} photos · ${vns} voice notes · ${files} files</p><div class="media-grid">${imgs.length ? imgs.map(m => `<button type="button" data-k="${esc(dlKey(m))}"><img src="${m.dataUrl}" alt=""></button>`).join('') : '<p class="ds-hint">No photos shared yet.</p>'}</div></div></div>`;
  $('#mClose').onclick = closeModal; $$('.media-grid button').forEach(b => b.onclick = () => { closeModal(); setTimeout(() => dlJump(b.dataset.k), 200); }); }
function dlChatExtra(chat, items){ if (chat.type === 'bot') return;
  items.push({ label:'Chat wallpaper', fn: () => dlWallSheet(chat) }, { label:'Mute for a while', sub: dlMuteLeft(chat), fn: () => dlMuteSheet(chat) }, { label:'Schedule a message', sub: dlSched().filter(x => x.chatId === chat.id).length + ' waiting', fn: () => dlSchedModal(chat) }, { label:'Export chat as text', fn: () => dlExport(chat) });
  items.push({ label:'Search in chat', fn: () => dlSearchChat(chat) }, { label:'Pinned messages', sub:(dlStore('pins')[chat.id] || []).length + ' pinned', fn: () => dlListSheet('Pinned messages', 'pins', chat) }, { label:'Starred messages', sub:(dlStore('stars')[chat.id] || []).length + ' starred', fn: () => dlListSheet('Starred messages', 'stars', chat) }, { label:'Shared media', fn: () => dlMediaSheet(chat) }); }
let __pinSig = '', __pinIx = 0;
function dlPinBar(force){ const chat = state.chats.get(state.activeChatId); let bar = document.getElementById('pinBar'); const msgs = document.getElementById('messages');
  if (!chat || state.view !== 'chat' || !msgs){ if (bar) bar.remove(); __pinSig = ''; return; }
  const l = dlStore('pins')[chat.id] || []; const sig = chat.id + ':' + l.map(x => x.k).join(','); if (!force && sig === __pinSig && bar) return; __pinSig = sig;
  if (!l.length){ if (bar) bar.remove(); return; }
  if (!bar){ bar = document.createElement('div'); bar.id = 'pinBar'; msgs.parentNode.insertBefore(bar, msgs); }
  __pinIx = Math.min(__pinIx, l.length - 1); const x = l[l.length - 1 - __pinIx];
  bar.innerHTML = `<span class="pb-i">Pinned${l.length > 1 ? ' ' + (__pinIx + 1) + '/' + l.length : ''}</span><span class="pb-t">${esc(x.t)}</span><button type="button" class="pb-x" aria-label="Unpin">×</button>`;
  bar.onclick = (e) => { if (e.target.closest('.pb-x')){ const all = dlStore('pins'); all[chat.id] = (all[chat.id] || []).filter(y => y.k !== x.k); LS.set('dl.pins', all); dlPinBar(true); return; } dlJump(x.k); __pinIx = (__pinIx + 1) % l.length; dlPinBar(true); }; }
setInterval(() => { try{ dlPinBar(); }catch(e){} }, 700);
/* status */
const ST_PRESETS = [['Available','#1B9E5E'],['Busy','#D33'],['At work','#2563EB'],['Studying','#D98200'],['In a meeting','#D33'],['Sleeping','#667'],['On the road','#2563EB'],['Gaming','#1B9E5E']];
function dlMyStatus(){ return LS.get('dl.mystatus', null); }
function dlStatusSheet(){ closeSheet(); closeModal(); const cur = dlMyStatus() || {};
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal srch"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Your status</h3><p class="desc">Your contacts see this when you are online.</p><div class="st-chips">${ST_PRESETS.map(p => `<button type="button" data-t="${p[0]}"><i style="background:${p[1]}"></i>${p[0]}</button>`).join('')}</div><input class="text-input" id="stIn" maxlength="60" placeholder="Or write your own" value="${esc(cur.t || '')}"><label class="qh"><input type="checkbox" id="qhOn" ${dlQuiet().on ? 'checked' : ''}> <span>Quiet hours: silence notifications</span></label><div class="qh-t"><input type="time" id="qhA" value="${dlQuiet().a}"> <span>to</span> <input type="time" id="qhB" value="${dlQuiet().b}"></div><div class="modal-actions"><button class="btn ghost" id="stClear">Clear</button><button class="btn primary" id="stSave">Save</button></div></div></div>`;
  $('#mClose').onclick = closeModal; $$('.st-chips button').forEach(b => b.onclick = () => { $('#stIn').value = b.dataset.t; });
  const save = (t) => { LS.set('dl.quiet', { on:$('#qhOn').checked, a:$('#qhA').value || '22:00', b:$('#qhB').value || '07:00' }); LS.set('dl.mystatus', t ? { t } : null); state.chats.forEach(c => { if (c.type === 'direct') dlSend(c, 'status', { t:t || '', e:'' }); }); closeModal(); renderChatList(); toast(t ? 'Status updated' : 'Status cleared'); };
  $('#stSave').onclick = () => save($('#stIn').value.trim()); $('#stClear').onclick = () => save(''); }
document.addEventListener('click', (ev) => { if (ev.target.closest && ev.target.closest('#myStatusBtn')){ ev.stopPropagation(); dlStatusSheet(); } }, true);
/* drafts */
(function(){ let last = null;
  setInterval(() => { try{ const i = document.getElementById('composerInput'); const id = state.activeChatId; if (!i || !id || state.view !== 'chat'){ last = null; return; }
    const d = LS.get('dl.drafts', {}) || {};
    if (last !== id){ last = id; if (d[id] && !i.value){ i.value = d[id]; try{ autoGrow(i); }catch(e){} const s = $('#btnSend'); if (s) s.disabled = false; } return; }
    const v = i.value; if ((d[id] || '') !== v){ if (v) d[id] = v.slice(0, 2000); else delete d[id]; LS.set('dl.drafts', d); } }catch(e){} }, 500); })();

/* ===== v4.6: wallpapers, mute timer, scheduled messages, reminders, export, quiet hours ===== */
function dlQuiet(){ const q = LS.get('dl.quiet', null) || {}; return { on:!!q.on, a:q.a || '22:00', b:q.b || '07:00' }; }
function dlQuietNow(){ const q = dlQuiet(); if (!q.on) return false; const d = new Date(), n = d.getHours() * 60 + d.getMinutes(), f = x => { const p = x.split(':'); return (+p[0]) * 60 + (+p[1]); }, a = f(q.a), b = f(q.b); return a <= b ? (n >= a && n < b) : (n >= a || n < b); }
/* wallpapers */
const WALLS = [['None',''],['Glow','radial-gradient(120% 80% at 80% 0%, color-mix(in srgb,var(--accent) 22%,transparent), transparent 60%), radial-gradient(90% 70% at 0% 100%, color-mix(in srgb,var(--accent) 14%,transparent), transparent 60%)'],['Dusk','linear-gradient(180deg, color-mix(in srgb,var(--accent) 26%,#0b1020), #0b1020)'],['Sky','linear-gradient(180deg, color-mix(in srgb,var(--accent) 10%,#fff), color-mix(in srgb,var(--accent) 30%,#fff))'],['Grid','linear-gradient(color-mix(in srgb,var(--accent) 10%,transparent) 1px, transparent 1px) 0 0/28px 28px, linear-gradient(90deg, color-mix(in srgb,var(--accent) 10%,transparent) 1px, transparent 1px) 0 0/28px 28px'],['Dots','radial-gradient(color-mix(in srgb,var(--accent) 22%,transparent) 1.4px, transparent 1.6px) 0 0/20px 20px'],['Stripes','repeating-linear-gradient(135deg, color-mix(in srgb,var(--accent) 9%,transparent) 0 14px, transparent 14px 28px)']];
WALLS.push.apply(WALLS, window.DL_EXTRA_WALLS || []);
function dlWallGet(id){ return (LS.get('dl.wall', {}) || {})[id] || null; }
function dlWallSet(id, v){ const a = LS.get('dl.wall', {}) || {}; if (v) a[id] = v; else delete a[id]; LS.set('dl.wall', a); dlWallApply(true); }
function dlWallApply(){ const box = document.getElementById('messages'); if (!box) return; const chat = state.activeChatId; const w = chat && state.view === 'chat' ? dlWallGet(chat) : null; const sig = w ? (w.u ? 'u' + w.u.length : 'p' + w.i) : ''; if (box.dataset.wall === sig) return; box.dataset.wall = sig;
  if (!w){ box.style.background = ''; box.style.backgroundSize = ''; return; }
  if (w.u){ box.style.background = 'linear-gradient(rgba(0,0,0,.18),rgba(0,0,0,.18)), center/cover no-repeat url(' + w.u + ')'; } else box.style.background = WALLS[w.i] ? WALLS[w.i][1] : ''; box.style.backgroundAttachment = 'local'; }
setInterval(() => { try{ dlWallApply(); }catch(e){} }, 500);
function dlWallSheet(chat){ openSheet('Chat wallpaper', WALLS.map((w, i) => ({ label:w[0], fn: () => { dlWallSet(chat.id, i ? { i } : null); toast(i ? 'Wallpaper set' : 'Wallpaper removed'); } })).concat([{ label:'Use a photo', sub:'From your gallery', fn: () => { const f = document.createElement('input'); f.type = 'file'; f.accept = 'image/*'; f.onchange = () => { const file = f.files[0]; if (!file) return; const r = new FileReader(); r.onload = () => { const im = new Image(); im.onload = () => { const s = Math.min(1, 900 / Math.max(im.width, im.height)); const c = document.createElement('canvas'); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); try{ dlWallSet(chat.id, { u:c.toDataURL('image/jpeg', .7) }); toast('Wallpaper set'); }catch(e){ toast('That photo is too large'); } }; im.src = r.result; }; r.readAsDataURL(file); }; f.click(); } }])); }
/* mute timer */
function dlMuteLeft(chat){ const m = Meta.get(chat.id); if (!m.muted) return 'Off'; if (!m.muteUntil) return 'Muted until you turn it on'; const s = Math.max(0, Math.round((m.muteUntil - Date.now()) / 60000)); return 'Muted for ' + (s >= 60 ? Math.round(s / 60) + ' h' : s + ' min') + ' more'; }
function dlMuteSheet(chat){ const O = [['1 hour', 3600000], ['8 hours', 28800000], ['1 week', 604800000], ['Until I turn it on', 0]]; openSheet('Mute ' + chat.name, O.map(o => ({ label:o[0], fn: () => { Meta.set(chat.id, { muted:true, muteUntil: o[1] ? Date.now() + o[1] : 0 }); toast('Muted: ' + o[0]); renderChatList(); } })).concat(Meta.get(chat.id).muted ? [{ label:'Unmute now', fn: () => { Meta.set(chat.id, { muted:false, muteUntil:0 }); toast('Unmuted'); renderChatList(); } }] : [])); }
/* scheduled messages and reminders */
function dlSched(){ return LS.get('dl.sched', []) || []; }
function dlSchedModal(chat){ closeSheet(); closeModal(); const d = new Date(Date.now() + 600000); const z = n => String(n).padStart(2, '0'); const v = d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + 'T' + z(d.getHours()) + ':' + z(d.getMinutes()); const mine = dlSched().filter(x => x.chatId === chat.id);
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal srch"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>Schedule a message</h3><p class="desc">Sends to ${esc(chat.name)} at the time you pick, while Driftline is open.</p><textarea class="text-input" id="scT" rows="3" maxlength="1500" placeholder="Write your message"></textarea><input class="text-input" id="scD" type="datetime-local" value="${v}" style="margin-top:8px">${mine.length ? '<div class="ds-res">' + mine.map(x => `<button type="button" data-x="${x.id}"><b>${esc(new Date(x.due).toLocaleString([], { dateStyle:'medium', timeStyle:'short' }))}</b><span>${esc(x.text.slice(0, 80))}</span><small>Tap to cancel</small></button>`).join('') + '</div>' : ''}<div class="modal-actions"><button class="btn primary" id="scGo">Schedule</button></div></div></div>`;
  $('#mClose').onclick = closeModal; $$('.ds-res button').forEach(b => b.onclick = () => { LS.set('dl.sched', dlSched().filter(x => x.id !== b.dataset.x)); toast('Cancelled'); dlSchedModal(chat); });
  $('#scGo').onclick = () => { const text = $('#scT').value.trim(), due = new Date($('#scD').value).getTime(); if (!text) return toast('Write a message first'); if (!(due > Date.now() + 5000)) return toast('Pick a time in the future'); const a = dlSched(); a.push({ id:'s' + Date.now(), chatId:chat.id, text, due }); LS.set('dl.sched', a); closeModal(); toast('Scheduled for ' + new Date(due).toLocaleString([], { dateStyle:'medium', timeStyle:'short' })); }; }
function dlRem(){ return LS.get('dl.rem', []) || []; }
function dlRemSheet(chat, m){ const at = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); if (d <= Date.now()) d.setDate(d.getDate() + 1); return d.getTime(); }; const O = [['In 15 minutes', Date.now() + 900000], ['In 1 hour', Date.now() + 3600000], ['This evening (8 pm)', at(20)], ['Tomorrow morning (9 am)', (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); })()]];
  openSheet('Remind me', O.map(o => ({ label:o[0], fn: () => { const a = dlRem(); a.push({ id:'r' + Date.now(), chatId:chat.id, k:dlKey(m), t:dlSnip(m), n:chat.name, due:o[1] }); LS.set('dl.rem', a); toast('Reminder set'); } }))); }
setInterval(() => { try{ const now = Date.now();
  const s = dlSched(), due = s.filter(x => x.due <= now); if (due.length){ LS.set('dl.sched', s.filter(x => x.due > now)); due.forEach(x => { const c = state.chats.get(x.chatId); if (c){ try{ sendTextMessage(x.chatId, x.text); toast('Scheduled message sent to ' + c.name); }catch(e){} } }); }
  const r = dlRem(), rd = r.filter(x => x.due <= now); if (rd.length){ LS.set('dl.rem', r.filter(x => x.due > now)); rd.forEach(x => { toast('Reminder: ' + x.t); try{ edNotify('Reminder from ' + x.n, x.t, { tag:x.id, force:true }); }catch(e){} }); }
  const mt = Meta.all(); Object.keys(mt).forEach(id => { if (mt[id].muted && mt[id].muteUntil && mt[id].muteUntil <= now){ Meta.set(id, { muted:false, muteUntil:0 }); } }); }catch(e){} }, 15000);
function dlExport(chat){ const L = chat.messages.filter(m => m.kind !== 'mem').map(m => { const w = m.kind === 'system' ? '' : (m.mine ? 'You' : (m.senderName || chat.name)) + ': '; const b = m.kind === 'text' || m.kind === 'system' ? m.text : '[' + (m.kind === 'audio' ? 'voice message' : m.kind === 'image' ? 'photo' : m.kind === 'file' ? 'file ' + (m.name || '') : m.kind) + ']'; return '[' + new Date(m.ts || 0).toLocaleString() + '] ' + w + (m.deleted ? '(deleted)' : b); });
  const blob = new Blob(['Driftline chat with ' + chat.name + '\n\n' + L.join('\n')], { type:'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'driftline-' + String(chat.name).replace(/[^\w-]+/g, '_') + '.txt'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); toast('Chat exported'); }

/* ===== v4.7: Chats as a full page on phones ===== */
let __cpF = 'all', __cpQ = '';
function dlChatsPage(){ const sb = document.querySelector('.sidebar'); if (!sb) return; let h = document.getElementById('cpHead');
  if (!h){ h = document.createElement('div'); h.id = 'cpHead'; h.innerHTML = '<div class="cp-title"><h2>Chats</h2><span id="cpCount"></span></div><input id="cpQ" type="search" placeholder="Search people, groups and Eddies" autocomplete="off"><div class="cp-filters">' + [['all','All'],['unread','Unread'],['direct','People'],['group','Groups'],['eddy','Eddies']].map(f => `<button type="button" data-f="${f[0]}" class="${f[0] === 'all' ? 'on' : ''}">${f[1]}</button>`).join('') + '</div>';
    const list = document.getElementById('chatList'); sb.insertBefore(h, list);
    h.querySelector('#cpQ').oninput = (e) => { __cpQ = e.target.value.trim().toLowerCase(); dlCpFilter(); };
    h.querySelector('.cp-filters').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; __cpF = b.dataset.f; h.querySelectorAll('.cp-filters button').forEach(x => x.classList.toggle('on', x === b)); dlCpFilter(); }; }
  dlCpFilter(); }
function dlCpFilter(){ const rows = document.querySelectorAll('#chatList .chat-row'); let shown = 0;
  rows.forEach(r => { if (r.classList.contains('bis-row')){ r.style.display = (__cpF === 'all' || __cpF === 'group') && !__cpQ ? '' : (/biscly/.test(__cpQ) && __cpF === 'all' ? '' : 'none'); return; }
    const c = state.chats.get(r.dataset.chat); if (!c){ return; } const ty = c.type === 'bot' ? 'eddy' : c.type;
    const ok = (__cpF === 'all' || (__cpF === 'unread' ? c.unread > 0 : __cpF === ty)) && (!__cpQ || String(c.name).toLowerCase().includes(__cpQ) || String(chatPreview(c)).toLowerCase().includes(__cpQ));
    r.style.display = ok ? '' : 'none'; if (ok) shown++; });
  const n = document.getElementById('cpCount'); if (n) n.textContent = shown + (shown === 1 ? ' conversation' : ' conversations');
  let e = document.getElementById('cpEmpty'); const list = document.getElementById('chatList');
  if (!shown && rows.length && list){ if (!e){ e = document.createElement('div'); e.id = 'cpEmpty'; e.className = 'cp-empty'; list.appendChild(e); } e.textContent = __cpQ ? 'No chats match "' + __cpQ + '".' : 'Nothing here yet.'; } else if (e) e.remove(); }
setInterval(() => { try{ if (document.body.classList.contains('chats-page')) dlCpFilter(); }catch(e){} }, 600);
/* real update checks: on open, on return to the app, on reconnect, and every 5 minutes */
(function(){ const go = () => { try{ if (navigator.onLine !== false) checkForUpdate(false); }catch(e){} };
  setTimeout(go, 4000); setInterval(go, 300000); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') go(); }); addEventListener('online', go); })();

/* ===== v4.8: Crayon Player for links shared in chat ===== */
function dlEmbedParse(raw){
  var u; try{ u = new URL(String(raw).trim()); }catch(e){ return null; } if(!/^https?:$/.test(u.protocol)) return null;
  var h = u.hostname.replace(/^(www\.|m\.|mobile\.)/, ''), p = u.pathname, q = u.searchParams, m, host = location.hostname || 'localhost';
  if (h === 'youtu.be' && (m = p.match(/^\/([\w-]{6,})/))) return { src:'YouTube', embed:'https://www.youtube-nocookie.com/embed/' + m[1] + '?rel=0&modestbranding=1&playsinline=1' + (q.get('t') ? '&start=' + parseInt(q.get('t'), 10) : ''), ratio:'16/9' };
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(h)){ var id = q.get('v') || ((m = p.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/)) && m[1]); if (id) return { src:/shorts/.test(p) ? 'YouTube Shorts' : 'YouTube', embed:'https://www.youtube-nocookie.com/embed/' + id + '?rel=0&modestbranding=1&playsinline=1', ratio:/shorts/.test(p) ? '9/16' : '16/9' };
    if ((m = q.get('list')) && /playlist/.test(p)) return { src:'YouTube', embed:'https://www.youtube-nocookie.com/embed/videoseries?list=' + encodeURIComponent(m), ratio:'16/9' }; }
  if (/tiktok\.com$/.test(h) && (m = p.match(/\/video\/(\d{8,})/))) return { src:'TikTok', embed:'https://www.tiktok.com/embed/v2/' + m[1], ratio:'9/16' };
  if (h === 'vimeo.com' && (m = p.match(/\/(\d{5,})/))) return { src:'Vimeo', embed:'https://player.vimeo.com/video/' + m[1] + '?dnt=1', ratio:'16/9' };
  if (h === 'player.vimeo.com' && (m = p.match(/\/video\/(\d+)/))) return { src:'Vimeo', embed:'https://player.vimeo.com/video/' + m[1] + '?dnt=1', ratio:'16/9' };
  if (/dailymotion\.com$/.test(h) && (m = p.match(/\/video\/([a-z0-9]+)/i))) return { src:'Dailymotion', embed:'https://geo.dailymotion.com/player.html?video=' + m[1], ratio:'16/9' };
  if (h === 'dai.ly' && (m = p.match(/^\/([a-z0-9]+)/i))) return { src:'Dailymotion', embed:'https://geo.dailymotion.com/player.html?video=' + m[1], ratio:'16/9' };
  if (h === 'streamable.com' && (m = p.match(/^\/(?:e\/)?([a-z0-9]+)$/i))) return { src:'Streamable', embed:'https://streamable.com/e/' + m[1], ratio:'16/9' };
  if (h === 'clips.twitch.tv' && (m = p.match(/^\/([\w-]+)/))) return { src:'Twitch', embed:'https://clips.twitch.tv/embed?clip=' + m[1] + '&parent=' + host, ratio:'16/9' };
  if (/twitch\.tv$/.test(h)){ if ((m = p.match(/\/clip\/([\w-]+)/))) return { src:'Twitch', embed:'https://clips.twitch.tv/embed?clip=' + m[1] + '&parent=' + host, ratio:'16/9' }; if ((m = p.match(/\/videos\/(\d+)/))) return { src:'Twitch', embed:'https://player.twitch.tv/?video=' + m[1] + '&parent=' + host, ratio:'16/9' }; if ((m = p.match(/^\/([\w]+)\/?$/))) return { src:'Twitch', embed:'https://player.twitch.tv/?channel=' + m[1] + '&parent=' + host, ratio:'16/9' }; }
  if (/instagram\.com$/.test(h) && (m = p.match(/^\/(p|reel|tv)\/([\w-]+)/))) return { src:'Instagram', embed:'https://www.instagram.com/' + m[1] + '/' + m[2] + '/embed', ratio:'9/16' };
  if (/facebook\.com$/.test(h) && /\/(videos|reel|watch)/.test(p)) return { src:'Facebook', embed:'https://www.facebook.com/plugins/video.php?href=' + encodeURIComponent(u.href) + '&show_text=false', ratio:'16/9' };
  if (h === 'open.spotify.com' && (m = p.match(/^\/(?:intl-[a-z]+\/)?(track|album|playlist|episode|show|artist)\/(\w+)/))) return { src:'Spotify', embed:'https://open.spotify.com/embed/' + m[1] + '/' + m[2], ratio:'16/6', audio:true };
  if (h === 'soundcloud.com' && p.split('/').length >= 3) return { src:'SoundCloud', embed:'https://w.soundcloud.com/player/?url=' + encodeURIComponent(u.href) + '&auto_play=false', ratio:'16/7', audio:true };
  if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(p)) return { src:'Video file', file:u.href.replace(/^http:/, 'https:'), ratio:'16/9' };
  if (/\.(mp3|m4a|ogg|wav|flac|aac)$/i.test(p)) return { src:'Audio file', audioFile:u.href.replace(/^http:/, 'https:'), ratio:'16/4' };
  if (/archive\.org$/.test(h) && (m = p.match(/^\/details\/([\w.-]+)/))) return { src:'Internet Archive', embed:'https://archive.org/embed/' + m[1], ratio:'16/9' };
  return null;
}

function dlWatch(raw){ const r = dlEmbedParse(raw); if (!r) return false; document.getElementById('cpl')?.remove(); const o = document.createElement('div'); o.id = 'cpl';
  const media = r.file ? `<video controls autoplay playsinline src="${esc(r.file)}"></video>` : r.audioFile ? `<audio controls autoplay src="${esc(r.audioFile)}"></audio>` : `<iframe src="${esc(r.embed)}" allow="autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write" allowfullscreen sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-presentation" title="${esc(r.src)}"></iframe>`;
  o.innerHTML = `<div class="cpl-bar"><b class="cpl-brand">Crayon</b><span class="cpl-src">Playing from ${esc(r.src)}</span><a class="cpl-open" href="${esc(raw)}" target="_blank" rel="noopener noreferrer">Open original</a><button type="button" class="cpl-x" aria-label="Close">×</button></div><div class="cpl-stage" style="--ar:${r.ratio}">${media}</div>`;
  document.body.appendChild(o); const close = () => o.remove(); o.querySelector('.cpl-x').onclick = close; o.addEventListener('click', (e) => { if (e.target === o || e.target.classList.contains('cpl-stage')) close(); }); return true; }
document.addEventListener('click', (ev) => { const a = ev.target.closest && ev.target.closest('#messages a[href], .bubble a[href]'); if (!a) return; if (dlEmbedParse(a.href)){ ev.preventDefault(); ev.stopPropagation(); dlWatch(a.href); } }, true);
setInterval(() => { try{ document.querySelectorAll('#messages a[href]:not([data-w])').forEach(a => { a.dataset.w = '1'; const r = dlEmbedParse(a.href); if (r){ a.classList.add('watch-link'); a.title = 'Play in Crayon'; a.insertAdjacentHTML('afterbegin', '<span class="wl-i">&#9654;</span>'); } }); }catch(e){} }, 1000);
window.dlEmbedParse = dlEmbedParse; window.dlWatch = dlWatch;

/* ===== v4.9: presence, heartbeat, retries, mobile nav, close chat, shared tabs ===== */
setInterval(() => { try{ const now = Date.now(); state.peers.forEach(rec => {
  if (directOpen(rec)){ try{ rec.dc.send('{"type":"hb"}'); }catch(e){} if (rec.hbSeen && rec.lastRx && now - rec.lastRx > 20000){ try{ dropLink(rec); }catch(e){} setTimeout(() => Mesh.dial(rec.id), 300); }
  } else if ((rec.outbox && rec.outbox.length) || (rec.fq && rec.fq.length)){ if (now - (rec.__rd || 0) > 7000){ rec.__rd = now; try{ Mesh.dial(rec.id); }catch(e){} } } });
  document.body.classList.toggle('net-off', navigator.onLine === false); }catch(e){} }, 6000);
addEventListener('offline', () => { document.body.classList.add('net-off'); try{ renderChatList(); }catch(e){} });
addEventListener('online', () => { document.body.classList.remove('net-off'); toast('Back online'); try{ Sig.start(); state.peers.forEach(rec => { if (!directOpen(rec)) Mesh.dial(rec.id); }); renderChatList(); }catch(e){} });
function dlCloseChat(){ state.activeChatId = null; const h = document.querySelector('.rail [data-nav="home"]'); if (h) h.click(); document.body.classList.remove('in-chat'); try{ renderChatList(); }catch(e){} if (innerWidth <= 700){ document.body.classList.add('nav-open', 'chats-page'); dlChatsPage(); } }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.view === 'chat' && state.activeChatId && !document.querySelector('#modalRoot .overlay, .sheet, #cpl, #pipCall, .call-screen')) dlCloseChat(); });
(function(){ const mb = document.getElementById('mobileMenuBtn'); if (mb){ mb.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>'; mb.setAttribute('aria-label', 'Back to chats'); mb.title = 'Back to chats';
  mb.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault(); dlCloseChat(); }, true); }
  setInterval(() => { document.body.classList.toggle('in-chat', !!(state.view === 'chat' && state.activeChatId)); const hd = document.querySelector('.chat-header'); if (hd && !hd.querySelector('#btnCloseChat') && innerWidth > 700){ const b = document.createElement('button'); b.id = 'btnCloseChat'; b.className = 'icon-btn'; b.type = 'button'; b.title = 'Close chat (Esc)'; b.innerHTML = '&times;'; b.onclick = dlCloseChat; hd.appendChild(b); } }, 700);
  /* chats page header shortcuts */
  const mk = setInterval(() => { const h = document.getElementById('cpHead'); const bs = document.querySelectorAll('.sidebar-head .icon-btn'); if (!h || h.querySelector('.cp-tools') || bs.length < 3) return; clearInterval(mk);
    const w = document.createElement('div'); w.className = 'cp-tools'; ['bellBtn', 'navTheme'].forEach(id => { const b = document.getElementById(id); if (!b) return; const c = document.createElement('button'); c.type = 'button'; c.className = 'icon-btn'; c.innerHTML = b.innerHTML; c.setAttribute('aria-label', b.getAttribute('aria-label') || b.title || ''); c.onclick = () => { document.body.classList.remove('nav-open', 'chats-page'); b.click(); }; w.appendChild(c); }); h.querySelector('.cp-title').appendChild(w); }, 800);
  /* shared tabs between Crayon and Search the web */
  const addTabs = (hdrBack, mine, other, openOther) => { const bk = document.getElementById(hdrBack); if (!bk || bk.parentNode.querySelector('.ov-tabs')) return; const w = document.createElement('div'); w.className = 'ov-tabs'; w.innerHTML = '<button type="button" class="' + (mine === 'c' ? 'on' : '') + '" data-o="c">Entertainment</button><button type="button" class="' + (mine === 'w' ? 'on' : '') + '" data-o="w">Web</button>'; bk.after(w);
    w.onclick = (e) => { const b = e.target.closest('button'); if (!b || b.classList.contains('on')) return; document.getElementById(hdrBack).click(); setTimeout(() => { b.dataset.o === 'c' ? document.querySelector('.band-btn')?.click() : document.getElementById('searchOpenBtn')?.click(); }, 60); }; };
  setInterval(() => { addTabs('bandBack', 'c'); addTabs('searchBack', 'w'); }, 1500);
})();

/* ===== v5.0: reliable send button, Biscly rooms ===== */
(function(){
  const fix = (e) => { const b = e.target.closest && e.target.closest('#btnSend'); if (!b) return; const i = document.getElementById('composerInput'); if (b.disabled && i && i.value.trim()) b.disabled = false; if (e.type === 'mousedown') e.preventDefault(); };
  document.addEventListener('pointerdown', fix, true); document.addEventListener('mousedown', fix, true);
  setInterval(() => { try{ const b = document.getElementById('btnSend'), i = document.getElementById('composerInput'); if (b && i && !b.hidden){ const has = !!i.value.trim(); const chat = state.chats.get(state.activeChatId); const busy = chat && chat.type === 'eddy' && typeof Runs !== 'undefined' && Runs.has(chat.id); b.disabled = !has || !!busy; } }catch(e){} }, 250);
})();
function dlBisRoom(kind){ const gid = 'g' + uid().replace(/-/g, '').slice(0, 12); const name = 'Biscly ' + (kind === 'video' ? 'video' : 'voice') + ' room';
  const chat = { id:gid, type:'group', name, nameCustom:true, avatarUrl:'', avatarCustom:false, isHost:true, hostPeerId:myPeerId(), memberIds:new Set(), messages:[{ kind:'system', text:'Room open. Anyone with the link can join the call.', ts:Date.now() }], lastActivity:Date.now() };
  state.chats.set(gid, chat); Mesh.saveGroups(); const link = groupLink(chat);
  try{ Bis.say((state.profile.name || 'Someone') + ' opened a ' + (kind === 'video' ? 'video' : 'voice') + ' room. Tap to join: ' + link); }catch(e){}
  setActiveChat(gid); toast('Room created. Starting the call...'); setTimeout(() => { try{ GCall.start(chat, kind); }catch(e){ toast('Press the call button to start'); } }, 700); }
setInterval(() => { try{ const live = document.getElementById('bisLive'); if (!live || document.getElementById('bisRoomV')) return; const acts = live.parentNode; const mk = (id, k, t, svg) => { const b = document.createElement('button'); b.type = 'button'; b.id = id; b.className = 'icon-btn bis-room'; b.title = t; b.setAttribute('aria-label', t); b.innerHTML = svg; b.onclick = () => dlBisRoom(k); return b; };
  acts.prepend(mk('bisRoomV', 'video', 'Start a video room', svgVideo()), mk('bisRoomA', 'audio', 'Start a voice room', svgPhone())); }catch(e){} }, 900);

/* ===================================================================
   v5.1: tab ownership, resilient relay transport, reliable calls,
   host-free groups, fast presence
   =================================================================== */
const dlSleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ---- A. the tab you are looking at owns the connection ---- */
(function(){
  const TAB = rndHex(4); let bc = null; try{ bc = new BroadcastChannel('dl-owner-v2'); }catch(e){}
  let heard = false; window.__iOwn = false; window.__tabId = TAB;
  function claim(){
    if (window.__iOwn) return; window.__iOwn = true; hubOwner = true;
    try{ bc && bc.postMessage({ t:'claim', id:TAB }); }catch(e){}
    setTimeout(() => {
      if (!window.__iOwn) return; Sig.blocked = false; Sig.taken = false; Sig.retry = 0; Sig.start();
      Object.keys(Hub.chans).forEach(n => Hub.start(n)); try{ ownerReady(); }catch(e){}
    }, bc ? 600 : 0);
  }
  function release(){
    if (!window.__iOwn) return; window.__iOwn = false; hubOwner = false; Sig.blocked = true; clearTimeout(Sig.timer);
    try{ Sig.ws && Sig.ws.close(); }catch(e){}
    Object.keys(Hub.chans).forEach(n => Hub.stop(n));
    state.peers.forEach(r => { try{ dropLink(r); }catch(e){} });
    netStatus('taken');
  }
  window.__dlClaim = claim; window.__dlRelease = release;
  if (bc) bc.onmessage = (e) => {
    const d = e.data || {}; if (d.id === TAB) return;
    if (d.t === 'claim'){ if (Call.s || GCall.s) return; release(); }
    else if (d.t === 'who'){ if (window.__iOwn) bc.postMessage({ t:'here', id:TAB }); }
    else if (d.t === 'here') heard = true;
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible'){ claim(); try{ window.__dlKick(); }catch(e){} } });
  addEventListener('focus', claim); addEventListener('pageshow', claim);
  if (document.visibilityState === 'visible') claim();
  else { try{ bc && bc.postMessage({ t:'who' }); }catch(e){} setTimeout(() => { if (!heard) claim(); }, 900); }
})();

/* ---- B. relay transport: streaming fetch with polling fallback, rate-limit aware ---- */
Hub.limitUntil = 0;
Hub.start = function(name){ const c = this.chans[name]; if (!c) return; c.want = true; if (!window.__iOwn) return; this.open(c); };
Hub.stop = function(name){
  const c = this.chans[name]; if (!c) return; c.want = false; clearTimeout(c.timer); clearTimeout(c.pt);
  if (c.run){ try{ c.run.abort(); }catch(e){} c.run = null; } c.polling = false; c.up = false;
};
Hub.mark = function(c, ok){ c.up = ok; const any = Object.keys(this.chans).some(n => this.chans[n].up); this.set(any ? 'online' : 'offline'); };
Hub.open = function(c){
  if (c.run || c.polling || !window.__iOwn) return; clearTimeout(c.timer);
  const wait = this.limitUntil - Date.now(); if (wait > 0){ c.timer = setTimeout(() => this.open(c), wait + 300); return; }
  if (c.mode === 'poll' && Date.now() < (c.pollUntil || 0)) return this.poll(c);
  c.mode = 'sse';
  const ctl = new AbortController(); c.run = ctl; let opened = false, clean = true;
  const guard = setTimeout(() => { if (!opened) try{ ctl.abort(); }catch(e){} }, 10000);
  c.ok = Date.now();
  const url = this.base + '/' + c.topics.join(',') + '/json?since=' + (c.lastId || c.sinceFn(c));
  (async () => {
    try{
      const r = await fetch(url, { signal:ctl.signal, cache:'no-store' });
      if (r.status === 429){ const ra = +r.headers.get('retry-after') || 40; this.limitUntil = Date.now() + Math.min(120, ra) * 1000; throw new Error('limit'); }
      if (!r.ok || !r.body) throw new Error('bad ' + r.status);
      opened = true; clearTimeout(guard); c.retry = 0; c.fails = 0; c.ok = Date.now(); this.mark(c, true);
      const rd = r.body.getReader(), td = new TextDecoder(); let buf = '';
      for (;;){
        const x = await rd.read(); if (x.done) break; c.ok = Date.now();
        buf += td.decode(x.value, { stream:true }); let i;
        while ((i = buf.indexOf('\n')) >= 0){ const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) this.ev(c, line); }
      }
    }catch(e){ if (!c.want && !window.__iOwn) return; c.fails++; clean = false; }
    clearTimeout(guard); if (c.run === ctl) c.run = null;
    if (!c.want) return;
    if (clean && opened){ c.timer = setTimeout(() => this.open(c), 300); return; }
    this.mark(c, false);
    if (c.fails >= 2){ c.mode = 'poll'; c.pollUntil = Date.now() + 120000; this.poll(c); } else this.again(c);
  })();
};
Hub.again = function(c){ clearTimeout(c.timer); const d = Math.min(20000, 1200 * Math.pow(1.6, c.retry++)); c.timer = setTimeout(() => this.open(c), d); };
Hub.poll = function(c){
  if (c.polling || !window.__iOwn) return; c.polling = true;
  const step = async () => {
    if (!c.polling || !window.__iOwn){ c.polling = false; return; }
    if (Date.now() > (c.pollUntil || 0)){ c.polling = false; c.mode = 'sse'; c.fails = 0; return this.open(c); }
    const wait = this.limitUntil - Date.now(); if (wait > 0){ c.pt = setTimeout(step, wait + 300); return; }
    try{
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch(this.base + '/' + c.topics.join(',') + '/json?poll=1&since=' + (c.lastId || c.sinceFn(c)), { cache:'no-store', signal:ctl.signal }); clearTimeout(tm);
      if (r.status === 429){ this.limitUntil = Date.now() + 45000; }
      else if (r.ok){ const t = await r.text(); t.split('\n').forEach(l => { if (l.trim()) this.ev(c, l); }); c.ok = Date.now(); this.mark(c, true); }
      else this.mark(c, false);
    }catch(e){ this.mark(c, false); }
    c.pt = setTimeout(step, document.hidden ? 9000 : 4000);
  };
  step();
};
{ const _ev = Hub.ev; Hub.ev = function(c, data){ try{ const j = JSON.parse(data); if (j && j.id && j.event === 'message') c.lastId = j.id; }catch(e){} return _ev.call(this, c, data); }; }
Hub.kick = function(){ if (!window.__iOwn) return; Object.keys(this.chans).forEach(n => { const c = this.chans[n]; if (!c.want) return; if (!c.run && !c.polling){ c.retry = 0; c.fails = 0; this.open(c); } }); };
window.__dlKick = () => { try{ Hub.kick(); Sig.retry = 0; if (window.__iOwn) Sig.start(); Mesh.tick(); }catch(e){} };
/* stalled-stream watchdog: no bytes (not even keep-alives) for 75 s means the link is dead */
setInterval(() => { Object.keys(Hub.chans).forEach(n => { const c = Hub.chans[n]; if (c.run && c.up && Date.now() - c.ok > 75000){ try{ c.run.abort(); }catch(e){} } }); }, 15000);
Hub.pub = async function(topic, str){
  if (!topic || str.length > 3900) return false;
  for (let i = 0; i < 3; i++){
    const w = this.limitUntil - Date.now(); if (w > 0){ if (w > 15000) return false; await dlSleep(w + 200); }
    try{
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 12000);
      const r = await fetch(this.base + '/' + topic, { method:'POST', body:str, headers:{ 'Content-Type':'text/plain;charset=utf-8' }, signal:ctl.signal }); clearTimeout(tm);
      if (r.ok) return true;
      if (r.status === 429){ this.limitUntil = Date.now() + Math.min(60, +r.headers.get('retry-after') || 20) * 1000; continue; }
      if (r.status >= 400 && r.status < 500) return false;
    }catch(e){}
    await dlSleep(i === 0 ? 600 : 1800);
  }
  return false;
};
Hub.latest = async function(topic, window_){
  for (let k = 0; k < 2; k++){
    try{
      const w = this.limitUntil - Date.now(); if (w > 0 && w < 15000) await dlSleep(w + 200);
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(this.base + '/' + topic + '/json?poll=1&since=' + (window_ || '12h'), { cache:'no-store', signal:ctl.signal }); clearTimeout(tm);
      if (r.status === 429){ this.limitUntil = Date.now() + 25000; continue; }
      if (!r.ok) return null;
      const t = (await r.text()).split('\n').filter(Boolean);
      for (let i = t.length - 1; i >= 0; i--){ try{ const j = JSON.parse(t[i]); if (j.event === 'message') return j.message; }catch(e){} }
      return null;
    }catch(e){ if (k) return null; }
  }
  return null;
};
addEventListener('online', () => { document.body.classList.remove('net-off'); window.__dlKick(); });
/* batch ICE candidates sent through the relay so a call needs a handful of requests, not dozens */
(function(){
  const q = {};
  window.sigViaHub = sigViaHub = function(type, dst, payload){
    if (!canHub(dst) || Hub.st !== 'online') return false;
    const e = q[dst] = q[dst] || { items:[], t:null }; e.items.push({ type, payload });
    if (!e.t) e.t = setTimeout(() => { const items = e.items; e.items = []; e.t = null; if (!items.length) return;
      const whole = JSON.stringify({ sig:1, batch:items });
      if (whole.length < 2600){ hubSend(dst, whole); return; }
      /* big offers/answers (audio + video) exceed the relay's size limit: send them in pieces */
      const id = Math.random().toString(36).slice(2, 9), n = Math.ceil(whole.length / 2000);
      for (let i = 0; i < n; i++) hubSend(dst, JSON.stringify({ sigpart:1, id, i, n, d:whole.slice(i * 2000, (i + 1) * 2000) }));
    }, type === 'CANDIDATE' ? 450 : 60);
    return true;
  };
})();

/* ---- B2. call negotiation goes over the open direct line when there is one (fast, reliable, no size limit) ---- */
(function(){
  const _send = Sig.send;
  Sig.send = function(type, dst, payload){
    try{
      const rec = state.peers.get(dst);
      if (rec && payload && (payload.description || payload.candidate) && !payload.dl && rec.dc && rec.dc.readyState === 'open'){ rec.dc.send(JSON.stringify({ type:'rtc-sig', t:type, p:payload })); return true; }
    }catch(e){}
    return _send.call(this, type, dst, payload);
  };
  const _hi = handleIncoming;
  handleIncoming = function(peerId, raw){
    if (typeof raw === 'string' && raw.indexOf('"type":"rtc-sig"') >= 0 && raw.indexOf('"type":"rtc-sig"') < 4){
      let m; try{ m = JSON.parse(raw); }catch(e){ return; }
      if (m && m.t && m.p && !Mesh.isBlocked(peerId)) Mesh.onSignal({ type:m.t, src:peerId, payload:m.p });
      return;
    }
    return _hi.apply(this, arguments);
  };
})();

/* ---- C. calls ring even before the direct line exists ---- */
(function(){
  const CALL_NOTE = { ringing:'Ringing...' };
  Call.seen = {};
  const mark = (cid) => { if (cid){ Call.seen[cid] = Date.now(); const k = Object.keys(Call.seen); if (k.length > 40) delete Call.seen[k[0]]; } };
  const stale = (m) => m && m.ts && Math.abs(Date.now() - m.ts) > 10 * 60000;
  const sameCall = (s, m) => !m || !m.cid || !s.cid || s.cid === m.cid;
  const note = (peerId, text) => { try{ const r = state.peers.get(peerId); const ch = r && r.chatId && state.chats.get(r.chatId); if (ch){ ch.messages.push({ kind:'system', text, ts:Date.now() }); if (state.activeChatId === ch.id) renderMessages(); } }catch(e){} };
  Call.request = function(peerId, kind){
    if (this.s){ toast('You are already in a call'); return; }
    if (!navigator.onLine){ toast('You are offline'); return; }
    const rec = getRec(peerId); const cid = uid().slice(0, 10);
    const s = this.s = { peerId, kind, phase:'calling', startedAt:0, muted:false, camOff:false, cid };
    const send = () => sendToPeer(peerId, { type:'call-request', kind, cid, ts:Date.now(), senderName:state.profile.name || 'Someone' });
    send(); this.ui(); try{ Mesh.dial(peerId); }catch(e){ console.warn('dial', e); }
    s.re = setInterval(() => { if (this.s !== s || s.phase !== 'calling'){ clearInterval(s.re); return; } send(); if (!directOpen(rec)) Mesh.dial(peerId); }, 3500);
    s.to = setTimeout(() => { if (this.s === s && s.phase === 'calling'){ sendToPeer(peerId, { type:'call-end', cid, ts:Date.now() }); mark(cid); this.close('No answer. They may be away from Driftline.'); } }, 50000);
  };
  Call.onRing = function(peerId, msg){ const s = this.s; if (!s || s.peerId !== peerId || s.phase !== 'calling' || !sameCall(s, msg)) return; s.ringing = true; const el = document.querySelector('#callScreen .cs-stat'); if (el) el.textContent = 'Ringing...'; };
  const _inc = Call.incoming;
  Call.incoming = function(peerId, msg){
    if (stale(msg) || (msg.cid && this.seen[msg.cid])) return;
    const s0 = this.s;
    if (s0){
      if (msg.cid && s0.peerId === peerId && s0.cid === msg.cid && s0.phase !== 'calling') return;
      if (s0.peerId === peerId && s0.phase === 'ringing') return;
      if (s0.peerId === peerId && s0.phase === 'calling'){ clearInterval(s0.re); clearTimeout(s0.to); const win = (msg.cid && myPeerId() > peerId) ? msg.cid : s0.cid; s0.cid = win; sendToPeer(peerId, { type:'call-accept', cid:win, ts:Date.now() }); this.onAccepted(peerId); return; }
      sendToPeer(peerId, { type:'call-decline', busy:true, cid:msg.cid, ts:Date.now() }); return;
    }
    _inc.call(this, peerId, msg);
    const s = this.s; if (s && s.phase === 'ringing'){ s.cid = msg.cid || ''; sendToPeer(peerId, { type:'call-ring', cid:s.cid, ts:Date.now() }); Mesh.dial(peerId);
      clearTimeout(s.to); s.to = setTimeout(() => { if (this.s === s && s.phase === 'ringing'){ sendToPeer(peerId, { type:'call-decline', cid:s.cid, ts:Date.now() }); mark(s.cid); const nm = (state.peers.get(peerId) || {}).name || 'someone'; try{ Notif.add({ type:'call', title:'Missed call from ' + nm, body:'Tap to open the chat.', chat:(state.peers.get(peerId) || {}).chatId }); }catch(e){} note(peerId, 'Missed ' + (s.kind === 'video' ? 'video' : 'voice') + ' call'); this.close(); } }, 45000); }
  };
  Call.link = async function(s){
    const t0 = Date.now();
    while (this.s === s && !s.senders && Date.now() - t0 < 30000){
      const rec = getRec(s.peerId);
      if (rec.pc){ try{ s.pc = rec.pc; s.senders = s.stream.getTracks().map(t => rec.pc.addTrack(t, s.stream)); }catch(e){ s.senders = []; } break; }
      Mesh.dial(s.peerId); await dlSleep(400);
    }
    if (this.s === s && !s.senders) this.close('Could not set up the line. Try again.');
  };
  /* remote media: attach + play as soon as a track arrives, never rely on a later redraw */
  { const _ot = Call.onTrack; Call.onTrack = function(peerId, ev){
      const r = _ot.apply(this, arguments); const s = this.s;
      if (s && s.peerId === peerId){ s.gotTrack = true; const v = document.getElementById('callRemote'); if (v){ if (s.remoteStream && v.srcObject !== s.remoteStream) v.srcObject = s.remoteStream; v.muted = false; v.volume = 1; const pl = () => { const q = v.play && v.play(); if (q && q.catch) q.catch(() => {}); }; pl(); ev.track.addEventListener('unmute', pl); } }
      return r; }; }
  /* real media = inbound RTP bytes are growing (the track "muted" flag is unreliable on some phones) */
  function mediaFlowing(s, pc){
    if (!pc || pc.signalingState === 'closed') return false;
    if (!s.statBusy){ s.statBusy = true; pc.getStats().then(r => { let b = 0; r.forEach(x => { if (x.type === 'inbound-rtp' && !x.isRemote && (x.kind === 'audio' || x.kind === 'video')) b += (x.bytesReceived || 0); }); if (b > 1500 && b > (s.rxB || 0)) s.rxOk = Date.now(); if (b > (s.rxB || 0)) s.rxAt = Date.now(); s.rxB = b; }).catch(() => {}).then(() => { s.statBusy = false; }); }
    return !!s.rxOk;
  }
  Call.accept = async function(){
    const s = this.s; if (!s || s.phase !== 'ringing' || s.starting) return; s.starting = true; this.ringStop(); clearTimeout(s.to);
    try{ s.stream = await this.media(s.kind); }catch(e){ sendToPeer(s.peerId, { type:'call-decline', cid:s.cid, ts:Date.now() }); mark(s.cid); this.close(this.why(e)); return; }
    if (this.s !== s){ s.stream.getTracks().forEach(t => t.stop()); return; }
    s.phase = 'live'; s.startedAt = Date.now(); sendToPeer(s.peerId, { type:'call-accept', cid:s.cid, ts:Date.now() }); this.ui(); this.link(s);
  };
  Call.onAccepted = async function(peerId, msg){
    const s = this.s; if (!s || s.peerId !== peerId || s.phase !== 'calling' || s.starting || !sameCall(s, msg) || stale(msg)) return; s.starting = true;
    clearTimeout(s.to); clearInterval(s.re);
    try{ s.stream = await this.media(s.kind); }catch(e){ sendToPeer(peerId, { type:'call-end', cid:s.cid, ts:Date.now() }); mark(s.cid); this.close(this.why(e)); return; }
    if (this.s !== s){ s.stream.getTracks().forEach(t => t.stop()); return; }
    s.phase = 'live'; s.startedAt = Date.now(); this.ui(); this.link(s);
  };
  Call.declined = function(peerId, msg){ const s = this.s; if (s && s.peerId === peerId && s.phase === 'calling' && sameCall(s, msg) && !stale(msg)){ mark(s.cid); this.close(msg && msg.busy ? 'They are on another call' : 'Call declined'); } };
  Call.ended = function(peerId, msg){
    const s = this.s; if (!s || s.peerId !== peerId || !sameCall(s, msg) || stale(msg)) return; mark(s.cid);
    if (s.phase === 'ringing'){ const nm = (state.peers.get(peerId) || {}).name || 'someone'; try{ Notif.add({ type:'call', title:'Missed call from ' + nm, body:'Tap to open the chat.', chat:(state.peers.get(peerId) || {}).chatId }); }catch(e){} note(peerId, 'Missed ' + (s.kind === 'video' ? 'video' : 'voice') + ' call'); this.close(); return; }
    this.close('Call ended');
  };
  Call.hangup = function(){ const s = this.s; if (!s) return; mark(s.cid); sendToPeer(s.peerId, { type: s.phase === 'ringing' ? 'call-decline' : 'call-end', cid:s.cid, ts:Date.now() }); clearInterval(s.re); this.close(s.phase === 'ringing' ? 'Call declined' : 'Call ended'); };
  { const _close = Call.close; Call.close = function(n){ const s = this.s; if (s){ clearInterval(s.re); if (s.cid) mark(s.cid); try{ if (s.phase === 'live' || s.phase === 'calling') dlCallLog(s); }catch(e){} } return _close.call(this, n); }; }
  /* live watchdog: "Connecting..." until real audio/video arrives; re-negotiates if it stalls; fails cleanly */
  setInterval(() => {
    const s = Call.s; if (!s || s.phase !== 'live') return;
    const rec = state.peers.get(s.peerId); const pc = rec && rec.pc;
    if (pc && s.senders && s.pc && s.pc !== pc && pc.signalingState !== 'closed'){ try{ s.pc = pc; s.senders = s.stream.getTracks().map(t => pc.addTrack(t, s.stream)); s.nudges = 0; s.nudgeAt = Date.now(); }catch(e){} }
    const flowing = mediaFlowing(s, pc);
    if (flowing && !s.linked){ s.linked = true; s.linkedAt = Date.now(); const v = document.getElementById('callRemote'); if (v && s.remoteStream){ v.srcObject = s.remoteStream; v.muted = false; v.play && v.play().catch(() => {}); } }
    const stalled = s.linked && Date.now() - (s.rxAt || s.linkedAt) > 5000;
    if (stalled && pc && Date.now() - (s.restartAt || 0) > 8000){ s.restartAt = Date.now(); try{ pc.restartIce(); }catch(e){} }
    if (s.linked && !s.capped && pc){ s.capped = true; try{ pc.getSenders().forEach(x => { if (x.track && x.track.kind === 'video'){ const pr = x.getParameters(); pr.encodings = (pr.encodings && pr.encodings.length) ? pr.encodings : [{}]; pr.encodings[0].maxBitrate = 700000; x.setParameters(pr).catch(() => {}); } }); }catch(e){} }
    const t = document.getElementById('callTimer');
    if (t) t.textContent = stalled ? 'Poor connection...' : s.linked ? fmtDuration(Date.now() - s.linkedAt) : (Date.now() - s.startedAt > 8000 ? 'Connecting audio...' : 'Connecting...');
    if (!s.linked && s.senders && pc && Date.now() - (s.nudgeAt || s.startedAt) > (pc.connectionState === 'connecting' || pc.connectionState === 'new' ? 15000 : 6000) && (s.nudges || 0) < 4){
      s.nudges = (s.nudges || 0) + 1; s.nudgeAt = Date.now();
      try{ const have = pc.getSenders().filter(x => x.track).length; if (!have) s.senders = s.stream.getTracks().map(x => pc.addTrack(x, s.stream)); else if (pc.signalingState === 'stable'){ try{ pc.restartIce(); }catch(e){} } }catch(e){}
    }
    if (!s.linked && Date.now() - s.startedAt > 40000) Call.close('Could not connect the call. Check both internet connections and try again.');
  }, 500);
})();
/* call log: real record of calls, used by the Calls list */
function dlCallLog(s){
  const a = LS.get('dl.calls', []) || []; const r = state.peers.get(s.peerId) || {};
  a.unshift({ id:uid().slice(0, 8), peer:s.peerId, name:r.name || 'Contact', kind:s.kind, dir:s.dir || (s.phase === 'ringing' ? 'in' : 'out'), ts:Date.now(), dur:s.linkedAt ? Date.now() - s.linkedAt : 0, ok:!!s.linkedAt });
  LS.set('dl.calls', a.slice(0, 60));
}

/* ---- D. groups talk to every member directly; the host is not required ---- */
function dlGroupTargets(chat){
  const me = myPeerId(); const set = new Set();
  (chat.memberIds ? Array.from(chat.memberIds) : []).forEach(p => set.add(p));
  (chat.roster || []).forEach(r => { if (r && r.pid) set.add(r.pid); });
  if (chat.hostPeerId) set.add(chat.hostPeerId); set.delete(me);
  return Array.from(set).filter(p => !Mesh.isBlocked(p));
}
routeOutgoing = function(chat, env){
  if (chat.type === 'direct'){ sendToPeer(chat.peerId, env); return; }
  if (chat.type !== 'group') return;
  if (!chat.isHost) env.mesh = 1;
  dlGroupTargets(chat).forEach(pid => sendToPeer(pid, env));
};
{ const _fg = forwardGroup; forwardGroup = function(chat, from, msg){ if (msg && msg.mesh) return; return _fg(chat, from, msg); }; }
{ const _w = Mesh.wanted.bind(Mesh); Mesh.wanted = function(){ const ids = new Set(_w()); state.chats.forEach(c => { if (c.type === 'group') dlGroupTargets(c).slice(0, 25).forEach(p => ids.add(p)); }); ids.delete(myPeerId()); return Array.from(ids); }; }
/* remember who is in each group so a group still works when its host is away */
(function(){
  let done = false;
  setInterval(() => {
    try{
      const store = LS.get('dl.roster', {}) || {};
      if (!done){ let any = false; state.chats.forEach(c => { if (c.type === 'group' && !c.roster && store[c.id]){ c.roster = store[c.id]; any = true; } }); if (state.chats.size) done = true; if (any) Mesh.tick(); }
      let ch = false; state.chats.forEach(c => { if (c.type === 'group' && c.roster && JSON.stringify(store[c.id]) !== JSON.stringify(c.roster)){ store[c.id] = c.roster; ch = true; } });
      if (ch) LS.set('dl.roster', store);
    }catch(e){}
  }, 3000);
})();

/* ---- E. presence you can trust: direct link or live relay, otherwise last seen ---- */
dlSeenGet = function(id){ const a = (LS.get('dl.seen', {}) || {})[id] || 0; const ch = state.chats.get(id); const p = ch && ch.peerId && state.peers.get(ch.peerId); return Math.max(a, (p && p.lastRx) || 0); };
dlOnline = function(chat){
  if (chat.type !== 'direct') return false; const p = state.peers.get(chat.peerId); if (!p) return false;
  const now = Date.now();
  if (directOpen(p)) return !p.hbSeen || !p.lastRx || now - p.lastRx < 22000;
  return relayAlive(p) || (p.lastRx && now - p.lastRx < 30000);
};
dlHubLabel = function(peerId, conn){ const id = 'd-' + peerId; const chat = state.chats.get(id); if (chat && dlOnline(chat)) return 'Online'; const t = dlSeenGet(id); if (t) return 'Last seen ' + dlRel(t); return 'Offline. Messages deliver when they are back'; };
dlStatusText = function(chat){
  if (chat.type === 'group') return dlGroupTargets(chat).length + 1 + ' members';
  if (dlOnline(chat)) return 'Online now';
  const t = dlSeenGet(chat.id); return t ? 'Last seen ' + dlRel(t) : 'Offline. Messages deliver when they are back';
};

/* ===================================================================
   v5.1 UI: app feel, account and security, rooms, Pip call, calls list
   =================================================================== */
/* ---- app feel: no browser menus, no text-selection toolbar, no image drags (touch devices) ---- */
document.addEventListener('contextmenu', (e) => {
  if (!document.documentElement.classList.contains('is-touch')) return;
  const t = e.target; if (t && t.closest && t.closest('input,textarea,[contenteditable="true"],.sel-ok')) return; e.preventDefault();
}, true);
document.addEventListener('dragstart', (e) => { if (e.target && e.target.tagName === 'IMG') e.preventDefault(); }, true);
document.addEventListener('selectstart', (e) => {
  if (!document.documentElement.classList.contains('is-touch')) return; const t = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement);
  if (t && t.closest && t.closest('input,textarea,[contenteditable="true"],.sel-ok')) return; e.preventDefault();
}, true);

function dlModal(html){
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button>${html}</div></div>`;
  $('#mClose').onclick = closeModal; $('#ov').addEventListener('mousedown', (e) => { if (e.target.id === 'ov') closeModal(); });
}

/* ---- identity key: encrypted backup, sign in, sign out ---- */
const KeyBox = {
  async derive(pass, salt){ const k = await crypto.subtle.importKey('raw', enc3.encode(pass), 'PBKDF2', false, ['deriveKey']); return crypto.subtle.deriveKey({ name:'PBKDF2', salt, iterations:150000, hash:'SHA-256' }, k, { name:'AES-GCM', length:256 }, false, ['encrypt', 'decrypt']); },
  collect(){ const o = {}; for (let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if (k === 'dl.tok') continue; o[k] = localStorage.getItem(k); } return o; },
  async pack(pass){
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, await this.derive(pass, salt), enc3.encode(JSON.stringify({ v:1, at:Date.now(), name:state.profile.name || '', ls:this.collect() })));
    return 'DLKEY1.' + toB64(salt) + '.' + toB64(iv) + '.' + toB64(ct);
  },
  async unpack(text, pass){
    const p = String(text || '').trim().split('.'); if (p[0] !== 'DLKEY1' || p.length !== 4) throw new Error('format');
    const pt = await crypto.subtle.decrypt({ name:'AES-GCM', iv:base64ToBytes(p[2]) }, await this.derive(pass, base64ToBytes(p[1])), base64ToBytes(p[3]));
    const o = JSON.parse(dec3.decode(pt)); if (!o || !o.ls) throw new Error('data'); return o;
  }
};
function dlBackupKey(){
  dlModal(`<h3>Back up your key</h3><p class="desc">This saves your identity, contacts, groups, Eddies and settings in one encrypted file. Choose a passphrase you will remember. Without it the file cannot be opened.</p>
    <label class="fld"><span class="lb">Passphrase</span><input class="inp" id="kbP" type="password" autocomplete="new-password" placeholder="At least 6 characters"></label>
    <div class="acct-msg" id="kbM"></div><div class="modal-actions"><button class="btn" id="kbGo" type="button">Save key file</button></div>`);
  $('#kbGo').onclick = async () => {
    const p = $('#kbP').value; if (p.length < 6){ $('#kbM').textContent = 'Use at least 6 characters.'; return; }
    $('#kbGo').disabled = true; $('#kbM').textContent = 'Encrypting...';
    try{
      const txt = await KeyBox.pack(p); LS.set('dl.keyAt', Date.now()); try{ dlAccountPaint(); }catch(e){} const blob = new Blob([txt], { type:'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = 'Driftline-key-' + (state.profile.name || 'me').replace(/[^\w-]+/g, '') + '.dlkey'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      $('#kbM').textContent = 'Saved. Keep this file somewhere safe.'; $('#kbGo').disabled = false;
    }catch(e){ $('#kbM').textContent = 'Could not create the key file.'; $('#kbGo').disabled = false; }
  };
}
function dlRestoreKey(){
  dlModal(`<h3>Sign in with a key</h3><p class="desc">Choose the key file you saved, then enter its passphrase. This replaces everything currently on this device.</p>
    <label class="fld"><span class="lb">Key file</span><input class="inp" id="krF" type="file" accept=".dlkey,.txt,text/plain"></label>
    <label class="fld"><span class="lb">Passphrase</span><input class="inp" id="krP" type="password" autocomplete="current-password"></label>
    <div class="acct-msg" id="krM"></div><div class="modal-actions"><button class="btn" id="krGo" type="button">Sign in</button></div>`);
  $('#krGo').onclick = async () => {
    const f = $('#krF').files[0], p = $('#krP').value; if (!f || !p){ $('#krM').textContent = 'Choose the file and enter the passphrase.'; return; }
    $('#krGo').disabled = true; $('#krM').textContent = 'Checking...';
    try{
      const o = await KeyBox.unpack(await f.text(), p); window.__wiping = true;
      localStorage.clear(); Object.keys(o.ls).forEach(k => { try{ localStorage.setItem(k, o.ls[k]); }catch(e){} });
      try{ localStorage.setItem('dl.tok', Math.random().toString(36).slice(2, 14) + Date.now().toString(36)); }catch(e){}
      $('#krM').textContent = 'Signed in as ' + (o.name || 'your account') + '. Reloading...'; setTimeout(() => location.replace(baseUrl()), 700);
    }catch(e){ $('#krM').textContent = 'That passphrase or file did not work.'; $('#krGo').disabled = false; }
  };
}
async function dlWipeAll(){
  window.__wiping = true;
  try{ localStorage.clear(); sessionStorage.clear(); }catch(e){}
  try{ const dbs = indexedDB.databases ? await indexedDB.databases() : []; dbs.forEach(d => { try{ indexedDB.deleteDatabase(d.name); }catch(e){} }); }catch(e){}
  try{ if (window.caches){ const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); } }catch(e){}
  setTimeout(() => location.replace(baseUrl()), 400);
}
function dlSignOut(){
  const backed = LS.get('dl.keyAt', 0);
  dlModal(`<h3>Sign out of this device?</h3><p class="desc">Your chats, contacts, groups and Eddies will be removed from this device and Driftline will start fresh. ${backed ? 'Your last key backup was ' + dlRel(backed) + '. Back up again if you changed anything.' : 'You have not backed up your key yet. Without a backup you cannot get your contacts and groups back.'}</p>
    <div class="modal-actions" style="flex-direction:column;align-items:stretch;gap:8px"><button class="btn" id="soBk" type="button">Back up my key first</button><button class="btn danger" id="soGo" type="button">Sign out and delete</button></div>`);
  $('#soBk').onclick = dlBackupKey; $('#soGo').onclick = () => { try{ Notif.clear(); }catch(e){} dlWipeAll(); };
}

/* ---- app lock (PIN kept only on this device) ---- */
const AppLock = {
  cfg(){ return LS.get('dl.lock', null); },
  async hash(pin, salt){ return sha256hex('lock|' + salt + '|' + pin); },
  async set(pin){ const salt = rndHex(8); LS.set('dl.lock', { salt, h:await this.hash(pin, salt) }); },
  async check(pin){ const c = this.cfg(); return !!c && (await this.hash(pin, c.salt)) === c.h; },
  off(){ LS.del ? LS.del('dl.lock') : localStorage.removeItem('dl.lock'); },
  show(){
    if (!this.cfg() || document.getElementById('lockScr')) return;
    const el = document.createElement('div'); el.id = 'lockScr';
    el.innerHTML = `<div class="lk-card"><img src="icon-192.png" alt="" width="64" height="64"><h3>Driftline is locked</h3><p id="lkM">Enter your PIN</p><input id="lkI" type="password" inputmode="numeric" autocomplete="off" maxlength="8" aria-label="PIN"><button class="btn" id="lkGo" type="button">Unlock</button><button class="lk-forgot" id="lkF" type="button">Forgot PIN</button></div>`;
    document.body.appendChild(el); document.body.classList.add('locked');
    let bad = 0, until = 0; const i = $('#lkI'); setTimeout(() => { try{ i.focus(); }catch(e){} }, 120);
    const go = async () => {
      if (Date.now() < until){ $('#lkM').textContent = 'Wait ' + Math.ceil((until - Date.now()) / 1000) + ' s'; return; }
      if (await this.check(i.value)){ el.remove(); document.body.classList.remove('locked'); }
      else { bad++; i.value = ''; $('#lkM').textContent = bad >= 5 ? 'Too many tries. Wait 30 s.' : 'Wrong PIN'; if (bad >= 5){ until = Date.now() + 30000; bad = 0; } }
    };
    $('#lkGo').onclick = go; i.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    $('#lkF').onclick = () => { $('#lkM').textContent = 'Signing out deletes this device\'s data. Tap again to confirm.'; $('#lkF').onclick = () => dlWipeAll(); };
  }
};
(function(){
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 45000) AppLock.show(); });
  AppLock.show();
})();
function dlSetupLock(){
  const on = !!AppLock.cfg();
  if (on){ dlModal(`<h3>App lock</h3><p class="desc">Driftline asks for your PIN when it opens and after it has been in the background for a minute.</p><div class="modal-actions" style="flex-direction:column;align-items:stretch;gap:8px"><button class="btn" id="alC" type="button">Change PIN</button><button class="btn danger" id="alO" type="button">Turn off</button></div>`);
    $('#alO').onclick = () => { AppLock.off(); closeModal(); toast('App lock is off'); try{ dlAccountPaint(); }catch(e){} }; $('#alC').onclick = () => { closeModal(); dlSetPin(); }; return; }
  dlSetPin();
}
function dlSetPin(){
  dlModal(`<h3>Choose a PIN</h3><p class="desc">4 to 8 digits. It is stored only on this device and cannot be recovered, so pick one you will remember.</p><label class="fld"><span class="lb">PIN</span><input class="inp" id="pnA" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label><label class="fld"><span class="lb">Repeat PIN</span><input class="inp" id="pnB" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label><div class="acct-msg" id="pnM"></div><div class="modal-actions"><button class="btn" id="pnGo" type="button">Turn on</button></div>`);
  $('#pnGo').onclick = async () => { const a = $('#pnA').value, b = $('#pnB').value; if (!/^\d{4,8}$/.test(a)){ $('#pnM').textContent = 'Use 4 to 8 digits.'; return; } if (a !== b){ $('#pnM').textContent = 'The PINs do not match.'; return; } await AppLock.set(a); closeModal(); toast('App lock is on'); try{ dlAccountPaint(); }catch(e){} };
}
function dlAccountPaint(){
  const k = LS.get('dl.keyAt', 0); const kb = document.getElementById('acKeyS'); if (kb) kb.textContent = k ? 'Last backup ' + dlRel(k) : 'Not backed up yet';
  const l = document.getElementById('acLock'); if (l) l.textContent = AppLock.cfg() ? 'On' : 'Set up';
  const nm = (state.profile && state.profile.name || '').trim(); const on = !!nm;
  const who = document.getElementById('acWho'); if (who) who.innerHTML = on ? '<b>Signed in as ' + esc(nm) + '</b><span>This device holds your Driftline identity</span>' : '<b>You are not signed in</b><span>Sign in with a key file, or pick a name to start fresh</span>';
  [['acRowBk', on], ['acRowOut', on], ['acRowLock', on], ['acRowNew', !on]].forEach(x => { const r = document.getElementById(x[0]); if (r) r.style.display = x[1] ? '' : 'none'; });
}
setInterval(() => { try{ if (document.getElementById('s-account')) dlAccountPaint(); }catch(e){} }, 2000);
setInterval(() => {
  try{
    const prof = document.getElementById('s-profile'); if (!prof || document.getElementById('s-account')) return;
    const sec = document.createElement('section'); sec.className = 'panel set-sec'; sec.id = 's-account';
    sec.innerHTML = `<h4>Account and security</h4><p class="hint">Driftline has no passwords or sign-up. Your identity is a key kept on this device. Back it up to sign in on another phone or computer.</p>
      <div class="acct-list">
        <div class="acct-row acct-who"><div id="acWho"></div></div>
        <div class="acct-row" id="acRowNew"><div><b>Start fresh</b><span>Choose a name and begin</span></div><button class="btn ghost sm" id="acNew" type="button">Start</button></div>
        <div class="acct-row" id="acRowBk"><div><b>Back up your key</b><span id="acKeyS">Not backed up yet</span></div><button class="btn ghost sm" id="acBk" type="button">Back up</button></div>
        <div class="acct-row"><div><b>Sign in with a key</b><span>Restore your account from a key file</span></div><button class="btn ghost sm" id="acRs" type="button">Sign in</button></div>
        <div class="acct-row" id="acRowLock"><div><b>App lock</b><span>Ask for a PIN when Driftline opens</span></div><button class="btn ghost sm" id="acLock" type="button">Set up</button></div>
        <div class="acct-row"><div><b>Connection check</b><span>Test messages, calls, microphone and updates</span></div><button class="btn ghost sm" id="acHealth" type="button">Run</button></div>
        <div class="acct-row" id="acRowOut"><div><b>Sign out</b><span>Remove everything from this device</span></div><button class="btn danger sm" id="acOut" type="button">Sign out</button></div>
      </div>`;
    prof.after(sec); $('#acBk').onclick = dlBackupKey; $('#acRs').onclick = dlRestoreKey; $('#acLock').onclick = dlSetupLock; $('#acOut').onclick = dlSignOut; $('#acHealth').onclick = dlHealth; $('#acNew').onclick = () => { try{ askNameThen(() => dlAccountPaint()); }catch(e){} }; dlAccountPaint();
    const nav = document.getElementById('setNav'); if (nav && !nav.querySelector('[data-s="account"]')){ const b = document.createElement('button'); b.type = 'button'; b.dataset.s = 'account'; b.textContent = 'Account'; b.onclick = () => { sec.scrollIntoView({ behavior:'smooth', block:'start' }); }; const first = nav.querySelector('[data-s="profile"]'); if (first) first.after(b); else nav.prepend(b); }
  }catch(e){}
}, 700);

/* ---- rooms get a proper lobby card instead of cramped header buttons ---- */
function dlIsRoom(chat){ return !!chat && chat.type === 'group' && (chat.room || /^Biscly (voice|video) room$/i.test(chat.name || '')); }
setInterval(() => {
  try{
    const chat = state.chats.get(state.activeChatId); const msgs = document.getElementById('messages'); const old = document.getElementById('roomCard');
    if (!chat || state.view !== 'chat' || !msgs || !dlIsRoom(chat)){ if (old) old.remove(); return; }
    const n = dlGroupTargets(chat).length + 1; const live = !!(window.GCall && GCall.s && GCall.s.chatId === chat.id);
    const html = `<div class="rc-ico">${/video/i.test(chat.name) ? svgVideo() : svgPhone()}</div><div class="rc-t"><b>${esc(chat.name)}</b><span>${n} ${n === 1 ? 'person' : 'people'} in this room${live ? ' · call in progress' : ''}</span></div>
      <div class="rc-act"><button type="button" class="btn sm" data-rc="audio">${svgPhone()}<span>Voice</span></button><button type="button" class="btn sm" data-rc="video">${svgVideo()}<span>Video</span></button><button type="button" class="btn ghost sm" data-rc="link"><span>Invite</span></button></div>`;
    if (old && old.dataset.k === html) return; const el = old || document.createElement('div'); el.id = 'roomCard'; el.dataset.k = html; el.innerHTML = html;
    if (!old) msgs.parentNode.insertBefore(el, msgs);
    el.querySelectorAll('[data-rc]').forEach(b => b.onclick = () => {
      const k = b.dataset.rc; if (k === 'link'){ const l = groupLink(chat); if (navigator.share){ navigator.share({ title:chat.name, text:'Join my Driftline room', url:l }).catch(() => {}); } else { try{ navigator.clipboard.writeText(l); toast('Invite link copied'); }catch(e){ toast(l); } } return; }
      try{ GCall.start(chat, k); }catch(e){ toast('Could not start the call'); } });
  }catch(e){}
}, 900);

/* ---- Pip call: Meta-AI-style voice screen with live wave, suggestions and a timer ---- */
{
  const _ui = PipCall.ui;
  PipCall.ui = function(){
    _ui.call(this); const el = document.getElementById('pipCall'); if (!el) return;
    const mid = el.querySelector('.pc-mid'); const line = document.getElementById('pcLine');
    const wave = document.createElement('div'); wave.className = 'pc-wave'; wave.innerHTML = '<i></i><i></i><i></i><i></i><i></i><i></i><i></i>'; mid.insertBefore(wave, line);
    const top = el.querySelector('.pc-top'); const tm = document.createElement('small'); tm.id = 'pcTime'; tm.textContent = '0:00'; top.appendChild(tm);
    const t0 = Date.now(); clearInterval(this._tm); this._tm = setInterval(() => { const t = document.getElementById('pcTime'); if (!t || !this.on){ clearInterval(this._tm); return; } t.textContent = fmtDuration(Date.now() - t0); }, 1000);
    const chips = document.createElement('div'); chips.className = 'pc-chips';
    ['What can you do?', 'Tell me something interesting', 'Help me write a message', 'Quiz me'].forEach(q => { const b = document.createElement('button'); b.type = 'button'; b.textContent = q; b.onclick = () => { try{ speechSynthesis.cancel(); }catch(e){} this.stopListen(); this.turn(q); }; chips.appendChild(b); });
    el.insertBefore(chips, el.querySelector('.pc-bar'));
  };
}

/* ---- calls list: a real record of voice and video calls ---- */
function dlCallsSheet(){
  const a = LS.get('dl.calls', []) || [];
  if (!a.length){ openSheet('Calls', [{ label:'No calls yet', sub:'Calls you make and receive appear here.' }]); return; }
  const items = a.slice(0, 14).map(c => ({ label:(c.dir === 'in' ? (c.ok ? 'Incoming' : 'Missed') : 'Outgoing') + ' ' + (c.kind === 'video' ? 'video' : 'voice') + ' call · ' + c.name, sub:dlRel(c.ts) + (c.dur ? ' · ' + fmtDuration(c.dur) : '') + ' · Tap to call back', fn:() => { try{ Call.request(c.peer, c.kind); }catch(e){} } }));
  openSheet('Calls', items);
}
window.dlCallsSheet = dlCallsSheet;

/* ---- larger profile picture for direct links (the relay keeps using the small one) ---- */
(function(){
  let last = null;
  async function big(){
    const url = state && state.profile && state.profile.avatarUrl; if (url === last) return; last = url;
    if (!url){ window.__myThumbL = ''; return; }
    try{
      const img = new Image(); img.crossOrigin = 'anonymous'; await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
      for (const [px, q] of [[128, 0.78], [96, 0.7], [80, 0.6], [64, 0.55]]){
        const c = document.createElement('canvas'); c.width = c.height = px; const x = c.getContext('2d'); const s = Math.min(img.width, img.height);
        x.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, px, px); const d = c.toDataURL('image/jpeg', q); if (d.length < 15000){ window.__myThumbL = d; return; }
      }
    }catch(e){ window.__myThumbL = ''; }
  }
  setInterval(big, 3500); setTimeout(big, 900);
})();

/* handle for diagnostics and tests */
window.__dl = { state, Call, GCall, Hub, Sig, Mesh, LS, hubSend, getRec, dlGroupTargets, Bis, PipCall, BisEd };
document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('#bisRetry'); if (!b) return; b.textContent = 'Trying...'; try{ window.__dlClaim(); window.__dlKick(); Bis.presence(); }catch(x){} setTimeout(() => { try{ Bis.paint(); }catch(x){} }, 2500); });
/* Calls shortcut in the Chats header */
setInterval(() => { const w = document.querySelector('.cp-tools'); if (!w || w.querySelector('.cp-calls')) return; const b = document.createElement('button'); b.type = 'button'; b.className = 'icon-btn cp-calls'; b.setAttribute('aria-label', 'Calls'); b.innerHTML = svgPhone(); b.onclick = dlCallsSheet; w.insertBefore(b, w.firstChild); }, 1200);
/* inside a room the lobby card carries the call buttons, so the header stays clean */
setInterval(() => { try{ document.body.classList.toggle('in-room', state.view === 'chat' && dlIsRoom(state.chats.get(state.activeChatId))); }catch(e){} }, 500);

/* ===================================================================
   v5.2: Biscly files, Eddy pictures, live Pip wave, connection check, desktop labels
   =================================================================== */
function dlEdAv(e, sz){
  if (e && e.avatar && typeof e.avatar === 'string' && /^(data:image\/|https?:)/.test(e.avatar)) return `<span class="avatar" style="width:${sz}px;height:${sz}px;background:none"><img src="${esc(e.avatar)}" alt="" style="width:100%;height:100%;border-radius:inherit;object-fit:cover"></span>`;
  return dlAv(e && (e.id || e.name), e && e.name, edThumbFor(e), sz);
}
/* an Eddy answers when its owner mentions it in Biscly too */
{ const _say = Bis.say; Bis.say = async function(t, ed){ const ok = await _say.call(this, t, ed); if (ok && !ed){ try{ BisEd.onChat({ self:true, mine:true, x:String(t), n:state.profile.name || 'Me', from:myPeerId(), mid:'self' + uid(), ts:Date.now() }); }catch(e){} } return ok; }; }
/* files and photos in Biscly (kept on the relay for about 3 hours) */
function dlShrinkImage(file, max, q){
  return new Promise((ok, no) => { const img = new Image(); const u = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u); c.toBlob(b => b ? ok(b) : no(new Error('img')), 'image/jpeg', q); };
    img.onerror = () => { URL.revokeObjectURL(u); no(new Error('img')); }; img.src = u; });
}
const dlAscii = (s) => String(s).replace(/[\u0080-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
Bis.sendFile = async function(file){
  if (!state.profile.name){ askNameThen(() => {}); return false; }
  if (Settings.bisOn === false){ toast('Biscly is turned off'); return false; }
  if (Date.now() - this.lastSend < 1500){ toast('Easy, one at a time'); return false; } this.lastSend = Date.now();
  let blob = file, name = (file.name || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 60) || 'file'; const isImg = /^image\//.test(file.type) && file.type !== 'image/gif';
  try{ if (isImg){ blob = await dlShrinkImage(file, 1600, 0.82); name = name.replace(/\.\w+$/, '') + '.jpg'; } }catch(e){ blob = file; }
  if (blob.size > 8 * 1024 * 1024){ toast('Files can be up to 8 MB'); return false; }
  const me = this.me(); const meta = { t:'m', mid:uid().slice(0, 12), from:me.id, n:me.n, x:(/^image\//.test(file.type) ? 'Photo: ' : 'File: ') + name.slice(0, 40), ts:Date.now() };
  if (me.a && me.a.length < 1500) meta.a = me.a;
  toast('Sending...');
  try{
    const w = Hub.limitUntil - Date.now(); if (w > 0 && w < 15000) await dlSleep(w + 200);
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 60000);
    const r = await fetch(Hub.base + '/' + BIS_TOPIC, { method:'PUT', body:blob, headers:{ Filename:name, Message:dlAscii(JSON.stringify(meta)) }, signal:ctl.signal }); clearTimeout(tm);
    if (r.ok){ if (!LS.get('dl.bisFileNote', false)){ LS.set('dl.bisFileNote', true); toast('Sent. Shared files stay available for about 3 hours.'); } else toast('Sent'); return true; }
    toast(r.status === 429 ? 'The relay is busy. Try again in a moment.' : 'Could not send the file.');
  }catch(e){ toast('Could not send the file. Check your connection.'); }
  return false;
};
function bisFileHtml(m){
  const f = m && m.file; if (!f || !f.u) return '';
  const nm = esc(f.n || 'file'); const sz = f.s ? (f.s > 1048576 ? (f.s / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.s / 1024)) + ' KB') : '';
  if (/^image\//.test(f.t || '')) return `<a class="bis-img" href="${esc(f.u)}" target="_blank" rel="noopener noreferrer"><img src="${esc(f.u)}" alt="${nm}" loading="lazy"></a>`;
  return `<a class="bis-file" href="${esc(f.u)}" target="_blank" rel="noopener noreferrer"><svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M7 3h7l5 5v13H7V3z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3v5h5" stroke="currentColor" stroke-width="1.8"/></svg><span><b>${nm}</b><i>${esc(sz)}</i></span></a>`;
}
/* Pip call: bars really follow Pip's voice and yours, independent of CSS motion settings */
(function(){
  let lastPartial = '';
  try{ const sp = speechSynthesis.speak.bind(speechSynthesis); speechSynthesis.speak = function(u){ try{ u.addEventListener('boundary', () => { PipCall.amp = 1; }); u.addEventListener('start', () => { PipCall.amp = 1; }); }catch(e){} return sp(u); }; }catch(e){}
  PipCall.amp = 0;
  setInterval(() => {
    if (!PipCall.on) return; const bars = document.querySelectorAll('#pipCall .pc-wave i'); if (!bars.length) return;
    const ph = PipCall.phase, t = Date.now() / 1000;
    if (PipCall.partial !== lastPartial){ lastPartial = PipCall.partial; PipCall.amp = Math.max(PipCall.amp, 0.9); }
    const base = ph === 'speaking' ? 0.42 : ph === 'listening' ? 0.1 + PipCall.amp * 0.7 : ph === 'thinking' ? 0.16 : 0.05;
    bars.forEach((b, i) => { const w = 0.55 + 0.45 * Math.sin(t * (5 + i * 1.9) + i * 1.3); const extra = ph === 'speaking' ? PipCall.amp * 0.45 * Math.abs(Math.sin(t * 8 + i)) : 0; b.style.height = Math.round(8 + (base * w + extra) * 56) + 'px'; });
    PipCall.amp *= 0.82;
  }, 70);
})();
/* connection check: real tests with a fix next to each result */
async function dlHealth(){
  dlModal(`<h3>Connection check</h3><p class="desc">Testing what Driftline needs to deliver messages and calls.</p><div id="hcList" class="hc-list"></div><div class="modal-actions"><button class="btn" id="hcAgain" type="button">Run again</button></div>`);
  const list = $('#hcList'); const row = (id, t) => { list.insertAdjacentHTML('beforeend', `<div class="hc-row" id="hc-${id}"><i class="hc-dot"></i><div><b>${t}</b><span>Checking...</span></div></div>`); };
  const set = (id, st, msg, act) => { const r = document.getElementById('hc-' + id); if (!r) return; r.dataset.s = st; r.querySelector('span').textContent = msg; const old = r.querySelector('button'); if (old) old.remove(); if (act){ const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost sm'; b.textContent = act[0]; b.onclick = act[1]; r.appendChild(b); } };
  const run = async () => {
    list.innerHTML = ''; ['net:Internet', 'relay:Message delivery', 'line:Live line for calls', 'tab:This window', 'mic:Microphone', 'cam:Camera', 'notif:Notifications', 'ver:Version'].forEach(x => { const a = x.split(':'); row(a[0], a[1]); });
    set('net', navigator.onLine ? 'ok' : 'bad', navigator.onLine ? 'Your device reports a connection' : 'You are offline');
    try{ const t0 = Date.now(); const ctl = new AbortController(); setTimeout(() => ctl.abort(), 9000); const r = await fetch(Hub.base + '/v1/health', { cache:'no-store', signal:ctl.signal });
      if (r.status === 429) set('relay', 'warn', 'The relay is busy right now. It retries by itself.', ['Retry', () => { Hub.limitUntil = 0; window.__dlKick(); }]);
      else if (r.ok) set('relay', Hub.st === 'online' ? 'ok' : 'warn', Hub.st === 'online' ? 'Reachable and connected (' + (Date.now() - t0) + ' ms)' : 'Reachable, connecting now', Hub.st === 'online' ? null : ['Reconnect', () => { window.__dlClaim(); window.__dlKick(); }]);
      else set('relay', 'bad', 'The relay answered with an error', ['Reconnect', () => { window.__dlClaim(); window.__dlKick(); }]);
    }catch(e){ set('relay', 'bad', 'Could not reach the relay. Your network may be blocking it.', ['Reconnect', () => { window.__dlClaim(); window.__dlKick(); }]); }
    set('line', Sig.ready ? 'ok' : 'warn', Sig.ready ? 'Connected. Calls and fast chat are available' : 'Not connected yet. Messages still deliver through the relay', Sig.ready ? null : ['Reconnect', () => { window.__dlClaim(); window.__dlKick(); }]);
    set('tab', window.__iOwn ? 'ok' : 'warn', window.__iOwn ? 'This window is the active Driftline' : 'Driftline is active in another tab or window', window.__iOwn ? null : ['Use this one', () => { window.__dlClaim(); }]);
    for (const k of ['microphone', 'camera']){ const id = k === 'microphone' ? 'mic' : 'cam'; try{ const p = await navigator.permissions.query({ name:k }); set(id, p.state === 'granted' ? 'ok' : p.state === 'denied' ? 'bad' : 'warn', p.state === 'granted' ? 'Allowed' : p.state === 'denied' ? 'Blocked. Allow it in the browser site settings' : 'Not asked yet. You will be asked on your first call'); }catch(e){ set(id, 'warn', 'Asked when you start a call'); } }
    if (!('Notification' in window)) set('notif', 'warn', 'Not supported in this browser');
    else set('notif', Notification.permission === 'granted' ? 'ok' : Notification.permission === 'denied' ? 'bad' : 'warn', Notification.permission === 'granted' ? 'On' : Notification.permission === 'denied' ? 'Blocked in the browser site settings' : 'Off', Notification.permission === 'default' ? ['Allow', async () => { try{ await Notification.requestPermission(); }catch(e){} run(); }] : null);
    try{ const r = await fetch('version.json?' + Date.now(), { cache:'no-store' }); const j = await r.json(); set('ver', j.version === APP_VERSION ? 'ok' : 'warn', j.version === APP_VERSION ? 'You have the latest version (' + APP_VERSION + ')' : 'Version ' + j.version + ' is available. You have ' + APP_VERSION, j.version === APP_VERSION ? null : ['Update', () => { try{ checkForUpdate(true); }catch(e){ location.reload(); } }]); }catch(e){ set('ver', 'warn', 'Could not check for updates'); }
  };
  $('#hcAgain').onclick = run; run();
}
window.dlHealth = dlHealth;
/* desktop: labelled navigation that matches the phone tabs */
(function(){
  const names = { chats:'Chats', biscly:'Biscly', home:'Home', create:'Create', search:'Search', settings:'You' };
  const t = setInterval(() => { const rail = document.querySelector('.rail'); if (!rail) return; clearInterval(t);
    rail.querySelectorAll('.rail-btn').forEach(b => { const n = names[b.dataset.nav]; if (!n) return; b.setAttribute('aria-label', n); if (!b.querySelector('.rl')){ const s = document.createElement('span'); s.className = 'rl'; s.textContent = n; b.appendChild(s); } });
    if (!rail.querySelector('[data-nav="crayon"]')){ const bi = rail.querySelector('[data-nav="biscly"]'); const b = document.createElement('button'); b.className = 'rail-btn'; b.dataset.nav = 'crayon'; b.setAttribute('aria-label', 'Explore'); b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/></svg><span class="rl">Explore</span>'; b.onclick = (e) => { e.stopPropagation(); const c = document.querySelector('.band-btn'); if (c) c.click(); }; if (bi) bi.after(b); }
  }, 400);
})();

/* v5.3: Explore is a Driftline screen */
(function(){ const t = document.querySelector('#bandOverlay .band-title'); if (t) t.textContent = 'Explore';
  const b = document.querySelector('#bandOverlay .band-back'); if (b){ const sp = b.lastChild; if (sp && sp.nodeType === 3) sp.textContent = ' Back'; } })();


/* ======================= v5.4 ======================= */
/* ---- A. Eddy / Biscly bubble text: light formatting (bold, code, lists, line breaks) ---- */
function dlRich(x){
  let t = esc(String(x || ''));
  t = t.replace(/`([^`\n]{1,200})`/g, '<code>$1</code>').replace(/\*\*([^*\n]{1,200})\*\*/g, '<b>$1</b>');
  t = t.replace(/^\s*[-•]\s+(.+)$/gm, '<span class="li">$1</span>').replace(/\n/g, '<br>');
  return emojify(linkify(t));
}

/* ---- B. one box for ANY AI key ---- */
const KeyKit = (function(){
  const P = [
    { id:'groq', name:'Groq', rx:/^gsk_/, url:'https://api.groq.com/openai/v1', pref:[/llama-3\.3-70b/, /llama-3\.1-70b/, /llama-3\.1-8b/, /gemma/] },
    { id:'openrouter', name:'OpenRouter', rx:/^sk-or-/, url:'https://openrouter.ai/api/v1', pref:[/llama-3\.3-70b-instruct:free/, /:free$/, /llama-3\.3-70b/] },
    { id:'hf', name:'Hugging Face', rx:/^hf_/, url:'https://router.huggingface.co/v1', pref:[/Llama-3\.3-70B/, /Qwen2\.5-72B/, /Llama-3\.1-8B/] },
    { id:'together', name:'Together AI', rx:/^tgp_v1_/, url:'https://api.together.xyz/v1', pref:[/Llama-3\.3-70B-Instruct-Turbo$/, /Llama-3\.1-8B-Instruct-Turbo/, /Llama-3/] },
    { id:'gemini', name:'Google Gemini', rx:/^AIza/, url:'https://generativelanguage.googleapis.com/v1beta/openai', pref:[/gemini-2\.5-flash$/, /gemini-2\.0-flash$/, /gemini-1\.5-flash/], strip:/^models\// },
    { id:'xai', name:'xAI', rx:/^xai-/, url:'https://api.x.ai/v1', pref:[/grok-3-mini/, /grok/] },
    { id:'perplexity', name:'Perplexity', rx:/^pplx-/, url:'https://api.perplexity.ai', fixed:['sonar', 'sonar-pro'] },
    { id:'cerebras', name:'Cerebras', rx:/^csk-/, url:'https://api.cerebras.ai/v1', pref:[/llama-3\.3-70b/, /llama/] },
    { id:'fireworks', name:'Fireworks', rx:/^fw_/, url:'https://api.fireworks.ai/inference/v1', fixed:['accounts/fireworks/models/llama-v3p3-70b-instruct'] },
    { id:'nvidia', name:'NVIDIA', rx:/^nvapi-/, url:'https://integrate.api.nvidia.com/v1', pref:[/llama-3\.3-70b/, /llama/] },
    { id:'anthropic', name:'Anthropic', rx:/^sk-ant-/, url:'https://api.anthropic.com/v1', fixed:['claude-sonnet-4-5', 'claude-3-5-haiku-latest'], anth:true },
    { id:'deepseek', name:'DeepSeek', rx:/^sk-[a-f0-9]{32}$/, url:'https://api.deepseek.com/v1', pref:[/deepseek-chat/] },
    { id:'openai', name:'OpenAI', rx:/^sk-/, url:'https://api.openai.com/v1', pref:[/^gpt-4o-mini$/, /^gpt-4\.1-mini$/, /^gpt-4o$/] },
    { id:'cohere', name:'Cohere', rx:null, url:'https://api.cohere.ai/compatibility/v1', pref:[/command-a-03/, /command-r-plus/, /command-r/] },
    { id:'mistral', name:'Mistral', rx:null, url:'https://api.mistral.ai/v1', pref:[/mistral-small-latest/, /mistral-large-latest/, /mistral/] },
    { id:'together2', name:'Together AI', rx:null, url:'https://api.together.xyz/v1', pref:[/Llama-3\.3-70B-Instruct-Turbo$/, /Llama-3/], hex64:true }
  ];
  const BAD = /embed|whisper|tts|guard|moderat|rerank|vision-only|image|dall|speech|audio|transcri|stable|flux/i;
  const hdr = (p, key) => p.anth ? { 'x-api-key':key, 'anthropic-version':'2023-06-01', 'anthropic-dangerous-direct-browser-access':'true', 'Content-Type':'application/json' } : { Authorization:'Bearer ' + key, 'Content-Type':'application/json' };
  async function f(url, init, ms){ const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 12000); try{ return await fetch(url, Object.assign({ signal:c.signal }, init)); } finally { clearTimeout(t); } }
  async function listModels(p, key){
    if (p.fixed) return p.fixed.slice();
    const r = await f(p.url + '/models', { headers:hdr(p, key) });
    if (r.status === 401 || r.status === 403) throw { bad:true };
    if (!r.ok) throw { net:true };
    const j = await r.json(); const arr = Array.isArray(j) ? j : (j.data || j.models || []);
    return arr.map(m => typeof m === 'string' ? m : (m.id || m.name)).filter(Boolean).map(s => p.strip ? s.replace(p.strip, '') : s);
  }
  function rank(p, ids){
    const ok = ids.filter(i => !BAD.test(i)); const out = [];
    (p.pref || []).forEach(rx => ok.forEach(i => { if (rx.test(i) && !out.includes(i)) out.push(i); }));
    ok.forEach(i => { if (!out.includes(i)) out.push(i); });
    return (p.fixed ? ids : out).slice(0, 4);
  }
  async function chatOk(p, key, model){
    const body = p.anth ? { model, max_tokens:12, messages:[{ role:'user', content:'Reply with: ready' }] } : { model, max_tokens:12, messages:[{ role:'user', content:'Reply with: ready' }] };
    const r = await f(p.url + (p.anth ? '/messages' : '/chat/completions'), { method:'POST', headers:hdr(p, key), body:JSON.stringify(body) }, 25000);
    if (r.status === 401 || r.status === 403) throw { bad:true };
    return r.ok;
  }
  function candidates(key){
    const hex64 = /^[a-f0-9]{64}$/.test(key);
    const sure = P.filter(p => p.rx && p.rx.test(key));
    if (sure.length) return sure.sort((a, b) => (b.rx.source.length - a.rx.source.length));
    return P.filter(p => !p.rx && (!p.hex64 || hex64));
  }
  async function connect(raw, say){
    const key = String(raw || '').replace(/^Bearer\s+/i, '').replace(/[\s"']/g, '');
    if (key.length < 16) return { ok:false, msg:'That does not look like a full key. Copy the whole thing and paste it again.' };
    if (/^https?:/i.test(key)) return { ok:false, msg:'That is a web address. Paste the secret key, not a link.' };
    let any = false, netErr = false;
    for (const p of candidates(key)){
      say('Checking ' + p.name + '...');
      let ids; try{ ids = await listModels(p, key); }catch(e){ if (e && e.net) netErr = true; if (e && e.bad) any = any; continue; }
      for (const model of rank(p, ids)){
        say('Testing ' + p.name + ' with ' + model.split('/').pop() + '...');
        try{ if (await chatOk(p, key, model)){
          Settings.provider = 'custom'; Settings.customUrl = p.url + (p.anth ? '/messages' : '/chat/completions'); Settings.customKey = key; Settings.customModel = model; Settings.customLabel = p.name; Settings.customStyle = p.anth ? 'anthropic' : ''; saveSettings();
          return { ok:true, name:p.name, model };
        } }catch(e){ if (e && e.bad) break; }
      }
    }
    return { ok:false, msg: netErr ? 'Could not reach the service. Check your internet and try again.' : 'That key was not accepted. Check that you copied it fully and that it is still active.' };
  }
  return { connect, providers:P };
})();

/* the settings page: a single "paste your key" box */
(function(){
  const _r = edRenderSettings;
  edRenderSettings = function(){
    const out = _r.apply(this, arguments);
    try{ dlKeyUi(); }catch(e){}
    return out;
  };
})();
function dlKeyUi(){
  const box = $('#engCustom'); if (!box || box.dataset.kk) return; box.dataset.kk = '1';
  const old = document.createElement('details'); old.className = 'kk-adv'; old.innerHTML = '<summary>Advanced: set it up by hand</summary>';
  while (box.firstChild) old.appendChild(box.firstChild);
  const on = Settings.provider === 'custom' && Settings.customKey;
  const wrap = document.createElement('div'); wrap.className = 'kk';
  wrap.innerHTML = `<div class="kk-stat ${on ? 'ok' : ''}" id="kkStat">${on ? 'Connected to <b>' + esc(Settings.customLabel || 'your service') + '</b> · ' + esc(String(Settings.customModel).split('/').pop()) : 'Paste any AI key. Driftline works out the rest.'}</div>
    <div class="kk-row"><input class="inp" id="kkKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your key here"><button class="btn primary" id="kkGo" type="button">Connect</button></div>
    <div class="step-note">Works with Groq, Hugging Face, Cohere, Together AI, OpenRouter, OpenAI, Gemini, Mistral, DeepSeek and more. The key stays in this browser. You never need a web address or a model name.</div>
    ${on ? '<button class="btn ghost sm" id="kkOff" type="button">Go back to the free engine</button>' : ''}`;
  box.appendChild(wrap); box.appendChild(old);
  const st = $('#kkStat'); const say = (t) => { st.className = 'kk-stat'; st.textContent = t; };
  const go = async () => {
    const inp = $('#kkKey'); const v = inp.value; if (!v.trim()) { inp.focus(); return; }
    const b = $('#kkGo'); b.disabled = true; const res = await KeyKit.connect(v, say); b.disabled = false;
    if (res.ok){ inp.value = ''; st.className = 'kk-stat ok'; st.innerHTML = 'Connected to <b>' + esc(res.name) + '</b> · ' + esc(res.model.split('/').pop()); toast('Connected to ' + res.name); const bt = document.querySelector('.mode-btn[data-p="custom"]'); if (bt) bt.click(); try{ $('#stUrl').value = Settings.customUrl; $('#stCModel').value = Settings.customModel; }catch(e){} }
    else { st.className = 'kk-stat bad'; st.textContent = res.msg; }
  };
  $('#kkGo').onclick = go; $('#kkKey').addEventListener('paste', () => setTimeout(go, 60)); $('#kkKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const off = $('#kkOff'); if (off) off.onclick = () => { Settings.provider = 'free'; Settings.customKey = ''; Settings.customLabel = ''; saveSettings(); toast('Using the free engine'); edRenderSettings($('#chatMain'), 'engine'); };
}
/* Pip (chat + calls) and Eddies use the key you connected, and fall back to the free engine if it fails */
(function(){
  const _pf = pipFetch;
  pipFetch = async function(url, init){
    const S = Settings;
    if (S.provider === 'custom' && S.customUrl && S.customKey && /pollinations/.test(String(url)) && S.customStyle !== 'anthropic'){
      try{
        const b = JSON.parse(init.body); const nb = { model:S.customModel, messages:b.messages, stream:!!b.stream }; if (b.temperature != null) nb.temperature = b.temperature; if (b.max_tokens) nb.max_tokens = b.max_tokens;
        const r = await fetch(S.customUrl, Object.assign({}, init, { headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + S.customKey }, body:JSON.stringify(nb) }));
        if (r.ok) return r;
      }catch(e){ if (e && e.name === 'AbortError') throw e; }
    }
    return _pf.call(this, url, init);
  };
})();

/* ---- C. one name, one person ---- */
const dlNk = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
function dlNameTaken(name){
  const k = dlNk(name); if (!k) return '';
  if (['pip', 'driftline', 'biscly', 'admin', 'support', 'crayon', 'explore'].includes(k)) return 'That name is reserved.';
  const me = myPeerId();
  for (const m of Bis.members.values()) if (m.id !== me && m.at && dlNk(m.n) === k) return 'That name is already used on Driftline. Pick another so people can tell you apart.';
  for (const [id, r] of state.peers) if (id !== me && r.name && r.name !== 'Contact' && dlNk(r.name) === k) return 'Someone you know already uses that name. Pick another.';
  try{ for (const e of Bis.eddies.values()) if (e.owner !== me && dlNk(e.n) === k) return 'An Eddy already has that name. Pick another.'; }catch(e){}
  return '';
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('#nmGo'); if (!b) return;
  const inp = $('#nmIn'); const msg = inp && dlNameTaken(inp.value.trim());
  if (msg){ e.stopImmediatePropagation(); e.preventDefault(); let h = $('#nmErr'); if (!h){ h = document.createElement('div'); h.id = 'nmErr'; h.className = 'nm-err'; inp.after(h); } h.textContent = msg; inp.focus(); }
}, true);
document.addEventListener('input', (e) => {
  if (!e.target || e.target.id !== 'stName') return;
  const msg = dlNameTaken(e.target.value.trim()); let h = $('#stNameErr');
  if (!h){ h = document.createElement('div'); h.id = 'stNameErr'; h.className = 'nm-err'; e.target.after(h); }
  h.textContent = msg;
  if (msg){ state.profile.name = window.__okName || ''; } else { window.__okName = e.target.value.trim(); }
}, true);
setTimeout(() => { window.__okName = state.profile.name || ''; }, 3000);

/* ---- D. find people and Eddies (live, with who is online) ---- */
function dlFindSheet(startTab){
  let tab = startTab || 'people', q = '';
  dlModal(`<h3>Find people</h3><p class="desc">Everyone who is on Driftline right now, and who was here recently. Tap someone to connect.</p>
    <div class="fd-tabs"><button class="fd-t" data-t="people">People</button><button class="fd-t" data-t="eddies">Eddies</button></div>
    <input class="text-input" id="fdQ" placeholder="Search by name" autocomplete="off"><div class="fd-list" id="fdL"></div>`);
  const paint = () => {
    $$('.fd-t').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const now = Date.now(), L = $('#fdL'), k = q.toLowerCase(); let rows = [];
    if (tab === 'people'){
      const me = myPeerId(); const seen = new Map();
      Bis.members.forEach(m => { if (m.id !== me) seen.set(m.id, { id:m.id, n:m.n, a:m.a, on:m.at > now - 140000, at:m.at }); });
      state.peers.forEach((r, id) => { if (id !== me && Mesh.isContact(id) && !seen.has(id)) seen.set(id, { id, n:r.name, a:'', on:directOpen(r) || relayAlive(r), at:0 }); });
      rows = [...seen.values()].filter(x => !k || String(x.n).toLowerCase().includes(k)).sort((a, b) => (b.on - a.on) || a.n.localeCompare(b.n)).map(x => `<button class="fd-r" data-p="${esc(x.id)}" data-n="${esc(x.n)}">${dlAv(x.id, x.n, x.a, 44)}<span class="nm"><b>${esc(x.n)}</b><em>${Mesh.isContact(x.id) ? 'In your chats' : (x.on ? 'Online now' : 'Seen recently')}</em></span><i class="fd-dot ${x.on ? 'on' : ''}"></i></button>`);
    } else {
      const out = []; try{ BisEd.online().forEach(e => out.push(e)); }catch(e){}
      rows = out.filter(e => !k || (String(e.n) + ' ' + e.h).toLowerCase().includes(k)).map(e => `<button class="fd-r" data-h="${esc(e.h)}">${dlAv(e.owner + e.h, e.n, e.a, 44)}<span class="nm"><b>${esc(e.n)} <span class="ed-tag">Eddy</span></b><em>@${esc(e.h)}${e.b ? ' · ' + esc(e.b) : ''}</em></span><i class="fd-dot on"></i></button>`);
    }
    L.innerHTML = rows.length ? rows.join('') : `<div class="bis-empty"><b>${q ? 'No one by that name' : 'No one here yet'}</b><span>${tab === 'people' ? 'People appear here while they have Biscly switched on.' : 'Eddies appear when their owners are online.'}</span></div>`;
    $$('.fd-r[data-p]', L).forEach(b => b.onclick = () => { closeModal(); if (Mesh.isContact(b.dataset.p)){ const c = ensureDirectChatForPeer(b.dataset.p, b.dataset.n); showView('chats'); setActiveChat(c.id); } else Bis.request(b.dataset.p, b.dataset.n); });
    $$('.fd-r[data-h]', L).forEach(b => b.onclick = () => { closeModal(); showView('biscly'); Bis.tab = 'chat'; renderBiscly(true); setTimeout(() => { const i = $('#bisIn'); if (i){ i.value = '@' + b.dataset.h + ' '; i.focus(); } }, 120); });
  };
  $$('.fd-t').forEach(b => b.onclick = () => { tab = b.dataset.t; paint(); });
  $('#fdQ').addEventListener('input', (e) => { q = e.target.value.trim(); paint(); });
  paint(); const tk = setInterval(() => { if (!$('#fdL')) return clearInterval(tk); paint(); }, 4000);
}
setInterval(() => { const w = document.querySelector('.cp-tools'); if (!w || w.querySelector('.cp-find')) return; const b = document.createElement('button'); b.type = 'button'; b.className = 'icon-btn cp-find'; b.setAttribute('aria-label', 'Find people'); b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="9" r="3.5"/><path d="M3.5 19c.8-3 3.2-4.6 6.5-4.6s5.7 1.6 6.5 4.6M19 7v6M16 10h6"/></svg>'; b.onclick = () => dlFindSheet(); w.insertBefore(b, w.firstChild); }, 1200);
window.dlFindSheet = dlFindSheet;

/* ---- E. emoji: Driftline's own set + every standard emoji ---- */
const DL_STD = (function(){
  const R = (a, b) => { const o = []; for (let c = a; c <= b; c++) o.push(String.fromCodePoint(c)); return o; };
  return [
    ['Smileys', [].concat(R(0x1F600, 0x1F64F), R(0x1F910, 0x1F92F), R(0x1F970, 0x1F97A), ['🥲', '🥹', '🫠', '🫡', '🫣', '🫢'])],
    ['People', ['👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🫰', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '🫶', '👐', '🤲', '🙏', '💪', '🧠', '👀', '👅', '👄', '🙈', '🙉', '🙊', '🧑', '👶', '👦', '👧', '👨', '👩', '🧓', '💃', '🕺', '🤷', '🤦', '🙋', '🙆', '🙅', '🤳']],
    ['Hearts', ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '💯', '💢', '💥', '💫', '💦', '💨', '✨', '⭐', '🌟', '🔥', '🎉', '🎊', '🎁']],
    ['Animals', [].concat(R(0x1F400, 0x1F43E), R(0x1F980, 0x1F9AE), R(0x1F330, 0x1F344))],
    ['Food', [].concat(R(0x1F345, 0x1F37F), R(0x1F950, 0x1F96B), R(0x1F32D, 0x1F32F))],
    ['Activity', ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏉', '🎱', '🏓', '🥊', '🥇', '🏆', '🎮', '🕹️', '🎲', '🎯', '🎳', '🎤', '🎧', '🎸', '🎹', '🥁', '🎬', '🎨', '🎭', '🏅', '🚴', '🏃', '🏊', '🧗']],
    ['Travel', [].concat(R(0x1F680, 0x1F6A4), R(0x1F3E0, 0x1F3F0), ['🚗', '🚕', '🚌', '🚓', '🚑', '🚒', '✈️', '🚀', '🛸', '🌍', '🌎', '🌏', '🌋', '🏝️', '⛺', '🌅', '🌃', '🌈', '☀️', '🌙', '⛅', '🌧️', '⚡', '❄️'])],
    ['Objects', [].concat(R(0x1F4A1, 0x1F4A1), R(0x1F4B0, 0x1F4B3), R(0x1F4BB, 0x1F4C0), R(0x1F4DA, 0x1F4E6), R(0x1F4F1, 0x1F4F8), ['⌚', '📷', '🔑', '🔒', '🔔', '🎈', '🔧', '💡', '🔋'])],
    ['Symbols', ['✅', '❌', '⭕', '❓', '❗', '‼️', '⚠️', '🚫', '➕', '➖', '✔️', '➡️', '⬅️', '⬆️', '⬇️', '🔁', '🔄', '▶️', '⏸️', '⏯️', '🔊', '🔇', '™️', '©️', '®️', '♻️', '💬', '💭', '🗯️', '🏳️', '🏴', '🚩']]
  ].map(c => [c[0], c[1].filter(Boolean)]);
})();
openEmojiPicker = function(onPick, opts){
  const reactMode = !!(opts && opts.react);
  closeSheet(); const target = () => $('#composerInput') || $('#bisIn');
  const sc = document.createElement('div'); sc.className = 'sheet-scrim'; const sh = document.createElement('div'); sh.className = 'sheet emoji-sheet'; sh.setAttribute('role', 'dialog');
  let mode = LS.get('dl.emMode', 'std');
  sh.innerHTML = `<div class="grab"></div><div class="em-top"><div class="fd-tabs em-tabs"><button class="fd-t" data-m="std">Emoji</button><button class="fd-t" data-m="dl">Driftline</button></div></div><input class="inp" id="emQ" placeholder="Search" autocomplete="off"><div class="em-grid" id="emG"></div>`;
  document.body.appendChild(sc); document.body.appendChild(sh); sc.onclick = closeSheet;
  const paint = () => {
    $$('.em-tabs .fd-t', sh).forEach(b => b.classList.toggle('on', b.dataset.m === mode)); const q = $('#emQ', sh).value.trim(), g = $('#emG', sh);
    if (mode === 'dl'){
      if (!window.DL_EMOJI){ g.innerHTML = '<div class="np-empty"><span>Not available</span></div>'; return; }
      const list = q ? DL_EMOJI.find(q) : null; const it = (x) => `<button type="button" data-e="${x.id}" title="${esc(x.name)}">${DL_EMOJI.render(x.id, 34)}</button>`;
      g.innerHTML = list ? `<div class="em-items">${list.map(it).join('')}</div>` : DL_EMOJI.categories.map(c => `<div class="em-cat">${esc(c.name)}</div><div class="em-items">${c.items.map(it).join('')}</div>`).join('');
      $$('button[data-e]', g).forEach(b => b.onclick = () => { closeSheet(); onPick(b.dataset.e); });
    } else {
      const cats = DL_STD.filter(c => !q || c[0].toLowerCase().includes(q.toLowerCase()));
      g.innerHTML = (cats.length ? cats : DL_STD).map(c => `<div class="em-cat">${c[0]}</div><div class="em-items std">${c[1].map(e => `<button type="button" data-s="${e}">${e}</button>`).join('')}</div>`).join('');
      $$('button[data-s]', g).forEach(b => b.onclick = () => { if (reactMode){ closeSheet(); onPick(b.dataset.s); return; } const i = target(); if (i){ insertAtCursor(i, b.dataset.s); i.dispatchEvent(new Event('input', { bubbles:true })); i.focus(); } });
    }
  };
  $$('.em-tabs .fd-t', sh).forEach(b => b.onclick = () => { mode = b.dataset.m; LS.set('dl.emMode', mode); $('#emQ', sh).value = ''; paint(); });
  $('#emQ', sh).addEventListener('input', paint); paint();
};

/* ---- F. messages and calls reach you even when Chrome is closed (Web Push) ---- */
const DlPush = {
  b64u(s){ const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)); },
  supported(){ return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; },
  async enable(){
    if (!this.supported() || Notification.permission !== 'granted') return false;
    try{
      const reg = await navigator.serviceWorker.ready;
      let key = LS.get('dl.pushKey', ''); if (!key){ const t = await (await fetch(Hub.base + '/config.js', { cache:'no-store' })).text(); const m = /web_push_public_key["']?\s*:\s*["']([^"']+)["']/.exec(t); if (!m) return false; key = m[1]; LS.set('dl.pushKey', key); }
      let sub = await reg.pushManager.getSubscription(); if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:this.b64u(key) });
      const j = sub.toJSON(); if (!myInboxTopic) return false;
      const r = await fetch(Hub.base + '/v1/webpush', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ endpoint:j.endpoint, auth:j.keys.auth, p256dh:j.keys.p256dh, topics:[myInboxTopic] }) });
      LS.set('dl.pushOn', r.ok ? Date.now() : 0); return r.ok;
    }catch(e){ return false; }
  }
};
window.DlPush = DlPush;
setInterval(() => { if (Settings.notify && DlPush.supported() && Notification.permission === 'granted' && myInboxTopic && Date.now() - LS.get('dl.pushOn', 0) > 6 * 3600000 && !window.__pushBusy){ window.__pushBusy = true; DlPush.enable().finally(() => { window.__pushBusy = false; if (!LS.get('dl.pushOn', 0)) LS.set('dl.pushOn', Date.now() - 5 * 3600000); }); } }, 15000);

/* ---- G. every device: guard the browser features that iOS / older Android lack ---- */
(function(){
  try{ if (!window.BroadcastChannel){ window.BroadcastChannel = function(){ return { postMessage(){}, close(){}, addEventListener(){}, set onmessage(v){} }; }; } }catch(e){}
  try{ if (!navigator.mediaDevices) navigator.mediaDevices = {}; }catch(e){}
  try{ if (!window.crypto || !window.crypto.randomUUID){ window.crypto && (window.crypto.randomUUID = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); })); } }catch(e){}
  try{ if (!Element.prototype.replaceChildren) Element.prototype.replaceChildren = function(){ while (this.firstChild) this.removeChild(this.firstChild); for (const n of arguments) this.append(n); }; }catch(e){}
  try{ if (!Array.prototype.at) Array.prototype.at = function(i){ i = Math.trunc(i) || 0; if (i < 0) i += this.length; return this[i]; }; }catch(e){}
  try{ if (!String.prototype.replaceAll) String.prototype.replaceAll = function(a, b){ return a instanceof RegExp ? this.replace(a, b) : this.split(a).join(b); }; }catch(e){}
  /* iOS Safari: keep the app from zooming on inputs and let the safe-area show */
  document.documentElement.style.setProperty('-webkit-text-size-adjust', '100%');
  window.addEventListener('error', (e) => { try{ const m = String((e && e.message) || ''); if (/ResizeObserver|Script error/i.test(m)) e.stopImmediatePropagation(); }catch(x){} }, true);
})();

/* Anthropic keys speak a different dialect: translate for Eddies */
(function(){
  const _o = edLLMOnce;
  edLLMOnce = async function(opts){
    const S = Settings;
    if (!(S.provider === 'custom' && S.customStyle === 'anthropic' && S.customKey)) return _o.apply(this, arguments);
    const sys = opts.messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n'); const msgs = opts.messages.filter(m => m.role !== 'system');
    const r = await fetch(S.customUrl, { method:'POST', headers:{ 'x-api-key':S.customKey, 'anthropic-version':'2023-06-01', 'anthropic-dangerous-direct-browser-access':'true', 'Content-Type':'application/json' }, body:JSON.stringify({ model:S.customModel, max_tokens:opts.big ? 4096 : 1024, system:sys, messages:msgs, temperature:opts.temperature }), signal:opts.controller && opts.controller.signal });
    if (!r.ok){ let d = ''; try{ d = await r.text(); }catch(e){} throw { status:r.status, detail:d }; }
    const j = await r.json(); const t = (j.content || []).map(c => c.text || '').join(''); if (opts.onDelta) opts.onDelta(edClean(t, opts.emoji)); return edClean(t, opts.emoji);
  };
})();
try{ Object.assign(window.__dl = window.__dl || {}, { dlRich, KeyKit, dlNameTaken, dlFindSheet, openEmojiPicker, Settings, closeModal, DlPush, edClean }); }catch(e){}

/* ---- H. Eddies talk like people, not like help desks ---- */
const DL_VOICE = 'How you talk: like a real person texting a friend. Natural, specific, a little humour when it fits, and your own opinions. React to what was just said before anything else. Never say things like "I am here to assist", "feel free to ask", "how can I help", "as an AI" or list what you can do. Do not open by repeating your name or greeting formally. In casual chat use plain sentences, no headings or bullet points. Ask at most one short question, and only if it keeps the talk going. Stay in character the whole time.';
(function(){
  const _es = edSystem;
  edSystem = function(){
    let s = _es.apply(this, arguments);
    s = s.replace('an Eddy: an AI character living inside Driftline, a private chat app.', 'an Eddy: a character with a real personality who lives inside Driftline.').replace('You are friendly, honest and helpful.', 'You have your own voice, taste and sense of humour, and you are kind.');
    return s + '\n\n' + DL_VOICE;
  };
  const _ec = edClean;
  edClean = function(t, a){
    const o = _ec.call(this, t, a); let x = String(o || '');
    x = x.replace(/^\s*(eddy|assistant|ai)\s*[:\n]+\s*/i, '').replace(/\b(i am|i'm) here to (assist|help)[^.!?\n]*[.!?]?\s*/gi, '').replace(/\b(please )?feel free to (ask|reach out|let me know)[^.!?\n]*[.!?]?\s*/gi, '').replace(/\bas an ai( language model| assistant)?,?\s*/gi, '').replace(/\bhow (can|may) i (assist|help) you( today)?\??\s*/gi, '').replace(/[,;\s]+$/, '').trim();
    return x || String(o || '').trim();
  };
})();

/* ---- I. call relay: one box that makes calls work on strict mobile networks ---- */
(function(){
  try{
    [{ urls:['turns:openrelay.metered.ca:443?transport=tcp'], username:'openrelayproject', credential:'openrelayproject' }, { urls:['turn:eu-0.turn.peerjs.com:3478?transport=tcp', 'turn:us-0.turn.peerjs.com:3478?transport=tcp'], username:'peerjs', credential:'peerjsp' }].forEach(x => ICE.iceServers.push(x));
  }catch(e){}
  const _r = edRenderSettings;
  edRenderSettings = function(){
    const out = _r.apply(this, arguments);
    try{ const b = $('#stReconnect'); if (b && !$('#stRelay')){ const r = document.createElement('button'); r.id = 'stRelay'; r.type = 'button'; r.className = 'btn ghost sm'; r.style.marginTop = '10px'; r.textContent = 'Call relay (for calls on mobile data)'; r.onclick = dlRelaySheet; b.after(r); } }catch(e){}
    return out;
  };
})();
function dlRelaySheet(){
  let t = null; try{ t = JSON.parse(localStorage.getItem('dl.turn') || 'null'); }catch(e){}
  dlModal(`<h3>Call relay</h3><p class="desc">Some mobile networks block direct calls. A relay (TURN server) passes the call through. Only one of the two people needs to add one. Free accounts from Metered.ca or Cloudflare Calls work.</p>
    <label class="fld"><span class="lb">Server address</span><input class="text-input" id="rlU" placeholder="turn:example.com:3478" value="${esc((t && t.url) || '')}" autocomplete="off" autocapitalize="off"></label>
    <label class="fld"><span class="lb">Username</span><input class="text-input" id="rlN" value="${esc((t && t.user) || '')}" autocomplete="off" autocapitalize="off"></label>
    <label class="fld"><span class="lb">Password</span><input class="text-input" id="rlP" type="password" value="${esc((t && t.cred) || '')}" autocomplete="off"></label>
    <div class="modal-actions"><button class="btn primary" id="rlS" style="width:100%">Save relay</button>${t ? '<button class="btn ghost" id="rlX" style="width:100%">Remove</button>' : ''}</div>`);
  $('#rlS').onclick = () => { const u = $('#rlU').value.trim(); if (!/^turns?:/i.test(u)){ toast('The address starts with turn: or turns:'); return; } const o = { url:u, user:$('#rlN').value.trim(), cred:$('#rlP').value }; localStorage.setItem('dl.turn', JSON.stringify(o)); ICE.iceServers = ICE.iceServers.filter(x => !x.__user); ICE.iceServers.push({ urls:o.url, username:o.user, credential:o.cred, __user:1 }); closeModal(); toast('Relay saved. It is used for your next call'); };
  const x = $('#rlX'); if (x) x.onclick = () => { localStorage.removeItem('dl.turn'); ICE.iceServers = ICE.iceServers.filter(y => y.urls !== (t && t.url)); closeModal(); toast('Relay removed'); };
}
try{ window.__dl.edClean = edClean; window.__dl.edSystem = edSystem; window.__dl.dlRelaySheet = dlRelaySheet; }catch(e){}


/* ======================= v5.5 ======================= */
/* ---- A. calls keep the screen awake and recover when you come back to the app ---- */
const DlAwake = { lock:null, async hold(){ try{ if (navigator.wakeLock && !this.lock){ this.lock = await navigator.wakeLock.request('screen'); this.lock.addEventListener('release', () => { this.lock = null; }); } }catch(e){} }, drop(){ try{ this.lock && this.lock.release(); }catch(e){} this.lock = null; } };
setInterval(() => { const inCall = !!((Call.s && Call.s.phase === 'live') || (typeof GCall !== 'undefined' && GCall.s)); if (inCall) DlAwake.hold(); else if (DlAwake.lock) DlAwake.drop(); }, 1500);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  try{ if (Call.s){ DlAwake.hold(); const v = document.getElementById('callRemote'); if (v){ const q = v.play && v.play(); q && q.catch && q.catch(() => {}); } const rec = state.peers.get(Call.s.peerId); if (rec && rec.pc && (rec.pc.connectionState === 'disconnected' || rec.pc.iceConnectionState === 'disconnected')){ try{ rec.pc.restartIce(); }catch(e){} } } }catch(e){}
});

/* ---- B. Chrome may wipe site data on a full phone: ask it to keep Driftline's ---- */
try{ if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); }catch(e){}

/* ---- C. unread count in the tab / window title ---- */
(function(){ const base = document.title || 'Driftline'; setInterval(() => { try{ let n = 0; state.chats.forEach(c => { n += (c.unread || 0); }); const t = (n > 0 ? '(' + (n > 99 ? '99+' : n) + ') ' : '') + base.replace(/^\(\d+\+?\)\s*/, ''); if (document.title !== t) document.title = t; }catch(e){} }, 2000); })();

/* ---- D. search inside a chat, and export it ---- */
const DlFind = { hits:[], i:-1, q:'' };
function dlChatText(m){ return m.kind === 'text' ? String(m.text || '') : (m.name || m.caption || ''); }
function dlFindRun(){
  const chat = state.chats.get(state.activeChatId); const q = DlFind.q.trim().toLowerCase();
  document.querySelectorAll('.msg-row.hit, .msg-row.hit-cur').forEach(r => r.classList.remove('hit', 'hit-cur'));
  DlFind.hits = chat && q ? chat.messages.filter(m => m.id && dlChatText(m).toLowerCase().includes(q)).map(m => m.id) : [];
  DlFind.hits.forEach(id => { const r = document.querySelector('.msg-row[data-mid="' + CSS.escape(id) + '"]'); if (r) r.classList.add('hit'); });
  const c = $('#dlFindCount'); if (c) c.textContent = q ? (DlFind.hits.length ? (DlFind.i + 1) + ' of ' + DlFind.hits.length : 'No matches') : '';
}
function dlFindStep(d){
  if (!DlFind.hits.length) return; DlFind.i = (DlFind.i + d + DlFind.hits.length) % DlFind.hits.length;
  document.querySelectorAll('.msg-row.hit-cur').forEach(r => r.classList.remove('hit-cur'));
  const r = document.querySelector('.msg-row[data-mid="' + CSS.escape(DlFind.hits[DlFind.i]) + '"]');
  if (r){ r.classList.add('hit', 'hit-cur'); const box = $('#messages'); if (box){ box.dataset.stick = '0'; } r.scrollIntoView({ block:'center', behavior:'smooth' }); }
  const c = $('#dlFindCount'); if (c) c.textContent = (DlFind.i + 1) + ' of ' + DlFind.hits.length;
}
function dlFindClose(){ const b = $('#dlFindBar'); if (b) b.remove(); DlFind.q = ''; DlFind.hits = []; DlFind.i = -1; document.querySelectorAll('.msg-row.hit, .msg-row.hit-cur').forEach(r => r.classList.remove('hit', 'hit-cur')); }
function dlFindOpen(){
  if ($('#dlFindBar')){ $('#dlFindIn').focus(); return; }
  const head = document.querySelector('.chat-header'); if (!head) return;
  const bar = document.createElement('div'); bar.id = 'dlFindBar'; bar.className = 'find-bar';
  bar.innerHTML = '<input id="dlFindIn" class="text-input" type="search" placeholder="Search this chat" autocomplete="off"><span id="dlFindCount" class="find-count"></span><button type="button" class="icon-btn" id="dlFindUp" aria-label="Previous">&#9650;</button><button type="button" class="icon-btn" id="dlFindDn" aria-label="Next">&#9660;</button><button type="button" class="icon-btn" id="dlFindX" aria-label="Close">&#10005;</button>';
  head.after(bar); const inp = $('#dlFindIn'); inp.focus();
  inp.addEventListener('input', () => { DlFind.q = inp.value; DlFind.i = -1; dlFindRun(); if (DlFind.hits.length) dlFindStep(1); });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter'){ e.preventDefault(); dlFindStep(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') dlFindClose(); });
  $('#dlFindUp').onclick = () => dlFindStep(-1); $('#dlFindDn').onclick = () => dlFindStep(1); $('#dlFindX').onclick = dlFindClose;
}
function dlExportChat(){
  const chat = state.chats.get(state.activeChatId); if (!chat) return;
  const me = state.profile.name || 'Me';
  const lines = chat.messages.filter(m => m.kind !== 'system' && m.kind !== 'err' && !m.streaming).map(m => { const d = new Date(m.ts || m.at || Date.now()); const stamp = d.toLocaleString([], { dateStyle:'medium', timeStyle:'short' }); const who = m.mine ? me : (m.senderName || chat.name); const body = m.kind === 'text' ? m.text : '[' + (m.kind || 'file') + (m.name ? ': ' + m.name : '') + ']'; return '[' + stamp + '] ' + who + ': ' + body; });
  const blob = new Blob([chat.name + '\nExported from Driftline\n\n' + lines.join('\n') + '\n'], { type:'text/plain' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Driftline - ' + String(chat.name).replace(/[^\w\- ]+/g, '').trim() + '.txt'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); toast('Chat saved as a text file');
}
setInterval(() => {
  const acts = document.querySelector('.chat-header-actions'); if (!acts || acts.querySelector('.dl-find-btn')) return;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'icon-btn dl-find-btn'; b.title = 'Search this chat'; b.setAttribute('aria-label', 'Search this chat');
  b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>'; b.onclick = dlFindOpen;
  const more = acts.querySelector('#btnMore'); acts.insertBefore(b, more || null);
  b.oncontextmenu = (e) => { e.preventDefault(); dlExportChat(); };
}, 600);
/* the same search, switched off when you open another chat */
(function(){ let last = ''; setInterval(() => { if (state.activeChatId !== last){ last = state.activeChatId; dlFindClose(); } }, 500); })();
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.view === 'chat'){ e.preventDefault(); dlFindOpen(); } });
window.dlFindOpen = dlFindOpen; window.dlExportChat = dlExportChat;

/* ---- E. a fuller device check: what this phone can and cannot do ---- */
(function(){
  const _h = dlHealth;
  dlHealth = async function(){
    const r = await _h.apply(this, arguments);
    try{
      const list = $('#hcList'); if (!list) return r;
      const add = (id, t, st, msg) => { if (document.getElementById('hc-' + id)) return; list.insertAdjacentHTML('beforeend', '<div class="hc-row" id="hc-' + id + '" data-s="' + st + '"><i class="hc-dot"></i><div><b>' + t + '</b><span>' + msg + '</span></div></div>'); };
      const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
      add('store', 'Saved data', persisted ? 'ok' : 'warn', persisted ? 'Protected from automatic clean-up' : 'Chrome may clear Driftline data if the phone runs low on space. Back up your key in Settings.');
      const pushOn = Date.now() - (LS.get('dl.pushOn', 0) || 0) < 8 * 3600000 && LS.get('dl.pushOn', 0);
      add('push', 'Alerts when closed', DlPush.supported() ? (pushOn ? 'ok' : 'warn') : 'warn', DlPush.supported() ? (pushOn ? 'Registered' : 'Not registered yet. Turn on alerts in Settings.') : 'This browser cannot do this. Alerts arrive while Driftline is open.');
      add('mode', 'Opened as', 'ok', (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) ? 'A standalone app window' : 'A browser tab');
      add('wake', 'Screen stays on in calls', navigator.wakeLock ? 'ok' : 'warn', navigator.wakeLock ? 'Supported' : 'Not supported here. Keep the screen on during calls.');
    }catch(e){}
    return r;
  };
  window.dlHealth = dlHealth;
})();
try{ Object.assign(window.__dl, { dlFindOpen, dlFindRun, dlExportChat, DlFind, DlAwake }); }catch(e){}


/* ======================= v5.6 ======================= */
/* ---- A. profile pictures everywhere: remember every picture we have ever been sent ---- */
const DlThumbs = (function(){ try{ return JSON.parse(localStorage.getItem('dl.thumbs') || '{}'); }catch(e){ return {}; } })();
let _thT = null;
function dlThumbSave(){ clearTimeout(_thT); _thT = setTimeout(() => { try{ const k = Object.keys(DlThumbs); if (k.length > 80) k.slice(0, k.length - 80).forEach(x => delete DlThumbs[x]); localStorage.setItem('dl.thumbs', JSON.stringify(DlThumbs)); }catch(e){} }, 800); }
function dlThumbLearn(msg){
  if (dlThumbOk(msg.senderThumb)){ if (msg.senderId) DlThumbs['i' + msg.senderId] = msg.senderThumb; if (msg.senderName) DlThumbs['n' + String(msg.senderName).toLowerCase()] = msg.senderThumb; dlThumbSave(); return msg.senderThumb; }
  return dlThumbFor(msg);
}
function dlThumbFor(m){
  const pid = m.senderId ? 'dl-' + String(m.senderId).replace(/[^a-z0-9]/gi, '').slice(0, 20) : '';
  let t = (m.senderId && DlThumbs['i' + m.senderId]) || DlThumbs['n' + String(m.senderName || '').toLowerCase()] || (pid && (state.peers.get(pid) || {}).avatarUrl) || '';
  if (!t){ try{ for (const x of Bis.members.values()) if (x.a && (x.id === pid || x.n === m.senderName)){ t = x.a; break; } }catch(e){} }
  return t || undefined;
}
(function(){
  const _di = dlIncoming; dlIncoming = function(chat, chatId, msg){ try{ if (msg && msg.senderThumb && msg.chatKind === 'group') dlThumbLearn(msg); }catch(e){} return _di.apply(this, arguments); };
  /* big messages (pictures) travel over the relay in pieces instead of being dropped */
  const _hs = hubSend;
  hubSend = async function(peerId, str){
    if (typeof str !== 'string' || str.length < 3200) return _hs.apply(this, arguments);
    const id = Math.random().toString(36).slice(2, 9), n = Math.ceil(str.length / 2400); let ok = true;
    for (let i = 0; i < n; i++){ const r = await _hs.call(this, peerId, JSON.stringify({ sigpart:1, raw:1, id, i, n, d:str.slice(i * 2400, (i + 1) * 2400) })); if (r === false) ok = false; }
    return ok;
  };
})();
/* tell every group once per visit who I am, so my picture shows for them */
(function(){ const done = new Set(); setInterval(() => { try{ if (!window.__myThumbL && !window.__myThumb) return; state.chats.forEach(c => { if (c.type === 'group' && !done.has(c.id) && dlGroupTargets(c).length){ done.add(c.id); setTimeout(() => dlSend(c, 'prof'), 1500); } }); }catch(e){} }, 6000); })();

/* ---- B. delivery and seen, for real ---- */
function dlAck(chat, msg){
  try{
    if (chat.type === 'direct') sendToPeer(chat.peerId, { type:'ack', id:msg.id });
    else if (msg.senderId && msg.senderId !== state.profile.id) sendToPeer('dl-' + String(msg.senderId).replace(/[^a-z0-9]/gi, '').slice(0, 20), { type:'ack', id:msg.id, g:chat.id });
  }catch(e){}
}
function dlFindMine(peerId, g){
  if (g) return state.chats.get(g);
  return state.chats.get('d-' + peerId) || Array.from(state.chats.values()).find(c => c.type === 'direct' && c.peerId === peerId);
}
markDelivered = function(peerId, id, g){
  const chat = dlFindMine(peerId, g); if (!chat) return; const m = chat.messages.find(x => x.id === id); if (!m) return;
  if (chat.type === 'group'){ m.acks = m.acks || {}; if (!m.acks[peerId]) m.acks[peerId] = 'd'; } else if (m.state !== 'read') m.state = 'delivered';
  if (state.activeChatId === chat.id && state.view === 'chat') renderMessages();
};
function dlGotRead(peerId, msg){
  const chat = dlFindMine(peerId, msg.g); if (!chat || !Array.isArray(msg.ids)) return; let any = false;
  msg.ids.slice(0, 200).forEach(id => { const m = chat.messages.find(x => x.id === id); if (!m || !m.mine) return; any = true; if (chat.type === 'group'){ m.acks = m.acks || {}; m.acks[peerId] = 'r'; } else m.state = 'read'; });
  if (any && state.activeChatId === chat.id && state.view === 'chat') renderMessages();
}
tickHtml = function(chat, m){
  if (!m.mine || (chat.type !== 'direct' && chat.type !== 'group') || !m.state) return '';
  let st = m.state, tip, n = 0, rd = 0, dv = 0;
  if (chat.type === 'group'){ n = (dlGroupTargets(chat) || []).length; const a = m.acks || {}; const ids = Object.keys(a); rd = ids.filter(k => a[k] === 'r').length; dv = ids.length; st = (n && rd >= n) ? 'read' : dv ? 'delivered' : 'sent'; tip = rd ? 'Seen by ' + rd + ' of ' + n : dv ? 'Delivered to ' + dv + ' of ' + n : 'Sent'; }
  else tip = { queued:'Waiting for them to come online', sent:'Sent', delivered:'Delivered', read:'Seen' }[st] || 'Sent';
  const one = '<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const two = '<svg viewBox="0 0 24 24" fill="none"><path d="M2.5 12.5l4.2 4.2L15 8M10 15.5l1.2 1.2L21 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const clk = '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  let lastMine = null; for (let i = chat.messages.length - 1; i >= 0; i--){ if (chat.messages[i].mine && chat.messages[i].state){ lastMine = chat.messages[i]; break; } }
  const word = (lastMine === m) ? '<span class="tk-w">' + (st === 'queued' ? 'Waiting' : st === 'sent' ? 'Sent' : st === 'delivered' ? (chat.type === 'group' ? 'Delivered ' + dv + '/' + n : 'Delivered') : (chat.type === 'group' ? 'Seen by all' : 'Seen')) + '</span>' : '';
  return '<span class="tick ' + (st === 'delivered' || st === 'read' ? 'del' : '') + (st === 'read' ? ' seen' : '') + '" title="' + tip + '">' + (st === 'queued' ? clk : (st === 'delivered' || st === 'read') ? two : one) + word + '</span>';
};
/* when a chat is open and visible, tell the senders their messages were read */
function dlSendReads(){
  try{
    if (document.hidden || state.view !== 'chat' || LS.get('dl.noReceipts', false)) return;
    const chat = state.chats.get(state.activeChatId); if (!chat || (chat.type !== 'direct' && chat.type !== 'group')) return;
    const by = new Map();
    chat.messages.forEach(m => { if (m.mine || !m.id || m.readSent || m.kind === 'system' || m.kind === 'prof') return; m.readSent = true; const to = chat.type === 'direct' ? chat.peerId : (m.senderId ? 'dl-' + String(m.senderId).replace(/[^a-z0-9]/gi, '').slice(0, 20) : ''); if (!to) return; if (!by.has(to)) by.set(to, []); by.get(to).push(m.id); });
    by.forEach((ids, to) => { for (let i = 0; i < ids.length; i += 60) sendToPeer(to, { type:'read', ids:ids.slice(i, i + 60), g:chat.type === 'group' ? chat.id : undefined }); });
    if (chat.unread){ chat.unread = 0; try{ renderChatList(); }catch(e){} }
  }catch(e){}
}
setInterval(dlSendReads, 1200);
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(dlSendReads, 300); });

/* ---- C. message actions appear when you tap a message, not all the time ---- */
document.addEventListener('click', (e) => {
  const r = e.target.closest && e.target.closest('.msg-row[data-mid]'); if (!r) return;
  if (e.target.closest('button,a,img,audio,video,input,textarea,.vn,.poll,.rx,.reactions,.sheet,.tick')) return;
  const was = r.classList.contains('act-open'); document.querySelectorAll('.msg-row.act-open').forEach(x => x.classList.remove('act-open'));
  if (!was){ r.classList.add('act-open'); window.__actMid = r.dataset.mid; } else window.__actMid = null;
});
(function(){ const _rm = renderMessages; renderMessages = function(){ const o = _rm.apply(this, arguments); try{ if (window.__actMid){ const r = document.querySelector('.msg-row[data-mid="' + CSS.escape(window.__actMid) + '"]'); if (r) r.classList.add('act-open'); } }catch(e){} return o; }; })();

/* ---- D. a header that fits: the less-used buttons live in one tidy menu on small screens ---- */
function dlMoreSheet(chat){
  const items = [{ label:'Search this chat', fn:() => dlFindOpen() }];
  if (document.getElementById('btnEddies')) items.push({ label:'Eddies in this chat', sub:'Bring an AI character in', fn:() => document.getElementById('btnEddies').click() });
  if (document.getElementById('btnInviteMember')) items.push({ label:'Add people', sub:'Share this group link', fn:() => document.getElementById('btnInviteMember').click() });
  items.push({ label:'Save chat as a text file', fn:() => dlExportChat() });
  items.push({ label:'More options', fn:() => setTimeout(() => openChatSheet(chat), 60) });
  openSheet(chat.name, items);
}
setInterval(() => {
  try{
    const more = document.getElementById('btnMore'); if (!more || more.dataset.v56) return; more.dataset.v56 = '1';
    const chat = state.chats.get(state.activeChatId); if (!chat || (chat.type !== 'direct' && chat.type !== 'group')) return;
    more.onclick = () => { if (window.matchMedia('(max-width:620px)').matches) dlMoreSheet(chat); else openChatSheet(chat); };
  }catch(e){}
}, 500);
/* re-arm after every chat redraw */
(function(){ const _rc = renderChatMain; renderChatMain = function(){ const o = _rc.apply(this, arguments); const m = document.getElementById('btnMore'); if (m) delete m.dataset.v56; return o; }; })();
try{ Object.assign(window.__dl, { dlThumbFor, dlThumbLearn, dlGotRead, dlSendReads, tickHtml: (...a) => tickHtml(...a) }); }catch(e){}


/* ======================= v5.7: Supabase alerts ======================= */
const SB = { url:'https://jshdfmuyktqogsklpecr.supabase.co', key:'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpzaGRmbXV5a3Rxb2dza2xwZWNyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ2ODQzMzYsImV4cCI6MjExMDI2MDMzNn0.NqpibeObIj6DJCqfXEqVB0KDF1xxPOvoXko3mETqsZA', fn:'swift-api', vapid:'BB4lcz9-Wj4vRQQkcF3K9MTCBjwLHPWnfJT-nG8QDsXL7i7HIkCqgi1_WxINayPn2r03cOJLMr1j-mfGvAVCw9M' };
const dlSbHdr = () => ({ 'Content-Type':'application/json', apikey:SB.key, Authorization:'Bearer ' + SB.key });
function dlIdbPut(k, v){ return new Promise((res) => { try{ const r = indexedDB.open('dl-sw', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); }; r.onsuccess = () => { try{ const t = r.result.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => { r.result.close(); res(true); }; t.onerror = () => res(false); }catch(e){ res(false); } }; r.onerror = () => res(false); }catch(e){ res(false); } }); }
const DlPush2 = {
  ok(){ return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; },
  b64u(s){ const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)); },
  async enable(){
    if (!this.ok() || Notification.permission !== 'granted') return false;
    try{
      await dlIdbPut('ik', IK.mine());
      const reg = await navigator.serviceWorker.ready; let sub = await reg.pushManager.getSubscription();
      if (sub){ try{ const cur = sub.options && sub.options.applicationServerKey; if (cur && btoa(String.fromCharCode(...new Uint8Array(cur))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== SB.vapid){ await sub.unsubscribe(); sub = null; } }catch(e){} }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:this.b64u(SB.vapid) });
      const j = sub.toJSON();
      const base = { p_peer:myPeerId(), p_endpoint:j.endpoint, p_p256dh:j.keys.p256dh, p_auth:j.keys.auth };
      let r = await fetch(SB.url + '/rest/v1/rpc/register_push', { method:'POST', headers:dlSbHdr(), body:JSON.stringify(Object.assign({ p_ph:await dlPushHashes() }, base)) });
      if (!r.ok) r = await fetch(SB.url + '/rest/v1/rpc/register_push', { method:'POST', headers:dlSbHdr(), body:JSON.stringify(base) });
      LS.set('dl.pushOn', r.ok ? Date.now() : 0); LS.set('dl.pushErr', r.ok ? '' : 'HTTP ' + r.status); return r.ok;
    }catch(e){ LS.set('dl.pushErr', String(e && e.message || e).slice(0, 80)); return false; }
  },
  async disable(){ try{ const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub){ await fetch(SB.url + '/rest/v1/rpc/unregister_push', { method:'POST', headers:dlSbHdr(), body:JSON.stringify({ p_endpoint:sub.endpoint }) }); await sub.unsubscribe(); } }catch(e){} LS.set('dl.pushOn', 0); }
};
DlPush.enable = () => DlPush2.enable();
window.DlPush2 = DlPush2;
/* keep the registration fresh whenever alerts are on */
setInterval(() => { try{ if (Settings.notify && DlPush2.ok() && Notification.permission === 'granted' && Date.now() - (LS.get('dl.pushOn', 0) || 0) > 4 * 3600000 && !window.__push2Busy){ window.__push2Busy = true; DlPush2.enable().finally(() => { window.__push2Busy = false; if (!LS.get('dl.pushOn', 0)) LS.set('dl.pushOn', Date.now() - 3 * 3600000); }); } }catch(e){} }, 12000);
/* wake the other person's phone when I reach them through the relay (they may have Driftline closed).
   Fired in PARALLEL with the send, so the alert is not delayed by it. */
const _pingAt = {};
async function dlPing(peerId, kind, video){
  try{
    const k = IK.of(peerId); if (!k || !HAS_CRYPTO) return;
    const now = Date.now(); const gap = kind === 'call' ? 4000 : 6000; if (now - (_pingAt[kind + peerId] || 0) < gap) return; _pingAt[kind + peerId] = now;
    const sealed = await seal(k, JSON.stringify({ t:kind, n:state.profile.name || 'Someone', f:myPeerId(), v:video ? 1 : 0, a:Date.now() }));
    fetch(SB.url + '/functions/v1/' + SB.fn, { method:'POST', headers:dlSbHdr(), body:JSON.stringify({ to:peerId, kind, sealed, tok:await dlPushTok(peerId) }), keepalive:true }).catch(() => {});
  }catch(e){}
}
/* a message the relay accepted is "Sent", not "Waiting". Waiting is only for a message that has not left this phone. */
function dlMarkSent(id){
  try{ let ch = false; state.chats.forEach(c => { const a = c.messages; if (!a || !a.length) return; for (let i = a.length - 1, n = 0; i >= 0 && n < 30; i--, n++){ const m = a[i]; if (m.id === id && m.mine && m.state === 'queued'){ m.state = 'sent'; ch = true; if (state.activeChatId === c.id && state.view === 'chat') renderMessages(); break; } } }); }catch(e){}
}
(function(){
  const QUIET = ['prof', 'gprof', 'typing', 'react', 'edit', 'del', 'system', 'read', 'status', 'eddies', 'ttl', 'vote', 'retract', 'gcall'];
  const _hs2 = hubSend;
  hubSend = async function(peerId, str){
    let o = null;
    try{ if (typeof str === 'string' && str.charAt(0) === '{' && str.length < 400000) o = JSON.parse(str); }catch(e){}
    try{
      if (o && o.type === 'call-request') dlPing(peerId, 'call', o.kind === 'video');
      else if (o && o.type === 'chat' && !QUIET.includes(o.kind)) dlPing(peerId, 'msg');
    }catch(e){}
    const ok = await _hs2.apply(this, arguments);
    try{ if (ok !== false && o && o.type === 'chat' && o.id) dlMarkSent(o.id); }catch(e){}
    return ok;
  };
  /* the live line to a contact can also carry a call or message while their app is asleep: ring their phone there too */
  const _rr = relayRaw;
  relayRaw = function(id, str){
    const ok = _rr.apply(this, arguments);
    try{
      if (ok && typeof str === 'string' && str.length < 400000 && str.charAt(0) === '{' && (str.indexOf('"call-request"') > 0 || str.indexOf('"type":"chat"') > 0)){
        const o = JSON.parse(str);
        if (o.type === 'call-request') dlPing(id, 'call', o.kind === 'video'); else if (o.type === 'chat' && !QUIET.includes(o.kind)) dlPing(id, 'msg');
      }
    }catch(e){}
    return ok;
  };
})();
try{ window.__dl.DlPush2 = DlPush2; window.__dl.dlPing = dlPing; window.__dl.SB = SB; window.__dl.pushIncomingMessage = pushIncomingMessage; window.__dl.dlIncoming = dlIncoming; }catch(e){}

/* ---- v5.7: free Cloudflare relay for calls on mobile data. Keys live only in Supabase; the app gets short-lived credentials. ---- */
const DlTurn = {
  st:{ ok:false, n:0, err:'', at:0 },
  async load(){
    try{
      this.st.err = '';
      if (!navigator.onLine){ this.st.err = 'Offline'; return; }
      const r = await fetch(SB.url + '/functions/v1/dynamic-handler', { method:'POST', headers:dlSbHdr(), body:'{}' });
      if (!r.ok){ this.st.err = 'Server said ' + r.status; return; } const j = await r.json(); let s = j && j.iceServers; s = Array.isArray(s) ? s : (s ? [s] : []); s = s.filter(x => x && x.urls && x.credential); if (!s.length){ this.st.err = 'Relay not set up on the server'; return; }
      this.st.ok = true; this.st.n = s.length; this.st.at = Date.now();
      DlTurn.apply(s); try{ localStorage.setItem('dl.turnCache', JSON.stringify({ at:Date.now(), list:s })); }catch(e){} LS.set('dl.turnAt', Date.now());
    }catch(e){ this.st.err = 'Could not reach the server'; }
  }
};
DlTurn.apply = function(list){
  try{
    list = (list || []).filter(x => x && x.urls && x.credential); if (!list.length) return false;
    ICE.iceServers = ICE.iceServers.filter(x => !x.__cf); list.forEach(x => { x.__cf = 1; ICE.iceServers.push(x); });
    state.peers.forEach(r => { try{ if (r.pc && r.pc.signalingState !== 'closed' && r.pc.setConfiguration){ r.pc.setConfiguration(ICE); if (r.pc.connectionState === 'failed' && !(Call.s && Call.s.peerId === r.id) && r.pc.restartIce){ try{ r.pc.restartIce(); }catch(x){} } } }catch(e){} });
    return true;
  }catch(e){ return false; }
};
/* real test: ask the relay for a candidate. Only a working relay can produce one. */
DlTurn.test = async function(){
  const t0 = Date.now(); const servers = ICE.iceServers.filter(x => x.__cf);
  if (!servers.length) return { ok:false, msg:'No relay details yet. Check the connection and try again.' };
  let pc; try{ pc = new RTCPeerConnection({ iceServers:servers, iceTransportPolicy:'relay' }); }catch(e){ return { ok:false, msg:'This browser cannot test the relay.' }; }
  return await new Promise((res) => {
    let done = false; const fin = (r) => { if (done) return; done = true; try{ pc.close(); }catch(e){} res(r); };
    pc.onicecandidate = (e) => { if (e.candidate && /typ relay/.test(e.candidate.candidate)) fin({ ok:true, msg:'The relay answered in ' + (Date.now() - t0) + ' ms. Calls can pass through it.' }); };
    pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') fin({ ok:false, msg:'The relay did not answer. Its username or password may be wrong, or this network blocks it.' }); };
    setTimeout(() => fin({ ok:false, msg:'The relay did not answer in 9 seconds. Its username or password may be wrong, or this network blocks it.' }), 9000);
    try{ pc.createDataChannel('t'); pc.createOffer().then(o => pc.setLocalDescription(o)).catch(() => fin({ ok:false, msg:'Could not start the test.' })); }catch(e){ fin({ ok:false, msg:'Could not start the test.' }); }
  });
};
try{ const c = JSON.parse(localStorage.getItem('dl.turnCache') || 'null'); if (c && c.list && Date.now() - c.at < 20 * 86400000){ DlTurn.apply(c.list); DlTurn.st.ok = true; DlTurn.st.n = c.list.length; DlTurn.st.at = c.at; } }catch(e){}
window.DlTurn = DlTurn; DlTurn.load(); setInterval(() => DlTurn.load(), 4 * 3600000);
window.addEventListener('online', () => setTimeout(() => DlTurn.load(), 1500));

/* relay status: Settings > Call relay shows if the built-in relay is working, with a test button */
(function(){
  const _rs = dlRelaySheet;
  dlRelaySheet = function(){
    _rs.apply(this, arguments);
    try{
      const m = document.querySelector('#modalRoot .modal'); if (!m) return;
      const box = document.createElement('div'); box.id = 'rlStatus'; box.className = 'hc-row'; box.style.cssText = 'margin:4px 0 14px;padding:12px;border:1px solid var(--border,rgba(255,255,255,.14));border-radius:14px;align-items:center';
      const paint = (busy) => { const s = DlTurn.st; const on = s.ok; box.dataset.s = on ? 'ok' : 'warn';
        box.innerHTML = '<i class="hc-dot"></i><div style="flex:1"><b>Built-in relay: ' + (busy ? 'checking…' : on ? 'Active' : 'Not active') + '</b><span>' + (busy ? 'Contacting your relay…' : on ? 'Calls on mobile data can pass through it automatically. Nothing to set up.' : (s.err || 'Not checked yet.')) + '</span></div><button class="btn ghost sm" id="rlTest" type="button">Test</button>';
        box.querySelector('#rlTest').onclick = async () => { paint(true); await DlTurn.load(); const r = await DlTurn.test(); paint(false); const sp = box.querySelector('span'); if (sp) sp.textContent = r.msg; box.dataset.s = r.ok ? 'ok' : 'warn'; box.querySelector('b').textContent = 'Built-in relay: ' + (r.ok ? 'Working' : 'Not working'); }; };
      paint(false); const h = m.querySelector('h3'); if (h) h.after(box); else m.appendChild(box);
      const d = m.querySelector('.desc'); if (d) d.textContent = 'Driftline already has a built-in relay (above). Only fill in the boxes below if you want to use your own different relay server.';
    }catch(e){}
  };
  window.dlRelaySheet = dlRelaySheet;
  const _h2 = dlHealth;
  dlHealth = async function(){
    const r = await _h2.apply(this, arguments);
    try{ const list = $('#hcList'); if (list && !document.getElementById('hc-relay')){ const s = DlTurn.st; list.insertAdjacentHTML('beforeend', '<div class="hc-row" id="hc-relay" data-s="' + (s.ok ? 'ok' : 'warn') + '"><i class="hc-dot"></i><div><b>Call relay</b><span>' + (s.ok ? 'Active. Calls can pass through it on mobile data.' : (s.err || 'Not active yet.')) + '</span></div></div>'); } }catch(e){}
    return r;
  };
  window.dlHealth = dlHealth;
})();


/* ---- v5.8: one notification per event, with the white logo badge; wording that matches ---- */
edNotify = function(title, body, o){
  o = o || {};
  try{
    if (Settings.notify === false) return;
    if (!o.force && typeof dlQuietNow === 'function' && dlQuietNow()) return;
    if (!o.force && !document.hidden) return;
    if (o.chat && Meta.get(o.chat).muted) return;
    const N = window.DriftlineNative;
    if (N && N.notificationsAllowed && N.notificationsAllowed()){ N.notify(String(title || ''), String(body || '').slice(0, 160), o.chat || '', o.tag || 'driftline'); return; }
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const tag = o.tag || 'driftline';
    const opt = { body:String(body || '').slice(0, 160), icon:'icon-192.png', badge:'badge-96.png', tag, renotify:false, data:{ chat:o.chat || '' } };
    if (tag === 'call'){ opt.requireInteraction = true; opt.vibrate = [300, 150, 300, 150, 300]; }
    if (navigator.serviceWorker && navigator.serviceWorker.ready) navigator.serviceWorker.ready.then(async (r) => { try{ const have = await r.getNotifications({ tag }); if (have && have.length && tag !== 'call') { have.forEach(n => n.close()); } else if (have && have.length) return; }catch(e){} r.showNotification(title, opt); if (tag === 'call') setTimeout(() => { try{ dlClearCallNotes(); }catch(e){} }, 45000); }).catch(() => {});
  }catch(e){}
};

/* ---- v5.8: the call timer only runs once real audio/video is flowing (the old timer fought the status text) ---- */
(function(){
  const _ui = Call.ui;
  Call.ui = function(){
    const r = _ui.apply(this, arguments);
    try{
      clearInterval(this.timer);
      this.timer = setInterval(() => { const s = Call.s; const t = document.getElementById('callTimer'); if (!t || !s) return; if (s.linked) t.textContent = fmtDuration(Date.now() - s.linkedAt); else t.textContent = (Date.now() - (s.startedAt || Date.now()) > 8000) ? 'Connecting audio...' : 'Connecting...'; }, 500);
      const t0 = document.getElementById('callTimer'); if (t0 && Call.s && !Call.s.linked) t0.textContent = 'Connecting...';
    }catch(e){}
    return r;
  };
})();

/* ---- v5.8: group photo reaches every member, also through the relay ---- */
async function dlSmallPic(url, px){
  try{
    const img = new Image(); img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
    for (const [s, q] of [[px, 0.6], [Math.round(px * 0.75), 0.5], [Math.round(px * 0.55), 0.4]]){
      const c = document.createElement('canvas'); c.width = c.height = s; const x = c.getContext('2d'); const m = Math.min(img.width, img.height);
      x.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, s, s);
      const d = c.toDataURL('image/jpeg', q); if (d.length < 9000) return d;
    }
  }catch(e){}
  return '';
}
async function dlAnnounceGroup(chat){
  try{
    if (!chat || chat.type !== 'group' || !chat.avatarUrl || !dlGroupTargets(chat).length) return;
    const t = chat.avatarUrl.length < 9000 && /^data:image\//.test(chat.avatarUrl) ? chat.avatarUrl : await dlSmallPic(chat.avatarUrl, 96);
    if (t) broadcastToChat(chat.id, { type:'chat', kind:'gprof', gthumb:t });
  }catch(e){}
}
(function(){
  const _di = dlIncoming;
  dlIncoming = function(chat, chatId, msg){
    try{
      if (msg && msg.kind === 'gprof'){
        if (chat.type === 'group' && !chat.avatarCustom && dlThumbOk(msg.gthumb) && chat.avatarUrl !== msg.gthumb){ chat.avatarUrl = msg.gthumb; try{ Mesh.saveGroups && Mesh.saveGroups(); }catch(e){} renderChatList(); if (state.activeChatId === chatId) renderChatMain(); }
        return true;
      }
    }catch(e){}
    return _di.apply(this, arguments);
  };
  const _bg = broadcastGroupAvatar;
  broadcastGroupAvatar = function(chat){ const r = _bg.apply(this, arguments); setTimeout(() => dlAnnounceGroup(chat), 800); return r; };
  const told = {};
  setInterval(() => { try{ state.chats.forEach(c => { if (c.type === 'group' && c.avatarUrl){ const k = c.id + (c.avatarUrl.length) + c.avatarUrl.slice(-16); if (told[c.id] !== k && dlGroupTargets(c).length){ told[c.id] = k; setTimeout(() => dlAnnounceGroup(c), 2000); } } }); }catch(e){} }, 15000);
})();

/* ---- v5.8: if a "delivered" receipt was lost, send it again once (last 6 hours, a few per chat) ---- */
(function(){
  const _a = dlAck;
  dlAck = function(chat, msg){ try{ const m = msg && msg.id && chat.messages.find(x => x.id === msg.id); if (m) m.ackd = 1; }catch(e){} return _a.apply(this, arguments); };
  setTimeout(() => { try{
    const since = Date.now() - 6 * 3600000;
    state.chats.forEach(c => { if (c.type !== 'direct') return; let n = 0; for (let i = c.messages.length - 1; i >= 0 && n < 6; i--){ const m = c.messages[i]; if (m.mine || !m.id || m.ackd || m.kind === 'system' || m.kind === 'prof' || (m.ts || 0) < since) continue; n++; m.ackd = 1; dlAck(c, { id:m.id }); } });
  }catch(e){} }, 9000);
})();

/* ======================= v5.8: messages and call signals also travel through Supabase =======================
   Same sealed messages as before. ntfy stays as a second route; whichever arrives first wins, copies are dropped. */
const SbHub = {
  ch:null, topic:'', last:Number(NETLS.get('dl.sbLast', 0) || 0), ws:null, wsOk:false, pt:null, rt:null, hbT:null, retry:0, alive:0, busy:false, stopped:true, seen:new Set(),
  rpc(name, body){ return fetch(SB.url + '/rest/v1/rpc/' + name, { method:'POST', headers:dlSbHdr(), body:JSON.stringify(body) }); },
  async pub(topic, str){
    for (let i = 0; i < 3; i++){
      try{ const r = await this.rpc('hub_pub', { p_topic:topic, p_body:str }); if (r.ok){ this.alive = Date.now(); try{ Hub.set('online'); }catch(e){} return true; } if (r.status >= 400 && r.status < 500 && r.status !== 429) return false; }catch(e){}
      await new Promise(res => setTimeout(res, i === 0 ? 500 : 1500));
    }
    return false;
  },
  deliver(id, ts, body){
    if (!this.ch || typeof body !== 'string') return; if (id != null){ if (this.seen.has(id)) return; this.seen.add(id); if (this.seen.size > 600){ const it = this.seen.values(); for (let i = 0; i < 150; i++) this.seen.delete(it.next().value); } if (+id > this.last){ this.last = +id; NETLS.set('dl.sbLast', this.last); } }
    Hub.ev(this.ch, JSON.stringify({ event:'message', id:'sb' + id, time:ts || Math.floor(Date.now() / 1000), message:body }));
  },
  async poll(){
    if (this.busy || this.stopped || !this.topic || !navigator.onLine) return; this.busy = true;
    try{
      for (let n = 0; n < 5; n++){
        const r = await this.rpc('hub_poll', { p_topics:[this.topic], p_since:this.last, p_age_s:43200 }); if (!r.ok) break; this.alive = Date.now(); try{ Hub.set('online'); }catch(e){}
        const rows = await r.json(); if (!Array.isArray(rows)) break; rows.forEach(x => this.deliver(x.id, x.ts, x.body)); if (rows.length < 200) break;
      }
    }catch(e){}
    this.busy = false;
  },
  loop(){
    clearTimeout(this.pt); if (this.stopped) return;
    const gap = document.hidden ? 20000 : (this.wsOk ? 25000 : 4000);
    this.pt = setTimeout(async () => { await this.poll(); this.loop(); }, gap);
  },
  connect(){
    if (this.stopped || this.ws || !this.topic || !navigator.onLine || typeof WebSocket === 'undefined') return;
    let ws; try{ ws = new WebSocket(SB.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(SB.key) + '&vsn=1.0.0'); }catch(e){ return this.later(); }
    this.ws = ws; const tp = 'realtime:hub:' + this.topic;
    ws.onopen = () => { try{ ws.send(JSON.stringify({ topic:tp, event:'phx_join', payload:{ config:{ broadcast:{ ack:false, self:false }, presence:{ key:'' }, postgres_changes:[], private:false }, access_token:SB.key }, ref:'1', join_ref:'1' })); }catch(e){}
      clearInterval(this.hbT); this.hbT = setInterval(() => { try{ ws.send(JSON.stringify({ topic:'phoenix', event:'heartbeat', payload:{}, ref:'hb' })); }catch(e){} }, 25000); };
    ws.onmessage = (ev) => { let j; try{ j = JSON.parse(ev.data); }catch(e){ return; } if (!j) return;
      if (j.event === 'phx_reply' && j.topic === tp){ if (j.payload && j.payload.status === 'ok'){ this.wsOk = true; this.retry = 0; this.alive = Date.now(); try{ Hub.set('online'); }catch(e){} this.poll(); this.loop(); } return; }
      if (j.event === 'broadcast' && j.topic === tp){ const p = j.payload && j.payload.payload; if (p && typeof p.b === 'string'){ this.alive = Date.now(); this.deliver(p.i, p.t, p.b); } } };
    const down = () => { if (this.ws !== ws) return; this.ws = null; this.wsOk = false; clearInterval(this.hbT); this.later(); };
    ws.onclose = down; ws.onerror = () => { try{ ws.close(); }catch(e){} };
  },
  later(){ clearTimeout(this.rt); if (this.stopped) return; this.rt = setTimeout(() => this.connect(), Math.min(30000, 1500 * Math.pow(1.7, this.retry++))); },
  watch(c){ if (!c || !c.topics || !c.topics[0]) return; if (this.topic === c.topics[0] && !this.stopped) return; this.stop(); this.stopped = false; this.ch = c; this.topic = c.topics[0]; this.poll().then(() => this.loop()); this.connect(); },
  stop(){ this.stopped = true; clearTimeout(this.pt); clearTimeout(this.rt); clearInterval(this.hbT); if (this.ws){ const w = this.ws; this.ws = null; try{ w.close(); }catch(e){} } this.wsOk = false; this.topic = ''; }
};
window.SbHub = SbHub;
(function(){
  /* publish both ways at once; sent as soon as either route accepts it */
  const _pub = Hub.pub.bind(Hub);
  Hub.pub = function(topic, str){
    const a = _pub(topic, str); const b = (topic !== BIS_TOPIC && typeof str === 'string' && str.length <= 8000) ? SbHub.pub(topic, str) : Promise.resolve(false);
    return new Promise((res) => { let n = 0, done = false; const f = (ok) => { if (done) return; if (ok){ done = true; res(true); } else if (++n === 2){ done = true; res(false); } }; a.then(f, () => f(false)); b.then(f, () => f(false)); });
  };
  /* the same message can arrive on both routes: process it once */
  const _ev = Hub.ev.bind(Hub); const dup = new Set();
  Hub.ev = function(c, data){
    try{ const j = JSON.parse(data); if (j && j.event === 'message' && typeof j.message === 'string' && j.message.length > 20){ const k = j.message.length + ':' + j.message.slice(0, 40) + j.message.slice(-40); if (dup.has(k)) return; dup.add(k); if (dup.size > 1500){ const it = dup.values(); for (let i = 0; i < 400; i++) dup.delete(it.next().value); } } }catch(e){}
    return _ev(c, data);
  };
  /* "online" if either route is alive */
  const _set = Hub.set.bind(Hub);
  Hub.set = function(s){ if (s === 'offline' && SbHub.alive && Date.now() - SbHub.alive < 45000) s = 'online'; return _set(s); };
  const _open = Hub.open.bind(Hub);
  Hub.open = function(c){ _open(c); if (c && c.name === 'inbox'){ try{ SbHub.watch(c); if (SbHub.alive && Date.now() - SbHub.alive < 45000) _set('online'); }catch(e){} } };
  const _stop = Hub.stop.bind(Hub);
  Hub.stop = function(name){ _stop(name); if (name === 'inbox') SbHub.stop(); };
  const _lat = Hub.latest.bind(Hub);
  Hub.latest = async function(topic, w){ let m = null; try{ m = await _lat(topic, w); }catch(e){} if (m) return m; try{ const r = await SbHub.rpc('hub_latest', { p_topic:topic, p_age_s:43200 }); if (r.ok){ const t = await r.json(); if (typeof t === 'string' && t) return t; } }catch(e){} return null; };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) SbHub.poll(); });
  addEventListener('online', () => { SbHub.poll(); if (!SbHub.ws) SbHub.connect(); });
  /* the inbox channel may already be running when this loads */
  try{ if (Hub.chans.inbox && Hub.chans.inbox.es) SbHub.watch(Hub.chans.inbox); }catch(e){}
})();

/* ======================= v5.9 ======================= */

/* ---- voice notes, photos and files also travel through the relay (no more "try again when they are online") ---- */
async function dlSbSendBig(peerId, str){
  try{
    const k = IK.of(peerId); if (!k || !HAS_CRYPTO) return false;
    const topic = await IK.topic(k), id = Math.random().toString(36).slice(2, 9), SZ = 9000, n = Math.ceil(str.length / SZ);
    const one = async (i) => { const inner = JSON.stringify({ f:myPeerId(), n:state.profile.name || 'Someone', k:IK.mine(), d:JSON.stringify({ sigpart:1, raw:1, id, i, n, d:str.slice(i * SZ, (i + 1) * SZ) }) }); return SbHub.pub(topic, await seal(k, inner)); };
    for (let i = 0; i < n; i += 4){ const rs = await Promise.all([0, 1, 2, 3].filter(j => i + j < n).map(j => one(i + j))); if (rs.some(r => !r)) return false; }
    return true;
  }catch(e){ return false; }
}
const DL_BIG_MAX = 1500000;
function dlLinked(chat){ const r = chat.type === 'direct' && state.peers.get(chat.peerId); return !!(r && (directOpen(r) || relayAlive(r))); }
function dlHubOk(chat){ return chat.type === 'direct' && canHub(chat.peerId) && SbHub && SbHub.alive && Date.now() - SbHub.alive < 90000; }
(function(){
  const _live = RecUI.live.bind(RecUI);
  RecUI.live = function(chat){ return _live(chat) || dlHubOk(chat); };
  const _stf = streamFileToChat;
  streamFileToChat = async function(chat, fileId, kind, name, mime, size, dataUrl, extra){
    if (chat.type === 'direct' && !dlLinked(chat) && dlHubOk(chat) && dataUrl.length < DL_BIG_MAX * 1.4){
      const base64 = dataUrl.split(',')[1] || '';
      const start = envelopeForChat(chat, Object.assign({ type:'file-start', fileId, kind, name, mime, size }, extra || {}));
      const end = envelopeForChat(chat, { type:'file-end', fileId });
      const ok = await dlSbSendBig(chat.peerId, JSON.stringify({ type:'file-inline', start, end, data:base64 }));
      if (ok){ try{ dlPing(chat.peerId, 'msg'); }catch(e){} return start.id; }
      toast('Could not send it just now. Check your internet and try again.'); throw new Error('send failed');
    }
    return _stf.apply(this, arguments);
  };
  const _sf = sendFileMessage;
  sendFileMessage = async function(chatId, file){
    const chat = state.chats.get(chatId);
    if (chat && file && file.size > DL_BIG_MAX && !dlLinked(chat)){ toast('Big files need the other person to be online in Driftline.'); return; }
    return _sf.apply(this, arguments);
  };
  const _hi = handleIncoming;
  handleIncoming = function(peerId, raw){
    try{
      if (typeof raw === 'string' && raw.charAt(0) === '{' && raw.indexOf('"type":"file-inline"') > 0 && raw.indexOf('"type":"file-inline"') < 3){
        const o = JSON.parse(raw); if (o && o.start && o.start.fileId && typeof o.data === 'string'){
          _hi(peerId, JSON.stringify(o.start));
          for (let i = 0; i < o.data.length; i += FILE_CHUNK_SIZE) _hi(peerId, JSON.stringify({ type:'file-chunk', fileId:o.start.fileId, data:o.data.slice(i, i + FILE_CHUNK_SIZE) }));
          _hi(peerId, JSON.stringify(o.end || { type:'file-end', fileId:o.start.fileId })); return;
        }
      }
    }catch(e){}
    return _hi.apply(this, arguments);
  };
})();

/* ---- an incoming-call alert disappears the moment the call is answered, declined, cancelled or missed ---- */
async function dlClearCallNotes(){ try{ const r = await navigator.serviceWorker.ready; (await r.getNotifications({ tag:'call' })).forEach(n => n.close()); }catch(e){} }
window.dlClearCallNotes = dlClearCallNotes;
(function(){
  const _cl = Call.close.bind(Call);
  Call.close = function(){ const r = _cl.apply(this, arguments); dlClearCallNotes(); return r; };
  const _ui = Call.ui;
  Call.ui = function(){ const r = _ui.apply(this, arguments); try{ if (!Call.s || Call.s.phase !== 'ringing') dlClearCallNotes(); }catch(e){} return r; };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !(Call.s && Call.s.phase === 'ringing')) dlClearCallNotes(); });
  setTimeout(() => { if (!(Call.s && Call.s.phase === 'ringing')) dlClearCallNotes(); }, 2500);
})();

/* ---- the directory: people and public Eddies you can search by name, with their pictures ---- */
const DlDir = {
  key(){ let k = NETLS.get('dl.dirKey', ''); if (!k){ k = Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join(''); NETLS.set('dl.dirKey', k); } return k; },
  shown(){ return Settings.bisOn !== false && !Settings.bisHide && !!(state.profile && state.profile.name); },
  async put(kind, id, name, thumb, bio, owner, handle){ try{ const r = await SbHub.rpc('dir_put', { p_kind:kind, p_id:id, p_name:String(name).slice(0, 60), p_thumb:dlThumbOk(thumb) && thumb.length < 12000 ? thumb : '', p_bio:String(bio || '').slice(0, 200), p_owner:owner || '', p_handle:handle || '', p_key:this.key() }); return r.ok; }catch(e){ return false; } },
  async del(kind, id){ try{ await SbHub.rpc('dir_del', { p_kind:kind, p_id:id, p_key:this.key() }); }catch(e){} },
  async search(kind, q){ try{ const r = await SbHub.rpc('dir_search', { p_kind:kind, p_q:q || '', p_limit:40 }); if (!r.ok) return null; const j = await r.json(); return Array.isArray(j) ? j : null; }catch(e){ return null; } },
  last:'', lastEd:'',
  async sync(){
    try{
      if (!navigator.onLine) return; const me = myPeerId();
      if (!this.shown()){ if (NETLS.get('dl.dirMe', 0)){ await this.del('person', me); NETLS.set('dl.dirMe', 0); this.last = ''; } const old = NETLS.get('dl.dirEd', []); if (old.length){ for (const id of old) await this.del('eddy', id); NETLS.set('dl.dirEd', []); this.lastEd = ''; } return; }
      const th = window.__myThumbL || window.__myThumb || ''; const h = state.profile.name + '|' + th.length + th.slice(-24);
      if (h !== this.last && await this.put('person', me, state.profile.name, th.length < 12000 ? th : (window.__myThumb || ''), '', me, '')){ this.last = h; NETLS.set('dl.dirMe', 1); }
      const eds = BisEd.list(); const ids = eds.map(e => me + ':' + BisEd.handle(e)); const eh = ids.join(',') + eds.map(e => (e.name || '') + (e.tagline || '')).join('|');
      if (eh !== this.lastEd){
        let ok = true; for (const e of eds){ let t = ''; try{ t = edThumbFor(e) || ''; }catch(x){} if (!await this.put('eddy', me + ':' + BisEd.handle(e), e.name || 'Eddy', t, e.tagline || e.persona || '', me, BisEd.handle(e))) ok = false; }
        const old = NETLS.get('dl.dirEd', []); for (const id of old) if (ids.indexOf(id) < 0) await this.del('eddy', id);
        if (ok){ this.lastEd = eh; NETLS.set('dl.dirEd', ids); }
      }
    }catch(e){}
  }
};
window.DlDir = DlDir;
setTimeout(() => DlDir.sync(), 5000); setInterval(() => DlDir.sync(), 40000);

dlFindSheet = function(startTab){
  let tab = startTab || 'people', q = '', dir = { person:null, eddy:null }, tm = 0;
  dlModal(`<h3>Find people</h3><p class="desc">Everyone who has chosen to be found on Driftline, and public Eddies. Tap someone to connect.</p>
    <div class="fd-tabs"><button class="fd-t" data-t="people">People</button><button class="fd-t" data-t="eddies">Eddies</button></div>
    <input class="text-input" id="fdQ" placeholder="Search by name" autocomplete="off"><div class="fd-list" id="fdL"></div>`);
  const load = async () => { const kind = tab === 'people' ? 'person' : 'eddy'; const rows = await DlDir.search(kind, q); if (rows) dir[kind] = rows; paint(); };
  const paint = () => {
    const L = $('#fdL'); if (!L) return; $$('.fd-t').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const now = Date.now(), k = q.toLowerCase(); let rows = [];
    if (tab === 'people'){
      const me = myPeerId(); const seen = new Map();
      (dir.person || []).forEach(m => { if (m.id !== me && !Mesh.isBlocked(m.id)) seen.set(m.id, { id:m.id, n:m.name, a:m.thumb || '', on:false }); });
      Bis.members.forEach(m => { if (m.id !== me){ const p = seen.get(m.id); seen.set(m.id, { id:m.id, n:m.n, a:m.a || (p && p.a) || '', on:m.at > now - 140000 }); } });
      state.peers.forEach((r, id) => { if (id !== me && Mesh.isContact(id)){ const p = seen.get(id); const c = [...state.chats.values()].find(x => x.type === 'direct' && x.peerId === id); seen.set(id, { id, n:r.name, a:(p && p.a) || (c && c.avatarUrl) || '', on:directOpen(r) || relayAlive(r) || !!(p && p.on) }); } });
      rows = [...seen.values()].filter(x => !k || String(x.n).toLowerCase().includes(k)).sort((a, b) => (b.on - a.on) || String(a.n).localeCompare(String(b.n))).map(x => `<button class="fd-r" data-p="${esc(x.id)}" data-n="${esc(x.n)}">${dlAv(x.id, x.n, x.a, 44)}<span class="nm"><b>${esc(x.n)}</b><em>${Mesh.isContact(x.id) ? 'In your chats' : (x.on ? 'Online now' : 'On Driftline')}</em></span><i class="fd-dot ${x.on ? 'on' : ''}"></i></button>`);
    } else {
      const out = new Map(); (dir.eddy || []).forEach(e => out.set(e.owner + ':' + e.handle, { owner:e.owner, h:e.handle, n:e.name, b:e.bio, a:e.thumb || '', on:false }));
      try{ BisEd.online().forEach(e => { const key = e.owner + ':' + e.h, p = out.get(key); out.set(key, { owner:e.owner, h:e.h, n:e.n, b:e.b || (p && p.b) || '', a:e.a || (p && p.a) || '', on:true }); }); }catch(e){}
      rows = [...out.values()].filter(e => !k || (String(e.n) + ' ' + e.h).toLowerCase().includes(k)).sort((a, b) => (b.on - a.on) || String(a.n).localeCompare(String(b.n))).map(e => `<button class="fd-r" data-h="${esc(e.h)}">${dlAv(e.owner + e.h, e.n, e.a, 44)}<span class="nm"><b>${esc(e.n)} <span class="ed-tag">Eddy</span></b><em>@${esc(e.h)}${e.b ? ' · ' + esc(e.b) : ''}</em></span><i class="fd-dot ${e.on ? 'on' : ''}"></i></button>`);
    }
    L.innerHTML = rows.length ? rows.join('') : `<div class="bis-empty"><b>${q ? 'No one by that name' : (dir[tab === 'people' ? 'person' : 'eddy'] ? 'No one here yet' : 'Looking…')}</b><span>${tab === 'people' ? 'People appear here when they have Biscly switched on.' : 'Eddies appear when their owners add them to Biscly.'}</span></div>`;
    $$('.fd-r[data-p]', L).forEach(b => b.onclick = () => { closeModal(); if (Mesh.isContact(b.dataset.p)){ const c = ensureDirectChatForPeer(b.dataset.p, b.dataset.n); showView('chats'); setActiveChat(c.id); } else Bis.request(b.dataset.p, b.dataset.n); });
    $$('.fd-r[data-h]', L).forEach(b => b.onclick = () => { closeModal(); showView('biscly'); Bis.tab = 'chat'; renderBiscly(true); setTimeout(() => { const i = $('#bisIn'); if (i){ i.value = '@' + b.dataset.h + ' '; i.focus(); } }, 120); });
  };
  $$('.fd-t').forEach(b => b.onclick = () => { tab = b.dataset.t; paint(); load(); });
  $('#fdQ').addEventListener('input', (e) => { q = e.target.value.trim(); paint(); clearTimeout(tm); tm = setTimeout(load, 250); });
  paint(); load(); const tk = setInterval(() => { if (!$('#fdL')) return clearInterval(tk); paint(); }, 4000);
};
window.dlFindSheet = dlFindSheet;
try{ window.__dl.dlSbSendBig = dlSbSendBig; window.__dl.sendVoiceMessage = sendVoiceMessage; window.__dl.sendFileMessage = sendFileMessage; window.__dl.RecUI = RecUI; window.__dl.FAQ_ITEMS = FAQ_ITEMS; }catch(e){}

/* ---- FAQ: what runs behind Driftline, in plain words ---- */
(function(){
  const set = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  set('How do notifications work?', 'While Driftline is open you get alerts for messages, calls, friend requests and Biscly mentions. When it is closed, your phone is woken by a standard <b>Web Push</b> alert sent through our Supabase service. The alert is sealed with a key only your phone has, so the service never sees who wrote or what they said. It shows a name and "New message" or "Incoming call", with the Driftline logo. Install Driftline from the Chrome menu (<b>Install app</b>) so alerts show as Driftline and not Chrome, and set battery to <b>No restrictions</b> for the best result. An incoming-call alert disappears by itself when the call is answered, declined or missed.');
  set('What runs behind Driftline?', 'Driftline is a web app hosted on GitHub Pages, with no app store in between. Everything you send is <b>sealed on your phone</b> (AES-GCM) before it leaves it. It then travels over two relays at the same time: <b>Supabase</b> (our own, fast, with live delivery) and <b>ntfy</b> (a public backup). Whichever arrives first is used and the copy is dropped. The relays only ever hold unreadable sealed text for a short time. They cannot read your chats, and nothing is sold or tracked.');
  set('How do voice and video calls work?', 'Calls go <b>directly phone to phone</b> (WebRTC) and are encrypted. To set up a call, the two phones swap tiny sealed signals through the relays. If your network blocks a direct line, as many mobile networks do, the call goes through a <b>TURN relay</b> (Metered) that passes the encrypted audio and video along without being able to hear or see it. The timer starts only when sound or picture is really flowing. If it stays on Connecting, check the other person has the latest Driftline, then try again.');
  set('Can people find me, and can I hide?', '<b>Find people</b> lists people who have Biscly switched on and are not hidden, and Eddies their owners added to Biscly. Only your name and small profile picture are listed, and an Eddy\'s name and one-line tagline. Turn Biscly off or choose Hidden in Settings and you disappear from Find within a minute. Nobody can message you without you accepting.');
  set('Do voice notes and photos arrive when they are offline?', 'Yes. Up to about 1.5 MB (voice notes, photos and small files) is sealed and sent through the relay, and waits for them for about 12 hours. Larger files need the other person to be online in Driftline, because they go straight to their phone.');
  set('Do messages arrive if the other person is offline?', 'Yes. Text messages, voice notes and small photos wait in their sealed inbox for about 12 hours and arrive when they open Driftline. You see one tick when the relay has it, two when their phone has it, and blue ticks with "Seen" once they have read it.');
})();

/* ======================= v6.0 ======================= */

/* ---- reactions: any emoji works, and picking one reacts to the message (it no longer lands in the typing box) ---- */
reactHtml = function(m, idx){
  if (!m.react) return '';
  const ks = Object.keys(m.react).filter(k => m.react[k] && m.react[k].length && String(k).length <= 16); if (!ks.length) return '';
  const id = m.id || ('i' + idx);
  const R = (k) => (window.DL_EMOJI && DL_EMOJI.byId[k]) ? DL_EMOJI.render(k, 16) : '<span class="rx-u">' + esc(k) + '</span>';
  return `<div class="rx-row">${ks.map(k => `<button type="button" class="rx ${m.react[k].indexOf('me') >= 0 ? 'on' : ''}" data-mid="${esc(id)}" data-e="${esc(k)}" aria-label="React ${esc(k)}">${R(k)}<b>${m.react[k].length}</b></button>`).join('')}</div>`;
};

/* ---- a message written while offline is sent by itself the moment you are back ---- */
function dlResendQueued(){
  try{
    if (!navigator.onLine) return; const now = Date.now();
    state.peers.forEach(rec => { if (rec.outbox && rec.outbox.length && !(directOpen(rec) || relayAlive(rec)) && canHub(rec.id)){ const ob = rec.outbox.splice(0); ob.forEach(s => { hubSend(rec.id, s).then(ok => { if (!ok && rec.outbox.length < 200) rec.outbox.push(s); }); }); } });
    state.chats.forEach(c => {
      if (c.type !== 'direct' || !c.peerId || !canHub(c.peerId)) return; const rec = state.peers.get(c.peerId); if (rec && rec.outbox && rec.outbox.length) return;
      for (let i = c.messages.length - 1, n = 0; i >= 0 && n < 40; i--, n++){
        const m = c.messages[i]; if (!m.mine || m.state !== 'queued' || m.kind !== 'text' || !m.id || now - (m.ts || 0) > 7 * 86400000 || now - (m.__rs || 0) < 15000) continue;
        m.__rs = now; const env = envelopeForChat(c, { type:'chat', kind:'text', text:m.text, reply:m.reply }); env.id = m.id; env.ts = m.ts; sendToPeer(c.peerId, env);
      }
    });
  }catch(e){}
}
setTimeout(dlResendQueued, 6000); setInterval(dlResendQueued, 12000); addEventListener('online', () => setTimeout(dlResendQueued, 600));

/* ---- voice notes, photos and files in GROUPS also go through the relay ---- */
(function(){
  const tg = (chat) => { try{ return dlGroupTargets(chat).filter(id => id !== myPeerId()); }catch(e){ return []; } };
  const _ok = dlHubOk;
  dlHubOk = function(chat){ if (chat.type === 'group'){ const t = tg(chat); return t.length > 0 && t.length <= 8 && t.some(id => canHub(id)) && SbHub && SbHub.alive && Date.now() - SbHub.alive < 90000; } return _ok(chat); };
  const _lk = dlLinked;
  dlLinked = function(chat){ if (chat.type === 'group'){ const t = tg(chat); return t.length > 0 && t.every(id => { const r = state.peers.get(id); return r && (directOpen(r) || relayAlive(r)); }); } return _lk(chat); };
  const _live = RecUI.live.bind(RecUI);
  RecUI.live = function(chat){ return _live(chat) || (chat.type === 'group' && dlHubOk(chat)); };
  const _stf = streamFileToChat;
  streamFileToChat = async function(chat, fileId, kind, name, mime, size, dataUrl, extra){
    if (chat.type === 'group' && !dlLinked(chat) && dlHubOk(chat) && dataUrl.length < DL_BIG_MAX * 1.4){
      const base64 = dataUrl.split(',')[1] || '';
      const start = envelopeForChat(chat, Object.assign({ type:'file-start', fileId, kind, name, mime, size }, extra || {}));
      const end = envelopeForChat(chat, { type:'file-end', fileId });
      const str = JSON.stringify({ type:'file-inline', start, end, data:base64 });
      const rs = await Promise.all(tg(chat).filter(id => canHub(id)).map(id => dlSbSendBig(id, str)));
      if (rs.some(Boolean)){ return start.id; }
      toast('Could not send it just now. Check your internet and try again.'); throw new Error('send failed');
    }
    return _stf.apply(this, arguments);
  };
})();

/* ---- Listen and Translate on every message; Catch me up for any chat ---- */
function dlLang(){ try{ const l = (navigator.language || 'en').slice(0, 2); return ({ en:'English', sn:'Shona', nd:'Ndebele', fr:'French', es:'Spanish', pt:'Portuguese', de:'German', it:'Italian', sw:'Swahili', zu:'Zulu', af:'Afrikaans', ar:'Arabic', hi:'Hindi', zh:'Chinese', ja:'Japanese', ru:'Russian', tr:'Turkish', id:'Indonesian', ko:'Korean' })[l] || 'English'; }catch(e){ return 'English'; } }
async function dlAsk(sys, user, big){
  const out = await edLLMOnce({ messages:[{ role:'system', content:sys }, { role:'user', content:user }], stream:false, big:!!big });
  return String(out && out.text != null ? out.text : out || '').trim();
}
function dlSay(text){ try{ if (!window.speechSynthesis) return toast('Reading aloud is not available on this phone'); speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(String(text).slice(0, 1500)); u.rate = 1; speechSynthesis.speak(u); }catch(e){} }
(function(){
  const _rm = renderMessages;
  renderMessages = function(){
    const r = _rm.apply(this, arguments);
    try{
      const chat = state.chats.get(state.activeChatId); if (!chat || (chat.type !== 'direct' && chat.type !== 'group')) return r;
      document.querySelectorAll('.msg-actions').forEach(a => { if (a.dataset.v60) return; a.dataset.v60 = '1'; const cp = a.querySelector('.copy-msg'); if (!cp) return; const i = cp.dataset.i;
        if (!a.querySelector('.tts-btn')){ const b = document.createElement('button'); b.type = 'button'; b.className = 'copy-btn say-btn'; b.dataset.i = i; b.title = 'Listen'; b.textContent = 'Listen'; cp.before(b); }
        const t = document.createElement('button'); t.type = 'button'; t.className = 'copy-btn tr-btn'; t.dataset.i = i; t.title = 'Translate'; t.textContent = 'Translate'; cp.before(t); });
    }catch(e){}
    return r;
  };
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.say-btn, .tr-btn'); if (!b) return; const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages[+b.dataset.i]; if (!m || !m.text) return;
    if (b.classList.contains('say-btn')) return dlSay(m.text);
    const lang = dlLang(); dlModal(`<h3>Translation</h3><p class="desc">Into ${esc(lang)}</p><div class="tr-box" id="trBox">Translating…</div><div class="modal-actions"><button class="btn" id="trSay" type="button">Listen</button><button class="btn" id="trCopy" type="button">Copy</button></div>`);
    try{ const t = await dlAsk('You translate chat messages. Reply with ONLY the translation into ' + lang + '. If it is already in ' + lang + ', say it in simpler words. Keep the tone and any names.', m.text); const box = $('#trBox'); if (box){ box.textContent = t || 'Could not translate that one.'; const s = $('#trSay'), c = $('#trCopy'); if (s) s.onclick = () => dlSay(t); if (c) c.onclick = () => { try{ navigator.clipboard.writeText(t); toast('Copied'); }catch(e){} }; } }
    catch(e){ const box = $('#trBox'); if (box) box.textContent = 'The translator is busy. Try again in a moment.'; }
  });
})();
async function dlCatchUp(chat){
  const msgs = chat.messages.filter(m => m.kind === 'text' && m.text && !m.deleted).slice(-60);
  if (msgs.length < 3){ toast('Not much to catch up on yet'); return; }
  dlModal(`<h3>Catch me up</h3><p class="desc">The last ${msgs.length} messages in ${esc(chat.name)}</p><div class="tr-box" id="cuBox">Reading the chat…</div>`);
  const log = msgs.map(m => (m.mine ? 'Me' : (m.senderName || chat.name)) + ': ' + String(m.text).slice(0, 400)).join('\n');
  try{
    const t = await dlAsk('You catch someone up on a chat. Write 3 to 6 short bullet lines starting with "- ": what was discussed, any decisions, and anything they still need to answer or do. Use plain friendly words. Do not add anything that was not said. Do not apologise.', log, true);
    const box = $('#cuBox'); if (box) box.innerHTML = esc(t || 'Nothing important to report.').replace(/\n/g, '<br>');
  }catch(e){ const box = $('#cuBox'); if (box) box.textContent = 'The assistant is busy right now. Try again in a moment.'; }
}
window.dlCatchUp = dlCatchUp;
(function(){
  const _ms = dlMoreSheet;
  dlMoreSheet = function(chat){
    const _os = openSheet; openSheet = function(title, items){ openSheet = _os; items = items.slice(); items.splice(1, 0, { label:'Catch me up', sub:'A short summary of recent messages', fn:() => dlCatchUp(chat) }); return _os.call(this, title, items); };
    return _ms.apply(this, arguments);
  };
})();
try{ window.__dl.dlResendQueued = dlResendQueued; window.__dl.dlCatchUp = dlCatchUp; window.__dl.reactTo = reactTo; }catch(e){}

/* ---- FAQ: friendly wording, no jargon ---- */
(function(){
  const set = (q, a, old) => { let i = FAQ_ITEMS.findIndex(x => x.q === q || (old && x.q === old)); if (i >= 0){ FAQ_ITEMS[i].q = q; FAQ_ITEMS[i].a = a; } else FAQ_ITEMS.push({ q, a }); };
  set('How does Driftline keep my chats private?', 'Everything you send is locked on your phone before it leaves, and only the person you send it to can open it. Driftline sends it along two safe routes at once so it arrives fast even on a weak network. The routes only carry locked messages for a short time, so nobody in the middle can read them. We do not sell or track your chats.', 'What runs behind Driftline?');
  set('How do voice and video calls work?', 'Calls go straight from your phone to theirs, and nobody else can listen in. If your network blocks that direct line, which is common on mobile data, Driftline quietly uses a helper line that only passes the call along. The timer only starts once you can really hear or see each other. If it stays on "Connecting", make sure you both have the newest Driftline, then try again.');
  set('How do notifications work?', 'When Driftline is open, you are told about messages, calls and requests right away. When it is closed, your phone still rings for calls and shows "New message" with the Driftline logo. For the best result, install Driftline from your browser menu (<b>Install app</b>) and set its battery to <b>No restrictions</b>. A call alert disappears by itself once the call is answered, declined or missed.');
  set('What do the ticks mean?', 'A clock means the message is still on your phone, waiting for a connection. It sends by itself the moment you are back online. One tick means Driftline has sent it on its way. Two ticks mean it reached their phone. Blue ticks with "Seen" mean they read it.', 'What do the ticks mean?');
  set('What can I do with a message?', 'Press a message to <b>React</b> with any emoji, <b>Reply</b>, <b>Copy</b>, <b>Listen</b> to it read out loud, or <b>Translate</b> it into your language. In the chat menu, tap <b>Catch me up</b> to get a short summary of what you missed.');
  set('Can I send voice notes and photos when they are offline?', 'Yes. Voice notes, photos and small files wait for them and arrive when they open Driftline. Very big files need them to be online.', 'Do voice notes and photos arrive when they are offline?');
  set('Can people find me, and can I hide?', '<b>Find people</b> shows people who have Biscly turned on, with their name and picture, plus Eddies that their owners shared. If you do not want to be found, turn Biscly off or choose Hidden in Settings and you disappear within a minute. Nobody can chat with you until you accept.');
  set('Why do I see a different name or picture sometimes?', 'People update their name and picture whenever they like, and Driftline shows the newest one the next time you chat. If a picture is missing, it appears after they send you a message or open Driftline.');
})();

/* ===== v6.1: Eddy chime-in modes, Stop and Retry, Teach, Side chat, Starter rooms, clearer call audio, layout polish ===== */

/* ---------- 1. Clearer call audio (add-only: same calls, stricter microphone settings) ---------- */
function dlTuneMic(stream){
  try{
    (stream && stream.getAudioTracks ? stream.getAudioTracks() : []).forEach(t => {
      const want = { echoCancellation:true, noiseSuppression:true, autoGainControl:true, channelCount:1, voiceIsolation:true, googEchoCancellation:true, googNoiseSuppression:true, googHighpassFilter:true, googAutoGainControl:true };
      const p = t.applyConstraints ? t.applyConstraints(want) : null;
      if (p && p.catch) p.catch(() => { try{ t.applyConstraints({ echoCancellation:true, noiseSuppression:true, autoGainControl:true }).catch(() => {}); }catch(e){} });
    });
  }catch(e){}
  return stream;
}
(function(){
  const _m = Call.media;
  Call.media = async function(kind){ const st = await _m.apply(this, arguments); return dlTuneMic(st); };
  /* the other person's voice must only ever play from the one call element, never twice */
  setInterval(() => { try{
    const s = Call.s; if (!s || !s.remoteStream) return;
    const sink = document.getElementById('remoteAudioSink'); if (sink && sink.srcObject){ sink.pause(); sink.srcObject = null; }
    const lv = document.getElementById('callLocal'); if (lv && !lv.muted) lv.muted = true;
  }catch(e){} }, 2000);
})();

/* ---------- 2. Chime-in modes for Eddies ---------- */
const DL_CHIME = { mention:'Only when mentioned', sometimes:'Joins in sometimes', revive:'Revives a quiet chat' };
const DL_CHIME_SHORT = { mention:'Replies when mentioned', sometimes:'Joins in sometimes', revive:'Revives quiet chats' };
const DlChime = { quietMs: 10 * 60000, maxQuietMs: 6 * 3600000, cool: 90000, askCool: 15000 };
function dlChimeOf(chat, e){ const m = chat && chat.eddyChime && chat.eddyChime[e.id]; if (DL_CHIME[m]) return m; return chat && chat.eddyMode === 'natural' ? 'sometimes' : 'mention'; }
edOnMessage = function(chat, info){
  if (!chat.eddies || !chat.eddies.length || info.fromEddy) return;
  const text = String(info.text || ''); if (!text.trim()) return;
  const now = Date.now(); chat._chimeAt = chat._chimeAt || {};
  let someoneMentioned = false;
  chat.eddies.forEach(id => {
    const e = edById(id); if (!e) return;
    const mentioned = edMentionRe(e).test(text) || new RegExp('^\\s*' + escRe(e.name) + '[,:]', 'i').test(text);
    if (mentioned){ someoneMentioned = true; chat._chimeAt[e.id] = now; edEnqueue(chat, e, { text }); }
  });
  if (someoneMentioned) return;
  const asks = /\?\s*$/.test(text) || /\b(anyone|suggest|recommend|ideas?|thoughts|what should|help)\b/i.test(text);
  for (const id of chat.eddies){
    const e = edById(id); if (!e || dlChimeOf(chat, e) !== 'sometimes') continue;
    const last = chat._chimeAt[e.id] || 0;
    const ok = asks ? now - last > DlChime.askCool : (text.length > 25 && now - last > DlChime.cool && Math.random() < 0.2);
    if (ok){ chat._chimeAt[e.id] = now; edEnqueue(chat, e, { text }); return; }
  }
};
function dlReviveTick(){
  try{
    if (!navigator.onLine) return;
    const now = Date.now();
    state.chats.forEach(chat => {
      if (chat.type !== 'group' && chat.type !== 'direct') return;
      if (!chat.eddies || !chat.eddies.length || Runs.has(chat.id)) return;
      const e = chat.eddies.map(edById).filter(Boolean).find(x => dlChimeOf(chat, x) === 'revive'); if (!e) return;
      const last = [...chat.messages].reverse().find(m => m.kind === 'text' && !m.deleted); if (!last || !last.ts) return;
      if (last.eddyId || last.eddy) return;
      const quiet = now - last.ts; if (quiet < DlChime.quietMs || quiet > DlChime.maxQuietMs) return;
      if (chat._reviveFor === last.ts) return;
      chat._reviveFor = last.ts;
      edEnqueue(chat, e, { text:String(last.text || '').slice(0, 400), extraSystem:'This chat has gone quiet for a while. Post ONE short, friendly message that restarts the conversation using something from the recent messages. Do not greet again and do not mention that it was quiet.' });
    });
  }catch(err){}
}
setInterval(dlReviveTick, 60000);

(function(){
  const _bar = edRenderBar;
  edRenderBar = function(chat){
    const r = _bar.apply(this, arguments);
    try{
      const bar = document.getElementById('eddyBar'); if (!bar || bar.style.display === 'none') return r;
      const modes = new Set((chat.eddies || []).map(id => edById(id)).filter(Boolean).map(e => dlChimeOf(chat, e)));
      const last = bar.lastElementChild; if (last && /Chimes in naturally|Replies when mentioned|Joins in sometimes|Revives quiet|Custom/.test(last.textContent)){
        last.textContent = modes.size > 1 ? 'Custom styles' : DL_CHIME_SHORT[Array.from(modes)[0] || 'mention'];
      }
    }catch(e){}
    return r;
  };
  const _att = edOpenAttach;
  edOpenAttach = function(chat){
    const r = _att.apply(this, arguments);
    try{
      const modal = document.querySelector('#modalRoot .modal'); if (!modal || !EDS.list.length) return r;
      const old = modal.querySelector('.mode-row'); const note = modal.querySelector('.step-note'); const lab = old && old.previousElementSibling;
      const box = document.createElement('div'); box.id = 'dlChimeBox';
      box.innerHTML = '<div class="field-label">How should each Eddy join in?</div>' + EDS.list.map(e => `<div class="dl-chime-row" data-e="${esc(e.id)}"><span class="nm">${esc(e.name)}</span><select class="dl-chime-sel" aria-label="${esc(e.name)} chime-in style">${Object.keys(DL_CHIME).map(k => `<option value="${k}" ${dlChimeOf(chat, e) === k ? 'selected' : ''}>${DL_CHIME[k]}</option>`).join('')}</select></div>`).join('') +
        '<div class="step-note">Mention an Eddy with @name any time. “Joins in sometimes” answers questions and now and then adds a thought. “Revives a quiet chat” posts one friendly message after about 10 quiet minutes, while Driftline is open on your phone.</div>';
      if (old){ old.style.display = 'none'; if (lab) lab.style.display = 'none'; if (note) note.style.display = 'none'; old.parentNode.insertBefore(box, old); }
      else modal.querySelector('.modal-actions').before(box);
      const sync = () => box.querySelectorAll('.dl-chime-row').forEach(row => { const cb = modal.querySelector('input[data-e="' + row.dataset.e + '"]'); row.style.display = (!cb || cb.checked) ? '' : 'none'; });
      modal.querySelectorAll('input[data-e]').forEach(i => i.addEventListener('change', sync)); sync();
      const done = modal.querySelector('#edSaveAttach'); if (done){ const o = done.onclick; done.onclick = function(ev){
        const picks = {}; box.querySelectorAll('.dl-chime-row').forEach(row => { picks[row.dataset.e] = row.querySelector('select').value; });
        const r2 = o.call(this, ev);
        chat.eddyChime = picks; chat.eddyMode = Object.keys(picks).some(k => picks[k] === 'sometimes') ? 'natural' : 'mention';
        try{ edRenderBar(chat); }catch(e){}
        return r2; }; }
    }catch(e){}
    return r;
  };
})();

/* ---------- 3. Stop and Retry on a slow Eddy reply ---------- */
function dlWait61(ms){ return new Promise(r => setTimeout(r, ms)); }
async function dlRetryRun(chat, run){
  const eddy = edById(run.eddyId); if (!eddy) return;
  const partial = chat.messages.filter(m => m.streaming).map(m => m.id);
  edStop(chat);
  for (let i = 0; i < 40 && Runs.has(chat.id); i++) await dlWait61(100);
  chat.messages = chat.messages.filter(m => partial.indexOf(m.id) < 0);
  try{ if (state.activeChatId === chat.id) renderMessages(); }catch(e){}
  edEnqueue(chat, eddy, { extraSystem:'Your last attempt was slow. Answer directly and keep it short.' });
}
setInterval(() => {
  try{
    if (document.hidden) return;
    const chat = state.chats.get(state.activeChatId); let pill = document.getElementById('dlSlow');
    const run = chat && state.view === 'chat' ? Runs.get(chat.id) : null;
    if (!run){ if (pill) pill.remove(); return; }
    if (pill && pill.dataset.chat !== chat.id){ pill.remove(); pill = null; }
    const now = Date.now(); const sm = chat.messages.find(m => m.streaming); const len = sm ? String(sm.text || '').length : 0;
    if (run._n !== len || !run._t){ run._n = len; run._t = now; if (pill) pill.remove(); return; }
    if (now - run._t < 10000) return;
    if (pill) return;
    const wrap = document.querySelector('.msgs-wrap'); if (!wrap) return;
    const eddy = edById(run.eddyId);
    pill = document.createElement('div'); pill.id = 'dlSlow'; pill.dataset.chat = chat.id; pill.setAttribute('role', 'status');
    pill.innerHTML = `<span class="dl-dot"></span><span class="tx">${esc(eddy ? eddy.name : 'The Eddy')} is taking a while</span><button type="button" id="dlSlowStop">Stop</button><button type="button" id="dlSlowRetry" class="pri">Retry</button>`;
    wrap.appendChild(pill);
    let busy = false;
    pill.querySelector('#dlSlowStop').onclick = () => { if (busy) return; busy = true; edStop(chat); pill.remove(); toast('Stopped'); };
    pill.querySelector('#dlSlowRetry').onclick = () => { if (busy) return; busy = true; pill.remove(); dlRetryRun(chat, run); };
  }catch(e){}
}, 1000);

/* ---------- 4. Teach this to my Eddy, and Side chat from a message ---------- */
function dlPickEddy(title, fn, chat){
  if (!EDS.list.length){ toast('Make an Eddy first, then you can use this'); return; }
  if (chat && chat.type === 'eddy'){ const e = edById(chat.eddyId); if (e) return fn(e); }
  const here = chat && chat.eddies ? chat.eddies.map(edById).filter(Boolean) : [];
  const list = here.length ? here : EDS.list;
  if (list.length === 1) return fn(list[0]);
  openSheet(title, list.map(e => ({ label:e.name, sub:e.tagline || 'Eddy', fn: () => fn(e) })));
}
function dlTeach(chat, m){
  const body = String(m.text || '').replace(/\s+/g, ' ').trim(); if (!body) return toast('There is nothing to teach in this message');
  dlPickEddy('Teach this to which Eddy?', (e) => {
    const line = ((m.mine || !m.senderName) ? '' : m.senderName + ' said: ') + body;
    const note = line.slice(0, 160);
    e.memory = (e.memory || []).filter(x => x !== note).concat(note).slice(-30); e.updated = Date.now(); edSave();
    toast(e.name + ' will remember this');
  }, chat);
}
function dlSideChat(chat, m){
  dlPickEddy('Open a side chat with…', (e) => {
    const idx = chat.messages.indexOf(m); const upto = idx < 0 ? chat.messages.length : idx + 1;
    const recent = chat.messages.slice(Math.max(0, upto - 12), upto).filter(x => x.kind === 'text' && x.text && !x.deleted);
    if (!recent.length) return toast('There is nothing to copy from here');
    const lines = recent.map(x => (x.mine ? 'Me' : (x.senderName || chat.name || 'Them')) + ': ' + String(x.text).slice(0, 400)).join('\n');
    const id = 'e-' + e.id + '-s' + uid().replace(/-/g, '').slice(0, 6);
    const side = { id, type:'eddy', eddyId:e.id, name:e.name + ' (side chat)', messages:[], lastActivity:Date.now(), unread:0, side:true };
    side.messages.push({ id:uid(), kind:'system', text:'Side chat. Private to you: nothing here is sent to ' + (chat.name || 'the other chat') + '.', ts:Date.now() });
    side.messages.push({ id:uid(), kind:'text', text:'From ' + (chat.name || 'a chat') + ':\n' + lines, ts:Date.now(), mine:true });
    state.chats.set(id, side); setActiveChat(id); renderChatList();
    edEnqueue(side, e, { text:lines, extraSystem:'The user copied recent messages from another chat into this private side chat. In two or three short sentences say what stands out, then ask what they would like help with. Do not repeat the messages back.' });
  }, chat);
}
(function(){
  const _rm = renderMessages;
  renderMessages = function(){
    const r = _rm.apply(this, arguments);
    try{
      const chat = state.chats.get(state.activeChatId); if (!chat || chat.type === 'bot' || !EDS.list.length) return r;
      document.querySelectorAll('.msg-actions').forEach(a => { if (a.dataset.v61) return; a.dataset.v61 = '1'; const cp = a.querySelector('.copy-msg'); if (!cp) return; const i = cp.dataset.i;
        const t = document.createElement('button'); t.type = 'button'; t.className = 'copy-btn teach-btn'; t.dataset.i = i; t.title = 'Teach this to my Eddy'; t.textContent = 'Teach'; cp.before(t);
        const s = document.createElement('button'); s.type = 'button'; s.className = 'copy-btn side-btn'; s.dataset.i = i; s.title = 'Side chat with an Eddy'; s.textContent = 'Side chat'; cp.before(s); });
    }catch(e){}
    return r;
  };
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('.teach-btn, .side-btn'); if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    const chat = state.chats.get(state.activeChatId); const m = chat && chat.messages[+b.dataset.i]; if (!m) return;
    if (b.classList.contains('teach-btn')) dlTeach(chat, m); else dlSideChat(chat, m);
  }, true);
})();

/* ---------- 5. Starter rooms ---------- */
function dlOwnEddy(def){
  let e = EDS.list.find(x => slug(x.name) === slug(def.name)); if (e) return e;
  const s = def.starter && STARTERS.find(x => x.key === def.starter);
  e = s ? starterToEddy(s) : Object.assign(blankEddy(), def.make);
  EDS.list.push(e); edSave(); return e;
}
const DL_ROOMS = [
  { key:'study', name:'Study group', blurb:'Sage quizzes and explains, Mochi keeps spirits up when it goes quiet.', cast:[{ name:'Sage', starter:'sage', mode:'sometimes' }, { name:'Mochi', starter:'mochi', mode:'revive' }], hello:'Welcome to the study group. Drop a topic and Sage will help the whole room learn it.' },
  { key:'movie', name:'Movie night planner', blurb:'Reel suggests films everyone can agree on, Vega livens up the wait with trivia.', cast:[
    { name:'Reel', mode:'sometimes', make:{ name:'Reel', handle:'reel', tagline:'Movie night planner that settles the vote', pal:1, shape:1, traits:['Fun','Decisive','Fair'], greeting:'I am Reel. Tell me what everyone is in the mood for and I will pick a film that works for the room.', starters:['Pick a movie for tonight','We want something funny','Something scary but not too scary'],
      persona:'You are Reel, a movie night planner for a group. You ask each person for one mood or genre, then suggest two or three films that fit the whole room, with a one-line reason each and the kind of audience it suits. You keep it short, friendly and decisive, and you finish with one clear pick plus a quick poll question. Only recommend films that really exist.' } },
    { name:'Vega', starter:'vega', mode:'revive' }], hello:'Movie night is on. Tell Reel what you feel like watching.' },
  { key:'trip', name:'Trip planning', blurb:'Trip organises plans and decisions, Mochi checks everyone is comfortable.', cast:[{ name:'Trip', starter:'trip', mode:'sometimes' }, { name:'Mochi', starter:'mochi', mode:'revive' }], hello:'Trip planning is open. Share where and when, and Trip will help the group decide.' },
  { key:'story', name:'Story circle', blurb:'Quill shapes the writing, Vega throws in twists and riddles.', cast:[{ name:'Quill', starter:'quill', mode:'sometimes' }, { name:'Vega', starter:'vega', mode:'revive' }], hello:'Story circle is open. Someone write the first line.' },
];
function dlStartRoom(room){
  const ed = room.cast.map(c => ({ e:dlOwnEddy(c), mode:c.mode }));
  const gid = 'g' + uid().replace(/-/g, '').slice(0, 12);
  const chat = { id:gid, type:'group', name:room.name, nameCustom:true, avatarUrl:'', avatarCustom:false, isHost:true, hostPeerId:myPeerId(), memberIds:new Set(), messages:[{ kind:'system', text:room.hello + ' Share the link to bring people in.', ts:Date.now() }], lastActivity:Date.now() };
  chat.eddies = ed.map(x => x.e.id); chat.eddyChime = {}; ed.forEach(x => { chat.eddyChime[x.e.id] = x.mode; }); chat.eddyMode = 'natural';
  state.chats.set(gid, chat); Mesh.saveGroups(); closeModal(); setActiveChat(gid);
  try{ edRenderBar(chat); dlShareEddies(chat); }catch(e){}
  ed.forEach(x => { try{ edIntro(chat, x.e); }catch(e){} });
  openInviteToGroupModal(gid);
}
(function(){
  const _ng = openNewGroupModal;
  openNewGroupModal = function(){
    const r = _ng.apply(this, arguments);
    let tries = 0; const t = setInterval(() => {
      try{
        const btn = document.getElementById('createGroupBtn'); const modal = btn && btn.closest('.modal');
        if (!modal && ++tries < 12) return; clearInterval(t); if (!modal || modal.querySelector('#dlRooms')) return;
        const box = document.createElement('div'); box.id = 'dlRooms';
        box.innerHTML = '<div class="field-label" style="margin-top:14px">Or start from a ready-made room</div>' + DL_ROOMS.map(o => `<button type="button" class="dl-room" data-k="${o.key}"><b>${esc(o.name)}</b><span>${esc(o.blurb)}</span><i>${o.cast.map(c => esc(c.name)).join(' · ')}</i></button>`).join('');
        modal.querySelector('.modal-actions').after(box);
        box.querySelectorAll('.dl-room').forEach(b => b.onclick = () => { const room = DL_ROOMS.find(x => x.key === b.dataset.k); if (room) dlStartRoom(room); });
      }catch(e){ clearInterval(t); }
    }, 80);
    return r;
  };
})();

/* ---------- 6. Layout polish (add-only styling, follows the chosen accent) ---------- */
(function(){
  const css = `
.chat-header{ position:relative; z-index:2; background:color-mix(in srgb, var(--surface) 92%, transparent); -webkit-backdrop-filter:saturate(1.4) blur(10px); backdrop-filter:saturate(1.4) blur(10px); box-shadow:0 1px 0 var(--border), 0 6px 14px -12px rgba(0,0,0,.35); }
.sidebar{ box-shadow:1px 0 0 var(--border); }
.chat-row{ margin:2px 8px; border-radius:14px; transition:background .15s, transform .15s, box-shadow .15s; position:relative; }
.chat-row:active{ transform:scale(.985); }
.chat-row.active{ box-shadow:inset 3px 0 0 var(--accent); }
.bubble{ box-shadow:0 1px 2px rgba(0,0,0,.06); transition:transform .12s; }
.msg-row.mine .bubble{ background:linear-gradient(180deg, color-mix(in srgb, var(--accent) 92%, #fff), var(--accent)); box-shadow:0 4px 12px -6px color-mix(in srgb, var(--accent) 70%, transparent); }
.msg-row{ animation:dl61in .22s ease-out both; }
@keyframes dl61in{ from{ opacity:0; transform:translateY(6px); } to{ opacity:1; transform:none; } }
@media not all{ .msg-row{ animation:none; } }
.composer-inner{ border-radius:26px; transition:border-color .15s, box-shadow .15s; box-shadow:0 8px 22px -14px rgba(0,0,0,.35); }
.composer-inner:focus-within{ border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent), 0 8px 22px -14px rgba(0,0,0,.35); }
#btnSend:not(:disabled){ box-shadow:0 6px 14px -6px color-mix(in srgb, var(--accent) 80%, transparent); }
.modal{ border-radius:24px; box-shadow:0 24px 60px -20px rgba(0,0,0,.45); }
.overlay{ -webkit-backdrop-filter:blur(3px); backdrop-filter:blur(3px); }
.sheet{ box-shadow:0 -12px 40px -16px rgba(0,0,0,.4); }
.sheet-scrim{ -webkit-backdrop-filter:blur(2px); backdrop-filter:blur(2px); }
:focus-visible{ outline:2px solid var(--accent); outline-offset:2px; border-radius:8px; }
*{ scrollbar-width:thin; scrollbar-color:var(--surface-3) transparent; }
.eddy-bar{ box-shadow:0 -1px 0 var(--border); }
.msg-actions .copy-btn{ transition:background .15s, color .15s; }
.msg-actions .copy-btn:hover{ background:var(--accent-soft); color:var(--accent); }

.composer textarea::placeholder{ white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.composer textarea{ min-width:0; }
@media (max-width:700px){
  .save-bar{ flex-wrap:nowrap; gap:8px; padding:8px 10px; border-radius:16px; }
  .save-bar .grow{ min-width:0; font-size:11.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .save-bar .btn{ flex:none; white-space:nowrap; padding:8px 12px; }
  .set-tabs, .tabs{ -webkit-mask-image:linear-gradient(90deg,#000 88%,transparent); mask-image:linear-gradient(90deg,#000 88%,transparent); }
}
#dlSlow{ position:absolute; left:50%; transform:translateX(-50%); bottom:10px; z-index:5; width:max-content; max-width:calc(100% - 24px); animation:dlSlowIn .2s ease both; display:flex; align-items:center; gap:8px; margin:0; padding:8px 10px 8px 14px; border-radius:16px; background:var(--surface); border:1px solid var(--border); box-shadow:var(--shadow-soft); font-size:calc(13px * var(--fs,1)); font-weight:700; color:var(--ink); animation:dl61in .2s ease-out both; }
@keyframes dlSlowIn{ from{ opacity:0; transform:translate(-50%,6px); } to{ opacity:1; transform:translate(-50%,0); } }
#dlSlow .tx{ flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#dlSlow .dl-dot{ flex:none; width:9px; height:9px; border-radius:50%; background:var(--accent); animation:dl61pulse 1.2s ease-in-out infinite; }
@keyframes dl61pulse{ 50%{ opacity:.3; transform:scale(.8); } }
#dlSlow button{ flex:none; border:1px solid var(--border); background:var(--surface-2); color:var(--ink); border-radius:12px; padding:7px 13px; font-weight:800; font-size:inherit; }
#dlSlow button.pri{ background:var(--accent); border-color:var(--accent); color:var(--accent-ink, #fff); }

.dl-chime-row{ display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--border); }
.dl-chime-row .nm{ flex:1; min-width:0; font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dl-chime-sel{ flex:none; max-width:58%; border:1px solid var(--border); background:var(--surface-2); color:var(--ink); border-radius:12px; padding:8px 10px; font:inherit; font-weight:700; font-size:calc(13px * var(--fs,1)); }

#dlRooms{ display:flex; flex-direction:column; gap:8px; padding-top:4px; }
.dl-room{ text-align:left; display:flex; flex-direction:column; gap:3px; border:1px solid var(--border); background:var(--surface-2); color:var(--ink); border-radius:16px; padding:12px 14px; transition:border-color .15s, background .15s, transform .15s; }
.dl-room:hover{ border-color:var(--accent); background:var(--accent-soft); }
.dl-room:active{ transform:scale(.99); }
.dl-room b{ font-size:calc(14px * var(--fs,1)); }
.dl-room span{ font-size:calc(12.5px * var(--fs,1)); color:var(--ink-soft); line-height:1.35; }
.dl-room i{ font-style:normal; font-size:calc(11.5px * var(--fs,1)); font-weight:800; color:var(--accent); }
@media (max-width:700px){ #dlSlow{ margin:0; } .chat-header{ height:60px; padding:0 12px 0 64px; gap:10px; } }
`;
  const st = document.createElement('style'); st.id = 'dl61css'; st.textContent = css; document.head.appendChild(st);
})();

/* ---------- 7. Friendly help text ---------- */
(function(){
  try{
    const F = FAQ_ITEMS;
    const add = (q, a) => { if (!F.some(x => x.q === q)) F.push({ q, a }); };
    add('How do my Eddies join a chat?', 'Open a chat, tap the Eddies bar and pick each Eddy’s style. <b>Only when mentioned</b> means it speaks when you write @name. <b>Joins in sometimes</b> means it answers questions and now and then adds a thought. <b>Revives a quiet chat</b> means it posts one friendly message after about ten quiet minutes, while Driftline is open on your phone.');
    add('What if an Eddy is slow?', 'If a reply gets stuck, a small bar appears above the message box. Tap <b>Stop</b> to cancel it, or <b>Retry</b> to ask again.');
    add('What are Teach and Side chat?', 'Press any message and tap <b>Teach</b> to make your Eddy remember it. Tap <b>Side chat</b> to copy the last few messages into a private chat with an Eddy, so you can think it through without the others seeing. Nothing from a side chat is sent back to the original chat.');
    add('What are ready-made rooms?', 'When you make a new group you can pick a room such as a study group or movie night. Driftline sets up the group with a small cast of Eddies for you, and you share the link to bring your friends in.');
    add('I hear an echo on calls', 'Echo usually comes from the loudspeaker being picked up by the microphone. Lower the volume a little, hold the phone a bit away from the speaker, or use earphones. Driftline already switches on echo and noise reduction for every call.');
  }catch(e){}
})();

window.__dl = window.__dl || {};
Object.assign(window.__dl, { dlChimeOf, dlReviveTick, DlChime, dlTeach, dlSideChat, dlStartRoom, DL_ROOMS, dlRetryRun, dlTuneMic });
Object.assign(window.__dl, { EDS, Runs, edById, uid, setActiveChat, renderMessages, edSend, edOpenAttach, openNewGroupModal, edOnMessage: (c, i) => edOnMessage(c, i), setLLM: (f) => { edLLM = f; } });

/* ---------- What's new: always current ---------- */
dlWhatsNew = function(){
  closeModal();
  const items = [
    ['Eddies chime in your way', 'Choose for each Eddy: only when mentioned, joins in sometimes, or revives a quiet chat.'],
    ['Starter rooms', 'Make a new group from a ready-made room, such as a study group or movie night, with Eddies already inside.'],
    ['Stop and Retry', 'If an Eddy is slow, a bar appears so you can stop it or try again.'],
    ['Teach and Side chat', 'Press any message to teach your Eddy, or copy recent messages into a private chat with an Eddy.'],
    ['Voice notes and files', 'They now reach people even when they are not online right then, in chats and in groups.'],
    ['Reactions, Listen and Translate', 'React with any emoji, hear a message read aloud, or translate it. Catch me up summarises what you missed.'],
    ['Steadier calls and alerts', 'Calls connect more reliably, notifications are quicker, and echo is reduced.'],
    ['A fresher look', 'Cleaner header, chat list, message box and popups. Every screen now follows your accent colour, and the back arrow no longer covers the picture.']
  ];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div style="margin-top:12px;text-align:right"><button class="btn primary" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal;
};

/* ---------- Colour harmony: every colour follows the chosen accent (nothing removed) ---------- */
(function(){
  const css = `
html[data-theme]{
  --shadow-soft:0 10px 28px -14px rgba(8,16,32,.28);
  --shadow-pop:0 22px 50px -18px rgba(8,16,32,.45);
  --sky:var(--accent-soft); --sky-deep:var(--accent); --sky-ink:var(--accent-3);
  --mint:var(--accent-soft); --mint-deep:color-mix(in srgb, var(--accent) 60%, var(--surface));
  --peach:var(--surface-2); --cream:var(--bg); --paper:var(--surface); --line:var(--border);
  --link:var(--accent);
  --ok:color-mix(in srgb, #1FA971 70%, var(--accent)); --warn:color-mix(in srgb, #E39A1B 80%, var(--accent)); --danger:color-mix(in srgb, #E0523F 85%, var(--accent));
}
html[data-theme="dark"]{ --sky-ink:var(--accent-2); }
.pip-chip{ background:var(--accent-soft); border:1.5px solid color-mix(in srgb, var(--accent) 55%, transparent); color:var(--ink); }
.pip-chip:hover{ background:color-mix(in srgb, var(--accent) 22%, var(--surface)); }
.save-bar{ box-shadow:0 -8px 24px -14px rgba(8,16,32,.35), var(--shadow-soft) !important; }
::selection{ background:color-mix(in srgb, var(--accent) 30%, transparent); }
a{ color:var(--accent); }
.bubble a{ color:inherit; text-decoration-color:currentColor; }
.msg-row.theirs .bubble{ border:1px solid color-mix(in srgb, var(--accent) 8%, var(--border)); }
.chat-row .unread, .badge, .unread-badge{ background:var(--accent); color:var(--accent-ink,#fff); }
`;
  const st = document.createElement('style'); st.id = 'dl61b'; st.textContent = css; document.head.appendChild(st);
})();

/* ===== v6.2: tiny QR code encoder (byte mode, error level L, versions 1 to 10) ===== */
const DlQR = (function(){
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256); let x = 1;
  for (let i = 0; i < 255; i++){ EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  function gen(d){ let g = [1]; for (let i = 0; i < d; i++){ const n = new Array(g.length + 1).fill(0); for (let j = 0; j < g.length; j++){ n[j] ^= g[j]; n[j + 1] ^= mul(g[j], EXP[i]); } g = n; } return g; }
  function ecc(data, d){ const g = gen(d), r = new Array(d).fill(0); for (const b of data){ const f = b ^ r[0]; r.shift(); r.push(0); if (f) for (let i = 0; i < d; i++) r[i] ^= mul(g[i + 1], f); } return r; }
  const V = [null, { e:7, b:[[1, 19]] }, { e:10, b:[[1, 34]] }, { e:15, b:[[1, 55]] }, { e:20, b:[[1, 80]] }, { e:26, b:[[1, 108]] }, { e:18, b:[[2, 68]] }, { e:20, b:[[2, 78]] }, { e:24, b:[[2, 97]] }, { e:30, b:[[2, 116]] }, { e:18, b:[[2, 68], [2, 69]] }];
  const AL = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const cap = (v) => V[v].b.reduce((s, q) => s + q[0] * q[1], 0);
  const bit = (n, i) => (n >>> i) & 1;
  function make(text){
    const bytes = Array.from(new TextEncoder().encode(String(text)));
    let v = 1; while (v <= 10){ const need = 4 + (v < 10 ? 8 : 16) + bytes.length * 8; if (need <= cap(v) * 8) break; v++; }
    if (v > 10) return null;
    const bits = []; const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
    const total = cap(v) * 8; put(0, Math.min(4, total - bits.length)); while (bits.length % 8) bits.push(0);
    const cw = []; for (let i = 0; i < bits.length; i += 8){ let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; cw.push(b); }
    for (let p = 0; cw.length < cap(v); p ^= 1) cw.push(p ? 0x11 : 0xEC);
    const blocks = []; let o = 0; V[v].b.forEach(q => { for (let i = 0; i < q[0]; i++){ const d = cw.slice(o, o + q[1]); o += q[1]; blocks.push({ d, e:ecc(d, V[v].e) }); } });
    const out = []; const maxD = Math.max(...blocks.map(b => b.d.length));
    for (let i = 0; i < maxD; i++) blocks.forEach(b => { if (i < b.d.length) out.push(b.d[i]); });
    for (let i = 0; i < V[v].e; i++) blocks.forEach(b => out.push(b.e[i]));
    const n = 17 + 4 * v; const M = [], F = []; for (let i = 0; i < n; i++){ M.push(new Array(n).fill(false)); F.push(new Array(n).fill(false)); }
    const set = (cx, cy, val) => { if (cx < 0 || cy < 0 || cx >= n || cy >= n) return; M[cy][cx] = !!val; F[cy][cx] = true; };
    for (let i = 0; i < n; i++){ set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++){ const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); } };
    finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
    const al = AL[v]; for (let i = 0; i < al.length; i++) for (let j = 0; j < al.length; j++){ if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) continue; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
    const fmt = (mask) => { const d = (1 << 3) | mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); const b = ((d << 10) | r) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(b, i)); set(8, 7, bit(b, 6)); set(8, 8, bit(b, 7)); set(7, 8, bit(b, 8)); for (let i = 9; i < 15; i++) set(14 - i, 8, bit(b, i));
      for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(b, i)); for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(b, i)); set(8, n - 8, true); };
    fmt(0);
    if (v >= 7){ let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25); const b = (v << 12) | r; for (let i = 0; i < 18; i++){ const a = n - 11 + i % 3, c = Math.floor(i / 3); set(a, c, bit(b, i)); set(c, a, bit(b, i)); } }
    let k = 0; for (let right = n - 1; right >= 1; right -= 2){ if (right === 6) right = 5; for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++){ const cx = right - j, up = ((right + 1) & 2) === 0, cy = up ? n - 1 - vert : vert; if (!F[cy][cx] && k < out.length * 8){ M[cy][cx] = !!bit(out[k >>> 3], 7 - (k & 7)); k++; } } }
    const masks = [(a, b) => (a + b) % 2 === 0, (a, b) => b % 2 === 0, (a, b) => a % 3 === 0, (a, b) => (a + b) % 3 === 0, (a, b) => (Math.floor(b / 2) + Math.floor(a / 3)) % 2 === 0, (a, b) => a * b % 2 + a * b % 3 === 0, (a, b) => (a * b % 2 + a * b % 3) % 2 === 0, (a, b) => ((a + b) % 2 + a * b % 3) % 2 === 0];
    const pen = (G) => { let p = 0; for (let y = 0; y < n; y++){ let run = 1; for (let c = 1; c < n; c++){ if (G[y][c] === G[y][c - 1]) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; } }
      for (let c = 0; c < n; c++){ let run = 1; for (let y = 1; y < n; y++){ if (G[y][c] === G[y - 1][c]) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; } }
      for (let y = 0; y < n - 1; y++) for (let c = 0; c < n - 1; c++) if (G[y][c] === G[y][c + 1] && G[y][c] === G[y + 1][c] && G[y][c] === G[y + 1][c + 1]) p += 3; return p; };
    let best = null, bm = 0, bp = 1e9;
    for (let m = 0; m < 8; m++){ const G = M.map((row, y) => row.map((val, cx) => F[y][cx] ? val : (masks[m](cx, y) ? !val : val))); const p = pen(G); if (p < bp){ bp = p; best = G; bm = m; } }
    const save = M.map(r => r.slice()); for (let y = 0; y < n; y++) for (let cx = 0; cx < n; cx++) M[y][cx] = best[y][cx]; fmt(bm); const res = M.map(r => r.slice()); void save;
    return { n, m:res };
  }
  function svg(text, px){ const q = make(text); if (!q) return ''; const s = q.n + 8; let d = ''; for (let y = 0; y < q.n; y++) for (let cx = 0; cx < q.n; cx++) if (q.m[y][cx]) d += 'M' + (cx + 4) + ' ' + (y + 4) + 'h1v1h-1z';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${px || 240}" height="${px || 240}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`; }
  return { make, svg };
})();

/* ===== v6.2: reliability, backup, QR, pins, search, walkthrough, accessibility ===== */

/* ---------- 1. Safer text rendering and page basics ---------- */
(function(){
  const _f = fmtRich;
  fmtRich = function(raw){ return _f(String(raw == null ? '' : raw).replace(/[\u0000\u0001]/g, '')); };
  try{
    const vp = document.querySelector('meta[name="viewport"]'); if (vp) vp.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content');
    const add = (k, v, prop) => { if (document.querySelector('meta[' + (prop ? 'property' : 'name') + '="' + k + '"]')) return; const m = document.createElement('meta'); m.setAttribute(prop ? 'property' : 'name', k); m.content = v; document.head.appendChild(m); };
    add('description', 'Driftline: private chat, calls, voice notes and AI characters called Eddies, in one app that lives on your phone.');
    add('og:title', 'Driftline', true); add('og:description', 'Private chat, calls and AI characters in one app.', true); add('og:type', 'website', true);
  }catch(e){}
})();

/* ---------- 2. Chat history: save when a reply finishes, when you leave, and tell you if it fails ---------- */
History.signature = function(){
  let s = ''; state.chats.forEach(c => { const l = c.messages[c.messages.length - 1];
    s += c.id + ':' + c.messages.length + ':' + (l ? ((l.id || l.ts || '') + (l.state || '') + (l.fb || '') + (l.streaming ? 's' : '') + (l.text ? String(l.text).length : 0) + (l.react ? JSON.stringify(l.react).length : '') + (l.edited ? 'e' : '')) : '') + ';'; });
  return s;
};
History.save = async function(){
  if (!this.ready || !Settings.keepHistory) return;
  const out = {};
  state.chats.forEach(c => {
    const msgs = c.messages.filter(m => m && !m.streaming && m.kind !== 'err').slice(-400).map(m => { const x = Object.assign({}, m); delete x.pending; if (x.dataUrl && x.dataUrl.length > 4000000){ delete x.dataUrl; x.expired = true; } return x; });
    out[c.id] = { id:c.id, type:c.type, eddyId:c.eddyId, lastActivity:c.lastActivity || 0, unread:c.unread || 0, messages:msgs };
  });
  const ok = await Store.set('chats', out);
  if (!ok && !this._warned){ this._warned = true; toast('Driftline could not save your chat history on this device. Your storage may be full or blocked.'); }
  if (ok) this._warned = false;
};
setInterval(() => { try{ History.tick(); }catch(e){} }, 1500);
window.addEventListener('pagehide', () => { try{ History.save(); }catch(e){} });

/* ---------- 3. Calls log: real direction and missed calls ---------- */
(function(){
  const _inc = Call.incoming;
  Call.incoming = function(){ const r = _inc.apply(this, arguments); try{ if (this.s && this.s.phase === 'ringing') this.s.dir = 'in'; }catch(e){} return r; };
  const _acc = Call.accept;
  Call.accept = function(){ try{ if (this.s) this.s.dir = 'in'; }catch(e){} return _acc.apply(this, arguments); };
  const _close = Call.close;
  Call.close = function(){
    try{ const s = this.s; if (s && s.phase === 'ringing' && !s._logged){ s._logged = true; dlCallLog(Object.assign({}, s, { dir:'in', linkedAt:0 })); } }catch(e){}
    return _close.apply(this, arguments);
  };
})();

/* ---------- 4. Backup and restore: encrypted option, merge / replace / copy, chats included ---------- */
function dlPass(title, desc, confirmIt){
  return new Promise(res => {
    dlModal(`<h3>${esc(title)}</h3><p class="desc">${esc(desc)}</p><label class="fld"><span class="lb">Passphrase</span><input class="inp" id="bkP" type="password" autocomplete="${confirmIt ? 'new-password' : 'current-password'}" placeholder="At least 6 characters"></label>${confirmIt ? '<label class="fld"><span class="lb">Type it again</span><input class="inp" id="bkP2" type="password" autocomplete="new-password"></label>' : ''}<div class="acct-msg" id="bkM"></div><div class="modal-actions"><button class="btn" id="bkGo" type="button">Continue</button></div>`);
    let done = false; const fin = (v) => { if (done) return; done = true; res(v); };
    $('#bkGo').onclick = () => { const p = $('#bkP').value; if (p.length < 6){ $('#bkM').textContent = 'Use at least 6 characters.'; return; } if (confirmIt && p !== $('#bkP2').value){ $('#bkM').textContent = 'The two passphrases are different.'; return; } closeModal(); fin(p); };
    $('#mClose').addEventListener('click', () => fin(null)); $('#ov').addEventListener('mousedown', (e) => { if (e.target.id === 'ov') fin(null); });
    setTimeout(() => { try{ $('#bkP').focus(); }catch(e){} }, 60);
  });
}
async function dlBkKey(pass, salt){ const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']); return crypto.subtle.deriveKey({ name:'PBKDF2', salt, iterations:250000, hash:'SHA-256' }, k, { name:'AES-GCM', length:256 }, false, ['encrypt', 'decrypt']); }
async function dlBkSeal(pass, obj){ const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, await dlBkKey(pass, salt), new TextEncoder().encode(JSON.stringify(obj))); return JSON.stringify({ app:'driftline-backup', v:2, enc:1, s:toB64(salt), i:toB64(iv), d:toB64(ct) }); }
async function dlBkOpen(pass, o){ const pt = await crypto.subtle.decrypt({ name:'AES-GCM', iv:base64ToBytes(o.i) }, await dlBkKey(pass, base64ToBytes(o.s)), base64ToBytes(o.d)); return JSON.parse(new TextDecoder().decode(pt)); }
function dlBackupData(){
  const chats = {};
  state.chats.forEach(c => { chats[c.id] = { id:c.id, type:c.type, eddyId:c.eddyId, name:c.name, lastActivity:c.lastActivity || 0,
    messages:c.messages.filter(m => m && !m.streaming && m.kind !== 'err').slice(-400).map(m => { const x = Object.assign({}, m); delete x.pending; if (x.dataUrl && x.dataUrl.length > 200000){ delete x.dataUrl; x.expired = true; } return x; }) }; });
  const s = Object.assign({}, Settings); delete s.customKey;
  return { app:'driftline-eddies', v:2, exported:new Date().toISOString(), eddies:EDS.list, chats, settings:s, theme:state.theme, calls:LS.get('dl.calls', []), pins:LS.get('dl.pins', {}), stars:LS.get('dl.stars', {}) };
}
function dlBackupSheet(){
  openSheet('Back up Driftline', [
    { label:'Encrypted backup (recommended)', sub:'Eddies, notes, settings and chat history, locked with a passphrase only you know', fn: async () => {
      const p = await dlPass('Choose a passphrase', 'You will need it to open this backup. Driftline cannot recover it for you.', true); if (!p) return;
      try{ const txt = await dlBkSeal(p, dlBackupData()); edDownload('driftline-backup.dlbackup', txt, 'application/json'); toast('Encrypted backup saved'); }catch(e){ toast('Could not create the backup'); } } },
    { label:'Plain file', sub:'Anyone who has the file can read it. Your AI key is never included', fn: () => { edDownload('driftline-backup.json', JSON.stringify(dlBackupData(), null, 2), 'application/json'); toast('Backup saved'); } },
    { label:'Cancel' }
  ]);
}
function dlRestore(o, mode){
  const idMap = {}; let added = 0, same = 0, msgs = 0, skipped = 0;
  const list = (o.eddies || []).filter(e => e && e.name);
  if (mode === 'replace') EDS.list.splice(0, EDS.list.length);
  list.forEach(e => {
    const dup = EDS.list.find(x => x.id === e.id) || EDS.list.find(x => x.name === e.name && x.handle === e.handle);
    if (mode === 'merge' && dup){ idMap[e.id] = dup.id; same++; return; }
    const c = JSON.parse(JSON.stringify(e)); if (EDS.list.some(x => x.id === c.id)) c.id = 'ed-' + uid().slice(0, 8);
    c.handle = edUniqueHandle(c.handle || c.name, c.id); idMap[e.id] = c.id; EDS.list.push(c); added++;
  });
  edSave();
  const join = (chat, incoming) => {
    const clean = (incoming || []).filter(m => m && !m.streaming);
    if (mode === 'replace'){ chat.messages = clean; msgs += clean.length; }
    else { const have = new Set(chat.messages.map(m => m.id).filter(Boolean)); const fresh = clean.filter(m => !m.id || !have.has(m.id)); if (fresh.length){ chat.messages = chat.messages.concat(fresh); chat.messages.sort((a, b) => (a.ts || 0) - (b.ts || 0)); msgs += fresh.length; } }
    if (chat.type === 'bot') try{ PipBot.hydrate(chat.messages); }catch(e){}
  };
  Object.values(o.chats || {}).forEach(c => {
    if (!c || !Array.isArray(c.messages)) return;
    if (c.type === 'eddy'){ const nid = idMap[c.eddyId] || (edById(c.eddyId) ? c.eddyId : null); const ed = nid && edById(nid); if (!ed){ skipped++; return; } join(edChatFor(ed, true), c.messages); return; }
    const ex = state.chats.get(c.id); if (!ex){ skipped++; return; } join(ex, c.messages);
  });
  if (mode === 'replace'){ try{ const s = Object.assign({}, o.settings || {}); delete s.customKey; Object.assign(Settings, s); saveSettings(); }catch(e){} if (o.pins) LS.set('dl.pins', o.pins); if (o.stars) LS.set('dl.stars', o.stars); if (o.calls) LS.set('dl.calls', o.calls); }
  try{ History.save(); }catch(e){} renderChatList(); try{ if (state.view === 'chat') renderMessages(); }catch(e){}
  toast('Restored: ' + added + ' new Eddies, ' + same + ' already here, ' + msgs + ' messages' + (skipped ? ', ' + skipped + ' chats skipped (that person is not on this device)' : ''));
}
async function dlImportFile(file){
  let o; try{ o = JSON.parse(await file.text()); }catch(e){ return toast('That file is not a Driftline backup'); }
  if (o && o.enc && o.app === 'driftline-backup'){
    const p = await dlPass('Open this backup', 'Enter the passphrase you chose when you saved it.', false); if (!p) return;
    try{ o = await dlBkOpen(p, o); }catch(e){ return toast('Wrong passphrase, or the file is damaged'); }
  }
  if (!o || o.app !== 'driftline-eddies') return toast('That file is not a Driftline backup');
  openSheet('How should it be restored?', [
    { label:'Merge (recommended)', sub:'Adds what is missing and skips Eddies and messages you already have', fn:() => dlRestore(o, 'merge') },
    { label:'Add as copies', sub:'Keeps everything here and adds the backup’s Eddies as extra copies', fn:() => dlRestore(o, 'copy') },
    { label:'Replace what is here', sub:'Swaps your Eddies, chats and settings for the backup’s', danger:true, fn:() => edConfirm({ title:'Replace your Eddies and chats?', body:'Your current Eddies and saved chats are replaced by the backup.', ok:'Replace', danger:true }).then(ok => { if (ok) dlRestore(o, 'replace'); }) },
    { label:'Cancel' }
  ]);
}

/* ---------- 5. QR code: show yours, scan someone else's ---------- */
function dlMyLink(){ let l = contactLink(); if (DlQR.make(l)) return l; try{ l = baseUrl() + '#/c/' + myPeerId() + '/' + encodeURIComponent((state.profile.name || 'Contact').slice(0, 16)) + (IK.mine() ? '/' + IK.mine() : ''); }catch(e){} return l; }
function dlQRModal(){
  const run = () => { const link = dlMyLink(); const svg = DlQR.svg(link, 260);
    dlModal(`<h3>Connect with a QR code</h3><p class="desc">Ask them to open Driftline and tap Scan, or to point their phone camera at this.</p>${svg ? '<div class="dl-qr">' + svg + '</div>' : '<p class="desc">Your link is too long for a code. Use Copy link instead.</p>'}<div class="modal-actions"><button class="btn ghost" id="qrCopy" type="button">Copy link</button><button class="btn" id="qrScan" type="button">Scan a code</button></div>`);
    $('#qrCopy').onclick = async () => { await copyText(link); toast('Your link is copied'); }; $('#qrScan').onclick = dlScan; };
  if (typeof askNameThen === 'function') askNameThen(run); else run();
}
let dlScanStream = null;
function dlScanStop(){ try{ if (dlScanStream) dlScanStream.getTracks().forEach(t => t.stop()); }catch(e){} dlScanStream = null; }
async function dlScan(){
  if (!('BarcodeDetector' in window)){ toast('This browser cannot scan codes inside Driftline. Use your phone camera: it opens the link.'); return; }
  let det; try{ det = new BarcodeDetector({ formats:['qr_code'] }); }catch(e){ toast('Scanning is not available here'); return; }
  dlModal('<h3>Scan a code</h3><p class="desc">Hold the other phone’s code inside the square.</p><div class="dl-scan"><video id="scV" playsinline muted></video><i></i></div><div class="acct-msg" id="scM"></div>');
  $('#mClose').addEventListener('click', dlScanStop); $('#ov').addEventListener('mousedown', (e) => { if (e.target.id === 'ov') dlScanStop(); });
  try{ dlScanStream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:'environment' }, audio:false }); }catch(e){ $('#scM').textContent = 'Allow the camera to scan.'; return; }
  const v = $('#scV'); v.srcObject = dlScanStream; try{ await v.play(); }catch(e){}
  const loop = async () => {
    if (!dlScanStream || !document.getElementById('scV')) return dlScanStop();
    try{ const r = await det.detect(v); if (r && r[0] && r[0].rawValue){ const raw = String(r[0].rawValue).trim(); dlScanStop(); closeModal();
      if (/#\/c\//.test(raw)){ toast('Opening that link'); try{ location.href = raw; setTimeout(() => location.reload(), 150); }catch(e){} return; }
      if (/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(raw)){ const out = await connectByCode(raw); toast(out.err || 'Connected'); return; }
      toast('That code is not a Driftline link'); return; } }catch(e){}
    setTimeout(loop, 250);
  };
  loop();
}

/* ---------- 6. Pins and search inside a chat ---------- */
function dlJump(mid){
  const row = document.querySelector('.msg-row[data-mid="' + String(mid).replace(/"/g, '') + '"]'); if (!row) return toast('That message is not on screen any more');
  row.scrollIntoView({ block:'center', behavior:'smooth' }); row.classList.add('dl-flash'); setTimeout(() => row.classList.remove('dl-flash'), 1800);
}
function dlSearchChat(chat){
  dlModal('<h3>Search this chat</h3><label class="fld"><input class="inp" id="scQ" type="search" placeholder="Type a word or name" autocomplete="off"></label><div id="scR" class="dl-results"></div>');
  const q = $('#scQ'), out = $('#scR');
  const go = () => { const t = q.value.trim().toLowerCase(); if (t.length < 2){ out.innerHTML = '<p class="desc">Type at least two letters.</p>'; return; }
    const hits = chat.messages.filter(m => m && m.text && m.id && String(m.text).toLowerCase().indexOf(t) >= 0).slice(-30).reverse();
    out.innerHTML = hits.length ? hits.map(m => `<button type="button" class="row" data-id="${esc(m.id)}"><b>${esc(m.mine ? 'You' : (m.senderName || chat.name || ''))}</b><small>${esc(String(m.text).replace(/\s+/g, ' ').slice(0, 120))}</small></button>`).join('') : '<p class="desc">No messages match.</p>';
    out.querySelectorAll('.row').forEach(b => b.onclick = () => { closeModal(); setTimeout(() => dlJump(b.dataset.id), 80); }); };
  q.addEventListener('input', go); setTimeout(() => q.focus(), 60); go();
}
(function(){
  const _ms = dlMoreSheet;
  dlMoreSheet = function(chat){
    const _os = openSheet; openSheet = function(title, items){ openSheet = _os; items = items.slice();
      const extra = items.some(i => /search/i.test(i.label)) ? [] : [{ label:'Search this chat', sub:'Find a message by a word', fn:() => dlSearchChat(chat) }];
      items.splice(1, 0, ...extra); return _os.call(this, title, items); };
    return _ms.apply(this, arguments);
  };
  const _rm = renderMessages;
  renderMessages = function(){
    const r = _rm.apply(this, arguments);
    try{
      const chat = state.chats.get(state.activeChatId); const box = document.getElementById('messages'); if (box){ box.setAttribute('role', 'log'); box.setAttribute('aria-live', 'polite'); }
    }catch(e){}
    return r;
  };
})();

/* ---------- 7. Settings: backup, QR, tour buttons; keep-history confirmation ---------- */
(function(){
  const _rs = edRenderSettings;
  edRenderSettings = function(main, section){
    const r = _rs.apply(this, arguments);
    try{
      const exp = main.querySelector('#dtExp'); if (exp){ exp.textContent = 'Back up'; exp.onclick = dlBackupSheet; const imp = main.querySelector('#dtImp'); if (imp) imp.textContent = 'Restore a backup';
        const f = main.querySelector('#dtFile'); if (f){ f.setAttribute('accept', '.json,.dlbackup,application/json,text/plain'); f.onchange = (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) dlImportFile(file); }; } }
      const cl = main.querySelector('#stCopyLink'); if (cl && !main.querySelector('#stQR')){ const q = document.createElement('button'); q.className = 'btn ghost sm'; q.type = 'button'; q.id = 'stQR'; q.textContent = 'Show QR code'; q.onclick = dlQRModal; const s = document.createElement('button'); s.className = 'btn ghost sm'; s.type = 'button'; s.id = 'stScan'; s.textContent = 'Scan a code'; s.onclick = dlScan; cl.after(q, s); }
      const nw = main.querySelector('#stNew'); if (nw && !main.querySelector('#stTour')){ const t = document.createElement('button'); t.className = nw.className; t.type = 'button'; t.id = 'stTour'; t.textContent = 'Take the tour'; t.onclick = () => dlTour(0); nw.after(t); }
      const keep = main.querySelector('#stKeep'); if (keep){ keep.addEventListener('change', async (e) => { if (keep._ok || keep.checked) return; e.stopImmediatePropagation(); keep.checked = true;
        const ok = await edConfirm({ title:'Stop keeping chat history?', body:'Saved chats on this device are deleted. Your Eddies stay.', ok:'Delete saved chats', danger:true }); if (ok){ keep._ok = true; keep.checked = false; keep.dispatchEvent(new Event('change')); keep._ok = false; } }, true); }
    }catch(e){}
    return r;
  };
})();

/* ---------- 8. Walkthrough and tooltips ---------- */
const DL_TOUR = [
  { t:'Meet Pip', b:'Pip is your built-in assistant. Ask it anything, hear it read aloud, or tap the phone icon to talk to it.' },
  { t:'Eddies are your own characters', b:'Create an Eddy, give it a personality, then chat one to one or bring it into a group. Press any message to teach it something.' },
  { t:'Biscly is the public square', b:'Say hello to everyone on Driftline. Your private chats stay private and are never shown there.' }
];
function dlTour(i){
  i = Math.max(0, Math.min(DL_TOUR.length - 1, i | 0)); const s = DL_TOUR[i];
  dlModal(`<div class="dl-tour"><div class="dots">${DL_TOUR.map((_, k) => '<i class="' + (k === i ? 'on' : '') + '"></i>').join('')}</div><h3>${esc(s.t)}</h3><p class="desc">${esc(s.b)}</p><div class="modal-actions">${i > 0 ? '<button class="btn ghost" id="tbBack" type="button">Back</button>' : '<button class="btn ghost" id="tbSkip" type="button">Skip</button>'}<button class="btn" id="tbNext" type="button">${i < DL_TOUR.length - 1 ? 'Next' : 'Got it'}</button></div></div>`);
  const b = $('#tbBack'); if (b) b.onclick = () => dlTour(i - 1); const k = $('#tbSkip'); if (k) k.onclick = () => { LS.set('dl.tour62', 1); closeModal(); };
  $('#tbNext').onclick = () => { if (i < DL_TOUR.length - 1) dlTour(i + 1); else { LS.set('dl.tour62', 1); closeModal(); } };
}
(function(){
  const GL = { 'Eddies':'Characters you create and chat with', 'Eddy':'A character you create and chat with', 'Biscly':'The public community room', 'Pip':'Your built-in assistant', 'Explore':'Search, watch and listen', 'Chats':'Your conversations', 'Settings':'Look, sound, alerts and backup' };
  const tip = () => { try{ document.querySelectorAll('button, a, .rail-btn, .side-tab, [role="tab"]').forEach(b => { if (b.title) return; const t = (b.getAttribute('aria-label') || b.textContent || '').trim(); if (GL[t]) b.title = GL[t]; if (!b.getAttribute('aria-label') && b.title && !(b.textContent || '').trim()) b.setAttribute('aria-label', b.title); }); }catch(e){} };
  setInterval(tip, 4000); setTimeout(tip, 1500);
  setTimeout(() => { try{ if (!LS.get('dl.tour62') && !LS.get('dl.seenVer') && state.chats.size <= 1 && !/#\/c\//.test(location.hash) && !Call.s && !$('#modalRoot').innerHTML.trim()) dlTour(0); }catch(e){} }, 6000);
})();

/* ---------- 9. Slash shortcuts in the message box ---------- */
(function(){
  const CMDS = [
    ['/catchup', 'Summarise what you missed', (c) => dlCatchUp(c)],
    ['/search', 'Find a message in this chat', (c) => dlSearchChat(c)],
    ['/qr', 'Show your QR code', () => dlQRModal()],
    ['/tour', 'Take the quick tour', () => dlTour(0)]
  ];
  const hide = () => { const m = document.getElementById('dlSlash'); if (m) m.remove(); };
  document.addEventListener('input', (e) => {
    const t = e.target; if (!t || t.id !== 'composerInput') return;
    const v = t.value; if (!/^\/[a-z]*$/i.test(v)){ hide(); return; }
    const chat = state.chats.get(state.activeChatId); if (!chat) return;
    const hits = CMDS.filter(c => c[0].indexOf(v.toLowerCase()) === 0); if (!hits.length){ hide(); return; }
    let m = document.getElementById('dlSlash'); const comp = document.querySelector('.composer'); if (!comp) return;
    if (!m){ m = document.createElement('div'); m.id = 'dlSlash'; comp.parentNode.insertBefore(m, comp); }
    m.innerHTML = hits.map((c, i) => `<button type="button" data-i="${i}"><b>${c[0]}</b><span>${esc(c[1])}</span></button>`).join('');
    m.querySelectorAll('button').forEach(b => b.onclick = () => { const c = hits[+b.dataset.i]; t.value = ''; t.dispatchEvent(new Event('input', { bubbles:true })); hide(); c[2](chat); });
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
})();

/* ---------- 10. Alerts follow your quiet hours even when the app is closed ---------- */
(function(){
  let last = '';
  const push = () => { try{ const q = dlQuiet(); const j = JSON.stringify(q); if (j === last) return; if (navigator.serviceWorker && navigator.serviceWorker.ready) navigator.serviceWorker.ready.then(r => { if (r.active){ r.active.postMessage({ type:'quiet', q }); last = j; } }); }catch(e){} };
  setTimeout(push, 2500); setInterval(push, 20000);
})();

/* ---------- 11. Accessibility: dialogs, Escape, focus ---------- */
(function(){
  const root = document.getElementById('modalRoot');
  const mark = () => { const m = root && root.querySelector('.modal'); if (m && !m.getAttribute('role')){ m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); const h = m.querySelector('h3'); if (h){ h.id = h.id || 'dlDlgT'; m.setAttribute('aria-labelledby', h.id); } setTimeout(() => { if (!m.contains(document.activeElement)){ const f = m.querySelector('input, textarea, select, button:not(.close-x)'); if (f) try{ f.focus({ preventScroll:true }); }catch(e){} } }, 80); } };
  if (root) new MutationObserver(mark).observe(root, { childList:true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape'){ if (document.querySelector('.sheet')) { closeSheet(); return; } if (root && root.querySelector('.overlay')){ closeModal(); } return; }
    if (e.key === 'Tab' && root){ const m = root.querySelector('.modal'); if (!m) return; const f = Array.from(m.querySelectorAll('input, textarea, select, button, a[href]')).filter(x => !x.disabled && x.offsetParent !== null); if (!f.length) return;
      const a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a){ e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z){ e.preventDefault(); a.focus(); } }
  });
})();

/* ---------- 12. Styles for the new pieces ---------- */
(function(){
  const css = `
#dlPinBar{ flex:none; display:flex; align-items:center; gap:8px; width:100%; text-align:left; padding:8px 16px; border:0; border-bottom:1px solid var(--border); background:color-mix(in srgb, var(--accent) 7%, var(--surface)); color:var(--ink); font-size:calc(12.5px * var(--fs,1)); }
#dlPinBar svg{ flex:none; color:var(--accent); }
#dlPinBar .pt{ flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ink-soft); }
#dlPinBar .pt b{ color:var(--ink); margin-right:4px; }
#dlPinBar em{ flex:none; font-style:normal; font-weight:800; font-size:11px; background:var(--accent); color:var(--accent-ink,#fff); border-radius:10px; padding:1px 7px; }
.msg-row.dl-flash .bubble{ animation:dl62flash 1.6s ease-out; }
@keyframes dl62flash{ 0%,40%{ box-shadow:0 0 0 3px var(--accent); } 100%{ box-shadow:none; } }
.dl-qr{ display:flex; justify-content:center; padding:10px 0 4px; }
.dl-qr svg{ width:min(260px, 70vw); height:auto; border-radius:14px; box-shadow:0 0 0 6px #fff, var(--shadow-soft); }
.dl-scan{ position:relative; width:100%; aspect-ratio:1; border-radius:18px; overflow:hidden; background:#000; }
.dl-scan video{ width:100%; height:100%; object-fit:cover; }
.dl-scan i{ position:absolute; inset:18%; border:3px solid var(--accent); border-radius:18px; box-shadow:0 0 0 999px rgba(0,0,0,.35); }
.dl-results{ max-height:46vh; overflow:auto; display:flex; flex-direction:column; gap:6px; margin-top:8px; }
.dl-results .row{ text-align:left; border:1px solid var(--border); background:var(--surface-2); color:var(--ink); border-radius:12px; padding:9px 12px; display:flex; flex-direction:column; gap:2px; }
.dl-results .row small{ color:var(--ink-soft); font-size:12px; line-height:1.35; }
.dl-tour .dots{ display:flex; gap:6px; margin-bottom:10px; }
.dl-tour .dots i{ width:8px; height:8px; border-radius:50%; background:var(--surface-3); }
.dl-tour .dots i.on{ width:22px; border-radius:6px; background:var(--accent); }
#dlSlash{ flex:none; display:flex; flex-direction:column; margin:0 22px 8px; border:1px solid var(--border); background:var(--surface); border-radius:16px; box-shadow:var(--shadow-soft); overflow:hidden; }
#dlSlash button{ display:flex; gap:10px; align-items:baseline; text-align:left; border:0; background:transparent; color:var(--ink); padding:10px 14px; border-bottom:1px solid var(--border); }
#dlSlash button:last-child{ border-bottom:0; }
#dlSlash button:hover{ background:var(--accent-soft); }
#dlSlash b{ color:var(--accent); }
#dlSlash span{ color:var(--ink-soft); font-size:12.5px; }
@media (max-width:700px){ #dlSlash{ margin:0 12px 8px; } }
`;
  const st = document.createElement('style'); st.id = 'dl62css'; st.textContent = css; document.head.appendChild(st);
})();

/* ---------- 13. What's new and help ---------- */
dlWhatsNew = function(){
  closeModal();
  const items = [
    ['Backup that cannot multiply your Eddies', 'Back up with a passphrase, including chat history. When you restore, choose Merge, Add as copies or Replace.'],
    ['QR codes', 'Show a code on one phone and scan it on another to connect in seconds.'],
    ['Watch together', 'In a chat with one person, tap the three dots, then Watch together, to watch a YouTube or video-file link in sync.'],
    ['Shortcuts', 'Type / in the message box for quick shortcuts: catch up, search, your QR code and the tour.'],
    ['Chats are saved when a reply finishes', 'Replies are kept as soon as they complete, and you are told if saving ever fails.'],
    ['Alerts', 'Several messages in a row now update one alert with a count instead of staying silent. Quiet hours also apply when the app is closed.'],
    ['Calls', 'Missed and incoming calls are now logged correctly.'],
    ['Quick tour', 'A 3-step tour explains Pip, Eddies and Biscly. Find it in Settings.'],
    ['Eddy chime-in, rooms, Stop and Retry, Teach, Side chat', 'All from the last update, still here.']
  ];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div class="modal-actions" style="margin-top:12px"><button class="btn ghost" id="wnTour" type="button">Take the tour</button><button class="btn" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal; $('#wnTour').onclick = () => dlTour(0);
};
(function(){
  const add = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  add('How do I back up my Eddies and chats?', 'Open Settings, Your data, then tap Back up. Choose the encrypted option and pick a passphrase you will remember. To restore, tap Restore a backup, enter the passphrase, then choose Merge, Add as copies or Replace. Merge never creates duplicates.');
  add('How do I connect with a QR code?', 'Open Settings, tap Show QR code, and let your friend tap Scan a code on their phone, or just point their camera at it. Some browsers cannot scan inside the app, and then the phone camera works instead.');
  add('How does Watch together work?', 'Both of you need to be online. Open a chat with one person, tap the three dots, then Watch together, and paste a YouTube link or a direct video file link. When they join, play, pause and skipping stay in step for both of you. Driftline does not host films, so it plays the link you paste.');
  add('What can I type in the message box?', 'Type a slash to see quick shortcuts: catch up on what you missed, search the chat, show your QR code or take the tour. Tap the three dots, then Search this chat, to find a word.');
  add('Why do I sometimes get one alert for many messages?', 'Driftline groups messages from the same person into one alert that updates with a count, so your phone does not buzz endlessly. Quiet hours in your profile switch alerts off for the hours you choose.');
})();

window.__dl = window.__dl || {};
Object.assign(window.__dl, { DlQR, dlBackupData, dlRestore, dlBkSeal, dlBkOpen, dlSearchChat, dlTour, dlQRModal, dlMyLink, History, dlImportFile, dlCallLog, Call });

/* ===== v6.2: Watch together (two people, one video, play / pause / seek stay in sync) ===== */
const DlWatch = {
  s:null, yt:null, ytReady:null, tick:null,
  parse(link){
    link = String(link || '').trim(); let m;
    if ((m = link.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/))) return { k:'yt', src:m[1] };
    if (/^https:\/\/[^\s]+\.(mp4|webm|ogv|m4v)(\?[^\s]*)?$/i.test(link)) return { k:'v', src:link };
    return null;
  },
  send(act, extra){ const s = this.s; if (!s) return; sendToPeer(s.peer, Object.assign({ type:'cowatch', act, src:s.src, k:s.k, t:this.time() }, extra || {})); },
  time(){ try{ const s = this.s; if (!s) return 0; return s.k === 'yt' ? (this.yt && this.yt.getCurrentTime ? this.yt.getCurrentTime() : 0) : (s.v ? s.v.currentTime : 0); }catch(e){ return 0; } },
  playing(){ try{ const s = this.s; if (!s) return false; return s.k === 'yt' ? (this.yt && this.yt.getPlayerState && this.yt.getPlayerState() === 1) : (s.v && !s.v.paused); }catch(e){ return false; } },
  ask(chat){
    if (!chat || chat.type !== 'direct') return toast('Watch together works in a chat with one person');
    const rec = state.peers.get(chat.peerId); if (!rec || !(directOpen(rec) || relayAlive(rec) || canHub(chat.peerId))){ toast((chat.name || 'They') + ' needs to be connected with you first'); try{ Mesh.dial(chat.peerId); }catch(e){} return; }
    dlModal(`<h3>Watch together</h3><p class="desc">Paste a YouTube link, or a direct video file link (.mp4 or .webm, for example from the Internet Archive). You both see the same moment, and either of you can play, pause or skip.</p><label class="fld"><input class="inp" id="wtL" type="url" placeholder="https://" autocomplete="off"></label><div class="acct-msg" id="wtM"></div><div class="modal-actions"><button class="btn" id="wtGo" type="button">Invite ${esc(chat.name || 'them')}</button></div>`);
    $('#wtGo').onclick = () => { const p = this.parse($('#wtL').value); if (!p){ $('#wtM').textContent = 'That is not a YouTube link or a direct video file.'; return; } closeModal(); this.open(chat.peerId, chat.name, p, true); const inv = () => this.send('invite', { name:state.profile.name || 'Someone', ts:Date.now() }); inv(); let n = 0; clearInterval(this.invT); this.invT = setInterval(() => { const s = this.s; if (!s || s.joined || ++n > 12){ clearInterval(this.invT); this.invT = null; if (s && !s.joined) this.status((chat.name || 'They') + ' has not answered. Close this and try again later.'); return; } inv(); }, 5000); toast('Invitation sent'); };
    setTimeout(() => { try{ $('#wtL').focus(); }catch(e){} }, 60);
  },
  on(peerId, m){
    const rec = state.peers.get(peerId); const nm = (rec && rec.name) || m.name || 'Someone';
    if (m.act === 'invite'){
      if (this.s && this.s.peer === peerId){ if (!this.s.host) sendToPeer(peerId, { type:'cowatch', act:'join' }); return; }
      if (document.getElementById('wtYes')) return;
      if (m.ts && Math.abs(Date.now() - m.ts) > 10 * 60000) return;
      if (this.s || Call.s){ sendToPeer(peerId, { type:'cowatch', act:'busy' }); return; }
      if (!Mesh.isContact(peerId) && !state.chats.has('d-' + peerId)) return;
      const p = this.parse(m.k === 'yt' ? 'https://youtu.be/' + m.src : m.src); if (!p) return;
      edNotify(nm + ' wants to watch together', 'Open Driftline to join.', { tag:'watch-' + peerId, force:false });
      dlModal(`<h3>${esc(nm)} wants to watch together</h3><p class="desc">You will both see the same video, in sync.</p><div class="modal-actions"><button class="btn ghost" id="wtNo" type="button">Not now</button><button class="btn" id="wtYes" type="button">Join</button></div>`);
      $('#wtNo').onclick = () => { closeModal(); sendToPeer(peerId, { type:'cowatch', act:'no' }); };
      $('#wtYes').onclick = () => { closeModal(); this.open(peerId, nm, p, false); sendToPeer(peerId, { type:'cowatch', act:'join' }); };
      return;
    }
    const s = this.s; if (!s || s.peer !== peerId){ return; }
    if (m.act === 'no'){ toast(nm + ' is not able to watch right now'); this.close(true); return; }
    if (m.act === 'busy'){ toast(nm + ' is busy right now'); this.close(true); return; }
    if (m.act === 'end'){ toast(nm + ' closed the video'); this.close(true); return; }
    if (m.act === 'join'){ s.joined = true; this.status('Watching together with ' + nm); this.send('sync'); return; }
    this.apply(m);
  },
  apply(m){
    const s = this.s; if (!s) return; s.mute = Date.now() + 700;
    const t = +m.t || 0; const cur = this.time();
    try{
      if (s.k === 'yt' && this.yt && this.yt.seekTo){ if (m.act === 'seek' || Math.abs(cur - t) > 1.8) this.yt.seekTo(t, true); if (m.act === 'play' || (m.act === 'sync' && m.p)) this.yt.playVideo(); if (m.act === 'pause' || (m.act === 'sync' && m.p === false)) this.yt.pauseVideo(); }
      else if (s.v){ if (m.act === 'seek' || Math.abs(cur - t) > 1.8) s.v.currentTime = t; if (m.act === 'play' || (m.act === 'sync' && m.p)) s.v.play().catch(() => {}); if (m.act === 'pause' || (m.act === 'sync' && m.p === false)) s.v.pause(); }
    }catch(e){}
  },
  status(t){ const e = document.getElementById('dlWatchSt'); if (e) e.textContent = t; },
  async open(peer, name, p, host){
    this.close(true); closeSheet();
    const s = this.s = { peer, name, k:p.k, src:p.src, host, joined:!host, mute:0 };
    const box = document.createElement('div'); box.id = 'dlWatch'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Watch together');
    box.innerHTML = `<div class="wh"><b>Watching with ${esc(name || 'a friend')}</b><button type="button" id="dlWatchX">Close</button></div><div class="wv" id="dlWatchV"></div><div class="ws" id="dlWatchSt">${host ? 'Waiting for ' + esc(name || 'them') + ' to join' : 'Joining'}</div>`;
    document.body.appendChild(box); $('#dlWatchX').onclick = () => this.close(false);
    if (p.k === 'yt'){
      if (!window.YT || !window.YT.Player){ this.ytReady = this.ytReady || new Promise(res => { const sc = document.createElement('script'); sc.src = 'https://www.youtube.com/iframe_api'; window.onYouTubeIframeAPIReady = res; sc.onerror = () => res(); document.head.appendChild(sc); }); await this.ytReady; }
      if (!this.s || this.s !== s) return;
      if (!window.YT || !window.YT.Player){ this.status('The video player could not load. Check your connection.'); return; }
      const d = document.createElement('div'); d.id = 'dlYT'; $('#dlWatchV').appendChild(d);
      this.yt = new YT.Player('dlYT', { videoId:p.src, playerVars:{ playsinline:1, rel:0, modestbranding:1 }, events:{ onStateChange:(e) => { if (!this.s || Date.now() < this.s.mute) return; const st = e.data; if (st === 1) this.send('play'); else if (st === 2) this.send('pause'); } } });
      let lastT = 0; this.tick = setInterval(() => { if (!this.s) return; const t = this.time(); if (Math.abs(t - lastT) > 2.5 && Date.now() > this.s.mute && this.playing() !== undefined && lastT) this.send('seek'); lastT = t; if (this.s.host && this.s.joined) this.send('sync', { p:this.playing() }); }, 2000);
    } else {
      const v = document.createElement('video'); v.controls = true; v.playsInline = true; v.src = p.src; s.v = v; $('#dlWatchV').appendChild(v);
      v.addEventListener('play', () => { if (Date.now() >= s.mute) this.send('play'); }); v.addEventListener('pause', () => { if (Date.now() >= s.mute) this.send('pause'); }); v.addEventListener('seeked', () => { if (Date.now() >= s.mute) this.send('seek'); });
      v.addEventListener('error', () => this.status('This video could not be played.'));
      this.tick = setInterval(() => { if (this.s && this.s.host && this.s.joined) this.send('sync', { p:this.playing() }); }, 3000);
    }
  },
  close(silent){ const s = this.s; if (s && !silent) try{ this.send('end'); }catch(e){} clearInterval(this.tick); this.tick = null; clearInterval(this.invT); this.invT = null; try{ if (this.yt && this.yt.destroy) this.yt.destroy(); }catch(e){} this.yt = null; this.s = null; const b = document.getElementById('dlWatch'); if (b) b.remove(); }
};
(function(){
  const _hi = handleIncoming;
  handleIncoming = function(peerId, raw){
    if (typeof raw === 'string' && raw.indexOf('"cowatch"') >= 0){ try{ const o = JSON.parse(raw); if (o && o.type === 'cowatch'){ DlWatch.on(peerId, o); return; } }catch(e){} }
    return _hi.apply(this, arguments);
  };
  const _ms = dlMoreSheet;
  dlMoreSheet = function(chat){
    const _os = openSheet; openSheet = function(title, items){ openSheet = _os; items = items.slice(); if (chat && chat.type === 'direct') items.splice(1, 0, { label:'Watch together', sub:'Watch one video in sync with this person', fn:() => DlWatch.ask(chat) }); return _os.call(this, title, items); };
    return _ms.apply(this, arguments);
  };
  const st = document.createElement('style'); st.textContent = `
#dlWatch{ position:fixed; inset:0; z-index:90; background:var(--bg); display:flex; flex-direction:column; }
#dlWatch .wh{ flex:none; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:calc(10px + env(safe-area-inset-top)) 14px 10px; border-bottom:1px solid var(--border); background:var(--surface); }
#dlWatch .wh button{ border:1px solid var(--border); background:var(--surface-2); color:var(--ink); border-radius:12px; padding:8px 14px; font-weight:800; }
#dlWatch .wv{ flex:none; width:100%; aspect-ratio:16/9; background:#000; max-height:60vh; }
#dlWatch .wv video, #dlWatch .wv iframe, #dlWatch .wv #dlYT{ width:100%; height:100%; border:0; }
#dlWatch .ws{ padding:14px 16px; color:var(--ink-soft); font-size:14px; }
`; document.head.appendChild(st);
})();
window.__dl = window.__dl || {}; Object.assign(window.__dl, { DlWatch });

edBoot();
/* Eddies that did not fit in localStorage are restored from IndexedDB, and every launch refreshes that copy */
Store.open().then(() => Store.get('eddies')).then(v => {
  if (Array.isArray(v) && v.length && !LS.get('dl.eddies', null) && v.length >= EDS.list.length){ EDS.list = v; try{ renderChatList(); if (state.view === 'home') showView('home'); }catch(e){} }
  else if (EDS.list.length) Store.set('eddies', EDS.list);
}).catch(() => {});
D3init();

window.addEventListener('pagehide', () => { try{ Call.s && Call.hangup(); }catch(e){} state.peers.forEach(p => { try{ p.pc && p.pc.close(); }catch(e){} }); });
Mesh.restore(); renderChatList(); Sig.start();
if (localStorage.getItem('dl.debug')) window.__dl = { state, fmtRich, renderMessages, renderChatList, edChatFor, EDS };
setTimeout(handleHash, 700); window.addEventListener('hashchange', handleHash);
setInterval(() => Mesh.tick(), 10000);
window.addEventListener('online', () => { Sig.retry = 0; Sig.start(); setTimeout(() => Mesh.tick(), 800); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && window.__openChat && state.chats.has(window.__openChat)){ const id = window.__openChat; window.__openChat = null; setActiveChat(id); }
  if (!document.hidden){ Sig.start(); setTimeout(() => Mesh.tick(), 600); } });


/* ============================================================
   CRAYON BAND + COPY / FEEDBACK HANDLERS
   ============================================================ */
(function(){
  const overlay = document.getElementById('bandOverlay');
  const frame = document.getElementById('bandFrame');
  function openBand(){
    if (!frame.dataset.loaded){ const a = encodeURIComponent((getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim()); frame.src = 'crayon.html?a=' + a; frame.dataset.loaded = '1'; }
    else if (window.__pushCrayonTheme) window.__pushCrayonTheme();
    overlay.classList.add('open');
    document.documentElement.style.overflow = 'hidden';
  }
  function closeBand(){ overlay.classList.remove('open'); document.documentElement.style.overflow = ''; }
  document.getElementById('bandBack').addEventListener('click', closeBand);

  const searchOverlay = document.getElementById('searchOverlay');
  const searchFrame = document.getElementById('searchFrame');
  function openSearch(){
    if (!searchFrame.dataset.loaded){
      const raw = document.getElementById('searchSrc').textContent.replace(/<\\\/script/g,'</script');
      searchFrame.srcdoc = raw; searchFrame.dataset.loaded = '1';
    }
    searchOverlay.classList.add('open');
    document.documentElement.style.overflow = 'hidden';
  }
  function closeSearch(){ searchOverlay.classList.remove('open'); document.documentElement.style.overflow = ''; }
  document.getElementById('searchBack').addEventListener('click', closeSearch);

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (overlay.classList.contains('open')) closeBand();
    if (searchOverlay.classList.contains('open')) closeSearch();
  });

  function flash(btn, label){
    const old = btn.innerHTML; btn.classList.add('done');
    btn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>'+(label||'Copied');
    setTimeout(()=>{ btn.classList.remove('done'); btn.innerHTML = old; }, 1200);
  }
  document.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('.band-open')) { openBand(); return; }
    if (t.closest('#searchOpenBtn')) { e.preventDefault(); openSearch(); return; }
    let b;
    if ((b = t.closest('.pip-chip'))) { if (!PipBot.isBusy()) PipBot.send(b.dataset.chip); return; }
    if ((b = t.closest('.copy-code'))) {
      const code = b.closest('.codebox').querySelector('code').textContent;
      await copyText(code); flash(b); toast('Code copied'); return;
    }
    if ((b = t.closest('.save-code'))) {
      const code = b.closest('.codebox').querySelector('code').textContent, lg = (b.dataset.lang || '').toLowerCase();
      const map = { html:'html', htm:'html', svg:'svg', js:'js', javascript:'js', ts:'ts', typescript:'ts', py:'py', python:'py', css:'css', json:'json', md:'md', markdown:'md', sh:'sh', bash:'sh', java:'java', c:'c', cpp:'cpp', 'c++':'cpp', cs:'cs', csharp:'cs', go:'go', rust:'rs', rs:'rs', php:'php', rb:'rb', ruby:'rb', kt:'kt', kotlin:'kt', swift:'swift', sql:'sql', xml:'xml', yaml:'yml', yml:'yml', csv:'csv', jsx:'jsx', tsx:'tsx', lua:'lua', r:'r', dart:'dart' };
      const ext = map[lg] || (/<!doctype html|<html[\s>]/i.test(code) ? 'html' : /^\s*<svg[\s>]/i.test(code) ? 'svg' : 'txt');
      const blob = new Blob([code], { type:'text/plain;charset=utf-8' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'driftline-' + new Date().toISOString().slice(0,10) + '.' + ext; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); flash(b, 'Saved'); toast('Saved as ' + a.download); return;
    }
    if ((b = t.closest('.preview-html'))) {
      const code = b.closest('.codebox').querySelector('code').textContent;
      openHtmlPreview(code); return;
    }
    if ((b = t.closest('.pip-sugg-chip'))) {
      { const c = edActiveChat(); if (c && c.type==='eddy') edSend(c, b.textContent); else if (!PipBot.isBusy()) PipBot.send(b.textContent); }
      return;
    }
    if ((b = t.closest('.regen-btn'))) {
      { const c = edActiveChat(); if (c && c.type==='eddy') edRegen(c); else if (!PipBot.isBusy()) PipBot.regenerate(); }
      return;
    }
    if ((b = t.closest('.ic'))) {
      await copyText(b.textContent); toast('Copied'); return;
    }
    if ((b = t.closest('.copy-msg'))) {
      const chat = state.chats.get(state.activeChatId);
      const m = chat && chat.messages[+b.dataset.i];
      if (m) { await copyText(m.text); flash(b); toast('Message copied'); }
      return;
    }
    if ((b = t.closest('.fb-btn'))) {
      const chat = state.chats.get(state.activeChatId);
      const m = chat && chat.messages[+b.dataset.i]; if (!m) return;
      const v = b.dataset.v;
      m.fb = (m.fb === v) ? null : v;
      const wrap = b.parentElement;
      wrap.querySelectorAll('.fb-btn').forEach(x => x.classList.toggle('on', x.dataset.v === m.fb));
      try{
        const log = JSON.parse(localStorage.getItem('driftline_pip_feedback') || '[]');
        log.push({ t: Date.now(), v: m.fb, reply: String(m.text).slice(0, 400) });
        localStorage.setItem('driftline_pip_feedback', JSON.stringify(log.slice(-100)));
      }catch(err){}
      if (m.fb) { if (chat.type==='eddy') edFeedback(chat, m); else PipBot.feedback(m.fb); }
      toast(m.fb === 'up' ? 'Thanks for the feedback' : m.fb === 'down' ? 'Thanks, noted' : 'Feedback cleared');
    }
  });
})();


/* ===================== v6.3: calls, status, safety numbers, Pip Studio ===================== */
function dlNetUp(){ return document.documentElement.dataset.net === 'online' || (typeof Hub !== 'undefined' && Hub.st === 'online') || window.__hubSt === 'online'; }
function dlConnWord(){ return (state.net === 'offline' && !dlNetUp()) ? 'Offline' : 'Connecting…'; }
(function(){
  /* ---- 1. one connection status everywhere ---- */
  const _ns = netStatus;
  netStatus = function(){ const r = _ns.apply(this, arguments); try{
    const t = document.querySelector('#fdBis b'); if (t){ const n = Bis.online().length; t.textContent = dlNetUp() ? n + (n === 1 ? ' person' : ' people') + ' online now' : dlConnWord(); }
    if (typeof Bis !== 'undefined' && Bis.paint) Bis.paint();
  }catch(e){} return r; };

  /* ---- 2. audio unlock (iPhone stays silent until the first tap) + proper ring and ringback ---- */
  function ac(){ try{ audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); return audioCtx; }catch(e){ return null; } }
  const unlock = () => { const c = ac(); if (c && c.state !== 'running'){ try{ c.resume().catch(() => {}); }catch(e){} } };
  ['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, unlock, { passive:true, capture:true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) unlock(); });
  const _eb = edBeep; edBeep = function(){ unlock(); return _eb.apply(this, arguments); };
  function tone(freqs, dur, vol){ const c = ac(); if (!c) return; try{ if (c.state !== 'running') c.resume().catch(() => {}); const t = c.currentTime + 0.02; freqs.forEach(f => { const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(c.destination); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.03); g.gain.setValueAtTime(vol, t + dur - 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.start(t); o.stop(t + dur + 0.02); }); }catch(e){} }
  const Ring = { iv:null, mode:'',
    start(mode){ if (this.mode === mode) return; this.stop(); this.mode = mode;
      const ringTick = () => { tone([440, 480], 0.45, 0.09); setTimeout(() => tone([440, 480], 0.45, 0.09), 600); };
      const backTick = () => tone([425], 1.0, 0.05);
      const f = mode === 'in' ? ringTick : backTick; f(); this.iv = setInterval(f, mode === 'in' ? 2600 : 3800); },
    stop(){ clearInterval(this.iv); this.iv = null; this.mode = ''; } };
  Call.ringStart = function(){ Ring.start('in'); if (navigator.vibrate) try{ navigator.vibrate([300, 150, 300]); }catch(e){} };
  { const _rs = Call.ringStop; Call.ringStop = function(){ Ring.stop(); return _rs.apply(this, arguments); }; }
  setInterval(() => { const s = Call.s; if (s && s.phase === 'calling') Ring.start('back'); else if (!(s && s.phase === 'ringing')) Ring.stop(); }, 400);

  /* ---- 3. a dead call gives up instead of sitting on "Poor connection" forever ---- */
  let deadSince = 0;
  setInterval(() => {
    const s = Call.s; if (!s || s.phase !== 'live' || !s.linked){ deadSince = 0; return; }
    const rec = state.peers.get(s.peerId); const pc = rec && rec.pc; const quiet = Date.now() - (s.rxAt || s.linkedAt);
    const failed = pc && (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed');
    if (failed || quiet > 30000){ deadSince = deadSince || Date.now(); }
    else { deadSince = 0; }
    if (deadSince && (Date.now() - deadSince > (failed ? 8000 : 2000))){
      try{ Call.seen = Call.seen || {}; if (s.cid) Call.seen[s.cid] = Date.now(); sendToPeer(s.peerId, { type:'call-end', cid:s.cid, ts:Date.now() }); }catch(e){}
      deadSince = 0; Call.close('The connection dropped and did not come back. Try calling again.');
    }
  }, 1000);

  /* ---- 4. group call roster heartbeat: a lost "join" can no longer hide someone ---- */
  const _gs = GCall.onSignal;
  GCall.onSignal = function(chat, msg){
    if (msg && msg.act === 'hb'){
      const pid = String(msg.pid || ''); if (!/^dl-[\w-]+$/.test(pid) || pid === myPeerId() || Mesh.isBlocked(pid)) return;
      const nm = String(msg.name || 'Someone').slice(0, 24); const s = this.s;
      if (s && s.gid === chat.id){ let p = s.peers.get(pid); if (!p){ this.addPeer(pid, nm); p = s.peers.get(pid); } if (p) p.hbAt = Date.now(); }
      else if (!s && !Call.s){ const inv = this.invites.get(chat.id); if (!inv || inv.hb){ this.invites.set(chat.id, { kind:msg.ck === 'video' ? 'video' : 'audio', by:nm, pid, at:Date.now(), hb:Date.now() }); this.banner(); } }
      return;
    }
    return _gs.apply(this, arguments);
  };
  setInterval(() => {
    const s = GCall.s;
    if (s){ const chat = state.chats.get(s.gid); if (chat){ try{ GCall.sig(chat, 'hb', { ck:s.kind }); }catch(e){} }
      s.peers.forEach((p, pid) => { if (p.hbAt && Date.now() - p.hbAt > 35000 && p.state !== 'live') GCall.dropPeer(pid); }); }
    let ch = false; GCall.invites.forEach((inv, k) => { if (inv.hb && Date.now() - inv.hb > 25000){ GCall.invites.delete(k); ch = true; } }); if (ch) GCall.banner();
  }, 8000);

  /* ---- 5. Eddy form: honest save state + inline error ---- */
  window.dlFieldErr = function(id, msg){ const el = document.getElementById(id); if (!el) return; const lab = el.closest('label') || el.parentNode; let e = lab.querySelector('.fld-err'); if (!e){ e = document.createElement('div'); e.className = 'fld-err'; e.setAttribute('role', 'alert'); lab.appendChild(e); } e.textContent = msg; el.setAttribute('aria-invalid', 'true'); el.classList.add('bad'); el.addEventListener('input', () => { e.remove(); el.removeAttribute('aria-invalid'); el.classList.remove('bad'); }, { once:true }); };

  /* ---- 6. Eddies first on phones ---- */
  const _erh = edRenderHome;
  edRenderHome = function(main){ const r = _erh.apply(this, arguments); try{
    if (!window.matchMedia('(max-width: 820px)').matches) return r;
    const inner = main.querySelector('#homeScroll .view-inner'); if (!inner) return r;
    const titles = Array.from(inner.querySelectorAll('.sec-title')); const yt = titles.find(t => /Your Eddies/i.test(t.textContent)); const grid = yt && yt.nextElementSibling;
    const actions = inner.querySelector('.home-actions'); const foot = inner.querySelector('.home-foot');
    if (yt && grid && actions){ actions.after(yt); yt.after(grid); }
    const feed = inner.querySelector('#homeFeed'), stats = inner.querySelector('.stats');
    if (foot){ if (feed) foot.before(feed); if (stats) foot.before(stats); }
  }catch(e){} return r; };

  /* ---- 7. safety numbers ---- */
  const verified = () => LS.get('dl.verified', {}) || {};
  async function safetyOf(id){ const theirs = IK.of(id); if (!theirs) return ''; const h = await sha256hex('dlsn1|' + [myPeerId() + ':' + IK.mine(), id + ':' + theirs].sort().join('|')); const g = []; for (let i = 0; i < 12; i++) g.push(String(parseInt(h.slice(i * 5, i * 5 + 5), 16) % 100000).padStart(5, '0')); return g.join(' '); }
  window.dlSafety = async function(chat){
    const peerId = chat && (chat.peerId || (Array.from(state.peers.values()).find(r => r.chatId === chat.id) || {}).id); const rec = state.peers.get(peerId) || {};
    const nm = chat ? chat.name : 'this contact';
    const num = peerId ? await safetyOf(peerId) : '';
    if (!num){ dlModal(`<h3>Safety number</h3><p class="desc">Not available yet. It appears after ${esc(nm)} has sent you a message or connected with you once.</p><div class="modal-actions"><button class="btn" type="button" id="snOk">OK</button></div>`); $('#snOk').onclick = closeModal; return; }
    const isV = verified()[peerId] === num; const rows = num.split(' '); const grid = [0, 4, 8].map(i => '<div class="sn-row">' + rows.slice(i, i + 4).map(x => '<span>' + x + '</span>').join('') + '</div>').join('');
    dlModal(`<h3>Safety number with ${esc(nm)}</h3><p class="desc">Compare these numbers with ${esc(nm)} in person or on a call. If both phones show exactly the same numbers, nobody is listening in the middle.</p><div class="sn-grid" aria-label="Safety number">${grid}</div><div class="sn-st ${isV ? 'ok' : ''}">${isV ? 'You marked this contact as verified.' : 'Not verified yet.'}</div><div class="modal-actions"><button class="btn ghost" type="button" id="snCopy">Copy</button><button class="btn" type="button" id="snV">${isV ? 'Remove verified mark' : 'Mark as verified'}</button></div>`);
    $('#snCopy').onclick = async () => { await copyText(num); toast('Copied'); };
    $('#snV').onclick = () => { const v = verified(); if (isV) delete v[peerId]; else v[peerId] = num; LS.set('dl.verified', v); toast(isV ? 'Verified mark removed' : 'Marked as verified'); closeModal(); try{ renderChatList(); }catch(e){} };
  };
  { const _is = IK.set; IK.set = function(id, k){ const old = IK.of(id); const r = _is.apply(this, arguments); try{
      if (old && k && old !== k && IK.of(id) === k && verified()[id]){ const v = verified(); delete v[id]; LS.set('dl.verified', v);
        const rec = state.peers.get(id); const ch = rec && rec.chatId && state.chats.get(rec.chatId); if (ch){ ch.messages.push({ kind:'system', text:'Safety number changed. If you did not expect this, verify it again.', ts:Date.now() }); if (state.activeChatId === ch.id) renderMessages(); } }
    }catch(e){} return r; }; }
  { const _ms = dlMoreSheet; dlMoreSheet = function(chat){ const _os = openSheet; openSheet = function(title, items){ openSheet = _os; items = items.slice();
      if (chat && chat.type === 'direct' && !items.some(i => /safety number/i.test(i.label))){ const pid = chat.peerId || (Array.from(state.peers.values()).find(r => r.chatId === chat.id) || {}).id; items.splice(Math.min(2, items.length), 0, { label:'Safety number', sub:(pid && verified()[pid]) ? 'Verified' : 'Check that nobody is in the middle', fn:() => dlSafety(chat) }); }
      return _os.call(this, title, items); }; return _ms.apply(this, arguments); }; }

  /* ---- 8. AI key stays out of the key file ---- */
  { const _c = KeyBox.collect; KeyBox.collect = function(){ const o = _c.apply(this, arguments); try{ if (o['dl.settings']){ const s = JSON.parse(o['dl.settings']); delete s.customKey; o['dl.settings'] = JSON.stringify(s); } }catch(e){} return o; }; }

  /* ---- 9. Pip Studio: files you can preview, save and zip ---- */
  const EXT = { html:'html', htm:'html', css:'css', js:'js', javascript:'js', jsx:'jsx', ts:'ts', typescript:'ts', tsx:'tsx', json:'json', py:'py', python:'py', md:'md', markdown:'md', svg:'svg', sh:'sh', bash:'sh', java:'java', c:'c', cpp:'cpp', cs:'cs', go:'go', rs:'rs', rust:'rs', php:'php', rb:'rb', sql:'sql', xml:'xml', yaml:'yml', yml:'yml', kt:'kt', swift:'swift', txt:'txt' };
  const DEF = { html:'index.html', css:'style.css', js:'script.js', json:'data.json', py:'main.py', md:'README.md', svg:'image.svg' };
  window.dlStudioMeta = function(lang, code){
    let L = String(lang || '').trim(); let name = ''; const parts = L.split(/\s+/); L = parts[0] || '';
    const mm = L.match(/^([\w+#-]+)[:=](.+)$/); if (mm){ L = mm[1]; name = mm[2]; }
    if (!name && parts[1] && /^[\w./-]+\.[\w]+$/.test(parts[1])) name = parts[1];
    if (!name){ const first = String(code || '').split('\n', 1)[0]; const f = first.match(/(?:file(?:name)?|path)\s*[:=]\s*([\w./-]+\.\w+)/i); if (f) name = f[1]; }
    const lg = L.toLowerCase(); const ext = EXT[lg] || (/<!doctype html|<html[\s>]/i.test(code) ? 'html' : /^\s*<svg[\s>]/i.test(code) ? 'svg' : '');
    return { lang:lg || ext || 'code', ext, name:name.replace(/^\/+/, '') };
  };
  const _frOrig = fmtRich;
  /* rebuild the code box markup after the base renderer: pull info line support in by pre-normalising fences */
  fmtRich = function(raw){
    let n = 0; const metas = [];
    const pre = String(raw == null ? '' : raw).replace(/```([^\n`]*)\n([\s\S]*?)(?:```|$)/g, (m, info, code) => {
      const meta = window.dlStudioMeta(info, code); const tag = '\u0002' + metas.length + '\u0002'; metas.push(meta);
      return '```' + (meta.lang === 'code' ? '' : meta.lang) + '\n' + tag + code + (/```\s*$/.test(m) ? '```' : '');
    });
    let html = _frOrig(pre);
    html = html.replace(/<div class="codebox"><div class="codehead"><span>([^<]*)<\/span>([\s\S]*?)<\/div><pre><code>\u0002(\d+)\u0002/g, (m, lbl, btns, i) => {
      const meta = metas[+i] || { lang:'code', ext:'', name:'' }; const idx = ++n;
      return '<div class="codebox studio" data-lang="' + esc(meta.lang) + '" data-ext="' + esc(meta.ext) + '" data-file="' + esc(meta.name) + '"><div class="codehead"><span class="cf-name">' + esc(meta.name || lbl) + '</span><span class="cf-meta"></span>' + btns + '</div><pre><code>';
    });
    html = html.replace(/\u0002\d+\u0002/g, '');
    if (n >= 2) html += '<div class="studio-bar"><button type="button" class="copy-btn studio-site">' + svgEye() + 'Preview all</button><button type="button" class="copy-btn studio-zip">' + svgDown2() + 'Download all (.zip)</button></div>';
    return html;
  };
  function filesIn(scope){
    const out = []; const used = new Set();
    scope.querySelectorAll('.codebox.studio').forEach(b => {
      const code = b.querySelector('code').textContent; const lang = b.dataset.lang || 'code'; let ext = b.dataset.ext || EXT[lang] || 'txt'; let name = b.dataset.file || '';
      if (!name){ const base = DEF[ext] || ('file.' + ext); name = base; } name = name.replace(/[^\w./-]/g, '_');
      if (used.has(name)){ const m = name.match(/^(.*?)(\.\w+)?$/); let k = 2; while (used.has(m[1] + '-' + k + (m[2] || ''))) k++; name = m[1] + '-' + k + (m[2] || ''); } used.add(name);
      out.push({ name, code, ext, lang });
    }); return out;
  }
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc = (d) => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = crcT[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  window.dlZip = function(files){
    const enc = new TextEncoder(), chunks = [], central = []; let off = 0;
    files.forEach(f => { const nm = enc.encode(f.name), d = enc.encode(f.code), c = crc(d);
      const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, c, true); lh.setUint32(18, d.length, true); lh.setUint32(22, d.length, true); lh.setUint16(26, nm.length, true);
      chunks.push(new Uint8Array(lh.buffer), nm, d);
      const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, c, true); ch.setUint32(20, d.length, true); ch.setUint32(24, d.length, true); ch.setUint16(28, nm.length, true); ch.setUint32(42, off, true);
      central.push(new Uint8Array(ch.buffer), nm); off += 30 + nm.length + d.length; });
    const cs = central.reduce((a, b) => a + b.length, 0); const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cs, true); end.setUint32(16, off, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type:'application/zip' });
  };
  function download(name, blob){ const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); }
  /* build one page out of several files: inline the css and js the html points at */
  function bundle(files){
    const by = {}; files.forEach(f => by[f.name.split('/').pop()] = f);
    const entry = files.find(f => f.ext === 'html' && /(^|\/)index\.html?$/i.test(f.name)) || files.find(f => f.ext === 'html');
    if (!entry) return null; let h = entry.code;
    h = h.replace(/<link[^>]*href=["']?([^"'\s>]+\.css)["']?[^>]*>/gi, (m, u) => { const f = by[u.split('/').pop()]; return f ? '<style>' + f.code.replace(/<\/style/gi, '<\\/style') + '</style>' : m; });
    h = h.replace(/<script([^>]*?)\ssrc=["']?([^"'\s>]+\.js)["']?([^>]*)>\s*<\/script>/gi, (m, a, u, b) => { const f = by[u.split('/').pop()]; return f ? '<script' + a + b + '>' + f.code.replace(/<\/script/gi, '<\\/script') + '<\/script>' : m; });
    return h;
  }
  const ext2type = { html:'text/html', svg:'image/svg+xml', md:'text/html' };
  function pageFor(f){ if (f.ext === 'md') return '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;max-width:720px;margin:24px auto;padding:0 16px;line-height:1.6">' + fmtRich(f.code); if (f.ext === 'svg') return '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">' + f.code; return previewDoc(f.code); }
  function openStudio(title, doc, files){
    closeModal();
    $('#modalRoot').innerHTML = `<div class="overlay" id="ov" style="padding:0;align-items:stretch;justify-content:stretch"><div class="modal studio-pv" role="dialog" aria-label="Preview"><div class="spv-top"><b>${esc(title)}</b><div class="spv-dev" role="group" aria-label="Screen size"><button type="button" data-w="375" class="on">Phone</button><button type="button" data-w="768">Tablet</button><button type="button" data-w="100%">Full</button></div><button class="btn ghost sm" id="spvRel" type="button">Reload</button><button class="btn ghost sm" id="spvTab" type="button">Open in tab</button><button class="icon-btn" id="mClose" style="position:static" aria-label="Close">${svgClose()}</button></div><div class="spv-stage"><iframe id="spvFrame" title="Preview" sandbox="allow-scripts allow-forms allow-popups allow-modals"></iframe></div></div></div>`;
    bindModalClose(); const fr = $('#spvFrame'); const run = () => { fr.srcdoc = ''; setTimeout(() => { fr.srcdoc = doc; }, 30); }; run();
    const setW = (w) => { fr.style.width = /%$/.test(w) ? w : w + 'px'; fr.style.maxWidth = '100%'; }; setW('375');
    $$('.spv-dev button').forEach(b => b.onclick = () => { $$('.spv-dev button').forEach(x => x.classList.toggle('on', x === b)); setW(b.dataset.w); });
    $('#spvRel').onclick = run; $('#spvTab').onclick = () => { const u = URL.createObjectURL(new Blob([doc], { type:'text/html' })); window.open(u, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(u), 60000); };
  }
  document.addEventListener('click', (e) => {
    const t = e.target; const box = t.closest && t.closest('.codebox.studio'); const b = t.closest && t.closest('.studio-site, .studio-zip');
    if (b){ e.stopImmediatePropagation(); e.preventDefault(); const scope = (b.closest('.studio-bar') || b).parentElement; const files = filesIn(scope);
      if (b.classList.contains('studio-zip')){ download('driftline-project.zip', window.dlZip(files)); toast('Saved ' + files.length + ' files as a zip'); return; }
      const doc = bundle(files); if (!doc){ toast('No web page in these files to preview'); return; } openStudio('Preview all', doc, files); return; }
    if (!box) return;
    const sv = t.closest('.save-code'), pv = t.closest('.preview-html');
    if (sv){ e.stopImmediatePropagation(); e.preventDefault(); const f = filesIn(box.parentElement).find(x => x.code === box.querySelector('code').textContent) || { name:(box.dataset.file || ('driftline.' + (box.dataset.ext || 'txt'))), code:box.querySelector('code').textContent }; download(f.name.split('/').pop(), new Blob([f.code], { type:'text/plain;charset=utf-8' })); toast('Saved ' + f.name.split('/').pop()); return; }
    if (pv){ e.stopImmediatePropagation(); e.preventDefault(); const files = filesIn(box.parentElement); const me = files.find(x => x.code === box.querySelector('code').textContent);
      const b2 = (me && me.ext === 'html' && files.length > 1) ? bundle(files.filter(x => x === me || x.ext !== 'html')) : null; openStudio((me && me.name) || 'Preview', b2 || pageFor(me || { ext:'html', code:box.querySelector('code').textContent }), files); return; }
  }, true);
  /* show line counts */
  const _rm2 = renderMessages; renderMessages = function(){ const r = _rm2.apply(this, arguments); try{ document.querySelectorAll('.codebox.studio .cf-meta:empty').forEach(m => { const c = m.closest('.codebox').querySelector('code').textContent; m.textContent = c.split('\n').length + ' lines'; }); }catch(e){} return r; };

  /* ---- 10. look and feel ---- */
  const css = `
.fld-err{color:#d6453d;font-size:12px;font-weight:700;margin-top:4px}.inp.bad{border-color:#d6453d !important}
.sn-grid{display:grid;gap:8px;margin:12px 0;font-variant-numeric:tabular-nums}.sn-row{display:flex;gap:10px;justify-content:center}.sn-row span{font-weight:800;font-size:17px;letter-spacing:.06em;padding:6px 8px;border-radius:10px;background:var(--surface-2,rgba(127,127,127,.12))}
.sn-st{font-size:13px;font-weight:700;color:var(--ink-soft);margin-bottom:6px}.sn-st.ok{color:#2e9e5b}
.codebox.studio{border-radius:14px;overflow:hidden;margin:10px 0;border:1px solid var(--border)}.codebox.studio .codehead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.codebox.studio .cf-name{font-weight:800;margin-right:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}.codebox.studio .cf-meta{font-size:11px;opacity:.65;white-space:nowrap}.codebox.studio pre{max-height:360px;overflow:auto}
.studio-bar{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 2px}
.studio-pv{width:100%;max-width:none;height:100%;max-height:none;border-radius:0;padding:0;overflow:hidden;display:flex;flex-direction:column}
.spv-top{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:calc(10px + env(safe-area-inset-top,0px)) 12px 10px;border-bottom:1px solid var(--border);background:var(--surface)}.spv-top b{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spv-dev{display:flex;border:1px solid var(--border);border-radius:10px;overflow:hidden}.spv-dev button{border:0;background:transparent;padding:6px 10px;font-weight:700;font-size:12px;color:inherit}.spv-dev button.on{background:var(--accent,#7c6cf0);color:#fff}
.spv-stage{flex:1;min-height:0;display:flex;justify-content:center;background:rgba(127,127,127,.14)}.spv-stage iframe{height:100%;border:0;background:#fff;display:block;width:375px}
@media (max-width:820px){#homeScroll .hero p{display:none}#homeScroll .hero{padding-top:14px;padding-bottom:14px}.sn-row span{font-size:15px;padding:5px 6px}}
`;
  const st = document.createElement('style'); st.id = 'dl63css'; st.textContent = css; document.head.appendChild(st);
})();

/* ---------- What's new and help for 6.3 ---------- */
dlWhatsNew = function(){
  closeModal();
  const items = [
    ['Pip Studio', 'When Pip writes code or a web page it now comes as file cards: Preview on phone, tablet or full size, Save each file, or Download all as a .zip. Pip can write long, complete projects file by file.'],
    ['Safety numbers', 'Open a chat, tap the three dots, then Safety number. Compare it with your friend, and mark them as verified. You are warned if it ever changes.'],
    ['Calls that give up cleanly', 'A call that loses its connection for good now ends with a clear message instead of sitting on Poor connection. Ringing also works on iPhone after your first tap, and the caller hears a ringback.'],
    ['Group calls', 'Everyone in a group call now stays in sync, even if one join message gets lost.'],
    ['One connection status', 'The Biscly tile and the top status now always agree.'],
    ['Eddy form', 'A new Eddy says Not saved yet until you save it, and shows the problem right under the Name box.'],
    ['Eddies first on your phone', 'Your Eddies now sit right under the quick buttons. News and weather moved lower.'],
    ['Private AI key', 'Your own AI key is no longer put in your key file or kept for background check-ins.'],
    ['Fonts work offline', 'After the first time you open Driftline, its fonts are saved on your phone.']
  ];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div class="modal-actions"><button class="btn" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal;
};
(function(){
  const add = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  add('Can Pip build websites and apps for me?', 'Yes. Ask Pip for a web page, game or tool. The code arrives as file cards. Tap Preview to try it on phone, tablet or full size, Save to keep a file, or Download all to get every file in one .zip. If a project is long, Pip keeps writing until it is complete.');
  add('What is a safety number?', 'It is a set of numbers made from your key and your friend\'s key. Open a chat, tap the three dots, then Safety number, and compare it with your friend in person or on a call. If it matches on both phones, nobody is in the middle. Tap Mark as verified to remember it.');
  add('Why did my call end by itself?', 'If the connection is lost and does not come back for about half a minute, Driftline ends the call and tells you, so you are not left waiting. Just call again.');
  add('Do the fonts work offline?', 'Yes. The first time you open Driftline online, its fonts are saved on your phone, so later launches look the same without internet.');
})();


/* ===================== v6.3.1: alert actions, test alert, listen together, privacy note, screen-reader live regions ===================== */
(function(){
  /* ---- A. Answer / Decline from the call notification ---- */
  window.__autoCall = null;
  function callAction(a){
    window.__autoCall = { a, t:Date.now() };
    const s = Call.s; if (s && s.phase === 'ringing'){ window.__autoCall = null; if (a === 'answer') Call.accept(); else Call.hangup(); }
  }
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => { const d = e.data || {}; if (d.type === 'call-action' && (d.action === 'answer' || d.action === 'decline')) callAction(d.action); });
  try{ if (new URLSearchParams(location.search).get('answer') === '1'){ window.__autoCall = { a:'answer', t:Date.now() }; history.replaceState(null, '', location.pathname + location.hash); } }catch(e){}
  { const _inc = Call.incoming; Call.incoming = function(){ const r = _inc.apply(this, arguments); const ac = window.__autoCall; const me = this;
      if (ac && Date.now() - ac.t < 30000 && me.s && me.s.phase === 'ringing'){ window.__autoCall = null; setTimeout(() => { if (me.s && me.s.phase === 'ringing'){ if (ac.a === 'answer') me.accept(); else me.hangup(); } }, 400); }
      return r; }; }

  /* ---- B. real test alert in Settings ---- */
  async function testAlert(){
    if (!('Notification' in window)){ toast('This browser cannot show alerts'); return; }
    if (Notification.permission !== 'granted'){ try{ const ok = await edAskNotify(); if (!ok) return; }catch(e){ return; } }
    try{ await DlPush2.enable(); }catch(e){}
    toast('Now switch to another app or lock your phone. A test alert arrives in 8 seconds.');
    setTimeout(async () => {
      try{
        const sealed = await seal(IK.mine(), JSON.stringify({ t:'msg', n:'Driftline test', f:'test', v:0, a:Date.now() }));
        const r = await fetch(SB.url + '/functions/v1/' + SB.fn, { method:'POST', headers:dlSbHdr(), body:JSON.stringify({ to:myPeerId(), kind:'msg', sealed, tok:await sha256hex('dlpush1|' + IK.mine()) }) });
        if (!r.ok) toast('The alert server said no (' + r.status + '). Alerts may not reach you when Driftline is closed.');
        else if (!document.hidden) toast('Sent. Driftline hides alerts while you look at it, so leave the app and try again.');
      }catch(e){ toast('Could not reach the alert server. Check your internet.'); }
    }, 8000);
  }
  window.dlTestAlert = testAlert;
  new MutationObserver(() => {
    const el = document.getElementById('stNotify'); if (!el || document.getElementById('stTestAlert')) return;
    const row = el.closest('label') || el.parentNode; const d = document.createElement('div'); d.style.cssText = 'padding:2px 0 10px';
    d.innerHTML = '<button class="btn ghost sm" id="stTestAlert" type="button">Send a test alert</button><div class="hint" style="font-size:12px;margin-top:4px;opacity:.75">Checks the whole path, so you know alerts will reach you when Driftline is closed.</div>';
    row.after(d); d.querySelector('button').onclick = testAlert;
  }).observe(document.body, { childList:true, subtree:true });

  /* ---- C. privacy note when you start an AI chat ---- */
  { const _sac = setActiveChat; setActiveChat = function(id){ const r = _sac.apply(this, arguments); try{
      const c = state.chats.get(id); if (c && (c.type === 'eddy' || c.type === 'bot')){
        const seen = LS.get('dl.privSeen', {}) || {}; if (!seen[id]){ seen[id] = 1; LS.set('dl.privSeen', seen);
          let host = 'the free AI service (Pollinations)'; try{ if (Settings.provider === 'custom' && Settings.customUrl) host = new URL(Settings.customUrl).hostname; }catch(e){}
          const text = 'Replies are written by ' + host + '. What you type here is sent there, so do not share passwords or private numbers.';
          if (c.type === 'eddy'){ c.messages.unshift({ kind:'system', text, ts:((c.messages[0] && c.messages[0].ts) || Date.now()) - 1 }); renderMessages(); } else toast(text);
        } }
    }catch(e){} return r; }; }

  /* ---- D. screen-reader announcements ---- */
  const live = document.createElement('div'); live.id = 'dlLive'; live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'; document.body.appendChild(live);
  let lastSay = ''; const say = (t) => { if (t && t !== lastSay){ lastSay = t; live.textContent = ''; setTimeout(() => { live.textContent = t; }, 40); } };
  setInterval(() => {
    const s = Call.s; if (s){ const nm = (state.peers.get(s.peerId) || {}).name || 'contact'; say(s.phase === 'ringing' ? 'Incoming ' + (s.kind === 'video' ? 'video' : 'voice') + ' call from ' + nm : s.phase === 'calling' ? 'Calling ' + nm : s.linked ? 'Call connected with ' + nm : 'Connecting the call'); return; }
    const g = GCall.s; if (g){ say('Group call, ' + (g.peers.size + 1) + ' people'); return; } if (lastSay && /call/i.test(lastSay)) say('Call ended');
  }, 1000);
  const fixA11y = () => {
    const m = document.getElementById('messages'); if (m && !m.getAttribute('role')){ m.setAttribute('role', 'log'); m.setAttribute('aria-live', 'polite'); m.setAttribute('aria-relevant', 'additions'); }
    document.querySelectorAll('button:not([aria-label])').forEach(b => { if (b.textContent.trim()) return; const t = b.getAttribute('title') || b.dataset.tip || ''; if (t) b.setAttribute('aria-label', t); });
  };
  let tmo; new MutationObserver(() => { clearTimeout(tmo); tmo = setTimeout(fixA11y, 300); }).observe(document.body, { childList:true, subtree:true }); fixA11y();

  /* ---- E. Listen together (Crayon music and radio, kept in step between two people) ---- */
  const DlListen = {
    s:null, now:null, last:null, mute:0,
    frame(){ return document.getElementById('bandFrame'); },
    toFrame(msg){ const f = this.frame(); if (f && f.contentWindow) try{ f.contentWindow.postMessage(msg, location.origin); }catch(e){} },
    clean(it){ if (!it || !/^https:\/\//.test(String(it.src || ''))) return null; return { k:String(it.k || '').slice(0, 20), id:String(it.id || '').slice(0, 80), title:String(it.title || '').slice(0, 120), sub:String(it.sub || '').slice(0, 120), art:/^https:\/\//.test(String(it.art || '')) ? String(it.art) : '', src:String(it.src) }; },
    send(act, extra){ const s = this.s; if (!s) return; try{ sendToPeer(s.peer, Object.assign({ type:'colisten', act }, extra || {})); }catch(e){} },
    flag(on){ this.toFrame({ dl:'crayon-tog', on:!!on }); },
    end(tell){ if (!this.s) return; if (tell) this.send('end'); this.s = null; this.flag(false); },
    pick(cb){
      const ok = (c) => { const r = c.type === 'direct' && c.peerId && state.peers.get(c.peerId); return !!(r && (directOpen(r) || relayAlive(r))); };
      const act = state.chats.get(state.activeChatId); if (act && ok(act)){ cb(act); return; }
      const list = Array.from(state.chats.values()).filter(ok); if (!list.length){ toast('Open a chat with a friend who is online first'); return; }
      closeModal(); openSheet('Listen together with…', list.map(c => ({ label:c.name, fn:() => cb(c) })));
    },
    ask(){
      if (this.s){ this.end(true); toast('Stopped listening together'); return; }
      const it = this.clean(this.now); if (!it){ toast('Play a song or radio station first, then tap this'); return; }
      this.pick((chat) => { this.s = { peer:chat.peerId, name:chat.name, joined:false }; this.send('invite', { item:it, name:state.profile.name || 'Someone' }); toast('Invitation sent to ' + chat.name); });
    },
    on(peerId, m){
      const rec = state.peers.get(peerId); const nm = (rec && rec.name) || m.name || 'Someone';
      if (m.act === 'invite'){
        const it = this.clean(m.item); if (!it || !Mesh.isContact(peerId)) return;
        if (this.s){ sendToPeer(peerId, { type:'colisten', act:'busy' }); return; }
        edNotify(nm + ' wants to listen together', it.title, { tag:'listen-' + peerId, force:false });
        dlModal(`<h3>${esc(nm)} wants to listen together</h3><p class="desc">${esc(it.title)}${it.sub ? ' · ' + esc(it.sub) : ''}</p><p class="desc">You will both hear the same thing. Play, pause and skipping stay in step.</p><div class="modal-actions"><button class="btn ghost" id="ltNo" type="button">Not now</button><button class="btn" id="ltYes" type="button">Join</button></div>`);
        $('#ltNo').onclick = () => { closeModal(); sendToPeer(peerId, { type:'colisten', act:'no' }); };
        $('#ltYes').onclick = () => { closeModal(); this.s = { peer:peerId, name:nm, joined:true }; this.open(it); sendToPeer(peerId, { type:'colisten', act:'join' }); };
        return;
      }
      const s = this.s; if (!s || s.peer !== peerId) return;
      if (m.act === 'no'){ toast(nm + ' is not able to listen right now'); this.end(false); return; }
      if (m.act === 'busy'){ toast(nm + ' is busy right now'); this.end(false); return; }
      if (m.act === 'end'){ toast(nm + ' stopped listening together'); this.end(false); return; }
      if (m.act === 'join'){ s.joined = true; this.flag(true); toast('Listening together with ' + nm); const l = this.last; if (l) this.send('sync', { p:l.playing, t:l.t + (l.playing ? (Date.now() - l.at) / 1000 : 0) }); return; }
      if (m.act === 'track'){ const it = this.clean(m.item); if (it){ this.mute = Date.now() + 2000; this.toFrame({ dl:'crayon-play', item:it }); } return; }
      this.mute = Date.now() + 1200;
      if (m.act === 'sync') this.toFrame({ dl:'crayon-ctl', act:m.p ? 'play' : 'pause', t:+m.t || 0 });
      else if (m.act === 'play' || m.act === 'pause') this.toFrame({ dl:'crayon-ctl', act:m.act, t:+m.t || 0 });
    },
    open(it){
      try{ const bb = document.querySelector('.band-open'); const ov = document.getElementById('bandOverlay'); if (bb && !(ov && ov.classList.contains('open'))) bb.click(); }catch(e){}
      let n = 0; const go = () => { const f = this.frame(); if (f && f.contentWindow && f.dataset.loaded){ setTimeout(() => { this.mute = Date.now() + 2500; this.toFrame({ dl:'crayon-play', item:it }); this.flag(true); toast('Listening together with ' + (this.s ? this.s.name : 'your friend')); }, n ? 600 : 100); } else if (++n < 20) setTimeout(go, 500); }; go();
    }
  };
  window.addEventListener('message', (e) => {
    const d = e.data; if (e.origin !== location.origin || !d || typeof d.dl !== 'string') return; const f = DlListen.frame(); if (f && e.source !== f.contentWindow) return;
    if (d.dl === 'crayon-now'){ DlListen.now = d.item; if (DlListen.s && DlListen.s.joined && Date.now() > DlListen.mute){ const it = DlListen.clean(d.item); if (it) DlListen.send('track', { item:it }); } }
    else if (d.dl === 'crayon-state'){ DlListen.last = { playing:!!d.playing, t:+d.t || 0, at:Date.now() }; if (DlListen.s && DlListen.s.joined && Date.now() > DlListen.mute) DlListen.send(d.playing ? 'play' : 'pause', { t:+d.t || 0 }); }
    else if (d.dl === 'crayon-together') DlListen.ask();
  });
  { const _hi = handleIncoming; handleIncoming = function(peerId, raw){
      if (typeof raw === 'string' && raw.indexOf('"colisten"') >= 0){ try{ const o = JSON.parse(raw); if (o && o.type === 'colisten'){ DlListen.on(peerId, o); return; } }catch(e){} }
      return _hi.apply(this, arguments); }; }
  Object.assign(window.__dl = window.__dl || {}, { DlListen, callAction });

/* ---------- What's new and help for 6.3.1 ---------- */
dlWhatsNew = function(){
  closeModal();
  const items = [
    ['Listen together', 'Play a song or radio station in Explore, tap the small music button on the player, and pick a friend who is online. You both hear the same thing, and play, pause and skipping stay in step.'],
    ['Answer or decline from the alert', 'The incoming call alert now has Answer and Decline buttons, so you can pick up straight from your lock screen.'],
    ['Test your alerts', 'Settings now has Send a test alert. Leave the app when you tap it and an alert should arrive in a few seconds, so you know closed-app alerts work.'],
    ['Privacy note in AI chats', 'The first time you open an Eddy or Pip, Driftline says which AI service writes the replies and reminds you not to share passwords.'],
    ['Pip Studio', 'Code from Pip comes as file cards with Preview, Save and Download all (.zip).'],
    ['Safety numbers', 'Open a chat, tap the three dots, then Safety number, and compare it with your friend.'],
    ['Calls and groups', 'Dead calls end cleanly, ringing works on iPhone after the first tap, and group calls keep everyone in sync.'],
    ['Messages that wait', 'Messages waiting for a friend to come online are kept for 7 days and sent when you are both back.'],
    ['Easier to use', 'Screen readers now hear new messages and call changes, and the home screen and chat header fit small phones better.']
  ];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div class="modal-actions"><button class="btn" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal;
};
(function(){
  const add = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  add('How do I listen to music with a friend?', 'Open Explore, play a song or radio station, then tap the small music button on the player and choose a friend who is online. They get an invitation. When they join, play, pause and skipping stay in step for both of you. Tap the button again to stop.');
  add('How do I know alerts will reach me when Driftline is closed?', 'Open Settings and tap Send a test alert, then leave the app. An alert should arrive within seconds. If it does not, check that alerts are allowed for Driftline in your phone settings.');
  add('Can I answer a call from the alert?', 'Yes. The incoming call alert has Answer and Decline buttons on Android. On some phones the buttons appear when you pull the alert down.');
  add('Who writes the AI replies?', 'An outside AI service. The free one is Pollinations, or the service of your own key if you added one. What you type in an AI chat is sent there, so do not share passwords or private numbers.');
})();

  /* ---- v6.3.1 polish ---- */
  { const st2 = document.createElement('style'); st2.id = 'dl631css'; st2.textContent = `
@media (max-width:420px){.home-actions{grid-template-columns:1fr 1fr}#haEddy,#haNotify{grid-column:1/-1}.chat-header-actions{gap:4px}.chat-header-actions .icon-btn{width:36px;height:36px}.chat-header .name,.chat-header .sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}
:focus-visible{outline:2px solid var(--accent,#2f6df6);outline-offset:2px;border-radius:8px}
button:not(:disabled):active,.feed-card:active{transform:scale(.98)}
.codebox.studio .cf-meta:empty{display:none}
::selection{background:color-mix(in srgb,var(--accent,#2f6df6) 28%,transparent)}
`; document.head.appendChild(st2); }
})();


/* ===================== v6.4: locked alerts, key reset ===================== */
function dlOldKeys(){ const a = LS.get('dl.ikold', []) || []; const now = Date.now(); return a.filter(x => x && /^[a-f0-9]{32}$/.test(x.k) && x.until > now).map(x => x.k); }
async function dlOldTopics(){ const out = []; for (const k of dlOldKeys()) out.push(await IK.topic(k)); return out; }
async function dlPushHashes(){ const out = []; for (const k of [IK.mine()].concat(dlOldKeys())){ const tok = await sha256hex('dlpush1|' + k); out.push(await sha256hex('dlpush2|' + tok)); } return out.join(','); }
async function dlPushTok(peerId){ const k = IK.of(peerId); return k ? await sha256hex('dlpush1|' + k) : ''; }
async function dlRotateKey(){
  const old = IK.mine(); const list = (LS.get('dl.ikold', []) || []).filter(x => x && x.until > Date.now()); list.push({ k:old, until:Date.now() + 30 * 86400000 }); LS.set('dl.ikold', list);
  const nk = rndHex(16); LS.set('dl.ik', nk);
  const nt = await IK.topic(nk); myInboxTopic = nt;
  Hub.stop('inbox'); Hub.chan('inbox', [nt].concat(await dlOldTopics()), () => String(NETLS.get('dl.hubLast', 0) || '12h'), (m) => onInbox(m)); if (hubOwner) Hub.start('inbox');
  try{ await dlIdbPut('ik', nk); await dlIdbPut('ikold', dlOldKeys()); }catch(e){}
  try{ Pair.fresh(); Pair.publish(true); }catch(e){}
  const ids = Object.keys(LS.get('dl.iks', {}) || {}); let n = 0;
  for (const id of ids){ try{ if (await hubSend(id, JSON.stringify({ type:'rekey', ts:Date.now() }))) n++; }catch(e){} try{ const r = state.peers.get(id); if (r && directOpen(r)) sendToPeer(id, { type:'rekey', ts:Date.now() }); }catch(e){} }
  try{ DlPush2.enable(); }catch(e){}
  return n;
}
(function(){
  { const _hi = handleIncoming; handleIncoming = function(peerId, raw){ if (typeof raw === 'string' && raw.indexOf('"rekey"') >= 0){ try{ const o = JSON.parse(raw); if (o && o.type === 'rekey') return; }catch(e){} } return _hi.apply(this, arguments); }; }
  setTimeout(() => { try{ dlIdbPut('ikold', dlOldKeys()); }catch(e){} try{ if (LS.get('dl.phv', '') !== '1' && Settings.notify && 'Notification' in window && Notification.permission === 'granted'){ LS.set('dl.phv', '1'); DlPush2.enable(); } }catch(e){} }, 6000);
  new MutationObserver(() => {
    const t = document.getElementById('stTestAlert'); if (!t || document.getElementById('stRotate')) return;
    const d = document.createElement('div'); d.style.cssText = 'padding:2px 0 12px';
    d.innerHTML = '<button class="btn ghost sm" id="stRotate" type="button">Reset my connection key</button><div class="hint" style="font-size:12px;margin-top:4px;opacity:.75">Gives you a new private key. Use it if you think someone else got your key.</div>';
    t.closest('div').after(d);
    d.querySelector('button').onclick = () => {
      dlModal('<h3>Reset your connection key?</h3><p class="desc">You get a new private key. Friends who are online or come online in the next 30 days are updated automatically and your chats stay. Your old invite links, QR code and pairing code stop working. Friends who stay offline for over 30 days would need to add you again. Safety numbers will change.</p><div class="modal-actions"><button class="btn ghost" type="button" id="rkNo">Cancel</button><button class="btn" type="button" id="rkYes">Reset key</button></div>');
      $('#rkNo').onclick = closeModal;
      $('#rkYes').onclick = async () => { $('#rkYes').disabled = true; $('#rkYes').textContent = 'Working…'; try{ const n = await dlRotateKey(); closeModal(); toast('New key active. ' + n + (n === 1 ? ' friend' : ' friends') + ' told.'); }catch(e){ closeModal(); toast('Could not reset the key. Try again.'); } };
    };
  }).observe(document.body, { childList:true, subtree:true });
})();


/* ---------- What's new and help for 6.4 ---------- */
dlWhatsNew = function(){
  closeModal();
  const items = [
    ['Only friends can buzz you', 'Alerts to your phone now need a proof that only people who know your key have. Strangers can no longer send you alerts. (Needs the Supabase update that came with this release.)'],
    ['Reset my connection key', 'Settings now has Reset my connection key. Use it if you think someone got your key. Friends are updated automatically and your chats stay.'],
    ['Fonts saved on first visit', 'Driftline now saves its fonts as soon as it is installed, so offline launches look right straight away.'],
    ['Listen together', 'Play music or radio in Explore, tap the music button on the player, and pick a friend. You both hear the same thing.'],
    ['Answer from the alert, test alerts, privacy note', 'Call alerts have Answer and Decline, Settings has Send a test alert, and AI chats tell you which service writes the replies.'],
    ['Pip Studio and safety numbers', 'Pip code comes as file cards with Preview and zip download. Safety numbers are in the chat menu.']
  ];
  $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div class="modal-actions"><button class="btn" id="wnOk" type="button">Got it</button></div></div></div>`;
  $('#mClose').onclick = $('#wnOk').onclick = closeModal;
};
(function(){
  const add = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  add('Can strangers send me alerts?', 'No. Alerts to your phone need a proof that only your friends have, because it is made from your key. Someone who only knows your name cannot buzz you.');
  add('What does Reset my connection key do?', 'It gives you a new private key. Friends who are online, or come online within 30 days, get it automatically and your chats stay. Your old invite link, QR code and pairing code stop working, and safety numbers change. Use it if you think someone else got your key.');
})();

/* ---------- What's new and help for 6.5 ---------- */
(function(){
  const prev = dlWhatsNew;
  dlWhatsNew = function(){
    closeModal();
    const items = [
      ['Shortcuts on your home screen','Press and hold the Driftline icon to jump straight to a new chat or to creating an Eddy.'],
      ['Feels like an app','The back button and back swipe now close pop-ups and screens instead of leaving Driftline. The page no longer bounces or refreshes when you pull down, buttons respond to touch, and a small banner tells you when you go offline or come back.'],
      ['Offline packs','Settings now has Offline packs: download an offline AI, natural voices, voice note listening and a steady emoji style onto your phone. Nothing downloads until you tap Download.'],
      ['50 Eddies to adopt','Forty-four new characters join the starters, each with a voice of their own. There are also sixteen new chat wallpapers, six message sounds and five ringtones.'],
      ['Crayon Library','Riddles, trivia, short stories and jokes that work with no internet.'],
      ['Close buttons stay clear','The X on every pop-up now stays in the corner while you scroll and no longer covers titles or text. Pop-ups, calls and banners also fit small screens better.'],
      ['Get the app, and stay current','The Get the app guide is back with steps for Android, iPhone and computers. New versions now install themselves when you are not in a call or typing.'],
      ['Watch together reaches your friend','Invitations now travel through the secure inbox, so they arrive even when no direct line is open, and they repeat until answered.'],
      ['Dark mode that stays put','Phones that force dark pages no longer recolour Driftline. It follows your own Light, Dark or Auto choice.'],
      ['Roomier chat list on laptop','The chat list now has the whole left side to itself, with the menu, search and New chat buttons kept small at the top. Crayon and web search stay in the menu.'],
      ['More reliable calls','Fixed several ways a call could fail to connect: a call that was repeated while you answered, a connection restarted too early, phones with slightly different clocks, and two people calling each other at once. Message alerts are also sent as high priority so they reach a locked phone sooner.'],
      ['You page, Pip and Create an Eddy','The You page opens with your photo ring, your numbers and a grid of your Eddies. Pip has a bigger welcome, and Create an Eddy has a big preview with colourful trait pills. On wide screens a quick-actions panel appears on the right.'],
      ['Crayon games and player','Crayon Play now has five games: Snake, Memory, Quiz, Slide puzzle and Chess. Tap the mini player to open a big now-playing screen.'],
      ['3D icons','The menus, quick buttons and Crayon card now use soft 3D-style icons. Pip is blue again everywhere.'],
      ['Driftline orange is the new default','The default colour now comes from the Driftline logo. Settings has two colours: Driftline orange and slate. Dark mode was retuned so tiles and text stay readable.'],
      ['3D tiles in Crayon','Crayon Explore now opens with big colourful tiles for Music, Radio, Videos, Read and Play.'],
      ['A friendlier, softer look','Puffy rounded cards, pastel tiles, pill buttons that bounce, bigger bubbles and a bigger typing box, with round Fredoka headings. Nothing was removed.'],
      ['A calmer laptop layout','The laptop view is now two panes instead of three. The menu sits at the top of your chat list, and rows, buttons and bubbles are rounder and softer.'],
      ['Wallpapers fill the whole chat', 'Group and chat wallpapers now cover the entire chat, behind the message box too, and appear straight away.'],
      ['Cleaner chat list and laptop layout', 'Long group names wrap onto two lines instead of being cut off, times line up, and the laptop view is centred and calmer.'],
      ['Steadier Stop and Retry', 'The "taking a while" pill now floats over the chat, no longer makes the page jump, and waits a little longer before it shows.'],
      ['Data saver', 'Settings has a Data saver switch that keeps video calls small. It applies to your next call.']
    ];
    $('#modalRoot').innerHTML = `<div class="overlay" id="ov"><div class="modal"><button class="icon-btn close-x" id="mClose" aria-label="Close">${svgClose()}</button><h3>What's new in Driftline ${esc(APP_VERSION)}</h3>${items.map(i => `<div class="wn"><b>${esc(i[0])}</b><span>${esc(i[1])}</span></div>`).join('')}<div class="modal-actions"><button class="btn" id="wnOk">Got it</button></div></div></div>`;
    $('#mClose').onclick = $('#wnOk').onclick = closeModal;
    try{ bindModalClose(); }catch(e){}
  };
  const add = (q, a) => { const i = FAQ_ITEMS.findIndex(x => x.q === q); if (i >= 0) FAQ_ITEMS[i].a = a; else FAQ_ITEMS.push({ q, a }); };
  add('What does Data saver do?', 'It keeps video calls small by using a lower resolution and 15 frames a second. Turn it on in Settings. It applies to calls you start or answer after turning it on.');
  add('Are my chats used to train AI?', 'No. Your chats stay on your device and are never used to train anything. Driftline has no ads and no tracking.');
})();

/* ===== v6.5: whole-pane wallpaper, clean rows, laptop layout ===== */
(function(){
  const css = `
/* wallpaper paints the whole chat pane, so it sits behind the composer too */
#chatMain.has-wall{ background-repeat:no-repeat; background-size:cover; background-position:center; }
#chatMain.has-wall .msgs-wrap, #chatMain.has-wall .messages, #chatMain.has-wall .composer, #chatMain.has-wall .typing-note, #chatMain.has-wall .eddy-bar{ background:transparent !important; }
#chatMain.has-wall .bg-icon{ display:none; }
#chatMain.has-wall .composer{ padding-top:8px; }
#chatMain.has-wall .composer-inner{ background:var(--surface); box-shadow:0 4px 18px rgba(0,0,0,.14); }
.messages.chat-bg-custom{ background:transparent !important; }
/* rows: readable names, steady time column */
.chat-row .row-top{ gap:8px; align-items:baseline; }
.chat-row .row-top .name{ white-space:normal; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; word-break:break-word; line-height:1.25; }
.chat-row .row-top .time{ flex:none; min-width:max-content; padding-left:6px; font-variant-numeric:tabular-nums; white-space:nowrap; align-self:flex-start; padding-top:2px; }
.chat-row .row-top .preview{ white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.chat-row .avatar{ flex:none; }
/* laptop */
@media (min-width:901px){
  #app{ grid-template-columns:76px clamp(300px,24vw,360px) minmax(0,1fr); }
  .pill-btn{ border:1px solid var(--border); background:var(--surface-2); color:var(--ink); }
  .pill-btn:hover{ background:var(--accent-soft); border-color:color-mix(in srgb,var(--accent) 45%,var(--border)); color:var(--accent); }
  .my-status{ border:1px solid var(--border); background:var(--surface-2); }
  #chatMain .chat-header{ padding-left:max(22px, calc((100% - 900px) / 2)); padding-right:max(22px, calc((100% - 900px) / 2)); }
  #chatMain .messages{ padding-left:max(26px, calc((100% - 900px) / 2)); padding-right:max(26px, calc((100% - 900px) / 2)); }
  #chatMain .composer, #chatMain .typing-note{ padding-left:max(22px, calc((100% - 900px) / 2)); padding-right:max(22px, calc((100% - 900px) / 2)); }
  #chatMain .jump-btn{ right:max(22px, calc((100% - 900px) / 2)); }
}
`;
  const st = document.createElement('style'); st.id = 'dl65css'; st.textContent = css; document.head.appendChild(st);

  function wallCss(chat){
    const w = (typeof dlWallGet === 'function') ? dlWallGet(chat.id) : null;
    if (w){
      if (w.u) return 'linear-gradient(rgba(0,0,0,.18),rgba(0,0,0,.18)), center/cover no-repeat url(' + w.u + ')';
      const p = WALLS[w.i]; if (p && p[1]) return p[1];
    }
    if (chat.type === 'group'){
      const g = (chat.gsMine && (chat.gsMine.bg !== 'none' || chat.gsMine.bgImg)) ? chat.gsMine : chat.gs;
      const c = (typeof gsBgCss === 'function') ? gsBgCss(g) : '';
      if (c) return c;
    }
    return '';
  }
  function paint(){
    const main = document.getElementById('chatMain'); if (!main) return;
    const box = document.getElementById('messages'); if (box){ box.style.background = ''; box.classList.remove('chat-bg-custom'); }
    const chat = state.view === 'chat' ? state.chats.get(state.activeChatId) : null;
    const css = chat ? wallCss(chat) : '';
    const sig = chat ? chat.id + '|' + css.length + '|' + css.slice(0, 60) : '';
    if (main.dataset.wallSig === sig) return;
    main.dataset.wallSig = sig;
    main.style.background = css || '';
    main.classList.toggle('has-wall', !!css);
  }
  window.dlPaintWall = paint;
  dlWallApply = paint;            /* the old 500 ms timer now calls the new painter */
  const _rm = renderMessages;
  renderMessages = function(){ const r = _rm.apply(this, arguments); try{ paint(); }catch(e){} return r; };
  const _rc = renderChatMain;
  renderChatMain = function(){ const m = document.getElementById('chatMain'); if (m){ delete m.dataset.wallSig; } const r = _rc.apply(this, arguments); try{ paint(); }catch(e){} return r; };
  const _w = dlWallSet;
  dlWallSet = function(id, v){ _w.apply(this, arguments); const m = document.getElementById('chatMain'); if (m) delete m.dataset.wallSig; paint(); };
})();
/* ---- data saver: caps call video, honest and local ---- */
(function(){
  const on = () => { try{ return localStorage.getItem('dl.saver') === '1'; }catch(e){ return false; } };
  try{
    const md = navigator.mediaDevices; if (md && md.getUserMedia && !md.__dlSaver){
      const g = md.getUserMedia.bind(md); md.__dlSaver = 1;
      md.getUserMedia = function(c){ try{ if (on() && c && c.video){ const v = c.video === true ? {} : Object.assign({}, c.video); v.width = { ideal:320, max:480 }; v.height = { ideal:240, max:360 }; v.frameRate = { ideal:15, max:20 }; c = Object.assign({}, c, { video:v }); } }catch(e){} return g(c); };
    }
  }catch(e){}
  new MutationObserver(() => {
    const el = document.getElementById('stTestAlert'); if (!el || document.getElementById('stSaverCard')) return;
    const d = document.createElement('div'); d.id = 'stSaverCard'; d.style.cssText = 'padding:10px 0 12px';
    d.innerHTML = '<label style="display:flex;align-items:center;gap:10px;cursor:pointer"><input type="checkbox" id="stSaver"' + (on() ? ' checked' : '') + '><span><b>Data saver</b><br><span style="font-size:12px;opacity:.75">Keeps video calls small (low resolution, 15 frames a second). Takes effect on your next call.</span></span></label><div class="hint" style="font-size:12px;margin-top:10px;opacity:.75">Your chats stay on your device and are never used to train anything. Driftline has no ads and no tracking.</div>';
    el.parentNode.after(d);
    d.querySelector('#stSaver').onchange = e => { try{ localStorage.setItem('dl.saver', e.target.checked ? '1' : '0'); }catch(x){} toast(e.target.checked ? 'Data saver on' : 'Data saver off'); };
  }).observe(document.body, { childList:true, subtree:true });
})();

/* ===== v6.6: two-pane laptop, softer visuals ===== */
(function(){
  const css = `
:root{ --font-display:'Fredoka','Baloo 2','Nunito','Segoe UI Rounded',ui-rounded,system-ui,sans-serif; }
h1,h2,h3,.sidebar-head h1,.view-head h2{ letter-spacing:-.2px; }
/* softer, rounder surfaces on every screen size */
.chat-row{ margin:3px 10px; padding:10px 12px; border-radius:18px; }
.chat-row:hover{ background:var(--surface-2); }
.chat-row.active{ background:var(--accent-soft); box-shadow:none; }
.chat-row .avatar{ width:48px; height:48px; border-radius:50%; }
.bubble{ border-radius:20px; box-shadow:0 1px 3px rgba(20,30,70,.08); }
.composer-inner{ border-radius:999px; }
.modal{ border-radius:26px; }
.btn{ border-radius:999px; }
.side-search, .name-field, .my-status{ border-radius:999px; }
.pill-btn, .my-status{ border:1px solid var(--border) !important; background:var(--surface-2) !important; min-height:44px; }
.chat-list > *, #chatList > *{ min-width:0; }
/* two panes on laptop: the old icon rail becomes a tab strip inside the list column */
@media (min-width:701px){
  #app{ grid-template-columns:clamp(320px,26vw,380px) minmax(0,1fr); }
  .side-tabs{ display:none; }
  .sidebar > .rail{ display:flex; flex-direction:row; align-items:stretch; justify-content:space-between; gap:2px; padding:4px; margin:0 14px 10px; border:0; border-radius:18px; background:var(--surface-2); height:auto; width:auto; }
  .sidebar > .rail .rail-spacer{ display:none; }
  .sidebar-head-row .rail-logo{ width:36px; height:36px; margin:0 8px 0 0; flex:none; }
  .sidebar-head-row{ align-items:center; flex-wrap:nowrap; gap:6px; }
  .sidebar-head-row h1{ font-size:calc(23px * var(--fs,1)); flex:1 1 auto; white-space:nowrap; }
  .sidebar-head-row .head-actions{ flex:none; gap:4px; margin-left:auto; flex-wrap:nowrap; }
  .sidebar-head-row .head-actions .icon-btn, .sidebar-head-row .head-actions .avatar-btn{ width:36px; height:36px; min-width:36px; min-height:36px; }
  .sidebar > .rail .rail-btn{ flex:1 1 0; width:auto; min-width:0; padding:7px 0 5px; border-radius:14px; gap:3px; }
  .sidebar > .rail .rail-btn .rl{ font-size:10.5px; }
  .sidebar > .rail .rail-btn.active{ background:var(--surface); box-shadow:0 1px 5px rgba(20,30,70,.14); }
  .sidebar > .rail .rail-btn.active::before{ display:none; }
}
@media (min-width:901px){
  #app{ grid-template-columns:clamp(320px,26vw,380px) minmax(0,1fr); }
}
@media (max-width:700px){ .sidebar > .rail{ display:none; } .sidebar-head-row .rail-logo{ display:none; } }
`;
  const st = document.createElement('style'); st.id = 'dl66css'; st.textContent = css; document.head.appendChild(st);
  try{
    const rail = document.querySelector('.rail'), head = document.querySelector('.sidebar .sidebar-head');
    if (rail && head && rail.parentNode !== head.parentNode || (rail && head && !rail.closest('.sidebar'))) head.after(rail);
    const lg = rail && rail.querySelector('.rail-logo'), row = document.querySelector('.sidebar-head-row'); if (lg && row){ row.insertBefore(lg, row.firstChild); }
  }catch(e){}
})();

/* ===== v6.7: friendly soft-3D look ===== */
(function(){
  const css = `
:root{ --font-heading:'Fredoka','Baloo 2','Nunito',ui-rounded,system-ui,sans-serif; --font-display:'Fredoka','Baloo 2','Nunito',ui-rounded,system-ui,sans-serif; --font-body:'Nunito','Segoe UI',ui-rounded,system-ui,sans-serif;
  --clay:0 10px 24px rgba(30,60,140,.12), inset 0 2px 0 rgba(255,255,255,.85), inset 0 -3px 0 rgba(30,60,140,.05);
  --p1:#E6F0FF; --p2:#FFEFD9; --p3:#FFE3EC; --p4:#DDF6EA; --p5:#EEE5FF; }
body{ font-family:var(--font-body); }
h1,h2,h3,h4,.name,.nm,.view-head h2,.sidebar-head h1{ font-family:var(--font-display); font-weight:600; }
/* puffy cards and pill buttons everywhere */
.ed-card,.home-actions button,.card,.panel,.modal{ border-radius:28px; box-shadow:var(--clay); border-color:transparent; }
.ed-card{ transition:transform .2s var(--ease), box-shadow .2s; } .ed-card:hover{ transform:translateY(-4px); }
.btn,.pill-btn,button.btn{ border-radius:999px; min-height:44px; font-weight:800; transition:transform .12s; }
.btn.primary,.ed-card .btn.primary{ background:linear-gradient(180deg,#FF9A3D,#F26A0F); color:#fff; border:0; box-shadow:0 6px 14px rgba(242,106,15,.35), inset 0 2px 0 rgba(255,255,255,.35); }
.btn:active,.pill-btn:active,.icon-btn:active,.rail-btn:active,#tabBar button:active{ transform:scale(.93); }
.icon-btn{ min-width:44px; min-height:44px; }
.home-actions button{ padding:18px; min-height:84px; }
.home-actions button:nth-child(4n+1){ background:var(--p1); } .home-actions button:nth-child(4n+2){ background:var(--p2); } .home-actions button:nth-child(4n+3){ background:var(--p3); } .home-actions button:nth-child(4n+4){ background:var(--p4); }
.home-actions button b{ font-family:var(--font-display); font-size:calc(16px*var(--fs,1)); }
/* chat rows: pastel cards like the mockup */
.chat-row{ min-height:68px; box-shadow:0 2px 0 rgba(30,60,140,.04); }
.chat-row:nth-child(5n+1){ background:var(--p3); } .chat-row:nth-child(5n+2){ background:var(--p1); } .chat-row:nth-child(5n+3){ background:var(--p2); } .chat-row:nth-child(5n+4){ background:var(--p5); } .chat-row:nth-child(5n+5){ background:var(--p4); }
.chat-row.active{ background:var(--accent-soft); outline:2px solid var(--accent); }
html[data-theme="dark"] .chat-row, html.dark .chat-row{ background:var(--surface-2) !important; }
/* big round bubbles and typing box */
.bubble{ border-radius:24px; font-size:calc(16px*var(--fs,1)); line-height:1.4; padding:11px 16px; }
.composer-inner{ min-height:56px; box-shadow:var(--clay); }
.composer-inner textarea,.composer-inner input{ font-size:calc(16px*var(--fs,1)); }
/* phone bottom bar: big round icons, active pill */
@media (max-width:700px){
  .view-head .icon-btn, .sidebar-head .icon-btn{ min-width:38px; min-height:38px; width:38px; height:38px; }
  .view-head .head-actions, .sidebar-head .head-actions{ gap:5px; flex:none; }
  .view-head h2, .sidebar-head h1{ min-width:0; }
  #tabBar{ border-radius:28px 28px 0 0; padding-top:8px; box-shadow:0 -8px 24px rgba(30,60,140,.12); }
  #tabBar button{ min-height:56px; font-size:12px; border-radius:20px; }
  #tabBar button svg,#tabBar button img{ width:28px; height:28px; }
  #tabBar button.on{ background:var(--accent-soft); }
}
/* laptop sidebar menu: big icon buttons */
@media (min-width:701px){
  .sidebar > .rail{ padding:6px; border-radius:24px; }
  .sidebar > .rail .rail-btn{ padding:10px 0 8px; border-radius:18px; min-height:56px; }
  .sidebar > .rail .rail-btn svg{ width:24px; height:24px; }
  .sidebar > .rail .rail-btn .rl{ font-size:11px; }
  .sidebar > .rail .rail-btn.active{ background:var(--accent); color:#fff; box-shadow:0 6px 14px rgba(30,100,255,.35); }
  #chatMain .chat-header{ min-height:76px; }
}

/* dark mode: pastel tiles and hero follow the dark surfaces so text stays readable */
html[data-theme="dark"]{ --accent:color-mix(in srgb,var(--accent-base) 90%,#fff);
  --p1:color-mix(in srgb,#3B8BFF 24%,var(--surface)); --p2:color-mix(in srgb,#FFA23A 22%,var(--surface)); --p3:color-mix(in srgb,#FF4FA3 22%,var(--surface)); --p4:color-mix(in srgb,#2EC4B6 22%,var(--surface)); --p5:color-mix(in srgb,#9B6BFF 24%,var(--surface)); }
html[data-theme="dark"] .hero{ background:radial-gradient(900px 340px at 88% -12%, color-mix(in srgb,var(--accent-base) 55%,#000), transparent 62%), linear-gradient(135deg, color-mix(in srgb,var(--accent-base) 55%,#000), var(--accent-base) 70%, color-mix(in srgb,var(--accent-base) 85%,#fff)) !important; }
html[data-theme="dark"] .home-actions button, html[data-theme="dark"] .ed-card{ color:var(--ink); }
html[data-theme="dark"] .home-actions button span{ color:var(--ink-soft); }
html[data-theme="dark"] .composer-inner{ box-shadow:0 8px 20px rgba(0,0,0,.35); }
@keyframes dlRise{ from{ opacity:0; transform:translateY(10px); } to{ opacity:1; transform:none; } }
.ed-card,.home-actions button{ animation:dlRise .35s var(--ease) both; }
@media (prefers-reduced-motion:reduce){ .ed-card,.home-actions button,.chat-row{ animation:none; } }
`;
  const st = document.createElement('style'); st.id = 'dl67css'; st.textContent = css; document.head.appendChild(st);
})();

/* ===== v6.9: 3D clay icon set + mockup look ===== */
(function(){
  const G = (id,a,b) => `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
  const shine = id => `<radialGradient id="${id}s" cx="30%" cy="22%" r="70%"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></radialGradient>`;
  const wrap = (id, defs, body) => `<svg class="clay-i" viewBox="0 0 48 48" aria-hidden="true"><defs>${defs}${shine(id)}</defs><g filter="">${body}</g></svg>`;
  const ICONS = {
    home: wrap('h', G('ha','#FFB347','#F26A0F'), '<path d="M6 23L24 7l18 16v17a3 3 0 01-3 3H9a3 3 0 01-3-3z" fill="#FFE8C9"/><path d="M3 24L24 5l21 19-4 4L24 13 7 28z" fill="url(#ha)"/><rect x="19" y="28" width="10" height="15" rx="4" fill="#2B6BFF"/><path d="M6 23L24 7l18 16v17a3 3 0 01-3 3H9a3 3 0 01-3-3z" fill="url(#hs)"/>'),
    chats: wrap('c', G('ca','#5AA2FF','#1D5BFF'), '<path d="M8 8h32a5 5 0 015 5v18a5 5 0 01-5 5H22l-10 8v-8H8a5 5 0 01-5-5V13a5 5 0 015-5z" fill="url(#ca)"/><path d="M8 8h32a5 5 0 015 5v18a5 5 0 01-5 5H22l-10 8v-8H8a5 5 0 01-5-5V13a5 5 0 015-5z" fill="url(#cs)"/><g fill="#fff"><circle cx="16" cy="22" r="3.2"/><circle cx="24" cy="22" r="3.2"/><circle cx="32" cy="22" r="3.2"/></g>'),
    biscly: wrap('b', G('ba','#FFC27A','#E97410'), '<circle cx="24" cy="25" r="19" fill="url(#ba)"/><circle cx="24" cy="25" r="19" fill="url(#bs)"/><g fill="#7A3B08"><circle cx="17" cy="21" r="2.6"/><circle cx="31" cy="21" r="2.6"/></g><path d="M16 30q8 8 16 0" stroke="#7A3B08" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="12" cy="29" r="3" fill="#FF8F70" opacity=".6"/><circle cx="36" cy="29" r="3" fill="#FF8F70" opacity=".6"/>'),
    explore: wrap('e', G('ea','#7BB6FF','#2B5BFF'), '<circle cx="24" cy="24" r="20" fill="url(#ea)"/><circle cx="24" cy="24" r="15" fill="#F4F8FF"/><path d="M33 15L27 27 15 33l6-12z" fill="#F26A0F"/><path d="M33 15L27 27 21 21z" fill="#FF9A3D"/><circle cx="24" cy="24" r="2.6" fill="#1D2B6B"/><circle cx="24" cy="24" r="20" fill="url(#es)"/>'),
    you: wrap('y', G('ya','#6FB0FF','#2A63F0'), '<circle cx="24" cy="15" r="9.5" fill="url(#ya)"/><path d="M5 43c0-11 8-17 19-17s19 6 19 17a3 3 0 01-3 3H8a3 3 0 01-3-3z" fill="url(#ya)"/><circle cx="24" cy="15" r="9.5" fill="url(#ys)"/><path d="M5 43c0-11 8-17 19-17s19 6 19 17a3 3 0 01-3 3H8a3 3 0 01-3-3z" fill="url(#ys)"/>'),
    create: wrap('n', G('na','#FFB347','#F26A0F'), '<circle cx="24" cy="24" r="20" fill="url(#na)"/><circle cx="24" cy="24" r="20" fill="url(#ns)"/><path d="M24 14v20M14 24h20" stroke="#fff" stroke-width="5.5" stroke-linecap="round"/>'),
    search: wrap('s', G('sa','#7BB6FF','#2B5BFF'), '<circle cx="21" cy="21" r="14" fill="#EAF2FF" stroke="url(#sa)" stroke-width="6"/><path d="M32 32l10 10" stroke="#F26A0F" stroke-width="7" stroke-linecap="round"/><circle cx="21" cy="21" r="11" fill="url(#ss)"/>'),
    group: wrap('g', G('ga','#FFB347','#F26A0F'), '<circle cx="16" cy="17" r="7" fill="url(#ga)"/><circle cx="32" cy="17" r="7" fill="url(#ga)"/><path d="M3 38c0-8 5-12 13-12s13 4 13 12a2 2 0 01-2 2H5a2 2 0 01-2-2zM19 38c0-8 5-12 13-12s13 4 13 12a2 2 0 01-2 2H21a2 2 0 01-2-2z" fill="url(#ga)"/>'),
    bell: wrap('l', G('la','#FFD36B','#F5A100'), '<path d="M24 5c-8 0-13 6-13 14v8l-4 6h34l-4-6v-8c0-8-5-14-13-14z" fill="url(#la)"/><path d="M24 5c-8 0-13 6-13 14v8l-4 6h34l-4-6v-8c0-8-5-14-13-14z" fill="url(#ls)"/><path d="M18 38a6 6 0 0012 0z" fill="#E08A00"/>'),
    crayon: wrap('k', G('ka','#C98BFF','#6A35E8'), '<path d="M14 18l10-12 10 12v22a3 3 0 01-3 3H17a3 3 0 01-3-3z" fill="url(#ka)"/><path d="M14 18l10-12 10 12v22a3 3 0 01-3 3H17a3 3 0 01-3-3z" fill="url(#ks)"/><g fill="#fff"><circle cx="20" cy="28" r="3"/><circle cx="28" cy="28" r="3"/></g><circle cx="20" cy="28" r="1.3" fill="#2A1466"/><circle cx="28" cy="28" r="1.3" fill="#2A1466"/><path d="M20 35q4 3 8 0" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>'),
  };
  let uid = 0;
  const icon = k => ICONS[k].replace(/id="(\w+)"/g, (m,i)=>`id="${i}${uid}"`).replace(/url\(#(\w+)\)/g, (m,i)=>`url(#${i}${uid})`).replace(/^/, '') + (uid++ ? '' : '');
  const fresh = k => { uid++; return ICONS[k].replace(/id="(\w+)"/g, (m,i)=>`id="${i}_${uid}"`).replace(/url\(#(\w+)\)/g, (m,i)=>`url(#${i}_${uid})`); };
  window.dlClay = fresh;

  const css = `
.clay-i{ width:28px; height:28px; display:block; flex:none; filter:drop-shadow(0 3px 3px rgba(30,50,120,.25)); }
#tabBar button .clay-i, .rail-btn .clay-i{ filter:grayscale(.85) opacity(.7) drop-shadow(0 2px 2px rgba(30,50,120,.15)); transition:filter .2s, transform .2s; }
#tabBar button.on .clay-i, .rail-btn.active .clay-i{ filter:drop-shadow(0 4px 4px rgba(30,50,120,.3)); transform:translateY(-1px) scale(1.08); }
#tabBar button{ font-weight:800; }
.sidebar > .rail .rail-btn.active{ background:var(--accent-soft) !important; color:var(--accent) !important; box-shadow:none !important; }
.home-actions button{ flex-direction:row !important; align-items:center; gap:12px !important; background:var(--surface) !important; }
.home-actions button .clay-i{ width:44px; height:44px; }
.home-actions button > span.hat{ display:flex; flex-direction:column; gap:2px; min-width:0; }
.band-btn{ background:linear-gradient(120deg,#C06BFF,#5B6CFF 55%,#3FA9FF) !important; border:0 !important; color:#fff !important; border-radius:28px !important; box-shadow:0 14px 28px -10px rgba(91,108,255,.7), inset 0 2px 0 rgba(255,255,255,.4) !important; min-height:84px; }
.band-btn *{ color:#fff !important; }
.band-btn .clay-i{ width:52px; height:52px; }
.explore-btn{ border-radius:28px !important; }
.cp-title,.view-head h2{ font-size:calc(34px * var(--fs,1)); }
`;
  const st = document.createElement('style'); st.id = 'dl69css'; st.textContent = css; document.head.appendChild(st);

  const MAP_TAB = { home:'home', chats:'chats', biscly:'biscly', crayon:'explore', settings:'you' };
  const MAP_NAV = { chats:'chats', biscly:'biscly', explore:'explore', crayon:'crayon', home:'home', create:'create', search:'search', settings:'you' };
  function swap(btn, key){ if (!ICONS[key] || btn.dataset.clay === key) return; const old = btn.querySelector('svg:not(.clay-i)'); if (!old) return; const tmp = document.createElement('span'); tmp.innerHTML = fresh(key); old.replaceWith(tmp.firstChild); btn.dataset.clay = key; }
  function run(){
    document.querySelectorAll('#tabBar button[data-tb]').forEach(b => swap(b, MAP_TAB[b.dataset.tb]));
    document.querySelectorAll('.rail-btn[data-nav]').forEach(b => swap(b, MAP_NAV[b.dataset.nav]));
    const ha = { haChat:'chats', haGroup:'group', haEddy:'create', haNotify:'bell' };
    Object.keys(ha).forEach(id => { const b = document.getElementById(id); if (!b || b.dataset.clay) return; b.dataset.clay = '1'; const t = document.createElement('span'); t.innerHTML = fresh(ha[id]); const txt = document.createElement('span'); txt.className = 'hat'; while (b.firstChild) txt.appendChild(b.firstChild); b.append(t.firstChild, txt); });
    const cb = document.querySelector('.band-btn'); if (cb && !cb.dataset.clay){ cb.dataset.clay = '1'; const t = document.createElement('span'); t.innerHTML = fresh('crayon'); cb.insertBefore(t.firstChild, cb.firstChild); const oi = cb.querySelector('.band-btn-icon'); if (oi) oi.remove(); }
  }
  new MutationObserver(run).observe(document.body, { childList:true, subtree:true });
  run();
})();

/* ===== v7.0: Pip page, Create an Eddy, You page, laptop side panel ===== */
(function(){
  const css = `
.pip-welcome .big svg{ width:168px !important; height:168px !important; filter:drop-shadow(0 18px 18px rgba(29,91,255,.35)); animation:pipFloat 4s ease-in-out infinite; }
@keyframes pipFloat{ 0%,100%{ transform:translateY(0); } 50%{ transform:translateY(-8px); } }
.pip-welcome h2{ font-size:calc(30px * var(--fs,1)); }
.pip-welcome{ background:var(--surface); border-radius:32px; padding:20px 18px 22px; box-shadow:var(--clay); max-width:480px; }
.pip-chips{ display:flex; flex-wrap:wrap; gap:8px; justify-content:center; margin-top:14px; }
.pip-chip{ border-radius:999px !important; min-height:44px; padding:0 16px; font-weight:800; background:var(--p1) !important; border:0 !important; box-shadow:var(--clay); }
.pip-chip:nth-child(2){ background:var(--p4) !important; } .pip-chip:nth-child(3){ background:var(--p2) !important; }
@media (prefers-reduced-motion:reduce){ .pip-welcome .big svg{ animation:none; } }
/* Create an Eddy */
.av-edit{ flex-direction:column; align-items:center; gap:14px; text-align:center; }
.av-edit #cvAv{ transform:scale(1.9); margin:36px 0 34px; filter:drop-shadow(0 14px 16px rgba(30,60,140,.3)); }
.tags .tag-btn{ min-height:44px; padding:0 16px; border-radius:999px; font-weight:800; border:0; background:var(--p1); box-shadow:var(--clay); }
.tags .tag-btn:nth-child(5n+2){ background:var(--p2); } .tags .tag-btn:nth-child(5n+3){ background:var(--p5); } .tags .tag-btn:nth-child(5n+4){ background:var(--p4); } .tags .tag-btn:nth-child(5n+5){ background:var(--p3); }
.tags .tag-btn.on{ background:linear-gradient(180deg,#FF9A3D,#F26A0F) !important; color:#fff; }
#cvSaveTop{ min-height:48px; padding:0 22px; font-size:calc(16px*var(--fs,1)); }
/* You page */
#dlYou{ margin:0 0 18px; padding:20px; border-radius:32px; background:var(--surface); box-shadow:var(--clay); }
#dlYou .yt{ display:flex; align-items:center; gap:16px; }
#dlYou .ring{ flex:none; width:104px; height:104px; padding:5px; border-radius:50%; background:conic-gradient(from 200deg,#FF9A3D,#F26A0F,#FF5C9A,#6A6BFF,#3FA9FF,#FF9A3D); }
#dlYou .ring > *{ width:100% !important; height:100% !important; border-radius:50%; border:4px solid var(--surface); box-sizing:border-box; overflow:hidden; }
#dlYou h2{ margin:0; font-size:calc(30px*var(--fs,1)); line-height:1.1; word-break:break-word; }
#dlYou .yt p{ margin:4px 0 8px; color:var(--ink-soft); }
#dlYou .nums{ display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin:18px 0 14px; text-align:center; }
#dlYou .nums b{ display:block; font-family:var(--font-display); font-size:calc(28px*var(--fs,1)); color:var(--accent); }
#dlYou .nums span{ font-size:calc(12.5px*var(--fs,1)); color:var(--ink-soft); font-weight:700; }
#dlYou .gridh{ font-family:var(--font-display); font-weight:600; font-size:calc(18px*var(--fs,1)); margin:6px 2px 10px; }
#dlYou .egrid{ display:grid; grid-template-columns:repeat(3,1fr); gap:10px; }
#dlYou .eg{ aspect-ratio:1; border:0; border-radius:22px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; padding:8px; font:inherit; font-weight:800; font-size:calc(13px*var(--fs,1)); color:var(--ink); background:var(--p1); box-shadow:var(--clay); cursor:pointer; min-width:0; }
#dlYou .eg:nth-child(5n+2){ background:var(--p3); } #dlYou .eg:nth-child(5n+3){ background:var(--p2); } #dlYou .eg:nth-child(5n+4){ background:var(--p4); } #dlYou .eg:nth-child(5n+5){ background:var(--p5); }
#dlYou .eg span{ max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#dlYou .eg.add{ background:linear-gradient(180deg,#FF9A3D,#F26A0F); color:#fff; font-size:34px; }
/* laptop side panel, only on wide screens */
#dlPanel{ display:none; }
@media (min-width:1500px){
  #app{ grid-template-columns:clamp(320px,22vw,380px) minmax(0,1fr) 320px !important; }
  #dlPanel{ display:flex; flex-direction:column; gap:14px; padding:20px 16px; overflow:auto; border-left:1px solid var(--border); background:var(--surface); }
  #dlPanel h3{ margin:0 4px; font-size:calc(20px*var(--fs,1)); }
  #dlPanel .pc{ border-radius:26px; padding:16px; background:var(--p1); box-shadow:var(--clay); }
  #dlPanel .pc.pip{ background:var(--p4); } #dlPanel .pc b{ font-family:var(--font-display); font-size:calc(17px*var(--fs,1)); display:block; margin-bottom:4px; }
  #dlPanel .pc p{ margin:0 0 10px; color:var(--ink-soft); font-size:calc(13.5px*var(--fs,1)); line-height:1.45; }
  #dlPanel .qa{ display:flex; align-items:center; gap:12px; width:100%; min-height:60px; padding:8px 14px; border:0; border-radius:22px; background:var(--surface-2); font:inherit; font-weight:800; color:var(--ink); cursor:pointer; text-align:left; }
  #dlPanel .qa .clay-i{ width:38px; height:38px; }
}
`;
  const st = document.createElement('style'); st.id = 'dl70css'; st.textContent = css; document.head.appendChild(st);

  /* You page */
  const _rs = edRenderSettings;
  edRenderSettings = function(main){
    const r = _rs.apply(this, arguments);
    try{
      const inner = main && main.querySelector('.view-inner'); if (!inner || inner.querySelector('#dlYou')) return r;
      const eds = EDS.list.slice().sort((a,b) => (b.updated||0) - (a.updated||0));
      const chats = [...state.chats.values()];
      const sent = chats.reduce((n,c) => n + (c.messages || []).filter(m => m.mine).length, 0);
      const name = state.profile.name || 'You';
      const card = document.createElement('section'); card.id = 'dlYou';
      card.innerHTML = `<div class="yt"><div class="ring">${avatarInner ? `<div class="avatar" style="display:flex;align-items:center;justify-content:center">${avatarInner(name, state.profile.avatarUrl, false)}</div>` : ''}</div><div style="min-width:0"><h2>${esc(name)}</h2><p>A kinder internet is a brighter tomorrow.</p><button class="btn ghost sm" id="yStatus" type="button">Set your status</button></div></div>
      <div class="nums"><div><b>${eds.length}</b><span>Your Eddies</span></div><div><b>${chats.length}</b><span>Chats</span></div><div><b>${sent}</b><span>Messages sent</span></div></div>
      <div class="gridh">Your Eddies</div>
      <div class="egrid">${eds.slice(0,8).map(e => `<button class="eg" type="button" data-id="${esc(e.id)}">${edAv(e, 56)}<span>${esc(e.name)}</span></button>`).join('')}<button class="eg add" type="button" id="yAdd" aria-label="Create an Eddy">+</button></div>`;
      inner.prepend(card);
      card.querySelectorAll('.eg[data-id]').forEach(b => b.onclick = () => edOpenChat(b.dataset.id));
      card.querySelector('#yAdd').onclick = () => { const n = document.querySelector('.rail [data-nav="create"]'); if (n) n.click(); };
      card.querySelector('#yStatus').onclick = () => { const s = document.querySelector('.my-status'); if (s) s.click(); };
    }catch(e){ console.warn(e); }
    return r;
  };

  /* laptop side panel */
  function panel(){
    const app = document.getElementById('app'); if (!app || document.getElementById('dlPanel')) return;
    const p = document.createElement('aside'); p.id = 'dlPanel'; p.setAttribute('aria-label', 'Quick actions');
    const qa = (id, ic, t) => `<button class="qa" id="${id}" type="button">${dlClay(ic)}<span>${t}</span></button>`;
    p.innerHTML = `<h3>Quick actions</h3>${qa('pnChat','chats','New chat')}${qa('pnGroup','group','New group')}${qa('pnEddy','create','Create an Eddy')}${qa('pnBis','biscly','Open Biscly')}
      <div class="pc pip"><b>Meet Pip</b><p>Pip answers questions, looks things up and helps you make Eddies.</p><button class="btn primary sm" id="pnPip" type="button">Say hi to Pip</button></div>
      <div class="pc"><b>Kind by design</b><p>No ads, no tracking. Chats stay on your device.</p></div>`;
    app.appendChild(p);
    const click = sel => () => { const n = document.querySelector(sel); if (n) n.click(); };
    p.querySelector('#pnChat').onclick = click('#btnNewChat');
    p.querySelector('#pnGroup').onclick = click('#btnNewGroup');
    p.querySelector('#pnEddy').onclick = click('.rail [data-nav="create"]');
    p.querySelector('#pnBis').onclick = click('.rail [data-nav="biscly"]');
    p.querySelector('#pnPip').onclick = () => { const c = [...state.chats.values()].find(x => x.type === 'bot'); if (c) setActiveChat(c.id); };
  }
  panel();
})();

/* ===== v7.1: faster reconnect, laptop chat list as its own page ===== */
(function(){
  const css = `
@media (min-width:701px){
  .sidebar{ display:flex; flex-direction:column; min-height:0; }
  .sidebar .my-status, .sidebar .band-btn, .sidebar .explore-btn{ display:none !important; }
  .sidebar-actions{ display:flex; gap:8px; padding:0 14px 8px; }
  .sidebar-actions .pill-btn{ flex:1; min-height:40px; padding:0 8px; font-size:calc(13px*var(--fs,1)); }
  .sidebar .chat-list, .sidebar #chatList{ flex:1 1 auto; min-height:0; overflow-y:auto; }
  .sidebar > .rail{ margin-bottom:6px; }
  .sidebar > .rail .rail-btn{ min-height:50px; }
  .sidebar .side-search{ margin:0 14px 8px; min-height:42px; }
}
@media (min-width:701px) and (max-height:760px){
  .sidebar > .rail .rail-btn{ min-height:44px; padding:5px 0 3px; }
  .sidebar > .rail .rail-btn .clay-i{ width:22px; height:22px; }
  .sidebar-head{ padding-top:8px; padding-bottom:6px; }
}
`;
  const st = document.createElement('style'); st.id = 'dl71css'; st.textContent = css; document.head.appendChild(st);
})();

/* ===== 7.2: fresh relay before a call, and a gentle prompt to get the app ===== */
(function(){
  try{
    const fresh = () => { try{ if (typeof DlTurn !== 'undefined' && Date.now() - ((DlTurn.st && DlTurn.st.at) || 0) > 45 * 60000) DlTurn.load(); }catch(e){} };
    const rq = Call.request, inc = Call.incoming;
    Call.request = function(){ fresh(); return rq.apply(this, arguments); };
    Call.incoming = function(){ fresh(); return inc.apply(this, arguments); };
  }catch(e){}
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone || /DriftlineApp/.test(navigator.userAgent);
  const nb = document.getElementById('navInstall');
  if (standalone()){ if (nb) nb.style.display = 'none'; return; }
  setTimeout(() => {
    try{
      if (standalone() || document.getElementById('getBanner') || document.getElementById('updBanner') || document.getElementById('callScreen')) return;
      if (Date.now() - (+localStorage.getItem('dl.getAppAt') || 0) < 7 * 86400000) return;
      if (document.getElementById('modalRoot').innerHTML.trim()) return;
      const b = document.createElement('div'); b.className = 'dl-banner'; b.id = 'getBanner';
      b.innerHTML = '<img src="icon-192.png" alt=""><div class="tx"><b>Get the Driftline app</b>Opens faster and rings for calls.</div><button class="btn primary sm" id="gbGo" type="button">How</button><button class="icon-btn" id="gbX" type="button" aria-label="Not now">' + svgClose() + '</button>';
      document.body.appendChild(b);
      const done = () => { try{ localStorage.setItem('dl.getAppAt', String(Date.now())); }catch(e){} b.remove(); };
      document.getElementById('gbX').onclick = done;
      document.getElementById('gbGo').onclick = () => { done(); openInstallSheet(); };
    }catch(e){}
  }, 25000);
})();

Object.assign(window.__dl = window.__dl || {}, { dlRotateKey, dlOldKeys, onInbox, seal, unseal, dlPushHashes, setActiveChat, renderMessages, ensureDirectChatForPeer, Mesh, History, Call, fmtRich, dlZip, dlSafety, GCall, dlNetUp, IK, state, getRec, showView, edRenderHome, KeyBox, Settings:()=>Settings, myPeerId });

/* ===== bridge: lets offline.js (a separate file) use the app without exposing everything ===== */
window.DlApp = {
  get Settings(){ return Settings; },
  LS, state, Call, PipCall, toast, showView, saveSettings, edById, svgClose, bindModalClose, copyText,
  get: (n) => ({ edRenderSettings:() => edRenderSettings, dlMsgItems:() => dlMsgItems, edBeep:() => edBeep }[n] || (() => undefined))(),
  back: () => {
    try{
      if ($('.sheet')){ closeSheet(); return true; }
      const mr = $('#modalRoot'); if (mr && mr.innerHTML.trim()){ closeModal(); return true; }
      if (Call.s || GCall.s || (typeof PipCall !== 'undefined' && PipCall.on)) return true;
      if (state.view === 'chat' && state.activeChatId){ state.activeChatId = null; showView('chat'); return true; }
      if (state.view && state.view !== 'home'){ showView('home'); return true; }
    }catch(e){}
    return false;
  },
  hook: (n, f) => { ({ edBeep:() => { edBeep = f; }, edRenderSettings:() => { edRenderSettings = f; }, dlMsgItems:() => { dlMsgItems = f; } }[n] || (() => {}))(); }
};
})();
