import {identityKeys,identityLabels} from "./lead-identity.mjs";
import { emailValid } from "./email-marketing.mjs";

export const fields = [
  ["companyName","Company","company","businessname","business","organization","organisation","accountname","empresa"],
  ["contactName","Contact name","name","fullname","contact","person","nombre"],
  ["firstName","First name","givenname"],["lastName","Last name","surname","familyname","apellido"],
  ["email","Email","emailaddress","businessemail","workemail","correo","correoelectronico"],
  ["phone","Phone","phonenumber","mobile","mobilephone","businessphone","cell","telephone","telefono"],
  ["groups","Groups","group","groupname","groupnames","list","grupo"],["tags","Tags","tag","labels"],
  ["website","Website","site","url","domain"],["location","Location","address","city","ciudad"],
  ["industry","Industry","sector"],["whatsAppNumber","WhatsApp","whatsappnumber"],
  ["instagram","Instagram","instagramhandle"],["facebook","Facebook","facebookhandle"],
  ["x","X","twitter"],["externalSourceId","External ID","externalsourceid","id"],
  ["sourceUrl","Source URL"],["optedOut","Opted out","unsubscribe","unsubscribed","donotcontact","optout"],
  ["consentStatus","Consent status","consent","permission","subscribed"],
];
const norm=value=>String(value||"").normalize("NFD").replace(/[^a-z0-9]/gi,"").toLowerCase();
const clean=value=>String(value??"").trim();
export function suggestMapping(headers) {
  const seen=new Set();
  return headers.map(header=>{
    const value=norm(header);
    const key=fields.find(row=>row.some(alias=>norm(alias)===value))?.[0];
    if(!key||seen.has(key))return "";
    seen.add(key);
    return key;
  });
}

export function mapRows(rows,mapping){
  return rows.map(({line,values})=>{
    const mapped={line};
    mapping.forEach((key,index)=>{ if(key&&values[index])mapped[key]=clean(values[index]) });
    return mapped;
  });
}
export function groupNames(input){
  const values=(Array.isArray(input)?input:[input]).flatMap(value=>clean(value).split(/[;|,]/));
  const unique=new Map();
  for(const value of values) {
    const name=value.replace(/\s+/g," ").trim();
    if(name.length>80)throw new Error("Group names can contain up to 80 characters.");
    if(name)unique.set(name.toLowerCase(),name);
  }
  if(unique.size>12)throw new Error("Choose up to 12 groups per prospect.");
  return [...unique.values()];
}

export function prepareRows(rows,commonGroups=[],directLead=false){
  if(!Array.isArray(rows)||!rows.length||rows.length>1000)throw new Error("Choose a file with 1 to 1,000 prospect rows.");
  const byKey=new Map(),issues=[],accepted=[];
  const common=groupNames(commonGroups);
  const allNames=new Set();
  for(const [index,input] of rows.entries()){
    const line=Number.isSafeInteger(input?.line)?input.line:index+2;
    try{
      const row={};
      for(const [key,label] of fields){
        const value=clean(input?.[key]);
        const limit={firstName:120,lastName:120,email:254,website:2048,sourceUrl:2048,phone:80,whatsAppNumber:80,industry:500,location:500,instagram:500,facebook:500,x:500,tags:1024,groups:1024}[key]||255;
        if(value.length>limit)throw new Error(label+" is too long.");
        if(value)row[key]=value;
      }
      row.contactName=row.contactName||[row.firstName,row.lastName].filter(Boolean).join(" ");
      row.email=(row.email||"").toLowerCase();
      if(row.email&&!emailValid(row.email))throw new Error("Invalid email address.");
      if(row.contactName.length>255)throw new Error("Contact name is too long.");
      if(directLead)row.originalCompany=row.companyName||"";
      row.companyName=row.companyName||row.contactName||row.email||(directLead&&(row.instagram||row.facebook||row.x||row.phone));
      if(!row.companyName)throw new Error("Add a company, contact name or email address.");
      for(const key of ["phone","whatsAppNumber"])if(row[key]&&!/\d{5,}/.test(row[key].replace(/\D/g,"")))throw new Error("Invalid phone number.");
      const optedOut=["true","yes","y","1","optedout","unsubscribe","unsubscribed","donotcontact"].includes(norm(row.optedOut))||
        ["false","no","n","0","denied","revoked","optedout","unsubscribed","donotcontact"].includes(norm(row.consentStatus));
      // Imported lists never grant marketing permission or enable automatic outreach.
      row.optedOut=optedOut;row.consentStatus=optedOut?"OPTED_OUT":"";
      row.groups=groupNames([...common,row.groups]);
      row.tags=groupNames(row.tags);
      const keys=identityKeys(row);
      if(!keys.length)keys.push(row.phone?"phone:"+row.phone.replace(/\D/g,""):
        "name:"+[row.companyName,row.contactName,row.website,row.location].join("|").toLowerCase());
      if(row.externalSourceId)keys.push("id:"+row.externalSourceId.toLowerCase());
      const conflict=keys.find(key=>byKey.has(key));
      if(conflict){
        const duplicate=byKey.get(conflict);
        const channel=conflict.split(":")[0];
        // An explicit refusal must still suppress that exact address. Do not
        // copy other fields, groups, tags or a different person's consent.
        if(optedOut&&row.email&&row.email===duplicate.email){duplicate.optedOut=true;duplicate.consentStatus="OPTED_OUT"}
        issues.push({line,reason:"Duplicate "+(identityLabels[channel]||"record")+" on row "+duplicate.line+". Row rejected."});
        continue;
      }else{
        row.line=line;
        accepted.push(row);
        keys.forEach(k=>byKey.set(k,row));
      }
      row.groups.forEach(name=>allNames.add(name.toLowerCase()));
    }catch(e){issues.push({line,reason:e.message})}
  }
  if(allNames.size>100)throw new Error("This file contains more than 100 different groups. Check the group column.");
  return {accepted,issues};
}
