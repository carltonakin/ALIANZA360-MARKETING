import { randomUUID, createHash } from "node:crypto";
import { ResendEmailAdapter } from "./acquisition-email.mjs";
import { contentIssue, emailBody, emailValid, httpsUrl } from "../lib/email-marketing.mjs";

const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode})};
const text=(value,max)=>typeof value==="string"?value.trim().slice(0,max):"";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields={tag:128,videoUrl:2048,instagramUrl:2048,facebookUrl:2048,youtubeUrl:2048,linkedinUrl:2048,xUrl:2048,tiktokUrl:2048,aiGuidance:1800,calendlyUrl:2000,androidUrl:2000,appleUrl:2000,helpSubject:180,helpBody:10000,imageUrl:2048,imageAlt:255,groupId:24,name:150,sender:100,reply:254,subject:180,preheader:160,headline:150,body:20000,cta:60,url:1600,color:7,address:350,stage:50,source:100,scheduled:40,delivery:10};
function audienceGroup(id){
  if(id==null||id==="")return "";
  if(!["number","string"].includes(typeof id)||!/^\d+$/.test(String(id))||Number(id)<1||Number(id)>2147483647)fail("Choose an available prospect group.");
  return String(Number(id));
}
export function cleanCampaign(input) {
  const item=Object.fromEntries(Object.entries(fields).map(([key,max])=>[key,text(input?.[key],max)]));
  item.automate=input?.automate===true;
  item.aiMode=["auto","review","off"].includes(input?.aiMode)?input.aiMode:"off";
  item.groupId=audienceGroup(input?.groupId);
  if(!item.name)fail("Name your campaign or template before saving.");
  return item;
}
export function validateMessage(item){
  const issue=contentIssue(item);
  if(issue)fail(issue);
  if(!item.sender || /[<>"\r\n,;\\]/.test(item.sender))fail("Enter a sender name without punctuation such as angle brackets or commas.");
  if(!emailValid(item.reply))fail("Enter a valid reply-to address.");
  if(!item.address)fail("Add the sender’s mailing address.");
}
export function deliveryTime(item,now=new Date()){
  if(item.delivery==="now")return now;
  const date=new Date(item.scheduled);
  if(item.delivery!=="later" || !Number.isFinite(date.getTime()) || date<=now)fail("Select a future delivery time.");
  return date;
}
const version=rows=>createHash("sha256").update(JSON.stringify(rows)).digest("hex");
const preferenceSql=`
  UPDATE dbo.MarketingEmailPreferences WITH (UPDLOCK,HOLDLOCK) SET Subscribed=@subscribed,Evidence=@evidence,UpdatedAt=SYSUTCDATETIME() WHERE Email=@email;
  IF @@ROWCOUNT=0 INSERT dbo.MarketingEmailPreferences(Email,Subscribed,Evidence) VALUES(@email,@subscribed,@evidence);`;

// The preview and the write both use the same stage, source, tag and search rules.
const contactFilter = `(@q='' OR CHARINDEX(@q,a.email)>0 OR CHARINDEX(@q,a.name)>0)
       AND (@source='' OR a.source=@source)
       AND (@stage='' OR a.stage=@stage OR a.temperature=@stage)
       AND (@tag='' OR EXISTS(SELECT 1 FROM dbo.CrmAllTags t WHERE t.LeadId=a.id AND t.Name=@tag))
       AND (@groupId='' OR EXISTS(SELECT 1 FROM dbo.ProspectGroupMembers m JOIN dbo.AIAcquisitionProspects p
        ON p.AIAcquisitionProspectId=m.ProspectId LEFT JOIN dbo.CrmProspectLink x ON x.ProspectId=m.ProspectId
        WHERE m.GroupId=TRY_CONVERT(int,@groupId) AND (x.LeadId=a.id OR (x.LeadId IS NULL AND LOWER(LTRIM(RTRIM(p.Email)))=a.email))))`;
// Materialize the audience before checking suppression history. Otherwise SQL Server
// expands both directory views once per address on some filtered execution plans.
const consentRows = `
  SELECT a.id,a.email,a.permission INTO #consentRows
  FROM dbo.CrmEmailContacts a WITH(HOLDLOCK)
  WHERE ${contactFilter} OPTION(RECOMPILE);`;
const canRecord = `a.id IS NOT NULL AND a.permission='No consent'
  AND NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents e WHERE e.Email=a.email AND e.Kind IN ('Opt-out','bounced','complained','suppressed'))
  AND NOT EXISTS(SELECT 1 FROM dbo.Leads l WHERE LOWER(LTRIM(RTRIM(l.Email)))=a.email AND l.Status='DO_NOT_CONTACT')`;

function consentScope(body){
  const {scope}=body;
  if(!["all","filtered"].includes(scope))fail("Choose all leads or the current filters.");
  const filters={q:"",stage:"",source:"",tag:"",groupId:""};
  for(const [key,limit] of Object.entries({q:150,stage:50,source:100,tag:128})){
    const value=body[key]??"";
    if(typeof value!=="string"||value.length>limit)fail("Check the selected audience filters.");
    filters[key]=value.trim();
  }
  const filtered=Object.values(filters).some(Boolean);
  if((scope==="filtered")!==filtered||body.groupId)fail("Refresh the opt-in preview for the selected scope.");
  return filters;
}

export function consentPlan(rows,filters){
  const targets=[],addresses=new Set();
  let subscribed=0,excluded=0;
  for(const row of rows){
    if(row.permission==="Subscribed"){subscribed++;continue}
    if(!row.id||row.permission!=="No consent"||!row.allowed||!emailValid(row.email)){excluded++;continue}
    const email=row.email.toLowerCase();
    addresses.add(email);
    targets.push({id:String(row.id),email});
  }
  const summary={matched:rows.length,eligible:addresses.size,subscribed,excluded,
    duplicates:targets.length-addresses.size,sample:[...addresses].slice(0,5),version:version([filters,targets])};
  return {targets,summary};
}

export class EmailMarketingService {
  constructor(repository,env=process.env,adapter=new ResendEmailAdapter({env})){
    this.repo=repository;
    this.adapter=adapter;
    const config=adapter.configuration;
    const base=text(env.MARKETING_PUBLIC_URL,500);
    this.base=httpsUrl(base)?new URL(base).origin:"";
    this.sender=config.from.match(/<([^>]+)>$/)?.[1]||config.from;
    this.status={
      publicUrl:this.base, from:this.sender, sender:config.from.includes("<")?config.from.split("<")[0].trim():"",
      reply:config.replyTo||this.sender,
      canTest:config.sendConfigured,
      missing:[...(!config.apiKey?["RESEND_API_KEY"]:[]),...(!config.sendConfigured&&config.apiKey||!config.from?["RESEND_FROM_EMAIL"]:[]),
        ...(!this.base?["MARKETING_PUBLIC_URL (HTTPS)"]:[]),...(!config.webhookConfigured?["RESEND_WEBHOOK_SECRET"]:[])],
    };
  }
  async query(sql,params={}){
    const request=this.repo.request();
    for(const [name,value] of Object.entries(params)){
      if(typeof value==="string")request.input(name,this.repo.sql.NVarChar(this.repo.sql.MAX),value);
      else if(value instanceof Date)request.input(name,this.repo.sql.DateTime2,value);
      else request.input(name,value);
    }
    return request.query(sql);
  }
  async matching(item,paged=false){
    const stage=text(item.stage,50);
    const params={q:text(item.q,150),stage,source:text(item.source,100),tag:text(item.tag,128),groupId:audienceGroup(item.groupId),
      offset:Math.max(0,Math.min(Number.parseInt(item.page)||1,100000)-1)*50};
    const {recordset}=await this.query(`
      SELECT a.id,a.name,a.email,a.stage,a.temperature,a.source,a.permission,a.firstName,COUNT(*) OVER() total,
        (SELECT t.Name name FROM dbo.CrmAllTags t WHERE t.LeadId=a.id ORDER BY t.Name FOR JSON PATH) labels
      FROM dbo.CrmEmailContacts a
      WHERE ${contactFilter}
      ORDER BY a.email,a.id `+(paged?"OFFSET @offset ROWS FETCH NEXT 50 ROWS ONLY":""),params);
    return recordset.map(({labels,...r})=>({...r,permission:emailValid(r.email)?r.permission:"Invalid address",
      tags:JSON.parse(labels||"[]").map(t=>t.name)}));
  }
  async audience(item,all){
    const matches=all||await this.matching(item);
    const unique=new Map();
    for(const r of matches)if(r.permission==="Subscribed"&&r.id&&emailValid(r.email)&&!unique.has(r.email)){
      const name=String(r.firstName||"").trim().split(/\s+/)[0];
      unique.set(r.email,{leadId:r.id,email:r.email,firstName:!name||name.includes("@")?"there":name});
    }
    return [...unique.values()];
  }
  async list(){
    const {recordsets:[templates,campaigns,sources,groups,tags]}=await this.query(`
      SELECT TemplateId id,ContentJson content FROM dbo.MarketingEmailTemplates ORDER BY UpdatedAt DESC;
      SELECT c.CampaignId id,c.ClientId clientId,c.State state,c.ContentJson content,c.SendAt sendAt,c.UpdatedAt updated,
        stats.*,workflow.* FROM dbo.MarketingEmailCampaigns c OUTER APPLY (
          SELECT COUNT(DISTINCT CASE WHEN Converted=1 THEN Email END) conversions,
           COUNT(CASE WHEN Kind='clicked' THEN 1 END) totalClicks,
           COUNT(DISTINCT CASE WHEN Tag='Calendly clicked' THEN Email END) calendly,
           COUNT(DISTINCT CASE WHEN Tag='Android clicked' THEN Email END) android,
           COUNT(DISTINCT CASE WHEN Tag='Apple clicked' THEN Email END) apple,
           COUNT(DISTINCT CASE WHEN IsHelp=1 AND Kind='opened' THEN Email END) helpOpens,
           COUNT(DISTINCT CASE WHEN IsHelp=1 AND Kind='clicked' THEN Email END) helpClicks
          FROM dbo.CrmFlowEvents WHERE CampaignId=c.CampaignId
        ) workflow OUTER APPLY (
          SELECT COUNT(*) recipients, COUNT(ProviderId) accepted,COUNT(DeliveredAt) delivered,COUNT(OpenedAt) opened,
            COUNT(ClickedAt) clicked,COUNT(CASE WHEN State='Failed' THEN 1 END) failed,
            COUNT(CASE WHEN State='Skipped' THEN 1 END) skipped
          FROM dbo.MarketingEmailRecipients r WHERE r.CampaignId=c.CampaignId
        ) stats ORDER BY c.UpdatedAt DESC;
      SELECT DISTINCT source FROM dbo.CrmEmailContacts ORDER BY source;
      SELECT g.GroupId id, g.GroupName name,c.AcquisitionName configuration, COUNT(m.ProspectId) members
      FROM dbo.ProspectGroups g JOIN dbo.AIAcquisitionConfigurations c ON c.AIAcquisitionConfigurationId=g.ConfigurationId
      LEFT JOIN dbo.ProspectGroupMembers m ON m.GroupId=g.GroupId GROUP BY g.GroupId,g.GroupName,c.AcquisitionName ORDER BY g.GroupName;
      SELECT Name name FROM dbo.CrmTagOptions ORDER BY Name;`);
    const unpack=({content,...row})=>({...row,item:JSON.parse(content)});
    return {groups,tags:(tags||[]).map(t=>t.name),config:this.status,templates:templates.map(unpack),campaigns:campaigns.map(unpack),sources:sources.map(s=>s.source)};
  }
  async bulkConsent(body,user){
    if(!user?.isActive||!user.username)fail("Sign in to record opt-ins.",401);
    const filters=consentScope(body);
    const apply=body.action==="recordOptIns";
    const evidence=typeof body.evidence==="string"?body.evidence.trim():"";
    if(apply&&(body.confirm!==true||!evidence||evidence.length>255))
      fail("Confirm explicit permission and record when and how these contacts opted in.");
    const {recordset:rows}=await this.query(`
      ${consentRows}
      SELECT a.id,a.email,a.permission,CASE WHEN ${canRecord} THEN 1 ELSE 0 END allowed
      FROM #consentRows a ORDER BY a.email,a.id`,filters);
    const {targets,summary}=consentPlan(rows,filters);
    if(!apply)return summary;
    if(!summary.eligible||body.version!==summary.version)fail("The audience changed. Refresh the opt-in preview before confirming.",409);
    try{
      const {recordset}=await this.query(`SET XACT_ABORT ON; SET NOCOUNT ON; BEGIN TRANSACTION;
        ${consentRows}
        DECLARE @selected TABLE(id bigint PRIMARY KEY,email nvarchar(320));
        INSERT @selected(id,email)
          SELECT a.id,a.email FROM OPENJSON(@targets) WITH(id bigint,email nvarchar(320)) t
          JOIN #consentRows a ON a.id=t.id AND a.email=t.email
          WHERE ${canRecord};
        IF (SELECT COUNT(*) FROM @selected)<>@targetCount THROW 53701,'Audience changed.',1;
        DECLARE @now datetime2(3)=SYSUTCDATETIME(), @changed int;
        INSERT dbo.MarketingEmailPreferences(Email,Subscribed,Evidence,UpdatedAt)
          SELECT DISTINCT s.email,1,@evidence,@now FROM @selected s
          WHERE NOT EXISTS(SELECT 1 FROM dbo.MarketingEmailPreferences p WITH(UPDLOCK,HOLDLOCK) WHERE p.Email=s.email);
        SET @changed=@@ROWCOUNT;
        IF @changed<>@expected THROW 53701,'Permission changed.',1;
        INSERT dbo.CrmFlowEvents(EventKey,LeadId,Channel,Kind,Detail,Evidence,Actor,Email,Happened)
          SELECT CONCAT('opt-in:',@batch,':',id),id,'CRM','Marketing opt-in',@evidence,@audit,@actor,email,@now FROM @selected;
        COMMIT;
        SELECT @changed changed;`,{
          ...filters,targets:JSON.stringify(targets),targetCount:targets.length,expected:summary.eligible,
          actor:user.username,batch:randomUUID(),evidence,audit:JSON.stringify({scope:body.scope,filters})
        });
      return recordset[0];
    }catch(error){
      if([53701,2601,2627,1205].includes(error.number))fail("The audience changed. Refresh the opt-in preview before confirming.",409);
      throw error;
    }
  }
  async action(body,user=null){
    const action=body?.action;
    if(["previewOptIns","recordOptIns"].includes(action))return this.bulkConsent(body,user);
    if(action==="testStatus"){
      if(!uuid.test(body.testId))fail("Choose a valid test email.");
      const {recordset:[status]}=await this.query(`SELECT
        MIN(CASE WHEN t.Kind='delivered' THEN t.Happened END) delivered,
        MIN(CASE WHEN t.Kind='opened' THEN t.Happened END) opened,
        MIN(CASE WHEN t.Kind='clicked' THEN t.Happened END) clicked,
        MIN(CASE WHEN t.Kind IN ('bounced','failed','suppressed','complained') THEN t.Happened END) failed,
        MIN(r.Happened) received,MAX(r.LeadId) lead
        FROM dbo.CrmFlowEvents t LEFT JOIN dbo.CrmFlowEvents r
         ON r.Channel='Email' AND r.EventKey LIKE 'inbound:%'
         AND JSON_VALUE(r.Evidence,'$.inReplyTo')=NULLIF(JSON_VALUE(t.Evidence,'$.messageId'),'')
        WHERE t.Channel='Email test' AND t.ProviderId=@provider`,{provider:body.testId});
      return status;
    }
    if(action==="audience"){
      const all=await this.matching(body);
      const rows=await this.audience(body,all);
      return {matched:all.length,contacts:all.slice(0,8),count:rows.length,version:version(rows),sample:rows.slice(0,5).map(({email,firstName})=>({email,firstName}))};
    }
    if(action==="contacts"){
      const contacts=await this.matching(body,true);
      return {contacts,total:contacts[0]?.total||0};
    }
    if(action==="permission"){
      const email=text(body.email,254).toLowerCase(), evidence=text(body.evidence,255);
      const subscribed=body.subscribed===true;
      if(!emailValid(email)|| (subscribed && (!evidence||body.confirm!==true)))fail("Provide a valid email and the source of consent.");
      const {recordset}=await this.query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
        IF EXISTS(SELECT 1 FROM dbo.MarketingContactDirectory WHERE Email=@email AND
          ((@subscribed=1 AND Permission='No consent') OR (@subscribed=0 AND Permission='Subscribed')))
        BEGIN ${preferenceSql} SELECT 1 changed; END
        COMMIT;`,{email,subscribed,evidence:subscribed?evidence:"Unsubscribed in CRM"});
      if(!recordset?.length)fail("The subscription has changed or this address is suppressed.",409);
      return {ok:true};
    }
    if(action==="cancel"){
      const {recordset}=await this.query(`UPDATE dbo.MarketingEmailCampaigns SET State='Cancelled',UpdatedAt=SYSUTCDATETIME()
        OUTPUT inserted.CampaignId id WHERE CampaignId=@id AND State='Scheduled' AND SendAt>SYSUTCDATETIME()`,{id:Number(body.id)});
      if(!recordset.length)fail("This campaign is no longer scheduled.",409);
      return {ok:true};
    }
    const item=cleanCampaign(body.item);
    const content=JSON.stringify(item);
    if(action==="template"){
      const {recordset}=await this.query(body.id?
        "UPDATE dbo.MarketingEmailTemplates SET ContentJson=@content,UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.TemplateId id WHERE TemplateId=@id":
        "INSERT dbo.MarketingEmailTemplates(ContentJson) OUTPUT inserted.TemplateId id VALUES(@content)",{content,id:Number(body.id)||0});
      if(!recordset.length)fail("Template not found.",404);
      return recordset[0];
    }
    if(action==="test"){
      validateMessage(item);
      const to=text(body.to,254).toLowerCase();
      if(!emailValid(to))fail("Enter one valid test address.");
      if(!this.status.canTest)fail("Configure the Resend sender and API key to send tests.",409);
      const blocked=await this.query(`SELECT 1 FROM dbo.MarketingContactDirectory WHERE Email=@to AND Permission IN ('Suppressed','Unsubscribed')
        UNION ALL SELECT 1 FROM dbo.MarketingEmailPreferences WHERE Email=@to AND Subscribed=0`,{to});
      if(blocked.recordset.length)fail("This address is suppressed or unsubscribed.");
      const testId=await this.send(item,{email:to,firstName:"Alex"},"test-"+randomUUID());
      return {ok:true,testId};
    }
    if(!["save","launch"].includes(action)||!uuid.test(body.clientId))fail("Invalid campaign request.");
    const launch=action==="launch";
    let recipients=[],sendAt=null;
    if(launch){
      validateMessage(item);
      if(this.status.missing.length)fail("Configure delivery before launching a campaign.",409);
      if(body.confirm!==true)fail("Confirm the audience and message before sending.");
      sendAt=deliveryTime(item);
      recipients=await this.audience(item);
      if(!recipients.length)fail("No subscribed recipients match this audience.");
      if(body.version!==version(recipients))fail("Your audience changed. Refresh the recipient count before confirming.",409);
    }
    const state=!launch?"Draft":item.delivery==="now"?"Sending":"Scheduled";
    // Lock by client-generated identity so retries can never enqueue a second copy.
    const {recordset}=await this.query(`
      SET XACT_ABORT ON; BEGIN TRANSACTION;
      DECLARE @id int,@existing varchar(20);
      SELECT @id=CampaignId,@existing=State FROM dbo.MarketingEmailCampaigns WITH(UPDLOCK,HOLDLOCK) WHERE ClientId=CONVERT(uniqueidentifier,@client);
      IF @id IS NULL OR @existing='Draft'
      BEGIN
        IF @id IS NULL
        BEGIN
          INSERT dbo.MarketingEmailCampaigns(ClientId,ContentJson,State,SendAt) VALUES(CONVERT(uniqueidentifier,@client),@content,@state,@sendAt);
          SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.MarketingEmailCampaigns SET ContentJson=@content,State=@state,SendAt=@sendAt,UpdatedAt=SYSUTCDATETIME() WHERE CampaignId=@id;
        IF @state<>'Draft'
          INSERT dbo.MarketingEmailRecipients(CampaignId,Email,FirstName,LeadId)
            SELECT @id,email,firstName,leadId FROM OPENJSON(@recipients) WITH(email nvarchar(320),firstName nvarchar(255),leadId bigint);
        SELECT @id id;
      END
      COMMIT;`,{client:body.clientId,content,state,sendAt,recipients:JSON.stringify(recipients)});
    if(!recordset?.length)fail("This campaign is already queued or closed. Refresh the campaign list.",409);
    return recordset[0];
  }
  async unsubscribe(token){
    if(!uuid.test(token))fail("Invalid unsubscribe link.");
    const result=await this.query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
      DECLARE @email nvarchar(320);
      SELECT @email=Email FROM dbo.MarketingEmailRecipients WHERE Token=CONVERT(uniqueidentifier,@token);
      IF @email IS NULL SELECT @email=Email FROM dbo.CrmHelpQueue WHERE Token=CONVERT(uniqueidentifier,@token);
      IF @email IS NULL SELECT @email=Email FROM dbo.CrmEmailReplies WHERE Token=CONVERT(uniqueidentifier,@token);
      IF @email IS NOT NULL BEGIN ${preferenceSql} SELECT 1 ok; END COMMIT;`,
      {token,subscribed:false,evidence:"Email unsubscribe"});
    if(!result.recordset?.length)fail("Invalid unsubscribe link.",404);
  }
  async send(item,recipient,key,thread=null){
    const unsubscribe=recipient.token?this.base+"/api/email-marketing/unsubscribe?token="+recipient.token:"";
    const message=thread?.manual?{subject:item.subject,text:item.body}:emailBody(item,recipient.firstName,unsubscribe);
    if(!unsubscribe)message.subject="[Test] "+message.subject;
    const payload={...message,from:item.sender?item.sender+" <"+this.sender+">":this.sender,replyTo:item.reply,to:recipient.email,
      tags:[{name:"crm_source",value:unsubscribe?"email_marketing":"email_test"}],
      ...(unsubscribe?{headers:{"List-Unsubscribe":"<"+unsubscribe+">","List-Unsubscribe-Post":"List-Unsubscribe=One-Click"}}:{})};
    if(thread){
      payload.headers={...payload.headers};
      if(!thread.manual)payload.headers["Auto-Submitted"]="auto-replied";
      if(/^<[^<>\s]+@[^<>\s]+>$/.test(thread.parent||"")){
        payload.headers["In-Reply-To"]=thread.parent;
        payload.headers.References=thread.parent;
      }
    }
    const result=await this.adapter.getClient().emails.send(payload,{idempotencyKey:"marketing-"+key,signal:AbortSignal.timeout(15000)});
    if(!result.data?.id)fail("Resend did not accept this message. Check the verified sender and sending limits.",422);
    return result.data.id;
  }
  // Test delivery signals stay separate from campaign counts, scoring and follow-ups.
  async testEvent(event,webhookId){
    const provider=text(event.data.email_id,255),kind=event.type.slice(6);
    const evidence=JSON.stringify({messageId:text(event.data.message_id,500)});
    const happened=new Date(event.data.click?.timestamp||event.created_at||Date.now());
    if(!provider||!webhookId||!Number.isFinite(+happened))fail("Invalid email test event.");
    await this.query(`INSERT dbo.CrmFlowEvents(EventKey,ProviderId,Channel,Kind,Happened,Evidence)
      SELECT @key,@provider,'Email test',@kind,@happened,@evidence
      WHERE NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents WITH(UPDLOCK,HOLDLOCK) WHERE EventKey=@key)`,
      {key:"test:"+webhookId,provider,kind,happened,evidence});
    return {ok:true};
  }
  async event(event){
    const type=event.type?.split(".")[1];
    if(!["delivered","opened","clicked","bounced","complained","failed","suppressed"].includes(type))return {ignored:true};
    const provider=text(event.data?.email_id,255);
    if(!provider)fail("Missing provider ID.");
    const {recordset}=await this.query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
      DECLARE @email nvarchar(320);
      SELECT @email=Email FROM dbo.MarketingEmailRecipients WHERE ProviderId=@provider;
      IF @email IS NOT NULL BEGIN
        UPDATE dbo.MarketingEmailRecipients SET
          DeliveredAt=CASE WHEN @event='delivered' THEN COALESCE(DeliveredAt,SYSUTCDATETIME()) ELSE DeliveredAt END,
          OpenedAt=CASE WHEN @event='opened' THEN COALESCE(OpenedAt,SYSUTCDATETIME()) ELSE OpenedAt END,
          ClickedAt=CASE WHEN @event='clicked' THEN COALESCE(ClickedAt,SYSUTCDATETIME()) ELSE ClickedAt END,
          State=CASE WHEN @event IN ('bounced','complained','failed','suppressed') THEN 'Failed' ELSE State END,
          Failure=CASE WHEN @event IN ('bounced','complained','failed','suppressed') THEN @event ELSE Failure END
        WHERE ProviderId=@provider;
        IF @event IN ('bounced','complained','suppressed') BEGIN ${preferenceSql} END
        SELECT 1 ok;
      END COMMIT;`,{provider,event:type,subscribed:false,evidence:"Resend "+type});
    if(!recordset?.length)fail("Email is not linked yet.",503);
    return {ok:true};
  }
  async tick(){
    if(this.busy || this.status.missing.length)return;
    this.busy=true;
    try {
      const {recordset}=await this.query(`
        UPDATE dbo.MarketingEmailCampaigns SET State='Sending' WHERE State='Scheduled' AND SendAt<=SYSUTCDATETIME();
        UPDATE c SET State='Completed',UpdatedAt=SYSUTCDATETIME() FROM dbo.MarketingEmailCampaigns c
          WHERE c.State='Sending' AND NOT EXISTS (SELECT 1 FROM dbo.MarketingEmailRecipients r WHERE r.CampaignId=c.CampaignId AND r.State IN ('Queued','Claimed'));
        ;WITH job AS (
          SELECT TOP(1) r.* FROM dbo.MarketingEmailRecipients r WITH(UPDLOCK,READPAST,ROWLOCK)
          WHERE State IN ('Queued','Claimed') AND (NextAttempt IS NULL OR NextAttempt<=SYSUTCDATETIME())
          AND EXISTS(SELECT 1 FROM dbo.MarketingEmailCampaigns c WHERE c.CampaignId=r.CampaignId AND c.State='Sending')
          ORDER BY RecipientId
        )
        UPDATE job SET State='Claimed',Attempts=Attempts+1,NextAttempt=DATEADD(minute,5,SYSUTCDATETIME()),FirstAttempt=COALESCE(FirstAttempt,SYSUTCDATETIME())
        OUTPUT inserted.RecipientId id,inserted.LeadId leadId,inserted.CampaignId campaign,inserted.Token token,inserted.Email email,
          inserted.FirstName firstName,inserted.Attempts attempts,inserted.FirstAttempt started;`);
      const recipient=recordset?.[0];
      if(!recipient)return;
      let state="Skipped", provider=null, failure=null;
      const {recordset:[campaign]}=await this.query(`
        SELECT c.ContentJson content FROM dbo.MarketingEmailCampaigns c
        WHERE c.CampaignId=@campaign AND c.State='Sending' AND EXISTS (
          SELECT 1 FROM dbo.MarketingContactDirectory m JOIN dbo.Leads l ON LOWER(LTRIM(RTRIM(l.Email)))=m.Email
          WHERE m.Email=@email AND m.Permission='Subscribed' AND (@leadId IS NULL OR l.LeadId=@leadId))`,
        {campaign:recipient.campaign,email:recipient.email,leadId:recipient.leadId??null});
      if(campaign){
        if(Date.now()-new Date(recipient.started).getTime()>23*3600000 || recipient.attempts>3){
          state="Failed";failure="Retry window expired";
        } else {
          try{
            provider=await this.send(JSON.parse(campaign.content),recipient,recipient.token);
            state="Accepted";
          }catch{
            state=recipient.attempts>=3?"Failed":"Queued";
            failure="Provider request failed";
          }
        }
      }
      await this.query(`UPDATE dbo.MarketingEmailRecipients SET State=@state, ProviderId=@provider,Failure=@failure,
        NextAttempt=DATEADD(minute,Attempts,SYSUTCDATETIME()) WHERE RecipientId=@id AND State='Claimed' AND Attempts=@attempts`,
        {state,provider,failure,id:recipient.id,attempts:recipient.attempts});
    } finally {this.busy=false}
  }
  start(){
    if(this.timer||this.status.missing.length)return;
    this.timer=setInterval(()=>this.tick().catch(()=>console.error("Email marketing queue unavailable. Check SQL migration 032 and the database connection.")),2500);
    this.timer.unref();
  }
  stop(){clearInterval(this.timer);this.timer=null}
}
