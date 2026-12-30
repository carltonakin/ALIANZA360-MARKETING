export const templates = [
  {name:"Welcome",subject:"Welcome, {{firstName}}!",preheader:"Here’s how to get started.",headline:"We’re glad you’re here.",body:"Hi {{firstName}},\n\nThanks for joining us. We’ll share helpful ideas, upcoming events and occasional updates.\n\nWhat would you like to learn first? Just reply to this email.",cta:"Get started",url:"",color:"#6338d5"},
  {name:"Newsletter",subject:"Your monthly update",preheader:"A quick recap of what’s new.",headline:"This month’s highlights",body:"Hi {{firstName}},\n\nThis month we’ve collected our most useful tips and resources in one place. Take a look and let us know which idea you’ll try first.",cta:"Read the update",url:"",color:"#126798"},
  {name:"Webinar invitation",subject:"You’re invited to our next webinar",preheader:"Join our live session and bring your questions.",headline:"Save your seat",body:"Hi {{firstName}},\n\nJoin us for a live walkthrough and a Q&A with our team. Follow the link to see the date, time and registration details.",cta:"Register now",url:"",color:"#137564"},
  {name:"Special offer",subject:"A special offer for our subscribers",preheader:"See your subscriber benefits.",headline:"A little extra for you",body:"Hi {{firstName}},\n\nThank you for being part of our community. We’ve put together an exclusive offer for our subscribers. See the details and terms below.",cta:"Explore the offer",url:"",color:"#ac4331"},
  {name:"Follow-up",subject:"Any questions, {{firstName}}?",preheader:"Our team is here to help.",headline:"Let’s stay in touch",body:"Hi {{firstName}},\n\nThanks for your interest. Is there anything we can clarify for you? Reply with your questions and our team will get back to you.",cta:"",url:"",color:"#34385f"},
  {name:"Blank email",subject:"",preheader:"",headline:"",body:"",cta:"",url:"",color:"#6338d5"},
];
export const emailValid = (email="") => /^[a-z0-9!#$%&'*+/=?^_{}|~-]+(?:\.[a-z0-9!#$%&'*+/=?^_{}|~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email) && email.length<=254;
export function httpsUrl(value) {
  try { const url=new URL(value);return url.protocol==="https:" && !url.username && !url.password; } catch { return false; }
}
export function contentIssue(item) {
  if(!item.subject.trim() || !item.body.trim()) return "Enter a subject line and message.";
  if(/[\r\n]/.test(item.subject))return "Use a single line for the subject.";
  if(item.imageUrl && !httpsUrl(item.imageUrl))return "Use an HTTPS address for your email image.";
  if(item.cta.trim() || item.url.trim()) {
    if(!item.cta.trim() || !httpsUrl(item.url))return "Add a button label and an HTTPS link, or leave both blank.";
  }
  if(!/^#[0-9a-f]{6}$/i.test(item.color))return "Choose an accent color.";
  return "";
}
export function personalize(value,firstName="there"){
  return (value||"").replaceAll("{{firstName}}",()=>firstName||"there");
}
const escapeText = value=>String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
export function emailBody(item,firstName,unsubscribe=""){
  const asText = value=>personalize(value,firstName);
  const html = value=>escapeText(asText(value)).replaceAll("\n","<br>");
  const button=item.cta && httpsUrl(item.url);
  const footer=unsubscribe?' <a style="color:#635e77" href="'+escapeText(unsubscribe)+'">Unsubscribe</a>':" · Unsubscribe (preview)";
  const accent=/^#[0-9a-f]{6}$/i.test(item.color)?item.color:"#6338d5";
  return {
    subject:asText(item.subject).replace(/[\r\n]+/g," "),
    text:[asText(item.headline),asText(item.body),button?item.cta+" "+item.url:"",item.address,unsubscribe?"Unsubscribe "+unsubscribe:""].filter(Boolean).join("\n\n"),
    html:'<div style="display:none;max-height:0;overflow:hidden">'+html(item.preheader)+'</div>'+
      '<div style="font:16px/1.6 Arial,sans-serif;color:#25263d;max-width:580px;margin:auto;border-top:5px solid '+accent+';padding:28px;overflow-wrap:anywhere">'+
      '<b style="color:'+accent+'">'+escapeText(item.sender||"")+'</b>'+
      (httpsUrl(item.imageUrl)?'<img src="'+escapeText(item.imageUrl)+'" alt="'+escapeText(item.imageAlt||"")+'" width="524" style="display:block;width:100%;height:auto;margin:16px 0;border-radius:8px">':"")+
      (item.headline?'<h1 style="font-size:26px;line-height:1.2">'+html(item.headline)+'</h1>':"")+
      '<p>'+html(item.body)+'</p>'+
      (button?'<p style="margin:26px 0"><a style="display:inline-block;text-decoration:none;color:white;background:'+accent+';padding:11px 20px;border-radius:7px" href="'+escapeText(item.url)+'">'+escapeText(item.cta)+'</a></p>':"")+
      '<div style="border-top:1px solid #e5e4ee;margin-top:28px;padding-top:16px;color:#68687b;font-size:13px">'+escapeText(item.address||"")+footer+'</div></div>'
  };
}
