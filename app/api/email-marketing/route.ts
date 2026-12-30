import { forwardJson, proxySocialRequest } from "../social/_proxy";

export async function GET() {
  return proxySocialRequest("/email-marketing", { cache:"no-store" });
}
export async function POST(request:Request) {
  return forwardJson(request,"/email-marketing");
}
