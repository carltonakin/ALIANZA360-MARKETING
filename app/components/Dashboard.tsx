"use client";
import { useEffect, useState } from "react";
import { Icon, type CrmSymbol } from "./CrmIcon";

type Summary = {
  days:number;today:string;current:number[];previous:number[];stages:Record<string,number>;
  openValue:number;openCount:number;active:number;scheduled:number;waiting:number;page:number;
  messages:{id:number;name:string;source:string;received:string;kind:string;message:string;interactionId:number}[];
};
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const colors=["#804eea","#42a9ee","#fa7867","#f1b240","#23b79e","#9da4bc"];
const format=(value:number)=>value.toLocaleString("en-US");
function dateLabel(data:Summary,index:number) {
  const date=new Date(data.today+"T00:00:00Z");
  date.setUTCDate(date.getUTCDate()+index-data.days+1);
  return date.toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
}
function elapsed(iso:string){
  const minutes=Math.max(0, Math.floor((Date.now()-Date.parse(iso))/60000));
  return minutes<1?"Just now":minutes<60?minutes+" min":minutes<1440?Math.floor(minutes/60)+" hr":Math.floor(minutes/1440)+" d";
}
function Volume({data}:{data:Summary}){
  const [point,select]=useState<number|null>(null);
  const max=Math.max(4,Math.ceil(Math.max(...data.current,...data.previous)/4)*4);
  const x=(i:number)=>i*600/(data.days-1);
  const y=(n:number)=>176-n*168/max;
  const path=(values:number[])=>values.map((n,i)=>(i?"L":"M")+x(i)+" "+y(n)).join(" ");
  const cursor=point===null?null:Math.min(data.days-1,Math.max(0,point));
  return <article className="db-box db-volume">
    <div className="db-heading"><h3>Daily lead volume</h3><div className="db-legend"><span>This period</span><span>Previous period</span></div></div>
    <div className="db-plot" role="slider" aria-label="Daily leads by date. Use arrow keys to explore." aria-valuemin={1} aria-valuemax={data.days} aria-valuenow={(cursor??(data.days-1))+1}
      aria-valuetext={dateLabel(data,cursor??(data.days-1))+", "+data.current[cursor??(data.days-1)]+" leads"} tabIndex={0}
      onFocus={()=>select(data.days-1)} onBlur={()=>select(null)} onPointerLeave={()=>select(null)}
      onKeyDown={e=>{if(["ArrowRight","ArrowLeft"].includes(e.key)){e.preventDefault();select(Math.max(0,Math.min(data.days-1,(cursor??data.days-1)+(e.key==="ArrowLeft"?-1:1))))}}}
      onPointerMove={e=>{const rect=e.currentTarget.getBoundingClientRect();select(Math.round((e.clientX-rect.left)/rect.width*(data.days-1)))}}>
      <svg viewBox="0 0 600 180" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="crm-area" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#8752ed" stopOpacity=".23"/><stop offset="100%" stopColor="#8752ed" stopOpacity=".01"/></linearGradient></defs>
        {[0,1,2,3,4].map(i=><path key={i} d={"M0 "+y(i*max/4)+"h600"} stroke="#d9dbea" strokeDasharray={i?"3 4":"0"}/>)}
        <path d={path(data.current)+" L600 176H0Z"} fill="url(#crm-area)"/>
        <path d={path(data.previous)} stroke="#9ca4bc" strokeDasharray="5 5" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
        <path d={path(data.current)} stroke="#7042df" strokeLinejoin="round" fill="none" strokeWidth="3" vectorEffect="non-scaling-stroke"/>
        {cursor!==null&&<path stroke="#8554ed" strokeDasharray="4 4" d={"M"+x(cursor)+" 8v168"}/>}
      </svg>
      {[0,1,2,3,4].map(i=><span className="db-y" key={i} style={{top:y(i*max/4)/1.8+"%"}}>{format(i*max/4)}</span>)}
      {[0,1,2,3,4].map(i=>{const idx=Math.round(i*(data.days-1)/4);return <span className="db-x" key={i} style={{left:x(idx)/6+"%"}}>{dateLabel(data,idx)}</span>})}
      {cursor!==null&&<div className="db-tip" style={{left:x(cursor)/6+"%",transform:cursor>=data.days/2?"translateX(-100%)":"none"}}>{dateLabel(data,cursor)} · {data.current[cursor]} leads<br/>Prior period · {data.previous[cursor]}</div>}
    </div>
  </article>;
}
export function Dashboard({user,add,open,refresh,focus,onWaiting}:{
  user?:string;add:()=>void;open:(id:string,reply:boolean)=>void;refresh:unknown;focus:number;onWaiting:(n:number)=>void;
}){
  const [days,period]=useState(28);
  const [page,setPage]=useState(1);
  const [all,expand]=useState(false);
  const [data,setData]=useState<Summary>();
  const [error,setError]=useState("");
  const [retry,reload]=useState(0);
  const [hour,setHour]=useState<number>();
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try {
        const r=await fetch("/api/dashboard?days="+days+"&page="+page,{cache:"no-store",signal:controller.signal});
        if(!r.ok)throw new Error();
        const d:Summary=await r.json();
        if(!controller.signal.aborted){setData(d);onWaiting(d.waiting);setError("");setHour(new Date().getHours());if(page>1&&!d.messages.length)setPage(1)}
      } catch {if(!controller.signal.aborted)setError("Dashboard data is unavailable. Check the CRM connection and try again.")}
    }
    void load();
    const timer=setInterval(()=>{if(!document.hidden)void load()},60000);
    return ()=>{controller.abort();clearInterval(timer)};
  },[days,refresh,retry,page,onWaiting]);
  const ready=Boolean(data);
  useEffect(()=>{
    if(focus && ready)document.getElementById("priority-follow-ups")?.scrollIntoView({behavior:"smooth",block:"start"});
  },[focus,ready]);
  const d=data?.days===days&&data.page===page?data:undefined;
  const count=d?sum(d.current):0, previous=d?sum(d.previous):0;
  const delta=previous?Math.round((count/previous-1)*100):0;
  const greeting=hour===undefined?"Welcome":hour<12?"Good morning":hour<18?"Good afternoon":"Good evening";
  const stats:[CrmSymbol,string,string,React.ReactNode][] = d ? [
    ["people","New leads",format(count),previous?<><b className={delta>=0?"db-up":"db-down"}>{delta>0?"+":""}{delta}%</b> vs prior period</>:"No prior leads"],
    ["pipeline","Open pipeline","$"+format(Math.round(d.openValue)),format(d.openCount)+" open leads now"],
    ["target","Lead conversion",count?(100*d.stages.Customer/count).toFixed(1)+"%":"—",format(d.stages.Customer)+" customers from this group"],
    ["campaign","Active social campaigns",format(d.active),format(d.scheduled)+" with scheduled posts"],
  ] : [];
  return <div className="db">
    <section className="db-intro"><div><h2>{greeting}{user?", "+user:""}</h2>
      <button onClick={()=>document.getElementById("priority-follow-ups")?.scrollIntoView({behavior:"smooth"})}>{d?d.waiting===0?"You’re all caught up on social messages.":format(d.waiting)+(d.waiting===1?" conversation is":" conversations are")+" waiting for a reply.":error?"Check your connection to refresh this view.":"Checking for messages…"}</button>
    </div><div className="db-actions">
      <label className="db-period"><Icon name="calendar" size={18}/>{d?dateLabel(d,0)+" – "+dateLabel(d,days-1):"Last "+days+" days"} · UTC<Icon name="down" size={16}/>
        <select aria-label="Lead reporting period in UTC" value={days} onChange={e=>period(Number(e.target.value))}>{[7,14,28,90].map(n=><option key={n} value={n}>Last {n} days</option>)}</select>
      </label><button className="crm-primary" onClick={add}><Icon name="plus" size={19}/>Add lead</button></div>
    </section>
    {error&&<div role="alert" className="crm-alert">{error} {d&&"Showing the last successful update."} <button onClick={()=>reload(retry+1)}>Retry</button></div>}
    {!d&&!error&&<div className="db-box db-loading" role="status">Loading dashboard…</div>}
    {d&&<>
      <section className="db-metrics">{stats.map(([icon,name,value,info],i)=><article key={name} className="db-box"><span className={"db-icon db-i"+i}><Icon name={icon} size={25}/></span><div><h3>{name}</h3><strong>{value}</strong><p>{info}</p></div></article>)}</section>
      <section className="db-charts"><Volume data={d}/>
        <article className="db-box db-stages"><div className="db-heading"><h3>Leads by stage</h3><span>{format(count)} total</span></div>
          {Object.entries(d.stages).map(([stage,n],i)=><div key={stage} className="db-stage"><span>{stage}</span><i><b style={{width:n*100/Math.max(1,...Object.values(d.stages))+"%",background:colors[i]}}/></i><strong>{format(n)}</strong></div>)}
        </article>
      </section>
      <section className="db-box db-follow" id="priority-follow-ups"><div className="db-heading"><h3>Priority follow-ups</h3>
        {d.waiting>3 && <button onClick={()=>{expand(!all);setPage(1)}}>{all?"Show less":"View all "+format(d.waiting)}</button>}</div>
        {d.waiting ? <><div className="db-row db-labels"><span>Lead</span><span>Source</span><span>Last message</span><span>Waiting</span><span>Action</span></div>
          {d.messages.slice(0,all?10:3).map((m,i)=>{
            const reply=m.source.toLowerCase()==="instagram"&&["DM","COMMENT","DIRECT_MESSAGE","STORY_REPLY"].includes(m.kind.toUpperCase());
            return <div className="db-row" key={m.interactionId}>
              <strong><i className={"db-i"+i%4}>{m.name.trim().split(/\s+/).map(n=>n[0]).join("").slice(0,2).toUpperCase()}</i>{m.name}</strong>
              <span className="db-source">{m.source}</span><span title={m.message}>{m.message||m.kind}</span>
              <span title={new Date(m.received).toLocaleString()}>{elapsed(m.received)}</span>
              <button className="crm-secondary" onClick={()=>open("social:"+m.id,reply)}>{reply&&<Icon name="reply" size={16}/>}{reply?"Reply":"View lead"}</button>
            </div>})}
          {all&&d.waiting>10&&<div className="db-pager"><button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button> Page {page} of {Math.ceil(d.waiting/10)} <button disabled={page*10>=d.waiting} onClick={()=>setPage(page+1)}>Next</button></div>}</>:
          <p className="db-empty">No unanswered social messages. New conversations will appear here.</p>}
      </section>
    </>}
  </div>;
}
