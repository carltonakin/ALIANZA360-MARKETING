// Keep normalization aligned with dbo.CrmIdentityKey in migration 038.
const hosts={instagram:["instagram.com","instagr.am"],facebook:["facebook.com","fb.com","fb.me"],x:["x.com","twitter.com"]};
export const identityLabels={email:"email address",instagram:"Instagram handle",facebook:"Facebook handle",x:"X handle"};
export function identityValue(channel,input){
  const raw=String(input??"").trim().toLowerCase();
  if(channel==="email")return raw.replace(/^mailto:/,"");
  if(!hosts[channel])return "";
  let value=raw.replace(/^(?:https?:)?\/\//,"");
  const slash=value.indexOf("/");
  const host=value.slice(0,slash).replace(/^(?:www\.|m\.|mobile\.)/,"");
  if(slash>0&&hosts[channel].includes(host))value=value.slice(slash+1);
  if(channel==="facebook")value=value.replace(/^profile\.php\?id=/,"");
  if(channel==="instagram")value=value.replace(/^_u\//,"");
  return value.replace(/^[@/]+/,"").split(/[/?#&]/)[0].trim();
}

export function identityKeys(input){
  return Object.keys(identityLabels).flatMap(channel=>{
    const value=identityValue(channel,input[channel]);
    return value?[channel+":"+value]:[];
  });
}
export function duplicateError(channel){
  return Object.assign(new Error("Duplicate "+identityLabels[channel]+". This value already belongs to another record."),{statusCode:409});
}
