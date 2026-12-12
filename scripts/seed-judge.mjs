import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export async function seedJudge(base) {
  const origin = new URL(base).origin;
  const url=new URL(origin);
  if(url.protocol !== "https:" && !(url.protocol==="http:" && ["127.0.0.1","localhost"].includes(url.hostname))) {
    throw new Error("Use HTTPS for a hosted app or HTTP on loopback.");
  }
  const email="judge."+randomBytes(5).toString("hex")+"@example.com";
  const password=randomBytes(18).toString("base64url");
  let cookie;
  async function call(path, method, body) {
    const headers={Origin:origin,"Content-Type":"application/json"};
    if(cookie) headers.Cookie=cookie;
    const response=await fetch(origin+path,{method,headers,body:JSON.stringify(body),redirect:"error"});
    const result=await response.json();
    if(!response.ok) throw new Error(result.error || "Server returned "+response.status);
    if(response.headers.has("set-cookie")) cookie=response.headers.get("set-cookie").split(";")[0];
    return result;
  }
  await call("/api/signup","POST",{email,password});
  const {id}=await call("/api/lists","POST",{name:"Team handover"});
  const path="/api/lists/"+id+"/items";
  await call(path,"POST",{text:"Review the sign up flow on a phone"});
  await call(path,"POST",{text:"Confirm the public URL with the team"});
  const first=await call(path,"POST",{text:"Prepare the project README"});
  await call(path+"/"+first.id,"PATCH",{done:true});
  await call("/api/logout","POST",{});
  return { email,password };
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const origin=process.argv[2] || "http://127.0.0.1:3000";
  const account=await seedJudge(origin);
  console.log("Judge account for "+origin+"\nEmail: "+account.email+"\nPassword: "+account.password);
}
