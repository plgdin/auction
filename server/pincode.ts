import { isValidIndianPincode } from "../src/lib/delivery";

interface ApiRequest {
  method?: string;
  url?: string;
}

interface ApiResponse {
  statusCode: number;
  setHeader: (name: string, value: string) => void;
  end: (body?: string) => void;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  const parsed = new URL(req.url ?? "/api/pincode", "https://lelam.co");
  const code = (parsed.searchParams.get("code") ?? "").trim();
  if (!isValidIndianPincode(code)) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Invalid PIN code" }));
    return;
  }

  try {
    const upstream = await fetch(`https://api.postalpincode.in/pincode/${code}`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!upstream.ok) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ result: null }));
      return;
    }
    const data = await upstream.json();
    const po = Array.isArray(data) && data[0]?.Status === "Success" ? data[0]?.PostOffice?.[0] : null;
    const result = po
      ? {
          city: String(po.District || po.Block || po.Division || po.Name || ""),
          state: String(po.State || ""),
        }
      : null;

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    res.end(JSON.stringify({ result: result?.city && result?.state ? result : null }));
  } catch (err) {
    console.warn("[api/pincode] Lookup failed:", err);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ result: null }));
  }
}
