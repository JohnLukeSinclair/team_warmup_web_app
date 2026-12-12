import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
