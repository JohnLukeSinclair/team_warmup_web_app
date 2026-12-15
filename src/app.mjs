const encoder = new TextEncoder();
const lifetime = 7 * 24 * 60 * 60;
const workFactor = 100000;
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const hash = async value => hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const redirect = url => new Response(null, { status: 303, headers: { Location: url } });

class ClientError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function field(value, label, max) {
  if (typeof value !== "string" || !value.trim()) throw new ClientError(400, "Enter " + label + ".");
  if ([...value.trim()].length > max) throw new ClientError(400, "Use at most " + max + " characters for " + label + ".");
  return value.trim();
}

async function body(request) {
  const origin = request.headers.get("Origin");
  if (origin !== new URL(request.url).origin) throw new ClientError(403, "Please submit from this site.");
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
    throw new ClientError(415, "Send a JSON request.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ClientError(400, "Enter the required fields.");
  const decoder = new TextDecoder();
  let text = "", size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > 4096) { await reader.cancel(); throw new ClientError(413, "The submitted text is too long."); }
    text += decoder.decode(part.value, { stream: true });
  }
  try {
    const value = JSON.parse(text + decoder.decode());
    if (!value || Array.isArray(value) || typeof value !== "object") throw new Error();
    return value;
  } catch { throw new ClientError(400, "Enter the required fields."); }
}

async function derive(password, salt, rounds) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: rounds }, key, 256));
}

function equal(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

function sessionCookie(url) {
  const secure = url.protocol === "https:";
  const name = secure ? "__Host-dayfold" : "dayfold_local";
  return { name, format: (value, age) => name + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age + (secure ? "; Secure" : "") };
}

async function session(request, db, cookie) {
  const token = (request.headers.get("Cookie") || "").split(/;\s*/).find(p => p.startsWith(cookie.name + "="))?.split("=")[1];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return db.prepare(`SELECT s.token_hash, a.id, a.email FROM sessions s
    JOIN accounts a ON a.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?`)
    .bind(await hash(token), Date.now()).first();
}

async function limit(db, bucket, max, now) {
  const key = await hash(bucket);
  const row = await db.prepare(`INSERT INTO auth_limits(bucket, attempts, expires) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET attempts = CASE WHEN expires <= ? THEN 1 ELSE attempts + 1 END,
    expires = CASE WHEN expires <= ? THEN excluded.expires ELSE expires END RETURNING attempts`)
    .bind(key, now + 10 * 60 * 1000, now, now).first();
  if (row.attempts > max) throw new ClientError(429, "Too many attempts. Try again in 10 minutes.");
}

async function authenticate(request, db, cookie, mode, clientIP) {
  const input = await body(request);
  const email = field(input.email, "an email address", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ClientError(400, "Enter a valid email address.");
  const password = input.password;
  if (typeof password !== "string" || !password.length) throw new ClientError(400, "Enter a password.");
  if (password.length > 128) throw new ClientError(400, "Use a password of at most 128 characters.");
  if (mode === "signup" && password.length < 10) throw new ClientError(400, "Use at least 10 characters for your password.");
  const now = Date.now();
  await limit(db, mode + ":ip:" + clientIP, mode === "signup" ? 25 : 100, now);
  if (mode === "login") await limit(db, "login:email:" + email, 25, now);
  const statements = [];
  let id;
  if (mode === "signup") {
    id = crypto.randomUUID();
    const salt = random(16);
    const digest = await derive(password, salt, workFactor);
    statements.push(db.prepare("INSERT INTO accounts(id,email,salt,digest,rounds) VALUES(?,?,?,?,?)")
      .bind(id, email, salt, digest, workFactor));
  } else {
    const account = await db.prepare("SELECT * FROM accounts WHERE email = ?").bind(email).first();
    const actual = await derive(password, account?.salt || "unused-dummy-salt", account?.rounds || workFactor);
    if (!account || !equal(actual, account.digest)) throw new ClientError(401, "Email or password is incorrect.");
    id = account.id;
  }
  const token = random(32);
  statements.push(db.prepare("DELETE FROM sessions WHERE expires <= ?").bind(now),
    db.prepare("DELETE FROM auth_limits WHERE expires <= ?").bind(now),
    db.prepare("INSERT INTO sessions(token_hash,user_id,expires) VALUES (?,?,?)").bind(await hash(token), id, now + lifetime * 1000));
  try { await db.batch(statements); }
  catch (error) {
    if (mode === "signup" && String(error.message).includes("UNIQUE constraint failed: accounts.email")) {
      throw new ClientError(409, "This email already has an account. Sign in instead.");
    }
    throw error;
  }
  return json({ email }, mode === "signup" ? 201 : 200, { "Set-Cookie": cookie.format(token, lifetime) });
}

function githubEnabled(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

// GitHub accounts use a stable numeric provider ID in a namespace that cannot
// be registered as an email. Never merge an unverified password account.
async function githubAuth(request, env, url, cookie, clientIP) {
  if (!githubEnabled(env)) throw new ClientError(404, "GitHub sign-in is unavailable.");
  const callback = url.origin + "/auth/github/callback";
  const name = cookie.name + "_oauth";
  const format = (value, age) => cookie.format(value, age).replace(cookie.name + "=", name + "=");
  if (url.pathname === "/auth/github") {
    await limit(env.DB, "github:ip:" + clientIP, 60, Date.now());
    const state = random(32), verifier = random(32);
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
    const query = new URLSearchParams({ client_id:env.GITHUB_CLIENT_ID, redirect_uri:callback,
      state, code_challenge:challenge, code_challenge_method:"S256" });
    const response = redirect("https://github.com/login/oauth/authorize?" + query);
    response.headers.append("Set-Cookie",format(state+"."+verifier,600));
    return response;
  }
  const flow = (request.headers.get("Cookie") || "").split(/;\s*/).find(s=>s.startsWith(name+"="))?.split("=")[1];
  const code = url.searchParams.get("code");
  const result = redirect("/login?github=failed");
  result.headers.append("Set-Cookie",format("",0));
  if (!code || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(flow || "")) return result;
  const [state, verifier] = flow.split(".");
  if (!equal(state, url.searchParams.get("state") || "")) return result;
  let profile;
  try {
    // This Worker uses a compatibility date before redirect: "error" support.
    // Never forward credentials to redirects. Both requests reject non-2xx responses.
    const token = await fetch("https://github.com/login/oauth/access_token", {
      method:"POST", redirect:"manual", headers:{
        Accept:"application/json", "Content-Type":"application/x-www-form-urlencoded", "User-Agent":"Dayfold"
      },
      body:new URLSearchParams({client_id:env.GITHUB_CLIENT_ID, client_secret:env.GITHUB_CLIENT_SECRET,
        code, redirect_uri:callback, code_verifier:verifier}).toString()
    });
    if (!token.ok) return result;
    const { access_token } = await token.json();
    if (!access_token) return result;
    const info = await fetch("https://api.github.com/user", {redirect:"manual",headers:{
      Accept:"application/vnd.github+json", "User-Agent":"Dayfold", Authorization:"Bearer "+access_token
    }});
    if (!info.ok) return result;
    profile = await info.json();
  } catch { return result; }
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0) return result;
  const key = "GitHub #" + profile.id, now = Date.now(), token = random(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO accounts(id,email,salt,digest,rounds) VALUES(?,?,?,?,?) ON CONFLICT(email) DO NOTHING")
      .bind(crypto.randomUUID(), key, random(16), random(32), workFactor),
    env.DB.prepare("DELETE FROM sessions WHERE expires <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires) SELECT ?,id,? FROM accounts WHERE email=?")
      .bind(await hash(token), now+lifetime*1000, key)
  ]);
  result.headers.set("Location","/");
  result.headers.append("Set-Cookie",cookie.format(token,lifetime));
  return result;
}

function dueDate(value) {
  if (value === null || value === "") return null;
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value >= "0001-01-01") {
    const date = new Date(value+"T00:00:00Z");
    if (Number.isFinite(date.valueOf()) && date.toISOString().startsWith(value)) return value;
  }
  throw new ClientError(400,"Choose a valid due date.");
}

const order = "d.position IS NULL, d.position, i.created, i.id";
const access = "(l.user_id=? OR EXISTS (SELECT 1 FROM list_readers r WHERE r.list_id=l.id AND r.reader_id=?))";
const missing = () => new ClientError(404, "List or item not found.");

// Rank the current group in one atomic statement. A stale target cannot move
// an item across lists or toggle its completion status.
async function moveItem(db, id, userId, itemId, input) {
  if (!["before","after"].includes(input.side) || typeof input.target !== "string" || input.target === itemId)
    throw new ClientError(400,"Choose another item to move beside.");
  const result = await db.prepare(`WITH ranked AS MATERIALIZED (
      SELECT i.id, row_number() OVER (ORDER BY ${order}) AS n
      FROM items i JOIN lists l ON l.id=i.list_id LEFT JOIN item_details d ON d.item_id=i.id
      WHERE l.id=? AND l.user_id=? AND i.done=(SELECT done FROM items WHERE list_id=l.id AND id=?)
    ), destination AS (SELECT 2*n+? AS slot FROM ranked WHERE id=?)
    INSERT INTO item_details(item_id,position)
      SELECT id, row_number() OVER (ORDER BY CASE WHEN id=? THEN slot ELSE 2*n END)
      FROM ranked CROSS JOIN destination WHERE true
      ON CONFLICT(item_id) DO UPDATE SET position=excluded.position`)
    .bind(id,userId,itemId,input.side==="before"?-1:1,input.target,itemId).run();
  if (!result.meta.changes) throw new ClientError(409,"The list changed. Refresh and try again.");
  return json({ok:true});
}

async function listAPI(request, db, user, path) {
  const method = request.method;
  if (path === "/api/lists") {
    if (method === "GET") {
      const { results } = await db.prepare(`SELECT l.id, l.name, l.user_id<>? AS shared, COUNT(i.id) AS total,
        COUNT(CASE WHEN i.done=0 THEN 1 END) AS open FROM lists l LEFT JOIN items i ON i.list_id=l.id
        WHERE ${access} GROUP BY l.id ORDER BY shared,l.created,l.id`).bind(user.id,user.id,user.id).all();
      return json({ email:user.email, code:user.id, lists:results });
    }
    if (method === "POST") {
      const name = field((await body(request)).name, "a list name", 80), id = crypto.randomUUID();
      await db.prepare("INSERT INTO lists(id,user_id,name,created) VALUES(?,?,?,?)").bind(id,user.id,name,Date.now()).run();
      return json({ id }, 201);
    }
  }
  const match = /^\/api\/lists\/([a-f0-9-]{36})(?:\/(items|readers)(?:\/([a-f0-9-]{36}))?)?$/.exec(path);
  if (!match) throw missing();
  const [, id, collection, itemId] = match;
  const reading = method==="GET" && !collection;
  const list = await db.prepare(`SELECT l.id,l.name,l.user_id<>? AS shared FROM lists l
    WHERE l.id=? AND ${reading ? access : "l.user_id=?"}`)
    .bind(user.id,id,user.id,...(reading ? [user.id] : [])).first();
  if (!list) throw missing();
  if (reading) {
    const rows = await db.prepare(`SELECT i.id, i.text, i.done, d.due FROM items i JOIN lists l ON l.id=i.list_id
      LEFT JOIN item_details d ON d.item_id=i.id WHERE i.list_id=? AND ${access}
      ORDER BY i.done,${order}`).bind(id,user.id,user.id).all();
    const readers = list.shared ? [] : (await db.prepare(
      "SELECT reader_id AS code, label FROM list_readers WHERE list_id=? ORDER BY label").bind(id).all()).results;
    const completed = rows.results.filter(i=>i.done).map(i=>i.id).sort().join(",");
    return json({ ...list, readers, completedKey:completed ? await hash(completed) : null, items:rows.results.map(i=>({...i,done:Boolean(i.done)})) });
  }
  const input = await body(request);
  let statement;
  if (!collection && method === "PATCH") {
    statement = db.prepare("UPDATE lists SET name=? WHERE id=? AND user_id=?").bind(field(input.name,"a list name",80),id,user.id);
  } else if (!collection && method === "DELETE") {
    if (input.confirm !== true) throw new ClientError(400,"Confirm deletion of this list.");
    statement = db.prepare("DELETE FROM lists WHERE id=? AND user_id=?").bind(id,user.id);
  } else if (collection === "readers") {
    if (method==="POST" && !itemId) {
      const code = field(input.code,"a sharing code",36).toLowerCase();
      const label = field(input.label,"a name for this reader",60);
      if (code===user.id) throw new ClientError(400,"Use the other person’s code.");
      await limit(db,"share:"+user.id,60,Date.now());
      const result = await db.prepare(`INSERT INTO list_readers(list_id,reader_id,label)
        SELECT l.id,a.id,? FROM lists l JOIN accounts a ON a.id=? WHERE l.id=? AND l.user_id=?
        ON CONFLICT(list_id,reader_id) DO UPDATE SET label=excluded.label`).bind(label,code,id,user.id).run();
      if (!result.meta.changes) throw new ClientError(400,"Check the sharing code and try again.");
      return json({ok:true});
    }
    if (method==="DELETE" && itemId)
      statement=db.prepare("DELETE FROM list_readers WHERE list_id=? AND reader_id=?").bind(id,itemId);
  } else if (collection === "items" && !itemId && method === "DELETE") {
    if (input.confirm!==true || !Number.isSafeInteger(input.count) || input.count<1)
      throw new ClientError(400,"Confirm clearing completed items.");
    // Verify the exact set at confirmation and again inside the delete.
    const completedSQL = "SELECT group_concat(id, ',') AS ids FROM (SELECT id FROM items WHERE list_id=? AND done=1 ORDER BY id)";
    const {ids} = await db.prepare(completedSQL).bind(id).first();
    if (!ids || ids.split(",").length!==input.count || await hash(ids)!==input.completedKey)
      throw new ClientError(409,"Completed items changed. Refresh and try again.");
    const result = await db.prepare(`DELETE FROM items WHERE list_id=? AND done=1
      AND list_id IN (SELECT id FROM lists WHERE user_id=?)
      AND (${completedSQL})=?`).bind(id,user.id,id,ids).run();
    if (!result.meta.changes) throw new ClientError(409,"Completed items changed. Refresh and try again.");
    return json({ok:true});
  } else if (collection === "items" && !itemId && method === "POST") {
    const item = crypto.randomUUID(), due = dueDate(input.due ?? null);
    const insert = db.prepare(`INSERT INTO items(id,list_id,text,created) SELECT ?,id,?,? FROM lists WHERE id=? AND user_id=?`)
      .bind(item,field(input.text,"item text",300),Date.now(),id,user.id);
    const [result] = await db.batch(due ? [insert,db.prepare("INSERT INTO item_details(item_id,due) VALUES(?,?)").bind(item,due)] : [insert]);
    if (!result.meta.changes) throw missing();
    return json({ id:item },201);
  } else if (collection==="items" && itemId) {
    const scope = " WHERE id=? AND list_id=? AND list_id IN (SELECT id FROM lists WHERE user_id=?)";
    const args = [itemId,id,user.id];
    if (method === "DELETE") statement = db.prepare("DELETE FROM items" + scope).bind(...args);
    if (method === "PATCH") {
      if (Object.hasOwn(input,"target")) return moveItem(db,id,user.id,itemId,input);
      const text=Object.hasOwn(input,"text"), due=Object.hasOwn(input,"due");
      if ((text || due) && !Object.hasOwn(input,"done")) {
        const updates=[];
        if (text) updates.push(db.prepare("UPDATE items SET text=?" + scope).bind(field(input.text,"item text",300),...args));
        if (due) updates.push(db.prepare("INSERT INTO item_details(item_id,due) SELECT id,? FROM items" + scope +
          " ON CONFLICT(item_id) DO UPDATE SET due=excluded.due").bind(dueDate(input.due),...args));
        if (!(await db.batch(updates))[0].meta.changes) throw missing();
        return json({ok:true});
      }
      if (typeof input.done!=="boolean" || text || due) throw new ClientError(400,"Supply text, a due date or a completion status.");
      statement = db.prepare("UPDATE items SET done=?" + scope).bind(Number(input.done),...args);
    }
  }
  if (!statement) throw new ClientError(405,"This action is unavailable.");
  if (!(await statement.run()).meta.changes) throw missing();
  return json({ ok:true });
}

export function createApp(assets, upgrade = []) {
  // Existing dashboard installations may only have the original schema.
  // Check once per Worker instance and apply only idempotent additive DDL.
  let ready = false;
  async function ensureSchema(db) {
    if (ready || !upgrade.length) return;
    const row = await db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('item_details','list_readers','reader_lists')").first();
    if (row.n !== 3) {
      for (const sql of upgrade) await db.prepare(sql).run();
    }
    ready = true;
  }
  return { async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const cookie = sessionCookie(url);
    let response;
    try {
      if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname) && url.protocol !== "https:") {
        url.protocol = "https:";
        return Response.redirect(url.href, 308);
      }
      const clientIP = env.CLIENT_IP || request.headers.get("CF-Connecting-IP") || "local";
      const asset = assets[path];
      if (asset && Object.hasOwn(assets,path) && request.method === "GET") {
        response = new Response(asset.text, { headers: { "Content-Type": asset.type } });
      } else if (path === "/health" && request.method === "GET") {
        await ensureSchema(env.DB);
        await env.DB.prepare("SELECT id FROM accounts LIMIT 1").first();
        response = json({ ok: true });
      } else if (request.method==="GET" && ["/auth/github","/auth/github/callback"].includes(path)) {
        response = await githubAuth(request,env,url,cookie,clientIP);
      } else if (request.method === "POST" && ["/api/login","/api/signup"].includes(path)) {
        response = await authenticate(request,env.DB,cookie,path.slice(5),clientIP);
      } else {
        const user = await session(request,env.DB,cookie);
        if (path.startsWith("/api/")) {
          if (!user) throw new ClientError(401,"Sign in to access your lists.");
          if (path === "/api/logout" && request.method === "POST") {
            await body(request);
            await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(user.token_hash).run();
            response = json({ ok:true },200,{ "Set-Cookie":cookie.format("",0) });
          } else {
            await ensureSchema(env.DB);
            response = await listAPI(request,env.DB,user,path);
          }
        } else if (request.method !== "GET") throw new ClientError(405,"This action is unavailable.");
        else if (["/login","/signup"].includes(path)) {
          response = user ? redirect("/") : new Response(assets.authHTML.text.replace("<!--github-->", githubEnabled(env) ? '<a class="secondary github" href="/auth/github">Continue with GitHub</a><p class="hint">GitHub opens a separate notebook from email sign-in.</p>' : ""),{headers:{"Content-Type":"text/html; charset=utf-8"}});
        } else if (!user) response = redirect("/login");
        else if (path === "/" || /^\/lists\/[a-f0-9-]{36}$/.test(path)) {
          response = new Response(assets.appHTML.text,{headers:{"Content-Type":"text/html; charset=utf-8"}});
        } else throw new ClientError(404,"Page not found.");
      }
    } catch (error) {
      if (!(error instanceof ClientError)) console.error("Dayfold request failed", error.name, error.message);
      response = json({ error: error instanceof ClientError ? error.message : "Something went wrong. Please try again." }, error.status || 500);
    }
    response.headers.set("Cache-Control","no-store");
    response.headers.set("X-Content-Type-Options","nosniff");
    response.headers.set("Referrer-Policy","no-referrer");
    response.headers.set("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (url.protocol === "https:") response.headers.set("Strict-Transport-Security","max-age=31536000");
    return response;
  }};
}
