"use client";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon, type CrmSymbol } from "./CrmIcon";
import type { AuthUser } from "../auth/shared";

type MenuItem = [string, string, CrmSymbol];
const sales: MenuItem[] = [
  ["Overview","Dashboard","dashboard"], ["Leads","Leads","people"],
  ["Funnel","Sales Pipeline","pipeline"], ["Customers","Customers","people"], ["Reports","Reports","reports"],
];
const marketing: MenuItem[] = [
  ["Campaigns","Social Campaigns","campaign"], ["Email Marketing","Email Marketing","mail"],
  ["Landing Page Studio","Landing Pages","page"], ["Webinar","Webinars","video"],
  ["Social Listener","Social Listening","listen"],
];
const prospects: MenuItem[] = [
  ["AI Acquisition: Overview","Prospecting Hub","target"],
  ["AI Acquisition: Prospects","Prospects","people"],
  ["AI Acquisition: Conversations","Conversations","chat"],
  ["AI Acquisition: Analytics","Prospecting Reports","reports"],
];
const setup: MenuItem[] = [
  ["AI Acquisition: Acquisition Configurations","Prospecting Rules","settings"],
  ["AI Acquisition: Search Sources","Search Sources","search"],
  ["AI Acquisition: Communication Settings","Contact Channels","send"],
];
const admin: MenuItem[] = [["Settings","Settings","settings"],["User Management","User Management","user"]];
const modules = [...sales,...marketing,...prospects,...setup];
export function viewKey(name:string) {
  return [...modules,...admin].find(([key,label])=>key===name || label===name)?.[0] || "Overview";
}
export function viewTitle(key:string) {
  return [...modules,...admin].find(([id])=>id===key)?.[1] || "Dashboard";
}

export function WorkspaceHeader<L extends {id:string|number;name:string;email:string}, C extends {id:string|number;name:string}>({
  brand, active, user, navigate, collapsed, collapse, signOut, leads, campaigns, openLead, openCampaign, count, followUps, waiting,
}:{
  brand:ReactNode;active:string;user:AuthUser|null;navigate:(view:string)=>void;collapsed:boolean;collapse:()=>void;signOut:()=>void;
  leads:L[];campaigns:C[];openLead:(lead:L)=>void;openCampaign:(campaign:C)=>void;count:number|null;followUps:()=>void;waiting:number;
}) {
  const [drawer,setDrawer] = useState(false);
  const [updates,setUpdates] = useState(0);
  useEffect(()=>{
    if(!user)return;
    const ctrl=new AbortController();
    const check=()=>fetch("/api/lead-workflow?notices=1",{cache:"no-store",signal:ctrl.signal})
      .then(r=>r.ok?r.json():null).then(d=>{if(d&&!ctrl.signal.aborted)setUpdates(d.notices)}).catch(()=>{});
    void check();
    const timer=setInterval(()=>{if(!document.hidden)void check()},60000);
    return ()=>{ctrl.abort();clearInterval(timer)};
  },[user,active]);
  const [expanded,setExpanded] = useState(()=>setup.some(([key])=>key===active));
  const [profile,setProfile] = useState(false);
  const [query,setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const available = user?.role==="ADMIN" ? [...modules,...admin] : modules;
  const q=query.trim().toLowerCase();
  const results=q ? [
    ...available.filter(([,label])=>label.toLowerCase().includes(q)).map(([key,name,icon])=>({name,icon,kind:"Module",run:()=>go(key)})),
    ...leads.filter(l=>(l.name+" "+l.email).toLowerCase().includes(q)).slice(0,5).map(l=>({name:l.name||l.email,icon:"people" as const,kind:"Lead",run:()=>openLead(l)})),
    ...campaigns.filter(c=>c.name.toLowerCase().includes(q)).slice(0,4).map(c=>({name:c.name,icon:"campaign" as const,kind:"Social campaign",run:()=>openCampaign(c)})),
  ] : [];
  function go(key:string){if(setup.some(([id])=>id===key))setExpanded(true);setDrawer(false);setProfile(false);setQuery("");navigate(key)}
  function choose(index:number){results[index]?.run();setQuery("")}
  useEffect(()=>{
    function onKey(event:KeyboardEvent){
      if(event.key==="Escape"){setDrawer(false);setProfile(false);setQuery("")}
      if((event.ctrlKey||event.metaKey)&&event.key==="k"){event.preventDefault();search.current?.focus()}
    }
    document.addEventListener("keydown",onKey);
    return ()=>document.removeEventListener("keydown",onKey);
  },[]);
  const link=([key,label,icon]:MenuItem)=><button key={key} title={label} aria-label={label} aria-current={active===key?"page":undefined} onClick={()=>go(key)}>
    <Icon name={icon}/><span>{label}</span>{key==="Customers"&&updates>0&&<small aria-label="Unseen customer updates">{updates}</small>}{key==="Leads" && count!==null && <small>{count.toLocaleString()}</small>}
  </button>;
  const initials=user?.username.slice(0,2).toUpperCase() || "…";
  return <>
    {drawer && <button aria-label="Close navigation" className="crm-scrim" onClick={()=>setDrawer(false)}/>}
    <aside className={"crm-rail"+(drawer?" is-open":"")}>
      <div className="crm-brand">{brand}
        <button className="crm-desktop" aria-label={collapsed?"Expand sidebar":"Collapse sidebar"} onClick={collapse}><Icon name="panel" size={18}/></button>
        <button className="crm-mobile" aria-label="Close navigation" onClick={()=>setDrawer(false)}><Icon name="close"/></button>
      </div>
      <nav aria-label="CRM modules" className="crm-links">
        <h2>Workspace</h2>{sales.map(link)}
        <h2>Marketing</h2>{marketing.map(link)}
        <h2>AI Prospecting</h2>{prospects.map(link)}
        <button title="Outreach Setup" aria-label="Outreach Setup" aria-expanded={expanded} onClick={()=>{if(collapsed&&!drawer)collapse();setExpanded(!expanded)}}>
          <Icon name="send"/><span>Outreach Setup</span><Icon name="down" size={16}/>
        </button>
        {(expanded) && <div className="crm-sub">{setup.map(link)}</div>}
        {user?.role==="ADMIN" && <div className="crm-admin">{admin.map(link)}</div>}
      </nav>
    </aside>
    <header className="crm-bar">
      <button className="crm-mobile" aria-label="Open navigation" onClick={()=>setDrawer(true)}><Icon name="menu"/></button>
      <h1>{viewTitle(active)}</h1>
      <div className="crm-find" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setQuery("")}}>
        <Icon name="search" size={18}/><input ref={search} aria-label="Search leads, social campaigns and modules" placeholder="Search leads and campaigns" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&results.length)choose(0)}}/>
        {q&&<div className="crm-pop">{results.length ? results.map((r,i)=><button key={i} onClick={()=>choose(i)}><Icon name={r.icon} size={16}/>{r.name}<small>{r.kind}</small></button>) : <p>No matches in recent leads, campaigns or modules.</p>}</div>}
      </div>
      <button className="crm-bell" title="Priority follow-ups" aria-label={"Priority follow-ups"+(waiting?" ("+waiting+")":"")} onClick={()=>{setDrawer(false);followUps()}}><Icon name="bell" size={22}/>{waiting>0&&<i/>}</button>
      <div className="crm-profile" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setProfile(false)}}>
        <button className="crm-avatar" aria-label="Account menu" aria-expanded={profile} onClick={()=>setProfile(!profile)}>{initials}</button>
        {profile&&<div className="crm-pop"><p><strong>{user?.username}</strong><br/>{user?.role==="ADMIN"?"Administrator":"Team member"}</p><button onClick={signOut}><Icon name="exit" size={18}/>Sign out</button></div>}
      </div>
    </header>
  </>;
}
