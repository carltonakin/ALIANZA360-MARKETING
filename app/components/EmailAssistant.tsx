"use client";

import {useEffect,useState} from "react";

type Reply = {
  id:string; lead:string; email:string; state:string; campaign:string; updated:string;
  incoming:string; response:string|null; reason:string; provider:string; model:string;
};
type Receiving={admin:boolean;address:string;usesDefault:boolean;total:number;latest:string|null;
  recent:{id:string;lead:string|null;email:string;subject:string;happened:string;kind:string;state:string|null}[]};
type Check={openTracking:boolean|null;clickTracking:boolean|null;receiving:string;clicked:string;opened:string;readable:boolean;checked:number;matching:number;recorded:number;webhook:"enabled"|"missing"|"missingURL"|"unknown";endpoint:string;reply:string;signingSecret:boolean};
type Inbox={provider:string;rows:Reply[];receiving:Receiving};
async function assistant<T>(body:object,signal?:AbortSignal):Promise<T>{
  const res=await fetch("/api/lead-workflow",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal});
  const value=await res.json();
  if(!res.ok)throw Error(value.error||value.message||"Cannot load the reply queue.");
  return value;
}

function ReceivingStatus({info}:{info:Receiving}){
  const [check,set]=useState<Check>(),[error,alert]=useState(""),[busy,pending]=useState(false);
  async function inspect(){
    pending(true);alert("");set(undefined);
    try{set(await assistant<Check>({action:"checkReceiving"}))}
    catch(e){alert(e instanceof Error?e.message:"Unable to check receiving.")}
    finally{pending(false)}
  }
  return <section className="db-box em-panel">
    <div className="em-between"><h3>Incoming email</h3>
      {info.admin&&<button className="crm-secondary" disabled={busy} onClick={inspect}>{busy?"Checking…":"Check receiving & tracking"}</button>}</div>
    <p>Default reply address · <strong>{info.address||"Missing"}</strong>{info.usesDefault&&" (using the sender address)"}</p>
    <p>{info.latest?info.total+" received · Latest on "+new Date(info.latest).toLocaleString():"No incoming emails recorded yet. Reply from a test mailbox to verify receiving."}</p>
    {error&&<div role="alert" className="crm-alert">{error}</div>}
    {check&&<div className="lf-email" role="status">
      <strong>{check.readable?"Resend inbox accessible":"Could not read the Resend inbox. Check the API key and receiving permissions."}</strong>
      <p>{{enabled:"The CRM webhook subscribes to email.received.",missing:"No enabled email.received subscription found at this endpoint.",
        unknown:"Webhook status unavailable. Check the endpoint in Resend.",missingURL:"Set MARKETING_PUBLIC_URL to the public HTTPS origin."}[check.webhook]}</p>
      {check.endpoint&&<small>{check.endpoint}</small>}
      <p>Receiving domain · {check.receiving}</p>
      <p>Open tracking · {check.openTracking===null?"unknown":check.openTracking?"on":"off"} · Webhook {check.opened}</p>
      <p>Click tracking · {check.clickTracking===null?"unknown":check.clickTracking?"on":"off"} · Webhook {check.clicked}</p>
      {!check.signingSecret&&<p>Set RESEND_WEBHOOK_SECRET to this webhook’s signing secret.</p>}
      {check.readable&&<p>Of the {check.checked} most recent Resend messages checked, {check.matching} were addressed to {check.reply}. The CRM recorded {check.recorded} of those messages.</p>}
      {check.matching>check.recorded&&<p>Review webhook attempts in Resend for missing messages. Automatic replies and empty messages are ignored.</p>}
    </div>}
    {info.recent.length>0&&<details><summary>Recent messages · Open a lead to reply manually</summary>
      {info.recent.map(r=><p key={r.id}>{r.lead?<a href={"/dashboard?view=Leads&lead="+r.lead}>{r.email}</a>:r.email}
        {" · "}{r.subject||r.kind} <small>{new Date(r.happened).toLocaleString()} · {r.state||r.kind}</small></p>)}
    </details>}
  </section>;
}

function Conversation({row,ready,refresh}:{row:Reply;ready:boolean;refresh:()=>void}){
  const [reply,write]=useState(row.response||"");
  const [error,show]=useState(""),[busy,pending]=useState(false);
  const review=["Review","Failed"].includes(row.state);
  async function update(action:string){
    pending(true);show("");
    try{
      await assistant({action,id:row.id,updated:row.updated,response:reply});
      refresh();
    }catch(e){show(e instanceof Error?e.message:"Unable to save this reply.");pending(false)}
  }
  return <article className="db-box em-panel lf-reply">
    <div className="em-between"><strong>{row.email}</strong><span className="lf-tag">{row.state}</span></div>
    <small>{row.campaign} · {new Date(row.updated).toLocaleString()} · <a href={"/dashboard?view=Leads&lead="+row.lead}>Lead #{row.lead}</a></small>
    <blockquote>{row.incoming}</blockquote>
    {row.reason&&<p>{row.reason}</p>}
    {review?<><label>Reply for {row.email}<textarea rows={5} maxLength={3000} value={reply} onChange={e=>write(e.target.value)} placeholder="Write a reply or edit the suggested wording"/></label>
      <p>Check the recipient and wording. Your campaign signature and enabled links are included automatically.</p>
      <div className="em-actions"><button className="crm-secondary" disabled={busy} onClick={()=>update("dismissReply")}>Dismiss</button>
      <button className="crm-primary" disabled={!ready||busy||!reply.trim()} onClick={()=>update("approveReply")}>Approve & send</button></div></>:
      row.response&&<p className="lf-answer">{row.response}</p>}
    {row.provider&&<small>{row.provider} · {row.model}</small>}
    {error&&<div className="crm-alert" role="alert">{error}</div>}
  </article>;
}

export function EmailAssistant({ready}:{ready:boolean}){
  const [inbox,set]=useState<Inbox>(),[error,alert]=useState(""),[revision,reload]=useState(0);
  const [view,filter]=useState("All activity");
  useEffect(()=>{
    const ctrl=new AbortController();
    const load=()=>assistant<Inbox>({action:"assistantInbox"},ctrl.signal)
      .then(r=>{if(!ctrl.signal.aborted){set(r);alert("")}})
      .catch(e=>{if(!ctrl.signal.aborted)alert(e.message)});
    void load();
    const timer=setInterval(()=>{if(!document.hidden)void load()},30000);
    return ()=>{ctrl.abort();clearInterval(timer)};
  },[revision]);
  const rows=inbox?.rows||[],review=rows.filter(r=>["Review","Failed"].includes(r.state));
  const visible=view==="Needs review"?review:view==="Sent"?rows.filter(r=>r.state==="Sent"):rows;
  return <div className="lf-assistant">
    {inbox?.receiving&&<ReceivingStatus info={inbox.receiving}/>}
    <section className="em-panel db-box">
      <div className="em-between"><h3>AI Email Assistant</h3><button className="crm-secondary" onClick={()=>reload(n=>n+1)}>Refresh</button></div>
      <p>Uses your company profile and the default model in AI Settings. Choose automatic replies, draft review or manual replies in campaign setup.</p>
      <div className="em-actions"><span className="lf-tag">{inbox?.provider||"Checking AI Settings…"}</span>
        <span className="lf-tag">{ready?"Delivery configured":"Delivery setup needed"}</span><strong>{review.length} need review</strong></div>
      <p>Showing up to 100 recent conversations, with staff reviews first. Open a lead for the full activity history.</p>
      <div className="em-tabs">{["All activity","Needs review","Sent"].map(v=><button key={v} aria-pressed={v===view} onClick={()=>filter(v)}>{v}</button>)}</div>
    </section>
    {error&&<div className="crm-alert" role="alert">{error}</div>}
    {inbox&&!visible.length&&<p className="db-box em-panel">No conversations in this view.</p>}
    {visible.map(row=><Conversation key={row.id+row.updated} row={row} ready={ready} refresh={()=>reload(n=>n+1)}/>)}
  </div>;
}
