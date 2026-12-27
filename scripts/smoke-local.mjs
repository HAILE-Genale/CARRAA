import assert from 'node:assert/strict';

const base = process.env.CARRAA_URL || 'http://127.0.0.1:8787';
const setupCode = process.env.CARRAA_SETUP_CODE;
const qaEmail = process.env.CARRAA_QA_EMAIL || 'qa@carraa.local';
const qaPassword = process.env.CARRAA_QA_PASSWORD;
if (!qaPassword) throw new Error('Set CARRAA_QA_PASSWORD for the local smoke-test organizer.');

let session = '';
async function request(path, { method='GET', body, auth=false, expected=200 }={}) {
  const headers = { 'content-type':'application/json', origin:base };
  if (auth && session) headers.cookie = session;
  const response = await fetch(`${base}/api${path}`, { method, headers, body:body===undefined?undefined:JSON.stringify(body) });
  if (auth && response.headers.get('set-cookie')) session = response.headers.get('set-cookie').split(';')[0];
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${data.error || response.status}`);
  return data;
}

await request('/health');
await request('/draws',{expected:401});
const initial = await request('/auth/status');
if (initial.needsSetup) { if (!setupCode) throw new Error('Set CARRAA_SETUP_CODE for local first-organizer setup.'); await request('/auth/setup',{method:'POST',auth:true,body:{setupCode,email:qaEmail,password:qaPassword},expected:201}); }
else await request('/auth/login',{method:'POST',auth:true,body:{email:qaEmail,password:qaPassword}});
assert.ok(session.includes('carraa_session='));
assert.equal((await request('/auth/status',{auth:true})).authenticated,true);

const created = await request('/draws',{method:'POST',auth:true,expected:201,body:{title:'QA Prize Draw',prize:'A test prize',description:'Local integration flow.',ticketPrice:300,currency:'ETB',numberCount:10,rankPrizes:[{place:1,amount:1500},{place:2,amount:600},{place:3,amount:400}],rules:'For local QA only.',paymentInstructions:'Paybill 123456 · Account CARRAA'}});
const draw = created.draw;
assert.equal(draw.status,'draft');
const disposable=await request('/draws',{method:'POST',auth:true,expected:201,body:{title:'QA cleanup draft',prize:'Temporary test prize',ticketPrice:100,currency:'ETB',numberCount:10,paymentInstructions:'QA only'}});
await request(`/draws/${disposable.draw.id}`,{method:'DELETE',auth:true});
const closedDisposable=await request('/draws',{method:'POST',auth:true,expected:201,body:{title:'QA cleanup closed draw',prize:'Temporary test prize',ticketPrice:100,currency:'ETB',numberCount:10,paymentInstructions:'QA only'}});
await request(`/draws/${closedDisposable.draw.id}`,{method:'PATCH',auth:true,body:{status:'closed'}});
await request(`/draws/${closedDisposable.draw.id}`,{method:'DELETE',auth:true});
await request(`/draws/${draw.id}`,{method:'PATCH',auth:true,body:{status:'open'}});
await request(`/draws/${draw.id}`,{method:'DELETE',auth:true,expected:409});
assert.equal((await request(`/public/draws/${draw.slug}`)).draw.status,'open');

const race=await Promise.all([1,2].map(index=>fetch(`${base}/api/public/draws/${draw.slug}/entries`,{method:'POST',headers:{'content-type':'application/json',origin:base},body:JSON.stringify({number:10,name:`Race Participant ${index}`,phone:`+25470000000${index}`})})));
const raceResults=await Promise.all(race.map(async response=>({status:response.status,data:await response.json()})));
assert.deepEqual(raceResults.map(result=>result.status).sort(),[201,409],'exactly one simultaneous participant may reserve a number');
assert.match(raceResults.find(result=>result.status===409).data.error,/just taken by another participant/i);
assert.equal((await request(`/public/draws/${draw.slug}`)).numbers.filter(item=>item.number===10).length,1,'number board must contain only one reservation');

const proof='data:image/jpeg;base64,/9j/2Q==';
const entries=[];
for(const [index,number] of [7,3,9].entries()){
  const reservation=await request(`/public/draws/${draw.slug}/entries`,{method:'POST',body:{number,name:`QA Participant ${index+1}`,phone:`+25470000000${7+index}`},expected:201});
  await request(`/public/entries/${reservation.entryId}/payment`,{method:'POST',body:{proof}});
  entries.push(reservation.entryId);
}
let detail=await request(`/draws/${draw.id}`,{auth:true});
assert.equal(detail.counts.pending_review,3);
assert.ok(detail.entries.filter(entry=>entries.includes(entry.id)).every(entry=>entry.paymentProofAvailable));
for(const entryId of entries) await request(`/draws/${draw.id}/entries/${entryId}/review`,{method:'POST',auth:true,body:{decision:'approved'}});
detail=await request(`/draws/${draw.id}`,{auth:true});
assert.equal(detail.counts.approved,3);
assert.deepEqual(detail.draw.rankPrizes.map(rank=>rank.amount),[1500,600,400]);
const proofResponse=await fetch(`${base}/api/draws/${draw.id}/entries/${entries[0]}/proof`,{headers:{origin:base,cookie:session}});
assert.equal(proofResponse.status,200);assert.equal(proofResponse.headers.get('content-type'),'image/jpeg');assert.equal((await proofResponse.arrayBuffer()).byteLength,4);
await request(`/draws/${draw.id}`,{method:'PATCH',auth:true,body:{status:'closed'}});
const result=await request(`/draws/${draw.id}/spin`,{method:'POST',auth:true,body:{}});
assert.deepEqual(result.winners.map(item=>item.place),[1,2,3]);
assert.deepEqual(result.winners.map(item=>item.payout),[1500,600,400]);
assert.equal(new Set(result.winners.map(item=>item.id)).size,3);
const publicResult=await request(`/public/draws/${draw.slug}`);
assert.equal(publicResult.winners.length,3);
assert.deepEqual(publicResult.winners.map(item=>item.payout),[1500,600,400]);
assert.equal(publicResult.draw.ticketPrice*publicResult.draw.numberCount,3000);
assert.equal((await request(`/public/entries/${result.winners[0].id}`)).entry.place,1);
assert.ok((await request('/events',{auth:true})).events.length>=9);
await request(`/draws/${draw.id}`,{method:'DELETE',auth:true});
const removed=await fetch(`${base}/api/public/draws/${draw.slug}`);
assert.equal(removed.status,404,'removed completed draw should disappear from public pages');

console.log('Passed: setup, login, publish, simultaneous reservation collision, three screenshot proofs, organizer proof access and review, 1st–3rd spin, public result, and history.');
