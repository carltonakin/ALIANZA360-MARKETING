"use client";
import { useEffect, useRef, useState } from "react";
import { fields, groupNames, mapRows, suggestMapping } from "../../lib/prospect-import.mjs";
import type { readProspectFile } from "../../lib/prospect-workbook.mjs";
import { Icon } from "./CrmIcon";

type Sheet = ReturnType<typeof readProspectFile>;
type Group = {id:number;name:string;members:number};
type Prospect = {id:number;companyName:string;contactName:string;email:string;phone:string;website:string;location:string;instagram:string;source:string;fitScore:number;status:string;linkedLeadId:string|null;convertedLeadId:string|null;groups:Group[];metadata?:{discoveries?:{source:string;sourceUrl:string}[]}};
type Directory = {tags?:string[];prospects:Prospect[];groups:Group[];total:number};
type Review = {
  results:{line:number;outcome:string;companyName:string;contactName:string;email:string;groups:string[];fitScore:number;optedOut:boolean}[];
  issues:{line:number;reason:string}[];created:number;assigned:number;available:number;
};
type Settings={id:number;acquisitionName:string;minimumProspectFitScore:number;dailyProspectLimit:number;status:string};
type Props={config:Settings|null;busy:boolean;onContact:(id:number)=>void;onConvert:(id:number)=>void;onDiscover:()=>void;onRefresh:()=>Promise<void>;sources:Record<string,string>};
function issue(error:unknown){return error instanceof Error?error.message:"Unable to update prospects."}
async function request<T>(path:string,body?:object,signal?:AbortSignal):Promise<T>{
  const json=body?JSON.stringify(body):undefined;
  if(json&&new TextEncoder().encode(json).length>980000)throw new Error("Mapped data exceeds 980 KB. Ignore unused columns or split this file into smaller batches.");
  const response=await fetch(path==="leads"?"/api/lead-workflow":"/api/acquisition/prospects/"+path,{
    cache:"no-store",signal,...(body?{method:"POST",headers:{"content-type":"application/json"},body:json}:{})
  });
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result)throw new Error(result?.error||result?.message||"Unable to load prospect groups.");
  return result;
}
export function ImportProspects({config,groups,onClose,onSaved,initialGroup,leadTags}:{
  config?:Settings;groups:Group[];onClose:()=>void;onSaved:(result:Review)=>void;initialGroup:string;leadTags?:string[]
}){
  const direct=!config;
  const [tagList,setTags]=useState<string[]>([]);
  const [newTags,setNewTags]=useState("");
  const [file,setFile]=useState<File>();
  const [sheet,setSheet]=useState<Sheet>();
  const [mapping,setMapping]=useState<string[]>([]);
  const [existing,select]=useState(initialGroup);
  const [newGroups,setNew]=useState("");
  const [review,show]=useState<Review>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const panel=useRef<HTMLElement>(null);
  const addCount=review?.results.filter(r=>r.outcome==="New").length||0;
  const matched=review?.results.filter(r=>r.outcome==="Existing").length||0;
  const skipped=review?review.results.length+review.issues.length-addCount-matched:0;
  async function choose(input:File,tab?:string){
    setError("");setBusy(true);show(undefined);setSheet(undefined);setFile(input);
    try{
      if(input.size>5242880)throw new Error("Choose a file up to 5 MB.");
      const {readProspectFile}=await import("../../lib/prospect-workbook.mjs");
      const selected=readProspectFile(await input.arrayBuffer(),input.name,tab);
      setSheet(selected);setMapping(suggestMapping(selected.headers).map((k:string)=>direct&&k==="groups"?"tags":k));
      setError(selected.warning);
    }catch(e){setError("Could not open the file. "+issue(e))}
    finally{setBusy(false)}
  }
  async function processFile(apply:boolean){
    if(!sheet||busy)return;
    setError("");setBusy(true);
    try{
      const chosen=mapping.filter(Boolean);
      if(!chosen.some(key=>["companyName","contactName","firstName","lastName","email",...(direct?["phone","instagram","facebook","x"]:[])].includes(key)))throw new Error(direct?"Map an email, phone or social handle column.":"Map at least a name, company or email column.");
      if(new Set(chosen).size!==chosen.length)throw new Error("Map each field once. Set any duplicate columns to Ignore.");
      const result=await request<Review>(direct?"leads":"file",{action:direct?(apply?"importLeads":"reviewLeads"):(apply?"import":"review"),configurationId:config?.id,
        tags:groupNames([...tagList,newTags]),
        rows:mapRows(sheet.rows,mapping),groups:groupNames([existing,newGroups])});
      if(apply)onSaved(result);else {show(result);panel.current?.scrollIntoView({block:"start"})}
    }catch(e){setError(issue(e))}
    finally{setBusy(false)}
  }
  return <section className="db-box em-panel pg-import" ref={panel}>
    <div className="em-between"><div><h3>{review?"Review import":direct?"Import leads":"Import prospects"}</h3>
      <p>{config?.acquisitionName||"Leads"} · {review?"Step 2 of 2":"Step 1 of 2"}</p></div>
      <button disabled={busy} className="crm-secondary" onClick={onClose}>Cancel</button>
    </div>
    {!review?<><div className="pg-upload"><Icon name="page" size={30}/>
      <div><label>Choose Excel or CSV<input type="file" accept=".xlsx,.xls,.csv" disabled={busy} onChange={e=>{const f=e.currentTarget.files?.[0];if(f)void choose(f)}}/></label>
      <p>First row contains column names. Up to 1,000 records, 100 columns and 5 MB.</p></div>
      <a className="em-link" download="prospect-import.csv" href={"data:text/csv;charset=utf-8,"+encodeURIComponent("\uFEFFCompany,First name,Last name,Email,Phone,Website,Industry,Location,"+(direct?"Tags":"Groups,Tags")+",Opted out\r\n")}>Download CSV template</a>
    </div>
    {file&&sheet&&sheet.names.length>1&&<label>Worksheet<select disabled={busy} value={sheet.name} onChange={e=>void choose(file,e.target.value)}>{sheet.names.map(n=><option key={n}>{n}</option>)}</select></label>}
    {sheet&&sheet.rows.length>0&&<>
      <div className="em-between"><h3>Match columns</h3><span>{sheet.rows.length.toLocaleString()} rows</span></div>
      <div className="em-table pg-map"><table><thead><tr><th>File column</th><th>First value</th><th>CRM field</th></tr></thead><tbody>
        {sheet.headers.map((header:string,i:number)=><tr key={i}><td>{header||"Column "+(i+1)}</td><td>{sheet.rows[0]?.values[i]||"—"}</td>
          <td><select aria-label={"Map "+(header||"column "+(i+1))} disabled={busy} value={mapping[i]||""} onChange={e=>setMapping(mapping.map((field,index)=>index===i?e.target.value:field))}>
            <option value="">Ignore</option>{fields.filter(([key])=>!direct||key!=="groups").map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></td></tr>)}
      </tbody></table></div>
      <h3>Tag imported leads</h3>
      <div className="em-fields"><label>Existing tags<select value="" onChange={e=>{if(e.target.value)setTags([...tagList,e.target.value])}}>
        <option value="">Choose tags</option>{leadTags?.filter(t=>!tagList.includes(t)).map(t=><option key={t}>{t}</option>)}</select></label>
        <label>New tags<input value={newTags} onChange={e=>setNewTags(e.target.value)} placeholder="Open house, Referrals"/></label></div>
      <div className="em-actions">{tagList.map(t=><button key={t} className="pg-tag" onClick={()=>setTags(tagList.filter(n=>n!==t))}>{t} ×</button>)}</div>
      <p>Apply these tags to every accepted row. Map a Tags column for individual labels. New leads start Cold with 0 points. Duplicate emails and social handles are rejected.</p>
      {config&&<><h3>Assign groups</h3>
      <div className="em-fields"><label>Existing group<select disabled={busy} value={existing} onChange={e=>select(e.target.value)}><option value="">None</option>{groups.map(g=><option key={g.id}>{g.name}</option>)}</select></label>
        <label>Additional or new groups<input value={newGroups} disabled={busy} onChange={e=>setNew(e.target.value)} placeholder="Partners, Webinar attendees"/></label></div>
      <p>These groups apply to every accepted row. Map a Groups column to set individual memberships. Separate multiple groups with a comma, semicolon or vertical bar.</p>
      <p>Importing does not send messages or subscribe contacts. Mapped refusals and opt-outs are honored. The selected rules allow {config.dailyProspectLimit} new prospects per day and require a fit score of at least {config.minimumProspectFitScore}.</p></>}
      {direct&&<p>Imports never subscribe contacts or send email. Opt-outs are respected.</p>}
      <button className="crm-primary" disabled={busy} onClick={()=>processFile(false)}>{direct?"Review leads":"Review prospects"}</button>
    </>}</>:<>
      <div className="pg-summary"><div><strong>{addCount}</strong> {direct?"New leads":"New prospects"}</div><div><strong>{matched}</strong> Existing matches</div><div><strong>{skipped}</strong> Skipped or rejected</div></div>
      <p>{file?.name} · {direct?"New leads get the Excel / CSV source tag.":review.available+" open slots for this import."} Duplicate emails and social handles are rejected, including repeats in this file. Rejected rows add no groups or tags. The CRM checks again on save.</p>
      {review.issues.length>0&&<details className="em-config" open><summary>Review {review.issues.length} file issues</summary>
        <div className="pg-issues">{review.issues.map((r,i)=><p key={i}>Row {r.line} · {r.reason}</p>)}</div></details>}
      <div className="em-table pg-map"><table><thead><tr><th>Row</th><th>{direct?"Lead":"Prospect"}</th><th>Email</th><th>{direct?"Tags":"Groups and tags"}</th><th>{direct?"Interest":"Fit"}</th><th>Result</th></tr></thead><tbody>
        {review.results.map(row=><tr key={row.line}><td>{row.line}</td><td>{row.companyName}<small>{row.contactName}</small></td><td>{row.email||"—"}</td><td>{row.groups.join(", ")||"—"}</td><td>{direct?(row.outcome==="New"?"Cold · 0":"Unchanged"):row.fitScore}</td><td>{row.outcome}{row.optedOut&&<small>Do not contact</small>}</td></tr>)}
      </tbody></table></div>
      <div className="em-between"><button className="crm-secondary" disabled={busy} onClick={()=>{show(undefined);setError("")}}>Back to mapping</button>
        <button className="crm-primary" disabled={busy||!(addCount+matched)} onClick={()=>processFile(true)}>Confirm import ({addCount+matched})</button></div>
    </>}
    {busy&&<p role="status">Processing file…</p>}
    {error&&<div className="crm-alert" role="alert">{error}</div>}
  </section>;
}

export function ProspectDirectory({config,busy,onContact,onConvert,onDiscover,onRefresh,sources}:Props){
  const [search,find]=useState("");
  const [group,filter]=useState("");
  const [page,setPage]=useState(1);
  const [selected,select]=useState<number[]>([]);
  const [data,update]=useState<Directory>({total:0,groups:[],prospects:[]});
  const [name,setName]=useState("");
  const [revision,reload]=useState(0);
  const [loading,setLoading]=useState(false);
  const [saving,save]=useState(false);
  const [upload,open]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const selectedGroup=data.groups.find(g=>String(g.id)===group);
  const configId=config?.id;
  const pending=loading||busy||saving;
  useEffect(()=>{
    if(!configId||busy)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      setLoading(true);setError("");
      const params=new URLSearchParams({configurationId:String(configId),q:search,group,page:String(page)});
      request<Directory>("groups?"+params,undefined,controller.signal).then(result=>{
        if(controller.signal.aborted)return;
        update(result);
        if(!result.prospects.length&&page>1)setPage(1);
      }).catch(e=>{if(!controller.signal.aborted)setError(issue(e))}).finally(()=>{if(!controller.signal.aborted)setLoading(false)});
    },180);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[configId,busy,revision,page,group,search]);
  if(!config)return <div className="em db-box"><h3>Set up prospecting first</h3>
    <p>Under Outreach Setup, create a configuration in Prospecting Rules. It can stay in draft while you import and organize prospects.</p>
    <a className="em-link" href="/dashboard?view=Prospecting%20Rules">Open Prospecting Rules</a></div>;
  function changeFilter(value:string){filter(value);select([]);setPage(1);setNotice("")}
  async function manage(action:"create"|"add"|"remove"){
    setError("");save(true);setNotice("");
    try{
      const result=await request<{id:number;changed:number}>("groups",{configurationId:configId,action,ids:action==="create"?[]:selected,name:action==="remove"?selectedGroup?.name:name});
      if(action==="create"){find("");changeFilter(String(result.id))}
      setNotice(action==="create"?"Group ready. Choose All groups to select prospects.":result.changed+" memberships "+(action==="remove"?"removed.":"added."));
      setName("");select([]);reload(n=>n+1);
    }catch(e){setError(issue(e))}
    finally{save(false)}
  }
  function imported(review:Review){
    open(false);changeFilter("");find("");setError("");
    setNotice(review.created+" prospects added. "+review.assigned+" new group memberships. "+
      review.results.filter(x=>x.outcome==="Existing").length+" existing matches. "+
      (review.issues.length+review.results.filter(x=>!["New","Existing"].includes(x.outcome)).length)+" skipped or rejected.");
    reload(n=>n+1);void onRefresh();
  }
  return <div className="em pg-directory">
    {upload?<ImportProspects leadTags={data.tags} config={config} groups={data.groups} onSaved={imported} onClose={()=>open(false)} initialGroup={selectedGroup?.name||""}/>:
    <section className="db-box em-panel">
      <div className="em-between"><div><h3>Prospect directory</h3><p>{data.total.toLocaleString()} prospects · {data.groups.length} groups</p></div>
        <div className="em-actions"><button className="crm-secondary" disabled={pending} onClick={onDiscover}>Run discovery</button>
        <button className="crm-primary" disabled={pending} onClick={()=>{open(true);setNotice("")}}><Icon name="page" size={18}/>Import Excel or CSV</button></div>
      </div>
      <div className="pg-tools">
        <input type="search" placeholder="Search name, company, email or phone" aria-label="Search prospects" value={search} maxLength={150} onChange={e=>{find(e.target.value);select([]);setPage(1)}}/>
        <select aria-label="Filter by group" value={group} onChange={e=>changeFilter(e.target.value)}><option value="">All groups</option>
          {data.groups.map(g=><option key={g.id} value={g.id}>{g.name} ({g.members})</option>)}</select>
      </div>
      <div className="pg-bulk">
        <strong>{selected.length?selected.length+" selected":"Manage groups"}</strong>
        <input list="prospect-group-names" placeholder="Choose or type a group name" aria-label="Choose or create a group" value={name} maxLength={80} onChange={e=>setName(e.target.value)}/>
        <datalist id="prospect-group-names">{data.groups.map(g=><option key={g.id} value={g.name}/>)}</datalist>
        <button className="crm-secondary" disabled={!name.trim()||pending} onClick={()=>manage(selected.length?"add":"create")}>{selected.length?"Add to group":"Create group"}</button>
        {selectedGroup&&selected.length>0&&<button className="em-link" disabled={pending} onClick={()=>manage("remove")}>Remove from {selectedGroup.name}</button>}
      </div>
      {notice&&<div role="status" className="em-success">{notice}</div>}
      {error&&<div role="alert" className="crm-alert">{error} <button onClick={()=>reload(n=>n+1)}>Retry</button></div>}
      {loading&&<p role="status">Loading prospects…</p>}
      <div className="em-table pg-results"><table><thead><tr>
        <th><input aria-label="Select all prospects on this page" type="checkbox" disabled={pending||!data.prospects.length} checked={!!data.prospects.length&&data.prospects.every(p=>selected.includes(p.id))} onChange={e=>select(e.target.checked?data.prospects.map(p=>p.id):[])}/></th>
        <th>Prospect</th><th>Groups</th><th>Source & fit</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {data.prospects.map(p=><tr key={p.id}>
          <td><input type="checkbox" disabled={pending} aria-label={"Select "+p.companyName} checked={selected.includes(p.id)} onChange={e=>select(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/></td>
          <td><strong>{p.companyName}</strong>{p.contactName&&p.contactName!==p.companyName&&<small>{p.contactName}</small>}<small>{p.email||p.phone||p.instagram||p.website||p.location||"No contact details"}</small></td>
          <td>{p.groups.length?p.groups.map(g=><button key={g.id} className="pg-tag" onClick={()=>changeFilter(String(g.id))}>{g.name}</button>):"—"}</td>
          <td>{sources[p.source]||p.source}<small>{p.fitScore}/100 fit</small>
            {p.metadata?.discoveries?.filter(d=>/^https:\/\//i.test(d.sourceUrl)).map(d=><small key={d.source+d.sourceUrl}><a href={d.sourceUrl} target="_blank" rel="noopener noreferrer">{sources[d.source]||d.source} evidence</a></small>)}</td>
          <td className="pg-status">{p.status.replaceAll("_"," ").toLowerCase()}</td>
          <td><div className="pg-options"><button className="em-link" disabled={pending||p.status==="DO_NOT_CONTACT"||!!p.convertedLeadId} onClick={()=>onContact(p.id)}>Queue contact</button>
          {p.linkedLeadId?<><a className="em-link" href={"/dashboard?view=Leads&lead="+p.linkedLeadId}>Open lead #{p.linkedLeadId}</a>
          {!p.convertedLeadId&&<button className="em-link" disabled={pending} onClick={()=>onConvert(p.id)}>End prospecting & hand off</button>}</>:<a href="/dashboard?view=Leads&review=1" className="em-link">Review match</a>}</div></td>
        </tr>)}
      </tbody></table></div>
      {!data.prospects.length&&!loading&&!error&&<p>{group||search?"No prospects match this selection.":"Import an Excel or CSV file or run discovery to add prospects."}</p>}
      {data.total>50&&<div className="em-between"><button className="crm-secondary" disabled={pending||page===1} onClick={()=>{setPage(page-1);select([])}}>Previous</button>
        Page {page} of {Math.ceil(data.total/50)}
        <button className="crm-secondary" disabled={pending||page*50>=data.total} onClick={()=>{setPage(page+1);select([])}}>Next</button></div>}
    </section>}
  </div>;
}
