import type { Database } from "./types";

const p = (rupees: number) => Math.round(rupees * 100);

export function createSeedDatabase(): Database {
  return {
    version: 4,
    users: [],
    products: [],
    offers: [],
    orders: [],
    auctions: [],
    notifications: [],
    settlements: [],
    reports: [],
    reviews: [],
    auditLogs: [],
    settings: {
      auctionEngineEnabled: true,
      auctionDailyCount: 12,
      auctionStartPct: 50,
      auctionDurationMinutes: 30,
      auctionMinIncrement: p(50),
      auctionAntiSnipeSeconds: 30,
      auctionAntiSnipeTriggerSeconds: 30,
      auctionPaymentDeadlineMinutes: 5,
      auctionBudget: p(50000),
      offerValidityHours: 48,
      offerCheckoutHours: 24,
      sellerAutoApprove: true,
      shippingFee: p(49),
      freeShippingThreshold: p(1999),
      platformCommissionPct: 10,
      bidRateLimitPerMinute: 20,
      serviceablePrefixes: ["695"],
      affiliateCommissionPct: 1,
      returnWindowDays: 7,
    },
    sessionUserId: null,
    carts: { guest: [] },
    favorites: { guest: [] },
  };
}
