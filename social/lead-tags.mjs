import {leadProfile} from "../lib/lead-profile.mjs";
import {groupNames, prepareRows} from "../lib/prospect-import.mjs";

const fail=message=>{throw Object.assign(new Error(message),{statusCode:400})};
export function tagNames(values) {
  let names;
  try {names=groupNames(values)} catch(e){fail(e.message.replace(/group/gi,"tag"))}
  if(names.some(n=>/^(?:source\s*·|customer$|(?:calendly|android|apple) clicked$)|[<>]/i.test(n)||Array.from(n).some(c=>c.charCodeAt(0)<32)))fail("Choose a custom tag name. Source, customer and action tags are automatic.");
  return names;
}

export async function tagAction(mail,body) {
  const names=tagNames(body.name);
  if(names.length!==1)fail("Enter one tag name.");
  const id=Number(body.id)||null;
  if((body.action!=="createTag"||body.id!=null)&&(!Number.isSafeInteger(id)||id<=0))fail("Select a lead.");
  const {recordset}=await mail.query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
   IF @id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@id) THROW 53401,'Lead not found.',1;
   IF @remove=1 DELETE FROM dbo.CrmLeadTags WHERE Name=@name AND LeadId=@id;
   ELSE BEGIN
    IF NOT EXISTS(SELECT 1 FROM dbo.CrmTags WITH(UPDLOCK,HOLDLOCK) WHERE Name=@name)
     INSERT dbo.CrmTags(Name) VALUES(@name);
    IF @id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmLeadTags WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@id AND Name=@name)
     INSERT dbo.CrmLeadTags(LeadId,Name) VALUES(@id,@name);
   END;
   COMMIT; SELECT Name name FROM dbo.CrmLeadTags WHERE LeadId=@id ORDER BY Name;`,
   {id,name:names[0],remove:body.action==="removeTag"});
  return {tags:recordset.map(r=>r.name)};
}

export async function importLeads(mail,body){
  let batch;
  try{batch=prepareRows(body.rows,tagNames(body.tags),true)}catch(e){fail(e.message)}
  const {issues}=batch;
  const rows=batch.accepted.flatMap(r=>{
    if(!r.email&&!r.instagram&&!r.facebook&&!r.x&&String(r.phone||"").replace(/\D/g,"").length<7){
      issues.push({line:r.line,reason:"Include an email, phone or social handle for matching."});return [];
    }
    const {firstName,lastName}=leadProfile({...r,name:r.contactName,company:r.originalCompany});
    if(firstName.length>120||lastName.length>120){
      issues.push({line:r.line,reason:"First and last names may each contain up to 120 characters."});return [];
    }
    return [{...r,companyName:r.originalCompany,firstName,lastName,tags:tagNames([...r.groups,...r.tags])}];
  });
  const req=mail.repo.request(),sql=mail.repo.sql;
  req.input("data",sql.NVarChar(sql.MAX),JSON.stringify(rows));
  req.input("apply",sql.Bit,body.action==="importLeads");
  const {recordset}=await req.execute("dbo.CrmImportLeads");
  const byLine=new Map(rows.map(r=>[r.line,r]));
  const results=recordset.map(({line,outcome})=>{
    const r=byLine.get(line);
    return {line,outcome,companyName:r.companyName||r.instagram||r.contactName||r.facebook||r.x||r.email||r.phone,contactName:r.contactName,email:r.email,groups:r.tags,optedOut:r.optedOut,fitScore:0};
  });
  return {results,issues,created:results.filter(r=>r.outcome==="New").length,assigned:results.filter(r=>r.outcome==="Existing").length,available:1000};
}
