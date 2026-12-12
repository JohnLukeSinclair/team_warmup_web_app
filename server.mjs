import http from "node:http";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "./src/app.mjs";
import { openDatabase } from "./src/sqlite.mjs";
import { loadAssets } from "./scripts/assets.mjs";

export async function localServer({filename, port=3000}={}) {
  const file = filename || resolve("data","dayfold.sqlite");
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive:true });
  const db=openDatabase(file), app=createApp(await loadAssets());
  const server=http.createServer(async (incoming,outgoing)=>{
    try {
      // Fix the origin to the loopback listener. Untrusted Host and proxy headers cannot change it.
      const authority=incoming.headers.host;
      const localPort=server.address().port;
      if (![("127.0.0.1:"+localPort),("localhost:"+localPort)].includes(authority)) {
        outgoing.writeHead(400); outgoing.end("Use the printed local URL."); return;
      }
      const headers=new Headers();
      for (const [key,value] of Object.entries(incoming.headers)) if(value!==undefined) headers.set(key,Array.isArray(value)?value.join(", "):value);
      const method=incoming.method;
      const options={method,headers};
      if (!["GET","HEAD"].includes(method)) {options.body=incoming;options.duplex="half";}
      const request=new Request("http://"+authority+incoming.url, options);
      const result=await app.fetch(request,{DB:db,CLIENT_IP:incoming.socket.remoteAddress});
      outgoing.writeHead(result.status,Object.fromEntries(result.headers));
      outgoing.end(Buffer.from(await result.arrayBuffer()));
    } catch(error){ console.error("Local server error:",error.message); outgoing.writeHead(500); outgoing.end(); }
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
  const close=()=>new Promise((resolve,reject)=>server.close(error=>{db.close();if(error) reject(error);else resolve();}));
  return { origin:"http://127.0.0.1:"+server.address().port,close };
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const app=await localServer({filename:process.env.DAYFOLD_DB,port:Number(process.env.PORT||3000)});
  console.log("Dayfold is ready at "+app.origin);
  for(const signal of ["SIGINT","SIGTERM"]) process.once(signal,async()=>{await app.close();process.exit(0);});
}
