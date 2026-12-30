import { randomUUID, createHash } from "node:crypto";
import { ResendEmailAdapter } from "./acquisition-email.mjs";
import { contentIssue, emailBody, emailValid, httpsUrl } from "../lib/email-marketing.mjs";

const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode})};
const text=(value,max)=>typeof value==="string"?value.trim().slice(0,max):"";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields={imageUrl:2048,imageAlt:255,groupId:24,name:150,sender:100,reply:254,subject:180,preheader:160,headline:150,body:20000,cta:60,url:1600,color:7,address:350,stage:50,source:100,scheduled:40,delivery:10};
function audienceGroup(id){
  if(id==null||id==="")return "";
  if(!["number","string"].includes(typeof id)||!/^\d+$/.test(String(id))||Number(id)<1||Number(id)>2147483647)fail("Choose an available prospect group.");
  return String(Number(id));
}
export function cleanCampaign(input) {
  const item=Object.fromEntries(Object.entries(fields).map(([key,max])=>[key,text(input?.[key],max)]));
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
  async audience(item){
    const {recordset}=await this.query(`
      SELECT Email email, COALESCE(NULLIF(FirstName,''),Name,'') firstName
      FROM dbo.MarketingContactDirectory a WHERE Permission='Subscribed'
      AND (@groupId='' OR EXISTS (
        SELECT 1 FROM dbo.ProspectGroupMembers m JOIN dbo.AIAcquisitionProspects p ON p.AIAcquisitionProspectId=m.ProspectId
        WHERE m.GroupId=TRY_CONVERT(int,@groupId) AND LOWER(LTRIM(RTRIM(p.Email)))=a.Email
      ))
      AND (@stage='' OR Status=@stage) AND (@source='' OR Source=@source) ORDER BY Email`,
      {stage:text(item.stage,50),source:text(item.source,100),groupId:audienceGroup(item.groupId)});
    return recordset.filter(r=>emailValid(r.email)).map(r=>({email:r.email,firstName:r.firstName.trim().split(/\s+/)[0]||"there"}));
  }
  async list(){
    const {recordsets:[templates,campaigns,sources,groups]}=await this.query(`
      SELECT TemplateId id,ContentJson content FROM dbo.MarketingEmailTemplates ORDER BY UpdatedAt DESC;
      SELECT c.CampaignId id,c.ClientId clientId,c.State state,c.ContentJson content,c.SendAt sendAt,c.UpdatedAt updated,
        stats.* FROM dbo.MarketingEmailCampaigns c OUTER APPLY (
          SELECT COUNT(*) recipients, COUNT(ProviderId) accepted,COUNT(DeliveredAt) delivered,COUNT(OpenedAt) opened,
            COUNT(ClickedAt) clicked,COUNT(CASE WHEN State='Failed' THEN 1 END) failed,
            COUNT(CASE WHEN State='Skipped' THEN 1 END) skipped
          FROM dbo.MarketingEmailRecipients r WHERE r.CampaignId=c.CampaignId
        ) stats ORDER BY c.UpdatedAt DESC;
      SELECT DISTINCT Source source FROM dbo.MarketingContactDirectory ORDER BY Source;
      SELECT g.GroupId id, g.GroupName name,c.AcquisitionName configuration, COUNT(m.ProspectId) members
      FROM dbo.ProspectGroups g JOIN dbo.AIAcquisitionConfigurations c ON c.AIAcquisitionConfigurationId=g.ConfigurationId
      LEFT JOIN dbo.ProspectGroupMembers m ON m.GroupId=g.GroupId GROUP BY g.GroupId,g.GroupName,c.AcquisitionName ORDER BY g.GroupName;`);
    const unpack=({content,...row})=>({...row,item:JSON.parse(content)});
    return {groups,config:this.status,templates:templates.map(unpack),campaigns:campaigns.map(unpack),sources:sources.map(s=>s.source)};
  }
  async action(body){
    const action=body?.action;
    if(action==="audience"){
      const rows=await this.audience(body);
      return {count:rows.length,version:version(rows),sample:rows.slice(0,5)};
    }
    if(action==="contacts"){
      const {recordset}=await this.query(`
        SELECT TOP(50) Name name,Email email,Status stage,Permission permission FROM dbo.MarketingContactDirectory
        WHERE @q='' OR CHARINDEX(@q,Email)>0 OR CHARINDEX(@q,Name)>0 ORDER BY Email`,{q:text(body.q,120)});
      return {contacts:recordset};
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
      await this.send(item,{email:to,firstName:"Alex"},"test-"+randomUUID());
      return {ok:true};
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
          INSERT dbo.MarketingEmailRecipients(CampaignId,Email,FirstName)
            SELECT @id,email,firstName FROM OPENJSON(@recipients) WITH(email nvarchar(320),firstName nvarchar(255));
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
      IF @email IS NOT NULL BEGIN ${preferenceSql} SELECT 1 ok; END COMMIT;`,
      {token,subscribed:false,evidence:"Email unsubscribe"});
    if(!result.recordset?.length)fail("Invalid unsubscribe link.",404);
  }
  async send(item,recipient,key){
    const unsubscribe=recipient.token?this.base+"/api/email-marketing/unsubscribe?token="+recipient.token:"";
    const message=emailBody(item,recipient.firstName,unsubscribe);
    if(!unsubscribe)message.subject="[Test] "+message.subject;
    const payload={...message,from:item.sender+" <"+this.sender+">",replyTo:item.reply,to:recipient.email,
      tags:[{name:"crm_source",value:unsubscribe?"email_marketing":"email_test"}],
      ...(unsubscribe?{headers:{"List-Unsubscribe":"<"+unsubscribe+">","List-Unsubscribe-Post":"List-Unsubscribe=One-Click"}}:{})};
    const result=await this.adapter.getClient().emails.send(payload,{idempotencyKey:"marketing-"+key,signal:AbortSignal.timeout(15000)});
    if(!result.data?.id)fail("Resend did not accept this message. Check the verified sender and sending limits.",422);
    return result.data.id;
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
        OUTPUT inserted.RecipientId id,inserted.CampaignId campaign,inserted.Token token,inserted.Email email,
          inserted.FirstName firstName,inserted.Attempts attempts,inserted.FirstAttempt started;`);
      const recipient=recordset?.[0];
      if(!recipient)return;
      let state="Skipped", provider=null, failure=null;
      const {recordset:[campaign]}=await this.query(`
        SELECT c.ContentJson content FROM dbo.MarketingEmailCampaigns c
        WHERE c.CampaignId=@campaign AND c.State='Sending' AND EXISTS (
          SELECT 1 FROM dbo.MarketingContactDirectory WHERE Email=@email AND Permission='Subscribed')`,
        {campaign:recipient.campaign,email:recipient.email});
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
