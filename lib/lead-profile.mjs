const clean=value=>typeof value==="string"?value.trim():"";
const placeholder=/^(?:social prospect|instagram (?:user|lead|prospect)|instagram|facebook (?:user|lead|prospect)|unknown|anonymous|unnamed|n\/a|lead #?\d+)$/i;
const comparable=value=>clean(value).replace(/^@+/,"").toLowerCase();

export function splitLeadName(value) {
  const full=clean(value);
  if(!full||placeholder.test(full)||full.includes("@")||/^(?:https?:\/\/|[\d\s()+.-]+$)/i.test(full))
    return {firstName:"",lastName:""};
  const [firstName,...other]=full.split(/\s+/);
  return {firstName,lastName:other.join(" ")};
}

// Use an unambiguous source only. A generic handle from a different platform
// must never populate the lead's Instagram, Facebook or X field.
export function leadProfile(input){
  const source=clean(input.source);
  const original=clean(input.name);
  const social=clean(input.socialUsername);
  const inferred=network=>network==="x"?/^(x|x \/ twitter|twitter)(?: |$)/i.test(source):source.toLowerCase().includes(network);
  const channels={instagram:clean(input.instagram),facebook:clean(input.facebook),x:clean(input.x)};
  for(const network of Object.keys(channels)){
    if(channels[network]||!inferred(network))continue;
    const handle=social||(/^@[a-z0-9._]+$/i.test(original)?original:"");
    if(handle&&!Object.values(channels).some(v=>v&&comparable(v)===comparable(handle)))channels[network]=handle;
  }
  const company=clean(input.company);
  const hasPersonalName=clean(input.firstName)||clean(input.lastName);
  const fromLabel=!hasPersonalName&&original&&comparable(original)!==comparable(company)&&
    !Object.values(channels).some(v=>v&&comparable(v)===comparable(original))?splitLeadName(original):null;
  const firstName=clean(input.firstName)||fromLabel?.firstName||"";
  const lastName=clean(input.lastName)||fromLabel?.lastName||"";
  const person=[firstName,lastName].filter(Boolean).join(" ");
  const knownName=!placeholder.test(original)&&!original.includes("@")?original:"";
  const fallback=channels.instagram||person||knownName||channels.facebook||channels.x||clean(input.email)||clean(input.phone);
  const name=person||company||fallback||(input.id?"Lead #"+String(input.id).replace(/^social:/,""):"");
  return {...channels,firstName,lastName,company,displayCompany:company||fallback||name,name};
}
