import {leadProfile} from "../lib/lead-profile.mjs";
import {leadContacts} from "./lead-contacts.mjs";
import {EmailAssistant} from "./email-assistant.mjs";
import {tagAction,importLeads} from "./lead-tags.mjs";
import {randomUUID,createHmac,timingSafeEqual} from "node:crypto";
import {interpretReply,newReply,clickedAction,suspectedScan,temperatures,helpMessage,actionIssue} from "../lib/lead-workflow.mjs";
import {emailValid} from "../lib/email-marketing.mjs";

const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode})};
const str=(v,max=300)=>typeof v==="string"?v.trim().slice(0,max):"";
function id(v){if(!Number.isSafeInteger(Number(v))||Number(v)<1)fail("Select a valid lead.");return Number(v)}
function iso(v){const d=new Date(v||Date.now());if(!Number.isFinite(d.valueOf()))fail("Invalid date.");return d.toISOString()}
export function calendlyEvent(raw,signature,secret,now=Date.now()){
  if(!secret)fail("Calendly is not configured.",503);
  const pairs=String(signature||"").split(",").map(p=>p.trim().split("="));
  const time=pairs.find(p=>p[0]==="t")?.[1];
  if(!/^\d{10}$/.test(time)||Math.abs(now/1000-Number(time))>300)fail("Invalid timestamp.",401);
  const digest=createHmac("sha256",secret).update(time+"."+raw).digest();
  if(!pairs.some(([k,v])=>k==="v1"&&/^[\da-f]{64}$/i.test(v)&&timingSafeEqual(Buffer.from(v,"hex"),digest)))fail("Invalid signature.",401);
  const {event,payload:p,created_at}=JSON.parse(raw);
  if(!["invitee.created","invitee.canceled"].includes(event))return null;
  const email=str(p?.email,254).toLowerCase(),booking=str(p?.uri,300);
  if(!emailValid(email)||!booking)fail("Missing invitee identity.");
  const canceled=event==="invitee.canceled";
  const appointment=p.scheduled_event?.start_time;
  if(!appointment&&!canceled)fail("Missing booking time.");
  return {eventKey:event+":"+booking,email,booking,channel:"Calendly",kind:canceled?"Interview canceled":"Interview booked",
    bookingStatus:canceled?"Canceled":"Booked",appointment:appointment?iso(appointment):null,zone:str(p.timezone,100),
    happened:iso(created_at||p.updated_at),detail:canceled?"Appointment canceled":"Appointment confirmed",
    reason:canceled?null:"Interview booked",review:canceled};
}

export class LeadWorkflow{
  constructor(marketing,env=process.env,ai=null){
    this.mail=marketing;this.env=env;this.query=marketing.query.bind(marketing);
    this.assistant=new EmailAssistant(this,ai);
  }
  async record(event){
    const req=this.mail.repo.request();
    req.input("data",this.mail.repo.sql.NVarChar(this.mail.repo.sql.MAX),JSON.stringify(event));
    try{return (await req.execute("dbo.CrmRecordFlow")).recordset[0]}
    catch(error){if(error.number===53401)fail(error.message,409);throw error}
  }
  async sync(){
    if(this.syncing)return this.syncing;
    this.syncing=this.process().finally(()=>{this.syncing=null});
    return this.syncing;
  }
  async process(){
    const {recordset:batch}=await this.query(`
      IF EXISTS(SELECT 1 FROM dbo.AIAcquisitionProspects p WHERE NOT EXISTS(SELECT 1 FROM dbo.CrmProspectLink x WHERE x.ProspectId=p.AIAcquisitionProspectId))
       OR EXISTS(SELECT 1 FROM dbo.Leads l WHERE NOT EXISTS(SELECT 1 FROM dbo.CrmLeadState w WHERE w.LeadId=l.LeadId))
      BEGIN
       DECLARE @result TABLE (created int,matched int,conflicts int);
       INSERT @result EXEC dbo.CrmLinkProspects @apply=1;
      END;
      SELECT TOP(60) * FROM (
       SELECT CONCAT('social:',s.SocialInteractionId) eventKey,s.LeadId id,s.MessageText detail,s.OccurredAt happened,p.Code channel,
         (SELECT TOP(1) prior.MessageText FROM dbo.SocialInteractions prior WHERE prior.LeadId=s.LeadId AND prior.SocialPlatformId=s.SocialPlatformId
         AND prior.Direction='OUTBOUND' AND prior.ResponseStatus='SENT' AND prior.OccurredAt<=s.OccurredAt
         AND (s.PlatformConversationId IS NULL OR s.PlatformConversationId=prior.PlatformConversationId) ORDER BY prior.OccurredAt DESC) context
       FROM dbo.SocialInteractions s JOIN dbo.SocialPlatforms p ON p.SocialPlatformId=s.SocialPlatformId CROSS JOIN dbo.CrmFlowStart t
       WHERE s.SocialInteractionId>t.SocialId AND s.Direction='INBOUND' AND s.LeadId IS NOT NULL AND p.Code='instagram'
         AND s.InteractionType IN ('DM','DIRECT_MESSAGE','MESSAGE','COMMENT','REPLY','STORY_REPLY') AND NULLIF(s.MessageText,'') IS NOT NULL
       UNION ALL
       SELECT CONCAT('conversation:',c.AIAcquisitionConversationId),COALESCE(c.LeadId,x.LeadId),c.Message,c.OccurredAt,c.Channel,
         (SELECT TOP(1) prior.Message FROM dbo.AIAcquisitionConversations prior WHERE prior.AIAcquisitionProspectId=c.AIAcquisitionProspectId
          AND prior.Channel=c.Channel AND prior.Direction='OUTBOUND' AND prior.OccurredAt<=c.OccurredAt ORDER BY prior.OccurredAt DESC)
       FROM dbo.AIAcquisitionConversations c JOIN dbo.CrmProspectLink x ON x.ProspectId=c.AIAcquisitionProspectId CROSS JOIN dbo.CrmFlowStart t
       WHERE c.AIAcquisitionConversationId>t.ConversationId AND c.Direction='INBOUND' AND c.Channel IN ('EMAIL','INSTAGRAM','INSTAGRAM_DM')
      ) a WHERE NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents e WHERE e.EventKey=a.eventKey) ORDER BY happened`);
    for(const row of batch)await this.reply(row);
  }
  async reply({eventKey,id,email,detail,context,channel,happened,campaign,review=false,mailHeaders}){
    const decision=interpretReply(detail,context);
    if(review)delete decision.optOut;
    if(review||channel.toLowerCase()!=="email")delete decision.read;
    return this.record({eventKey,id,email,campaign,detail:newReply(detail),channel,happened:iso(happened),
      kind:decision.optOut?"Opt-out":decision.read?"Read confirmed":"Reply",...decision,
      review:review||decision.review||false,evidence:{context:str(context,2000),read:decision.read,...mailHeaders}});
  }
  async notices(user){
    const {recordset:[row]}=await this.query("SELECT COUNT(*) notices FROM dbo.CrmLeadState WHERE OwnerName=@user AND SeenAt IS NULL AND (Reason IS NOT NULL OR BookingId IS NOT NULL)",{user:user.username});
    return row;
  }
  async directory(params,user){
    const mode=params.get("view")||"Leads";
    const q=str(params.get("q"),150),source=str(params.get("source"),100),target=params.get("lead")?id(params.get("lead")):0;
    const page=Math.max(1,Math.min(100000,Number.parseInt(params.get("page"))||1));
    const board=mode==="Funnel",tag=str(params.get("tag"),128),stage=str(params.get("stage"),30);
    const {recordsets:[rows,[counts],review,owners,sources,tags,custom]}=await this.query(`
      SELECT d.*,p.Company company,p.FirstName firstName,p.LastName lastName,p.Facebook facebook,p.[X] x,p.SocialUsername socialUsername,p.capturedIg
      INTO #chosen FROM dbo.CrmLeadDirectory d JOIN
        (SELECT l.LeadId,l.Company,l.FirstName,l.LastName,sp.Facebook,sp.[X],l.SocialUsername,sp.Instagram capturedIg FROM dbo.Leads l JOIN dbo.CrmLeadSocialProfiles sp ON sp.LeadId=l.LeadId) p ON p.LeadId=d.id
      WHERE (@mode='Leads' OR (@mode='Customers' AND customer=1) OR (@mode='Funnel' AND stage='Prospect' AND inactive=0))
      AND (@source='' OR source=@source) AND (@target=0 OR d.id=@target) AND (@stage='' OR d.stage=@stage)
      AND (@tag='' OR EXISTS(SELECT 1 FROM dbo.CrmAllTags a WHERE a.LeadId=d.id AND a.Name=@tag))
      AND (@q='' OR CHARINDEX(@q,CONCAT(d.id,' ',d.name,' ',d.email,' ',d.phone,' ',p.capturedIg,' ',p.Company,' ',p.FirstName,' ',p.LastName,' ',p.Facebook,' ',p.[X],' ',p.SocialUsername,' ',d.ownerName,' ',d.source))>0);
      SELECT d.*,recent.detail latest,recent.happened lastEvent,
       (SELECT DISTINCT CASE i.channel WHEN 'email' THEN 'Email' WHEN 'instagram' THEN 'Instagram' WHEN 'facebook' THEN 'Facebook' ELSE 'X' END name
        FROM dbo.CrmIdentityIndex i WHERE i.leadId=d.id AND i.origin<>'C' AND EXISTS(
         SELECT 1 FROM dbo.CrmIdentityIndex j WHERE j.channel=i.channel AND j.normalized=i.normalized AND j.leadId<>i.leadId)
        FOR JSON PATH) duplicateFields,
       (SELECT DISTINCT g.GroupName name FROM dbo.CrmProspectLink x JOIN dbo.ProspectGroupMembers m ON x.ProspectId=m.ProspectId
         JOIN dbo.ProspectGroups g ON g.GroupId=m.GroupId WHERE x.LeadId=d.id FOR JSON PATH) memberships,
       (SELECT e.Name name FROM dbo.CrmAllTags e WHERE e.LeadId=d.id ORDER BY e.Name FOR JSON PATH) tags
      FROM #chosen d OUTER APPLY (SELECT TOP(1) detail,happened FROM (
       SELECT Detail detail,Happened happened FROM dbo.CrmFlowEvents WHERE LeadId=d.id
       UNION ALL SELECT s.MessageText,s.OccurredAt FROM dbo.SocialInteractions s WHERE s.LeadId=d.id
       UNION ALL SELECT c.Message,c.OccurredAt FROM dbo.AIAcquisitionConversations c JOIN dbo.CrmProspectLink x ON x.ProspectId=c.AIAcquisitionProspectId WHERE x.LeadId=d.id
      ) ev ORDER BY happened DESC) recent
      ORDER BY CASE WHEN @mode='Funnel' AND d.dueAt IS NULL THEN 1 ELSE 0 END,
       CASE WHEN @mode='Funnel' THEN d.dueAt END,CASE WHEN @mode='Customers' THEN d.changed END DESC,d.created DESC,d.id DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;
      SELECT COUNT(*) total,(SELECT COUNT(*) FROM dbo.CrmFlowEvents WHERE ReviewStatus='Pending') waiting,
        (SELECT COUNT(*) FROM dbo.CrmLeadState WHERE OwnerName=@user AND SeenAt IS NULL AND (Reason IS NOT NULL OR BookingId IS NOT NULL)) notices FROM #chosen;
      SELECT TOP(100) e.EventId eventId,e.LeadId id,e.Channel channel,e.Kind kind,e.Detail detail,e.Happened happened,e.Email email,
       l.Name name,JSON_VALUE(e.Evidence,'$.context') context FROM dbo.CrmFlowEvents e LEFT JOIN dbo.Leads l ON e.LeadId=l.LeadId
       WHERE e.ReviewStatus='Pending' ORDER BY e.EventId;
      SELECT Username name FROM dbo.AppUsers WHERE IsActive=1 ORDER BY Username;
      SELECT DISTINCT source FROM dbo.CrmLeadDirectory ORDER BY source;
      SELECT Name name FROM dbo.CrmTagOptions ORDER BY Name;
      SELECT Name name FROM dbo.CrmTags ORDER BY Name;
      DROP TABLE #chosen;`,{mode,source,q,tag,stage,target,offset:board?0:(page-1)*50,limit:board?2147483647:50,user:user.username});
    return {rows:rows.map(({capturedIg,...r})=>({...r,...leadProfile({...r,instagram:capturedIg||r.instagram}),id:Number(r.id),duplicateFields:JSON.parse(r.duplicateFields||"[]").map(v=>v.name),memberships:JSON.parse(r.memberships||"[]").map(g=>g.name),tags:JSON.parse(r.tags||"[]").map(t=>t.name)})),
      ...counts,tags:tags.map(t=>t.name),custom:custom.map(t=>t.name),owners:owners.map(o=>o.name),sources:sources.map(s=>s.source),review,user:user.username,admin:user.role==="ADMIN"};
  }
  async history(lead,user){
    const {recordsets:[events,[stats],queue]}=await this.query(`
      UPDATE dbo.CrmLeadState SET SeenAt=SYSUTCDATETIME() WHERE LeadId=@id AND OwnerName=@user;
      SELECT h.*,c.ContentJson campaignContent,e.Email senderEmail,JSON_VALUE(e.Evidence,'$.subject') subject,
       JSON_VALUE(e.Evidence,'$.senderCheckRequired') senderCheckRequired,
       j.State replyState,j.Mode replyMode,j.Explanation replyNote,j.Reviewer reviewer,
       CASE WHEN j.State='Review' THEN j.Response END draft FROM (
        SELECT e.Kind kind,e.Channel channel,e.Detail detail,e.Happened happened,e.BeforeState beforeState,e.AfterState afterState,e.Actor actor,
         e.CampaignId campaign,e.IsHelp isHelp,e.Tag tag,e.ReviewStatus review,
         CASE WHEN e.Channel='Email' AND e.EventKey LIKE 'inbound:%' AND e.Kind IN ('Reply','Read confirmed') THEN e.EventId END eventId
         FROM dbo.CrmFlowEvents e WHERE e.LeadId=@id
        UNION ALL SELECT s.InteractionType,p.Code,s.MessageText,s.OccurredAt,NULL,NULL,s.Direction,NULL,0,NULL,NULL,NULL
         FROM dbo.SocialInteractions s JOIN dbo.SocialPlatforms p ON p.SocialPlatformId=s.SocialPlatformId WHERE s.LeadId=@id
         AND NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents WHERE EventKey=CONCAT('social:',s.SocialInteractionId))
        UNION ALL SELECT a.Channel,'Acquisition',a.Message,a.OccurredAt,NULL,NULL,a.Direction,NULL,0,NULL,NULL,NULL
         FROM dbo.AIAcquisitionConversations a JOIN dbo.CrmProspectLink x ON x.ProspectId=a.AIAcquisitionProspectId WHERE x.LeadId=@id
         AND NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents WHERE EventKey=CONCAT('conversation:',a.AIAcquisitionConversationId))
        UNION ALL SELECT r.Routine,'CRM',r.SourceDetail,r.OccurredAt,NULL,NULL,NULL,NULL,0,NULL,NULL,NULL FROM dbo.LeadRoutineEvents r WHERE r.LeadId=@id
      ) h LEFT JOIN dbo.MarketingEmailCampaigns c ON c.CampaignId=h.campaign
       LEFT JOIN dbo.CrmFlowEvents e ON e.EventId=h.eventId
       LEFT JOIN dbo.CrmEmailReplies j ON j.InboundKey=e.EventKey ORDER BY h.happened DESC;
      SELECT COUNT(CASE WHEN Kind='opened' THEN 1 END) opens,MIN(CASE WHEN Kind='opened' THEN Happened END) firstOpen,
        MAX(CASE WHEN Kind='opened' THEN Happened END) lastOpen,COUNT(CASE WHEN Kind='clicked' THEN 1 END) clicks,
        MAX(CASE WHEN Kind='Read confirmed' AND Channel='Email' THEN Happened END) readAt FROM dbo.CrmFlowEvents WHERE LeadId=@id;
      SELECT State state,Reason reason,Updated updated,JSON_VALUE(ContentJson,'$.name') campaign FROM dbo.CrmHelpQueue WHERE LeadId=@id ORDER BY Updated DESC;`,{id:id(lead),user:user.username});
    return {canReply:!this.mail.status?.missing?.length,events:events.map(({campaignContent,...event})=>({...event,campaign:campaignContent?JSON.parse(campaignContent).name:""})),stats,queue};
  }
  async edit(body,user){
    const action=body.action;
    if(action==="checkIdentities"){
      if(!user?.isActive)fail("Sign in to check lead details.",401);
      const contact=body.forContact===true;
      const {recordset}=await this.query(`SELECT DISTINCT channel,leadId,
        CASE WHEN origin='C' THEN 'contact' ELSE 'lead' END ownerType
        FROM dbo.CrmIdentityMatches(@email,@ig,@fb,@x,@lead,@contact) ORDER BY channel,leadId`,
        {email:str(body.email,320),ig:str(body.instagram,500),fb:str(body.facebook,500),x:str(body.x,500),
          lead:!contact&&body.id?id(body.id):null,contact:contact&&body.contactId?id(body.contactId):null});
      return {conflicts:recordset};
    }
    if(["contacts","saveContact","archiveContact"].includes(action))return leadContacts(this.mail,body,user);
    if(action==="assistantInbox")return this.assistant.inbox(user);
    if(action==="checkReceiving")return this.assistant.checkReceiving(user);
    if(["manualReply","holdReply"].includes(action))return this.assistant.manual(body,user);
    if(["approveReply","dismissReply"].includes(action))return this.assistant.review(body,user);
    if(["createTag","removeTag"].includes(action))return tagAction(this.mail,body);
    if(["reviewLeads","importLeads"].includes(action))return importLeads(this.mail,body);
    if(!["edit","undo","resolve","dismiss","convert"].includes(action))fail("Unknown update.");
    if(action==="undo"&&user.role!=="ADMIN")fail("An administrator can undo conversions.",403);
    const data={action,actor:user.username,channel:"CRM",eventKey:"manual:"+randomUUID(),kind:"Manual update",
      detail:str(body.detail)||"Updated lead",happened:new Date().toISOString()};
    if(action==="resolve"||action==="dismiss"){
      data.reviewId=id(body.reviewId);data.kind=action==="resolve"?"Review resolved":"Review dismissed";
      if(body.id)data.id=id(body.id);
      if(action==="resolve"&&["Interview accepted","App download agreed","Calendly clicked","Apple clicked","Android clicked"].includes(body.reason)){
        data.reason=body.reason;if(data.reason.endsWith("clicked"))data.tag=data.reason;
      }
      if(action==="resolve"&&body.reason==="Warm")data.signal=1;
    }else{
      data.id=id(body.id);
      if(!Number.isInteger(body.revision)||body.revision<0)fail("Refresh this lead before editing.");
      data.revision=body.revision;
      if(action==="undo"){data.kind="Conversion undone";data.undo=true}
      if(action==="convert"){data.kind="Manual conversion";data.reason=str(body.reason,100)||"Manually confirmed"}
      if(action==="edit"){
        if(body.temperature!==undefined){
          if(![...temperatures,"AUTO"].includes(body.temperature))fail("Choose a valid interest level.");
          data.signal=temperatures.indexOf(body.temperature);
        }
        for(const [key,max] of [["notes",4000],["ownerName",128],["nextAction",300]])if(key in body)data[key]=str(body[key],max);
        if("dueAt" in body)data.dueAt=body.dueAt?iso(body.dueAt):"";
        data.detail=[body.temperature==="AUTO"?"Automatic scoring resumed":body.temperature, data.ownerName,data.nextAction,data.notes].filter(Boolean).join(" · ")||"Lead updated";
      }
    }
    return this.record(data);
  }
  async incoming(event){
    const provider=str(event.data?.email_id,255);
    if(!provider)fail("Missing received email ID.");
    const result=await this.mail.adapter.getClient().emails.receiving.get(provider);
    if(!result?.data)fail("Cannot retrieve received email yet.",503);
    const msg=result.data,headers=Object.fromEntries(Object.entries(msg.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
    const sender=str(msg.from,500);
    const email=(sender.match(/<([^<>]+)>$/)?.[1]||sender).toLowerCase();
    if(!emailValid(email)||/^(mailer-daemon|postmaster)@/i.test(email)||
       (headers["auto-submitted"]&&headers["auto-submitted"]!=="no")||
       /^(automatic reply|out of office|undeliverable|auto.reply|delivery status notification)/i.test(msg.subject||""))return {ignored:true};
    const detail=newReply(msg.text||String(msg.html||"").split(/<blockquote|class=["']gmail_quote/i)[0]
      .replace(/<br\s*\/?>|<\/p>/gi,"\n").replace(/<[^>]*>/g," ").replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g," "));
    if(!detail)return {ignored:true};
    const failedAuth=/\b(?:dmarc|spf|dkim)=fail\b/i.test(headers["authentication-results"]||"");
    const parent=str(headers["in-reply-to"],500);
    const subject=str(msg.subject||event.data.subject,240).replace(/[\r\n]/g," ");
    const parentId=str(msg.message_id||headers["message-id"]||event.data.message_id,500);
    const thread=/^(?:re\s*:\s*)*\[Test\]/i.test(subject)?null:await this.assistant.thread(email,parent,subject);
    const key="inbound:"+provider;
    const recorded=await this.reply({eventKey:key,email,channel:"Email",detail,context:thread?.matched?thread.question:"",
      campaign:thread?.campaign,review:failedAuth,happened:event.created_at,mailHeaders:{subject,receivedMessageId:parentId,inReplyTo:parent,senderCheckRequired:failedAuth}});
    if(thread&&!failedAuth){
      const verified=/\bdmarc=pass\b/i.test(headers["authentication-results"]||"");
      await this.assistant.enqueue({key,thread,email,detail,parent:parentId,subject,
        verified:verified&&!!parent&&!headers["list-id"]&&!/bulk|list|junk/i.test(headers.precedence||"")});
    }
    return recorded;
  }
  async emailEvent(event,webhookId,acquisition=false){
    if(event.type==="email.received")return this.incoming(event);
    const provider=str(event.data?.email_id,255),kind=str(event.type,60).replace(/^email\./,"");
    if(!provider||!webhookId)fail("Missing signed delivery identifier.");
    if(event.data?.tags?.crm_source==="email_test")return this.mail.testEvent(event,webhookId);
    const {recordset:[row]}=await this.query(`
       SELECT r.Email email,r.FirstName firstName,r.CampaignId campaign,c.ContentJson content,0 isHelp,r.LeadId leadId,r.FirstAttempt started,NULL aiReply,NULL replyMode,NULL replySubject
       FROM dbo.MarketingEmailRecipients r JOIN dbo.MarketingEmailCampaigns c ON c.CampaignId=r.CampaignId WHERE r.ProviderId=@provider
       UNION ALL SELECT h.Email,h.FirstName,h.CampaignId,h.ContentJson,1,h.LeadId,h.Created,NULL,NULL,NULL FROM dbo.CrmHelpQueue h WHERE h.ProviderId=@provider
       UNION ALL SELECT j.Email,j.FirstName,j.CampaignId,c.ContentJson,0,j.LeadId,j.Created,j.Response,j.Mode,j.Subject
       FROM dbo.CrmEmailReplies j LEFT JOIN dbo.MarketingEmailCampaigns c ON j.CampaignId=c.CampaignId WHERE j.ProviderId=@provider
       UNION ALL SELECT a.ContactValue,p.ContactName,NULL,JSON_QUERY(a.EmailPayloadJson,'$.workflow'),0,x.LeadId,a.CreatedAt,NULL,NULL,NULL
       FROM dbo.AIAcquisitionContactAttempts a JOIN dbo.AIAcquisitionProspects p ON a.AIAcquisitionProspectId=p.AIAcquisitionProspectId
       LEFT JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId
       WHERE a.Channel='EMAIL' AND a.ExternalMessageId=@provider AND @acquisition=1`,{provider,acquisition});
    if(!row)fail("Message has not been linked yet.",503);
    if(!acquisition&&!row.isHelp&&!row.aiReply&&kind!=="sent")await this.mail.event(event);
    const item=JSON.parse(row.content||"{}");
    const destination=kind==="clicked"?str(event.data.click?.link,3000):"";
    const tag=clickedAction(item,destination);
    const scan=suspectedScan(event.data);
    const help=kind==="opened"&&!scan&&!row.isHelp&&!row.aiReply&&item.automate&&!actionIssue(item)?helpMessage(item):null;
    if((row.isHelp||row.aiReply)&&["suppressed","bounced","complained"].includes(kind)){
      await this.mail.unsubscribe((await this.query("SELECT Token token FROM dbo.CrmHelpQueue WHERE ProviderId=@provider UNION ALL SELECT Token FROM dbo.CrmEmailReplies WHERE ProviderId=@provider",{provider})).recordset[0].token);
    }
    return this.record({eventKey:"resend:"+webhookId,provider,kind,email:row.email.toLowerCase(),firstName:row.firstName,
      id:row.leadId,channel:"Email",campaign:row.campaign,isHelp:!!row.isHelp,
      happened:iso(event.data.click?.timestamp||event.created_at),detail:[row.replyMode==="manual"?"Manual reply":row.aiReply?"Assistant reply":"",scan?"Possible automated activity, held for review":"",tag,destination||row.replySubject||item.subject||kind].filter(Boolean).join(" · "),
      reason:tag,tag,help,review:scan&&(kind==="clicked"||kind==="opened"),
      evidence:{manual:row.replyMode==="manual",messageId:str(event.data.message_id,500),question:str(row.aiReply||item.body,2500),link:destination,scan}});
  }
  async sendHelp(){
    if(this.mail.status.missing.length||this.sending)return;
    this.sending=true;
    try{
      const {recordset:[job]}=await this.query(`;WITH job AS (
       SELECT TOP(1) * FROM dbo.CrmHelpQueue WITH(UPDLOCK,READPAST,ROWLOCK)
       WHERE State IN ('Queued','Sending') AND (NextAttempt IS NULL OR NextAttempt<=SYSUTCDATETIME()) ORDER BY Created
       ) UPDATE job SET State='Sending',Updated=SYSUTCDATETIME(),NextAttempt=DATEADD(minute,5,SYSUTCDATETIME()),Attempts=Attempts+1
       OUTPUT inserted.Email email,inserted.FirstName firstName,inserted.Token token,inserted.LeadId leadId,inserted.OriginalId original,inserted.ContentJson content,
        inserted.Attempts attempts,inserted.Created started;`);
      if(!job)return;
      const {recordset:[allowed]}=await this.query(`SELECT 1 allowed FROM dbo.MarketingContactDirectory
       WHERE Email=@email AND Permission='Subscribed'
       AND EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@lead AND LOWER(LTRIM(RTRIM(Email)))=@email)
       AND NOT EXISTS(SELECT 1 FROM dbo.CrmFlowEvents
        WHERE Email=@email AND Kind IN ('bounced','complained','suppressed','Opt-out'))`,{email:job.email,lead:job.leadId});
      let state="Skipped",reason="Email permission unavailable",provider=null;
      if(allowed){
        if(job.attempts>3||Date.now()-new Date(job.started).getTime()>23*3600000){state="Failed";reason="Delivery retry window expired"}
        else try{
          provider=await this.mail.send(JSON.parse(job.content),job,"help-"+job.token);
          state="Sent";reason=null;
        }catch{state=job.attempts>=3?"Failed":"Queued";reason="Provider request failed"}
      }
      await this.query(`UPDATE dbo.CrmHelpQueue SET State=@state,Reason=@reason,ProviderId=@provider,Updated=SYSUTCDATETIME(),
       NextAttempt=DATEADD(minute,Attempts,SYSUTCDATETIME()) WHERE OriginalId=@original AND Attempts=@attempts AND State='Sending'`,
       {state,reason,provider,original:job.original,attempts:job.attempts});
    }finally{this.sending=false}
  }
  start(){
    if(this.timer||typeof this.mail.repo?.request!=="function")return;
    const run=()=>this.sync().catch(e=>console.error("Lead intake unavailable",e.number||e.code||"check migration 034"));
    run();this.timer=setInterval(run,30000);this.timer.unref();
    this.assistantTimer=setInterval(()=>this.assistant.process().catch(()=>console.error("Email assistant unavailable")),5000);
    this.assistantTimer.unref();
    this.helpTimer=setInterval(()=>this.sendHelp().catch(()=>console.error("Email follow-up queue unavailable")),5000);this.helpTimer.unref();
  }
  stop(){clearInterval(this.assistantTimer);clearInterval(this.timer);clearInterval(this.helpTimer)}
}
