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
    utils.book_append_sheet(workbook,utils.aoa_to_sheet([["First Name","Last Name","Business email","Phone","Tags"],["Léa","Chan","TEST@EXAMPLE.COM","0012345678","North;VIP"]]),"Contacts");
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
  assert.deepEqual(accepted[0].groups,["North","VIP"]);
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
