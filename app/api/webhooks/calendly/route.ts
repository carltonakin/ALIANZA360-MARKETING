import { proxySocialRequest } from "../../social/_proxy";
export async function POST(request: Request) {
  return proxySocialRequest("/webhooks/calendly",{
    method:"POST",headers:{"content-type":"application/json","calendly-webhook-signature":request.headers.get("calendly-webhook-signature")||""},
    body:await request.arrayBuffer()
  });
}
