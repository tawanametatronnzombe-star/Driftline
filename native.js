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
})();
