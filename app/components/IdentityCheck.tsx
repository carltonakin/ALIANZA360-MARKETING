"use client";
import {useEffect,useState} from "react";

type Fields={email?:string;instagram?:string;facebook?:string;x?:string};
type Conflict={channel:keyof Fields;leadId:string;ownerType:"contact"|"lead"};
const labels={email:"Email address",instagram:"Instagram handle",facebook:"Facebook handle",x:"X handle"};

export function useIdentityCheck({email,instagram,facebook,x}:Fields,leadId?:string|number,forContact=false,contactId?:string){
  const key=[email,instagram,facebook,x].some(v=>v?.trim())?JSON.stringify({
    action:"checkIdentities",id:leadId?String(leadId).replace(/^social:/,""):undefined,
    email,instagram,facebook,x,forContact,contactId,
  }):"";
  const [result,set]=useState<{key:string;conflicts:Conflict[];failed?:boolean}>();
  useEffect(()=>{
    if(!key)return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      try{
        const response=await fetch("/api/lead-workflow",{method:"POST",signal:controller.signal,
          headers:{"content-type":"application/json"},body:key});
        const data=await response.json();
        if(!response.ok||!Array.isArray(data.conflicts))throw new Error("Identity check failed");
        if(!controller.signal.aborted)set({key,conflicts:data.conflicts});
      }catch{
        if(!controller.signal.aborted)set({key,conflicts:[],failed:true});
      }
    },320);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[key]);
  const checked=result?.key===key?result:undefined;
  const conflicts=checked?.conflicts||[];
  const blocked=conflicts.length>0;
  const warning=blocked?<div className="lead-duplicate" role="alert">
    <strong>Duplicate details. Correct the conflicting fields before saving.</strong>
    <ul>{conflicts.map(c=><li key={[c.channel,c.ownerType,c.leadId].join("-")}>{labels[c.channel]} already belongs to {c.ownerType==="contact"?"a contact on ":""}
      <a href={"/dashboard?view=Leads&lead="+c.leadId} target="_blank" rel="noopener noreferrer">lead #{c.leadId}</a>.</li>)}</ul>
  </div>:checked?.failed?<small role="status">Live check unavailable. The CRM will check for duplicates when you save.</small>:null;
  return {blocked,warning};
}
