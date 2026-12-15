import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createSeedDatabase } from "./seed";
import { supabase, PRODUCT_IMAGE_BUCKET } from "./supabase";
import {
  captureRef,
  codeForUser,
  findAffiliateByCode,
  getStoredRef,
  normaliseCode,
} from "./affiliate";
import type {
  Address,
  AffiliateAccount,
  AffiliateCommission,
  AuctionFinancial,
  CartLine,
  Database,
  Notification,
  Offer,
  Order,
  OrderItem,
  PlatformSettings,
  Product,
  ProductStatus,
  Report,
  Review,
  SellerTier,
  User,
} from "./types";
import {
  BUYER_PLATFORM_FEE_PAISE,
  calculateFeeSplit,
  platformFeeGst,
  sellerCommission,
} from "./sellerMath";
import { isValidIndianPincode } from "./delivery";

const STORAGE_KEY = "lelam-marketplace-v1";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Supabase row id for a listing, when it exists on the server. */
function remoteProductId(product: Product): string | null {
  if (product.serverId && UUID_RE.test(product.serverId)) return product.serverId;
  return UUID_RE.test(product.id) ? product.id : null;
}

/** Turn a Postgres/PostgREST error into something an admin can act on. */
function reviewErrorMessage(message: string, fallback: string): string {
  if (/find the function|schema cache|does not exist/i.test(message)) {
    return "Review function is missing on the server. Run the latest Supabase migrations.";
  }
  if (/administrator access required/i.test(message)) {
    return "Your account is not an admin on the server. Sign out and back in, then retry.";
  }
  if (/listing not found/i.test(message)) {
    return "The server has not saved this listing yet. Refresh, then approve again.";
  }
  return message || fallback;
}

const UI_TO_CONDITION_MAP: Record<Product["condition"], string> = {
  New: "new",
  "Like new": "like_new",
  Good: "good",
  Fair: "fair",
};

function buildListingPayload(
  input: {
    title: string;
    description: string;
    brand?: string;
    condition: Product["condition"];
    category: Product["category"];
    subcategory?: string;
    askingPrice: number;
    size?: string;
    quantity: number;
    location: string;
    shippingFee: number;
    allowOffers: boolean;
    auctionConsent: boolean;
  },
  serverId?: string | null,
) {
  return {
    ...(serverId ? { id: serverId } : {}),
    title: input.title.trim(),
    description: input.description.trim(),
    brand: input.brand?.trim() || null,
    condition: UI_TO_CONDITION_MAP[input.condition] || "good",
    category: input.category,
    subcategory: input.subcategory || null,
    asking_price_paise: input.askingPrice,
    size: input.size?.trim() || null,
    quantity: input.quantity,
    location: input.location || "Trivandrum, Kerala",
    shipping_fee_paise: input.shippingFee,
    allow_offers: input.allowOffers,
    auction_consent: input.auctionConsent,
  };
}


const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_BYTES = 4_500_000;

async function prepareImageBlob(dataUrl: string): Promise<Blob> {
  const original = await (await fetch(dataUrl)).blob();
  if (ALLOWED_IMAGE_MIME_TYPES.has(original.type) && original.size <= MAX_UPLOAD_BYTES) {
    return original;
  }

  // Resize/re-encode oversized or unsupported browser images (e.g. >5 MB phone photos)
  // so Supabase Storage accepts them instead of silently failing or exceeding RPC limits.
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Unsupported photo format. Use JPG, PNG, or WebP."));
    el.src = dataUrl;
  });

  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process photo in this browser.");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const quality of [0.85, 0.7, 0.55]) {
    const compressed = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (compressed && compressed.size <= MAX_UPLOAD_BYTES) return compressed;
  }
  throw new Error("Photo is too large even after compression. Choose a smaller image.");
}

async function uploadListingImages(uid: string, images: string[]): Promise<string[]> {
  const uploaded: string[] = [];
  for (const image of images) {
    if (!image.startsWith("data:")) {
      uploaded.push(image);
      continue;
    }
    const blob = await prepareImageBlob(image);
    const extension = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
    const path = `${uid}/${crypto.randomUUID()}.${extension}`;
    const { error } = await supabase.storage
      .from(PRODUCT_IMAGE_BUCKET)
      .upload(path, blob, { contentType: blob.type || "image/jpeg", upsert: false });
    if (error) {
      throw new Error(`Photo upload failed: ${error.message}`);
    }
    const { data } = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(path);
    uploaded.push(data.publicUrl);
  }
  return uploaded;
}

async function saveListingOnServer(
  userId: string,
  input: Parameters<typeof buildListingPayload>[0],
  images: string[],
  serverId?: string | null,
): Promise<{ ok: true; productId: string } | { ok: false; error: string }> {
  let uploadedImages: string[];
  try {
    uploadedImages = await uploadListingImages(userId, images);
  } catch (err: any) {
    return { ok: false, error: err?.message || "Could not upload listing photos." };
  }
  const { data: savedId, error } = await supabase.rpc("save_listing", {
    p_payload: buildListingPayload(input, serverId),
    p_images: uploadedImages,
  });
  if (error || !savedId) {
    return { ok: false, error: error?.message || "Could not save your listing. Please try again." };
  }
  return { ok: true, productId: savedId as string };
}


function uid(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function clone(db: Database): Database {
  return structuredClone(db);
}

function mapProfileToUser(profile: any, existing?: User): User {
  const email = (profile.email ?? existing?.email ?? "").toLowerCase();
  const role: User["role"] =
    profile.role && ["admin", "client", "buyer", "seller"].includes(profile.role)
      ? (profile.role as User["role"])
      : "client";
  return {
    id: profile.id,
    name: profile.full_name || existing?.name || (email ? email.split("@")[0] : "") || "Member",
    email,
    password: "",
    role,
    isSeller: typeof profile.is_seller === "boolean" ? profile.is_seller : (existing?.isSeller ?? true),
    sellerTier:
      profile.seller_tier === "normal" || profile.seller_tier === "verified"
        ? profile.seller_tier
        : (existing?.sellerTier ?? "normal"),
    phone: profile.phone ?? existing?.phone,
    avatar: profile.avatar_url ?? existing?.avatar,
    bio: existing?.bio,
    location: existing?.location,
    auctionConsent: existing?.auctionConsent,
    blocked: Boolean(profile.is_blocked),
    referredBy: existing?.referredBy,
    addresses: existing?.addresses ?? [],
    joinedAt: profile.created_at ?? existing?.joinedAt ?? nowIso(),
  };
}

function loadDatabase(): Database {
  const seeded = createSeedDatabase();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Database;
      if (parsed.version >= 1 && parsed.version <= 4) {
        const previousVersion = parsed.version;
        const onlyUuidItems = <T extends { id: string }>(items?: T[]): T[] =>
          (items ?? []).filter((item) => UUID_RE.test(item.id));
        const strippedSeed = previousVersion < 4;
        const migrated: Database = {
          ...seeded,
          ...parsed,
          version: 4,
          sessionUserId: null,
          settings: { ...seeded.settings, ...parsed.settings },
          ...(strippedSeed
            ? {
                users: onlyUuidItems(parsed.users),
                products: onlyUuidItems(parsed.products),
                auctions: onlyUuidItems(parsed.auctions),
                offers: onlyUuidItems(parsed.offers),
                orders: onlyUuidItems(parsed.orders),
                notifications: onlyUuidItems(parsed.notifications),
                settlements: onlyUuidItems(parsed.settlements),
                reports: onlyUuidItems(parsed.reports),
                reviews: onlyUuidItems(parsed.reviews),
                auditLogs: onlyUuidItems(parsed.auditLogs),
                favorites: Object.fromEntries(
                  Object.entries(parsed.favorites ?? { guest: [] }).map(([k, ids]) => [
                    k,
                    (ids ?? []).filter((id) => UUID_RE.test(id)),
                  ]),
                ),
                carts: Object.fromEntries(
                  Object.entries(parsed.carts ?? { guest: [] }).map(([k, lines]) => [
                    k,
                    (lines ?? []).filter((line) => UUID_RE.test(line.productId)),
                  ]),
                ),
              }
            : {}),
        };
        if (previousVersion < seeded.version || parsed.sessionUserId) {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
          } catch {
            /* private mode */
          }
        }
        return migrated;
      }
    }
  } catch {
    /* fall through to a clean seed */
  }
  const cleanSeed = { ...seeded, sessionUserId: null };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanSeed));
  } catch {
    /* private mode */
  }
  return cleanSeed;
}

function nowIso() {
  return new Date().toISOString();
}

function futureIso(hours: number) {
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

export function computeAuctionSettlement(
  _askingPrice: number,
  winningBid: number,
  commissionPct: number,
  sellerTier?: SellerTier,
): Pick<AuctionFinancial, "sellerPayout" | "platformSubsidy" | "platformCommission"> {
  const split = calculateFeeSplit(winningBid, {
    sellerTier,
    settings: commissionPct,
  });
  return {
    sellerPayout: split.sellerPayoutPaise,
    platformSubsidy: 0,
    platformCommission: split.sellerCommissionPaise,
  };
}

function pushNotification(
  next: Database,
  userId: string,
  type: string,
  title: string,
  body: string,
  href?: string,
) {
  if (!next.users.some((user) => user.id === userId)) return;
  next.notifications.unshift({
    id: uid("n"),
    userId,
    type,
    title,
    body,
    createdAt: nowIso(),
    href,
  });
}

function orderNumber(next: Database) {
  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const count = (next.orders.length + 1).toString().padStart(4, "0");
  return `LEL-${count}-${stamp}`;
}

function createOrder(
  next: Database,
  input: {
    buyerId: string;
    sellerId: string;
    items: { product: Product; quantity: number; unitPrice?: number }[];
    address: Address;
    source: Order["source"];
    offerId?: string;
    auctionId?: string;
    checkoutGroupId?: string;
    platformFee?: number;
  },
): Order {
  const subtotal = input.items.reduce(
    (total, item) => total + (item.unitPrice ?? item.product.askingPrice) * item.quantity,
    0,
  );
  const platformFee = input.platformFee ?? 0;
  const gst = platformFeeGst(platformFee);
  const deadlineHours = input.source === "auction"
    ? 5 / 60
    : 10 / 60;
  const order: Order = {
    id: uid("o"),
    number: orderNumber(next),
    checkoutGroupId: input.checkoutGroupId ?? uid("cg"),
    buyerId: input.buyerId,
    sellerId: input.sellerId,
    items: input.items.map<OrderItem>((item) => ({
      id: uid("oi"),
      productId: item.product.id,
      title: item.product.title,
      image: item.product.images[0] || "/images/tee.jpg",
      price: item.unitPrice ?? item.product.askingPrice,
      quantity: item.quantity,
      sellerId: item.product.sellerId,
      sellerName: item.product.sellerName,
    })),
    subtotal,
    shipping: 0,
    platformFee,
    platformFeeGst: gst,
    total: subtotal + platformFee + gst,
    status: "pending_payment",
    paymentStatus: "pending",
    source: input.source,
    offerId: input.offerId,
    auctionId: input.auctionId,
    address: input.address,
    createdAt: nowIso(),
    paymentDeadline: futureIso(deadlineHours),
  };
  next.orders.unshift(order);
  return order;
}

function ensureAffiliateAccounts(next: Database): boolean {
  const accounts = next.affiliates ?? [];
  let changed = false;

  for (const account of accounts) {
    if (account.commissionRate === 0.05) {
      account.commissionRate = 0.01;
      changed = true;
    }
  }

  if (changed) next.affiliates = accounts;
  return changed;
}

function affiliateAccount(next: Database, id: string | undefined) {
  if (!id) return null;
  return (next.affiliates ?? []).find((account) => account.id === id) ?? null;
}

function creditAffiliate(next: Database, order: Order): void {
  const existing = next.affiliateCommissions ?? [];
  if (existing.some((entry) => entry.orderId === order.id)) return;

  const seller = next.users.find((item) => item.id === order.sellerId);
  const sellerAccount = affiliateAccount(next, seller?.referredBy);
  if (
    sellerAccount &&
    sellerAccount.status === "active" &&
    seller?.id !== order.buyerId &&
    (sellerAccount.referralMode === "seller" || sellerAccount.referralMode === "both")
  ) {
    const platformFee = sellerCommission(order.subtotal, seller?.sellerTier, next.settings);
    const amount =
      sellerAccount.commissionBasis === "platform_fee"
        ? Math.floor(platformFee * sellerAccount.commissionRate)
        : Math.floor(order.subtotal * sellerAccount.commissionRate);
    if (amount <= 0) return;

    next.affiliateCommissions = [
      ...existing,
      {
        id: uid("ac"),
        affiliateId: sellerAccount.id,
        orderId: order.id,
        orderNumber: order.number,
        buyerId: order.buyerId,
        sellerId: order.sellerId,
        subtotal: order.subtotal,
        platformCommission: platformFee,
        rate: sellerAccount.commissionRate,
        amount,
        referralType: "seller",
        status: "pending",
        returnWindowDays: next.settings.returnWindowDays,
        createdAt: nowIso(),
      },
    ];
    return;
  }

  const buyer = next.users.find((item) => item.id === order.buyerId);
  const buyerAccount = affiliateAccount(next, buyer?.referredBy);
  if (
    !buyerAccount ||
    buyerAccount.status !== "active" ||
    buyerAccount.referralMode === "seller" ||
    buyer?.id === order.sellerId
  ) {
    return;
  }

  const amount = Math.floor(order.subtotal * buyerAccount.commissionRate);
  if (amount <= 0) return;

  const commission: AffiliateCommission = {
    id: uid("ac"),
    affiliateId: buyerAccount.id,
    orderId: order.id,
    orderNumber: order.number,
    buyerId: order.buyerId,
    subtotal: order.subtotal,
    rate: buyerAccount.commissionRate,
    amount,
    referralType: "buyer",
    status: "pending",
    returnWindowDays: next.settings.returnWindowDays,
    createdAt: nowIso(),
  };
  next.affiliateCommissions = [...existing, commission];
}

function voidAffiliateForOrder(next: Database, orderId: string): boolean {
  let changed = false;
  for (const entry of next.affiliateCommissions ?? []) {
    if (entry.orderId === orderId && (entry.status === "pending" || entry.status === "approved")) {
      entry.status = "void";
      changed = true;
    }
  }
  return changed;
}

function releaseDueCommissions(next: Database, now: number): boolean {
  let changed = false;
  for (const entry of next.affiliateCommissions ?? []) {
    if (entry.status !== "pending" || !entry.eligibleAt) continue;
    if (new Date(entry.eligibleAt).getTime() > now) continue;

    const order = next.orders.find((item) => item.id === entry.orderId);
    if (!order) continue;
    if (["returned", "cancelled"].includes(order.status) || order.paymentStatus === "refunded") {
      entry.status = "void";
      changed = true;
      continue;
    }

    const openDispute = (next.disputes ?? []).some(
      (dispute) =>
        dispute.orderId === order.id &&
        ["opened", "seller_response", "under_review"].includes(dispute.status),
    );
    if (openDispute) continue;

    entry.status = "approved";
    entry.approvedAt = nowIso();
    changed = true;
  }
  return changed;
}

function markProductsReserved(next: Database, productIds: string[]) {
  next.products = next.products.map((product) =>
    productIds.includes(product.id) ? { ...product, status: "reserved" } : product,
  );
}

function releaseProductIfReserved(next: Database, productId: string) {
  next.products = next.products.map((product) =>
    product.id === productId && product.status === "reserved"
      ? { ...product, status: "active" }
      : product,
  );
}

function settleDueAuctions(next: Database, now: number): boolean {
  let changed = false;
  for (const auction of next.auctions) {
    if (UUID_RE.test(auction.id)) continue;
    const product = next.products.find((item) => item.id === auction.productId);
    if (!product) continue;

    if (auction.status === "scheduled" && new Date(auction.startsAt).getTime() <= now) {
      auction.status = "live";
      changed = true;
      pushNotification(
        next,
        auction.sellerId,
        "auction_live",
        "Your auction is live",
        `${product.title} just went live. Bidding is now open.`,
        `/auction/${auction.id}`,
      );
      for (const [userId, favorites] of Object.entries(next.favorites)) {
        if (favorites.includes(product.id) && userId !== auction.sellerId) {
          pushNotification(
            next,
            userId,
            "auction_started",
            "An auction you saved is live",
            `${product.title} is now open for bidding.`,
            `/auction/${auction.id}`,
          );
        }
      }
    }

    if (auction.status === "live" && new Date(auction.endsAt).getTime() <= now) {
      changed = true;
      const winnerBid = [...auction.bids].sort((a, b) => b.amount - a.amount)[0];
      if (!winnerBid) {
        auction.status = "completed";
        auction.financial = {
          askingPrice: auction.askingPrice,
          startingPrice: auction.startingPrice,
          winningBid: 0,
          sellerPayout: 0,
          platformSubsidy: 0,
          platformCommission: 0,
          outcome: "no_bids",
        };
        pushNotification(
          next,
          auction.sellerId,
          "auction_ended",
          "Auction ended without bids",
          `${product.title} is back in your listings. You can relist it any time.`,
          "/seller?tab=auctions",
        );
        next.auditLogs.unshift({
          id: uid("al"),
          actorId: auction.sellerId,
          action: "auction.complete",
          entityType: "auction",
          entityId: auction.id,
          detail: "No bids received.",
          createdAt: nowIso(),
        });
        continue;
      }

      auction.currentBid = winnerBid.amount;
      auction.highestBidderId = winnerBid.bidderId;
      auction.winnerId = winnerBid.bidderId;
      auction.status = "completed";
      const auctionSeller = next.users.find((u) => u.id === auction.sellerId);
      const settlement = computeAuctionSettlement(
        auction.askingPrice,
        winnerBid.amount,
        next.settings.platformCommissionPct,
        auctionSeller?.sellerTier,
      );
      auction.financial = {
        askingPrice: auction.askingPrice,
        startingPrice: auction.startingPrice,
        winningBid: winnerBid.amount,
        ...settlement,
        outcome: "sold",
      };
      const buyer = next.users.find((user) => user.id === winnerBid.bidderId);
      if (buyer) {
        const address = buyer.addresses.find((item) => item.isDefault) ?? buyer.addresses[0] ?? {
          id: "addr-needed",
          label: "Add delivery address",
          name: buyer.name,
          phone: buyer.phone ?? "",
          line1: "",
          city: "",
          state: "",
          pincode: "",
        };
        if (address) {
          const order = createOrder(next, {
            buyerId: buyer.id,
            sellerId: auction.sellerId,
            items: [{ product, quantity: 1, unitPrice: winnerBid.amount }],
            address,
            source: "auction",
            auctionId: auction.id,
            platformFee: BUYER_PLATFORM_FEE_PAISE,
          });
          auction.orderId = order.id;
          markProductsReserved(next, [product.id]);
          pushNotification(
            next,
            buyer.id,
            "auction_won",
            "You won the auction",
            `You won ${product.title} for ${(winnerBid.amount / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 })}. Complete payment within ${next.settings.auctionPaymentDeadlineMinutes} minutes.`,
            `/orders/${order.id}`,
          );
        }
        pushNotification(
          next,
          auction.sellerId,
          "auction_sold",
          "Your auction has a winner",
          `${product.title} ended at a winning bid. Check your payout in the seller dashboard.`,
          "/seller?tab=auctions",
        );
      }
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: winnerBid.bidderId,
        action: "auction.win",
        entityType: "auction",
        entityId: auction.id,
        detail: `Winning bid recorded for ${product.title}.`,
        createdAt: nowIso(),
      });
    }
  }
  return changed;
}

function settleDueOrders(next: Database, now: number): boolean {
  let changed = false;
  for (const order of next.orders) {
    if (
      order.status === "pending_payment" &&
      order.paymentDeadline &&
      new Date(order.paymentDeadline).getTime() <= now
    ) {
      order.status = "expired";
      order.paymentStatus = "expired";
      changed = true;
      for (const item of order.items) releaseProductIfReserved(next, item.productId);
      if (order.auctionId) {
        const auction = next.auctions.find((item) => item.id === order.auctionId);
        if (auction?.financial) {
          auction.financial.outcome = "unpaid";
        }
      }
      pushNotification(
        next,
        order.buyerId,
        "payment_expired",
        "Payment window expired",
        `Order ${order.number} was released. The item is available again.`,
        `/orders/${order.id}`,
      );
      pushNotification(
        next,
        order.sellerId,
        "order_expired",
        "An order expired",
        `Order ${order.number} was not paid and the item is available again.`,
        "/seller?tab=orders",
      );
    }
  }
  return changed;
}

function settleDueOffers(next: Database, now: number): boolean {
  let changed = false;
  for (const offer of next.offers) {
    if (offer.status === "pending" && new Date(offer.expiresAt).getTime() <= now) {
      offer.status = "expired";
      changed = true;
      pushNotification(
        next,
        offer.buyerId,
        "offer_expired",
        "Offer expired",
        "The seller did not respond in time. The listing is still available.",
        "/account?tab=offers",
      );
    }
    if (
      offer.status === "accepted" &&
      offer.checkoutExpiresAt &&
      new Date(offer.checkoutExpiresAt).getTime() <= now
    ) {
      offer.status = "expired";
      changed = true;
      releaseProductIfReserved(next, offer.productId);
      pushNotification(
        next,
        offer.buyerId,
        "offer_checkout_expired",
        "Offer checkout expired",
        "The agreed price is no longer reserved. You can make a new offer.",
        "/account?tab=offers",
      );
      pushNotification(
        next,
        offer.sellerId,
        "offer_expired",
        "Accepted offer expired",
        "The buyer did not complete payment. The listing is active again.",
        "/seller?tab=offers",
      );
    }
  }
  return changed;
}

function advance(next: Database, now: number): boolean {
  let changed = false;
  if (settleDueAuctions(next, now)) changed = true;
  if (settleDueOrders(next, now)) changed = true;
  if (settleDueOffers(next, now)) changed = true;
  return changed;
}

export type ListingInput = {
  title: string;
  description: string;
  brand?: string;
  condition: Product["condition"];
  category: Product["category"];
  subcategory?: string;
  askingPrice: number;
  images: string[];
  size?: string;
  quantity: number;
  location: string;
  shippingFee: number;
  allowOffers: boolean;
  auctionConsent: boolean;
};

type ActionResult = { ok: true; addressId?: string } | { ok: false; error: string };

type PlaceBidResult = { ok: true; amount: number; extended: boolean } | { ok: false; error: string };

interface StoreValue {
  db: Database;
  user: User | null;
  cart: { line: CartLine; product: Product }[];
  cartCount: number;
  cartSubtotal: number;
  favorites: string[];
  notifications: Notification[];
  unreadCount: number;
  refreshCatalog: () => Promise<void>;
  refreshRemoteCommerce: () => Promise<void>;
  login: (email: string, password: string) => Promise<ActionResult>;
  register: (input: {
    name: string;
    email: string;
    password: string;
    asSeller?: boolean;
  }) => Promise<ActionResult>;
  signInWithGoogle: (idToken?: string) => Promise<ActionResult>;
  logout: () => void;
  addToCart: (productId: string, quantity?: number) => ActionResult;
  removeFromCart: (productId: string) => void;
  setCartQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
  toggleFavorite: (productId: string) => void;
  makeOffer: (productId: string, amount: number) => Promise<ActionResult>;
  respondToOffer: (offerId: string, accept: boolean) => Promise<ActionResult>;
  counterOffer: (offerId: string, counterAmount: number, message?: string) => Promise<ActionResult>;
  cancelOffer: (offerId: string) => Promise<ActionResult>;
  createOrders: (input: {
    addressId: string;
    productId?: string;
    offerId?: string;
    quantity?: number;
  }) => { ok: true; orderIds: string[] } | { ok: false; error: string };
  payOrders: (orderIds: string[]) => ActionResult;
  cancelOrder: (orderId: string) => ActionResult;
  requestReturn: (orderId: string) => ActionResult;
  addReview: (orderId: string, rating: number, comment: string) => ActionResult;
  advanceShipment: (
    orderId: string,
    status: NonNullable<Order["shipment"]>["status"],
    detail?: { provider?: string; awb?: string; trackingUrl?: string; note?: string },
  ) => Promise<ActionResult>;
  createListing: (input: ListingInput) => Promise<{ ok: true; productId: string } | { ok: false; error: string }>;
  updateListing: (productId: string, patch: Partial<ListingInput> & { status?: ProductStatus }) => Promise<ActionResult>;
  removeListing: (productId: string) => Promise<ActionResult>;
  toggleListingAvailability: (productId: string) => Promise<ActionResult>;
  reportProduct: (productId: string, reason: string, details?: string) => Promise<ActionResult>;
  placeBid: (auctionId: string, amount: number) => Promise<PlaceBidResult>;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  saveAddress: (address: Omit<Address, "id"> & { id?: string }) => Promise<ActionResult>;
  removeAddress: (addressId: string) => Promise<ActionResult>;
  updateOrderAddress: (orderId: string, address: Address) => ActionResult;
  updateProfile: (patch: { name?: string; phone?: string; bio?: string; location?: string; auctionConsent?: boolean }) => Promise<ActionResult>;
  approveProduct: (productId: string) => Promise<ActionResult>;
  rejectProduct: (productId: string, reason: string) => Promise<ActionResult>;
  adminDeleteProduct: (productId: string) => Promise<ActionResult>;
  setUserBlocked: (userId: string, blocked: boolean) => Promise<ActionResult>;
  updateSellerTier: (userId: string, tier: SellerTier) => Promise<ActionResult>;
  updateSettings: (patch: Partial<PlatformSettings>) => Promise<ActionResult>;
  generateAuctions: () => Promise<ActionResult>;
  scheduleAuction: (productId: string, startsAt: string, durationMinutes?: number) => Promise<ActionResult>;
  startAuctionNow: (auctionId: string) => Promise<ActionResult>;
  endAuctionNow: (auctionId: string) => Promise<ActionResult>;
  cancelAuction: (auctionId: string, reason: string) => Promise<ActionResult>;
  markSettlementPaid: (settlementId: string) => Promise<ActionResult>;
  resolveReport: (reportId: string, status: Report["status"]) => Promise<ActionResult>;
  createAffiliate: (input: {
    name: string;
    email?: string;
    code?: string;
    kind: AffiliateAccount["kind"];
    commissionPct: number;
  }) => Promise<{ ok: true; affiliateId: string } | { ok: false; error: string }>;
  updateAffiliate: (
    affiliateId: string,
    patch: {
      name?: string;
      email?: string;
      code?: string;
      kind?: AffiliateAccount["kind"];
      commissionPct?: number;
      status?: AffiliateAccount["status"];
    },
  ) => Promise<ActionResult>;
  reviewAffiliateCommission: (
    commissionId: string,
    action: "approve" | "pay" | "void",
  ) => Promise<ActionResult>;
  applyForAffiliate: (note?: string) => Promise<{ ok: true; status: AffiliateAccount["status"] } | { ok: false; error: string }>;
  adminApproveAffiliate: (affiliateId: string, commissionPct?: number) => Promise<ActionResult>;
  adminRejectAffiliate: (affiliateId: string, reason?: string) => Promise<ActionResult>;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<Database>(loadDatabase);
  const dbRef = useRef(db);
  const affiliateCaptureRef = useRef(false);
  const startingAuctionsRef = useRef(new Set<string>());
  const endingAuctionsRef = useRef(new Set<string>());

  const commit = useCallback((next: Database) => {
    dbRef.current = next;
    setDb(next);
    try {
      // Never persist sessionUserId locally; Supabase Auth is the sole session source.
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...next, sessionUserId: null }));
    } catch {
      /* storage can be full when photos are attached */
    }
  }, []);

  useEffect(() => {
    dbRef.current = db;
  }, [db]);

  // Personal affiliate accounts, incoming ?ref= clicks, and return-window
  // releases all happen on boot; the interval keeps releases ticking.
  useEffect(() => {
    if (affiliateCaptureRef.current) return;
    affiliateCaptureRef.current = true;

    const next = clone(dbRef.current);
    let changed = ensureAffiliateAccounts(next);

    const captured = captureRef();
    if (captured?.firstSeen) {
      void supabase.rpc("affiliate_track_click", {
        p_code: captured.code,
        p_path: `${window.location.pathname}${window.location.search}` || "/",
        p_referrer: document.referrer || null,
        p_user_agent: navigator.userAgent,
        p_ip_hash: null,
      }).then(({ error }) => {
        if (error) console.warn("[Supabase affiliate click]:", error.message);
      });
      const account = findAffiliateByCode(captured.code, next.affiliates);
      if (account) {
        next.affiliateClicks = [
          {
            id: uid("ac"),
            code: account.code,
            affiliateId: account.id,
            path: `${window.location.pathname}${window.location.search}` || "/",
            createdAt: nowIso(),
          },
          ...(next.affiliateClicks ?? []),
        ].slice(0, 500);
        changed = true;
      }
    }

    if (releaseDueCommissions(next, Date.now())) changed = true;
    if (changed) commit(next);
  }, [commit]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = clone(dbRef.current);
      if (releaseDueCommissions(next, Date.now())) commit(next);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [commit]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as Database;
        if (parsed.version >= 1 && parsed.version <= 4) {
          const activeSessionId = dbRef.current.sessionUserId;
          const activeUser = activeSessionId
            ? dbRef.current.users.find((u) => u.id === activeSessionId)
            : undefined;
          const users =
            activeUser && !parsed.users.some((u) => u.id === activeUser.id)
              ? [...parsed.users, activeUser]
              : parsed.users;
          const synced: Database = { ...parsed, users, sessionUserId: activeSessionId };
          dbRef.current = synced;
          setDb(synced);
        }
      } catch {
        /* ignore malformed cross-tab state */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Live Supabase Sync: Fetch real products and auctions and listen to Realtime changes
  const syncFromSupabase = useCallback(async () => {
    try {
      const { data: rows, error } = await supabase
        .from("public_products")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.warn("[Supabase Sync] Products query returned:", error.message);
        return;
      }

      if (!Array.isArray(rows)) return;

      const CONDITION_TO_UI: Record<string, Product["condition"]> = {
        new: "New",
        like_new: "Like new",
        good: "Good",
        fair: "Fair",
      };

      const [{ data: auctionRows, error: auctionError }, { data: profiles }, { data: settingRows }, auth] = await Promise.all([
        supabase.from("auctions").select("*").order("starts_at", { ascending: true }),
        supabase.from("profiles").select("id,email"),
        supabase.from("platform_settings").select("key,value"),
        supabase.auth.getUser(),
      ]);

      const next = clone(dbRef.current);
      if (Array.isArray(settingRows)) {
        const settingMap = new Map(settingRows.map((s: any) => [s.key, s.value]));
        const readNum = (key: string, fallback: number) => {
          const v = Number(settingMap.get(key));
          return Number.isFinite(v) ? v : fallback;
        };
        const readBool = (key: string, fallback: boolean) => {
          const v = settingMap.get(key);
          return typeof v === "boolean" ? v : fallback;
        };
        next.settings = {
          ...next.settings,
          auctionEngineEnabled: readBool("auction_engine_enabled", next.settings.auctionEngineEnabled),
          auctionDailyCount: readNum("auction_daily_count", next.settings.auctionDailyCount),
          auctionStartPct: readNum("auction_start_pct", next.settings.auctionStartPct),
          auctionDurationMinutes: readNum("auction_duration_minutes", next.settings.auctionDurationMinutes),
          auctionMinIncrement: readNum("auction_min_increment_paise", next.settings.auctionMinIncrement),
          auctionAntiSnipeSeconds: readNum("auction_anti_snipe_seconds", next.settings.auctionAntiSnipeSeconds),
          auctionAntiSnipeTriggerSeconds: readNum(
            "auction_anti_snipe_trigger_seconds",
            next.settings.auctionAntiSnipeTriggerSeconds,
          ),
          auctionPaymentDeadlineMinutes: readNum(
            "auction_payment_deadline_minutes",
            next.settings.auctionPaymentDeadlineMinutes,
          ),
          offerValidityHours: readNum("offer_validity_hours", next.settings.offerValidityHours),
          offerCheckoutHours: readNum("offer_checkout_hours", next.settings.offerCheckoutHours),
          sellerAutoApprove: readBool("seller_auto_approve", next.settings.sellerAutoApprove),
          shippingFee: readNum("shipping_fee_paise", next.settings.shippingFee),
          freeShippingThreshold: readNum("free_shipping_threshold_paise", next.settings.freeShippingThreshold),
          platformCommissionPct: readNum("platform_commission_pct", next.settings.platformCommissionPct),
          bidRateLimitPerMinute: readNum("bid_rate_limit_per_minute", next.settings.bidRateLimitPerMinute),
          affiliateCommissionPct: readNum("affiliate_commission_pct", next.settings.affiliateCommissionPct),
          returnWindowDays: readNum("return_window_days", next.settings.returnWindowDays),
        };
      }
      const authUser = auth.data.user;
      const localUser = authUser
        ? next.users.find((item) => item.id === authUser.id)
        : undefined;

      const resolveLocalUserId = (serverUserId: string) => {
        if (next.users.some((item) => item.id === serverUserId)) return serverUserId;
        const profile = profiles?.find((item: any) => item.id === serverUserId);
        const emailMatch = profile?.email
          ? next.users.find((item) => item.email.toLowerCase() === profile.email.toLowerCase())
          : undefined;
        return emailMatch && UUID_RE.test(emailMatch.id) ? emailMatch.id : serverUserId;
      };

      const liveProducts: Product[] = rows.map((r: any) => ({
        id: r.id,
        sellerId: resolveLocalUserId(r.seller_id),
        sellerName: r.seller_name || "Seller",
        title: r.title,
        description: r.description || "",
        brand: r.brand || undefined,
        condition: CONDITION_TO_UI[r.condition] || "Good",
        category: r.category || "Other",
        subcategory: r.subcategory || undefined,
        askingPrice: r.asking_price ?? r.asking_price_paise ?? 0,
        images: Array.isArray(r.images) && r.images.length > 0 ? r.images : ["/images/denim.jpg"],
        size: r.size || undefined,
        quantity: r.quantity ?? 1,
        isUnique: Boolean(r.is_unique),
        location: r.location || "Trivandrum, Kerala",
        shippingFee: r.shipping_fee ?? r.shipping_fee_paise ?? 4900,
        status: r.status || "active",
        allowOffers: Boolean(r.allow_offers),
        auctionConsent: Boolean(r.auction_consent),
        createdAt: r.created_at || new Date().toISOString(),
        views: r.views || 0,
        tag: r.tag || undefined,
        color: r.color || "#e8e6df",
        measurements: r.measurements || {},
        flaws: r.flaws || [],
        hasFlaws: Boolean(r.has_flaws),
        gender: r.gender || undefined,
        fit: r.fit || undefined,
        countryOfOrigin: r.country_of_origin || undefined,
        weightGrams: r.weight_grams || undefined,
      }));

      // Once the server catalog is available, hide local demo listings that cannot be ordered.
      next.products = liveProducts;

      if (!auctionError && auctionRows) {
        const [{ data: publicBids }, { data: ownBids }] = await Promise.all([
          supabase.from("public_bids").select("*").order("created_at", { ascending: false }),
          supabase.from("bids").select("id,auction_id,bidder_id,amount_paise,created_at"),
        ]);
        next.auctions = auctionRows.map((row: any) => {
          const bids = (publicBids ?? [])
            .filter((bid: any) => bid.auction_id === row.id)
            .map((bid: any) => {
              const own = ownBids?.find((candidate: any) => candidate.id === bid.id);
              return {
                id: bid.id,
                auctionId: row.id,
                bidderId: own?.bidder_id === authUser?.id ? localUser?.id ?? own?.bidder_id ?? "" : "",
                amount: bid.amount_paise,
                alias: bid.alias,
                createdAt: bid.created_at,
              };
            });
          const resolvedLeader = row.highest_bidder_id ? resolveLocalUserId(row.highest_bidder_id) : undefined;
          return {
            id: row.id,
            productId: row.product_id,
            sellerId: resolveLocalUserId(row.seller_id),
            status: row.status,
            startingPrice: row.starting_price_paise,
            askingPrice: row.asking_price_paise,
            currentBid: row.current_bid_paise ?? undefined,
            highestBidderId: resolvedLeader,
            bidCount: row.bid_count,
            minIncrement: row.min_increment_paise,
            antiSnipeSeconds: row.anti_snipe_seconds,
            startsAt: row.starts_at,
            endsAt: row.ends_at,
            originalEndsAt: row.original_ends_at,
            bids,
            createdAt: row.created_at,
            cancelledReason: row.cancelled_reason ?? undefined,
            winnerId: row.status === "completed" ? resolvedLeader : undefined,
          };
        });
      }
      commit(next);
    } catch (err) {
      console.warn("[Supabase Sync] Failed to connect:", err);
    }
  }, [commit]);

  useEffect(() => {
    void syncFromSupabase();

    const channel = supabase
      .channel("public-products-channel")
      .on("postgres_changes", { event: "*", schema: "public", table: "products" }, () => {
        void syncFromSupabase();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "auctions" }, () => {
        void syncFromSupabase();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "bids" }, () => {
        void syncFromSupabase();
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [syncFromSupabase]);

  const syncRemoteCommerce = useCallback(async (authUser: any) => {
    try {
      const [
        { data: orderRows },
        { data: settlementRows },
        { data: profiles },
        { data: reportRows },
        { data: offerRows },
        { data: addressRows },
        { data: sellerProfileRow },
      ] = await Promise.all([
        supabase
          .from("orders")
          .select("*, order_items(*), shipments(*, shipment_events(*))")
          .order("created_at", { ascending: false }),
        supabase.from("seller_settlements").select("*").order("created_at", { ascending: false }),
        supabase
          .from("profiles")
          .select("id,email,full_name,role,is_seller,seller_tier,is_blocked,phone,avatar_url,created_at")
          .order("created_at", { ascending: false }),
        supabase.from("product_reports").select("*").order("created_at", { ascending: false }),
        supabase.from("offers").select("*").order("created_at", { ascending: false }),
        supabase
          .from("addresses")
          .select("*")
          .eq("user_id", authUser.id)
          .order("created_at", { ascending: true }),
        supabase
          .from("seller_profiles")
          .select("user_id,display_name,bio,location")
          .eq("user_id", authUser.id)
          .maybeSingle(),
      ]);
      const next = clone(dbRef.current);
      const myProfile = profiles?.find((p: any) => p.id === authUser.id);
      const existingById = new Map(next.users.map((u) => [u.id, u]));
      const existingByEmail = new Map(next.users.map((u) => [u.email.toLowerCase(), u]));
      if (myProfile?.role === "admin" && profiles?.length) {
        next.users = profiles.map((p: any) =>
          mapProfileToUser(p, existingById.get(p.id) ?? existingByEmail.get((p.email ?? "").toLowerCase())),
        );
      } else if (myProfile) {
        const prev = existingById.get(myProfile.id) ?? existingByEmail.get((myProfile.email ?? "").toLowerCase());
        const mapped = mapProfileToUser(myProfile, prev);
        next.users = [
          ...next.users.filter((u) => u.id !== myProfile.id && u.id !== prev?.id),
          mapped,
        ];
      }
      const localUser = next.users.find((item) => item.id === authUser.id);
      if (localUser) {
        next.sessionUserId = localUser.id;
        if (sellerProfileRow) {
          if (sellerProfileRow.bio !== undefined) localUser.bio = sellerProfileRow.bio;
          if (sellerProfileRow.location) localUser.location = sellerProfileRow.location;
        }
        if (Array.isArray(addressRows)) {
          localUser.addresses = addressRows.map((row: any) => ({
            id: row.id,
            label: row.label || "Home",
            name: row.recipient_name || "",
            phone: row.phone || "",
            line1: row.line1 || "",
            line2: row.line2 ?? undefined,
            city: row.city || "",
            state: row.state || "",
            pincode: row.pincode || "",
            isDefault: Boolean(row.is_default),
          }));
        }
      }
      const localId = (id: string) => {
        if (next.users.some((item) => item.id === id)) return id;
        const profile = profiles?.find((item: any) => item.id === id);
        return profile?.id ?? id;
      };
      if (orderRows) {
        const remoteOrders = orderRows.map((row: any) => {
          const address = row.shipping_address ?? {};
          const sellerId = localId(row.seller_id);
          const rawShipment = Array.isArray(row.shipments) ? row.shipments[0] : row.shipments;
          const shipment = rawShipment
            ? {
                status: rawShipment.status,
                provider: rawShipment.provider ?? undefined,
                awb: rawShipment.awb ?? undefined,
                trackingUrl: rawShipment.tracking_url ?? undefined,
                events: Array.isArray(rawShipment.shipment_events)
                  ? [...rawShipment.shipment_events]
                      .sort(
                        (a: any, b: any) =>
                          new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
                      )
                      .map((ev: any) => ({
                        status: ev.status,
                        at: ev.created_at,
                        note: ev.note || "",
                      }))
                  : [],
              }
            : undefined;
          return {
            id: row.id,
            number: row.order_number,
            checkoutGroupId: row.checkout_group_id,
            buyerId: localId(row.buyer_id),
            sellerId,
            items: (row.order_items ?? []).map((item: any) => ({
              id: item.id,
              productId: item.product_id ?? "",
              title: item.title_snapshot,
              image: item.image_snapshot || "/images/tee.jpg",
              price: item.price_paise,
              quantity: item.quantity,
              sellerId,
              sellerName: next.products.find((product) => product.sellerId === sellerId)?.sellerName ?? "Seller",
            })),
            subtotal: row.subtotal_paise,
            shipping: row.shipping_paise,
            platformFee: row.buyer_platform_fee_paise ?? 0,
            total: row.total_paise,
            status: row.status,
            paymentStatus: row.payment_status,
            paymentMethod: row.payment_method ?? undefined,
            source: row.source,
            offerId: row.offer_id ?? undefined,
            auctionId: row.auction_id ?? undefined,
            shipment,
            address: {
              id: address.id ?? "server-address",
              label: address.label ?? "Delivery",
              name: address.name ?? address.recipient_name ?? "",
              phone: address.phone ?? "",
              line1: address.line1 ?? "",
              line2: address.line2 ?? undefined,
              city: address.city ?? "",
              state: address.state ?? "",
              pincode: address.pincode ?? "",
            },
            createdAt: row.created_at,
            paidAt: row.paid_at ?? undefined,
            paymentDeadline: row.payment_deadline ?? undefined,
            cancelledAt: row.cancelled_at ?? undefined,
          };
        });
        const remoteIds = new Set(remoteOrders.map((order: any) => order.id));
        next.orders = [...remoteOrders, ...next.orders.filter((order) => !remoteIds.has(order.id) && order.id.startsWith("o-"))];
      }
      if (offerRows) {
        next.offers = offerRows.map((row: any) => ({
          id: row.id,
          productId: row.product_id,
          buyerId: localId(row.buyer_id),
          sellerId: localId(row.seller_id),
          amount: row.amount_paise,
          counterAmount: row.counter_amount_paise ?? undefined,
          message: row.message ?? undefined,
          counterMessage: row.counter_message ?? undefined,
          lastCounterBy: row.last_counter_by ?? undefined,
          status: row.status,
          createdAt: row.created_at,
          respondedAt: row.responded_at ?? undefined,
          expiresAt: row.expires_at ?? undefined,
          checkoutExpiresAt: row.checkout_expires_at ?? undefined,
        }));
      }
      if (settlementRows) {
        const remoteSettlements = settlementRows.map((row: any) => ({
          id: row.id,
          sellerId: localId(row.seller_id),
          orderId: row.order_id ?? undefined,
          auctionId: row.auction_id ?? undefined,
          source: row.source,
          askingPrice: row.asking_price_paise,
          winningBid: row.winning_bid_paise ?? undefined,
          sellerPayout: row.seller_payout_paise,
          platformSubsidy: row.platform_subsidy_paise ?? 0,
          platformCommission: row.platform_commission_paise,
          paymentFee: row.payment_fee_paise ?? 0,
          status: row.status,
          createdAt: row.created_at,
          paidAt: row.paid_at ?? undefined,
        }));
        const remoteIds = new Set(remoteSettlements.map((item: any) => item.id));
        next.settlements = [...remoteSettlements, ...next.settlements.filter((item) => !remoteIds.has(item.id) && item.id.startsWith("s-"))];
      }

      if (reportRows) {
        next.reports = reportRows.map((row: any) => ({
          id: row.id,
          productId: row.product_id,
          reporterId: localId(row.reporter_id),
          reason: row.reason,
          details: row.details ?? undefined,
          status: row.status,
          createdAt: row.created_at,
        }));
      }

      const { data: dashboard } = await supabase.rpc("affiliate_dashboard");
      if (dashboard?.account) {
        const raw = dashboard.account;
        const account: AffiliateAccount = {
          id: raw.id,
          userId: localUser?.id,
          name: raw.display_name || localUser?.name || "Affiliate",
          code: raw.code,
          kind: raw.kind,
          email: raw.contact_email ?? undefined,
          commissionRate: Number(raw.commission_pct) / 100,
          referralMode: raw.referral_mode ?? "buyer",
          commissionBasis: raw.commission_basis ?? "subtotal",
          status: raw.status,
          createdAt: raw.created_at,
          totalClicks: Number(raw.total_clicks ?? dashboard.clicks30d ?? 0),
          totalSignups: Number(raw.total_signups ?? 0),
          totalOrders: Number(raw.total_orders ?? 0),
          listedItemsCount:
            dashboard.listedItemsCount !== undefined ? Number(dashboard.listedItemsCount) : undefined,
        };
        next.affiliates = [account, ...(next.affiliates ?? []).filter((item) => item.id !== account.id)];
        const rawList = dashboard.recent ?? dashboard.commissions ?? [];
        const commissions = rawList.map((item: any) => ({
          id: item.id,
          affiliateId: raw.id,
          orderId: item.order_id,
          orderNumber: item.order_number || undefined,
          buyerId: localUser?.id ?? authUser.id,
          sellerId: item.referred_user_id ? localId(item.referred_user_id) : undefined,
          subtotal: item.order_subtotal_paise,
          platformCommission:
            item.platform_commission_paise != null ? Number(item.platform_commission_paise) : undefined,
          rate: Number(item.commission_pct) / 100,
          amount: item.amount_paise,
          referralType: item.referral_type ?? undefined,
          status: item.status,
          returnWindowDays: item.return_window_days,
          eligibleAt: item.eligible_at ?? undefined,
          createdAt: item.created_at,
          approvedAt: item.approved_at ?? undefined,
          paidAt: item.paid_at ?? undefined,
        }));
        const remoteIds = new Set(commissions.map((item: any) => item.id));
        next.affiliateCommissions = [...commissions, ...(next.affiliateCommissions ?? []).filter((item) => !remoteIds.has(item.id) && item.id.startsWith("ac-"))];
      }

      if (localUser?.role === "admin") {
        const { data: adminData } = await supabase.rpc("admin_list_affiliates");
        if (adminData) {
          next.affiliates = (adminData.accounts ?? []).map((raw: any) => ({
            id: raw.id,
            userId: raw.user_id ? localId(raw.user_id) : undefined,
            name: raw.display_name ?? "Affiliate",
            code: raw.code,
            kind: raw.kind,
            email: raw.contact_email ?? undefined,
            commissionRate: Number(raw.commission_pct) / 100,
            referralMode: raw.referral_mode ?? "buyer",
            commissionBasis: raw.commission_basis ?? "subtotal",
            status: raw.status,
            createdAt: raw.created_at,
            totalClicks: Number(raw.clicks ?? 0),
            totalSignups: Number(raw.signups ?? 0),
            totalOrders: Number(raw.orders ?? 0),
          }));
          next.affiliateCommissions = (adminData.commissions ?? []).map((raw: any) => ({
            id: raw.id,
            affiliateId: raw.affiliate_id,
            orderId: raw.order_id,
            orderNumber: raw.order_number || undefined,
            buyerId: localId(raw.referred_user_id),
            subtotal: raw.order_subtotal_paise,
            platformCommission:
              raw.platform_commission_paise != null ? Number(raw.platform_commission_paise) : undefined,
            rate: Number(raw.commission_pct) / 100,
            amount: raw.amount_paise,
            referralType: raw.referral_type ?? undefined,
            status: raw.status,
            returnWindowDays: raw.return_window_days,
            eligibleAt: raw.eligible_at ?? undefined,
            createdAt: raw.created_at,
            approvedAt: raw.approved_at ?? undefined,
            paidAt: raw.paid_at ?? undefined,
          }));
        }
      }
      commit(next);
    } catch (error) {
      console.warn("[Supabase commerce sync]:", error);
    }
  }, [commit]);

  const refreshRemoteCommerce = useCallback(async () => {
    const { data: { user: authUser } } = await supabase.auth.getUser();
    if (authUser) await syncRemoteCommerce(authUser);
  }, [syncRemoteCommerce]);

  useEffect(() => {
    const channel = supabase
      .channel("commerce-updates-channel")
      .on("postgres_changes", { event: "*", schema: "public", table: "offers" }, () => {
        void refreshRemoteCommerce();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        void refreshRemoteCommerce();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "shipments" }, () => {
        void refreshRemoteCommerce();
      })
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [refreshRemoteCommerce]);

  // Sync Supabase Auth session into local user store (for Google OAuth redirects / GSI)
  useEffect(() => {
    const handleAuthUser = (sessionUser: any) => {
      if (!sessionUser) return;
      const current = dbRef.current;
      const email = sessionUser.email?.toLowerCase();
      if (!email) return;
      const next = clone(current);
      let existing = next.users.find((u) => u.id === sessionUser.id);
      if (!existing) {
        const legacy = next.users.find((u) => u.email.toLowerCase() === email && !UUID_RE.test(u.id));
        if (legacy) {
          legacy.id = sessionUser.id;
          // Never trust a local seed admin role before checking profiles under RLS.
          if (legacy.role === "admin") legacy.role = "client";
          existing = legacy;
        }
      }

      if (!existing) {
        const name =
          sessionUser.user_metadata?.full_name ||
          sessionUser.user_metadata?.name ||
          email.split("@")[0] ||
          "Member";
        existing = {
          id: sessionUser.id,
          name,
          email,
          password: "",
          role: "client",
          isSeller: true,
          sellerTier: "normal",
          phone: sessionUser.phone ?? undefined,
          avatar: sessionUser.user_metadata?.avatar_url ?? undefined,
          addresses: [],
          joinedAt: sessionUser.created_at ?? nowIso(),
          auctionConsent: true,
          location: "Trivandrum, Kerala",
        };
        next.users.push(existing);
      }

      if (next.sessionUserId !== existing.id) {
        next.sessionUserId = existing.id;
        commit(next);
      }

      void supabase
        .from("profiles")
        .select("id,email,full_name,role,is_seller,seller_tier,is_blocked,phone,avatar_url,created_at")
        .eq("id", sessionUser.id)
        .single()
        .then(({ data: profile }) => {
          if (!profile) return;
          const fresh = clone(dbRef.current);
          const idx = fresh.users.findIndex((u) => u.id === sessionUser.id);
          if (idx >= 0) {
            fresh.users[idx] = mapProfileToUser(profile, fresh.users[idx]);
          } else {
            fresh.users.push(mapProfileToUser(profile));
          }
          fresh.sessionUserId = sessionUser.id;
          commit(fresh);
        });
      const referralCode = getStoredRef();
      if (referralCode) {
        void supabase.rpc("affiliate_attribute_signup", { p_code: referralCode }).then(({ error }) => {
          if (error) console.warn("[Supabase affiliate attribution]:", error.message);
        });
      }
      void syncRemoteCommerce(sessionUser).then(() => syncFromSupabase());
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) handleAuthUser(session.user);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (session?.user) {
        handleAuthUser(session.user);
      } else if (event === "SIGNED_OUT") {
        const next = clone(dbRef.current);
        if (next.sessionUserId !== null) {
          next.sessionUserId = null;
          commit(next);
        }
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [commit, syncFromSupabase, syncRemoteCommerce]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = dbRef.current;
      const now = Date.now();
      const next = clone(current);
      if (advance(next, now)) commit(next);

      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return;
      for (const auction of current.auctions) {
        if (!UUID_RE.test(auction.id)) continue;
        const startMs = new Date(auction.startsAt).getTime();
        const endMs = new Date(auction.endsAt).getTime();
        if (
          auction.status === "scheduled" &&
          startMs <= now &&
          now < endMs &&
          (auction.sellerId === activeUser.id || activeUser.role === "admin") &&
          !startingAuctionsRef.current.has(auction.id)
        ) {
          startingAuctionsRef.current.add(auction.id);
          void Promise.resolve(supabase.rpc("start_auction", { p_auction_id: auction.id }))
            .then(({ error }) => {
              if (!error) void syncFromSupabase();
            })
            .catch(() => {
              startingAuctionsRef.current.delete(auction.id);
            });
        }
        if (
          auction.status === "live" &&
          endMs <= now &&
          !endingAuctionsRef.current.has(auction.id)
        ) {
          endingAuctionsRef.current.add(auction.id);
          void Promise.resolve(supabase.rpc("end_auction", { p_auction_id: auction.id }))
            .then(({ error }) => {
              if (!error) {
                void syncFromSupabase();
                void refreshRemoteCommerce();
              }
            })
            .catch(() => {
              endingAuctionsRef.current.delete(auction.id);
            });
        }
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [commit, refreshRemoteCommerce, syncFromSupabase]);

  const user = useMemo(
    () => db.users.find((candidate) => candidate.id === db.sessionUserId) ?? null,
    [db.users, db.sessionUserId],
  );

  const cartKey = user?.id ?? "guest";

  const cart = useMemo(() => {
    const lines = db.carts[cartKey] ?? [];
    return lines
      .map((line) => {
        const product = db.products.find((item) => item.id === line.productId);
        return product ? { line, product } : null;
      })
      .filter((entry): entry is { line: CartLine; product: Product } => Boolean(entry));
  }, [db.carts, db.products, cartKey]);

  const cartCount = cart.reduce((total, entry) => total + entry.line.quantity, 0);
  const cartSubtotal = cart.reduce(
    (total, entry) => total + entry.product.askingPrice * entry.line.quantity,
    0,
  );
  const favorites = db.favorites[cartKey] ?? [];
  const notifications = db.notifications.filter((item) => item.userId === user?.id);
  const unreadCount = notifications.filter((item) => !item.readAt).length;

  const login = useCallback(
    async (email: string, password: string): Promise<ActionResult> => {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      return error ? { ok: false, error: error.message } : { ok: true };
    },
    [commit],
  );

  const register = useCallback(
    async (input: { name: string; email: string; password: string; asSeller?: boolean }): Promise<ActionResult> => {
      if (input.password.length < 8) return { ok: false, error: "Use at least 8 characters for your password." };
      const referralCode = getStoredRef();
      const { data, error } = await supabase.auth.signUp({
        email: input.email.trim().toLowerCase(),
        password: input.password,
        options: {
          data: {
            full_name: input.name.trim(),
            ...(referralCode ? { referral_code: referralCode } : {}),
          },
        },
      });
      if (error) return { ok: false, error: error.message };
      if (!data.session) return { ok: false, error: "Check your email to confirm your account, then sign in." };
      return { ok: true };
    },
    [],
  );

  const signInWithGoogle = useCallback(
    async (idToken?: string): Promise<ActionResult> => {
      try {
        if (idToken) {
          const { data, error } = await supabase.auth.signInWithIdToken({
            provider: "google",
            token: idToken,
          });
          if (error) throw error;
          if (data.user) {
            const current = dbRef.current;
            const email = data.user.email?.toLowerCase() || "";
            const next = clone(current);
            let existing = next.users.find((u) => u.email.toLowerCase() === email);
            if (!existing) {
              const name =
                data.user.user_metadata?.full_name ||
                data.user.user_metadata?.name ||
                email.split("@")[0] ||
                "Google User";
              existing = {
                id: data.user.id || uid("u"),
                name,
                email,
                password: "",
                role: "client",
                isSeller: true,
                addresses: [],
                joinedAt: nowIso(),
                auctionConsent: true,
                location: "Trivandrum, Kerala",
              };
              next.users.push(existing);
            }
            next.sessionUserId = existing.id;
            commit(next);
            return { ok: true };
          }
        } else {
          const { error } = await supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
              redirectTo: `${window.location.origin}/account`,
            },
          });
          if (error) throw error;
          return { ok: true };
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message || "Google sign in failed" };
      }
    },
    [commit],
  );

  const logout = useCallback(() => {
    const next = clone(dbRef.current);
    next.sessionUserId = null;
    commit(next);
    supabase.auth.signOut().catch((err) => {
      console.warn("[Supabase Auth signOut]:", err.message);
    });
  }, [commit]);

  const addToCart = useCallback(
    (productId: string, quantity = 1): ActionResult => {
      const current = dbRef.current;
      const product = current.products.find((item) => item.id === productId);
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!product) return { ok: false, error: "Listing not found." };
      if (product.status !== "active") return { ok: false, error: "This item is not available right now." };
      if (activeUser && product.sellerId === activeUser.id) {
        return { ok: false, error: "This is your own listing." };
      }
      const key = activeUser?.id ?? "guest";
      const next = clone(current);
      const lines = next.carts[key] ?? [];
      const existing = lines.find((line) => line.productId === productId);
      if (existing) {
        if (product.isUnique) return { ok: true };
        existing.quantity = Math.min(product.quantity, existing.quantity + quantity);
      } else {
        lines.push({ productId, quantity: product.isUnique ? 1 : Math.min(quantity, product.quantity) });
      }
      next.carts[key] = lines;
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const removeFromCart = useCallback(
    (productId: string) => {
      const current = dbRef.current;
      const key = current.sessionUserId ?? "guest";
      const next = clone(current);
      next.carts[key] = (next.carts[key] ?? []).filter((line) => line.productId !== productId);
      commit(next);
    },
    [commit],
  );

  const setCartQuantity = useCallback(
    (productId: string, quantity: number) => {
      const current = dbRef.current;
      const key = current.sessionUserId ?? "guest";
      const product = current.products.find((item) => item.id === productId);
      if (!product) return;
      const next = clone(current);
      const lines = next.carts[key] ?? [];
      const line = lines.find((item) => item.productId === productId);
      if (!line) return;
      if (quantity <= 0) {
        next.carts[key] = lines.filter((item) => item.productId !== productId);
      } else {
        line.quantity = Math.min(quantity, product.quantity);
      }
      commit(next);
    },
    [commit],
  );

  const clearCart = useCallback(() => {
    const next = clone(dbRef.current);
    next.carts[next.sessionUserId ?? "guest"] = [];
    commit(next);
  }, [commit]);

  const toggleFavorite = useCallback(
    (productId: string) => {
      const current = dbRef.current;
      const key = current.sessionUserId ?? "guest";
      const next = clone(current);
      const list = next.favorites[key] ?? [];
      next.favorites[key] = list.includes(productId)
        ? list.filter((id) => id !== productId)
        : [...list, productId];
      commit(next);
    },
    [commit],
  );

  const makeOffer = useCallback(
    async (productId: string, amount: number): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in to make an offer." };
      const product = current.products.find(
        (item) => item.id === productId || item.serverId === productId,
      );
      if (!product) return { ok: false, error: "Listing not found." };
      if (product.sellerId === activeUser.id) return { ok: false, error: "This is your own listing." };
      if (product.status !== "active") return { ok: false, error: "This listing is not open for offers." };
      if (!product.allowOffers) return { ok: false, error: "The seller is not accepting offers on this item." };
      if (!Number.isInteger(amount) || amount <= 0) return { ok: false, error: "Enter a valid offer amount." };
      if (amount >= product.askingPrice) return { ok: false, error: "That is at or above the asking price. Use Buy now instead." };

      const remoteProdId = remoteProductId(product);
      if (!remoteProdId) return { ok: false, error: "Only live server listings accept offers." };

      const { data: offerId, error } = await supabase.rpc("make_offer", {
        p_product_id: remoteProdId,
        p_amount_paise: amount,
        p_message: null,
      });
      if (error || !offerId) {
        return { ok: false, error: error?.message || "Could not send your offer." };
      }

      const next = clone(dbRef.current);
      next.offers.unshift({
        id: offerId as string,
        productId: remoteProdId,
        buyerId: activeUser.id,
        sellerId: product.sellerId,
        amount,
        message: undefined,
        status: "pending",
        createdAt: nowIso(),
        expiresAt: futureIso(next.settings.offerValidityHours),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const respondToOffer = useCallback(
    async (offerId: string, accept: boolean): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const offer = current.offers.find((item) => item.id === offerId);
      if (!activeUser || !offer) return { ok: false, error: "Offer not found." };
      if (!["pending", "counter_offered"].includes(offer.status)) {
        return { ok: false, error: "This offer is no longer open for responses." };
      }

      const isSeller = offer.sellerId === activeUser.id;
      const isBuyer = offer.buyerId === activeUser.id;
      if (offer.status === "counter_offered" && offer.lastCounterBy === "seller") {
        if (!isBuyer && activeUser.role !== "admin") {
          return { ok: false, error: "Only the buyer can respond to this counter-offer." };
        }
      } else {
        if (!isSeller && activeUser.role !== "admin") {
          return { ok: false, error: "Only the seller can respond to this offer." };
        }
      }

      if (!UUID_RE.test(offerId)) {
        return { ok: false, error: "Only server offers can be updated." };
      }

      const { error } = await supabase.rpc("respond_to_offer", {
        p_offer_id: offerId,
        p_accept: accept,
      });
      if (error) return { ok: false, error: error.message };

      await Promise.all([syncFromSupabase(), refreshRemoteCommerce()]);
      return { ok: true };
    },
    [refreshRemoteCommerce, syncFromSupabase],
  );

  const counterOffer = useCallback(
    async (offerId: string, counterAmount: number, message?: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const offer = current.offers.find((item) => item.id === offerId);
      if (!activeUser || !offer) return { ok: false, error: "Offer not found." };
      if (offer.sellerId !== activeUser.id && offer.buyerId !== activeUser.id) {
        return { ok: false, error: "Unauthorized to counter this offer." };
      }
      if (!["pending", "counter_offered"].includes(offer.status)) {
        return { ok: false, error: "This offer can no longer be negotiated." };
      }
      if (!Number.isInteger(counterAmount) || counterAmount <= 0) {
        return { ok: false, error: "Enter a valid counter offer amount." };
      }
      const product = current.products.find((item) => item.id === offer.productId);
      if (!product) return { ok: false, error: "Listing not found." };
      if (counterAmount >= product.askingPrice) {
        return { ok: false, error: "Counter offer must be below the original asking price." };
      }
      if (!UUID_RE.test(offerId)) {
        return { ok: false, error: "Only server offers can be countered." };
      }

      const { error } = await supabase.rpc("counter_offer", {
        p_offer_id: offerId,
        p_counter_amount_paise: counterAmount,
        p_message: message?.trim() || "",
      });
      if (error) return { ok: false, error: error.message };

      await refreshRemoteCommerce();
      return { ok: true };
    },
    [refreshRemoteCommerce],
  );

  const cancelOffer = useCallback(
    async (offerId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const offer = current.offers.find((item) => item.id === offerId);
      if (!offer) return { ok: false, error: "Offer not found." };
      if (offer.buyerId !== current.sessionUserId) return { ok: false, error: "Not your offer." };
      if (!["pending", "accepted"].includes(offer.status)) return { ok: false, error: "This offer cannot be cancelled." };
      if (!UUID_RE.test(offerId)) return { ok: false, error: "Only server offers can be cancelled." };

      const { error } = await supabase.rpc("cancel_offer", { p_offer_id: offerId });
      if (error) return { ok: false, error: error.message };

      await Promise.all([syncFromSupabase(), refreshRemoteCommerce()]);
      return { ok: true };
    },
    [refreshRemoteCommerce, syncFromSupabase],
  );

  const createOrders = useCallback(
    (input: { addressId: string; productId?: string; offerId?: string; quantity?: number }) => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false as const, error: "Sign in to check out." };
      const address = activeUser.addresses.find((item) => item.id === input.addressId);
      if (!address) return { ok: false as const, error: "Choose a delivery address." };
      if (!isValidIndianPincode(address.pincode)) {
        return {
          ok: false as const,
          error: "Enter a valid six-digit Indian PIN code.",
        };
      }

      let groups: { sellerId: string; items: { product: Product; quantity: number; unitPrice?: number }[] }[] = [];
      let offer: Offer | undefined;
      let source: Order["source"] = "cart";

      if (input.offerId) {
        offer = current.offers.find((item) => item.id === input.offerId);
        if (!offer || offer.buyerId !== activeUser.id) {
          return { ok: false as const, error: "Offer not found." };
        }
        if (!["accepted", "converted"].includes(offer.status)) {
          return { ok: false as const, error: "This offer is not ready for checkout." };
        }
        const offerRecord = offer;
        if (
          current.orders.some(
            (order) => order.offerId === offerRecord.id && order.status === "pending_payment",
          )
        ) {
          return { ok: false as const, error: "This offer already has a pending checkout." };
        }
        if (offerRecord.checkoutExpiresAt && new Date(offerRecord.checkoutExpiresAt).getTime() < Date.now()) {
          return { ok: false as const, error: "This offer checkout has expired." };
        }
        const product = current.products.find((item) => item.id === offerRecord.productId);
        if (!product) return { ok: false as const, error: "Listing not found." };
        groups = [{ sellerId: product.sellerId, items: [{ product, quantity: 1, unitPrice: offerRecord.amount }] }];
        source = "offer";
      } else if (input.productId) {
        const product = current.products.find((item) => item.id === input.productId);
        if (!product) return { ok: false as const, error: "Listing not found." };
        if (product.status !== "active" && product.status !== "reserved") return { ok: false as const, error: "This item is no longer available." };
        if (product.sellerId === activeUser.id) return { ok: false as const, error: "You cannot buy your own listing." };
        groups = [
          {
            sellerId: product.sellerId,
            items: [{ product, quantity: Math.max(1, Math.min(input.quantity ?? 1, product.quantity)) }],
          },
        ];
        source = "buy_now";
      } else {
        const key = activeUser.id;
        const lines = current.carts[key] ?? [];
        if (!lines.length) return { ok: false as const, error: "Your cart is empty." };
        for (const line of lines) {
          const product = current.products.find((item) => item.id === line.productId);
          if (!product) return { ok: false as const, error: "An item in your cart no longer exists." };
          if (product.status !== "active" && product.status !== "reserved") {
            return { ok: false as const, error: `${product.title} is no longer available. Remove it from the cart.` };
          }
          if (product.sellerId === activeUser.id) {
            return { ok: false as const, error: "Remove your own listing from the cart." };
          }
          const group = groups.find((item) => item.sellerId === product.sellerId);
          if (group) group.items.push({ product, quantity: line.quantity });
          else groups.push({ sellerId: product.sellerId, items: [{ product, quantity: line.quantity }] });
        }
        source = "cart";
      }

      const next = clone(current);
      const checkoutGroupId = uid("cg");
      const orderIds: string[] = [];
      for (const [index, group] of groups.entries()) {
        const order = createOrder(next, {
          buyerId: activeUser.id,
          sellerId: group.sellerId,
          items: group.items,
          address,
          source,
          offerId: offer?.id,
          checkoutGroupId,
          platformFee: index === 0 ? BUYER_PLATFORM_FEE_PAISE : 0,
        });
        orderIds.push(order.id);
        pushNotification(
          next,
          group.sellerId,
          "order_created",
          "New order received",
          `${activeUser.name} placed order ${order.number}. Payment is pending.`,
          "/seller?tab=orders",
        );
      }
      markProductsReserved(
        next,
        groups.flatMap((group) => group.items.map((item) => item.product.id)),
      );
      for (const group of groups) {
        for (const item of group.items) {
          const product = next.products.find((p) => p.id === item.product.id);
          if (product && (product.quantity <= 1 || product.isUnique)) {
            product.quantity = 0;
            product.status = "sold";
          }
        }
      }
      if (source === "cart") {
        const cartLines = next.carts[activeUser.id] ?? [];
        const purchased = new Set(groups.flatMap((group) => group.items.map((item) => item.product.id)));
        next.carts[activeUser.id] = cartLines.filter((line) => !purchased.has(line.productId));
      }
      if (offer) {
        const target = next.offers.find((item) => item.id === offer.id);
        if (target) target.status = "converted";
      }
      commit(next);
      return { ok: true as const, orderIds };
    },
    [commit],
  );

  const payOrders = useCallback(
    (orderIds: string[]): ActionResult => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in to pay." };
      const targets = current.orders.filter(
        (order) => orderIds.includes(order.id) && order.buyerId === activeUser.id,
      );
      if (!targets.length) return { ok: false, error: "Order not found." };
      if (targets.some((order) => order.status !== "pending_payment")) {
        return { ok: false, error: "This order is not awaiting payment." };
      }
      const next = clone(current);
      // A customer who arrived through a link but was already signed in gets
      // credited on their first paid order. First attribution always wins.
      const buyer = next.users.find((item) => item.id === activeUser.id);
      if (buyer && !buyer.referredBy) {
        const storedCode = getStoredRef();
        const account = storedCode ? findAffiliateByCode(storedCode, next.affiliates) : null;
        if (account && account.status === "active") buyer.referredBy = account.id;
      }
      for (const target of next.orders.filter((order) => orderIds.includes(order.id))) {
        target.status = "paid";
        target.paymentStatus = "paid";
        target.paidAt = nowIso();
        target.shipment = {
          status: "pending_pickup",
          events: [
            {
              status: "pending_pickup",
              at: nowIso(),
              note: "Payment confirmed. Seller notified to arrange pickup.",
            },
          ],
        };
        for (const item of target.items) {
          const product = next.products.find((candidate) => candidate.id === item.productId);
          if (!product) continue;
          if (product.quantity <= item.quantity || product.quantity <= 1 || product.isUnique) {
            product.quantity = 0;
            product.status = "sold";
          } else {
            product.quantity -= item.quantity;
            product.status = product.quantity === 0 ? "sold" : "active";
          }
        }
        creditAffiliate(next, target);
        if (target.offerId) {
          const offer = next.offers.find((item) => item.id === target.offerId);
          if (offer) offer.status = "converted";
        }
        if (target.auctionId) {
          const auction = next.auctions.find((item) => item.id === target.auctionId);
          if (auction?.financial) {
            next.settlements.unshift({
              id: uid("s"),
              sellerId: target.sellerId,
              orderId: target.id,
              auctionId: target.auctionId,
              source: "auction",
              askingPrice: auction.financial.askingPrice,
              winningBid: auction.financial.winningBid,
              sellerPayout: auction.financial.sellerPayout,
              platformSubsidy: auction.financial.platformSubsidy,
              platformCommission: auction.financial.platformCommission,
              buyerPlatformFee: target.platformFee ?? 0,
              paymentFee: 0,
              status: "pending",
              createdAt: nowIso(),
            });
          }
        } else {
          const seller = next.users.find((u) => u.id === target.sellerId);
          const split = calculateFeeSplit(target.subtotal, {
            sellerTier: seller?.sellerTier,
            settings: next.settings,
          });
          next.settlements.unshift({
            id: uid("s"),
            sellerId: target.sellerId,
            orderId: target.id,
            source: target.source === "offer" ? "offer" : "marketplace",
            askingPrice: target.subtotal,
            sellerPayout: split.sellerPayoutPaise,
            platformSubsidy: 0,
            platformCommission: split.sellerCommissionPaise,
            buyerPlatformFee: target.platformFee ?? 0,
            paymentFee: 0,
            status: "pending",
            createdAt: nowIso(),
          });
        }
        pushNotification(
          next,
          target.buyerId,
          "payment_confirmed",
          "Payment confirmed",
          `Order ${target.number} is confirmed. The seller will arrange pickup.`,
          `/orders/${target.id}`,
        );
        pushNotification(
          next,
          target.sellerId,
          "order_paid",
          "Order paid",
          `Order ${target.number} is paid. Arrange pickup for the buyer.`,
          "/seller?tab=orders",
        );
      }
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const cancelOrder = useCallback(
    (orderId: string): ActionResult => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const order = current.orders.find((item) => item.id === orderId);
      if (!activeUser || !order) return { ok: false, error: "Order not found." };
      if (order.buyerId !== activeUser.id && order.sellerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Not your order." };
      }
      if (activeUser.role !== "admin" && order.source === "auction") {
        return { ok: false, error: "Auction wins are final. Auction orders can't be cancelled." };
      }
      if (["shipped", "delivered", "cancelled", "returned"].includes(order.status)) {
        return { ok: false, error: "This order can no longer be cancelled." };
      }
      if (
        order.shipment &&
        ["picked_up", "in_transit", "out_for_delivery", "delivered", "returned"].includes(order.shipment.status)
      ) {
        return { ok: false, error: "The parcel has been picked up. Orders can only be cancelled before pickup." };
      }
      const next = clone(current);
      const target = next.orders.find((item) => item.id === orderId)!;
      target.status = "cancelled";
      target.cancelledAt = nowIso();
      voidAffiliateForOrder(next, target.id);
      void Promise.resolve(supabase.rpc("cancel_order", { p_order_id: orderId, p_reason: "Cancelled by user/admin" })).catch((err: any) => console.warn("[Supabase cancel_order]:", err?.message));
      if (target.paymentStatus === "paid") target.paymentStatus = "refunded";
      for (const item of target.items) {
        const product = next.products.find((candidate) => candidate.id === item.productId);
        if (product && product.status !== "sold") product.status = "active";
      }
      pushNotification(
        next,
        target.buyerId === activeUser.id ? target.sellerId : target.buyerId,
        "order_cancelled",
        "Order cancelled",
        `Order ${target.number} was cancelled.`,
        `/orders/${target.id}`,
      );
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const requestReturn = useCallback(
    (orderId: string): ActionResult => {
      const current = dbRef.current;
      const order = current.orders.find((item) => item.id === orderId);
      if (!order) return { ok: false, error: "Order not found." };
      if (order.buyerId !== current.sessionUserId) return { ok: false, error: "Not your order." };
      if (order.status !== "delivered") return { ok: false, error: "Only delivered orders can be returned." };
      if (order.source === "auction") {
        return {
          ok: false,
          error: "Auction wins are final. If the item is damaged or not as described, report the issue and our team will review it.",
        };
      }
      const next = clone(current);
      const target = next.orders.find((item) => item.id === orderId)!;
      target.status = "returned";
      voidAffiliateForOrder(next, target.id);
      if (target.shipment) {
        target.shipment.status = "returned";
        target.shipment.events.push({
          status: "returned",
          at: nowIso(),
          note: "Return requested by buyer.",
        });
      }
      pushNotification(
        next,
        target.sellerId,
        "return_requested",
        "Return requested",
        `The buyer requested a return for order ${target.number}.`,
        "/seller?tab=orders",
      );
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const addReview = useCallback(
    (orderId: string, rating: number, comment: string): ActionResult => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const order = current.orders.find((item) => item.id === orderId);
      if (!activeUser || !order) return { ok: false, error: "Order not found." };
      if (order.buyerId !== activeUser.id) return { ok: false, error: "Only the buyer can review this order." };
      if (order.status !== "delivered") return { ok: false, error: "Reviews open after delivery." };
      if (current.reviews.some((review) => review.orderId === orderId)) {
        return { ok: false, error: "You already reviewed this order." };
      }
      const next = clone(current);
      const review: Review = {
        id: uid("r"),
        orderId,
        productId: order.items[0]?.productId ?? "",
        buyerId: activeUser.id,
        sellerId: order.sellerId,
        rating,
        comment: comment.trim() || undefined,
        createdAt: nowIso(),
      };
      next.reviews.unshift(review);
      pushNotification(
        next,
        order.sellerId,
        "review_received",
        "New review",
        `${activeUser.name} left a ${rating}-star review.`,
        "/seller?tab=overview",
      );
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const advanceShipment = useCallback(
    async (
      orderId: string,
      status: NonNullable<Order["shipment"]>["status"],
      detail?: { provider?: string; awb?: string; trackingUrl?: string; note?: string },
    ): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const order = current.orders.find((item) => item.id === orderId);
      if (!activeUser || !order) return { ok: false, error: "Order not found." };
      if (order.sellerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Only the seller or an admin can update delivery." };
      }
      if (order.status === "cancelled" || order.status === "expired") {
        return { ok: false, error: "This order is closed." };
      }
      if (!UUID_RE.test(orderId)) {
        return { ok: false, error: "Only server orders can update delivery status." };
      }

      const { error } = await supabase.rpc("advance_shipment", {
        p_order_id: orderId,
        p_status: status,
        p_provider: detail?.provider || null,
        p_awb: detail?.awb || null,
        p_tracking_url: detail?.trackingUrl || null,
        p_note: detail?.note || "",
      });
      if (error) return { ok: false, error: error.message };

      await refreshRemoteCommerce();
      return { ok: true };
    },
    [refreshRemoteCommerce],
  );

  const createListing = useCallback(
    async (
      input: ListingInput,
    ): Promise<{ ok: true; productId: string } | { ok: false; error: string }> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in to list an item." };
      if (!input.title.trim()) return { ok: false, error: "Add a title." };
      if (input.title.trim().length < 3) {
        return { ok: false, error: "Title must be at least 3 characters." };
      }
      if (!input.description.trim()) return { ok: false, error: "Add a description." };
      if (!Number.isInteger(input.askingPrice) || input.askingPrice <= 0) {
        return { ok: false, error: "Enter a valid asking price." };
      }
      if (!Number.isInteger(input.quantity) || input.quantity < 1) {
        return { ok: false, error: "Quantity must be at least 1." };
      }
      if (!input.images.length) return { ok: false, error: "Add at least one photo." };

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user?.id) {
        return {
          ok: false,
          error: "Your sign-in session expired. Please sign in again to publish your listing.",
        };
      }

      const saved = await saveListingOnServer(session.user.id, input, input.images);
      if (!saved.ok) return saved;
      const savedId = saved.productId;

      if (activeUser.role === "admin") {
        const { error: approveError } = await supabase.rpc("admin_review_product", {
          p_product_id: savedId,
          p_approve: true,
        });
        if (approveError) {
          console.warn("[Supabase admin_review_product publish]:", approveError.message);
        }
      }

      await syncFromSupabase();
      const next = clone(dbRef.current);
      const seller = next.users.find((item) => item.id === activeUser.id);
      if (seller) {
        seller.isSeller = true;
        if (seller.role === "buyer") seller.role = "seller";
      }
      const syncedProduct = next.products.find((item) => item.id === savedId);
      const isLive = syncedProduct ? syncedProduct.status === "active" : next.settings.sellerAutoApprove;
      pushNotification(
        next,
        activeUser.id,
        "listing_created",
        isLive ? "Your listing is live" : "Your listing is in review",
        isLive
          ? `${input.title.trim()} is now visible on the marketplace.`
          : `${input.title.trim()} will go live after an admin review.`,
        "/seller?tab=listings",
      );
      commit(next);
      return { ok: true, productId: savedId as string };
    },
    [commit, syncFromSupabase],
  );

  const updateListing = useCallback(
    async (
      productId: string,
      patch: Partial<ListingInput> & { status?: ProductStatus },
    ): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const product = current.products.find(
        (item) => item.id === productId || item.serverId === productId,
      );
      if (!activeUser || !product) return { ok: false, error: "Listing not found." };
      if (product.sellerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Not your listing." };
      }

      const merged: Product = {
        ...product,
        ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.brand !== undefined ? { brand: patch.brand.trim() || undefined } : {}),
        ...(patch.condition !== undefined ? { condition: patch.condition } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.subcategory !== undefined ? { subcategory: patch.subcategory } : {}),
        ...(patch.askingPrice !== undefined ? { askingPrice: patch.askingPrice } : {}),
        ...(patch.images !== undefined ? { images: patch.images } : {}),
        ...(patch.size !== undefined ? { size: patch.size.trim() || undefined } : {}),
        ...(patch.quantity !== undefined
          ? { quantity: patch.quantity, isUnique: patch.quantity === 1 }
          : {}),
        ...(patch.location !== undefined ? { location: patch.location } : {}),
        ...(patch.shippingFee !== undefined ? { shippingFee: patch.shippingFee } : {}),
        ...(patch.allowOffers !== undefined ? { allowOffers: patch.allowOffers } : {}),
        ...(patch.auctionConsent !== undefined ? { auctionConsent: patch.auctionConsent } : {}),
        ...(patch.status ? { status: patch.status } : {}),
      };

      if (merged.title.length < 3) {
        return { ok: false, error: "Title must be at least 3 characters." };
      }
      if (!merged.description) return { ok: false, error: "Add a description." };
      if (!Number.isInteger(merged.askingPrice) || merged.askingPrice <= 0) {
        return { ok: false, error: "Enter a valid asking price." };
      }

      const remoteId = remoteProductId(merged);
      if (remoteId) {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user?.id) {
          return { ok: false, error: "Please sign in again to save listing changes." };
        }
        const saved = await saveListingOnServer(session.user.id, merged, merged.images, remoteId);
        if (!saved.ok) return saved;
        await syncFromSupabase();
        return { ok: true };
      }

      const next = clone(current);
      const index = next.products.findIndex((item) => item.id === product.id);
      if (index >= 0) next.products[index] = merged;
      commit(next);
      return { ok: true };
    },
    [commit, syncFromSupabase],
  );

  const removeListing = useCallback(
    async (productId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const product = current.products.find(
        (item) => item.id === productId || item.serverId === productId,
      );
      if (!activeUser || !product) return { ok: false, error: "Listing not found." };
      if (product.sellerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Not your listing." };
      }

      const remoteId = remoteProductId(product);
      if (remoteId) {
        const { error } = await supabase.rpc("seller_set_listing_status", {
          p_product_id: remoteId,
          p_status: "removed",
        });
        if (error) return { ok: false, error: error.message };
      }

      const next = clone(dbRef.current);
      const target = next.products.find(
        (item) => item.id === product.id || item.serverId === productId,
      );
      if (target) target.status = "removed";
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const toggleListingAvailability = useCallback(
    async (productId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      const product = current.products.find(
        (item) => item.id === productId || item.serverId === productId,
      );
      if (!activeUser || !product) return { ok: false, error: "Listing not found." };
      if (product.sellerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Not your listing." };
      }

      const nextStatus: ProductStatus = product.status === "active" ? "draft" : "active";
      const remoteId = remoteProductId(product);
      if (remoteId) {
        const { error } = await supabase.rpc("seller_set_listing_status", {
          p_product_id: remoteId,
          p_status: nextStatus,
        });
        if (error) return { ok: false, error: error.message };
      }

      const next = clone(dbRef.current);
      const target = next.products.find(
        (item) => item.id === product.id || item.serverId === productId,
      );
      if (target) target.status = nextStatus;
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const reportProduct = useCallback(
    async (productId: string, reason: string, details?: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in to report a listing." };
      if (!reason.trim()) return { ok: false, error: "Choose a reason." };

      const product = current.products.find((item) => item.id === productId || item.serverId === productId);
      const remoteProdId = product ? remoteProductId(product) : (UUID_RE.test(productId) ? productId : null);
      if (!remoteProdId) return { ok: false, error: "Demo listings cannot be reported." };

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) return { ok: false, error: "Sign in to report a listing." };

      const { data: inserted, error } = await supabase
        .from("product_reports")
        .insert({
          product_id: remoteProdId,
          reporter_id: authData.user.id,
          reason: reason.trim(),
          details: details?.trim() || null,
        })
        .select("*")
        .single();
      if (error || !inserted) {
        return { ok: false, error: error?.message || "Could not submit report." };
      }

      const next = clone(dbRef.current);
      next.reports.unshift({
        id: inserted.id,
        productId: inserted.product_id,
        reporterId: inserted.reporter_id,
        reason: inserted.reason,
        details: inserted.details ?? undefined,
        status: inserted.status,
        createdAt: inserted.created_at,
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const placeBid = useCallback(
    async (auctionId: string, amount: number): Promise<PlaceBidResult> => {
      if (!Number.isInteger(amount) || amount <= 0) return { ok: false, error: "Enter a valid bid." };
      if (amount > 200_000_000) return { ok: false, error: "Bid exceeds maximum allowed limit." };

      const current = dbRef.current;
      const auctionSnapshot = current.auctions.find((item) => item.id === auctionId);
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (auctionSnapshot) {
        const minIncrement = Math.max(auctionSnapshot.minIncrement, current.settings.auctionMinIncrement);
        const minBid = auctionSnapshot.currentBid != null
          ? auctionSnapshot.currentBid + minIncrement
          : auctionSnapshot.startingPrice;
        if (amount < minBid) {
          return {
            ok: false,
            error: `Bid must be at least ₹${Math.round(minBid / 100).toLocaleString("en-IN")}.`,
          };
        }
        if (activeUser) {
          const oneMinuteAgo = Date.now() - 60_000;
          const recentBids = auctionSnapshot.bids.filter(
            (bid) => bid.bidderId === activeUser.id && new Date(bid.createdAt).getTime() > oneMinuteAgo,
          ).length;
          if (recentBids >= Math.max(1, current.settings.bidRateLimitPerMinute)) {
            return { ok: false, error: "Too many bids. Slow down and try again shortly." };
          }
        }
      }

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) return { ok: false, error: "Sign in to bid." };
      const { data, error } = await supabase.rpc("place_bid", {
        p_auction_id: auctionId,
        p_amount_paise: amount,
      });
      if (error) return { ok: false, error: error.message };

      const [{ data: row }, { data: publicBids }] = await Promise.all([
        supabase.from("auctions").select("*").eq("id", auctionId).maybeSingle(),
        supabase.from("public_bids").select("*").eq("auction_id", auctionId).order("created_at", { ascending: false }),
      ]);
      if (row) {
        const next = clone(dbRef.current);
        const auction = next.auctions.find((item) => item.id === auctionId);
        if (auction) {
          auction.status = row.status;
          auction.startsAt = row.starts_at;
          auction.endsAt = row.ends_at;
          auction.currentBid = row.current_bid_paise ?? undefined;
          auction.highestBidderId = row.highest_bidder_id === authData.user.id
            ? next.users.find((item) => item.email.toLowerCase() === authData.user.email?.toLowerCase())?.id
            : row.highest_bidder_id ?? undefined;
          auction.bidCount = row.bid_count;
          auction.bids = (publicBids ?? []).map((bid: any) => ({
            id: bid.id,
            auctionId,
            bidderId: bid.bidder_id ?? "",
            amount: bid.amount_paise,
            alias: bid.alias,
            createdAt: bid.created_at,
          }));
          commit(next);
        }
      }
      return { ok: true, amount: data.amount_paise ?? amount, extended: Boolean(data.extended) };
    },
    [commit],
  );

  const markNotificationRead = useCallback(
    (id: string) => {
      const next = clone(dbRef.current);
      const target = next.notifications.find((item) => item.id === id);
      if (target && !target.readAt) {
        target.readAt = nowIso();
        commit(next);
      }
    },
    [commit],
  );

  const markAllNotificationsRead = useCallback(() => {
    const next = clone(dbRef.current);
    let changed = false;
    for (const notification of next.notifications) {
      if (notification.userId === next.sessionUserId && !notification.readAt) {
        notification.readAt = nowIso();
        changed = true;
      }
    }
    if (changed) commit(next);
  }, [commit]);

  const saveAddress = useCallback(
    async (address: Omit<Address, "id"> & { id?: string }): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in to save an address." };
      if (!address.line1.trim() || !address.pincode.trim()) {
        return { ok: false, error: "Address line and pincode are required." };
      }
      if (!isValidIndianPincode(address.pincode.trim())) {
        return { ok: false, error: "Enter a valid six-digit Indian PIN code." };
      }

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) return { ok: false, error: "Sign in to save an address." };
      const uid = authData.user.id;
      const shouldBeDefault = Boolean(address.isDefault || !activeUser.addresses.length);

      if (shouldBeDefault) {
        await supabase.from("addresses").update({ is_default: false }).eq("user_id", uid);
      }

      const rowPayload = {
        user_id: uid,
        label: address.label || "Home",
        recipient_name: address.name.trim(),
        phone: address.phone.trim(),
        line1: address.line1.trim(),
        line2: address.line2?.trim() || null,
        city: address.city.trim(),
        state: address.state.trim(),
        pincode: address.pincode.trim(),
        is_default: shouldBeDefault,
      };

      const isExistingUuid = Boolean(address.id && UUID_RE.test(address.id));
      const { data: savedRow, error } = isExistingUuid
        ? await supabase
            .from("addresses")
            .update(rowPayload)
            .eq("id", address.id!)
            .eq("user_id", uid)
            .select("*")
            .single()
        : await supabase.from("addresses").insert(rowPayload).select("*").single();

      if (error || !savedRow) {
        return { ok: false, error: error?.message || "Could not save address." };
      }

      const savedAddress: Address = {
        id: savedRow.id,
        label: savedRow.label || "Home",
        name: savedRow.recipient_name || "",
        phone: savedRow.phone || "",
        line1: savedRow.line1 || "",
        line2: savedRow.line2 ?? undefined,
        city: savedRow.city || "",
        state: savedRow.state || "",
        pincode: savedRow.pincode || "",
        isDefault: Boolean(savedRow.is_default),
      };

      const next = clone(dbRef.current);
      const user = next.users.find((item) => item.id === activeUser.id);
      if (user) {
        if (savedAddress.isDefault) {
          user.addresses = user.addresses.map((item) => ({ ...item, isDefault: false }));
        }
        const idx = user.addresses.findIndex((item) => item.id === savedAddress.id);
        if (idx >= 0) user.addresses[idx] = savedAddress;
        else user.addresses.push(savedAddress);
      }
      commit(next);
      return { ok: true, addressId: savedAddress.id };
    },
    [commit],
  );

  const removeAddress = useCallback(
    async (addressId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in required." };

      if (UUID_RE.test(addressId)) {
        const { data: authData } = await supabase.auth.getUser();
        if (!authData.user) return { ok: false, error: "Sign in required." };
        const { error } = await supabase
          .from("addresses")
          .delete()
          .eq("id", addressId)
          .eq("user_id", authData.user.id);
        if (error) return { ok: false, error: error.message };
      }

      const next = clone(dbRef.current);
      const user = next.users.find((item) => item.id === activeUser.id);
      if (user) {
        user.addresses = user.addresses.filter((item) => item.id !== addressId);
        if (user.addresses.length && !user.addresses.some((item) => item.isDefault)) {
          user.addresses[0].isDefault = true;
        }
      }
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const updateOrderAddress = useCallback(
    (orderId: string, address: Address): ActionResult => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in required." };
      const order = current.orders.find((item) => item.id === orderId);
      if (!order) return { ok: false, error: "Order not found." };
      if (order.buyerId !== activeUser.id && activeUser.role !== "admin") {
        return { ok: false, error: "Not your order." };
      }
      if (order.status !== "pending_payment") {
        return { ok: false, error: "Address can only be updated before payment." };
      }
      if (!isValidIndianPincode(address.pincode)) {
        return { ok: false, error: "Enter a valid six-digit Indian PIN code." };
      }
      const next = clone(current);
      const target = next.orders.find((item) => item.id === orderId);
      if (target) {
        target.address = address;
        commit(next);
      }
      return { ok: true };
    },
    [commit],
  );

  const updateProfile = useCallback(
    async (patch: {
      name?: string;
      phone?: string;
      bio?: string;
      location?: string;
      auctionConsent?: boolean;
    }): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser) return { ok: false, error: "Sign in first." };
      if (patch.name !== undefined && !patch.name.trim()) {
        return { ok: false, error: "Name cannot be empty." };
      }

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) return { ok: false, error: "Sign in first." };

      const profilePatch: Record<string, unknown> = {};
      if (patch.name !== undefined) profilePatch.full_name = patch.name.trim();
      if (patch.phone !== undefined) profilePatch.phone = patch.phone.trim() || null;

      if (Object.keys(profilePatch).length > 0) {
        const { error: profErr } = await supabase
          .from("profiles")
          .update(profilePatch)
          .eq("id", authData.user.id);
        if (profErr) return { ok: false, error: profErr.message };
      }

      const sellerPatch: Record<string, unknown> = {};
      if (patch.name !== undefined) sellerPatch.display_name = patch.name.trim();
      if (patch.bio !== undefined) sellerPatch.bio = patch.bio.trim();
      if (patch.location !== undefined) sellerPatch.location = patch.location.trim();

      if (Object.keys(sellerPatch).length > 0) {
        const { error: sellerErr } = await supabase
          .from("seller_profiles")
          .update(sellerPatch)
          .eq("user_id", authData.user.id);
        if (sellerErr) return { ok: false, error: sellerErr.message };
      }

      const next = clone(dbRef.current);
      const user = next.users.find((item) => item.id === activeUser.id);
      if (user) {
        if (patch.name !== undefined) user.name = patch.name.trim();
        if (patch.phone !== undefined) user.phone = patch.phone.trim();
        if (patch.bio !== undefined) user.bio = patch.bio.trim();
        if (patch.location !== undefined) user.location = patch.location.trim();
        if (patch.auctionConsent !== undefined) user.auctionConsent = patch.auctionConsent;
        if (user.isSeller) {
          next.products = next.products.map((product) =>
            product.sellerId === user.id ? { ...product, sellerName: user.name } : product,
          );
        }
      }
      commit(next);
      await syncFromSupabase();
      return { ok: true };
    },
    [commit, syncFromSupabase],
  );

  const approveProduct = useCallback(
    async (productId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser || activeUser.role !== "admin") {
        return { ok: false, error: "Admin access required." };
      }
      const product = current.products.find((item) => item.id === productId);
      if (!product) return { ok: false, error: "Listing not found." };

      // The server owns the real status: reject demo listings instead of faking local edits.
      const remoteId = remoteProductId(product);
      if (!remoteId) {
        return { ok: false, error: "Demo listings cannot be modified on the server." };
      }
      const { error } = await supabase.rpc("admin_review_product", {
        p_product_id: remoteId,
        p_approve: true,
      });
      if (error) {
        return {
          ok: false,
          error: reviewErrorMessage(error.message, "Could not approve the listing."),
        };
      }

      const next = clone(dbRef.current);
      const target = next.products.find((item) => item.id === productId);
      if (!target) return { ok: true };
      target.status = "active";
      target.moderationNote = undefined;
      pushNotification(
        next,
        target.sellerId,
        "listing_approved",
        "Your listing is live",
        `${target.title} was approved and is now visible.`,
        "/seller?tab=listings",
      );
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "listing.approve",
        entityType: "product",
        entityId: productId,
        detail: `Approved ${target.title}.`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const rejectProduct = useCallback(
    async (productId: string, reason: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser || activeUser.role !== "admin") {
        return { ok: false, error: "Admin access required." };
      }
      const product = current.products.find((item) => item.id === productId);
      if (!product) return { ok: false, error: "Listing not found." };

      const remoteId = remoteProductId(product);
      if (!remoteId) {
        return { ok: false, error: "Demo listings cannot be modified on the server." };
      }
      const { error } = await supabase.rpc("admin_review_product", {
        p_product_id: remoteId,
        p_approve: false,
        p_reason: reason,
      });
      if (error) {
        return {
          ok: false,
          error: reviewErrorMessage(error.message, "Could not reject the listing."),
        };
      }

      const next = clone(dbRef.current);
      const target = next.products.find((item) => item.id === productId);
      if (!target) return { ok: true };
      target.status = "rejected";
      target.rejectionReason = reason;
      pushNotification(
        next,
        target.sellerId,
        "listing_rejected",
        "Listing needs changes",
        `${target.title} was not approved. Reason: ${reason}`,
        "/seller?tab=listings",
      );
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "listing.reject",
        entityType: "product",
        entityId: productId,
        detail: `Rejected ${target.title}: ${reason}`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const adminDeleteProduct = useCallback(
    async (productId: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const activeUser = current.users.find((item) => item.id === current.sessionUserId);
      if (!activeUser || activeUser.role !== "admin") {
        return { ok: false, error: "Admin access required." };
      }
      const product = current.products.find((item) => item.id === productId);
      if (!product) return { ok: false, error: "Listing not found." };

      const remoteId = product.serverId ?? productId;
      if (!UUID_RE.test(remoteId)) {
        return { ok: false, error: "Demo listings cannot be deleted from the server." };
      }
      const { error } = await supabase.rpc("admin_delete_product", { p_product_id: remoteId });
      if (error) {
        return {
          ok: false,
          error: /find the function|does not exist/i.test(error.message)
            ? "Delete function is not installed yet. Run the latest Supabase migration."
            : error.message || "Could not delete the listing.",
        };
      }

      const next = clone(dbRef.current);
      next.products = next.products.filter((item) => item.id !== productId);
      next.auctions = next.auctions.filter((auction) => auction.productId !== productId);
      next.offers = next.offers.filter((offer) => offer.productId !== productId);
      next.reports = next.reports.filter((report) => report.productId !== productId);
      if (next.secondChanceOffers) {
        next.secondChanceOffers = next.secondChanceOffers.filter(
          (offer) => offer.productId !== productId,
        );
      }
      next.carts = Object.fromEntries(
        Object.entries(next.carts).map(([userId, lines]) => [
          userId,
          lines.filter((line) => line.productId !== productId),
        ]),
      );
      next.favorites = Object.fromEntries(
        Object.entries(next.favorites).map(([userId, ids]) => [
          userId,
          ids.filter((id) => id !== productId),
        ]),
      );
      pushNotification(
        next,
        product.sellerId,
        "listing_deleted",
        "Listing removed by admin",
        `${product.title} was permanently removed from the shop.`,
        "/seller?tab=listings",
      );
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "listing.delete",
        entityType: "product",
        entityId: productId,
        detail: `Deleted ${product.title}.`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const setUserBlocked = useCallback(
    async (userId: string, blocked: boolean): Promise<ActionResult> => {
      const current = dbRef.current;
      const active = current.users.find((u) => u.id === current.sessionUserId);
      if (active?.role !== "admin") return { ok: false, error: "Admin access required." };
      if (!UUID_RE.test(userId)) {
        return { ok: false, error: "Only registered server accounts can be blocked." };
      }
      const target = current.users.find((item) => item.id === userId);
      if (!target) return { ok: false, error: "User not found." };

      const { error } = await supabase.rpc("admin_set_user_blocked", {
        p_user_id: userId,
        p_blocked: blocked,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(dbRef.current);
      const updated = next.users.find((item) => item.id === userId);
      if (updated) updated.blocked = blocked;
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: blocked ? "user.block" : "user.unblock",
        entityType: "user",
        entityId: userId,
        detail: `${blocked ? "Blocked" : "Unblocked"} ${target.email}.`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const updateSellerTier = useCallback(
    async (userId: string, tier: SellerTier): Promise<ActionResult> => {
      const current = dbRef.current;
      const active = current.users.find((u) => u.id === current.sessionUserId);
      if (active?.role !== "admin") return { ok: false, error: "Admin access required." };
      if (!UUID_RE.test(userId)) {
        return { ok: false, error: "Only registered server accounts can update seller tier." };
      }
      const target = current.users.find((u) => u.id === userId);
      if (!target) return { ok: false, error: "User not found." };

      const { error } = await supabase.rpc("set_seller_tier", {
        p_user_id: userId,
        p_tier: tier,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(dbRef.current);
      const updated = next.users.find((u) => u.id === userId);
      if (updated) updated.sellerTier = tier;
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "user.tier_update",
        entityType: "user",
        entityId: userId,
        detail: `Updated ${target.name} seller tier to ${tier}.`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const updateSettings = useCallback(
    async (patch: Partial<PlatformSettings>): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admin access required." };

      const keyMap: Array<[keyof PlatformSettings, string]> = [
        ["auctionEngineEnabled", "auction_engine_enabled"],
        ["auctionDailyCount", "auction_daily_count"],
        ["auctionDurationMinutes", "auction_duration_minutes"],
        ["auctionMinIncrement", "auction_min_increment_paise"],
        ["auctionAntiSnipeSeconds", "auction_anti_snipe_seconds"],
        ["auctionAntiSnipeTriggerSeconds", "auction_anti_snipe_trigger_seconds"],
        ["auctionPaymentDeadlineMinutes", "auction_payment_deadline_minutes"],
        ["offerValidityHours", "offer_validity_hours"],
        ["offerCheckoutHours", "offer_checkout_hours"],
        ["sellerAutoApprove", "seller_auto_approve"],
        ["shippingFee", "shipping_fee_paise"],
        ["freeShippingThreshold", "free_shipping_threshold_paise"],
        ["platformCommissionPct", "platform_commission_pct"],
        ["bidRateLimitPerMinute", "bid_rate_limit_per_minute"],
        ["affiliateCommissionPct", "affiliate_commission_pct"],
        ["returnWindowDays", "return_window_days"],
      ];

      const pSettings: Record<string, unknown> = {};
      for (const [prop, dbKey] of keyMap) {
        if (patch[prop] !== undefined && patch[prop] !== current.settings[prop]) {
          pSettings[dbKey] = patch[prop];
        }
      }

      if (Object.keys(pSettings).length > 0) {
        const { error } = await supabase.rpc("admin_update_settings", {
          p_settings: pSettings,
        });
        if (error) return { ok: false, error: error.message };
      }

      const next = clone(dbRef.current);
      next.settings = { ...next.settings, ...patch };
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "settings.update",
        entityType: "settings",
        detail: Object.keys(patch).join(", "),
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const generateAuctions = useCallback(async (): Promise<ActionResult> => {
    const current = dbRef.current;
    const actor = current.users.find((item) => item.id === current.sessionUserId);
    if (actor?.role !== "admin") return { ok: false, error: "Admin access required." };

    const { data: authData } = await supabase.auth.getUser();
    if (!authData.user) {
      return { ok: false, error: "Sign in with a server admin account to generate auctions." };
    }

    const { data, error } = await supabase.rpc("generate_auctions");
    if (error) return { ok: false, error: error.message };

    const created = Number(data ?? 0);
    if (created <= 0) {
      return {
        ok: false,
        error: "No eligible 1-of-1 listings with auction consent found to schedule.",
      };
    }

    await syncFromSupabase();
    const next = clone(dbRef.current);
    next.auditLogs.unshift({
      id: uid("al"),
      actorId: next.sessionUserId ?? "",
      action: "auction.generate",
      entityType: "auction",
      detail: `Generated ${created} auction slots.`,
      createdAt: nowIso(),
    });
    commit(next);
    return { ok: true };
  }, [commit, syncFromSupabase]);

  const scheduleAuction = useCallback(
    async (productId: string, startsAt: string, durationMinutes?: number): Promise<ActionResult> => {
      const start = new Date(startsAt).getTime();
      if (Number.isNaN(start)) return { ok: false, error: "Choose a valid start time." };

      const current = dbRef.current;
      const product = current.products.find(
        (item) => item.id === productId || item.serverId === productId,
      );
      if (!product) return { ok: false, error: "Listing not found." };
      if (product.status !== "active") {
        return { ok: false, error: "Only active listings can be auctioned." };
      }
      if (!product.isUnique || product.quantity !== 1) {
        return { ok: false, error: "Only single 1-of-1 items (quantity 1) can be auctioned." };
      }

      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) return { ok: false, error: "Sign in to schedule an auction." };

      const remoteId = remoteProductId(product);
      if (!remoteId) {
        return {
          ok: false,
          error: "This listing has not synced to the server yet. Refresh and try again.",
        };
      }

      // Server schedule_auction requires auction_consent = true; opt the listing in
      // automatically when the seller/admin explicitly schedules an auction for it.
      if (!product.auctionConsent) {
        const saved = await saveListingOnServer(
          authData.user.id,
          { ...product, auctionConsent: true },
          product.images,
          remoteId,
        );
        if (!saved.ok) return saved;
      }

      const { data: auctionId, error } = await supabase.rpc("schedule_auction", {
        p_product_id: remoteId,
        p_starts_at: new Date(start).toISOString(),
        p_duration_minutes: durationMinutes ?? null,
      });
      if (error) return { ok: false, error: error.message };

      if (start <= Date.now() && auctionId) {
        const { error: startError } = await supabase.rpc("start_auction", {
          p_auction_id: auctionId,
        });
        if (startError) return { ok: false, error: startError.message };
      }

      await syncFromSupabase();
      const next = clone(dbRef.current);
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "auction.schedule",
        entityType: "auction",
        entityId: typeof auctionId === "string" ? auctionId : undefined,
        detail: `Scheduled ${product.title}.`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit, syncFromSupabase],
  );

  const startAuctionNow = useCallback(
    async (auctionId: string): Promise<ActionResult> => {
      if (!UUID_RE.test(auctionId)) {
        const next = clone(dbRef.current);
        const auction = next.auctions.find((item) => item.id === auctionId);
        if (!auction || auction.status !== "scheduled") {
          return { ok: false, error: "Only scheduled auctions can be started." };
        }
        const start = Date.now();
        auction.status = "live";
        auction.startsAt = new Date(start).toISOString();
        auction.endsAt = new Date(start + next.settings.auctionDurationMinutes * 60_000).toISOString();
        auction.originalEndsAt = auction.endsAt;
        commit(next);
        return { ok: true };
      }

      const { error } = await supabase.rpc("start_auction", { p_auction_id: auctionId });
      if (error) return { ok: false, error: error.message };
      await syncFromSupabase();
      return { ok: true };
    },
    [commit, syncFromSupabase],
  );

  const endAuctionNow = useCallback(
    async (auctionId: string): Promise<ActionResult> => {
      if (!UUID_RE.test(auctionId)) {
        const next = clone(dbRef.current);
        const auction = next.auctions.find((item) => item.id === auctionId);
        if (!auction || auction.status !== "live") {
          return { ok: false, error: "Auction is not live." };
        }
        auction.endsAt = new Date(Date.now() - 1000).toISOString();
        advance(next, Date.now());
        commit(next);
        return { ok: true };
      }

      const { error } = await supabase.rpc("end_auction", { p_auction_id: auctionId });
      if (error) return { ok: false, error: error.message };
      await Promise.all([syncFromSupabase(), refreshRemoteCommerce()]);
      return { ok: true };
    },
    [commit, refreshRemoteCommerce, syncFromSupabase],
  );

  const cancelAuction = useCallback(
    async (auctionId: string, reason: string): Promise<ActionResult> => {
      if (!UUID_RE.test(auctionId)) {
        const next = clone(dbRef.current);
        const auction = next.auctions.find((item) => item.id === auctionId);
        if (!auction) return { ok: false, error: "Auction not found." };
        auction.status = "cancelled";
        auction.cancelledReason = reason;
        pushNotification(
          next,
          auction.sellerId,
          "auction_cancelled",
          "Auction cancelled",
          `An auction was cancelled. Reason: ${reason}`,
          "/seller?tab=auctions",
        );
        next.auditLogs.unshift({
          id: uid("al"),
          actorId: next.sessionUserId ?? "",
          action: "auction.cancel",
          entityType: "auction",
          entityId: auctionId,
          detail: reason,
          createdAt: nowIso(),
        });
        commit(next);
        return { ok: true };
      }

      const { error } = await supabase.rpc("cancel_auction", {
        p_auction_id: auctionId,
        p_reason: reason.trim() || null,
      });
      if (error) return { ok: false, error: error.message };
      await syncFromSupabase();
      return { ok: true };
    },
    [commit, syncFromSupabase],
  );

  const markSettlementPaid = useCallback(
    async (settlementId: string): Promise<ActionResult> => {
      const { error } = await supabase.rpc("admin_mark_settlement_paid", { p_settlement_id: settlementId });
      if (error) return { ok: false, error: error.message };
      const next = clone(dbRef.current);
      const settlement = next.settlements.find((item) => item.id === settlementId);
      if (!settlement) return { ok: false, error: "Settlement not found." };
      settlement.status = "paid";
      settlement.paidAt = nowIso();
      pushNotification(
        next,
        settlement.sellerId,
        "settlement_paid",
        "Payout sent",
        `Your payout of ₹${(settlement.sellerPayout / 100).toLocaleString("en-IN")} was marked paid.`,
        "/seller?tab=earnings",
      );
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const resolveReport = useCallback(
    async (reportId: string, status: Report["status"]): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admin access required." };
      if (!UUID_RE.test(reportId)) return { ok: false, error: "Only server reports can be updated." };

      const { error } = await supabase.rpc("admin_resolve_report", {
        p_report_id: reportId,
        p_status: status,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(dbRef.current);
      const report = next.reports.find((item) => item.id === reportId);
      if (report) report.status = status;
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const createAffiliate = useCallback(
    async (input: {
      name: string;
      email?: string;
      code?: string;
      kind: AffiliateAccount["kind"];
      commissionPct: number;
    }): Promise<{ ok: true; affiliateId: string } | { ok: false; error: string }> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admins only." };

      const name = input.name.trim();
      if (name.length < 2) return { ok: false, error: "Add a name for this link." };

      const { data, error } = await supabase.rpc("admin_create_affiliate", {
        p_name: name,
        p_email: input.email?.trim() || null,
        p_code: input.code?.trim() || null,
        p_kind: input.kind,
        p_commission_pct: input.commissionPct,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const account: AffiliateAccount = {
        id: data.id,
        name: data.display_name,
        code: data.code,
        kind: data.kind,
        email: data.contact_email || undefined,
        commissionRate: Number(data.commission_pct) / 100,
        status: data.status,
        createdAt: data.created_at,
      };
      next.affiliates = [...(next.affiliates ?? []), account];
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "affiliate.create",
        entityType: "affiliate",
        entityId: account.id,
        detail: `${account.name} (${account.code}) at ${(account.commissionRate * 100).toFixed(1)}%`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true, affiliateId: account.id };
    },
    [commit],
  );

  const updateAffiliate = useCallback(
    async (
      affiliateId: string,
      patch: {
        name?: string;
        email?: string;
        code?: string;
        kind?: AffiliateAccount["kind"];
        commissionPct?: number;
        status?: AffiliateAccount["status"];
      },
    ): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admins only." };

      const account = (current.affiliates ?? []).find((item) => item.id === affiliateId);
      if (!account) return { ok: false, error: "Link not found." };

      const nextCode = patch.code === undefined ? undefined : normaliseCode(patch.code);
      if (patch.code !== undefined && !nextCode) {
        return { ok: false, error: "Codes use 4–20 letters or numbers." };
      }
      if (
        nextCode &&
        (current.affiliates ?? []).some(
          (item) => item.id !== affiliateId && item.code === nextCode,
        )
      ) {
        return { ok: false, error: "That link code is already in use." };
      }

      const { error } = await supabase.rpc("admin_update_affiliate", {
        p_affiliate_id: affiliateId,
        p_name: patch.name ?? null,
        p_email: patch.email ?? null,
        p_code: patch.code ?? null,
        p_kind: patch.kind ?? null,
        p_commission_pct: patch.commissionPct ?? null,
        p_status: patch.status ?? null,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const target = next.affiliates!.find((item) => item.id === affiliateId)!;
      if (patch.name !== undefined && patch.name.trim().length >= 2) target.name = patch.name.trim();
      if (patch.email !== undefined) target.email = patch.email.trim() || undefined;
      if (nextCode) target.code = nextCode;
      if (patch.kind) target.kind = patch.kind;
      if (patch.status) target.status = patch.status;
      if (patch.commissionPct !== undefined) {
        target.commissionRate = Math.min(50, Math.max(0, patch.commissionPct)) / 100;
      }

      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "affiliate.update",
        entityType: "affiliate",
        entityId: target.id,
        detail: `${target.name} (${target.code}) at ${(target.commissionRate * 100).toFixed(1)}%`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const reviewAffiliateCommission = useCallback(
    async (commissionId: string, action: "approve" | "pay" | "void"): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admins only." };

      const commission = (current.affiliateCommissions ?? []).find(
        (item) => item.id === commissionId,
      );
      if (!commission) return { ok: false, error: "Earning not found." };

      if (action === "approve") {
        if (commission.status !== "pending") {
          return { ok: false, error: "Only pending earnings can be approved." };
        }
        if (!commission.eligibleAt || new Date(commission.eligibleAt).getTime() > Date.now()) {
          return {
            ok: false,
            error: "The return window has not ended yet. This earning unlocks after delivery plus the return period.",
          };
        }
      }
      if (action === "pay" && commission.status !== "approved") {
        return { ok: false, error: "Release the earning before marking it paid." };
      }
      if (action === "void" && commission.status === "paid") {
        return { ok: false, error: "Paid earnings must be reversed by a payout adjustment." };
      }

      const { error } = await supabase.rpc("admin_review_affiliate_commission", {
        p_commission_id: commissionId,
        p_action: action,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const target = next.affiliateCommissions!.find((item) => item.id === commissionId)!;
      if (action === "approve") {
        target.status = "approved";
        target.approvedAt = nowIso();
      } else if (action === "pay") {
        target.status = "paid";
        target.paidAt = nowIso();
      } else {
        target.status = "void";
      }
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: `affiliate.${action}`,
        entityType: "affiliate_commission",
        entityId: target.id,
        detail: `Order ${target.orderId} · ₹${(target.amount / 100).toLocaleString("en-IN")}`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const applyForAffiliate = useCallback(
    async (note?: string): Promise<{ ok: true; status: AffiliateAccount["status"] } | { ok: false; error: string }> => {
      const current = dbRef.current;
      const user = current.users.find((u) => u.id === current.sessionUserId);
      if (!user) return { ok: false, error: "Sign in to apply." };

      const { data, error } = await supabase.rpc("affiliate_apply", {
        p_note: note?.trim() || null,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const raw = data?.account;
      const code = raw?.code || codeForUser(user.id);
      const account: AffiliateAccount = {
        id: raw?.id || `aff-${user.id}`,
        userId: user.id,
        name: user.name,
        code,
        kind: "creator",
        email: user.email,
        commissionRate: 0.01,
        status: (raw?.status as AffiliateAccount["status"]) || "pending",
        createdAt: raw?.created_at || nowIso(),
        applicationNote: note?.trim(),
      };

      next.affiliates = [account, ...(next.affiliates ?? []).filter((item) => item.userId !== user.id)];
      commit(next);
      return { ok: true, status: account.status };
    },
    [commit],
  );

  const adminApproveAffiliate = useCallback(
    async (affiliateId: string, commissionPct: number = 1): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admins only." };

      const { error } = await supabase.rpc("admin_approve_affiliate", {
        p_affiliate_id: affiliateId,
        p_commission_pct: commissionPct || 1,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const target = (next.affiliates ?? []).find((item) => item.id === affiliateId);
      if (target) {
        target.status = "active";
        target.commissionRate = (commissionPct || 1) / 100;
      }
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "affiliate.approve",
        entityType: "affiliate",
        entityId: affiliateId,
        detail: `Approved at ${commissionPct || 1}%`,
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const adminRejectAffiliate = useCallback(
    async (affiliateId: string, reason?: string): Promise<ActionResult> => {
      const current = dbRef.current;
      const actor = current.users.find((item) => item.id === current.sessionUserId);
      if (actor?.role !== "admin") return { ok: false, error: "Admins only." };

      const { error } = await supabase.rpc("admin_reject_affiliate", {
        p_affiliate_id: affiliateId,
        p_reason: reason?.trim() || null,
      });
      if (error) return { ok: false, error: error.message };

      const next = clone(current);
      const target = (next.affiliates ?? []).find((item) => item.id === affiliateId);
      if (target) {
        target.status = "rejected";
      }
      next.auditLogs.unshift({
        id: uid("al"),
        actorId: next.sessionUserId ?? "",
        action: "affiliate.reject",
        entityType: "affiliate",
        entityId: affiliateId,
        detail: reason || "Rejected",
        createdAt: nowIso(),
      });
      commit(next);
      return { ok: true };
    },
    [commit],
  );

  const value: StoreValue = {
    db,
    user,
    cart,
    cartCount,
    cartSubtotal,
    favorites,
    notifications,
    unreadCount,
    refreshCatalog: syncFromSupabase,
    refreshRemoteCommerce,
    login,
    register,
    signInWithGoogle,
    logout,
    addToCart,
    removeFromCart,
    setCartQuantity,
    clearCart,
    toggleFavorite,
    makeOffer,
    respondToOffer,
    counterOffer,
    cancelOffer,
    createOrders,
    payOrders,
    cancelOrder,
    requestReturn,
    addReview,
    advanceShipment,
    createListing,
    updateListing,
    removeListing,
    toggleListingAvailability,
    reportProduct,
    placeBid,
    markNotificationRead,
    markAllNotificationsRead,
    saveAddress,
    removeAddress,
    updateOrderAddress,
    updateProfile,
    approveProduct,
    rejectProduct,
    adminDeleteProduct,
    setUserBlocked,
    updateSellerTier,
    updateSettings,
    generateAuctions,
    scheduleAuction,
    startAuctionNow,
    endAuctionNow,
    cancelAuction,
    markSettlementPaid,
    resolveReport,
    createAffiliate,
    updateAffiliate,
    reviewAffiliateCommission,
    applyForAffiliate,
    adminApproveAffiliate,
    adminRejectAffiliate,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used inside StoreProvider");
  return value;
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
