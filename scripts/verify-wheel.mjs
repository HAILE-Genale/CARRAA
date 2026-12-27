import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base=process.env.CARRAA_URL||'http://127.0.0.1:8787';
const output=new URL('../artifacts/qa/',import.meta.url).pathname.replace(/^\//,'').replaceAll('/','\\');
await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',headless:true,args:['--no-sandbox','--disable-crash-reporter','--disable-breakpad']});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.route('**/api/public/draws/qa-spin',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({draw:{id:'qa',slug:'qa-spin',title:'Friday number draw',prize:'100 ETB prize',ticketPrice:100,currency:'ETB',numberCount:10,status:'completed',winnerEntryId:'qa-entry-1',updatedAt:new Date().toISOString()},numbers:Array.from({length:10},(_,index)=>({number:index+1,status:'approved'})),winners:[{place:1,id:'qa-entry-1',number:7,name:'QA Participant One'},{place:2,id:'qa-entry-2',number:3,name:'QA Participant Two'},{place:3,id:'qa-entry-3',number:9,name:'QA Participant Three'}]})}));
  await page.goto(`${base}/live/qa-spin?spin=qa-entry`,{waitUntil:'networkidle'});
  assert.equal(await page.locator('#wheel-rotor text').count(),10,'live wheel should show all ten eligible numbers');
  await page.waitForTimeout(500);
  const matrix=await page.locator('#wheel-rotor').evaluate(element=>new DOMMatrix(getComputedStyle(element).transform));
  assert.ok(Math.abs(matrix.m12)>.03||Math.abs(matrix.m11-1)>.03,'wheel should be moving before the reveal');
  await page.screenshot({path:`${output}\\wheel-live-spin-desktop.png`,animations:'allow'});
  await page.waitForFunction(()=>document.querySelectorAll('#live-winner-slot .winner-reveal').length===3,{timeout:45000});
  assert.match(await page.locator('#live-winner-slot').innerText(),/1st place[\s\S]*07[\s\S]*QA Participant One[\s\S]*2nd place[\s\S]*03[\s\S]*QA Participant Two[\s\S]*3rd place[\s\S]*09[\s\S]*QA Participant Three/i);
  await page.setViewportSize({width:390,height:844});
  const size=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
  assert.ok(size.scroll<=size.width+1,'mobile live wheel should not overflow');
  await page.screenshot({path:`${output}\\wheel-live-result-mobile.png`,fullPage:true});
  assert.deepEqual(pageErrors,[],`browser errors: ${pageErrors.join('; ')}`);
  console.log('Wheel QA passed: ten numbered segments, visible spin, three ranked winner reveals, and mobile layout.');
}finally{await browser.close();}
