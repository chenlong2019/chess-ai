import { strict as assert } from 'node:assert';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

// Capture the real HomeScreen with a fresh profile. Only the menu and its own
// style rules are copied, excluding navigation wrappers and app/session state.
async function snapshot(browser, out, width, height, theme) {
  const page = await browser.newPage({ viewport:{width,height}, locale:'zh-CN',
    colorScheme:theme==='light'?'light':'dark', ...(theme==='ios' && {userAgent:'iPhone'}) });
  try {
    // No network or listening server during the build.
    await page.route('**/*', route=>{
      const url = new URL(route.request().url());
      if (url.pathname==='/api/v1/capabilities')
        return route.fulfill({status:200,contentType:'application/json',
          body:JSON.stringify({enabled:true,authenticated:true,acceptNew:true,maxThreads:{cpp:2,pikafish:2}})});
      const path = resolve(out,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
      if (url.origin!=='http://127.0.0.1' || !path.startsWith(out+sep)) return route.abort();
      return route.fulfill({path});
    });
    await page.goto('http://127.0.0.1/');
    const home = page.getByTestId('home-page');
    await home.getByRole('button',{name:'人机对弈',exact:true}).waitFor({timeout:10000});
    await page.waitForFunction(()=>document.images.length===2 && [...document.images].every(img=>img.naturalWidth>0));
    return await home.evaluate(async element=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const screen = element.cloneNode(true);
      // RN Web paints the image as a CSS background. Remove its transparent
      // duplicate so the preload scanner never fetches the wrong theme.
      screen.querySelectorAll('img').forEach(image=>image.remove());
      const nodes = [screen,...screen.querySelectorAll('*')];
      const attrs = nodes.map(node=>Object.fromEntries([...node.attributes].map(a=>[a.name,a.value])));
      const rules = [...document.getElementById('react-native-stylesheet').sheet.cssRules]
        .filter(rule=>rule.selectorText?.startsWith('.') && nodes.some(n=>n.matches(rule.selectorText)))
        .map(rule=>'#home-preview '+rule.cssText);
      return { markup:screen.outerHTML, attrs, rules, tags:nodes.map(n=>n.tagName) };
    });
  } finally { await page.close(); }
}

// This small, synchronous script runs before the deferred Expo scripts. Keep
// every route except / on the existing SPA path. Pass an early click to the
// actual Pressable after restore, so resume and replace-game checks still run.
function activatePreview(variants) {
  const preview = document.getElementById('home-preview');
  const styles = document.getElementById('home-preview-css');
  const remove = ()=>{ preview.remove(); styles.remove(); };
  if (location.pathname!=='/') return remove();
  let prefs;
  try { prefs=JSON.parse(localStorage.getItem('xiangqi.preferences')); } catch { /* storage disabled */ }
  const dark = prefs?.colorMode==='dark' || (prefs?.colorMode!=='light' && matchMedia('(prefers-color-scheme: dark)').matches);
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints>1);
  const theme = dark ? ios?'ios':'dark' : 'light';
  const layout = (innerWidth>=900?2:0) + (innerWidth>=700 && innerHeight>=520?1:0);
  const nodes = preview.querySelectorAll('*');
  for (const [i,name,value] of variants[theme][layout]) {
    if (value===null) nodes[i].removeAttribute(name);
    else nodes[i].setAttribute(name,value);
  }
  const root = document.getElementById('root');
  root.setAttribute('inert','');
  preview.hidden=false;
  let pending;
  preview.addEventListener('click',event=>{
    const item=event.target.closest('[role=button],[role=tab]');
    if (!item) return;
    pending?.removeAttribute('aria-busy');
    pending=item;
    item.setAttribute('aria-busy','true');
  });
  // A guest can be redirected to login without ever mounting the home screen.
  function finishPreview() {
    clearInterval(leaving);
    observer.disconnect();
    window.removeEventListener('error',onScriptError,true);
    root.removeAttribute('inert');
    remove();
  }
  const observer = new MutationObserver(()=>{
    if (location.pathname!=='/') return finishPreview();
    const home=root.querySelector('[data-testid=home-page]');
    if (!home) return;
    const target=pending || preview.querySelector(':focus');
    const action=target && [...home.querySelectorAll('[aria-label]')].find(el=>el.getAttribute('aria-label')===target.getAttribute('aria-label'));
    home.firstElementChild.scrollTop=preview.firstElementChild.firstElementChild.scrollTop;
    finishPreview();
    if (pending) action?.click();
    else action?.focus({preventScroll:true});
  });
  observer.observe(root,{childList:true,subtree:true});
  const leaving=setInterval(()=>{
    if (location.pathname!=='/') finishPreview();
  },80);
  function onScriptError(event) {
    if (event.target?.tagName!=='SCRIPT' || !preview.isConnected) return;
    const retry=document.createElement('button');
    retry.textContent='页面加载失败，点击重试';
    retry.onclick=()=>location.reload();
    preview.replaceChildren(retry);
    observer.disconnect();
    window.removeEventListener('error',onScriptError,true);
  }
  window.addEventListener('error',onScriptError,true);
}

export async function prerenderHome(out, html) {
  const browser = await chromium.launch({headless:true});
  const variants = {};
  const rules = new Set();
  let base;
  try {
    // One HTML tree. Store only attribute differences for the breakpoints in
    // useWindowLayout and the light, dark and iOS dark palettes.
    for (const theme of ['light','dark','ios']) {
      variants[theme]=[];
      for (const [w,h] of [[390,844],[768,1024],[1024,480],[1366,900]]) {
        const view=await snapshot(browser,out,w,h,theme);
        base ??= view;
        assert.deepEqual(view.tags,base.tags,'Home structure differs across viewports');
        view.rules.forEach(rule=>rules.add(rule));
        const changes=[];
        view.attrs.forEach((attrs,i)=>{
          const initial=base.attrs[i];
          for (const name of Object.keys({...initial,...attrs})) {
            if (initial[name]!==attrs[name]) changes.push([i,name,attrs[name]??null]);
          }
        });
        variants[theme].push(changes);
      }
    }
  } finally { await browser.close(); }
  const css=`body{margin:0}#home-preview:not([hidden]){position:fixed;inset:0;display:flex;z-index:1}
    #home-preview [aria-busy=true]{opacity:.68!important;cursor:progress}\n${[...rules].join('\n')}`;
  const preview=`<style id="home-preview-css">${css}</style>
    <div id="home-preview" hidden>${base.markup}</div>
    <script>(${activatePreview.toString()})(${JSON.stringify(variants).replaceAll('<','\\u003c')})</script>`;
  const marker='<div id="root"></div>';
  assert.ok(html.includes(marker) && base.markup.includes('残局库') && base.markup.includes('AI 对弈测试'));
  return html.replace('<html lang="en">','<html lang="zh-CN">').replace(marker,()=>marker+preview);
}
