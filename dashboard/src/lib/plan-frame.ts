// HTML plans and design mocks (plan/visual/*.html) are self-contained pages
// with their own styles and scripts (mermaid from the CDN). The app shows them
// in an <iframe sandbox="allow-scripts …"> loaded from
// /api/plan-frames/plan/[planId] — never inline — so a plan page can't touch the
// app: no same-origin (no cookies, no storage, no DOM access), a CSP that only
// allows inline scripts/styles plus the CDN + Google Fonts, no network calls,
// no forms. The frame reports its height and its h2s to the parent
// (components/plans/plan-frame.tsx) so it is sized to its content and the
// table of contents can jump into it.

export const FRAME_MESSAGE = 'myai-plan-frame';

/** Sent as a header and as a <meta> (belt and braces): the frame's whole allowance. */
export const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com data:',
  'img-src data: https:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** The frame routes' header (next.config.ts, /api/plan-frames/*): the sandbox and who may embed it. */
export const FRAME_HEADER_CSP = `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; ${FRAME_CSP}; frame-ancestors 'self'`;

/** Every path served as a sandboxed frame — never under the app's own policy. */
export const FRAME_ROUTES = '/api/plan-frames/:path*';

export const DIAGRAM_MESSAGE = 'myai-plan-diagram';

/**
 * The diagram frame (/api/plan-frames/diagram): mermaid, from the pinned CDN
 * build the reference plans use, drawing one ```mermaid block that the parent
 * posts in. Third-party script only ever runs here, in an opaque-origin
 * sandbox — never under the app's origin (lib/security-headers.ts).
 */
export function buildDiagramHtml(theme: 'light' | 'dark'): string {
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">
<style>html,body{margin:0;background:transparent}#d{display:flex;justify-content:center;padding:4px 0}#d svg{max-width:100%;height:auto}</style>
</head><body><div id="d"></div>
<script src="https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js"></script>
<script>(function(){
  var T='${DIAGRAM_MESSAGE}', n=0;
  function say(m){m.type=T;parent.postMessage(m,'*');}
  function size(){var d=document.getElementById('d');say({kind:'size',height:Math.ceil(d.getBoundingClientRect().height)+2});}
  if(!window.mermaid){say({kind:'error'});return;}
  mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'${theme === 'dark' ? 'dark' : 'default'}'});
  addEventListener('message',function(e){
    if(!e.data||e.data.type!==T||e.data.kind!=='draw')return;
    mermaid.render('d'+(n++),String(e.data.code||'').slice(0,20000)).then(function(r){
      document.getElementById('d').innerHTML=r.svg;size();
    }).catch(function(){say({kind:'error'});});
  });
  if(window.ResizeObserver){new ResizeObserver(size).observe(document.documentElement);}
  say({kind:'ready'});
})();</script></body></html>`;
}

const REPORTER = `<script>(function(){
  function send(){
    var d=document.documentElement, b=document.body;
    var heads=[].slice.call(document.querySelectorAll('h2')).map(function(h,i){
      if(!h.id){h.id='section-'+(i+1);}
      return {id:h.id,text:(h.textContent||'').replace(/\\s+/g,' ').trim().slice(0,90),top:Math.round(h.getBoundingClientRect().top+(window.scrollY||0))};
    });
    parent.postMessage({type:'${FRAME_MESSAGE}',height:Math.max(d.scrollHeight,b?b.scrollHeight:0),heads:heads},'*');
  }
  addEventListener('load',function(){send();setTimeout(send,500);setTimeout(send,1500);setTimeout(send,4000);});
  if(window.ResizeObserver){new ResizeObserver(send).observe(document.documentElement);}
  addEventListener('message',function(e){if(e.data&&e.data.type==='${FRAME_MESSAGE}:scroll'){var el=document.getElementById(e.data.id);if(el){el.scrollIntoView();}}});
})();</script>`;

/**
 * The plan's HTML, ready for the frame: the theme the app is in (the
 * reference plans read `data-theme` on <html>), the CSP meta, links opening in
 * a new tab, and the height/heading reporter. A fragment without <html> or
 * <head> is wrapped in a minimal document.
 */
export function buildFrameHtml(body: string, theme: 'light' | 'dark'): string {
  let html = body;
  if (!/<html[\s>]/i.test(html)) {
    html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${html}</body></html>`;
  }
  html = html.replace(/<html([^>]*)>/i, (_m, attrs: string) => `<html${attrs.replace(/\sdata-theme=("[^"]*"|'[^']*'|\S+)/i, '')} data-theme="${theme}">`);
  const head = `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><base target="_blank">`;
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, `<head$1>${head}`) : html.replace(/<html([^>]*)>/i, `<html$1><head>${head}</head>`);
  // Mermaid in the reference plans picks its theme from the OS; follow the app instead.
  html = html.replace(/window\.matchMedia\(\s*["']\(prefers-color-scheme: dark\)["']\s*\)\.matches/g, theme === 'dark' ? 'true' : 'false');
  return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${REPORTER}</body>`) : `${html}${REPORTER}`;
}
