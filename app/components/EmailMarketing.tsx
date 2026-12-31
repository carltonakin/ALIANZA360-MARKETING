"use client";
import { EmailAssistant } from "./EmailAssistant";
import { useCallback, useEffect, useRef, useState } from "react";
import { contentIssue, emailBody, emailValid, personalize, templates, socialButtons } from "../../lib/email-marketing.mjs";
import { helpDefaults, helpMessage, actions, actionIssue } from "../../lib/lead-workflow.mjs";
import { landingEmail } from "../../lib/landing-email.mjs";
import { Icon } from "./CrmIcon";

type Automation={automate:boolean;calendlyUrl:string;androidUrl:string;appleUrl:string;helpSubject:string;helpBody:string};
type Media={videoUrl:string;instagramUrl:string;facebookUrl:string;youtubeUrl:string;linkedinUrl:string;tiktokUrl:string;xUrl:string};
type Design = typeof templates[number] & Partial<Automation & Media> & {imageUrl?:string;imageAlt?:string};
type LandingSource = {id:number|string;title:string;slug:string;status:string};
type Group = {id:number;name:string;configuration:string;members:number};
type Message = Design & Automation & Media & {aiMode:string;aiGuidance:string;tag:string;groupId:string;imageUrl:string;imageAlt:string;sender:string;reply:string;address:string;stage:string;source:string;delivery:string;scheduled:string};
type Saved = {id:number;item:Message};
type Campaign = Saved & {conversions:number;totalClicks:number;calendly:number;apple:number;android:number;helpOpens:number;helpClicks:number;clientId:string;state:string;updated:string;sendAt:string;recipients:number;accepted:number;delivered:number;opened:number;clicked:number;failed:number;skipped:number};
type Library = {tags:string[];groups:Group[];config:{publicUrl:string;from:string;sender:string;reply:string;canTest:boolean;missing:string[]};templates:Saved[];campaigns:Campaign[];sources:string[]};
type Preview = {contacts:Contact[];matched:number;count:number;version:string;sample:{email:string;firstName:string}[]};
type Contact = {id:string|null;source:string;temperature:string;tags:string[];name:string;email:string;stage:string;permission:string};
type Work = {type:"template"|"campaign";id?:number;clientId:string;item:Message};
type Tab = "Campaigns"|"Templates"|"Audience"|"AI Assistant";
const steps = ["Setup","Audience","Design","Preview & test","Review & send"];
const formatDate=(value:string)=>new Date(value).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
function localDate(value:string){
  if(!value)return "";
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
async function api<T>(body?:object,signal?:AbortSignal):Promise<T>{
  const response=await fetch("/api/email-marketing",{cache:"no-store",signal,...(body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})});
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result)throw new Error(result?.error||result?.message||"Email marketing is unavailable. Try again.");
  return result;
}
function err(e:unknown){return e instanceof Error?e.message:"Please try again."}
type TestStatus={delivered:string|null;opened:string|null;clicked:string|null;received:string|null;failed:string|null;lead:string|null};
function TestProgress({id,to}:{id:string;to:string}){
  const [result,set]=useState<TestStatus>(),[error,alert]=useState(""),[refresh,reload]=useState(0);
  useEffect(()=>{
    const ctrl=new AbortController();
    let timer:ReturnType<typeof setTimeout>,checks=0;
    async function load(){
      if(ctrl.signal.aborted)return;
      try{
        if(!document.hidden){
          const data=await api<TestStatus>({action:"testStatus",testId:id},ctrl.signal);
          if(ctrl.signal.aborted)return;
          set(data);alert("");
          if(data.failed||data.opened&&data.clicked&&data.received&&data.delivered)return;
        }
      }catch(e){if(!ctrl.signal.aborted)alert(err(e))}
      if(++checks<60&&!ctrl.signal.aborted)timer=setTimeout(load,10000);
    }
    void load();
    return ()=>{ctrl.abort();clearTimeout(timer)};
  },[id,refresh]);
  return <div className="lf-links">
    <div className="em-between"><strong>Test activity · {to}</strong>
      <button type="button" className="em-link" onClick={()=>reload(n=>n+1)}>Refresh</button></div>
    <p>Open the email with images enabled, click a link and reply from that inbox. Test opens and clicks won’t change campaign totals or trigger a follow-up.</p>
    <div className="em-actions" role="status">{(["delivered","opened","clicked","received"] as const).map(k=>
      <span className="lf-tag" key={k}>{k==="received"?"Reply received":k[0].toUpperCase()+k.slice(1)} · {result?.[k]?new Date(result[k]).toLocaleTimeString():"Pending"}</span>)}</div>
    {result?.lead&&<a className="em-link" href={"/dashboard?view=Leads&lead="+result.lead} target="_blank" rel="noreferrer">Open Activity history to reply ↗</a>}
    {result?.failed&&<p role="alert">Resend reported a delivery problem. Check the message in Resend.</p>}
    <small>An open is an estimate. Replies without threading headers may appear only in Incoming email.</small>
    {error&&<p role="alert">{error}</p>}
  </div>;
}
function blank(config?:Library["config"],design:Design=templates[5]):Message {
  return {...designOnly(design),name:"",tag:"",aiMode:"auto",aiGuidance:"",groupId:"",sender:config?.sender||"",reply:config?.reply||"",address:"",stage:"",source:"",delivery:"now",scheduled:""};
}
function designOnly(item:Design){
  const {subject,preheader,headline,body,cta,url,color}=item;
  return {subject,preheader,headline,body,cta,url,color,videoUrl:item.videoUrl||"",instagramUrl:item.instagramUrl||"",facebookUrl:item.facebookUrl||"",
    linkedinUrl:item.linkedinUrl||"",youtubeUrl:item.youtubeUrl||"",tiktokUrl:item.tiktokUrl||"",xUrl:item.xUrl||"",imageUrl:item.imageUrl||"",imageAlt:item.imageAlt||"",
    automate:!!item.automate,calendlyUrl:item.calendlyUrl||"",androidUrl:item.androidUrl||"",appleUrl:item.appleUrl||"",
    helpSubject:item.helpSubject??helpDefaults.helpSubject,helpBody:item.helpBody??helpDefaults.helpBody};
}
function EmailPreview({item,first="Alex"}:{item:Message;first?:string}){
  const [mobile,phone]=useState(false);
  const [follow,showFollow]=useState(false);
  const preview=item.automate&&follow?helpMessage(item):item;
  const message=emailBody(preview,first);
  return <div className="em-preview">
    <div className="em-between"><strong>Email preview</strong><div className="em-toggle"><button aria-pressed={!mobile} onClick={()=>phone(false)}>Desktop</button><button aria-pressed={mobile} onClick={()=>phone(true)}>Mobile</button></div></div>
    {item.automate&&<div className="em-toggle"><button aria-pressed={!follow} onClick={()=>showFollow(false)}>Original</button><button aria-pressed={follow} onClick={()=>showFollow(true)}>Follow-up</button></div>}
    <div className={"em-inbox"+(mobile?" em-mobile":"")}>
      <div className="em-envelope"><strong>{message.subject||"Subject line"}</strong><span>{item.sender||"Sender"} · {personalize(preview.preheader,first)||"Preview text"}</span></div>
      <iframe title="Personalized email preview" sandbox="" srcDoc={'<!doctype html><html lang="en"><meta charset="utf-8"><style>body{margin:0}a{pointer-events:none}</style><body>'+message.html+'</body></html>'}/>
    </div>
  </div>;
}
function TemplateTile({design,onUse,onEdit}:{design:Design;onUse:()=>void;onEdit?:()=>void}){
  return <article className="em-template db-box">
    <div className="em-mini" style={{borderTopColor:design.color}}>
      <span style={{color:design.color}}>{design.name}</span>
      <strong>{design.headline||"Start with a blank email"}</strong><i/><i/><i/>
      {design.cta&&<b style={{background:design.color}}>{design.cta}</b>}
    </div>
    <h3>{design.name}</h3>{design.videoUrl&&<span className="lf-tag">▶ Video included</span>}
    <div className="em-actions"><button className="crm-secondary" onClick={onUse}>Use template</button>
    {onEdit&&<button className="em-link" onClick={onEdit}>Edit</button>}</div>
  </article>;
}
type Filters={stage:string;source:string;tag:string};
function AudienceFilters({library,value,set}:{library:Library;value:Filters;set:(n:Partial<Filters>)=>void}){
  return <div className="lf-segments"><label>Lead stage<select value={value.stage} onChange={e=>set({stage:e.target.value})}>
    <option value="">All stages</option><option value="Lead">Lead · Cold</option><option value="Prospect">Prospect · All qualified</option>
    <option value="WARM">Prospect · Warm</option><option value="HOT">Prospect · Hot</option><option value="VERY_HOT">Prospect · Very Hot</option>
    <option>Customer</option><option>Needs review</option>
    {value.stage&&!["Lead","Prospect","WARM","HOT","VERY_HOT","Customer","Needs review"].includes(value.stage)&&<option value={value.stage}>Legacy stage · Choose again</option>}
  </select></label>
  <label>Lead source<select value={value.source} onChange={e=>set({source:e.target.value})}><option value="">All sources</option>
    {[...new Set([...library.sources,value.source].filter(Boolean))].map(n=><option key={n}>{n}</option>)}</select></label>
  <label>Tags<select value={value.tag} onChange={e=>set({tag:e.target.value})}><option value="">All tags</option>
    {[...new Set([...library.tags,value.tag].filter(Boolean))].map(t=><option key={t}>{t}</option>)}</select></label></div>
}
type ConsentPreview={
  matched:number;eligible:number;subscribed:number;excluded:number;duplicates:number;sample:string[];version:string;
};
type OptInSelection=Filters & {q:string};

function BulkOptIn({filters,busy,setBusy,close,saved}:{
  filters:OptInSelection;busy:boolean;setBusy:(value:boolean)=>void;close:()=>void;saved:(count:number)=>void;
}){
  const narrowed=Object.values(filters).some(v=>v.trim());
  const [scope,setScope]=useState<"filtered"|"all">(narrowed?"filtered":"all");
  const [revision,reload]=useState(0);
  const [preview,setPreview]=useState<ConsentPreview>();
  const [error,alert]=useState("");
  const [confirmed,confirm]=useState(false);
  const [evidence,record]=useState("");
  const {source,stage,tag,q}=filters;
  const labels=[stage&&"Stage · "+stage.replaceAll("_"," "),source&&"Source · "+source,tag&&"Tag · "+tag,q.trim()&&"Search · "+q.trim()].filter(Boolean);
  useEffect(()=>{
    const ctrl=new AbortController();
    const selection=scope==="filtered"?{stage,tag,source,q}:{};
    api<ConsentPreview>({action:"previewOptIns",scope,...selection},ctrl.signal)
      .then(data=>{if(!ctrl.signal.aborted)setPreview(data)})
      .catch(e=>{if(!ctrl.signal.aborted)alert(err(e))});
    return ()=>ctrl.abort();
  },[scope,stage,tag,source,q,revision]);

  function reset(next:"filtered"|"all"){
    setScope(next);setPreview(undefined);alert("");confirm(false);reload(n=>n+1);
  }
  async function save(){
    if(busy||!preview?.eligible||!evidence.trim()||!confirmed)return;
    setBusy(true);alert("");
    try{
      const selection=scope==="filtered"?filters:{};
      const result=await api<{changed:number}>({action:"recordOptIns",scope,...selection,version:preview.version,
        evidence:evidence.trim(),confirm:true});
      saved(result.changed);
    }catch(e){alert(err(e));setPreview(undefined);confirm(false)}
    finally{setBusy(false)}
  }

  return <section className="em-consent em-bulk" aria-label="Record opt-in in bulk">
    <div className="em-between"><h3>Record opt-in</h3>
      <button className="em-link" disabled={busy} onClick={close}>Cancel</button>
    </div>
    <div className="em-fields">
      <label className="em-radio" aria-label="All leads" htmlFor="bulk-all"><input type="radio" id="bulk-all" name="consent-scope" checked={scope==="all"} disabled={busy} onChange={()=>reset("all")}/>
        <span><strong>All leads</strong><small>Every stage, source and tag. Ignores the current search.</small></span></label>
      <label className="em-radio" aria-label="Filtered leads" htmlFor="bulk-filtered"><input type="radio" id="bulk-filtered" name="consent-scope" checked={scope==="filtered"} disabled={busy||!narrowed} onChange={()=>reset("filtered")}/>
        <span><strong>Filtered leads</strong><small>{narrowed?labels.join("  /  "):"Choose a source, tag, stage or search above."}</small></span></label>
    </div>
    {error&&<div className="crm-alert" role="alert">{error} <button className="em-link" onClick={()=>reset(scope)}>Refresh preview</button></div>}
    {!preview&&!error&&<p role="status">Checking matching contacts across all pages…</p>}
    {preview&&<>
      <div className="em-bulk-stats" aria-live="polite">
        {[[preview.matched,"Matching records"],[preview.eligible,"New opt-ins"],[preview.subscribed,"Already subscribed"],[preview.excluded,"Excluded"]].map(([n,title])=>
          <div key={title}><strong>{n.toLocaleString()}</strong><small>{title}</small></div>)}
      </div>
      <p>Includes every matching page. Invalid, unsubscribed, suppressed and unmatched addresses stay excluded. Permission applies to all records sharing an address.
        {preview.duplicates>0&&<> Combined {preview.duplicates} duplicate {preview.duplicates===1?"record":"records"}.</>}</p>
      {preview.eligible>0?<>
        <details><summary>Preview addresses · {preview.sample.length} of {preview.eligible}</summary>
          {preview.sample.map(email=><p key={email}>{email}</p>)}</details>
        <label>When and how did these people opt in?
          <input value={evidence} maxLength={255} disabled={busy} placeholder="For example, 12 Dec webinar registration checkbox" onChange={e=>{record(e.target.value);confirm(false)}}/>
        </label>
        <label className="em-radio"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>confirm(e.target.checked)}/>
          I confirm that everyone covered by these {preview.eligible.toLocaleString()} email addresses explicitly agreed to receive marketing emails.</label>
        <div className="em-actions"><button className="crm-primary" disabled={busy||!confirmed||!evidence.trim()} onClick={save}>
          {busy?"Saving…":"Record "+preview.eligible.toLocaleString()+" opt-in"+(preview.eligible===1?"":"s")}</button>
          <small>This records permission without sending a campaign.</small></div>
      </>:<p role="status">No new opt-ins to record for this selection.</p>}
    </>}
  </section>;
}
function Subscribers({library}:{library:Library}){
  const [filters,filter]=useState({stage:"",source:"",tag:""});
  const [bulk,showBulk]=useState(false),[notice,notify]=useState("");
  const [page,move]=useState(1),[total,count]=useState(0);
  const [q,setQ]=useState("");
  const [contacts,setContacts]=useState<Contact[]>([]);
  const [selected,select]=useState<Contact>();
  const [evidence,setEvidence]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [version,refresh]=useState(0);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      setLoading(true);setError("");
      api<{contacts:Contact[];total:number}>({action:"contacts",q,page,...filters},controller.signal)
        .then(d=>{if(!controller.signal.aborted){setContacts(d.contacts);count(d.total)}}).catch(e=>{if(!controller.signal.aborted)setError(err(e))})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    },250);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[q,version,page,filters]);
  async function update(){
    if(!selected)return;
    setBusy(true);setError("");
    try{
      await api({action:"permission",email:selected.email,subscribed:selected.permission==="No consent",evidence,confirm:true});
      select(undefined);setEvidence("");refresh(n=>n+1);
    }catch(e){setError(err(e))}finally{setBusy(false)}
  }
  return <section className="em-panel db-box">
    <div className="em-between"><h3>Email contacts · {total}</h3>
      <div className="em-actions"><input type="search" aria-label="Search subscribers" maxLength={150} disabled={busy} value={q} placeholder="Search by name or email" onChange={e=>{move(1);setQ(e.target.value);select(undefined);notify("")}}/>
        {!bulk&&<button className="crm-primary" disabled={busy} onClick={()=>{select(undefined);setError("");notify("");showBulk(true)}}>Record opt-in in bulk</button>}
      </div></div>
    <fieldset className="em-audience-filter" disabled={busy}><AudienceFilters library={library} value={filters} set={v=>{move(1);select(undefined);notify("");filter({...filters,...v})}}/></fieldset>
    {notice&&<div className="em-success" role="status">{notice}</div>}
    {bulk&&<BulkOptIn key={JSON.stringify([filters,q])} filters={{...filters,q}} busy={busy} setBusy={setBusy}
      close={()=>showBulk(false)} saved={n=>{showBulk(false);notify("Recorded "+n.toLocaleString()+" new opt-in"+(n===1?"":"s")+".");refresh(v=>v+1)}}/>}
    <p>All contacts with an email are shown. Only subscribed, eligible addresses receive campaigns. Shared addresses receive one copy.</p>
    {total>50&&<div className="em-between"><button className="crm-secondary" disabled={page===1} onClick={()=>move(page-1)}>Previous</button>
      Page {page} of {Math.ceil(total/50)}<button className="crm-secondary" disabled={page*50>=total} onClick={()=>move(page+1)}>Next</button></div>}
    {error&&<div className="crm-alert" role="alert">{error}</div>}
    {selected&&<section className="em-consent">
      <strong>{selected.permission==="Subscribed"?"Unsubscribe":"Record permission for"} {selected.email}?</strong>
      {selected.permission==="No consent"&&<label>When and how did this person opt in?<input maxLength={255} value={evidence} placeholder="Date and source of explicit permission" onChange={e=>setEvidence(e.target.value)}/></label>}
      <div className="em-actions"><button className="crm-secondary" onClick={()=>select(undefined)}>Cancel</button><button className="crm-primary" disabled={busy||(selected.permission==="No consent"&&!evidence.trim())} onClick={update}>{selected.permission==="Subscribed"?"Confirm unsubscribe":"Confirm opt-in"}</button></div>
    </section>}
    {loading?<p role="status">Checking contacts…</p>:contacts.length?<div className="em-table"><table><thead><tr><th>Contact</th><th>Stage</th><th>Source and tags</th><th>Marketing permission</th><th>Action</th></tr></thead>
      <tbody>{contacts.map(c=><tr key={c.id||c.email}><td><strong>{c.name}</strong><small>{c.email}</small></td><td>{c.stage}<small>{c.temperature?.replace("_"," ")}</small></td><td>{c.source}<small>{c.tags.filter(t=>!t.startsWith("Source · ")).join(" · ")}</small></td><td>{c.permission}</td><td>
      {["No consent","Subscribed"].includes(c.permission)?<button className="em-link" disabled={busy} onClick={()=>{showBulk(false);notify("");select(c);setEvidence("");document.querySelector(".em-panel")?.scrollIntoView({block:"start"})}}>{c.permission==="Subscribed"?"Unsubscribe":"Record opt-in"}</button>:"—"}</td></tr>)}</tbody></table></div>:<p>No matching contacts with an email address.</p>}
  </section>;
}
export function EmailMarketing({visible,pages}:{visible:boolean;pages:LandingSource[]}){
  const [pageQuery,searchPages]=useState("");
  const [tab,setTab]=useState<Tab>("Campaigns");
  const [library,setLibrary]=useState<Library>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,notify]=useState("");
  const [work,edit]=useState<Work>();
  const [step,move]=useState(0);
  const [audience,recipients]=useState<Preview>();
  const [refresh,refreshAudience]=useState(0);
  const [confirmed,confirm]=useState(false);
  const [test,setTest]=useState("");
  const [lastTest,track]=useState<{id:string;to:string}>();
  const [sample,setSample]=useState("");
  const [filter,setFilter]=useState("All");
  const [search,setSearch]=useState("");
  const [detail,inspect]=useState<number>();
  const [cancelId,cancel]=useState<number>();
  const [discard,setDiscard]=useState(false);
  const [saveAs,setSaveAs]=useState("");
  const [showSaveAs,toggleSaveAs]=useState(false);
  const [loading,setLoading]=useState(true);
  const [now,setNow]=useState(()=>Date.now());
  const revision=useRef(0);
  const load=useCallback(async(signal?:AbortSignal)=>{
    const seq=++revision.current;
    try{const data=await api<Library>(undefined,signal);if(!signal?.aborted&&seq===revision.current)setLibrary(data)}
    catch(e){if(!signal?.aborted&&seq===revision.current)setError(err(e))}
    finally{if(!signal?.aborted&&seq===revision.current)setLoading(false)}
  },[]);
  useEffect(()=>{
    if(!visible)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>void load(controller.signal),0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[load,visible]);
  useEffect(()=>{
    if(!visible||step!==4)return;
    const tick=()=>setNow(Date.now());
    const initial=setTimeout(tick,0);
    const timer=setInterval(tick,15000);
    return ()=>{clearTimeout(initial);clearInterval(timer)};
  },[step,visible]);
  useEffect(()=>{
    if(!visible||work||!library?.campaigns.some(c=>["Sending","Scheduled"].includes(c.state)))return;
    const timer=setInterval(()=>{if(!document.hidden)void load()},20000);
    return ()=>clearInterval(timer);
  },[library,load,work,visible]);
  const item=work?.item,config=library?.config;
  const stage=item?.stage, source=item?.source, tag=item?.tag, groupId=item?.groupId, type=work?.type;
  useEffect(()=>{
    if(type!=="campaign"||!visible)return;
    const controller=new AbortController();
    api<Preview>({action:"audience",stage,source,tag,groupId},controller.signal)
      .then(data=>{if(!controller.signal.aborted){recipients(data);confirm(false);setSample("")}})
      .catch(e=>{if(!controller.signal.aborted){recipients(undefined);confirm(false);setError(err(e))}});
    return ()=>controller.abort();
  },[type,stage,source,tag,groupId,refresh,visible]);
  const hasWork=!!work;
  useEffect(()=>{
    if(!hasWork)return;
    function leave(event:BeforeUnloadEvent){event.preventDefault();event.returnValue=""}
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[hasWork]);
  function reviewAudience(){
    recipients(undefined);confirm(false);setSample("");refreshAudience(n=>n+1);
  }
  function reset(){
    recipients(undefined);setSample("");
    setError("");notify("");setDiscard(false);toggleSaveAs(false);setSaveAs("");setTest("");track(undefined);confirm(false);move(0);inspect(undefined);cancel(undefined);window.scrollTo(0,0);
  }
  function start(design?:Design,campaign?:Campaign,copy=false){
    reset();
    const base=blank(config,design);
    edit({type:"campaign",clientId:campaign&&!copy?campaign.clientId:crypto.randomUUID(),
      item:campaign?{...blank(config),...campaign.item,...(copy?{name:campaign.item.name+" (copy)",delivery:"now",scheduled:""}:{})}:base});
  }
  function template(saved?:Saved){reset();edit({type:"template",clientId:"",id:saved?.id,item:{...blank(config),...saved?.item}});move(2)}
  function patch(changes:Partial<Message>){
    if(!work)return;
    if("stage" in changes || "source" in changes || "tag" in changes || "groupId" in changes)recipients(undefined);
    edit({...work,item:{...work.item,...changes}});confirm(false);setError("");notify("");
  }
  const issue=(to:number)=>{
    if(!item)return "";
    if(to>0&&!item.name.trim())return "Enter a campaign name.";
    if(to>0&&(!item.sender.trim()||/[<>"\r\n,;\\]/.test(item.sender)||!emailValid(item.reply)||!item.address.trim()))return "Enter a valid sender name, reply-to email and mailing address.";
    if(to>2)return contentIssue(item);
    return "";
  };
  function go(to:number){
    const problem=to>step?issue(to):"";
    if(problem){setError(problem);return}
    setError("");notify("");move(to);confirm(false);setDiscard(false);window.scrollTo(0,0);
    if(to===4)reviewAudience()
  }
  async function run(action:"save"|"template"|"test"|"launch"|"cancel"|"saveAs",id?:number){
    if(busy)return;
    if(action==="launch"||action==="test"){
      const problem=issue(4);
      if(problem){setError(problem);return}
    }
    if(action==="template"||action==="saveAs"){
      const problem=item&&contentIssue(item);
      if(problem){setError(problem);return}
    }
    setBusy(true);setError("");notify("");
    try{
      const saveTemplate=action==="saveAs"||action==="template";
      const payload=saveTemplate&&item?{...blank(),...designOnly(item),name:action==="saveAs"?saveAs:item.name}:item;
      const result=await api<{testId?:string}>({action:saveTemplate?"template":action,id:action==="template"?work?.id:id,clientId:work?.clientId,item:payload,confirm:confirmed,version:audience?.version,to:test});
      if(action==="test"){if(result.testId)track({id:result.testId,to:test});notify("Resend accepted the test email for "+test+".");return}
      if(action==="saveAs"){notify("Template saved.");toggleSaveAs(false);setSaveAs("")}
      else {
        reset();edit(undefined);setTab(action==="template"?"Templates":"Campaigns");setFilter("All");setSearch("");
        notify(action==="template"?"Template saved.":action==="cancel"?"Scheduled campaign cancelled.":action==="save"?"Draft saved.":item?.delivery==="later"?"Campaign scheduled.":"Campaign queued for sending.");
      }
      await load();
    }catch(e){setError(err(e));confirm(false)}finally{setBusy(false)}
  }
  const feedback=<>{error&&<div className="crm-alert" role="alert">{error}</div>}{notice&&<div className="em-success" role="status">{notice}</div>}</>;
  if(loading)return <div className="db-box" role="status">Loading Email Marketing…</div>;
  if(!library||!config)return <div className="em">{feedback}<button className="crm-secondary" onClick={()=>{setError("");void load()}}>Retry</button></div>;
  const presets=[...library.templates.map(t=>t.item),...templates];
  const fromPage=(page:LandingSource)=>landingEmail(page,config.publicUrl||(typeof window==="undefined"?"":window.location.origin));
  const chosenGroup=library.groups.find(group=>String(group.id)===groupId);
  const groupName=chosenGroup?chosenGroup.name+" · "+chosenGroup.configuration:groupId?"Group unavailable":"All groups";
  const landingOptions=<label>Use a landing page<select value="" onChange={event=>{
    const page=pages.find(p=>String(p.id)===event.target.value);
    if(page)patch(designOnly(fromPage(page)));
  }}><option value="">{pages.length?"Choose a page to replace this message":"No landing pages saved"}</option>
    {pages.map(p=><option key={p.id} value={p.id}>{p.title} · {p.status}</option>)}
  </select></label>;
  const setupNote=config.missing.length>0&&<details className="em-config"><summary>Delivery setup needed · You can still create templates and save drafts.</summary>
    <p>Configure {config.missing.join(", ")} on the CRM server. Use a verified sender and connect the Resend webhook to <code>/api/acquisition/webhooks/resend</code>.</p></details>;
  if(item&&work){
    const field=(key:Exclude<keyof Message,"automate">,label:string,placeholder="",max=150)=><label>{label}
      <input value={item[key]} type={key==="reply"?"email":key==="url"?"url":"text"} maxLength={max} placeholder={placeholder} onChange={e=>patch({[key]:e.target.value})}/></label>;
    const editing=work.type==="template";
    const canLaunch=!!audience?.count&&confirmed&&!config.missing.length&&(item.delivery==="now"||(!!item.scheduled&&Date.parse(item.scheduled)>now));
    const count=audience?audience.count.toLocaleString():"…";
    const templateOptions=<label>Start with a template<select value="" onChange={e=>{if(e.target.value!=="")patch(designOnly(presets[Number(e.target.value)]))}}>
      <option value="">Choose a design to replace this message</option>{presets.map((t,i)=><option key={i} value={i}>{t.name}</option>)}</select></label>;
    return <div className="em">
      <div className="em-between"><div><h2>{editing?(work.id?"Edit template":"Create template"):(item.name||"New email campaign")}</h2>
        <p>{editing?"Save a reusable design for your team.":"Step "+(step+1)+" of 5 · "+steps[step]}</p></div>
        <div className="em-actions"><button className="em-link" disabled={busy} onClick={()=>setDiscard(!discard)}>Close</button>
        {!editing&&<button className="crm-secondary" disabled={busy} onClick={()=>run("save")}>Save draft</button>}</div></div>
      {discard&&<div className="em-consent"><strong>Discard unsaved changes?</strong><div className="em-actions"><button className="crm-secondary" onClick={()=>setDiscard(false)}>Keep editing</button><button className="em-link" onClick={()=>{reset();edit(undefined)}}>Discard changes</button></div></div>}
      {!editing&&<div className="em-steps">{steps.map((s,i)=><button key={s} disabled={busy||i>step+1} aria-current={i===step?"step":undefined} onClick={()=>go(i)}><i>{i<step?<Icon name="check" size={16}/>:i+1}</i>{s}</button>)}</div>}
      {step===0&&<section className="db-box em-panel">
        <h3>Campaign details</h3>
        {field("name","Campaign name","Internal name, visible only to your team")}
        <div className="em-fields">{field("sender","From name","Your business or team",100)}<label>Verified sender<input readOnly value={config.from||"Not configured"}/></label>
          {field("reply","Reply-to email","team@example.com",254)}{field("address","Mailing address","Shown in the email footer",350)}</div>
        {item.reply.trim().toLowerCase()!==config.reply.toLowerCase()&&<p role="status">This campaign uses a different reply address from the server default ({config.reply}). Check receiving for both addresses.</p>}
        <div className="lf-links"><h3>AI Email Assistant</h3>
          <label>Incoming replies<select value={item.aiMode} onChange={e=>patch({aiMode:e.target.value})}>
            <option value="auto">Automatically answer routine questions</option>
            <option value="review">Draft replies for staff approval</option><option value="off">Manual replies in Activity History</option>
          </select></label>
          {item.aiMode==="off"&&<p>Open the lead’s Activity history to reply. The assistant will not send a response.</p>}
          {item.aiMode!=="off"&&<><label>Reply guidelines<textarea rows={3} maxLength={1800} value={item.aiGuidance} onChange={e=>patch({aiGuidance:e.target.value})} placeholder="Use a friendly tone. Offer help booking an interview."/></label>
          <p>Uses the default provider in AI Settings and the company profile. Sensitive requests and uncertain matches go to staff. Configure receiving on the reply address.</p></>}
        </div>
        {setupNote}
      </section>}
      {step===1&&<section className="db-box em-panel">
        <h3>Choose your audience</h3><p>Combine stage, source, tag and group to find matching contacts.</p>
        <label>Prospect group<select value={item.groupId} onChange={e=>patch({groupId:e.target.value})}>
          <option value="">All groups</option>
          {item.groupId&&!chosenGroup&&<option value={item.groupId}>Group unavailable</option>}
          {library.groups.map(g=><option key={g.id} value={g.id}>{g.name} · {g.configuration} ({g.members} members)</option>)}
        </select></label>
        <AudienceFilters value={item} library={library} set={patch}/>
        <div className="em-count"><strong>{audience?.matched??"…"}</strong> matching contacts · <b>{count} eligible recipients</b> <button className="em-link" onClick={reviewAudience}>Refresh</button></div>
        <p>Preview of matching contacts. Only subscribed, eligible addresses receive a campaign.</p>
        {audience?.contacts.map(s=><div key={s.id||s.email} className="em-sample">{s.name} · {s.email} · {s.stage} · {s.permission}</div>)}
        {audience?.count===0&&<p>You can finish the design and save a draft. Record opt-ins under Audience before sending.</p>}
      </section>}
      {step===2&&<div className="em-editor">
        <section className="db-box em-panel">
          {editing&&field("name","Template name","Name your template")}
          <div className="em-fields">{templateOptions}{landingOptions}</div>
          <p>Choosing a design replaces the message. Videos are carried over as a linked image and a Watch video button. Forms stay on the landing page.</p>
          {field("subject","Subject line","Add a clear subject",180)}
          {field("preheader","Preview text","A short summary for the inbox",160)}
          {field("headline","Headline","Optional heading")}
          <div className="em-fields">{field("imageUrl","Header image","https://…",2048)}{field("imageAlt","Image description","Alt text",255)}</div>
          {field("videoUrl","Video link","https://…",2048)}
          {item.videoUrl&&/^https:\/\//i.test(item.videoUrl)&&<a className="em-link" target="_blank" rel="noreferrer" href={item.videoUrl}>Preview video ↗</a>}
          <details className="em-config" open={socialButtons.some(([k])=>!!item[k as keyof Media])||undefined}><summary>Social media buttons</summary>
            <p>Enter your profile links. Only the buttons you fill in will appear.</p>
            <div className="em-fields">{socialButtons.map(([key,label])=><div key={key}>{field(key as keyof Media,label,"https://…",2048)}</div>)}</div>
          </details>
          <label>Message<textarea value={item.body} maxLength={20000} rows={8} onChange={e=>patch({body:e.target.value})}/></label>
          <p>Use <code>{"{{firstName}}"}</code> in your subject or message. Missing names default to “there”.</p>
          <div className="em-fields">{field("cta","Button label","Optional",60)}{field("url","Button link","https://…",1600)}</div>
          <div className="lf-links">
            <label className="em-radio"><input type="checkbox" checked={item.automate} onChange={e=>patch({automate:e.target.checked})}/>Appointment & app links</label>
            <p>Add three buttons. A recipient click on any of them creates a Customer. The first eligible open sends one help email with the same links.</p>
            {item.automate&&<>
              {field("calendlyUrl","Calendly appointment","https://calendly.com/…",2000)}
              {field("androidUrl","Android · Google Play","https://play.google.com/store/apps/details?id=…",2000)}
              {field("appleUrl","iPhone · App Store","https://apps.apple.com/…",2000)}
              <h3>First-open follow-up</h3>
              {field("helpSubject","Follow-up subject","",180)}
              <label>Help message<textarea rows={8} maxLength={10000} value={item.helpBody} onChange={e=>patch({helpBody:e.target.value})}/></label>
              <button className="em-link" onClick={()=>patch(helpDefaults)}>Restore suggested wording</button>
              {actionIssue(item)?<p role="status">{actionIssue(item)}</p>:<div className="em-actions">{actions.map(([key,title])=><a key={key} className="em-link" target="_blank" rel="noreferrer" href={item[key as keyof Automation] as string}>{title} ↗</a>)}</div>}
              <p>Enable open and click tracking in Resend. Only eligible recipients can receive the automatic follow-up. Opens may be reported by email software.</p>
            </>}
          </div>
          <label className="em-color">Accent color<input type="color" value={item.color} onChange={e=>patch({color:e.target.value})}/>{item.color}</label>
          {!editing&&<button className="em-link" onClick={()=>toggleSaveAs(!showSaveAs)}>Save this design as a template</button>}
          {showSaveAs&&<div className="em-actions"><input aria-label="Template name" placeholder="Template name" maxLength={150} value={saveAs} onChange={e=>setSaveAs(e.target.value)}/><button className="crm-secondary" disabled={busy||!saveAs.trim()} onClick={()=>run("saveAs")}>Save template</button></div>}
        </section><EmailPreview item={item}/>
      </div>}
      {step===3&&<div className="em-editor">
        <section className="db-box em-panel">
          <h3>Preview and test</h3>
          <label>Preview as<select value={sample} onChange={e=>setSample(e.target.value)}><option value="">Alex · Example contact</option>
            {audience?.sample.map(s=><option key={s.email} value={s.email}>{s.email}</option>)}</select></label>
          <p>Check the subject line, mobile layout and links. The unsubscribe link is added to campaign deliveries.</p>
          {item.url&&<a href={item.url} target="_blank" rel="noopener noreferrer" className="em-link">Check button destination</a>}
          <label>Send a test to<input type="email" placeholder="Your email address" value={test} onChange={e=>setTest(e.target.value)}/></label>
          <button className="crm-secondary" disabled={!config.canTest||busy||!emailValid(test)} onClick={()=>run("test")}><Icon name="send" size={17}/>Send test email</button>
          <p>Tests are sent only to the entered address and use Alex as the example contact. A reply may create a lead for that address.</p>
          {lastTest&&<TestProgress key={lastTest.id} {...lastTest}/>}
          {setupNote}
        </section><EmailPreview item={item} first={audience?.sample.find(s=>s.email===sample)?.firstName}/>
      </div>}
      {step===4&&<div className="em-editor"><section className="db-box em-panel">
        <h3>Review your campaign</h3>
        <dl className="em-summary">
          <dt>From</dt><dd>{item.sender} &lt;{config.from||"Not configured"}&gt;</dd>
          <dt>Reply to</dt><dd>{item.reply}</dd>
          <dt>AI replies</dt><dd>{item.aiMode==="auto"?"Send routine replies automatically":item.aiMode==="review"?"Review drafts before sending":"Manual replies in Activity History"}</dd>
          <dt>Audience</dt><dd>{count} recipients · {groupName} · {item.stage||"All stages"} · {item.source||"All sources"} · {item.tag||"All tags"}</dd>
          <dt>Subject</dt><dd>{item.subject}</dd>
          {item.automate&&<><dt>Automation</dt><dd>3 customer links · One follow-up after the first eligible open</dd></>}
        </dl>
        <button className="em-link" onClick={reviewAudience}>Refresh audience</button>
        <h3>Delivery</h3>
        <label className="em-radio"><input type="radio" name="delivery" checked={item.delivery==="now"} onChange={()=>patch({delivery:"now"})}/>Send now</label>
        <label className="em-radio"><input type="radio" name="delivery" checked={item.delivery==="later"} onChange={()=>patch({delivery:"later"})}/>Schedule for later</label>
        {item.delivery==="later"&&<label>Date and time · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          <input type="datetime-local" min={localDate(new Date(now).toISOString())} value={localDate(item.scheduled)}
            onChange={e=>patch({scheduled:e.target.value?new Date(e.target.value).toISOString():""})}/>
          {(!item.scheduled||Date.parse(item.scheduled)<=now)&&<span>Choose a future date and time.</span>}</label>}
        {setupNote}
        {audience?.count===0&&<p>No subscribed recipients. Save a draft or change your audience.</p>}
        <label className="em-radio"><input type="checkbox" disabled={!audience?.count||!!config.missing.length} checked={confirmed} onChange={e=>confirm(e.target.checked)}/>I reviewed the message and confirm delivery to {count} subscribed recipients.</label>
      </section><EmailPreview item={item}/></div>}
      {feedback}
      <div className="em-footer">
        {!editing&&step>0&&<button className="crm-secondary" disabled={busy} onClick={()=>go(step-1)}>Back</button>}
        {editing?<button className="crm-primary" disabled={busy} onClick={()=>run("template")}>Save template</button>
          :step<4?<button className="crm-primary" disabled={busy} onClick={()=>go(step+1)}>Continue to {steps[step+1].toLowerCase()}</button>
          :<button className="crm-primary" disabled={busy||!canLaunch} onClick={()=>run("launch")}><Icon name="send" size={17}/>{item.delivery==="later"?"Schedule campaign":"Send campaign now"}</button>}
      </div>
    </div>;
  }
  const campaigns=library.campaigns.filter(c=>(filter==="All"||c.state===filter)&&c.item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const viewed=library.campaigns.find(c=>c.id===detail);
  return <div className="em">
    <div className="em-between">
      <div className="em-tabs">{(["Campaigns","Templates","Audience","AI Assistant"] as Tab[]).map(name=><button key={name} aria-pressed={tab===name} onClick={()=>{reset();setTab(name)}}>{name}</button>)}</div>
      {tab!=="AI Assistant"&&tab!=="Audience"&&<button className="crm-primary" onClick={()=>tab==="Templates"?template():start()}><Icon name="plus" size={18}/>{tab==="Templates"?"New template":"New campaign"}</button>}
    </div>
    {feedback}{setupNote}
    {tab==="AI Assistant"?<EmailAssistant ready={!config.missing.length}/>:tab==="Audience"?<Subscribers library={library}/>:tab==="Templates"?<>
      {library.templates.length>0&&<><h3>Saved templates</h3><div className="em-grid">{library.templates.map(t=><TemplateTile key={t.id} design={t.item} onUse={()=>start(t.item)} onEdit={()=>template(t)}/>)}</div></>}
      <div className="em-between"><h3>From landing pages</h3><input type="search" placeholder="Find a landing page" aria-label="Find a landing page" value={pageQuery} onChange={e=>searchPages(e.target.value)}/></div>
      <p>Copy an existing page into an editable email. Published pages include a link back to the page. Your original page stays unchanged.</p>
      {!pages.length?<div className="db-box">Save a page in Landing Pages to reuse its content here.</div>:
        <div className="em-grid em-page-library">{pages.filter(page=>page.title.toLowerCase().includes(pageQuery.trim().toLowerCase())).map(page=>{
          const design=fromPage(page);
          return <article key={page.id} className="em-template db-box">
            <div className="em-between"><span className="em-status">{page.status}</span><Icon name="page"/></div>
            <h3>{page.title}</h3><p>{design.headline}</p>{design.videoUrl&&<span className="lf-tag">▶ Video included</span>}
            <div className="em-actions"><button className="crm-secondary" onClick={()=>template({id:0,item:{...blank(config,design),name:design.name}})}>Create template</button><button className="em-link" onClick={()=>start(design)}>Use in campaign</button></div>
          </article>;
        })}</div>}
      <h3>Starter templates</h3>
      <div className="em-grid">{templates.map(design=><TemplateTile key={design.name} design={design} onUse={()=>start(design)} onEdit={()=>template({id:0,item:{...blank(config,design),name:design.name+" copy"}})}/>)}</div>
    </>:<>
      <section className="db-box em-panel">
        <div className="em-between"><h3>Email campaigns</h3><div className="em-actions">
          <input placeholder="Search campaigns" type="search" aria-label="Search email campaigns" value={search} onChange={e=>setSearch(e.target.value)}/>
          <select aria-label="Filter campaigns by status" value={filter} onChange={e=>setFilter(e.target.value)}>{["All","Draft","Scheduled","Sending","Completed","Cancelled"].map(s=><option key={s}>{s}</option>)}</select>
          <button className="em-link" onClick={()=>{setError("");void load()}}>Refresh</button>
        </div></div>
        {campaigns.length?<div className="em-table"><table><thead><tr><th>Campaign</th><th>Status</th><th>Recipients</th><th>Delivered</th><th>Actions</th></tr></thead>
        <tbody>{campaigns.map(c=><tr key={c.id}>
          <td><strong>{c.item.name}</strong><small>{c.state==="Scheduled"?"Scheduled for "+formatDate(c.sendAt):"Updated "+formatDate(c.updated)}</small></td>
          <td><span className={"em-status em-"+c.state}>{c.state}</span></td>
          <td>{c.state==="Draft"?"—":c.recipients}</td><td>{c.state==="Draft"?"—":c.delivered}</td>
          <td><div className="em-actions">
            {c.state==="Draft"?<button className="em-link" onClick={()=>start(undefined,c)}>Edit draft</button>:<button className="em-link" onClick={()=>inspect(detail===c.id?undefined:c.id)}>{detail===c.id?"Hide details":"Details"}</button>}
            <button className="em-link" onClick={()=>start(undefined,c,true)}>Duplicate</button>
            {c.state==="Scheduled"&&<button className="em-link" onClick={()=>cancel(c.id)}>Cancel</button>}
          </div></td></tr>)}</tbody></table></div>:
          library.campaigns.length?<p>No campaigns match these filters.</p>:<div className="em-empty"><span className="db-icon db-i3"><Icon name="mail" size={25}/></span><h3>Create your first email campaign</h3>
            <p>Start with a template, choose your subscribers and preview the email before sending.</p>
            <button className="crm-secondary" onClick={()=>setTab("Templates")}>Browse templates</button></div>}
        {cancelId&&<div className="em-consent"><strong>Cancel delivery of “{library.campaigns.find(c=>c.id===cancelId)?.item.name}”?</strong>
          <div className="em-actions"><button className="crm-secondary" onClick={()=>cancel(undefined)}>Keep scheduled</button><button className="em-link" disabled={busy} onClick={()=>run("cancel",cancelId)}>Confirm cancellation</button></div></div>}
      </section>
      {viewed&&<div className="em-editor"><section className="db-box em-panel"><h3>{viewed.item.name}</h3>
        <p>{library.groups.find(g=>String(g.id)===viewed.item.groupId)?.name||"All groups"} · {viewed.item.stage||"All stages"} · {viewed.item.source||"All sources"} · {viewed.item.tag||"All tags"}</p>
        <dl className="em-summary">{(["recipients","accepted","delivered","opened","clicked","failed","skipped"] as const).map(k=><div key={k}><dt>{k}</dt><dd>{viewed[k]}</dd></div>)}</dl>
        {viewed.item.automate&&<>
          <h3>Link activity</h3>
          <dl className="em-summary">{([["calendly","Calendly"],["android","Android"],["apple","Apple"],["totalClicks","Total clicks"],["conversions","Customers"],["helpOpens","Follow-up opens"],["helpClicks","Follow-up clicks"]] as const).map(([key,title])=><div key={key}><dt>{title}</dt><dd>{viewed[key]||0}</dd></div>)}</dl>
          <p>Each destination counts unique recipients across both emails. Total clicks include repeat visits. A click does not confirm a booking or an installation.</p>
        </>}
        <p>Accepted means Resend received the request. Delivery, unique opens and clicks reflect the events reported by Resend. Skipped addresses were no longer eligible.</p></section>
        <EmailPreview item={viewed.item}/></div>}
      {!library.campaigns.length&&<><h3>Start with a template</h3><div className="em-grid">{presets.slice(0,3).map((design,i)=><TemplateTile key={i} design={design} onUse={()=>start(design)}/>)}</div></>}
    </>}
  </div>;
}
