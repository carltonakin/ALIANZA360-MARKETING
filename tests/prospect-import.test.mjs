import assert from "node:assert/strict";
import test from "node:test";
import { utils,write } from "xlsx";
import { mapRows, prepareRows, suggestMapping, groupNames } from "../lib/prospect-import.mjs";
import { readProspectFile } from "../lib/prospect-workbook.mjs";
import { landingEmail } from "../lib/landing-email.mjs";
import { emailBody,contentIssue } from "../lib/email-marketing.mjs";
import { cleanCampaign } from "../social/email-marketing.mjs";

for(const type of ["xls","xlsx"]){
  test("imports a selected "+type+" worksheet and maps names, phones and groups",()=>{
    const workbook=utils.book_new();
    utils.book_append_sheet(workbook,utils.aoa_to_sheet([["Info"]]),"Read me");
    utils.book_append_sheet(workbook,utils.aoa_to_sheet([["First Name","Last Name","Business email","Phone","Groups","Tags"],["Léa","Chan","TEST@EXAMPLE.COM","0012345678","North;VIP","Webinar;Travel"]]),"Contacts");
    const data=write(workbook,{type:"buffer",bookType:type});
    const sheet=readProspectFile(data,"import."+type,"Contacts");
    assert.equal(sheet.name,"Contacts");
    assert.equal(sheet.names.length,2);
    const records=prepareRows(mapRows(sheet.rows,suggestMapping(sheet.headers)),["January","vip"]);
    assert.equal(records.accepted.length,1);
    const row=records.accepted[0];
    assert.equal(row.contactName,"Léa Chan");
    assert.equal(row.email,"test@example.com");
    assert.equal(row.phone,"0012345678");
    assert.deepEqual(row.groups,["January","VIP","North"]);
    assert.deepEqual(row.tags,["Webinar","Travel"]);
  });
}
test("CSV keeps quoted commas, newlines and leading zeros and rejects invalid addresses",()=>{
  const sheet=readProspectFile(Buffer.from('\uFEFFCompany,Email,Phone,Group,Location\r\n"Demo, Inc",test@example.org,0012345678,"A, B","Main\nStreet"\r\nBad,noemail,00123456,,\r\n'),"list.csv");
  const records=prepareRows(mapRows(sheet.rows,suggestMapping(sheet.headers)));
  assert.equal(records.accepted[0].companyName,"Demo, Inc");
  assert.equal(records.accepted[0].location,"Main\nStreet");
  assert.equal(records.accepted[0].phone,"0012345678");
  assert.deepEqual(records.accepted[0].groups,["A","B"]);
  assert.equal(records.issues.length,1);
});
test("the most restrictive consent wins on duplicates and membership never implies permission",()=>{
  const {accepted,issues}=prepareRows([
    {email:"person@EXAMPLE.org",consentStatus:"GRANTED",groups:"North"},
    {email:"person@example.org",optedOut:"YES",groups:"VIP"},
    {email:"test@example.org",consentStatus:"OPT_IN"},
  ]);
  assert.equal(issues.length,1);
  assert.equal(accepted.length,2);
  assert.deepEqual(accepted[0].groups,["North"]);
  assert.match(issues[0].reason,/Duplicate email address.*rejected/);
  assert.equal(accepted[0].optedOut,true);
  assert.equal(accepted[1].consentStatus,"");
  assert.throws(()=>groupNames("a".repeat(81)),/80/);
  assert.throws(()=>prepareRows(Array(1001).fill({name:"Test"})),/1,000/);
});
test("worksheet limits are checked before accepting partial output",()=>{
  const file=Buffer.from("Name,Email\n"+"test,test@example.invalid\n".repeat(1001));
  assert.match(readProspectFile(file,"prospects.csv").warning,/1,000/);
  assert.throws(()=>readProspectFile(file,"not-a-list.pdf"),/CSV/);
});
test("a published landing page is copied as an editable, safe email, without interactive blocks",()=>{
  const page={title:"Event",status:"published",slug:"winter",blocks:[
    {id:"h",type:"HERO",enabled:true,sortOrder:0,config:{headline:"Winter event",body:"Welcome {{firstName}}"}},
    {id:"p",type:"TEXT",enabled:true,sortOrder:1,config:{heading:"This week",body:"Join us for a Q&A."}},
    {id:"n",type:"TEXT",enabled:false,sortOrder:2,config:{body:"Hidden"}},
    {id:"i",type:"IMAGE",enabled:true,sortOrder:3,config:{url:"https://res.cloudinary.com/qa/image/upload/pic.jpg",alt:"Picture",cloudinaryPublicId:"pic",cloudinaryAssetId:"a"}},
    {id:"f",type:"REGISTRATION_FORM",enabled:true,sortOrder:4,config:{}}
  ]};
  const design=landingEmail(page,"https://crm.example.org");
  assert.equal(design.url,"https://crm.example.org/landing/winter");
  assert.equal(design.cta,"Register now");
  assert.equal(contentIssue(design),"");
  assert.equal(cleanCampaign(design).imageUrl,design.imageUrl);
  const {html}=emailBody(design,"Jordan");
  assert.match(html,/Winter event/);
  assert.match(html,/Welcome Jordan/);
  assert.match(html,/pic.jpg/);
  assert.match(html,/Q&amp;A/);
  assert.doesNotMatch(html,/Hidden|<form|<video|<script/);
  assert.equal(landingEmail({...page,status:"draft"},"https://crm.example.org").url,"");
  assert.equal(page.blocks[0].config.body,"Welcome {{firstName}}");
});

test("enabled landing video and social buttons survive template save and rendering",()=>{
 const videoUrl="https://www.youtube.com/watch?v=abcdefghijk";
 const page={title:"Watch our story",status:"published",slug:"story",blocks:[
  {id:"hero",type:"HERO",enabled:true,sortOrder:0,config:{headline:"Hello",body:"See our work"}},
  {id:"clip",type:"VIDEO",enabled:true,sortOrder:1,config:{videoSourceType:"EXTERNAL_URL",videoUrl}},
  {id:"social",type:"SOCIAL_HANDLES",enabled:true,sortOrder:2,config:{instagram:"https://www.instagram.com/fixture"}},
 ]};
 const design=landingEmail(page,"https://crm.example.org");
 assert.equal(design.videoUrl,videoUrl);
 const saved=cleanCampaign({...design,linkedinUrl:"https://www.linkedin.com/company/fixture"});
 assert.equal(contentIssue(saved),"");
 const rendered=emailBody(saved,"Alex");
 for(const key of ["videoUrl","instagramUrl","linkedinUrl"]){
  assert.ok(rendered.html.includes(saved[key])&&rendered.text.includes(saved[key]));
 }
 assert.match(rendered.html,/Watch video/);assert.doesNotMatch(rendered.html,/<script|<iframe/);
 assert.ok(contentIssue({...saved,facebookUrl:"javascript:invalid"}));
 page.blocks[1].enabled=false;
 assert.equal(landingEmail(page,"https://crm.example.org").videoUrl,"");
});

test("same-file identity clashes reject the later row and cannot add tags or groups",()=>{
 const batch=prepareRows([
   {line:2,companyName:"Example",email:"lead@example.com",instagram:"@Shop",facebook:"Page",x:"news",tags:"First"},
   {line:3,email:"LEAD@example.com",tags:"Ignored"},
   {line:4,email:"a@example.org",instagram:"https://www.instagram.com/SHOP/?igsh=x",groups:"Ignored"},
   {line:5,email:"b@example.org",facebook:"https://m.facebook.com/page/"},
   {line:6,email:"c@example.org",x:"twitter.com/News/status/123"},
   {line:7,email:"d@example.org",x:"@Shop"},
 ],[],true);
 assert.deepEqual(batch.accepted.map(r=>r.line),[2,7]);
 assert.deepEqual(batch.accepted[0].tags,["First"]);
 assert.deepEqual(batch.accepted[0].groups,[]);
 assert.deepEqual(batch.issues.map(r=>r.line),[3,4,5,6]);
 for(const issue of batch.issues)assert.match(issue.reason,/Duplicate .*row 2.*rejected/);
});
