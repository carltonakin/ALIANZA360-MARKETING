import { authenticatedAuthRequest } from "../../auth/server";

export async function GET(request: Request) {
  return authenticatedAuthRequest("/lead-workflow" + new URL(request.url).search, {cache:"no-store"});
}
export async function POST(request: Request) {
  return authenticatedAuthRequest("/lead-workflow",{method:"POST",headers:{"content-type":"application/json"},body:await request.text()});
}
