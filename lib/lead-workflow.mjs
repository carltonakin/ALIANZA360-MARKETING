export const temperatures=["COLD","WARM","HOT","VERY_HOT"];
export const actions=[
  ["calendlyUrl","Choose an interview time","Calendly clicked"],
  ["androidUrl","Get the Android app on Google Play","Android clicked"],
  ["appleUrl","Get the iPhone app on the App Store","Apple clicked"],
];
export const helpDefaults={
  helpSubject:"Can I help you book an interview or get the app?",
  helpBody:"Hi {{firstName}},\n\nIs there anything I can help you with? Choose an interview time that works for you, or get the app directly on your phone.\n\nIf you need help picking a time or installing the app, reply to this email and let me know where you got stuck.\n\nBest,\n{{senderName}}",
};
export function actionIssue(item){
  if(!item.automate)return "";
  const hosts=["calendly.com","play.google.com","apps.apple.com"];
  for(const [i,[key,label]] of actions.entries()){
    try{
      const url=new URL(item[key]);
      if(url.protocol!=="https:"||url.username||url.password||url.port||url.pathname==="/"||
        (url.hostname!==hosts[i]&&!(i===0&&url.hostname.endsWith(".calendly.com")))||
        /[<>{}\s]|\b(?:example|placeholder)\b/i.test(item[key]))throw Error();
    }catch{return "Enter a valid "+hosts[i]+" HTTPS destination for “"+label+"”."}
  }
  if(!item.helpSubject?.trim()||!item.helpBody?.trim()||/[\r\n]/.test(item.helpSubject))return "Enter a follow-up subject and message.";
  for(const value of [item.cta,item.url,item.imageUrl,item.imageAlt,item.address,item.sender,item.reply]){
    if(/[{}]/.test(value||""))return "Replace any unresolved placeholders.";
  }
  for(const value of [item.subject,item.body,item.headline,item.preheader,item.helpSubject,item.helpBody]){
    if(/[{}]/.test(String(value||"").replaceAll("{{firstName}}","").replaceAll("{{senderName}}","")))return "Replace any unresolved placeholders.";
  }
  return "";
}
export function helpMessage(item){
  return {...item,subject:item.helpSubject,headline:"",body:item.helpBody,preheader:"Choose an interview time or get the app.",cta:"",url:"",imageUrl:"",imageAlt:"",videoUrl:""};
}
export function clickedAction(item,url){
  if(!item?.automate||!url||actionIssue(item))return null;
  return actions.find(([key])=>item[key]===url)?.[2]||null;
}
export function suspectedScan(data={}){
  return !!(data.bot||data.is_bot||data.click?.bot||data.open?.bot||
    /bot\b|scanner|preview|prefetch|barracuda|safelinks|proofpoint|mimecast|headless|spider|crawler|urlscan/i.test(data.click?.userAgent||data.open?.userAgent||data.user_agent||""));
}
export function newReply(text){
  return String(text||"").replace(/\r/g,"").split(/^(?:>+|On .{1,500}wrote:\s*$|From:\s+.+|-----Original Message-----|--\s*$|Sent from my )/im)[0].trim().slice(0,6000);
}
export function interpretReply(raw,context=""){
  const s=newReply(raw).toLowerCase().replace(/[’‘]/g,"'").replace(/\s+/g," ");
  if(!s||/^(automatic reply|out of office|delivery status notification|undeliverable|auto.reply)/.test(s))return {};
  if(/\b(?:unsubscribe|stop (?:emailing|contacting|messaging|sending)|do not (?:contact|email|message)|don't (?:contact|email|message)|remove me|opt out)\b|^stop[.! ]*$/.test(s))return {optOut:true};
  const read=/\bi(?:'ve| have)? (?:already )?read (?:your|the|this) (?:email|message|mail)\b/.test(s);
  if(/\b(maybe|might|perhaps|no|not|can't|cannot|won't|didn't|don't|haven't|wouldn't|if|unsure|cancel\w*|reschedul\w*|not yet|later|possibly|never|decline\w*)\b/.test(s))return {review:true};
  const agree=/\bi(?:'ll| will| agree to| can| confirm i(?:'ll| will)| have| already) (?:definitely )?/;
  const positive=/^(?:yes|absolutely|sure|confirmed|ok(?:ay)?)[!., ]*$/i.test(s);
  const appointment=/\bi(?:'ll| will| agree to| can| confirm i(?:'ll| will)| am going to|'m going to) (?:definitely )?(?:attend|join|be (?:there|attending)|come (?:to|in)|make it)\b/;
  const invited=/\b(?:attend|join|meet|come (?:to|in)|make it|available)\b.{0,60}\b(?:interview|appointment)\b/i.test(context);
  const app=/\b(?:download|install)(?:ed)? (?:your |the |this )?app\b/;
  if(!s.includes("?")&&!/\b(?:try|trying|unable|wish|hoping|whether|someone|instead|unless|couldn't)\b/.test(s)){
    if((agree.test(s)&&app.test(s)&&/\bi(?:'ll| will| agree to| have| already) (?:definitely )?(?:download|install)/.test(s))||
       (positive&&/\b(?:will you|would you like to|do you agree to) (?:download|install) (?:the |our )?app\b/i.test(context)))
      return {reason:"App download agreed",read};
    if((appointment.test(s)&&(/\b(interview|appointment)\b/.test(s)||invited))||
       (positive&&invited&&/\b(?:can you|will you|would you|are you)\b/i.test(context))||
       /\bi (?:confirm|accept) (?:my |the |your )?interview\b/.test(s))return {reason:"Interview accepted",read};
  }
  if(positive||s.includes("i'll be there"))return {review:true,read};
  if(/\b(?:booking|scheduling|download|appointment|calendly|app) link\b|send (?:me )?the link/.test(s))return {signal:3,read};
  if(/available (?:times|slots)|what (?:time|day)|availability|requirements|how (?:do|can) i (?:book|register|install)/.test(s))return {signal:2,read};
  if(/tell me|details|learn more|information|interested|interview|pricing|how (?:much|large)|more info|what is|how does/.test(s))return {signal:1,read};
  return read?{read:true}:{review:true};
}
