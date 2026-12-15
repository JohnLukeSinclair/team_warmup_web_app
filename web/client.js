"use strict";
const byId = id => document.getElementById(id);
const show = (node, visible) => { node.hidden = !visible; };
function message(node, text = "") { node.textContent = text; show(node, Boolean(text)); }
function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
async function api(path, method = "GET", data) {
  const options = { method, credentials: "same-origin", cache: "no-store" };
  if (data !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(data);
  }
  let response;
  try { response = await fetch(path, options); }
  catch { throw new Error("Could not connect. Check your connection and try again."); }
  if (response.status === 401 && document.body.dataset.page === "app") {
    location.replace("/login"); throw new Error("Your session has ended. Sign in again.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The request failed. Please try again.");
  return result;
}
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });

const theme = byId("theme");
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  theme.setAttribute("aria-pressed",String(dark));
  theme.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
let preference;
try { preference = localStorage.getItem("dayfold-theme"); } catch {}
setTheme(preference ? preference==="dark" : matchMedia("(prefers-color-scheme: dark)").matches);
theme.onclick = () => {
  setTheme(document.documentElement.dataset.theme!=="dark");
  try { localStorage.setItem("dayfold-theme",document.documentElement.dataset.theme); } catch {}
};

function authPage() {
  if (new URLSearchParams(location.search).get("github")==="failed")
    message(byId("auth-error"),"GitHub sign-in did not finish. Try again or sign in with email.");
  const signup = location.pathname === "/signup";
  const action = signup ? "Create account" : "Sign in";
  byId(signup ? "signup-tab" : "login-tab").setAttribute("aria-current", "page");
  byId("auth-title").textContent = signup ? "Start a notebook" : "Welcome back";
  byId("auth-intro").textContent = signup ? "Create an account to keep your lists in one place." : "Sign in to open your personal task notebook.";
  document.title = action + " · Dayfold";
  byId("auth-submit").textContent = action;
  byId("password").autocomplete = signup ? "new-password" : "current-password";
  if (signup) { byId("password").minLength = 10; byId("password").setAttribute("aria-describedby","password-hint"); }
  show(byId("password-hint"), signup);
  byId("auth-form").addEventListener("submit", async event => {
    event.preventDefault();
    const submit = byId("auth-submit"); submit.disabled = true; message(byId("auth-error"));
    try {
      await api(signup ? "/api/signup" : "/api/login","POST",{email:byId("email").value,password:byId("password").value});
      location.replace("/");
    } catch (error) { message(byId("auth-error"),error.message); submit.disabled=false; }
  });
}

function notebookPage() {
  const dialog = byId("entry-dialog");
  let active = null, requestNumber = 0, dialogAction = null, dialogBusy = false;
  let filter = "all", moving = false;
  function updateDate(){
  const today = new Date();
  byId("today").textContent = today.toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
  byId("today").dateTime = [today.getFullYear(),String(today.getMonth()+1).padStart(2,"0"),String(today.getDate()).padStart(2,"0")].join("-");
  }
  updateDate();
  setInterval(()=>{
    const previous = byId("today").dateTime;
    updateDate();
    if(previous!==byId("today").dateTime && active) renderDetail();
  },60000);
  const routeId = () => location.pathname.split("/")[2] || null;
  const report = error => { message(byId("work-error"),error.message); show(byId("retry"),true); };
  const currentPath = () => "/api/lists/" + active.id;
  function go(id) {
    if (routeId() !== id) history.pushState({}, "", id ? "/lists/"+id : "/");
    refresh().then(()=>byId("list-name").focus());
  }
  async function refresh() {
    const serial = ++requestNumber;
    const requested = routeId();
    message(byId("work-error")); show(byId("retry"),false);
    try {
      const {email, lists, code} = await api("/api/lists");
      if (serial !== requestNumber) return;
      const selected = lists.find(l => l.id === requested) || lists[0];
      const detail = selected ? await api("/api/lists/"+selected.id) : null;
      if (serial !== requestNumber) return;
      if(active?.id!==detail?.id) {
        filter="all";
        byId("add-item").reset();
      }
      byId("code").value=code;
      active = detail;
      history.replaceState({}, "", selected ? "/lists/"+selected.id : "/");
      byId("user-email").textContent = email;
      const nav = byId("list-nav"); nav.replaceChildren();
      for (const list of lists) {
        const link = element("a","list-link"); link.href = "/lists/"+list.id;
        if (list.id === selected.id) link.setAttribute("aria-current","page");
        const icon = element("span","list-icon","▤"); icon.setAttribute("aria-hidden","true");
        const count = element("span","count",list.open); count.setAttribute("aria-label",list.open+" open items");
        const name = element("span","name",list.name);
        if(list.shared) name.append(element("small","shared-label","Shared · View only"));
        link.setAttribute("aria-label",list.name+(list.shared?", shared, view only":"")+", "+list.open+" open items");
        link.append(icon,name,count);
        link.addEventListener("click", e => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) { e.preventDefault(); go(list.id); } });
        nav.append(link);
      }
      show(byId("loading"),false); show(byId("empty"),!active); show(byId("active-list"),!!active);
      if (active) renderDetail();
      else document.title = "My lists · Dayfold";
      if (requested && !lists.some(l => l.id === requested)) message(byId("work-error"),"This list is unavailable.");
    } catch (e) { if(serial === requestNumber) { show(byId("loading"),false); report(e); } }
  }
  function openDialog({title,label,value="",max=80,detail="",save="Save",destructive=false,due,sharing=false,action}) {
    dialogAction = action;
    show(byId("edit-date"),due!==undefined);
    byId("edit-due").disabled=due===undefined;
    byId("edit-due").value=due||"";
    show(byId("share-field"),sharing);
    byId("reader-name").disabled=!sharing;
    byId("reader-name").value="";
    byId("dialog-title").textContent=title; byId("dialog-label").textContent=label||"";
    byId("dialog-input").value=value; byId("dialog-input").maxLength=max;
    byId("dialog-input").disabled=!label;
    show(byId("dialog-field"),Boolean(label)); message(byId("dialog-detail"),detail);
    message(byId("dialog-error"));
    byId("dialog-save").textContent=save;
    byId("dialog-save").classList.toggle("destructive",destructive);
    dialog.showModal();
    if(label) { byId("dialog-input").focus(); byId("dialog-input").select(); } else byId("cancel").focus();
  }
  byId("cancel").onclick = () => dialog.close();
  dialog.addEventListener("cancel", e => { if (dialogBusy) e.preventDefault(); });
  byId("dialog-form").onsubmit = async e => {
    e.preventDefault(); if (dialogBusy) return;
    dialogBusy = true; byId("dialog-save").disabled=true; byId("cancel").disabled=true;
    try {
      const focusId=await dialogAction(byId("dialog-input").value);
      dialog.close(); await refresh();
      if(typeof focusId==="string") (byId(focusId)||byId("new-list")).focus();
      byId("notice").textContent="Changes saved.";
    } catch (error) { message(byId("dialog-error"),error.message); }
    finally { dialogBusy=false; byId("dialog-save").disabled=false; byId("cancel").disabled=false; }
  };
  function createList() {
    openDialog({title:"Create a list",label:"List name",save:"Create list",action:async name=>{
      const created=await api("/api/lists","POST",{name}); history.pushState({},"","/lists/"+created.id); return "item-text";
    }});
  }
  byId("new-list").onclick=createList; byId("first-list").onclick=createList;
  byId("rename-list").onclick=()=>{
    const path=currentPath(); openDialog({title:"Rename list",label:"List name",value:active.name,action:name=>api(path,"PATCH",{name})});
  };
  byId("delete-list").onclick=()=>{
    const path=currentPath(); openDialog({title:"Delete this list?",detail:"“"+active.name+"” and all its items will be permanently deleted.",save:"Delete list",destructive:true,action:async()=>{
      await api(path,"DELETE",{confirm:true}); history.replaceState({},"","/"); return "new-list";
    }});
  };
  byId("add-item").onsubmit=async e=>{
    e.preventDefault(); const input=byId("item-text"), submit=e.currentTarget.querySelector("button");
    submit.disabled=true;
    const path=currentPath(), due=byId("new-due");
    try {
      await api(path+"/items","POST",{text:input.value,due:due.value});
      if(active && currentPath()===path) {
        input.value=""; due.value=""; if(filter==="done") filter="all";
        await refresh(); byId("notice").textContent="Item added."; input.focus();
      }
    }
    catch(error){ report(error); } finally{ submit.disabled=false; }
  };
  function tool(title, paths, action, cls="") {
    const button=element("button","tool "+cls); button.type="button"; button.title=title; button.setAttribute("aria-label",title);
    const ns="http://www.w3.org/2000/svg", svg=document.createElementNS(ns,"svg");
    svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
    for(const d of paths) { const part=document.createElementNS(ns,"path"); part.setAttribute("d",d); svg.append(part); }
    button.append(svg); button.onclick=action; return button;
  }
  byId("my-code").onclick=()=>{
    byId("copy").textContent="Copy code";
    byId("code-dialog").showModal();
    byId("code").select();
  };
  byId("close-code").onclick=()=>byId("code-dialog").close();
  byId("copy").onclick=async()=>{
    try { await navigator.clipboard.writeText(byId("code").value); byId("copy").textContent="Copied"; }
    catch { byId("code").select(); byId("copy").textContent="Select and copy"; }
  };
  byId("share").onclick=()=>{
    const path=currentPath()+"/readers";
    const readers=byId("readers"); readers.replaceChildren();
    if(active.readers.length) readers.append(element("h3","","People with access"));
    for(const reader of active.readers) {
      const row=element("div","reader"), remove=element("button","quiet danger-text","Revoke");
      remove.type="button"; remove.setAttribute("aria-label","Revoke access for "+reader.label);
      remove.onclick=async()=>{
        if(dialogBusy) return;
        dialogBusy=true; remove.disabled=true; byId("dialog-save").disabled=true; byId("cancel").disabled=true;
        try {
          await api(path+"/"+reader.code,"DELETE",{});
          dialog.close(); await refresh(); byId("share").focus();
          byId("notice").textContent="Access revoked.";
        } catch(error){message(byId("dialog-error"),error.message);}
        finally {dialogBusy=false; remove.disabled=false; byId("dialog-save").disabled=false; byId("cancel").disabled=false;}
      };
      row.append(element("span","",reader.label+" · …"+reader.code.slice(-6)),remove); readers.append(row);
    }
    openDialog({title:"Share this list",label:"Their sharing code",max:36,sharing:true,save:"Share list",
      detail:"Ask the other person for their code under My code. They can view this list and future changes, but only you can edit it. The name below is for your reference.",
      action:code=>api(path,"POST",{code,label:byId("reader-name").value})});
  };
  byId("clear").onclick=()=>{
    const path=currentPath()+"/items", completedKey=active.completedKey, count=active.items.filter(i=>i.done).length;
    openDialog({title:"Clear completed items?",save:"Clear completed",destructive:true,
      detail:"This permanently deletes "+count+" completed "+(count===1?"item":"items")+" from “"+active.name+"”.",
      action:async()=>{ await api(path,"DELETE",{confirm:true,count,completedKey}); filter="all"; return "item-text"; }});
  };
  for(const button of byId("filters").children) button.onclick=()=>{
    filter=button.dataset.filter; renderDetail();
    byId("notice").textContent=button.textContent+" items shown. "+byId("items").querySelectorAll(".item-row").length+" items.";
  };
  async function move(item,target,side) {
    if(!target || moving) return;
    moving=true;
    try {
      await api(currentPath()+"/items/"+item.id,"PATCH",{target:target.id,side});
      await refresh();
      byId("move-"+item.id)?.focus();
      byId("notice").textContent="Moved "+item.text+" "+side+" "+target.text+".";
    } catch(e){report(e);}
    finally {moving=false;}
  }
  function handleFor(item,index,group,row) {
    const up=()=>move(item,group[index-1],"before"), down=()=>move(item,group[index+1],"after");
    const modal=byId("move-dialog");
    const grip=tool("Move "+item.text,["M9 5h.1M15 5h.1M9 12h.1M15 12h.1M9 19h.1M15 19h.1"],()=>{
      byId("move-text").textContent=item.text;
      byId("up").disabled=index===0; byId("down").disabled=index===group.length-1;
      byId("up").onclick=()=>{modal.close();up();};
      byId("down").onclick=()=>{modal.close();down();};
      byId("move-cancel").onclick=()=>modal.close();
      modal.showModal();
    },"grip");
    grip.id="move-"+item.id;
    grip.setAttribute("aria-describedby","move-hint");
    grip.onkeydown=e=>{
      if(e.key==="ArrowUp" || e.key==="ArrowDown"){
        e.preventDefault(); if(e.key==="ArrowUp") up(); else down();
      }
    };
    let start, target, side, dragged=false;
    function reset(){
      row.classList.remove("dragging");
      target?.classList.remove("before","after");
      target=null; start=null;
    }
    grip.onpointerdown=e=>{
      if(!e.isPrimary || e.button!==0 || moving) return;
      dragged=false; start=e.clientY; grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if(start===null || start===undefined || Math.abs(e.clientY-start)<5 && !dragged) return;
      dragged=true; row.classList.add("dragging");
      target?.classList.remove("before","after");
      target=document.elementFromPoint(e.clientX,e.clientY)?.closest(".item-row");
      if(!target || target===row || target.parentNode!==row.parentNode){target=null;return;}
      side=Number(target.dataset.index)<index?"before":"after";
      target.classList.add(side);
    };
    grip.onpointerup=()=>{
      if(target) move(item,group[Number(target.dataset.index)],side);
      reset();
    };
    grip.onlostpointercapture=grip.onpointercancel=reset;
    grip.addEventListener("click",e=>{
      if(dragged && e.detail){e.stopImmediatePropagation();e.preventDefault();}
      dragged=false;
    },true);
    return grip;
  }
  function itemRow(item,index,group) {
    const path=currentPath()+"/items/"+item.id;
    const row=element("div","item-row"+(item.done?" completed":""));
    row.dataset.index=index;
    if(!active.shared && group.length>1) row.append(handleFor(item,index,group,row));
    const label=element("label","task-label"), tick=element("input");
    tick.type="checkbox"; tick.checked=item.done; tick.id="check-"+item.id; tick.disabled=!!active.shared;
    tick.setAttribute("aria-label",item.text);
    tick.onchange=async()=>{
      const next=tick.checked; tick.disabled=true;
      try {
        await api(path,"PATCH",{done:next}); await refresh();
        (byId(tick.id)||byId("items").querySelector("input")||byId("filters").querySelector('[aria-pressed="true"]')).focus();
        byId("notice").textContent=next?"Item marked done.":"Item reopened.";
      } catch(error){ tick.checked=!next; tick.disabled=false; report(error); }
    };
    const details=element("span","item-copy");
    details.append(element("span","item-title",item.text));
    if(item.due) {
      const today=byId("today").dateTime, late=!item.done && item.due<today;
      const date=new Date(item.due+"T12:00:00").toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric"});
      const time=element("time","due"+(late?" late":""),late?"Overdue · "+date:item.due===today?"Due today":"Due "+date);
      time.dateTime=item.due; time.id="due-"+item.id;
      tick.setAttribute("aria-describedby",time.id); details.append(time);
    }
    label.append(tick,details); row.append(label);
    if(active.shared) return row;
    const edit=tool("Edit "+item.text,["M4 16.5 15.8 4.7l3.5 3.5L7.5 20H4z","m13.9 6.6 3.5 3.5"],()=>{
      openDialog({title:"Edit item",label:"Item text",value:item.text,max:300,due:item.due||"",
        action:async text=>{await api(path,"PATCH",{text,due:byId("edit-due").value}); return tick.id;}});
    });
    const remove=tool("Delete "+item.text,["M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14M10 10v8m4-8v8"],()=>{
      openDialog({title:"Delete this item?",detail:item.text,save:"Delete item",destructive:true,
        action:async()=>{await api(path,"DELETE",{}); return "item-text";}});
    },"danger-text");
    row.append(edit,remove); return row;
  }
  function renderDetail(){
    document.title=active.name+" · Dayfold"; byId("list-name").textContent=active.name;
    const done=active.items.filter(i=>i.done).length, open=active.items.length-done;
    show(byId("actions"),!active.shared); show(byId("add-item"),!active.shared);
    show(byId("read-only"),!!active.shared); show(byId("clear"),!active.shared && done>0 && filter!=="open");
    for(const button of byId("filters").children) button.setAttribute("aria-pressed",String(button.dataset.filter===filter));
    byId("summary").textContent=open+" open · "+done+" done";
    const progress=byId("progress"); progress.max=active.items.length||1; progress.value=done;
    const items=byId("items"); items.replaceChildren();
    for(const completed of [false,true]){
      if(filter!=="all" && filter!==(completed?"done":"open")) continue;
      const group=active.items.filter(i=>i.done===completed); if(!group.length) continue;
      const section=element("section","item-group"), heading=element("h2","",completed?"Done":"Open");
      heading.append(element("span","group-count",group.length)); section.append(heading);
      group.forEach((item,index)=>section.append(itemRow(item,index,group))); items.append(section);
    }
    if(!items.children.length) items.append(element("p","no-items",filter==="open"?"No open items.":filter==="done"?"No completed items.":
      "This list is empty."+(active.shared?"":" Add your first item above.")));
  }
  byId("signout").onclick=async e=>{
    const button=e.currentTarget; button.disabled=true;
    try{await api("/api/logout","POST",{}); location.replace("/login");}catch(error){report(error);button.disabled=false;}
  };
  byId("retry").onclick=refresh; window.addEventListener("popstate",refresh); refresh();
}
if(document.body.dataset.page==="auth") authPage(); else notebookPage();
