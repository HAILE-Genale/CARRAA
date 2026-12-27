import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = process.env.CARRAA_URL || 'http://127.0.0.1:8787';
const email = process.env.CARRAA_QA_EMAIL || 'qa@carraa.local';
const password = process.env.CARRAA_QA_PASSWORD;
if (!password) throw new Error('Set CARRAA_QA_PASSWORD to the local smoke-test organizer password.');
const out = new URL('../artifacts/qa/', import.meta.url).pathname.replace(/^\//,'').replaceAll('/','\\');
await mkdir(out,{recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',headless:true,args:['--no-sandbox','--disable-crash-reporter','--disable-breakpad']});
const page = await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1});
const pageErrors=[];
page.on('pageerror',error=>pageErrors.push(error.message));
page.on('dialog',dialog=>dialog.accept());
async function visit(url) { await page.goto(`${base}${url}`,{waitUntil:'networkidle'}); }
async function checkViewport(label) {
  const size=await page.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(size.scrollWidth<=size.width+1,`${label} horizontal overflow: ${size.scrollWidth}px content in ${size.width}px viewport`);
}
async function screenshot(name,animations='disabled') { await page.screenshot({path:`${out}\\${name}.png`,fullPage:true,animations}); }

try {
  await visit('/'); await page.waitForSelector('#draw-count'); await screenshot('home-desktop'); await checkViewport('home desktop');
  for (const [label,width,height] of [['tablet',900,1100],['mobile',390,844]]) {
    await page.setViewportSize({width,height}); await visit('/'); await page.waitForSelector('#draw-count'); await screenshot(`home-${label}`); await checkViewport(`home ${label}`);
  }
  await page.route('**/api/draws?public=1',async route=>{await new Promise(resolve=>setTimeout(resolve,650));await route.continue();});
  await page.goto(`${base}/`,{waitUntil:'domcontentloaded'}); await page.waitForSelector('.loading-line'); const loadingVisible=await page.locator('.loading-line').count(); assert.ok(loadingVisible>0,'public draw loading skeleton should appear'); await screenshot('loading-mobile'); await new Promise(resolve=>setTimeout(resolve,800)); await page.unroute('**/api/draws?public=1');

  await page.setViewportSize({width:1440,height:1000}); await visit('/organizer');
  await page.locator('#auth-email').fill(email); await page.locator('#auth-password').fill(password); await page.locator('#auth-form button[type=submit]').click();
  await page.waitForURL('**/organizer'); await page.waitForSelector('.org-title'); await screenshot('organizer-desktop'); await checkViewport('organizer desktop');
  await page.getByRole('button',{name:'Payments'}).click(); await page.waitForSelector('.org-section');
  await page.getByRole('button',{name:'History'}).click(); await page.waitForSelector('.org-section');
  await page.getByRole('button',{name:'Overview'}).click();
  await page.setViewportSize({width:390,height:844}); await screenshot('organizer-mobile'); await checkViewport('organizer mobile');

  await page.setViewportSize({width:1440,height:1000});
  await page.locator('[data-action="create-draw"]').first().click();
  const suffix=Date.now().toString().slice(-6), title=`Browser QA ${suffix}`;
  assert.equal(await page.locator('#create-draw-form').evaluate(form=>form.checkValidity()),false,'new draw form must require its essential fields');
  await page.locator('[data-action="add-rank"]').click();assert.equal(await page.locator('.rank-prize-row').count(),4,'organizers can add a payout place');await page.locator('.rank-prize-row:last-child [data-remove-rank]').click();assert.equal(await page.locator('.rank-prize-row').count(),3,'organizers can remove a payout place');
  await page.locator('#draw-title').fill(title); await page.locator('#draw-prize').fill('CARRAA QA prize'); await page.locator('#draw-price').fill('300'); await page.locator('[name="rankAmount"]').nth(0).fill('1500'); await page.locator('[name="rankAmount"]').nth(1).fill('600'); await page.locator('[name="rankAmount"]').nth(2).fill('400'); assert.match(await page.locator('#rank-prize-total').innerText(),/500 unassigned/,'payout total should show the remainder of the projected pool');
  await page.locator('#draw-payment').fill('Paybill 123456 Â· Account CARRAA'); await page.locator('#create-draw-form button[type=submit]').click();
  await page.waitForURL(/\/organizer\/draw\//); await page.waitForSelector('[data-action="publish"]'); const id=page.url().split('/').at(-1);assert.equal(await page.locator('[data-action="remove-draw"]').count(),1,'draft draws should show remove');
  await page.locator('[data-action="edit-draw"]').click(); await page.locator('#draw-rules').fill('Verified payment required. Winner announced live.');
  await page.locator('#create-draw-form button[type=submit]').click(); await page.waitForSelector('[data-action="publish"]');
  const detail=await page.evaluate(async drawId=>(await (await fetch(`/api/draws/${drawId}`)).json()).draw,id);
  await page.locator('[data-action="publish"]').click(); await page.waitForSelector('[data-action="close-draw"]');

  await page.setViewportSize({width:390,height:844});
  const race=await page.evaluate(async slug=>Promise.all([1,2].map(async index=>{const response=await fetch(`/api/public/draws/${slug}/entries`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({number:10,name:`Race Participant ${index}`,phone:`+25470000010${index}`})});return {status:response.status,data:await response.json()}})),detail.slug);
  assert.deepEqual(race.map(item=>item.status).sort(),[201,409],'concurrent reservation must allow only one claim');
  const proofData=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=600;canvas.height=360;const context=canvas.getContext('2d');context.fillStyle='#f4f4f0';context.fillRect(0,0,600,360);context.fillStyle='#202521';context.font='bold 28px sans-serif';context.fillText('CARRAA PAYMENT RECEIPT',28,55);context.font='18px sans-serif';context.fillText('QA screenshot upload ? 100 ETB',28,105);context.fillStyle='#6f932d';context.fillRect(28,140,250,7);return canvas.toDataURL('image/png')});
  const screenshotBuffer=Buffer.from(proofData.split(',')[1],'base64'),entryIds=[];
  for(const [index,number] of [7,8,9].entries()){
    await page.evaluate(slug=>sessionStorage.removeItem(`entry-${slug}`),detail.slug);
    await visit(`/draw/${detail.slug}`);await page.waitForSelector(`[data-number="${number}"]`);await screenshot(`participant-number-${number}`);await checkViewport('participant mobile');
    const tile=await page.locator(`[data-number="${number}"]`).boundingBox();assert.ok(tile&&tile.width>=44&&tile.height>=44,'mobile number tile should be at least 44px');
    await page.locator(`[data-number="${number}"]`).click();await page.locator('[data-action="continue-entry"]').click();
    assert.equal(await page.locator('#entry-form').evaluate(form=>form.checkValidity()),false,'participant details required before reserve');
    await page.locator('#participant-name').fill(`Browser QA Participant ${index+1}`);await page.locator('#participant-phone').fill(`+2547000000${number}`);await page.locator('#entry-form button[type=submit]').click();await page.waitForSelector('#payment-form');
    assert.equal(await page.locator('#payment-form').evaluate(form=>form.checkValidity()),false,'screenshot required to submit payment proof');
    await page.locator('#payment-proof').setInputFiles({name:`receipt-${number}.png`,mimeType:'image/png',buffer:screenshotBuffer});await page.locator('#payment-form button[type=submit]').click();await page.waitForSelector('#entry-status-slot .status-line');
    assert.match(await page.locator('#entry-status-slot').innerText(),/under review/i);entryIds.push(await page.evaluate(slug=>sessionStorage.getItem(`entry-${slug}`),detail.slug));
  }
  assert.ok(entryIds.every(Boolean),'participant entry ids must persist in this browser');
  await page.setViewportSize({width:1440,height:1000});await visit(`/organizer/draw/${id}`);
  for(const [index,entryId] of entryIds.entries()){
    const proof=await page.request.get(`${base}/api/draws/${id}/entries/${entryId}/proof`);assert.equal(proof.status(),200,'organizer should be able to inspect uploaded screenshot');assert.match(proof.headers()['content-type'],/image\/jpeg/);
    await page.locator(`[data-entry="${entryId}"][data-decision="approved"]`).click();await page.waitForFunction(count=>document.querySelectorAll('.org-table .badge-approved').length===count,index+1);
  }
  await page.locator('[data-action="close-draw"]').click();await page.waitForFunction(()=>document.querySelector('[data-action="spin"]')&&!document.querySelector('[data-action="spin"]').disabled);assert.equal(await page.locator('[data-action="spin"]').innerText(),'Start spin now');assert.equal(await page.locator('[data-action="remove-draw"]').count(),1,'closed draws should show remove');
  await page.locator('[data-action="spin"]').click();await page.waitForURL(/\/live\//);await page.waitForSelector('#wheel-rotor');
  await page.waitForTimeout(450);const wheelState=await page.locator('#wheel-rotor').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform));assert.ok(Math.abs(wheelState.m12)>.03||Math.abs(wheelState.m11-1)>.03,'live wheel should visibly rotate after starting');
  await screenshot('live-wheel-spinning-desktop','allow');await page.waitForFunction(()=>document.querySelectorAll('#live-winner-slot .winner-reveal').length===3,{timeout:45000});
  const rankedText=await page.locator('#live-winner-slot').innerText();assert.match(rankedText,/1st place[\s\S]*2nd place[\s\S]*3rd place/i);assert.match(rankedText,/1,500[\s\S]*600[\s\S]*400/,'each winner should see the configured rank payout');
  await screenshot('live-wheel-desktop');await checkViewport('live wheel desktop');
  await page.setViewportSize({width:900,height:1100});await screenshot('live-wheel-tablet');await checkViewport('live wheel tablet');
  await page.setViewportSize({width:390,height:844});await screenshot('live-wheel-mobile');await checkViewport('live wheel mobile');
  assert.deepEqual(pageErrors,[],`browser errors: ${pageErrors.join('; ')}`);
  console.log('Passed: responsive browser layouts, loading and empty screens, organizer login/navigation, draw setup/edit/publish, mobile number selection and touch size, participant screenshot upload, concurrent number collision, organizer screenshot verification, three ranked results, and live wheel. Screenshots: artifacts/qa/*.png');
} finally { await browser.close(); }
