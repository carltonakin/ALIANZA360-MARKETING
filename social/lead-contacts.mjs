import {emailValid} from "../lib/email-marketing.mjs";
import {randomUUID} from "node:crypto";

const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode})};
function validId(value){
  if(!Number.isSafeInteger(Number(value))||Number(value)<1)fail("Select a valid record.");
  return Number(value);
}
export function contactFields(body){
  const fields={};
  for(const [key,limit] of Object.entries({name:255,position:160,phone:80,mobile:80,email:254,address:600})){
    const value=body[key]??"";
    if(typeof value!=="string"||value.trim().length>limit)fail("Check the contact "+key+".");
    fields[key]=value.trim();
  }
  if(!fields.name)fail("Enter a contact name.");
  fields.email=fields.email.toLowerCase();
  if(fields.email&&!emailValid(fields.email))fail("Enter a valid contact email address.");
  return fields;
}

const listSql=`SELECT ContactId id,Name name,Position position,Phone phone,Mobile mobile,
 Email email,Address address,Revision revision FROM dbo.CrmLeadContacts
 WHERE LeadId=@lead AND Archived=0 ORDER BY Name,ContactId;`;

export async function leadContacts(mail,body,user){
  if(!user?.isActive)fail("Sign in to manage contacts.",401);
  const lead=validId(body.id);
  if(body.action==="contacts")return {contacts:(await mail.query(listSql,{lead})).recordset};
  const archive=body.action==="archiveContact";
  const contact=body.contactId==null&&!archive?null:validId(body.contactId);
  if(contact&&(!Number.isInteger(body.revision)||body.revision<0))fail("Refresh this contact before editing.");
  const fields=contactFields(archive?{name:"Archived"}:body);
  try{
    const {recordset}=await mail.query(`SET NOCOUNT ON; SET XACT_ABORT ON; BEGIN TRANSACTION;
      IF NOT EXISTS(SELECT 1 FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@lead)
        THROW 53702,'Lead no longer exists.',1;
      DECLARE @changed bigint=@contact;
      IF @changed IS NULL
      BEGIN
        INSERT dbo.CrmLeadContacts(LeadId,Name,Position,Phone,Mobile,Email,Address)
         VALUES(@lead,@name,@position,@phone,@mobile,@email,@address);
        SET @changed=SCOPE_IDENTITY();
      END
      ELSE BEGIN
        UPDATE dbo.CrmLeadContacts SET
         Name=CASE WHEN @archive=1 THEN Name ELSE @name END, Position=CASE WHEN @archive=1 THEN Position ELSE @position END,
         Phone=CASE WHEN @archive=1 THEN Phone ELSE @phone END, Mobile=CASE WHEN @archive=1 THEN Mobile ELSE @mobile END,
         Email=CASE WHEN @archive=1 THEN Email ELSE @email END, Address=CASE WHEN @archive=1 THEN Address ELSE @address END,
         Revision=Revision+1,Archived=@archive,UpdatedAt=SYSUTCDATETIME()
        WHERE LeadId=@lead AND ContactId=@changed AND Revision=@revision AND Archived=0;
        IF @@ROWCOUNT<>1 THROW 53702,'This contact changed. Refresh the contacts and try again.',1;
      END;
      INSERT dbo.CrmFlowEvents(EventKey,LeadId,Channel,Kind,Detail,Actor,Happened)
       SELECT @key,@lead,'CRM',@kind,Name,@actor,SYSUTCDATETIME() FROM dbo.CrmLeadContacts WHERE ContactId=@changed;
      COMMIT;
      ${listSql}`,{...fields,lead,contact,archive,revision:body.revision??0,key:"contact:"+randomUUID(),
        actor:user.username,kind:archive?"Contact archived":contact?"Contact edited":"Contact added"});
    return {contacts:recordset};
  }catch(e){
    if(e.number===53702)fail(e.message,409);
    throw e;
  }
}
