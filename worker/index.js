const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const COOKIE = "carraa_session";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function fail(message, status = 400, headers = {}) { return json({ error: message }, status, headers); }
function uid() { return crypto.randomUUID(); }
function slugify(value) {
  const core = value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 44) || "draw";
  return `${core}-${crypto.randomUUID().slice(0, 6)}`;
}
function safeEmail(value) { return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254; }
function safeText(value, max) { return typeof value === "string" && value.trim().length <= max; }
function parseRankPrizes(value) {
  try { const ranks=JSON.parse(value||"[]"); return Array.isArray(ranks)?ranks.filter((rank,index)=>rank&&rank.place===index+1&&Number.isInteger(rank.amount)&&rank.amount>0):[]; }
  catch { return []; }
}
function validRankPrizes(value) {
  return Array.isArray(value)&&value.length>=1&&value.length<=10&&value.every((rank,index)=>rank&&rank.place===index+1&&Number.isInteger(rank.amount)&&rank.amount>0&&rank.amount<=100000000);
}
function money(value, currency = "ETB") { return new Intl.NumberFormat("en-ET", { style: "currency", currency, maximumFractionDigits: 0 }).format(value); }
function parseCookie(request, name) {
  const source = request.headers.get("cookie") || "";
  const pair = source.split(";").map(x => x.trim()).find(x => x.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : "";
}
function base64url(bytes) {
  let raw = "";
  for (const byte of new Uint8Array(bytes)) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromBase64url(value) {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function mac(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
async function issueSession(userId, secret) {
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ sub: userId, exp: Date.now() + 1000 * 60 * 60 * 24 * 7 })));
  return `${payload}.${await mac(secret, payload)}`;
}
async function organizer(request, env) {
  const token = parseCookie(request, COOKIE);
  if (!token || !env.SESSION_SECRET) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature || signature !== await mac(env.SESSION_SECRET, payload)) return null;
  try {
    const session = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    if (session.exp < Date.now()) return null;
    return await env.DB.prepare("SELECT id,email FROM organizers WHERE id = ?").bind(session.sub).first();
  } catch { return null; }
}
function cookie(value, age = 604800) {
  return `${COOKIE}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${age}`;
}
async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  // Cloudflare Workers Web Crypto rejects PBKDF2 iteration counts above 100,000.
  // Keep this within the runtime's supported range so setup and sign-in both work.
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 100000, hash: "SHA-256" }, material, 256);
  return base64url(bits);
}
async function authThrottle(env, request, scope, limit) {
  const address = request.headers.get("cf-connecting-ip") || "unknown";
  const key = await mac(env.SESSION_SECRET, `${scope}:${address}`);
  const now = Date.now(), windowMs = 15 * 60 * 1000;
  const current = await env.DB.prepare("SELECT attempt_count,window_started_at,locked_until FROM auth_attempts WHERE scope=? AND key_hash=?").bind(scope,key).first();
  if (current?.locked_until > now) return { key, blocked: true, retryAfter: Math.ceil((current.locked_until-now)/1000) };
  return { key, blocked: false, current, now, windowMs, limit };
}
async function authFailure(env, scope, throttle) {
  const inWindow = throttle.current && throttle.current.window_started_at > throttle.now - throttle.windowMs;
  const count = inWindow ? throttle.current.attempt_count + 1 : 1;
  const started = inWindow ? throttle.current.window_started_at : throttle.now;
  const lockedUntil = count >= throttle.limit ? throttle.now + throttle.windowMs : null;
  await env.DB.prepare("INSERT INTO auth_attempts(scope,key_hash,attempt_count,window_started_at,locked_until) VALUES(?,?,?,?,?) ON CONFLICT(scope,key_hash) DO UPDATE SET attempt_count=excluded.attempt_count,window_started_at=excluded.window_started_at,locked_until=excluded.locked_until").bind(scope,throttle.key,count,started,lockedUntil).run();
  return count >= throttle.limit;
}
async function authSuccess(env, scope, throttle) {
  await env.DB.prepare("DELETE FROM auth_attempts WHERE scope=? AND key_hash=?").bind(scope,throttle.key).run();
}
async function body(request) {
  try { return await request.json(); } catch { return null; }
}
function validSlug(value) { return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value || ""); }
function validReference(value) { return typeof value === "string" && value.trim().length >= 4 && value.trim().length <= 80; }
async function event(env, drawId, type, details = {}) {
  await env.DB.prepare("INSERT INTO draw_events(id,draw_id,event_type,details) VALUES(?,?,?,?)").bind(uid(), drawId, type, JSON.stringify(details)).run();
}
async function ownedDraw(env, drawId, userId) {
  return env.DB.prepare("SELECT * FROM draws WHERE id = ? AND organizer_id = ?").bind(drawId, userId).first();
}
function drawPublic(row) {
  return { id: row.id, slug: row.slug, title: row.title, prize: row.prize, description: row.description, ticketPrice: row.ticket_price, currency: row.currency, numberCount: row.number_count, rules: row.rules, paymentInstructions: row.payment_instructions, rankPrizes: parseRankPrizes(row.rank_prizes), status: row.status, createdAt: row.created_at, updatedAt: row.updated_at, winnerEntryId: row.winner_entry_id };
}
function entryPublic(row, mask = false) {
  return { id: row.id, number: row.number, name: mask ? row.participant_name.split(" ")[0] : row.participant_name, phone: row.phone, paymentReference: row.payment_reference, paymentProofAvailable: Boolean(row.payment_proof), paymentStatus: row.payment_status, createdAt: row.created_at };
}
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  if (path === "/api/health" && method === "GET") return json({ ok: true, service: "carraa" });
  if (path === "/api/auth/status" && method === "GET") {
    const user = await organizer(request, env);
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM organizers").first();
    return json({ authenticated: Boolean(user), email: user?.email || null, needsSetup: !count?.count });
  }
  if (path === "/api/auth/setup" && method === "POST") {
    const input = await body(request);
    if (!input || !env.SETUP_CODE) return fail("Setup PIN is not valid.", 403);
    if (!env.SESSION_SECRET) return fail("Organizer sign-in is not configured yet.",503);
    const throttle = await authThrottle(env,request,"setup",5);
    if (throttle.blocked) return fail("Too many setup attempts. Try again in 15 minutes.",429,{"retry-after":String(throttle.retryAfter)});
    if (input.setupCode !== env.SETUP_CODE) {
      const locked = await authFailure(env,"setup",throttle);
      return fail(locked ? "Too many setup attempts. Try again in 15 minutes." : "Setup PIN is not valid.",locked?429:403,locked?{"retry-after":"900"}:{});
    }
    if (!safeEmail(input.email) || typeof input.password !== "string" || input.password.length < 4 || input.password.length > 128) return fail("Use a valid email and a password of at least 4 characters.");
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM organizers").first();
    if (count?.count) return fail("Organizer setup is already complete. Sign in instead.", 409);
    const id = uid(), salt = base64url(crypto.getRandomValues(new Uint8Array(18)));
    const hash = await passwordHash(input.password, salt);
    await env.DB.prepare("INSERT INTO organizers(id,email,password_hash,password_salt) VALUES(?,?,?,?)").bind(id, input.email.trim().toLowerCase(), hash, salt).run();
    await authSuccess(env,"setup",throttle);
    const token = await issueSession(id, env.SESSION_SECRET);
    return json({ authenticated: true, email: input.email }, 201, { "set-cookie": cookie(token) });
  }
  if (path === "/api/auth/login" && method === "POST") {
    const input = await body(request);
    if (!input || !safeEmail(input.email) || typeof input.password !== "string") return fail("Enter your email and password.");
    if (!env.SESSION_SECRET) return fail("Organizer sign-in is not configured yet.",503);
    const throttle = await authThrottle(env,request,"login",10);
    if (throttle.blocked) return fail("Too many sign-in attempts. Try again in 15 minutes.",429,{"retry-after":String(throttle.retryAfter)});
    const user = await env.DB.prepare("SELECT * FROM organizers WHERE email = ? COLLATE NOCASE").bind(input.email.trim()).first();
    if (!user || await passwordHash(input.password, user.password_salt) !== user.password_hash) {
      const locked = await authFailure(env,"login",throttle);
      return fail(locked ? "Too many sign-in attempts. Try again in 15 minutes." : "Email or password is incorrect.",locked?429:401,locked?{"retry-after":"900"}:{});
    }
    await authSuccess(env,"login",throttle);
    return json({ authenticated: true, email: user.email }, 200, { "set-cookie": cookie(await issueSession(user.id, env.SESSION_SECRET)) });
  }
  if (path === "/api/auth/logout" && method === "POST") return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });

  if (path === "/api/draws" && method === "GET") {
    if (url.searchParams.get("public") === "1") {
      const rows = await env.DB.prepare("SELECT d.*,COUNT(e.id) AS held_count FROM draws d LEFT JOIN entries e ON e.draw_id=d.id WHERE d.status IN ('open','closed','completed') GROUP BY d.id ORDER BY d.created_at DESC LIMIT 40").all();
      return json({ draws: rows.results.map(row => ({ ...drawPublic(row), heldCount: row.held_count || 0 })) });
    }
    const user = await organizer(request, env); if (!user) return fail("Sign in to view your draws.", 401);
    const rows = await env.DB.prepare(`SELECT d.*,
      SUM(CASE WHEN e.payment_status = 'approved' THEN 1 ELSE 0 END) AS approved_count,
      SUM(CASE WHEN e.payment_status = 'pending_review' THEN 1 ELSE 0 END) AS review_count
      FROM draws d LEFT JOIN entries e ON e.draw_id=d.id WHERE d.organizer_id=? GROUP BY d.id ORDER BY d.created_at DESC`).bind(user.id).all();
    return json({ draws: rows.results.map(row => ({ ...drawPublic(row), approvedCount: row.approved_count || 0, reviewCount: row.review_count || 0 })) });
  }
  if (path === "/api/draws" && method === "POST") {
    const user = await organizer(request, env); if (!user) return fail("Sign in to create a draw.", 401);
    const input = await body(request);
    if (!input || !safeText(input.title, 90) || input.title.trim().length < 3 || !safeText(input.prize, 140) || input.prize.trim().length < 2) return fail("Add a draw title and prize.");
    const ticketPrice = Number(input.ticketPrice ?? 100), numberCount = Number(input.numberCount ?? 10);
    if (!Number.isInteger(ticketPrice) || ticketPrice < 0 || ticketPrice > 100000000 || !Number.isInteger(numberCount) || numberCount < 10 || numberCount > 500) return fail("Check the ticket price and number count.");
    const currency = ["ETB","KES","UGX","TZS","USD"].includes(input.currency) ? input.currency : "ETB";
    if(input.rankPrizes!==undefined&&!validRankPrizes(input.rankPrizes))return fail("Add between 1 and 10 ranked prize amounts, in order.");
    const rankPrizes=input.rankPrizes===undefined?[]:input.rankPrizes;
    const id = uid(), slug = slugify(input.title);
    await env.DB.prepare("INSERT INTO draws(id,organizer_id,slug,title,prize,description,ticket_price,currency,number_count,rules,payment_instructions,rank_prizes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id,user.id,slug,input.title.trim(),input.prize.trim(),safeText(input.description || "",500) ? (input.description || "").trim() : "",ticketPrice,currency,numberCount,safeText(input.rules || "",1200) ? (input.rules || "").trim() : "",safeText(input.paymentInstructions || "",1000) ? (input.paymentInstructions || "").trim() : "",JSON.stringify(rankPrizes)).run();
    await event(env,id,"draw_created");
    return json({ draw: drawPublic(await ownedDraw(env,id,user.id)) },201);
  }

  const publicDrawMatch = path.match(/^\/api\/public\/draws\/([a-z0-9-]+)$/);
  if (publicDrawMatch && method === "GET") {
    const row = await env.DB.prepare("SELECT * FROM draws WHERE slug=?").bind(publicDrawMatch[1]).first();
    if (!row || row.status === "draft") return fail("This draw is not available.",404);
    const entries = await env.DB.prepare("SELECT number,payment_status FROM entries WHERE draw_id=? ORDER BY number").bind(row.id).all();
    const winner = row.winner_entry_id ? await env.DB.prepare("SELECT e.number,e.participant_name FROM entries e WHERE e.id=?").bind(row.winner_entry_id).first() : null;
    const winners = await env.DB.prepare("SELECT dw.place,e.id,e.number,e.participant_name AS name FROM draw_winners dw JOIN entries e ON e.id=dw.entry_id WHERE dw.draw_id=? ORDER BY dw.place").bind(row.id).all();
    const rankPrizes=drawPublic(row).rankPrizes;
    return json({ draw: drawPublic(row), numbers: entries.results.map(e => ({ number: e.number, status: e.payment_status })), winner: winner ? { number: winner.number, name: winner.participant_name,payout:rankPrizes[0]?.amount||0 } : null, winners: winners.results.map(item=>({place:item.place,id:item.id,number:item.number,name:item.name,payout:rankPrizes[item.place-1]?.amount||0})) });
  }
  const participantMatch = path.match(/^\/api\/public\/draws\/([a-z0-9-]+)\/entries$/);
  if (participantMatch && method === "POST") {
    const row = await env.DB.prepare("SELECT * FROM draws WHERE slug=?").bind(participantMatch[1]).first();
    if (!row || row.status !== "open") return fail("This draw is not open for entries.",409);
    const input = await body(request);
    const number = Number(input?.number);
    if (!Number.isInteger(number) || number < 1 || number > row.number_count) return fail("Choose an available number.");
    if (typeof input?.name !== "string" || input.name.trim().length < 2 || input.name.trim().length > 80) return fail("Enter your name.");
    const phone = typeof input.phone === "string" ? input.phone.trim() : "";
    if (!/^\+?[0-9 ()-]{8,22}$/.test(phone)) return fail("Enter a valid phone number.");
    const id = uid();
    try {
      await env.DB.prepare("INSERT INTO entries(id,draw_id,number,participant_name,phone) VALUES(?,?,?,?,?)").bind(id,row.id,number,input.name.trim(),phone).run();
    } catch (error) {
      const taken=await env.DB.prepare("SELECT 1 AS taken FROM entries WHERE draw_id=? AND number=?").bind(row.id,number).first();
      if(taken)return fail("That number was just taken by another participant. Choose another one.",409);
      throw error;
    }
    await event(env,row.id,"entry_created",{number});
    return json({ entryId:id, number, paymentInstructions:row.payment_instructions, amount:row.ticket_price, currency:row.currency },201);
  }
  const entryPaymentMatch = path.match(/^\/api\/public\/entries\/([0-9a-f-]+)\/payment$/);
  if (entryPaymentMatch && method === "POST") {
    const input = await body(request);
    const proof=input?.proof;
    if (typeof proof!=="string"||proof.length>1400000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(proof)) return fail("Upload a clear payment screenshot under 1 MB.");
    const entry = await env.DB.prepare("SELECT e.*,d.status AS draw_status FROM entries e JOIN draws d ON d.id=e.draw_id WHERE e.id=?").bind(entryPaymentMatch[1]).first();
    if (!entry || entry.draw_status !== "open") return fail("This entry can no longer be updated.",404);
    if (entry.payment_status === "approved") return fail("Payment is already confirmed.",409);
    await env.DB.prepare("UPDATE entries SET payment_proof=?,payment_reference='',payment_status='pending_review',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(proof,entry.id).run();
    await event(env,entry.draw_id,"payment_proof_submitted",{number:entry.number});
    return json({ status:"pending_review", message:"Payment screenshot sent for review." });
  }
  const entryStatusMatch = path.match(/^\/api\/public\/entries\/([0-9a-f-]+)$/);
  if (entryStatusMatch && method === "GET") {
    const entry = await env.DB.prepare("SELECT e.id,e.number,e.payment_status,e.payment_reference,d.slug,d.status AS draw_status,d.winner_entry_id,d.payment_instructions,d.ticket_price,d.currency,d.rank_prizes,dw.place AS winner_place FROM entries e JOIN draws d ON d.id=e.draw_id LEFT JOIN draw_winners dw ON dw.entry_id=e.id WHERE e.id=?").bind(entryStatusMatch[1]).first();
    if (!entry) return fail("Entry not found.",404);
    const payout=parseRankPrizes(entry.rank_prizes)[(entry.winner_place||1)-1]?.amount||0;
    return json({ entry:{ id:entry.id,number:entry.number,paymentStatus:entry.payment_status,paymentReference:entry.payment_reference,won:Boolean(entry.winner_place)||entry.winner_entry_id===entry.id,place:entry.winner_place||null,payout,drawStatus:entry.draw_status,slug:entry.slug,paymentInstructions:entry.payment_instructions,amount:entry.ticket_price,currency:entry.currency } });
  }

  const paymentProofMatch=path.match(/^\/api\/draws\/([0-9a-f-]+)\/entries\/([0-9a-f-]+)\/proof$/);
  if(paymentProofMatch&&method==="GET"){
    const user=await organizer(request,env);if(!user)return fail("Sign in to view payment screenshots.",401);
    const draw=await ownedDraw(env,paymentProofMatch[1],user.id);if(!draw)return fail("Draw not found.",404);
    const entry=await env.DB.prepare("SELECT payment_proof FROM entries WHERE id=? AND draw_id=?").bind(paymentProofMatch[2],draw.id).first();
    if(!entry?.payment_proof)return fail("Payment screenshot not found.",404);
    const raw=atob(entry.payment_proof.slice("data:image/jpeg;base64,".length)),bytes=Uint8Array.from(raw,char=>char.charCodeAt(0));
    return new Response(bytes,{headers:{"content-type":"image/jpeg","content-disposition":"inline; filename=payment-proof.jpg","cache-control":"no-store","x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin","content-security-policy":"default-src 'none'; sandbox"}});
  }

  const organizerDrawMatch = path.match(/^\/api\/draws\/([0-9a-f-]+)$/);
  if (organizerDrawMatch && method === "DELETE") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to remove a draw.",401);
    const row = await ownedDraw(env,organizerDrawMatch[1],user.id); if (!row) return fail("Draw not found.",404);
    if (row.status === "open") return fail("Close entries before removing an open draw.",409);
    const removed = await env.DB.prepare("DELETE FROM draws WHERE id=? AND organizer_id=? AND status IN ('draft','closed','completed')").bind(row.id,user.id).run();
    if (!removed.meta.changes) return fail("This draw could not be removed. Refresh and try again.",409);
    return json({ok:true});
  }
  if (organizerDrawMatch && method === "GET") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to view this draw.",401);
    const row = await ownedDraw(env,organizerDrawMatch[1],user.id); if (!row) return fail("Draw not found.",404);
    const entries = await env.DB.prepare("SELECT * FROM entries WHERE draw_id=? ORDER BY number").bind(row.id).all();
    const winners = await env.DB.prepare("SELECT dw.place,e.id,e.number,e.participant_name AS name FROM draw_winners dw JOIN entries e ON e.id=dw.entry_id WHERE dw.draw_id=? ORDER BY dw.place").bind(row.id).all();
    const events = await env.DB.prepare("SELECT event_type,details,created_at FROM draw_events WHERE draw_id=? ORDER BY created_at DESC LIMIT 30").bind(row.id).all();
    const count = { approved:0,pending_review:0,awaiting_payment:0,rejected:0 };
    for (const e of entries.results) count[e.payment_status]++;
    const rankPrizes=drawPublic(row).rankPrizes;
    return json({ draw:drawPublic(row),entries:entries.results.map(e=>entryPublic(e)),counts:count,winners:winners.results.map(item=>({...item,payout:rankPrizes[item.place-1]?.amount||0})),events:events.results });
  }
  if (organizerDrawMatch && method === "PATCH") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to update this draw.",401);
    const row = await ownedDraw(env,organizerDrawMatch[1],user.id); if (!row) return fail("Draw not found.",404);
    if (row.status === "completed") return fail("Completed draws cannot be edited.",409);
    const input = await body(request);
    if (!input) return fail("Add draw details to save.");
    if (row.status !== 'draft' && Object.keys(input).some(key=>key!=='status')) return fail("Draw details are locked after publishing.",409);
    if (input.status !== undefined && !["draft","open","closed"].includes(input.status)) return fail("Choose a valid draw status.");
    if (input.rankPrizes!==undefined&&!validRankPrizes(input.rankPrizes)) return fail("Add between 1 and 10 ranked prize amounts, in order.");
    for (const key of ['title','prize','description','rules','paymentInstructions']) if (input[key]!==undefined&&typeof input[key]!=='string') return fail(`Check the ${key} field.`);
    const title=input.title===undefined?row.title:input.title.trim(), prize=input.prize===undefined?row.prize:input.prize.trim();
    const description=input.description===undefined?row.description:input.description.trim(), rules=input.rules===undefined?row.rules:input.rules.trim();
    const paymentInstructions=input.paymentInstructions===undefined?row.payment_instructions:input.paymentInstructions.trim();
    const rankPrizes=input.rankPrizes===undefined?row.rank_prizes:JSON.stringify(input.rankPrizes);
    const ticketPrice=input.ticketPrice===undefined?row.ticket_price:Number(input.ticketPrice), numberCount=input.numberCount===undefined?row.number_count:Number(input.numberCount);
    const currency=input.currency===undefined?row.currency:input.currency;
    if (!safeText(title,90)||title.length<3||!safeText(prize,140)||prize.length<2||!safeText(description,500)||!safeText(rules,1200)||!safeText(paymentInstructions,1000)) return fail("Check the draw name, prize, description, rules, and payment instructions.");
    if (!Number.isInteger(ticketPrice)||ticketPrice<0||ticketPrice>100000000||!Number.isInteger(numberCount)||numberCount<10||numberCount>500||!['ETB','KES','UGX','TZS','USD'].includes(currency)) return fail("Check the price, currency, and number count.");
    const occupied=await env.DB.prepare("SELECT COUNT(*) AS count,MAX(number) AS highest FROM entries WHERE draw_id=?").bind(row.id).first();
    if (numberCount<(occupied?.count||0)||(occupied?.highest&&numberCount<occupied.highest)) return fail("Number range can’t be smaller than the numbers already reserved.",409);
    const nextStatus=input.status===undefined?row.status:input.status;
    if (nextStatus === "open" && (!title || !prize || !paymentInstructions)) return fail("Add payment instructions before publishing.");
    await env.DB.prepare("UPDATE draws SET title=?,prize=?,description=?,ticket_price=?,currency=?,number_count=?,rules=?,payment_instructions=?,rank_prizes=?,status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
      .bind(title,prize,description,ticketPrice,currency,numberCount,rules,paymentInstructions,rankPrizes,nextStatus,row.id).run();
    await event(env,row.id,input.status!==undefined&&Object.keys(input).length===1?`draw_${nextStatus}`:'draw_updated');
    return json({draw:drawPublic(await ownedDraw(env,row.id,user.id))});
  }
  const paymentReviewMatch = path.match(/^\/api\/draws\/([0-9a-f-]+)\/entries\/([0-9a-f-]+)\/review$/);
  if (paymentReviewMatch && method === "POST") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to review payments.",401);
    const row = await ownedDraw(env,paymentReviewMatch[1],user.id); if (!row) return fail("Draw not found.",404);
    if (row.status !== "open") return fail("Close the draw only after all payment reviews are complete.",409);
    const input = await body(request); if (!["approved","rejected"].includes(input?.decision)) return fail("Choose confirm or reject.");
    const result = await env.DB.prepare("UPDATE entries SET payment_status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND draw_id=? AND payment_status='pending_review'").bind(input.decision,paymentReviewMatch[2],row.id).run();
    if (!result.meta.changes) return fail("This payment is no longer waiting for review.",409);
    const entry = await env.DB.prepare("SELECT number FROM entries WHERE id=?").bind(paymentReviewMatch[2]).first();
    await event(env,row.id,`payment_${input.decision}`,{number:entry.number});
    return json({ok:true});
  }
  const runDrawMatch = path.match(/^\/api\/draws\/([0-9a-f-]+)\/spin$/);
  if (runDrawMatch && method === "POST") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to start the draw.",401);
    const row = await ownedDraw(env,runDrawMatch[1],user.id); if (!row) return fail("Draw not found.",404);
    if (row.status !== "closed") return fail("Close the draw before spinning.",409);
    const rankPrizes=drawPublic(row).rankPrizes;
    const winnerCount=rankPrizes.length||3;
    const entries = await env.DB.prepare("SELECT id,number,participant_name FROM entries WHERE draw_id=? AND payment_status='approved' ORDER BY number").bind(row.id).all();
    if (entries.results.length<winnerCount) return fail(`Confirm at least ${winnerCount} numbers for the configured winner ranks.`,409);
    const pool=[...entries.results];
    for(let i=pool.length-1;i>0;i--){const buffer=new Uint32Array(1);crypto.getRandomValues(buffer);const j=buffer[0]%(i+1);[pool[i],pool[j]]=[pool[j],pool[i]];}
    const winners=pool.slice(0,winnerCount).map((entry,index)=>({id:entry.id,number:entry.number,name:entry.participant_name,place:index+1,payout:rankPrizes[index]?.amount||0}));
    try{
      const results=await env.DB.batch([
        env.DB.prepare("UPDATE draws SET status='completed',winner_entry_id=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='closed'").bind(winners[0].id,row.id),
        ...winners.map(item=>env.DB.prepare("INSERT INTO draw_winners(draw_id,entry_id,place) VALUES(?,?,?)").bind(row.id,item.id,item.place))
      ]);
      if(!results[0]?.meta?.changes)return fail("This draw has just been completed.",409);
    }catch(error){const latest=await ownedDraw(env,row.id,user.id);if(latest?.status==='completed')return fail("This draw has just been completed.",409);throw error;}
    await event(env,row.id,"draw_completed",{winners:winners.map(item=>({place:item.place,number:item.number,payout:item.payout,entryId:item.id})),eligibleCount:entries.results.length});
    return json({winner:winners[0],winners,eligibleCount:entries.results.length});
  }
  if (path === "/api/events" && method === "GET") {
    const user = await organizer(request,env); if (!user) return fail("Sign in to view history.",401);
    const rows = await env.DB.prepare("SELECT de.event_type,de.details,de.created_at,d.title,d.slug FROM draw_events de JOIN draws d ON d.id=de.draw_id WHERE d.organizer_id=? ORDER BY de.created_at DESC LIMIT 100").bind(user.id).all();
    return json({events:rows.results});
  }
  return fail("Not found.",404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        const origin = request.headers.get("origin");
        const allowedOrigins = new Set((env.ALLOWED_ORIGINS || "").split(",").map(value=>value.trim()).filter(Boolean));
        if (origin && origin !== url.origin && !allowedOrigins.has(origin)) return fail("Request origin is not allowed.",403);
      }
      try { return await handle(request,env); }
      catch (error) { console.error("CARRAA API error",error); return fail("Something went wrong. Please try again.",500); }
    }
    return env.ASSETS.fetch(request);
  }
};
