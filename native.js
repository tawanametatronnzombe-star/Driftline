/* Driftline native feel: Android back button, no pull-to-refresh bounce, press feedback, connection pill, haptics. */
"use strict";
(function(){
  var A = window.DlApp; if (!A) return;

  /* Back button and back swipe close the top layer instead of leaving the app */
  try{
    history.replaceState({ dl:0 }, '');
    history.pushState({ dl:1 }, '');
    window.addEventListener('popstate', function(e){
      if (!e.state || e.state.dl !== 0) return;
      if (A.back()){ try{ history.pushState({ dl:1 }, ''); }catch(x){} }
      else history.back();
    });
  }catch(e){}

  /* Looks and feels like an app, not a web page */
  var css = document.createElement('style'); css.id = 'dlNative';
  css.textContent =
    'html,body{overscroll-behavior-y:none;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none}' +
    'button,.btn,.icon-btn,.rail-btn,.chat-row,.set-nav,nav,summary,label.switch{-webkit-user-select:none;user-select:none}' +
    'input,textarea,[contenteditable],.bubble,.msg-text,.desc,pre,code{-webkit-user-select:text;user-select:text}' +
    '.btn,.icon-btn,.chat-row,.rail-btn,.mode-btn,.pk{transition:transform .12s ease,filter .12s ease}' +
    '.btn:active,.icon-btn:active,.chat-row:active,.rail-btn:active,.mode-btn:active{transform:scale(.97)}' +
    '#dlNet{position:fixed;left:50%;top:calc(10px + env(safe-area-inset-top,0px));transform:translate(-50%,-140%);z-index:9999;max-width:calc(100vw - 24px);padding:9px 16px;border-radius:22px;font:600 13px/1.2 system-ui,sans-serif;color:#fff;background:#3a4258;box-shadow:0 6px 20px rgba(0,0,0,.25);transition:transform .28s cubic-bezier(.2,.9,.3,1);pointer-events:none;text-align:center}' +
    '#dlNet.show{transform:translate(-50%,0)}#dlNet.ok{background:#1b9e5e}' +
    '@media (prefers-reduced-motion:reduce){.btn,.icon-btn,.chat-row,.rail-btn,.mode-btn,.pk,#dlNet{transition:none}}';
  document.head.appendChild(css);

  /* Connection pill */
  var pill = document.createElement('div'); pill.id = 'dlNet'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite'); document.body.appendChild(pill);
  var hide;
  function say(text, ok, ms){ clearTimeout(hide); pill.textContent = text; pill.className = (ok ? 'ok ' : '') + 'show'; if (ms) hide = setTimeout(function(){ pill.className = ok ? 'ok' : ''; }, ms); }
  window.addEventListener('offline', function(){ say('You are offline. Messages send when you reconnect.', false, 0); });
  window.addEventListener('online', function(){ say('Back online', true, 2200); });
  if (!navigator.onLine) say('You are offline. Messages send when you reconnect.', false, 0);

  /* A tiny tap of feedback on Android, switched off by localStorage dl.haptics = 0 */
  document.addEventListener('click', function(e){
    try{
      if (!navigator.vibrate || localStorage.getItem('dl.haptics') === '0') return;
      var b = e.target.closest && e.target.closest('nav button, .rail-btn, .btn.primary, .mode-btn, label.switch');
      if (b) navigator.vibrate(6);
    }catch(x){}
  }, true);

  /* The tab bar is measured, so the Save bar and the last items never sit under it on any phone */
  var tab = document.getElementById('tabBar'), root = document.documentElement;
  function syncTab(){
    if (!tab) return;
    var shown = getComputedStyle(tab).display !== 'none' && tab.offsetHeight > 0;
    if (shown){ root.setAttribute('data-tab', ''); root.style.setProperty('--dl-tab-pad', (tab.offsetHeight + 12) + 'px'); }
    else root.removeAttribute('data-tab');
  }
  if (tab){
    syncTab(); window.addEventListener('resize', syncTab); window.addEventListener('orientationchange', syncTab);
    try{ new ResizeObserver(syncTab).observe(tab); }catch(e){}
    try{ new MutationObserver(syncTab).observe(tab, { attributes:true, attributeFilter:['class', 'style', 'hidden'] }); }catch(e){}
  }
  var fix = document.createElement('style'); fix.id = 'dlTabFix';
  fix.textContent = 'html[data-tab] #chatMain{padding-bottom:var(--dl-tab-pad) !important}.save-bar{max-width:100%;flex-wrap:wrap;row-gap:8px}.save-bar .grow{min-width:0;flex-basis:100%}@media (min-width:380px){.save-bar .grow{flex-basis:0;min-width:90px}}.save-bar .btn{flex:1 1 auto}.view-head{gap:8px}.view-head .btn{flex-shrink:0}@media (max-width:400px){#cvSaveTop{display:none}}.sidebar-head-row{flex-wrap:wrap;row-gap:8px}.sidebar-head-row h1{flex:1 1 90px;min-width:90px;white-space:nowrap}.sidebar-head-row .head-actions{margin-left:auto;flex-wrap:wrap;justify-content:flex-end}';
  document.head.appendChild(fix);

  /* Share to Driftline: text or a link shared from another app lands in a chat of your choice */
  try{
    var q = new URLSearchParams(location.search);
    if (q.has('share')){
      var text = ['title', 'text', 'url'].map(function(k){ return q.get(k); }).filter(Boolean).join('\n');
      history.replaceState(null, '', location.pathname + location.hash);
      if (text) setTimeout(function(){
        var items = [];
        A.state.chats.forEach(function(c){
          items.push({ label:c.name || 'Chat', fn:function(){
            A.setActiveChat(c.id);
            setTimeout(function(){ var t = document.getElementById('composerInput'); if (t){ t.value = text; t.dispatchEvent(new Event('input', { bubbles:true })); t.focus(); } }, 300);
          } });
        });
        if (!items.length) return A.toast('Add a chat first, then share again');
        A.openSheet('Share to', items.slice(0, 12));
      }, 2000);
    }
  }catch(e){}
})();
