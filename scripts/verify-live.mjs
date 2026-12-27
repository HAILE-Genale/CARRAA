import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base=process.env.CARRAA_URL||'https://carraa.hurisa-ticket.workers.dev';
const health=await fetch(`${base}/api/health`); assert.equal(health.status,200); assert.equal((await health.json()).ok,true);
const auth=await (await fetch(`${base}/api/auth/status`)).json(); assert.equal(typeof auth.needsSetup,'boolean');
const {draws}=await (await fetch(`${base}/api/draws?public=1`)).json(); assert.ok(Array.isArray(draws));
if (new URL(base).hostname.endsWith('vercel.app')) {
  const proxy=await fetch(`${base}/api/auth/setup`,{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({setupCode:'invalid-qa-code',email:'qa@carraa.local',password:'not-a-real-account-password'})});
  assert.equal(proxy.status,403); assert.match((await proxy.json()).error,/Setup PIN is not valid/i,'Vercel API rewrites should reach the Worker and pass the allowed-origin check');
}

const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',headless:true,args:['--no-sandbox','--disable-crash-reporter','--disable-breakpad']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  await page.goto(base,{waitUntil:'networkidle'}); assert.match(await page.title(),/CARRAA/); assert.ok(await page.locator('.home-wheel-stage .wheel-frame').count(),'home page should lead with the number wheel');
  const out=new URL('../artifacts/qa/',import.meta.url).pathname.replace(/^\//,'').replaceAll('/','\\'); await mkdir(out,{recursive:true});
  await page.screenshot({path:`${out}\\live-public-desktop.png`,fullPage:true});
  for(const [name,width,height] of [['tablet',900,1100],['mobile',390,844]]){await page.setViewportSize({width,height});const box=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(box.scroll<=box.width+1,`live public ${name} overflow`);await page.screenshot({path:`${out}\\live-public-${name}.png`,fullPage:true});}
  await page.setViewportSize({width:390,height:844}); await page.goto(`${base}/organizer`,{waitUntil:'networkidle'});
  if(auth.needsSetup){assert.match(await page.locator('h1').innerText(),/Set up your organizer account/i);assert.equal(await page.locator('#setup-code').getAttribute('pattern'),'[0-9]{4}');assert.equal(await page.locator('#setup-code').getAttribute('maxlength'),'4');assert.equal(await page.locator('#auth-password').getAttribute('minlength'),'4');}
  else assert.match(await page.locator('h1').innerText(),/Welcome back/i);
  console.log(`Live verification passed: ${base} · Worker health · public wheel · organizer route · desktop, tablet, and mobile layouts.`);
} finally { await browser.close(); }
