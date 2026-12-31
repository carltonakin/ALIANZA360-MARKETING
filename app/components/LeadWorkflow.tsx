"use client";
import {useIdentityCheck} from "./IdentityCheck";
import {ImportProspects} from "./ProspectDirectory";
import {useEffect,useState, type FormEvent} from "react";
import {temperatures} from "../../lib/lead-workflow.mjs";
import {Icon} from "./CrmIcon";

type Row={id:number;name:string;firstName:string;lastName:string;company:string;displayCompany:string;facebook:string;x:string;email:string;phone:string;instagram:string;source:string;temperature:string;stage:string;score:number;intent:string;crmNotes:string;latest:string;lastEvent:string;
  duplicateFields:string[];memberships:string[];tags:string[];ownerName:string;dueAt:string;nextAction:string;notes:string;revision:number;pinned:number|null;reason:string;convertedAt:string;
  appointment:string;zone:string;bookingStatus:string;inactive:number;seenAt:string;created:string};
type Review={eventId:string;id:string;name:string;kind:string;detail:string;context:string;channel:string;email:string;happened:string};
type Data={tags:string[];custom:string[];rows:Row[];review:Review[];admin:boolean;total:number;owners:string[];sources:string[];waiting:number;notices:number;user:string};
type History={canReply:boolean;events:{eventId:string|null;senderEmail:string;senderCheckRequired:string|null;subject:string;replyState:string;replyMode:string;replyNote:string;reviewer:string;draft:string;kind:string;channel:string;detail:string;actor:string;beforeState:string;afterState:string;happened:string;campaign:string;isHelp:boolean;review:string}[];
  stats:{opens:number;clicks:number;firstOpen:string;lastOpen:string;readAt:string};queue:{state:string;updated:string;reason:string;campaign:string}[]};
type Props={view:string;refresh:unknown;onAdd:()=>void;onEdit:(id:string)=>void;onView:(id:string)=>void;navigate:(key:string)=>void;onChange:()=>void};
const label=(v:string)=>v?.toLowerCase().replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase())||"—";
const when=(v:string)=>v?new Date(v).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"}):"—";
function local(v:string){
  if(!v)return "";
  const date=new Date(v);
  return new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
async function request<T>(path:string,body?:object,signal?:AbortSignal):Promise<T>{
  const r=await fetch("/api/lead-workflow"+path,{cache:"no-store",signal,...(body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})});
  const d=await r.json().catch(()=>null);
  if(!d||!r.ok)throw Error(d?.error||d?.message||"Unable to load lead information.");
  return d;
}
const message=(e:unknown)=>e instanceof Error?e.message:"Please try again.";
function Person({row}:{row:Row}){
  return <span className="lf-person"><i>{row.name.trim().split(/\s+/).map(s=>s[0]).join("").slice(0,2).toUpperCase()||"?"}</i>
    <span><strong>{row.name}</strong><small>{row.email||row.phone||row.instagram||"Lead #"+row.id}</small></span></span>;
}
function ManualReply({event:e,row,ready,refresh}:{event:History["events"][number];row:Row;ready:boolean;refresh:()=>void}){
  const [open,show]=useState(false),[response,write]=useState(""),[busy,pending]=useState(false),[error,alert]=useState("");
  const pause=e.replyMode==="auto"&&!e.reviewer&&["Waiting","Ready"].includes(e.replyState);
  async function submit(action:"holdReply"|"manualReply"){
    if(busy)return;
    pending(true);alert("");
    try{
      await request("",{action,id:row.id,eventId:e.eventId,response:action==="manualReply"?response:undefined});
      show(action==="holdReply");
      if(action==="manualReply")write("");
    }catch(err){alert(message(err))}
    finally{pending(false);refresh()}
  }
  const state=e.replyState;
  const locked=state==="Sent"?"Reply sent"+(e.reviewer?" by "+e.reviewer:""):
    state==="Working"?"Processing reply…":
    state==="Queued"||(!pause&&state==="Ready")?"Reply queued":
    e.review==="Pending"&&e.senderCheckRequired!=="false"?"Verify the sender in Leads → Review before replying.":
    e.review==="Dismissed"?"Review dismissed":
    row.inactive||row.email?.trim().toLowerCase()!==e.senderEmail?.toLowerCase()?"Check the active lead’s primary email before replying.":
    e.replyMode==="manual"?e.replyNote||state:"";
  if(locked)return <small role="status">{locked}</small>;
  return <div className="lf-compose">
    {state==="Review"&&<small>Waiting for staff review</small>}
    {!open?<button type="button" className="crm-secondary" disabled={busy}
      onClick={()=>pause?submit("holdReply"):show(true)}>{pause?"Pause AI & reply manually":"Reply manually"}</button>:
      <>
        <label>Reply to {e.senderEmail}
          <textarea autoFocus rows={5} maxLength={3000} disabled={busy} value={response}
            placeholder="Write your reply and include your signature" onChange={ev=>write(ev.target.value)}/>
        </label>
        {e.draft&&!response&&<button type="button" className="em-link" onClick={()=>write(e.draft)}>Use suggested draft</button>}
        <small>{ready?"Only your text will be sent. Include any links you want to share.":"Complete email delivery setup on this server to send."}</small>
        <div className="em-actions">
          <button type="button" className="crm-primary" disabled={!ready||busy||!response.trim()} onClick={()=>submit("manualReply")}>Send reply</button>
          <button type="button" className="crm-secondary" disabled={busy} onClick={()=>show(false)}>Cancel</button>
        </div>
      </>}
    {error&&<div className="crm-alert" role="alert">{error}</div>}
  </div>;
}
function Timeline({row}:{row:Row}){
  const [history,set]=useState<History>(),[revision,reload]=useState(0);
  const refresh=()=>reload(n=>n+1);
  const processing=history?.events.some(e=>["Waiting","Working","Queued","Ready"].includes(e.replyState));
  const [error,alert]=useState("");
  useEffect(()=>{
    const ctrl=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try{
        const next=await request<History>("?id="+row.id,undefined,ctrl.signal);
        if(!ctrl.signal.aborted){set(next);alert("")}
      }catch(e){if(!ctrl.signal.aborted)alert(message(e))}
      if(!ctrl.signal.aborted)timer=setTimeout(poll,processing?5000:30000);
    };
    function poll(){if(!document.hidden)void load();else timer=setTimeout(poll,10000)}
    void load();
    return ()=>{ctrl.abort();clearTimeout(timer)};
  },[row.id,revision,processing]);
  if(!history)return <p role="status">{error||"Loading activity…"}</p>;
  const {stats,events,queue}=history;
  return <section className="db-box em-panel lf-history">
    <div className="em-between"><h3>Activity history</h3><button type="button" className="em-link" onClick={refresh}>Refresh</button></div>
    {error&&<div role="alert">{error}</div>}
    <div className="lf-email"><b>{stats.opens} opens · {stats.clicks} clicks</b><small>{stats.readAt?"Read confirmed · "+when(stats.readAt):"Read unknown"}</small>
      {!!stats.opens&&<small>First open · {when(stats.firstOpen)}<br/>Latest open · {when(stats.lastOpen)}</small>}</div>
    {queue.map((q,i)=><p key={i}><strong>Help email · {q.state}</strong><small>{q.campaign} · {when(q.updated)} {q.reason}</small></p>)}
    <div className="lf-trail">{events.map((e,i)=><article key={e.eventId?"mail-"+e.eventId:i}>
      <strong>{e.channel} · {label(e.kind)}{e.isHelp?" · Follow-up":""}</strong>
      <small>{when(e.happened)} {e.actor} {e.campaign}</small>
      {e.beforeState!==e.afterState&&<b>{label(e.beforeState)} → {label(e.afterState)}</b>}
      {e.eventId&&<small>{e.senderEmail} · {e.subject||"Your message"}</small>}
      <p>{e.detail}</p>{e.review&&<small>Review · {e.review}</small>}
      {e.eventId&&<ManualReply event={e} row={row} ready={history.canReply} refresh={refresh}/>}
    </article>)}<article><strong>First source · {row.source}</strong><small>{when(row.created)}</small></article></div>
  </section>
}
function TagPicker({data,row,changed}:{data:Data;row?:Row;changed:()=>void}){
  const [name,setName]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [added,update]=useState(row?.tags||[]);
  const [created,setCreated]=useState("");
  async function assign(tag:string,remove=false){
    if(!tag.trim()||busy)return;
    setBusy(true);setError("");
    try{
      const r=await request<{tags:string[]}>("",{action:remove?"removeTag":"createTag",name:tag,id:row?.id});
      update([...added.filter(t=>!data.custom.includes(t)&&t!==tag&&!r.tags.includes(t)),...r.tags]);
      setName("");setCreated(row?"":tag.trim());changed()
    }catch(e){setError(message(e))}finally{setBusy(false)}
  }
  return <div className="lf-tags"><div className="em-actions">
    {added.map(t=>data.custom.includes(t)?<button className="pg-tag" disabled={busy} key={t} title="Remove tag" onClick={()=>assign(t,true)}>{t} ×</button>:<span className="lf-tag" key={t}>{t}</span>)}
    {row&&<select aria-label="Assign existing tag" value="" disabled={busy} onChange={e=>assign(e.target.value)}><option value="">Add existing tag</option>
    {data.custom.filter(t=>!added.includes(t)).map(t=><option key={t}>{t}</option>)}</select>}
    <input value={name} maxLength={80} aria-label="New tag" onChange={e=>setName(e.target.value)} placeholder="New tag name"/>
    <button className="crm-secondary" disabled={busy||!name.trim()} onClick={()=>assign(name)}>{row?"Create & assign":"Create tag"}</button>
    {created&&<small role="status">Created {created}</small>}
    {error&&<small role="alert">{error}</small>}</div></div>
}
type Contact={id?:string;revision?:number;name:string;position:string;email:string;phone:string;mobile:string;address:string};
const blankContact:Contact={name:"",position:"",email:"",phone:"",mobile:"",address:""};
const contactInputs=[
  ["name","Contact name",255,"text"],["position","Position",160,"text"],
  ["phone","Phone",80,"tel"],["mobile","Mobile or alternate phone",80,"tel"],
  ["email","Contact email",254,"email"],
] as const;
function LeadContacts({leadId,changed}:{leadId:number;changed:()=>void}){
  const [contacts,setContacts]=useState<Contact[]>(),[draft,edit]=useState<Contact>();
  const {blocked,warning}=useIdentityCheck({email:draft?.email},leadId,true,draft?.id);
  const [error,setError]=useState(""),[busy,setBusy]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    request<{contacts:Contact[]}>("",{id:leadId,action:"contacts"},controller.signal)
      .then(data=>{if(!controller.signal.aborted){setContacts(data.contacts);setError("")}})
      .catch(e=>{if(!controller.signal.aborted)setError(message(e))});
    return ()=>controller.abort();
  },[leadId,attempt]);
  async function save(person:Contact,archive=false){
    if(busy||(!archive&&blocked)||archive&&!window.confirm("Archive "+person.name+" from this lead?"))return;
    setBusy(true);setError("");
    try{
      const data=await request<{contacts:Contact[]}>("",{...person,id:leadId,contactId:person.id,action:archive?"archiveContact":"saveContact"});
      setContacts(data.contacts);edit(undefined);changed();
    }catch(e){setError(message(e))}finally{setBusy(false)}
  }
  return <section className="db-box em-panel lf-contacts">
    <div className="em-between"><div><h3>Additional contacts {contacts&&<small>({contacts.length})</small>}</h3>
      <p>For reference only. Email campaigns and automated replies use the primary lead.</p></div>
      {!draft&&<button className="crm-secondary" disabled={!contacts||busy} onClick={()=>edit(blankContact)}>+ Add contact</button>}
    </div>
    {error&&<div role="alert" className="crm-alert">{error} <button type="button" onClick={()=>{edit(undefined);retry(n=>n+1)}}>Reload contacts</button></div>}
    {!contacts&&!error&&<small role="status">Loading contacts…</small>}
    {draft&&<form className="lf-contact-form" onSubmit={e=>{e.preventDefault();void save(draft)}}>
      <strong>{draft.id?"Edit contact":"New contact"}</strong>
      <div className="lf-profile">
        {contactInputs.map(([field,title,max,type])=><label key={field}>{title}
          <input name={field} type={type} required={field==="name"} maxLength={max} value={draft[field]}
            onChange={e=>edit({...draft,[field]:e.target.value})}/></label>)}
        <label>Address<textarea rows={2} maxLength={600} value={draft.address} onChange={e=>edit({...draft,address:e.target.value})}/></label>
      </div>
      {warning}
      <div className="em-actions"><button className="crm-primary" disabled={busy||blocked||!draft.name.trim()}>{busy?"Saving…":"Save contact"}</button>
        <button type="button" className="crm-secondary" disabled={busy} onClick={()=>{edit(undefined);setError("")}}>Cancel</button></div>
    </form>}
    {!!contacts?.length&&<div className="lf-people">{contacts.map(person=><article key={person.id}>
      <strong>{person.name}</strong>{person.position&&<small>{person.position}</small>}
      <dl>{[["Phone",person.phone],["Mobile / other",person.mobile],["Email",person.email],["Address",person.address]].map(([key,value])=>
        value?<div key={key}><dt>{key}</dt><dd>{value}</dd></div>:null)}</dl>
      <div className="em-actions"><button className="em-link" disabled={busy||!!draft} onClick={()=>edit(person)}>Edit</button>
        <button className="em-link" disabled={busy||!!draft} onClick={()=>void save(person,true)}>Archive</button></div>
    </article>)}</div>}
  </section>
}
function LeadEditor({row,data,save,pending,back,onEdit,onView,changed}:{changed:()=>void;row:Row;data:Data;save:(b:object)=>void;pending:boolean;back:()=>void;onView:Props["onView"];onEdit:Props["onEdit"]}){
  const [decision,choose]=useState("");
  const [activities,refreshHistory]=useState(0);
  const customer=row.stage==="Customer";
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const values=new FormData(e.currentTarget);
    const due=String(values.get("dueAt")||"");
    save({id:row.id,action:"edit",revision:row.revision,...Object.fromEntries(values),dueAt:due?new Date(due).toISOString():""});
  };
  return <>
    <div className="em-between"><button className="em-link" onClick={back}>← Back to results</button><div className="em-actions">
      <button className="crm-secondary" onClick={()=>onView("social:"+row.id)}>360° & replies</button>
      <button className="crm-secondary" onClick={()=>onEdit("social:"+row.id)}>Edit primary lead</button></div></div>
    <section className="db-box em-panel">
      <div className="em-between"><Person row={row}/><b className={"lf-tag lf-"+row.stage}>{row.stage}</b></div>
      <p>Lead #{row.id} · First source · {row.source} {row.memberships.length?" · "+row.memberships.join(", "):""}</p>
      <dl className="lf-profile">
        {[["First name",row.firstName],["Last name",row.lastName],["Company",row.displayCompany],
          ["Primary email",row.email],["Phone",row.phone],["Instagram",row.instagram],["Facebook",row.facebook],["X",row.x]].map(([key,value])=>
          <div key={key}><dt>{key}</dt><dd>{value||"—"}{key==="Company"&&!row.company&&value&&<small> • Suggested</small>}</dd></div>)}
      </dl>
      {!!row.duplicateFields?.length&&<div className="lead-duplicate" role="alert">Shared details found · {row.duplicateFields.join(", ")}. Open Edit primary lead to check the matching records.</div>}
      {row.inactive===1&&<strong>Inactive or opted out · Excluded from outreach</strong>}
      {row.reason&&<div className="em-success"><b>{row.reason}</b> · {when(row.convertedAt)}</div>}
      <TagPicker row={row} data={data} changed={changed}/>
      {row.bookingStatus&&<p><b>{row.bookingStatus}</b> {row.appointment&&when(row.appointment)+" (local time) · Invitee zone"} {row.zone}</p>}
      {row.tags.some(t=>/Android|Apple/.test(t))&&<p>App installation · Unconfirmed</p>}
    </section>
    <LeadContacts leadId={row.id} changed={()=>refreshHistory(n=>n+1)}/>
    <div className="em-editor"><form className="db-box em-panel" onSubmit={submit}>
      <h3>Next steps</h3>
      {!customer&&<label>Interest<select name="temperature" defaultValue={row.pinned===null?"AUTO":row.temperature}>
        <option value="AUTO">Automatic scoring</option>{temperatures.map(t=><option key={t} value={t}>{label(t)}</option>)}</select>
        <small>{label(row.temperature)} · {row.score||0} points. A manual selection stays in place until you restore automatic scoring.</small></label>}
      <label>Owner<select name="ownerName" defaultValue={row.ownerName||""}><option value="">Unassigned</option>
        {[...new Set([...data.owners,row.ownerName].filter(Boolean))].map(n=><option key={n}>{n}</option>)}</select></label>
      <label>Next action<input name="nextAction" maxLength={300} defaultValue={row.nextAction||""} placeholder="Send available times"/></label>
      <label>Due in local time<input type="datetime-local" name="dueAt" defaultValue={local(row.dueAt)}/></label>
      <label>Notes<textarea name="notes" maxLength={4000} rows={4} defaultValue={row.notes||""}/></label>
      <button className="crm-primary" disabled={pending}>Save changes</button>
      <details><summary>Last intent and AI response</summary><p>{label(row.intent)}</p><p>{row.crmNotes||"No AI response yet."}</p></details>
      {(!customer||data.admin&&row.reason)&&<div className="lf-decision">
       <label>{customer?"Correct a conversion":"Confirm customer manually"}<select value={decision} onChange={e=>choose(e.target.value)}>
        <option value="">Choose an action</option>
        {customer?<option>Undo conversion</option>:<><option>Interview accepted</option><option>App download agreed</option></>}
       </select></label>
       {decision&&<button type="button" className="crm-secondary" disabled={pending} onClick={()=>save({action:customer?"undo":"convert",id:row.id,revision:row.revision,reason:decision,detail:decision})}>Confirm · {decision}</button>}
      </div>}
    </form><Timeline key={activities} row={row}/></div>
  </>;
}
function Check({r,save,pending}:{r:Review;save:(b:object)=>void;pending:boolean}){
  const [target,set]=useState(r.id||"");
  const [reason,choose]=useState("");
  return <article className="db-box em-panel"><div className="em-between"><strong>{r.name||r.email||"Unmatched"} · {r.kind}</strong><small>{r.channel} · {when(r.happened)}</small></div>
    {r.context&&<p>Previous message · {r.context}</p>}<p>{r.detail}</p>
    <div className="em-actions">{!r.id&&<label>Match to lead number<input type="number" min="1" value={target} onChange={e=>set(e.target.value)}/></label>}
      <label>Decision<select value={reason} onChange={e=>choose(e.target.value)}><option value="">Choose a decision</option>
      {["Keep stage","Warm","Interview accepted","App download agreed","Calendly clicked","Android clicked","Apple clicked"].map(s=><option key={s}>{s}</option>)}</select></label>
      <button className="crm-primary" disabled={pending||!reason||!target} onClick={()=>save({action:"resolve",reviewId:r.eventId,id:target,reason,detail:reason+" · "+r.detail})}>Apply</button>
      <button className="em-link" disabled={pending} onClick={()=>save({action:"dismiss",reviewId:r.eventId})}>Dismiss</button>
    </div></article>;
}

export function LeadWorkflow(props:Props){
  const {view,onAdd,navigate,refresh,onChange}=props;
  const [data,set]=useState<Data>();
  const [tag,chooseTag]=useState(""),[stage,chooseStage]=useState(""),[upload,importing]=useState(false);
  const [search,find]=useState(""),[source,filter]=useState(""),[page,move]=useState(1);
  const [target,setTarget]=useState(()=>typeof window==="undefined"||view!=="Leads"?"":new URLSearchParams(location.search).get("lead")||"");
  const [review,showReview]=useState(()=>typeof window!=="undefined"&&view==="Leads"&&new URLSearchParams(location.search).get("review")==="1"),[list,showList]=useState(false);
  const [selected,select]=useState<Row>();
  const [error,alert]=useState(""),[notice,notify]=useState(""),[pending,busy]=useState(false),[revision,reload]=useState(0);
  const [drag,setDrag]=useState(0);
  const board=view==="Funnel",customers=view==="Customers";
  const activeId=selected?.id;
  useEffect(()=>{
    const controller=new AbortController();
    const load=()=>request<Data>("?"+new URLSearchParams(activeId?{view:"Leads",lead:String(activeId)}:{view,q:search,source,tag,stage,lead:target,page:String(page)}),undefined,controller.signal)
      .then(d=>{if(!controller.signal.aborted){if(activeId){
        if(d.rows[0])select(previous=>previous?.id===activeId?d.rows[0]:previous);
        else alert("This lead is no longer available.");
      }else{set(d);alert("");if(page>1&&!d.rows.length)move(1)}}})
      .catch(e=>{if(!controller.signal.aborted)alert(message(e))});
    const timer=setTimeout(load,180),poll=setInterval(()=>{if(!document.hidden)void load()},45000);
    return ()=>{controller.abort();clearTimeout(timer);clearInterval(poll)};
  },[page,revision,search,source,view,refresh,target,tag,stage,activeId]);
  const open=(r?:Row)=>{select(r);notify("");alert("");window.scrollTo(0,0)};
  async function save(body:object){
    if(pending)return;
    busy(true);alert("");notify("");
    try{await request("",body);open();notify("Lead workflow updated.");reload(n=>n+1);onChange()}
    catch(e){alert(message(e))}finally{busy(false)}
  }
  const feedback=<>{error&&<div role="alert" className="crm-alert">{error} <button onClick={()=>{open();reload(n=>n+1)}}>Refresh</button></div>}
    {notice&&<div role="status" className="em-success">{notice}</div>}</>;
  if(!data)return <div className="em lf">{feedback}{!error&&<section className="db-box em-panel">Loading lead records…</section>}</div>;
  if(upload)return <div className="em lf"><ImportProspects groups={[]} initialGroup="" leadTags={data.custom} onClose={()=>importing(false)} onSaved={r=>{
    importing(false);move(1);filter("");find("");chooseTag("");chooseStage("");setTarget("");notify(r.created+" new Cold leads · "+r.assigned+" existing matches · "+(r.issues.length+r.results.length-r.created-r.assigned)+" skipped or rejected");reload(n=>n+1);onChange()
  }}/></div>;
  if(selected)return <div className="em lf">{feedback}<LeadEditor changed={()=>reload(n=>n+1)} key={selected.id} row={selected} data={data} pending={pending} save={save} back={()=>open()} onEdit={props.onEdit} onView={props.onView}/></div>;
  return <div className="em lf">
    <div className="em-between"><div><h2>{review?"Review activity":board?"Qualified prospects":customers?"Customers":"All leads"}</h2>
      <p>{review?"Confirm uncertain replies and contact matches.":board?"Drag a card to update interest, or choose Edit.":customers?"Review commitments, link clicks and appointments.":"One record per person, across every source."}</p></div>
      <div className="em-actions"><button className="crm-secondary" onClick={()=>{showReview(!review);notify("")}}>{review?"Back to results":"Review · "+data.waiting}</button>
        {board&&<button className="crm-secondary" onClick={()=>showList(!list)}>{list?"Board":"List"}</button>}
        {!board&&!customers&&<button className="crm-secondary" onClick={()=>importing(true)}>Import Excel / CSV</button>}
        <button className="crm-primary" onClick={onAdd}>+ Add lead</button></div></div>
    {feedback}
    {data.notices>0&&!customers&&<button className="em-success" onClick={()=>navigate("Customers")}>{data.notices} customer updates assigned to you · View customers →</button>}
    {review?<>{!data.review.length&&<p>No pending decisions.</p>}{data.review.map(r=><Check key={r.eventId} r={r} save={save} pending={pending}/>)}</>:
    <>
      {!board&&!customers&&<details className="em-config"><summary>Manage tags · {data.custom.length} custom</summary><TagPicker data={data} changed={()=>reload(n=>n+1)}/></details>}
      <div className="em-between lf-filter">
        {target&&<button className="em-link" onClick={()=>{setTarget("");history.replaceState(null,"","/dashboard?view=Leads")}}>Clear lead #{target} ×</button>}
        <input type="search" aria-label="Search lead directory" placeholder="Search name, company, email or social" value={search} onChange={e=>{find(e.target.value);move(1)}}/>
        {!board&&!customers&&<select aria-label="Lead stage" value={stage} onChange={e=>{chooseStage(e.target.value);move(1)}}><option value="">All stages</option>{["Lead","Prospect","Customer"].map(s=><option key={s}>{s}</option>)}</select>}
        <select aria-label="First source" value={source} onChange={e=>{filter(e.target.value);move(1)}}><option value="">All sources</option>{data.sources.map(s=><option key={s}>{s}</option>)}</select>
        <select aria-label="Filter by tag" value={tag} onChange={e=>{chooseTag(e.target.value);move(1)}}><option value="">All tags</option>{data.tags.map(t=><option key={t}>{t}</option>)}</select>
        <span>{data.total.toLocaleString()} records</span><button className="em-link" onClick={()=>reload(n=>n+1)}>Refresh</button>
      </div>
      {board&&!list?<div className="lf-lanes">{temperatures.slice(1).map(t=>{
        const rows=data.rows.filter(r=>r.temperature===t);
        return <section key={t} className={"lf-lane lf-"+t} onDragOver={e=>{if(drag)e.preventDefault()}} onDrop={e=>{
          e.preventDefault();const r=data.rows.find(row=>row.id===drag);setDrag(0);
          if(r&&r.temperature!==t)void save({action:"edit",id:r.id,revision:r.revision,temperature:t});
        }}>
          <h3>{label(t)} <small>{rows.length}</small></h3>
          {rows.map(r=><article key={r.id} draggable={!pending} onDragStart={e=>{e.dataTransfer.setData("text/plain",String(r.id));setDrag(r.id)}} onDragEnd={()=>setDrag(0)}>
            <div className="em-between"><b aria-label="Drag to move">⠿</b><button className="em-link" onClick={()=>open(r)}>Edit</button></div>
            <Person row={r}/>{r.displayCompany!==r.name&&<small>{r.displayCompany}</small>}<small>{r.score} points · {r.source} · {r.ownerName||"Unassigned"}</small>
            <p>{r.latest||label(r.intent)}</p><div className="lf-due"><Icon name="calendar" size={16}/>{r.nextAction||"Set next action"}</div>
            {r.dueAt&&<small>{when(r.dueAt)}</small>}
          </article>)}
          {!rows.length&&<p>Drop a prospect here</p>}
        </section>
      })}</div>:<section className="db-box lf-table"><div className="em-table"><table>
        <thead><tr><th>Primary lead</th><th>Company</th><th>First source</th><th>Stage</th><th>{customers?"Conversion":"Interest"}</th><th>Latest activity</th><th>Owner</th></tr></thead>
        <tbody>{data.rows.map(r=><tr key={r.id} onClick={()=>open(r)}>
          <td><button onClick={()=>open(r)}><Person row={r}/></button>{!!r.duplicateFields?.length&&<small className="lf-conflict">Duplicate · {r.duplicateFields.join(", ")}</small>}<small>#{r.id} {r.memberships.join(" · ")}</small></td>
          <td className="lf-company">{r.displayCompany}</td>
          <td>{r.source}<small>{r.tags.filter(t=>!t.startsWith("Source · ")).join(" · ")}</small></td><td><span className={"lf-tag lf-"+r.stage}>{r.stage}</span>{!!r.inactive&&<small>Inactive</small>}</td>
          <td>{r.stage==="Customer"?<>{r.reason||"Customer"}<small>{r.bookingStatus}</small>{r.ownerName===data.user&&!r.seenAt&&r.reason&&<b>New update</b>}</>:<span className={"lf-tag lf-"+r.temperature}>{label(r.temperature)} · {r.score}</span>}</td>
          <td><div className="lf-summary">{r.latest||r.nextAction||r.intent||"New lead"}</div><small>{when(r.lastEvent||r.created)}</small></td>
          <td>{r.ownerName||"Unassigned"}</td>
        </tr>)}</tbody></table></div>
        {!data.rows.length&&<p>No matching contacts.</p>}
      </section>}
      {!board&&data.total>50&&<div className="em-between"><button className="crm-secondary" disabled={page===1} onClick={()=>move(page-1)}>Previous</button>
        Page {page} of {Math.ceil(data.total/50)}<button className="crm-secondary" disabled={page*50>=data.total} onClick={()=>move(page+1)}>Next</button></div>}
      {!board&&!customers&&<button className="lf-guide" onClick={()=>navigate("Funnel")}>Warm, Hot and Very Hot prospects appear in Sales Pipeline. <strong>Open pipeline →</strong></button>}
    </>}
  </div>;
}
