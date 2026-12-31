import { proxySocialRequest } from "../social/_proxy";
import { authenticatedAuthRequest } from "../../auth/server";

export async function GET() {
  return proxySocialRequest("/email-marketing", { cache:"no-store" });
}
export async function POST(request:Request) {
  let body: unknown;
  try { body=await request.json() }
  catch { return Response.json({ok:false,message:"Malformed JSON payload."},{status:400}) }
  return authenticatedAuthRequest("/email-marketing",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)
  });
}
