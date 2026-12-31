import { resolveLandingPageBlocks } from "./landing-page-studio.mjs";
import { httpsUrl } from "./email-marketing.mjs";

// Send recipients to the watch page instead of the embedded autoplay player.
export function emailVideoLink(value) {
  if(!httpsUrl(value))return "";
  const url=new URL(value);
  const match=url.pathname.match(/^\/embed\/([A-Za-z0-9_-]+)$/);
  if(match&&["www.youtube.com","youtube.com","www.youtube-nocookie.com"].includes(url.hostname))
    return "https://www.youtube.com/watch?v="+match[1];
  return value;
}

// Build a snapshot of visible content. Never copy executable markup, forms, or payment controls.
export function landingEmail(page, origin = "") {
  const blocks=resolveLandingPageBlocks(page).filter(block=>block.enabled);
  const first=type=>blocks.find(block=>block.type===type)?.config;
  const hero=first("HERO");
  const image=first("IMAGE");
  const social=first("SOCIAL_HANDLES")||{};
  const video=first("VIDEO")?.videoUrl||(!page.blocks?.length&&page.videoSourceType!=="NONE"&&page.videoUrl)||"";
  const cta=first("CTA_BUTTON");
  const hasBlocks=Array.isArray(page.blocks)&&page.blocks.length>0;
  const headline=String(hero?.headline||(!hasBlocks&&page.headline)||page.title||"").slice(0,150);
  const copy=blocks.flatMap(({type,config})=>{
    if(type==="HERO")return [config.body];
    if(type==="TEXT")return [config.heading,config.body];
    if(type==="TESTIMONIALS")return (config.items||[]).map(item=>[item.quote,item.name].filter(Boolean).join(" — "));
    if(type==="FAQ")return (config.items||[]).map(item=>[item.question,item.answer].filter(Boolean).join("\n"));
    return [];
  }).filter(Boolean);
  const body=[...new Set(copy)].join("\n\n")||(!hasBlocks&&page.teaser)||"";
  const pageLink=page.status?.toLowerCase()==="published" && page.slug && httpsUrl(origin)
    ? new URL("/landing/"+encodeURIComponent(page.slug),origin).href : "";
  const url=pageLink||(httpsUrl(cta?.url)?cta.url:"");
  const picture=image?.url||hero?.backgroundUrl||(!hasBlocks&&page.pictureUrl)||"";
  return {
    name:String(page.title||headline).slice(0,150),
    videoUrl:emailVideoLink(video),
    ...Object.fromEntries(["instagram","facebook","x","linkedin"].map(k=>[k+"Url",httpsUrl(social[k])?social[k]:""])),
    subject:headline,headline,body:body.slice(0,20000),
    preheader:String(hero?.eyebrow||body).replace(/\s+/g," ").slice(0,160),
    color:"#6338d5",imageUrl:httpsUrl(picture)?picture:"",imageAlt:String(image?.alt||headline).slice(0,255),
    cta:url?(pageLink?(first("REGISTRATION_FORM")?"Register now":"View page"):String(cta.text||"Learn more").slice(0,60)):"",
    url,
  };
}
