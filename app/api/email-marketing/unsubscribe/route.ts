import { proxySocialRequest } from "../../social/_proxy";

function page(title:string, detail:string, status=200) {
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><main style="font:17px/1.6 system-ui;max-width:32rem;margin:12vh auto;padding:24px;color:#22243b"><h1>${title}</h1>${detail}</main></html>`,{status,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}});
}
export async function GET(){
  return page("Unsubscribe from marketing emails?",'<form method="post"><button style="background:#6238ce;color:white;border:0;border-radius:8px;padding:12px 20px;font:inherit">Unsubscribe</button></form>');
}
export async function POST(request:Request){
  const token=new URL(request.url).searchParams.get("token");
  const response=await proxySocialRequest("/email-marketing/unsubscribe",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  if(!response.ok)return page("Couldn’t unsubscribe",response.status>=500?"Please try again later.":"This link is invalid.",response.status);
  return page("You’re unsubscribed","You will no longer receive marketing campaigns from this sender.");
}
