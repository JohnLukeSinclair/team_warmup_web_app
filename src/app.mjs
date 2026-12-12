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

async function listAPI(request, db, user, path) {
  const method = request.method;
  if (path === "/api/lists") {
    if (method === "GET") {
      const { results } = await db.prepare(`SELECT l.id, l.name, COUNT(i.id) AS total,
        COUNT(CASE WHEN i.done=0 THEN 1 END) AS open FROM lists l LEFT JOIN items i ON i.list_id=l.id
        WHERE l.user_id=? GROUP BY l.id ORDER BY l.created,l.id`).bind(user.id).all();
      return json({ email: user.email, lists: results });
    }
    if (method === "POST") {
      const name = field((await body(request)).name, "a list name", 80), id = crypto.randomUUID();
      await db.prepare("INSERT INTO lists(id,user_id,name,created) VALUES(?,?,?,?)").bind(id,user.id,name,Date.now()).run();
      return json({ id }, 201);
    }
  }
  const match = /^\/api\/lists\/([a-f0-9-]{36})(?:\/(items)(?:\/([a-f0-9-]{36}))?)?$/.exec(path);
  if (!match) throw new ClientError(404, "List or item not found.");
  const [, id, collection, itemId] = match;
  const list = await db.prepare("SELECT id,name FROM lists WHERE id=? AND user_id=?").bind(id,user.id).first();
  if (!list) throw new ClientError(404, "List or item not found.");
  if (method === "GET" && !collection) {
    const rows = await db.prepare(`SELECT i.id, i.text, i.done FROM items i JOIN lists l ON l.id=i.list_id
      WHERE i.list_id=? AND l.user_id=? ORDER BY i.done,i.created,i.id`).bind(id,user.id).all();
    return json({ ...list, items: rows.results.map(i => ({ ...i, done: Boolean(i.done) })) });
  }
  const input = await body(request);
  let statement;
  if (!collection && method === "PATCH") {
    statement = db.prepare("UPDATE lists SET name=? WHERE id=? AND user_id=?").bind(field(input.name,"a list name",80),id,user.id);
  } else if (!collection && method === "DELETE") {
    if (input.confirm !== true) throw new ClientError(400,"Confirm deletion of this list.");
    statement = db.prepare("DELETE FROM lists WHERE id=? AND user_id=?").bind(id,user.id);
  } else if (collection && !itemId && method === "POST") {
    const item = crypto.randomUUID();
    const result = await db.prepare(`INSERT INTO items(id,list_id,text,created) SELECT ?,id,?,? FROM lists WHERE id=? AND user_id=?`)
      .bind(item,field(input.text,"item text",300),Date.now(),id,user.id).run();
    if (!result.meta.changes) throw new ClientError(404,"List or item not found.");
    return json({ id: item }, 201);
  } else if (itemId) {
    const scope = " WHERE id=? AND list_id=? AND list_id IN (SELECT id FROM lists WHERE user_id=?)";
    if (method === "DELETE") statement = db.prepare("DELETE FROM items" + scope).bind(itemId,id,user.id);
    if (method === "PATCH" && Object.hasOwn(input,"text") && !Object.hasOwn(input,"done")) {
      statement = db.prepare("UPDATE items SET text=?" + scope).bind(field(input.text,"item text",300),itemId,id,user.id);
    } else if (method === "PATCH" && typeof input.done === "boolean" && !Object.hasOwn(input,"text")) {
      statement = db.prepare("UPDATE items SET done=?" + scope).bind(Number(input.done),itemId,id,user.id);
    } else if (method === "PATCH") throw new ClientError(400,"Supply item text or a completion status.");
  }
  if (!statement) throw new ClientError(405,"This action is unavailable.");
  if (!(await statement.run()).meta.changes) throw new ClientError(404,"List or item not found.");
  return json({ ok: true });
}

export function createApp(assets) {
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
      const asset = assets[path];
      if (asset && Object.hasOwn(assets,path) && request.method === "GET") {
        response = new Response(asset.text, { headers: { "Content-Type": asset.type } });
      } else if (path === "/health" && request.method === "GET") {
        await env.DB.prepare("SELECT id FROM accounts LIMIT 1").first();
        response = json({ ok: true });
      } else if (request.method === "POST" && ["/api/login","/api/signup"].includes(path)) {
        response = await authenticate(request,env.DB,cookie,path.slice(5),env.CLIENT_IP || request.headers.get("CF-Connecting-IP") || "local");
      } else {
        const user = await session(request,env.DB,cookie);
        if (path.startsWith("/api/")) {
          if (!user) throw new ClientError(401,"Sign in to access your lists.");
          if (path === "/api/logout" && request.method === "POST") {
            await body(request);
            await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(user.token_hash).run();
            response = json({ ok:true },200,{ "Set-Cookie":cookie.format("",0) });
          } else response = await listAPI(request,env.DB,user,path);
        } else if (request.method !== "GET") throw new ClientError(405,"This action is unavailable.");
        else if (["/login","/signup"].includes(path)) {
          response = user ? redirect("/") : new Response(assets.authHTML.text,{headers:{"Content-Type":"text/html; charset=utf-8"}});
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
    response.headers.set("Referrer-Policy","same-origin");
    response.headers.set("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (url.protocol === "https:") response.headers.set("Strict-Transport-Security","max-age=31536000");
    return response;
  }};
}
