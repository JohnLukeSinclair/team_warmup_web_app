import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localServer } from "../server.mjs";
import { createApp } from "../src/app.mjs";
import { openDatabase } from "../src/sqlite.mjs";
import { loadAssets } from "../scripts/assets.mjs";
import { seedJudge } from "../scripts/seed-judge.mjs";

async function setup(t) {
  const server=await localServer({filename:":memory:",port:0});
  t.after(()=>server.close());
  return server.origin;
}
function client(origin) {
  let cookie="";
  async function call(path, method="GET", body, extra={}) {
    const headers={Origin:origin,...(body === undefined?{}:{"Content-Type":"application/json"}),Cookie:cookie,...extra};
    const res=await fetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:"manual"});
    if(res.headers.has("set-cookie")) cookie=res.headers.get("set-cookie").split(";")[0];
    return res;
  }
  async function ok(path,method,body,status=200) {
    const res=await call(path,method,body);
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data)); return data;
  }
  return {call,ok,signup:(email)=>ok("/api/signup","POST",{email,password:"fixture only password"},201)};
}

test("Guests go to sign in and protected data needs a session",async t=>{
  const c=client(await setup(t));
  for(const path of ["/","/lists/"+crypto.randomUUID()]){
    const r=await c.call(path); assert.equal(r.status,303); assert.equal(r.headers.get("location"),"/login");
  }
  assert.equal((await c.call("/api/lists")).status,401);
  assert.equal((await c.call("/login")).status,200); assert.equal((await c.call("/signup")).status,200);
  for(const name of ["/client.js","/style.css","/mark.svg"]) assert.equal((await c.call(name)).status,200);
});

test("Registration validates input and rejects case-insensitive duplicate email",async t=>{
  const c=client(await setup(t));
  for(const [email,password] of [["","ten characters"],["a@b.co",""],["bad","long enough"],["a@b.co","short"]]){
    const r=await c.call("/api/signup","POST",{email,password});
    assert.equal(r.status,400);assert.ok((await r.json()).error);
  }
  await c.signup("one@example.com");
  const dup=await c.call("/api/signup","POST",{email:" ONE@EXAMPLE.COM ",password:"fixture only password"});
  assert.equal(dup.status,409);assert.match((await dup.json()).error,/already/);
});

test("Login, refresh, independent clients and logout use server sessions",async t=>{
  const origin=await setup(t), first=client(origin), second=client(origin);
  await first.signup("one@example.com");
  const list=await first.ok("/api/lists","POST",{name:"Field notes"},201);
  assert.equal((await first.call("/lists/"+list.id)).status,200);
  assert.equal((await second.call("/api/login","POST",{email:"one@example.com",password:"incorrect"})).status,401);
  await second.ok("/api/login","POST",{email:"one@example.com",password:"fixture only password"});
  assert.equal((await second.ok("/api/lists")).lists[0].name,"Field notes");
  await first.ok("/api/logout","POST",{});
  assert.equal((await first.call("/api/lists")).status,401);
  assert.equal((await second.call("/api/lists")).status,200);
});

test("Lists and items support the complete edit cycle, counts and delete confirmation",async t=>{
  const c=client(await setup(t)); await c.signup("one@example.com");
  assert.deepEqual((await c.ok("/api/lists")).lists,[]);
  const list=await c.ok("/api/lists","POST",{name:"Draft"},201), path="/api/lists/"+list.id;
  await c.ok(path,"PATCH",{name:"Team checklist"});
  const first=await c.ok(path+"/items","POST",{text:"Draft notes"},201);
  await c.ok(path+"/items","POST",{text:"Check scope"},201);
  const ip=path+"/items/"+first.id;
  await c.ok(ip,"PATCH",{text:"Publish notes"}); await c.ok(ip,"PATCH",{done:true});
  let items=(await c.ok(path)).items;
  assert.deepEqual(items.map(i=>[i.text,i.done]),[["Check scope",false],["Publish notes",true]]);
  assert.equal((await c.ok("/api/lists")).lists[0].open,1);
  await c.ok(ip,"PATCH",{done:false}); assert.equal((await c.ok("/api/lists")).lists[0].open,2);
  await c.ok(ip,"DELETE",{});assert.equal((await c.ok(path)).items.length,1);
  assert.equal((await c.call(path,"DELETE",{})).status,400);
  assert.equal((await c.ok(path)).name,"Team checklist");
  await c.ok(path,"DELETE",{confirm:true});assert.deepEqual((await c.ok("/api/lists")).lists,[]);
  assert.equal((await c.call(path)).status,404);
});

test("Each account can access and modify only its own lists and items",async t=>{
  const origin=await setup(t), a=client(origin), b=client(origin);
  await a.signup("first@example.com"); await b.signup("second@example.com");
  const one=await a.ok("/api/lists","POST",{name:"First notebook"},201);
  const two=await b.ok("/api/lists","POST",{name:"Second notebook"},201);
  const p="/api/lists/"+one.id, i=await a.ok(p+"/items","POST",{text:"First account item"},201);
  const other="/api/lists/"+two.id+"/items/"+i.id;
  assert.deepEqual((await b.ok("/api/lists")).lists.map(l=>l.id),[two.id]);
  for(const [path,method,body] of [[p,"GET"],[p,"PATCH",{name:"Renamed"}],[p,"DELETE",{confirm:true}],
    [p+"/items","POST",{text:"Another"}],[p+"/items/"+i.id,"PATCH",{done:true}],[other,"PATCH",{text:"Another"}],[other,"DELETE",{}]]){
    assert.equal((await b.call(path,method,body)).status,404);
  }
  assert.equal((await a.ok(p)).items[0].text,"First account item");
});

test("Write requests validate origin, payload and field limits",async t=>{
  const c=client(await setup(t));await c.signup("one@example.com");
  assert.equal((await c.call("/api/lists","POST",{name:"Example"},{Origin:"https://elsewhere.example"})).status,403);
  assert.equal((await c.call("/api/lists","POST",{name:"Example"},{"Content-Type":"text/plain"})).status,415);
  for(const name of ["  ","x".repeat(81)]) assert.equal((await c.call("/api/lists","POST",{name})).status,400);
  assert.equal((await c.call("/api/lists","POST",{name:"x".repeat(5000)})).status,413);
  const l=await c.ok("/api/lists","POST",{name:"Example"},201),path="/api/lists/"+l.id+"/items";
  assert.equal((await c.call(path,"POST",{text:"  "})).status,400);
  const i=await c.ok(path,"POST",{text:"Example"},201);
  assert.equal((await c.call(path+"/"+i.id,"PATCH",{done:"false"})).status,400);
});

test("HTTPS sessions use secure cookies, expire and are revoked on logout",async t=>{
  const db=openDatabase(":memory:");t.after(()=>db.close());
  const app=createApp(await loadAssets()), origin="https://dayfold.example";
  const run=(path,options={})=>app.fetch(new Request(origin+path,options),{DB:db});
  const credentials={email:"test@example.com",password:"fixture only password"};
  const options={method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(credentials)};
  const signup=await run("/api/signup",options);
  const cookie=signup.headers.get("set-cookie"); assert.match(cookie,/^__Host-dayfold=/);assert.match(cookie,/HttpOnly/);assert.match(cookie,/; Secure/);
  const session=cookie.split(";")[0];const headers={Cookie:session};
  const account=db.prepare("SELECT * FROM accounts").first();
  assert.notEqual(account.digest,credentials.password); assert.ok(account.salt);
  assert.notEqual(db.prepare("SELECT token_hash FROM sessions").first().token_hash,session.split("=")[1]);
  await run("/api/logout",{method:"POST",headers:{...options.headers,...headers},body:"{}"});
  assert.equal((await run("/api/lists",{headers})).status,401);
  const signin=await run("/api/login",options);const next=signin.headers.get("set-cookie").split(";")[0];
  db.prepare("UPDATE sessions SET expires=0").run();
  assert.equal((await run("/api/lists",{headers:{Cookie:next}})).status,401);
});

test("Components survive a server restart and the judge fixture works",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"dayfold-test-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const filename=join(dir,"test.sqlite");
  const before=await localServer({filename,port:0});
  let judge;
  try {judge=await seedJudge(before.origin);} finally {await before.close();}
  const after=await localServer({filename,port:0});
  try {
    const c=client(after.origin);await c.ok("/api/login","POST",judge);
    const [list]=(await c.ok("/api/lists")).lists;
    assert.equal(list.name,"Team handover");assert.equal(list.open,2);assert.equal(list.total,3);
    assert.equal((await c.ok("/api/lists/"+list.id)).items.filter(i=>i.done).length,1);
  } finally {await after.close();}
});

test("Dates, ordering and clearing survive refresh without changing unrelated tasks",async t=>{
  const c=client(await setup(t));await c.signup("owner@example.com");
  const list=await c.ok("/api/lists","POST",{name:"Dates"},201), p="/api/lists/"+list.id, items=p+"/items";
  for(const due of ["2027-02-29","2020-13-01",false,"tomorrow","0000-01-01"])
    assert.equal((await c.call(items,"POST",{text:"Test",due})).status,400);
  const a=await c.ok(items,"POST",{text:"A",due:"2028-02-29"},201);
  const b=await c.ok(items,"POST",{text:"B"},201);
  const d=await c.ok(items,"POST",{text:"C"},201);
  const patch=(i,data)=>c.ok(items+"/"+i.id,"PATCH",data);
  await patch(d,{target:a.id,side:"before"});
  await patch(a,{text:"A2"});
  assert.deepEqual((await c.ok(p)).items.map(i=>[i.text,i.due]),[["C",null],["A2","2028-02-29"],["B",null]]);
  await patch(d,{target:b.id,side:"after"});
  await patch(a,{due:null}); await patch(b,{done:true});
  assert.equal((await c.call(items+"/"+a.id,"PATCH",{target:b.id,side:"before"})).status,409);
  const snapshot={confirm:true,count:1,completedKey:(await c.ok(p)).completedKey};
  await patch(b,{done:false}); await patch(d,{done:true});
  assert.equal((await c.call(items,"DELETE",{})).status,400);
  assert.equal((await c.call(items,"DELETE",snapshot)).status,409);
  await patch(b,{done:true});
  await c.ok(items,"DELETE",{confirm:true,count:2,completedKey:(await c.ok(p)).completedKey});
  assert.deepEqual((await c.ok(p)).items,[{id:a.id,text:"A2",due:null,done:false}]);
  assert.equal((await c.ok("/api/lists")).lists[0].open,1);
});

test("Explicit read access is scoped to one list, cannot be delegated and is revocable",async t=>{
  const origin=await setup(t), a=client(origin), b=client(origin), c=client(origin);
  await a.signup("owner@example.com"); await b.signup("reader@example.com"); await c.signup("other@example.com");
  const {code}=await b.ok("/api/lists"), other=(await c.ok("/api/lists")).code;
  const p="/api/lists/"+(await a.ok("/api/lists","POST",{name:"Shared"},201)).id;
  const privatePath="/api/lists/"+(await a.ok("/api/lists","POST",{name:"Private"},201)).id;
  const i=await a.ok(p+"/items","POST",{text:"A",due:"2040-12-10"},201);
  await a.ok(p+"/readers","POST",{code,label:"My reader"});
  assert.equal((await b.ok("/api/lists")).lists.length,1);
  assert.equal((await b.ok(p)).items[0].due,"2040-12-10");
  assert.deepEqual((await b.ok(p)).readers,[]);
  assert.equal((await b.call(privatePath)).status,404);
  for(const [suffix,method,data] of [["","PATCH",{name:"Renamed"}],["","DELETE",{confirm:true}],
    ["/items","POST",{text:"Hi"}],["/items","DELETE",{confirm:true,count:1}],
    ["/items/"+i.id,"PATCH",{done:true}],["/items/"+i.id,"PATCH",{due:null}],
    ["/items/"+i.id,"PATCH",{target:other,side:"before"}],["/items/"+i.id,"DELETE",{}],
    ["/readers","POST",{code:other,label:"Third"}],["/readers/"+code,"DELETE",{}]])
    assert.equal((await b.call(p+suffix,method,data)).status,404);
  assert.equal((await c.call(p)).status,404);
  await a.ok(p+"/readers/"+code,"DELETE",{});
  assert.equal((await b.call(p)).status,404);
  assert.deepEqual((await b.ok("/api/lists")).lists,[]);
});

test("GitHub sign-in requires configuration and matching state, and keeps email accounts separate",async t=>{
  const db=openDatabase(":memory:"); t.after(()=>db.close());
  const app=createApp(await loadAssets()), origin="https://dayfold.example";
  const env={DB:db};
  const run=(path,cookie="")=>app.fetch(new Request(origin+path,{headers:{Cookie:cookie}}),env);
  assert.equal((await run("/auth/github")).status,404);
  assert.doesNotMatch(await (await run("/login")).text(),/Continue with GitHub/);
  Object.assign(env,{GITHUB_CLIENT_ID:"test-id",GITHUB_CLIENT_SECRET:"fixture"});
  assert.match(await (await run("/login")).text(),/Continue with GitHub/);
  db.prepare("INSERT INTO accounts VALUES(?,?,?,?,?)").bind("one","someone@example.com","unused","unused",100000).run();
  const start=await run("/auth/github");
  const cookie=start.headers.get("set-cookie").split(";")[0];
  const query=new URL(start.headers.get("location")).searchParams;
  assert.equal(query.get("code_challenge_method"),"S256");
  assert.equal(query.get("code_challenge").length,43);
  const callback="/auth/github/callback?code=stub&state=";
  const bad=await run(callback+"wrong",cookie);
  assert.equal(bad.headers.get("location"),"/login?github=failed");
  assert.equal(db.prepare("SELECT count(*) AS n FROM sessions").first().n,0);
  const stub=t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(options.redirect,"manual");
    if(url==="https://github.com/login/oauth/access_token"){
      assert.equal(options.headers["Content-Type"],"application/x-www-form-urlencoded");
      assert.equal(typeof options.body,"string");
      const form=new URLSearchParams(options.body);
      assert.equal(form.get("redirect_uri"),origin+"/auth/github/callback");
      assert.equal(form.get("client_secret"),env.GITHUB_CLIENT_SECRET);
      const verifier=form.get("code_verifier");
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
      assert.equal(Buffer.from(digest).toString("base64url"),query.get("code_challenge"));
      return Response.json({access_token:"stub"});
    }
    assert.equal(url,"https://api.github.com/user");
    assert.equal(options.headers.Authorization,"Bearer stub");
    return Response.json({id:123,email:"someone@example.com"});
  });
  const success=await run(callback+query.get("state"),cookie);
  assert.equal(stub.mock.callCount(),2);
  assert.equal(success.headers.get("location"),"/");
  const session=success.headers.getSetCookie().find(c=>c.startsWith("__Host-dayfold="));
  assert.match(session,/HttpOnly/);
  assert.equal((await (await run("/api/lists",session.split(";")[0])).json()).email,"GitHub #123");
  assert.equal(db.prepare("SELECT count(*) AS n FROM accounts").first().n,2);
});

test("GitHub sign-in stops at provider redirects without starting a session",async t=>{
  const db=openDatabase(":memory:"); t.after(()=>db.close());
  const app=createApp(await loadAssets()), origin="https://dayfold.example";
  const env={DB:db,GITHUB_CLIENT_ID:"test-id",GITHUB_CLIENT_SECRET:"fixture"};
  let redirectAt, calls;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls++;
    assert.equal(options.redirect,"manual");
    return calls===redirectAt ? Response.redirect("https://example.org/",302) : Response.json({access_token:"stub"});
  });
  for(redirectAt of [1,2]){
    calls=0;
    const start=await app.fetch(new Request(origin+"/auth/github"),env);
    const cookie=start.headers.get("set-cookie").split(";")[0];
    const state=new URL(start.headers.get("location")).searchParams.get("state");
    const result=await app.fetch(new Request(origin+"/auth/github/callback?code=stub&state="+state,{headers:{Cookie:cookie}}),env);
    assert.equal(result.headers.get("location"),"/login?github=failed");
    assert.equal(calls,redirectAt);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sessions").first().n,0);
  }
});

test("A Worker upgrading the original schema keeps old data and tolerates repeated starts",async t=>{
  const db=openDatabase(":memory:"); t.after(()=>db.close());
  db.prepare("DROP TABLE list_readers").run();
  db.prepare("DROP TABLE item_details").run();
  db.prepare("INSERT INTO accounts VALUES(?,?,?,?,?)").bind("one","owner@example.com","unused","unused",100000).run();
  db.prepare("INSERT INTO lists VALUES(?,?,?,?)").bind("list","one","Old list",1).run();
  db.prepare("INSERT INTO items VALUES(?,?,?,?,?)").bind("task","list","Old task",1,1).run();
  const migration=await readFile(new URL("../drizzle/0001_notebook.sql",import.meta.url),"utf8");
  for(let n=0;n<2;n++){
    const worker=createApp(await loadAssets(),migration.split("--> statement-breakpoint"));
    assert.equal((await worker.fetch(new Request("https://example.com/health"),{DB:db})).status,200);
    assert.equal(db.prepare("SELECT text FROM items LEFT JOIN item_details ON id=item_id").first().text,"Old task");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM list_readers").first().n,0);
  }
});
