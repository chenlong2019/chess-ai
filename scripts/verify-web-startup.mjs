// Run against a local production export with SPA fallback, e.g.
// node scripts/verify-web-startup.mjs http://127.0.0.1:8096
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:8096');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname),'Use a local web build');
const browser = await chromium.launch({args:['--no-proxy-server']});
const errors = [];
const paths = [];
const assets = ()=>paths.filter(path=>path.startsWith('/endgames-data/'));
async function open(width,height,theme,authenticated=true) {
  const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:2,
    colorScheme:theme==='dark'?'light':'dark'});
  page.setDefaultTimeout(9000);
  await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{
    enabled:true, authenticated, acceptNew:true, maxThreads:{cpp:1,js:1,pikafish:1},
  }}));
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>paths.push(new URL(r.url()).pathname));
  await page.addInitScript(colorMode=>localStorage.setItem('xiangqi.preferences',JSON.stringify({colorMode})),theme);
  return page;
}
async function holdMain(page,path) {
  let resume;
  const blocked = new Promise(resolve=>{resume=resolve;});
  await page.route('**/index-*.js',async route=>{ await blocked; await route.continue(); });
  await page.goto(new URL(path,base).href,{waitUntil:'commit'});
  await page.locator('#root').waitFor({state:'attached'});
  return resume;
}
const button = (page,name)=>page.getByRole('button',{name,exact:true});
try {
  // Guests leave the static home before the interactive home ever mounts.
  for (const [w,h] of [[390,844],[1366,900]]) {
    const guest=await open(w,h,'light',false);
    const resume=await holdMain(guest,'/');
    await guest.locator('#home-preview').waitFor();
    assert.equal(await guest.locator('#root').evaluate(root=>root.inert),true);
    resume();
    await guest.waitForURL(url=>url.pathname==='/login');
    await guest.locator('#home-preview').waitFor({state:'detached'});
    assert.equal(await guest.locator('#root').evaluate(root=>root.inert),false,'Login must accept input after home redirect');
    const username=guest.locator('input[name=username]');
    await username.click();
    assert.ok(await username.evaluate(el=>el===document.activeElement));
    await button(guest,'登录').click({trial:true});
    await guest.close();
  }
  console.log('Guest redirect and login controls verified at phone and desktop sizes');
  // No heavy data, board dependencies or theme flash before the app mounts.
  for (const [width,height,theme] of [[1366,900,'light'],[390,844,'dark']]) {
    const page=await open(width,height,theme);
    const resume=await holdMain(page,'/');
    const preview=page.locator('#home-preview');
    await preview.waitFor();
    assert.equal(await page.locator('#root > *').count(),0);
    const hero=button(page,'人机对弈');
    const initial=await hero.boundingBox();
    const color=await hero.evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.equal(color,theme==='dark'?'rgb(48, 47, 112)':'rgb(65, 64, 146)');
    await button(page,'残局库').waitFor();
    assert.equal(assets().length,0);
    if (theme==='light') {
      resume();
      await preview.waitFor({state:'detached'});
      assert.deepEqual(await hero.boundingBox(),initial);
    } else {
      let first=true;
      await page.route('**/endgames-data/positions-*.json',route=>{
        if (!first) return route.continue();
        first=false;
        return route.fulfill({status:503});
      });
      await button(page,'残局库').click();
      resume();
      await page.getByText(/在线残局库加载失败/).waitFor();
      await button(page,'重新读取').click();
      await page.getByText('全部 569 题',{exact:true}).waitFor();
      assert.equal(assets().length,2);
      assert.ok(assets().every(path=>path.includes('positions-')));
    }
    await page.close();
  }
  const page=await open(390,844,'light');
  const resume=await holdMain(page,'/endgames/practice?p=42');
  await page.waitForFunction(()=>!document.getElementById('home-preview') && !!document.querySelector('script[defer]'));
  resume();
  const canvas=page.locator('canvas').first();
  await canvas.waitFor();
  assert.ok(await canvas.evaluate(el=>!!el.getContext('2d') && Math.abs(el.width-el.getBoundingClientRect().width*2)<2));
  assert.ok(!paths.some(path=>/\.wasm$|-selected\./.test(path)));
  const before=assets().length;
  let corrupt=true;
  await page.route(/\/endgames-data\/\d+-[a-f0-9]+\.json$/,route=>{
    if (!corrupt) return route.continue();
    corrupt=false;
    return route.fulfill({json:{source:'data',table:{blocks:[1]}}});
  });
  await button(page,'看原谱').click();
  await button(page,'残局表加载失败，点击重试').click();
  await page.getByText(/精确残局表 · 红方保胜/).waitFor();
  const shards=assets().slice(before);
  assert.ok(shards.length>1 && shards.length<15);
  assert.equal(shards.length,new Set(shards).size+1,'only the failed shard is retried');
  assert.deepEqual(errors,[]);
  console.log(`Pre-render, queued navigation, direct route, Canvas 2D, retry and ${new Set(shards).size} table shards verified`);
} finally { await browser.close(); }
