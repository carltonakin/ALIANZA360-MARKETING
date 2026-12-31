import {leadProfile} from "../lib/lead-profile.mjs";
import {contactFields,leadContacts} from "../social/lead-contacts.mjs";
import {AcquisitionEmailWorker} from "../social/acquisition-email.mjs";
import {assessReply,replyPrompt} from "../social/email-assistant.mjs";
import {tagNames} from "../social/lead-tags.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {actionIssue,clickedAction,interpretReply,suspectedScan,helpDefaults,helpMessage,temperatures} from "../lib/lead-workflow.mjs";
import {calendlyEvent,LeadWorkflow} from "../social/lead-workflow.mjs";
import {emailBody,contentIssue} from "../lib/email-marketing.mjs";
import {cleanCampaign,EmailMarketingService} from "../social/email-marketing.mjs";
import {buildAcquisitionEmailPayload} from "../social/acquisition-email.mjs";
import {scoreBandForScore} from "../social/intelligence.mjs";

const item=cleanCampaign({...helpDefaults,subject:"Invitation",name:"Example",body:"Hello {{firstName}}",sender:"Test & Co",color:"#123456",
 automate:true,calendlyUrl:"https://calendly.com/team/call",appleUrl:"https://apps.apple.com/us/app/id1234",androidUrl:"https://play.google.com/store/apps/details?id=company.app"});
test("default temperature boundaries qualify at Warm and include Very Hot",()=>{
 assert.deepEqual([19,20,50,80].map(scoreBandForScore),temperatures);
});
test("only the three frozen HTTPS destinations count on original and help messages",()=>{
 assert.equal(contentIssue(item),"");
 for(const msg of [item,helpMessage(item)]){
   const {html,text}=emailBody(msg,"","https://crm.example.invalid/unsub");
   for(const [field,tag] of [["calendlyUrl","Calendly clicked"],["appleUrl","Apple clicked"],["androidUrl","Android clicked"]]){
     assert.equal(clickedAction(msg,item[field]),tag);
     assert.ok(html.includes(item[field])&&text.includes(item[field]));
     assert.equal(clickedAction(msg,item[field]+"/different"),null);
   }
   assert.equal(clickedAction(msg,"https://crm.example.invalid/unsub"),null);
   assert.doesNotMatch(html,/{{/);
 }
 assert.equal(clickedAction({...item,automate:false},item.appleUrl),null);
 assert.match(emailBody(helpMessage(item),"").text,/Hi there/);
 for(const url of ["https://calendly.com.invalid/form","http://calendly.com/user","https://calendly.com/",""]){
   assert.ok(actionIssue({...item,calendlyUrl:url}));
 }
 assert.ok(actionIssue({...item,helpSubject:"{{missing}}"}));
 assert.ok(actionIssue({...item,url:"https://company.test/{{firstName}}"}));
 assert.ok(suspectedScan({click:{userAgent:"Mail preview scanner"}}));
});
test("clear commitments and contextual replies convert, questions and refusals do not",()=>{
 const ask="Can you attend the interview on Friday at 2 PM?";
 for(const text of ["Yes","Yes, I’ll be there Friday at 2 PM.","I will attend the interview."]){
  assert.equal(interpretReply(text,ask).reason,"Interview accepted");
 }
 assert.equal(interpretReply("Yes, I'll download the app today. Please send me the link.").reason,"App download agreed");
 for(const text of ["I will try to attend the interview.","I can ask someone to attend the interview.","I will see whether I can attend the interview.","Maybe next week","I can’t attend the interview.","No, I will not download the app","Can I attend the interview?","Yes","I'll be there","I read your email","Thanks\n> I will attend the interview"]){
   assert.equal(interpretReply(text).reason,undefined);
 }
 assert.equal(interpretReply("I have read your email").read,true);
 assert.equal(interpretReply("I want to unsubscribe").optOut,true);
 assert.equal(interpretReply("Can you tell me more about the interview?").signal,1);
 assert.equal(interpretReply("What times are available?").signal,2);
 assert.equal(interpretReply("Send the booking link").signal,3);
});
test("Calendly authenticates the raw payload, distinguishes a booking from a click, rejects stale requests",()=>{
 const now=Date.now(),t=Math.floor(now/1000),secret="local-test";
 const data=JSON.stringify({event:"invitee.created",payload:{uri:"urn:booking",email:"user@example.invalid",timezone:"America/New_York",scheduled_event:{start_time:"2027-01-01T17:00:00Z"}}});
 const sig="t="+t+",v1="+createHmac("sha256",secret).update(t+"."+data).digest("hex");
 const event=calendlyEvent(data,sig,secret,now);
 assert.equal(event.bookingStatus,"Booked");assert.equal(event.appointment,"2027-01-01T17:00:00.000Z");
 assert.throws(()=>calendlyEvent(data+" ",sig,secret,now),/signature/);
 assert.throws(()=>calendlyEvent(data,sig,secret,now+400000),/timestamp/);
});
test("acquisition messages freeze the configured actions and default to no extra links",()=>{
 const env={RESEND_FROM_EMAIL:"Team <test@example.invalid>",RESEND_REPLY_TO:"reply@example.invalid",CRM_CALENDLY_URL:item.calendlyUrl,CRM_ANDROID_URL:item.androidUrl,CRM_APPLE_URL:item.appleUrl,CRM_MAILING_ADDRESS:"QA address",MARKETING_PUBLIC_URL:"https://crm.example.invalid"};
 const input={env,contactValue:"user@example.invalid",message:"Hello"};
 assert.equal(buildAcquisitionEmailPayload(input).workflow,undefined);
 env.ACQUISITION_HELP_LINKS_ENABLED="true";
 const p=buildAcquisitionEmailPayload(input);
 assert.equal(p.workflow.appleUrl,item.appleUrl);
 assert.ok(p.html.includes(item.androidUrl));assert.doesNotMatch(p.html,/Unsubscribe \(preview\)/);
});
test("verified inbound email uses the new reply and ignores vacation messages",async()=>{
 const email={from:"Jordan <test@example.invalid>",text:"I read your email.\n\nOn Monday someone wrote:\n> I will attend the interview."};
 const workflow=new LeadWorkflow({query:async()=>({recordset:[]}),adapter:{getClient:()=>({emails:{receiving:{get:async()=>({data:email})}}})}});
 workflow.record=async data=>data;
 const event={data:{email_id:"fixture"}};
 assert.equal((await workflow.incoming(event)).kind,"Read confirmed");
 email.headers={"Auto-Submitted":"auto-replied"};
 assert.equal((await workflow.incoming(event)).ignored,true);
});

test("only eligible original opens can supply a help message to the queue",async()=>{
 const row={email:"tester@example.invalid",firstName:"Taylor",campaign:12,isHelp:0,content:JSON.stringify(item)};
 let marketingEvents=0;
 const flow=new LeadWorkflow({
   query:async()=>({recordset:[row]}),
   event:async()=>{marketingEvents++},
 });
 flow.record=async data=>data;
 const event=(type,extra={})=>({type:"email."+type,data:{email_id:"fixture",...extra}});
 const first=await flow.emailEvent(event("opened"),"open-a");
 assert.equal(first.help.subject,item.helpSubject);
 assert.equal(first.help.appleUrl,item.appleUrl);
 assert.equal(first.reason,null);
 const scan=await flow.emailEvent(event("opened",{open:{userAgent:"Scanner"}}),"scanner");
 assert.equal(scan.help,null);
 assert.equal(scan.review,true);
 row.isHelp=1;
 const second=await flow.emailEvent(event("opened"),"open-b");
 assert.equal(second.isHelp,true);
 assert.equal(second.help,null);
 const click=await flow.emailEvent(event("clicked",{click:{link:item.androidUrl}}),"click");
 assert.equal(click.reason,"Android clicked");
 assert.equal(click.help,null);
 assert.equal(marketingEvents,2);
 row.isHelp=0;
 row.content=JSON.stringify({...item,automate:false});
 assert.equal((await flow.emailEvent(event("opened"),"open-c")).help,null);
});
test("a revoked subscription stops a queued help email before provider delivery",async()=>{
 let sent=0,outcome;
 const flow=new LeadWorkflow({
   status:{missing:[]},
   query:async(sql,params)=>{
     if(sql.includes("OUTPUT inserted.Email"))return {recordset:[{
       email:"fixture@example.invalid",original:"outbound",attempts:1,started:new Date(),content:JSON.stringify(item),
     }]};
     if(sql.includes("MarketingContactDirectory"))return {recordset:[]};
     outcome=params;
     return {recordset:[]};
   },
   send:async()=>{sent++},
 });
 await flow.sendHelp();
 assert.equal(sent,0);
 assert.equal(outcome.state,"Skipped");
 assert.equal(outcome.original,"outbound");
});
test("failed sender authentication is held for review and cannot confirm a read or stop outreach",async()=>{
 const flow=new LeadWorkflow({query:async()=>({recordset:[]})});
 flow.record=async data=>data;
 const base={channel:"Email",email:"fixture@example.invalid",review:true,eventKey:"unverified"};
 assert.equal((await flow.reply({...base,detail:"I read your email."})).kind,"Reply");
 assert.equal((await flow.reply({...base,detail:"Unsubscribe"})).optOut,undefined);
 assert.equal((await flow.reply({...base,detail:"I will attend the interview."})).review,true);
});

test("email answers distinguish interest from conversion, stop requests and sensitive questions",()=>{
 const decision={decision:"reply",interest:"hot",message:"Choose a time with the interview button.",reason:"Scheduling"};
 assert.equal(assessReply(decision,"What time can we talk?").rank,2);
 assert.equal(assessReply(decision,"I have a billing complaint").state,"Review");
 assert.equal(assessReply({...decision,message:"Try https://untrusted.invalid"},"More info?").state,"Review");
 assert.equal(assessReply({...decision,decision:"opt_out"},"Please take me off this list").optOut,true);
 assert.equal(assessReply({},"Unknown").state,"Review");
 const prompt=replyPrompt({...item,aiGuidance:"Keep it short"},{companyName:"Sample Co",secret:"not-for-ai"},[
  {incoming:"Is this available?",response:"We have appointments."}],"Email me at user@example.invalid","Sam");
 assert.ok(prompt.includes("Sample Co")&&prompt.includes("Keep it short")&&prompt.includes("We have appointments"));
 assert.doesNotMatch(prompt,/not-for-ai|user@example.invalid/);
});
test("AI reuses the configured default and refuses an ambiguous thread",async()=>{
 const repo={getAiProviderConfigurations:async()=>[{id:1,enabled:true,hasSecret:true},{id:2,enabled:true,hasSecret:true,isDefault:true}]};
 const flow=new LeadWorkflow({repo,query:async()=>({recordset:[{matched:null},{matched:null}]})});
 assert.equal((await flow.assistant.provider()).id,2);
 assert.equal(await flow.assistant.thread("test@example.invalid","<mail@fixture.invalid>","Re: Hi"),null);
});
test("only custom tags are writable, and repeated labels are combined",()=>{
 assert.deepEqual(tagNames(["Partner","Invited","Partner"]),["Partner","Invited"]);
 for(const tag of ["Customer","Source · Instagram","Apple clicked"])assert.throws(()=>tagNames(tag),/automatic/);
});
test("audience preview includes all matching addresses but only eligible unique addresses can be sent to",async()=>{
 const service=new EmailMarketingService({},{});
 service.matching=async()=>[
   {id:1,email:"one@example.invalid",permission:"Subscribed",firstName:"Sam Taylor"},
   {id:2,email:"one@example.invalid",permission:"Subscribed",firstName:"Sam"},
   {id:3,email:"two@example.invalid",permission:"No consent"},
   {id:4,email:"three@example.invalid",permission:"Suppressed"},
   {id:null,email:"four@example.invalid",permission:"Subscribed"},
 ];
 const result=await service.action({action:"audience"});
 assert.equal(result.count,1);assert.equal(result.matched,5);
 assert.deepEqual(result.sample,[{email:"one@example.invalid",firstName:"Sam"}]);
});

test("legacy names and known handles populate only their own channels",()=>{
 const profile=leadProfile({name:"Jamie de la Torre",source:"Instagram",socialUsername:"@shop"});
 assert.equal(profile.firstName,"Jamie");assert.equal(profile.lastName,"de la Torre");
 assert.equal(profile.displayCompany,"@shop");assert.equal(profile.instagram,"@shop");
 assert.equal(profile.x,"");assert.equal(profile.facebook,"");
 assert.equal(leadProfile({source:"Instagram",facebook:"fb",socialUsername:"fb"}).instagram,"");
 assert.equal(leadProfile({source:"X",socialUsername:"@handle"}).x,"@handle");
 const unknown=leadProfile({name:"Instagram user",source:"Instagram",id:"social:12"});
 assert.equal(unknown.name,"Lead #12");assert.equal(unknown.instagram,"");assert.equal(unknown.firstName,"");
 assert.equal(leadProfile({name:"Design Co",company:"Design Co"}).firstName,"");
});
test("additional contact changes are authenticated, scoped to the lead and validated",async()=>{
 assert.throws(()=>contactFields({name:"   "}),/name/);
 assert.throws(()=>contactFields({name:"M",email:"invalid"}),/email/);
 assert.equal(contactFields({name:" B ",email:"B@EXAMPLE.COM"}).email,"b@example.com");
 await assert.rejects(leadContacts({}, {action:"contacts",id:1},null),/Sign in/);
 const user={isActive:true,username:"qa"};
 await assert.rejects(leadContacts({}, {action:"archiveContact",id:1,contactId:2},user),/Refresh/);
 const mail={query:async(sql,params)=>{
  assert.match(sql,/LeadId=@lead AND ContactId=@changed AND Revision=@revision/);
  assert.equal(params.lead,1);assert.equal(params.contact,2);assert.equal(params.revision,4);
  assert.doesNotMatch(sql,/UPDATE dbo.Leads|MarketingEmailRecipients/);
  throw Object.assign(new Error("Contact changed"),{number:53702});
 }};
 await assert.rejects(leadContacts(mail,{action:"saveContact",id:1,contactId:2,name:"Ben",revision:4},user),{statusCode:409});
});
test("marketing retains the primary identity and acquisition delivery stops for a stale address",async()=>{
 const service=new EmailMarketingService({},{});
 assert.deepEqual(await service.audience({},[{id:42,firstName:"Ana",email:"a@example.com",permission:"Subscribed",contacts:[{email:"other@example.com"}]}]),
  [{leadId:42,email:"a@example.com",firstName:"Ana"}]);
 const worker=new AcquisitionEmailWorker({env:{},repository:{isPrimaryAcquisitionEmail:async(id,email)=>{assert.equal(id,3);assert.equal(email,"old@example.com");return false}}});
 await assert.rejects(worker.prepareAttempt({prospectId:3,contactValue:"old@example.com",emailPayload:{to:"old@example.com"}}),{code:"PRIMARY_EMAIL_CHANGED",retryable:false});
});

const signedFixture=()=>{
  const secret=Buffer.from("test-only-credential");
  const env={RESEND_API_KEY:"mock",RESEND_WEBHOOK_SECRET:"whsec_"+secret.toString("base64"),
    RESEND_FROM_EMAIL:"Team <test@example.invalid>",RESEND_REPLY_TO:"replies@example.invalid",MARKETING_PUBLIC_URL:"https://crm.example.invalid"};
  const worker=new AcquisitionEmailWorker({env});
  const mail=new EmailMarketingService({},env);
  const run=(flow,event,valid=true)=>{
    const raw=JSON.stringify(event),id="msg_"+event.type,timestamp=String(Math.floor(Date.now()/1000));
    const signature="v1,"+createHmac("sha256",secret).update(id+"."+timestamp+"."+raw).digest("base64");
    return worker.handleWebhook(valid?raw:raw+" ",{id,timestamp,signature},e=>flow.emailEvent(e,id));
  };
  return {run,mail};
};
test("signed delivery, open, click and inbound webhooks reach the correct marketing activity handlers",async()=>{
  const {mail,run}=signedFixture();
  const updates=[],events=[];
  mail.query=async(sql,params)=>{
    if(sql.includes("SET XACT_ABORT")){updates.push(params.event);return {recordset:[{ok:1}]}}
    if(sql.includes("OUTER APPLY"))return {recordset:[]};
    return {recordset:[{email:"qa@example.invalid",leadId:8,content:JSON.stringify(item),campaign:3}]};
  };
  mail.adapter.getClient=()=>({emails:{receiving:{get:async id=>({data:{from:"qa@example.invalid",message_id:"<"+id+"@example.invalid>",
    headers:{"In-Reply-To":"<original@example.invalid>"},text:"Please tell me more",subject:"Re: Information"}})}}});
  const flow=new LeadWorkflow(mail,{});
  flow.record=async data=>events.push(data);
  const event=kind=>({type:"email."+kind,data:{email_id:kind==="received"?"incoming":"outgoing",tags:{crm_source:"email_marketing"},
    message_id:"<original@example.invalid>",...(kind==="clicked"?{click:{link:item.appleUrl}}:{})}});
  await assert.rejects(run(flow,event("opened"),false),/signature/);
  for(const kind of ["delivered","opened","clicked","received"])await run(flow,event(kind));
  assert.deepEqual(updates,["delivered","opened","clicked"]);
  assert.equal(events[1].help.subject,item.helpSubject);
  assert.equal(events[2].tag,"Apple clicked");
  assert.equal(events[3].evidence.receivedMessageId,"<incoming@example.invalid>");
  assert.equal(events[3].evidence.inReplyTo,"<original@example.invalid>");
  assert.equal(events[3].kind,"Reply");
});
test("signed preview opens and clicks are visible without triggering sales activity or another email",async()=>{
  const {mail,run}=signedFixture();
  const events=[];
  mail.query=async(sql,p)=>{assert.match(sql,/Email test/);events.push(p)};
  const flow=new LeadWorkflow(mail,{});
  flow.record=async()=>assert.fail("A test email must not affect a lead");
  for(const kind of ["delivered","opened","clicked"]){
    await run(flow,{type:"email."+kind,data:{email_id:"test-id",tags:{crm_source:"email_test"},message_id:"<test@example.invalid>"}});
  }
  assert.deepEqual(events.map(e=>e.kind),["delivered","opened","clicked"]);
  assert.ok(events.every(e=>e.provider==="test-id"));
});
test("manual reply delivery works without AI, preserves the thread and uses only staff text",async()=>{
  const {mail}=signedFixture();
  const payloads=[],writes=[];
  const job={id:2,lead:21,mode:"manual",token:"sample",attempts:1,created:new Date(),email:"person@example.invalid",
    subject:"Re: Question",parent:"<mail@example.invalid>",response:"My answer <3",content:null};
  mail.adapter.getClient=()=>({emails:{send:async(payload,opts)=>{payloads.push({payload,opts});return {data:{id:"accepted"}}}}});
  mail.query=async(sql,params)=>{
    if(sql.includes("DECLARE @claim"))return {recordset:[job]};
    if(sql.includes("SELECT 1 ok FROM"))return {recordset:[{ok:true}]};
    writes.push(params);return {recordset:[]};
  };
  const flow=new LeadWorkflow(mail,{});
  await flow.assistant.process();
  assert.equal(payloads.length,1);
  const {payload,opts}=payloads[0];
  assert.equal(payload.to,job.email);assert.equal(payload.text,job.response);assert.equal(payload.html,undefined);
  assert.equal(payload.replyTo,"replies@example.invalid");assert.equal(payload.subject,job.subject);
  assert.equal(payload.headers["Auto-Submitted"],undefined);assert.equal(payload.headers["In-Reply-To"],job.parent);
  assert.equal(payload.headers.References,job.parent);assert.equal(opts.idempotencyKey,"marketing-reply-sample");
  assert.equal(writes[0].sent,"accepted");
});
test("staff sends are bound to inbound event IDs and duplicate or blocked work is rejected",async()=>{
  const {mail}=signedFixture();
  const user={isActive:true,username:"Staff"};
  const body={action:"manualReply",id:10,eventId:15,recipient:"untrusted@example.invalid",response:"Thanks"};
  const calls=[];
  mail.query=async(sql,params)=>{calls.push(params);return {recordset:[{ok:calls.length===1,blocked:calls.length===3}]}};
  const flow=new LeadWorkflow(mail,{});
  await assert.rejects(flow.edit(body,{}),/Sign in/);
  await assert.rejects(flow.edit({...body,response:" "},user),/Enter a reply/);
  await assert.rejects(flow.edit({...body,response:"x".repeat(3001)},user),/3,000/);
  await flow.edit(body,user);
  assert.deepEqual(calls[0],{event:15,lead:10,hold:false,response:"Thanks",actor:"Staff"});
  await assert.rejects(flow.edit(body,user),/already being handled/);
  await assert.rejects(flow.edit(body,user),/primary email/);
});
test("the administrator can inspect receiving and separate tracking settings without exposing unrelated mail",async()=>{
  const {mail}=signedFixture();
  const list=data=>({list:async()=>({data:{data}})});
  mail.adapter.getClient=()=>({emails:{receiving:list([{id:"one",to:["replies@example.invalid"]},{id:"other",to:["private@example.invalid"]}])},
    domains:list([{name:"example.invalid",open_tracking:true,click_tracking:false,capabilities:{receiving:"enabled"}}]),
    webhooks:list([{endpoint:"https://crm.example.invalid/api/acquisition/webhooks/resend",status:"enabled",events:["email.received","email.opened"]}])});
  mail.query=async(sql,params)=>{assert.deepEqual(JSON.parse(params.ids),["one"]);return {recordset:[{recorded:1}]}};
  const flow=new LeadWorkflow(mail,{});
  await assert.rejects(flow.edit({action:"checkReceiving"},{isActive:true,role:"BASIC"}),/administrator/);
  const result=await flow.edit({action:"checkReceiving"},{isActive:true,role:"ADMIN"});
  assert.equal(result.matching,1);assert.equal(result.openTracking,true);assert.equal(result.clickTracking,false);
  assert.equal(result.webhook,"enabled");assert.equal(result.opened,"enabled");assert.equal(result.clicked,"missing");
  assert.doesNotMatch(JSON.stringify(result),/private|whsec_|mock/);
});
