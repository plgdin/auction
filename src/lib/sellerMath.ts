import type { Offer, PlatformSettings, SellerTier } from "./types";

/**
 * Seller-side and buyer-fee money logic.
 * Standard commission comes from platform settings (default 10%), verified sellers 5% (GST inclusive).
 * Buyer platform fee: ₹10 (1000 paise) + 18% GST (180 paise) charged at checkout.
 */

export const SELLER_COMMISSION_PERCENT_NORMAL = 10;
export const SELLER_COMMISSION_PERCENT_VERIFIED = 5;
export const BUYER_PLATFORM_FEE_PAISE = 1_000;
export const PLATFORM_FEE_GST_PERCENT = 18;

export interface FeeSplit {
  commissionPct: number;
  sellerCommissionPaise: number;
  sellerPayoutPaise: number;
  buyerPlatformFeePaise: number;
  buyerPlatformFeeGstPaise: number;
  buyerPlatformFeeTotalPaise: number;
}

export function sellerCommissionPercent(
  tier?: SellerTier,
  settings?: Pick<PlatformSettings, "platformCommissionPct"> | number,
): number {
  const basePct =
    typeof settings === "number"
      ? settings
      : settings?.platformCommissionPct ?? SELLER_COMMISSION_PERCENT_NORMAL;
  return tier === "verified" ? Math.min(basePct, SELLER_COMMISSION_PERCENT_VERIFIED) : basePct;
}

/** Single source of truth for commission, seller payout, and buyer platform fee split. */
export function calculateFeeSplit(
  amountPaise: number,
  options?: {
    settings?: Pick<PlatformSettings, "platformCommissionPct"> | number;
    sellerTier?: SellerTier;
    buyerPlatformFeePaise?: number;
    gstPct?: number;
  },
): FeeSplit {
  const subtotal = Math.max(0, Math.round(amountPaise));
  const commissionPct = sellerCommissionPercent(options?.sellerTier, options?.settings);
  const sellerCommissionPaise = Math.round(subtotal * (commissionPct / 100));
  const sellerPayoutPaise = Math.max(0, subtotal - sellerCommissionPaise);
  const buyerPlatformFeePaise = Math.max(0, options?.buyerPlatformFeePaise ?? BUYER_PLATFORM_FEE_PAISE);
  const gstPct = options?.gstPct ?? PLATFORM_FEE_GST_PERCENT;
  const buyerPlatformFeeGstPaise = Math.round(buyerPlatformFeePaise * (gstPct / 100));
  return {
    commissionPct,
    sellerCommissionPaise,
    sellerPayoutPaise,
    buyerPlatformFeePaise,
    buyerPlatformFeeGstPaise,
    buyerPlatformFeeTotalPaise: buyerPlatformFeePaise + buyerPlatformFeeGstPaise,
  };
}

/** GST charged on the buyer platform fee, rounded to nearest paise. */
export function platformFeeGst(platformFeePaise: number): number {
  return calculateFeeSplit(0, { buyerPlatformFeePaise: platformFeePaise }).buyerPlatformFeeGstPaise;
}

export function sellerCommission(
  amount: number,
  tier?: SellerTier,
  settings?: Pick<PlatformSettings, "platformCommissionPct"> | number,
): number {
  return calculateFeeSplit(amount, { sellerTier: tier, settings }).sellerCommissionPaise;
}

export function sellerNetPayout(
  amount: number,
  tier?: SellerTier,
  settings?: Pick<PlatformSettings, "platformCommissionPct"> | number,
): number {
  return calculateFeeSplit(amount, { sellerTier: tier, settings }).sellerPayoutPaise;
}

export function timeLeftLabel(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return "expired";
  const hours = Math.ceil(ms / 3_600_000);
  if (hours < 1) return "under an hour";
  if (hours <= 48) return `~${hours}h left`;
  return `~${Math.ceil(hours / 24)}d left`;
}

/** Human share of the asking price an offer represents, e.g. "83% of asking". */
export function offerShareOfAsking(offer: Pick<Offer, "amount">, askingPrice: number): number {
  if (!askingPrice) return 0;
  return Math.round((offer.amount / askingPrice) * 100);
}

/** Settlement sellerPayout already stores the amount after seller commission. */
export function netPayout(sellerPayout: number): number {
  return Math.max(0, sellerPayout);
}

/** Starting price for a scheduled auction: max(₹199, round to ₹50 of asking × pct). */
export function auctionStartingPrice(askingPrice: number, startPct: number): number {
  const raw = Math.round((askingPrice * startPct) / 100);
  const rounded = Math.round(raw / 5000) * 5000;
  return Math.max(19900, rounded);
}
