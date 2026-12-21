export const ESTIMATED_DELIVERY_DAYS = "6–7 business days";

export function isValidIndianPincode(value: string): boolean {
  return /^[1-9]\d{5}$/.test(value.trim());
}

const pincodeCache = new Map<string, { city: string; state: string }>();

export async function lookupIndianPincode(
  value: string,
): Promise<{ city: string; state: string } | null> {
  const cleaned = value.trim();
  if (!isValidIndianPincode(cleaned)) return null;
  if (pincodeCache.has(cleaned)) return pincodeCache.get(cleaned)!;

  try {
    const res = await fetch(`/api/pincode?code=${encodeURIComponent(cleaned)}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const place = data?.result;
    if (place?.city && place?.state) {
      const result = { city: String(place.city), state: String(place.state) };
      pincodeCache.set(cleaned, result);
      return result;
    }
  } catch (err) {
    console.warn("[Pincode lookup error]:", err);
  }
  return null;
}
