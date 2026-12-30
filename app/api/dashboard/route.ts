import { proxySocialRequest } from "../social/_proxy";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = new URLSearchParams({ days: params.get("days") || "28", page: params.get("page") || "1" });
  return proxySocialRequest("/dashboard/summary?" + query, { cache: "no-store" });
}
