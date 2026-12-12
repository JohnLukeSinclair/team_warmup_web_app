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

function authPage() {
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
  const today = new Date();
  byId("today").textContent = today.toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
  byId("today").dateTime = [today.getFullYear(),String(today.getMonth()+1).padStart(2,"0"),String(today.getDate()).padStart(2,"0")].join("-");
  const routeId = () => location.pathname.split("/")[2] || null;
  const report = error => { message(byId("work-error"),error.message); show(byId("retry"),true); };
  const currentPath = () => "/api/lists/" + active.id;
  function go(id) {
    if (routeId() !== id) history.pushState({}, "", id ? "/lists/"+id : "/");
    refresh();
  }
  async function refresh() {
    const serial = ++requestNumber;
    const requested = routeId();
    message(byId("work-error")); show(byId("retry"),false);
    try {
      const {email, lists} = await api("/api/lists");
      if (serial !== requestNumber) return;
      const selected = lists.find(l => l.id === requested) || lists[0];
      const detail = selected ? await api("/api/lists/"+selected.id) : null;
      if (serial !== requestNumber) return;
      active = detail;
      history.replaceState({}, "", selected ? "/lists/"+selected.id : "/");
      byId("user-email").textContent = email;
      const nav = byId("list-nav"); nav.replaceChildren();
      for (const list of lists) {
        const link = element("a","list-link"); link.href = "/lists/"+list.id;
        if (list.id === selected.id) link.setAttribute("aria-current","page");
        const icon = element("span","list-icon","▤"); icon.setAttribute("aria-hidden","true");
        const count = element("span","count",list.open); count.setAttribute("aria-label",list.open+" open items");
        link.append(icon,element("span","name",list.name),count);
        link.addEventListener("click", e => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) { e.preventDefault(); go(list.id); } });
        nav.append(link);
      }
      show(byId("loading"),false); show(byId("empty"),!active); show(byId("active-list"),!!active);
      if (active) renderDetail();
      else document.title = "My lists · Dayfold";
      if (requested && !lists.some(l => l.id === requested)) message(byId("work-error"),"This list is unavailable.");
    } catch (e) { if(serial === requestNumber) { show(byId("loading"),false); report(e); } }
  }
  function openDialog({title,label,value="",max=80,detail="",save="Save",destructive=false,action}) {
    dialogAction = action;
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
      await dialogAction(byId("dialog-input").value);
      dialog.close(); await refresh();
    } catch (error) { message(byId("dialog-error"),error.message); }
    finally { dialogBusy=false; byId("dialog-save").disabled=false; byId("cancel").disabled=false; }
  };
  function createList() {
    openDialog({title:"Create a list",label:"List name",save:"Create list",action:async name=>{
      const created=await api("/api/lists","POST",{name}); history.pushState({},"","/lists/"+created.id);
    }});
  }
  byId("new-list").onclick=createList; byId("first-list").onclick=createList;
  byId("rename-list").onclick=()=>{
    const path=currentPath(); openDialog({title:"Rename list",label:"List name",value:active.name,action:name=>api(path,"PATCH",{name})});
  };
  byId("delete-list").onclick=()=>{
    const path=currentPath(); openDialog({title:"Delete this list?",detail:"“"+active.name+"” and all its items will be permanently deleted.",save:"Delete list",destructive:true,action:async()=>{
      await api(path,"DELETE",{confirm:true}); history.replaceState({},"","/");
    }});
  };
  byId("add-item").onsubmit=async e=>{
    e.preventDefault(); const input=byId("item-text"), submit=e.currentTarget.querySelector("button");
    submit.disabled=true;
    try { await api(currentPath()+"/items","POST",{text:input.value}); input.value=""; await refresh(); byId("notice").textContent="Item added."; input.focus(); }
    catch(error){ report(error); } finally{ submit.disabled=false; }
  };
  function tool(title, paths, action, cls="") {
    const button=element("button","tool "+cls); button.type="button"; button.title=title; button.setAttribute("aria-label",title);
    const ns="http://www.w3.org/2000/svg", svg=document.createElementNS(ns,"svg");
    svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
    for(const d of paths) { const part=document.createElementNS(ns,"path"); part.setAttribute("d",d); svg.append(part); }
    button.append(svg); button.onclick=action; return button;
  }
  function itemRow(item) {
    const path=currentPath()+"/items/"+item.id;
    const row=element("div","item-row"+(item.done?" completed":""));
    const label=element("label","task-label"), tick=element("input");
    tick.type="checkbox"; tick.checked=item.done; tick.id="check-"+item.id;
    tick.onchange=async()=>{
      const next=tick.checked; tick.disabled=true;
      try { await api(path,"PATCH",{done:next}); await refresh(); byId(tick.id)?.focus(); byId("notice").textContent=next?"Item marked done.":"Item reopened."; }
      catch(error){ tick.checked=!next; tick.disabled=false; report(error); }
    };
    label.append(tick,element("span","",item.text));
    const edit=tool("Edit "+item.text,["M4 16.5 15.8 4.7l3.5 3.5L7.5 20H4z","m13.9 6.6 3.5 3.5"],()=>{
      openDialog({title:"Edit item",label:"Item text",value:item.text,max:300,action:text=>api(path,"PATCH",{text})});
    });
    const remove=tool("Delete "+item.text,["M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14M10 10v8m4-8v8"],()=>{
      openDialog({title:"Delete this item?",detail:item.text,save:"Delete item",destructive:true,action:()=>api(path,"DELETE",{})});
    },"danger-text");
    row.append(label,edit,remove); return row;
  }
  function renderDetail(){
    document.title=active.name+" · Dayfold"; byId("list-name").textContent=active.name;
    const done=active.items.filter(i=>i.done).length, open=active.items.length-done;
    byId("summary").textContent=open+" open · "+done+" done";
    const progress=byId("progress"); progress.max=active.items.length||1; progress.value=done;
    const items=byId("items"); items.replaceChildren();
    if(!active.items.length) items.append(element("p","no-items","This list is empty. Add your first item above."));
    for(const completed of [false,true]){
      const group=active.items.filter(i=>i.done===completed); if(!group.length) continue;
      const section=element("section","item-group"), heading=element("h2","",completed?"Done":"Open");
      heading.append(element("span","group-count",group.length)); section.append(heading);
      group.forEach(i=>section.append(itemRow(i))); items.append(section);
    }
  }
  byId("signout").onclick=async e=>{
    const button=e.currentTarget; button.disabled=true;
    try{await api("/api/logout","POST",{}); location.replace("/login");}catch(error){report(error);button.disabled=false;}
  };
  byId("retry").onclick=refresh; window.addEventListener("popstate",refresh); refresh();
}
if(document.body.dataset.page==="auth") authPage(); else notebookPage();
