import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../social/dashboard.mjs";
import { cleanCampaign, deliveryTime, EmailMarketingService, validateMessage } from "../social/email-marketing.mjs";
import { contentIssue, emailBody, templates } from "../lib/email-marketing.mjs";
import { AcquisitionEmailWorker } from "../social/acquisition-email.mjs";

const item=cleanCampaign({...templates[4],sender:"Test Team",address:"123 Test Road",reply:"qa@example.invalid",delivery:"now"});
const env={RESEND_API_KEY:"mock",RESEND_FROM_EMAIL:"Team <qa@example.invalid>",RESEND_WEBHOOK_SECRET:"mock",MARKETING_PUBLIC_URL:"https://example.invalid"};
test("UTC chart buckets, conversion totals and stage counts use one cohort",()=>{
  const d=summarize(7,[{age:0,stage:"Customer",n:3},{age:6,stage:"new",n:9},{age:7,stage:"Hot",n:12},{age:14,stage:"New",n:44}],{openValue:10},[],1,"2026-12-28");
  assert.deepEqual(d.current,[9,0,0,0,0,0,3]);
  assert.equal(d.previous[6],12);
  assert.equal(d.stages.Customer,3);
  assert.equal(d.stages.New,9);
  assert.equal(d.stages.Hot,0);
  assert.equal(d.openValue,10);
});
test("email renderer escapes input, personalizes consistently, and rejects unsafe links",()=>{
  const message=emailBody({...item,headline:"<img src=x>",body:"Hello {{firstName}} & team!"},"<Sam>","https://example.invalid/opt-out");
  assert.match(message.text,/Hello <Sam> & team/);
  assert.match(message.html,/Hello &lt;Sam&gt; &amp; team/);
  assert.doesNotMatch(message.html,/<img/);
  assert.match(message.html,/opt-out/);
  assert.match(contentIssue({...item,cta:"Open",url:"javascript:alert(1)"}),/HTTPS/);
  assert.throws(()=>validateMessage({...item,sender:"Team\r\nBCC: another"}),/sender/);
  assert.throws(()=>validateMessage({...item,reply:"a@example.com,b@example.com"}),/reply/);
  assert.equal(contentIssue(item),"");
});
test("campaign scheduling rejects invalid and elapsed times and converts offsets",()=>{
  const now=new Date("2026-12-27T12:00:00Z");
  assert.equal(deliveryTime(item,now),now);
  for(const scheduled of ["","not-a-date","2025-12-25"])assert.throws(()=>deliveryTime({...item,delivery:"later",scheduled},now),/future/);
  assert.equal(deliveryTime({...item,delivery:"later",scheduled:"2026-12-30T16:00:00-05:00"},now).toISOString(),"2026-12-30T21:00:00.000Z");
});
test("delivery is gated on configuration, explicit confirmation and the reviewed audience",async()=>{
  const input={action:"launch",clientId:"e22acdd2-890b-4e18-b4b7-4a31177dbb53",item};
  await assert.rejects(new EmailMarketingService({},{}).action(input),/Configure delivery/);
  const api=new EmailMarketingService({},env);
  assert.doesNotMatch(JSON.stringify(api.status),/mock/);
  await assert.rejects(api.action(input),/Confirm/);
  api.audience=async()=>[];
  await assert.rejects(api.action({...input,confirm:true}),/No subscribed/);
  api.audience=async()=>[{email:"example@example.invalid",firstName:"Sam"}];
  await assert.rejects(api.action({...input,confirm:true,version:"old"}),/audience changed/);
  await assert.rejects(api.unsubscribe("bogus"),/Invalid/);
});
test("one recipient per delivery, unsubscribe headers and stable provider key with a fake transport",async()=>{
  const service=new EmailMarketingService({},env);
  const calls=[];
  service.adapter.getClient=()=>({emails:{send:async(...args)=>{calls.push(args);return {data:{id:"example"}}}}});
  await service.send(item,{email:"test@example.invalid",firstName:"Sam",token:"sample"},"sample");
  const [payload,opts]=calls[0];
  assert.equal(payload.to,"test@example.invalid");
  assert.equal(payload.headers["List-Unsubscribe"],"<https://example.invalid/api/email-marketing/unsubscribe?token=sample>");
  assert.equal(payload.headers["List-Unsubscribe-Post"],"List-Unsubscribe=One-Click");
  assert.equal(opts.idempotencyKey,"marketing-sample");
  assert.deepEqual(payload.tags,[{name:"crm_source",value:"email_marketing"}]);
});
test("only verified marketing events reach the marketing handler",async()=>{
  const worker=new AcquisitionEmailWorker({env,adapter:{verifyWebhook:()=>({type:"email.delivered",data:{tags:{crm_source:"email_marketing"}}})}});
  const result=await worker.handleWebhook("raw",{},event=>event.type);
  assert.equal(result,"email.delivered");
  worker.adapter.verifyWebhook=()=>{throw Error("invalid signature")};
  await assert.rejects(worker.handleWebhook("",{},()=>assert.fail("unexpected event")),/signature/);
});

test("invalid group filters cannot turn into an unrestricted campaign",async()=>{
  assert.equal(cleanCampaign({...item,groupId:42}).groupId,"42");
  assert.equal(cleanCampaign({...item,groupId:""}).groupId,"");
  for(const groupId of [" ",0,"bad",[],{},false,"99999999999"]){
    assert.throws(()=>cleanCampaign({...item,groupId}),/group/);
    await assert.rejects(new EmailMarketingService({},{}).audience({groupId}),/group/);
  }
});
