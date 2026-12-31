"use client";

import {useEffect,useState} from "react";

type Reply = {
  id:string; lead:string; email:string; state:string; campaign:string; updated:string;
  incoming:string; response:string|null; reason:string; provider:string; model:string;
};
type Inbox={provider:string;rows:Reply[]};
async function assistant<T>(body:object,signal?:AbortSignal):Promise<T>{
  const res=await fetch("/api/lead-workflow",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal});
  const value=await res.json();
  if(!res.ok)throw Error(value.error||value.message||"Cannot load the reply queue.");
  return value;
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
    <section className="em-panel db-box">
      <div className="em-between"><h3>AI Email Assistant</h3><button className="crm-secondary" onClick={()=>reload(n=>n+1)}>Refresh</button></div>
      <p>Uses your company profile and the default model in AI Settings. Choose automatic replies, draft review or off in campaign setup.</p>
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
