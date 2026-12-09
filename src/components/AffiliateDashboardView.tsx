import { useEffect, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  Link2,
  MousePointerClick,
  Package,
  Store,
  UserPlus,
  Wallet,
} from "lucide-react";
import { StatusPill } from "./Ui";
import {
  accountForUser,
  affiliateUrl,
  EXCLUSIVE_AFFILIATE_CODE,
  isExclusiveAffiliateUser,
  summariseAffiliate,
} from "../lib/affiliate";
import { formatDate, formatMoney } from "../lib/format";
import { useStore } from "../lib/store";
import { toast } from "../lib/toast";
import type { AffiliateAccount } from "../lib/types";

export function AffiliateDashboardView() {
  const { db, user, refreshRemoteCommerce } = useStore();
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (user && isExclusiveAffiliateUser(user)) {
      void refreshRemoteCommerce();
    }
  }, [user?.id, refreshRemoteCommerce]);

  if (!user) return null;

  const syncedAccount = accountForUser(user, db.affiliates);
  const fallbackAccount: AffiliateAccount | null =
    !syncedAccount && isExclusiveAffiliateUser(user)
      ? {
          id: `aff-${user.id}`,
          userId: user.id,
          name: user.name || "varshinisprabhu",
          code: EXCLUSIVE_AFFILIATE_CODE,
          kind: "creator",
          email: user.email,
          commissionRate: 0.01,
          referralMode: "seller",
          commissionBasis: "platform_fee",
          status: "active",
          createdAt: user.joinedAt,
        }
      : null;

  const affiliateAccount = syncedAccount ?? fallbackAccount;
  if (!affiliateAccount || !isExclusiveAffiliateUser(user, affiliateAccount)) {
    return null;
  }

  const affiliate = summariseAffiliate(affiliateAccount, db);
  const commissionRatePct = Math.round(affiliateAccount.commissionRate * 1000) / 10;
  const isSellerPlatformFee =
    affiliateAccount.referralMode === "seller" &&
    affiliateAccount.commissionBasis === "platform_fee";

  const commissions = [...(db.affiliateCommissions ?? [])]
    .filter((entry) => entry.affiliateId === affiliateAccount.id)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(affiliate.link);
      setCopiedLink(true);
      toast("Affiliate link copied.", "success");
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      toast("Could not copy the link. Select it and copy manually.", "error");
    }
  };

  if (affiliateAccount.status === "paused" || affiliateAccount.status === "banned") {
    return (
      <div className="account-section">
        <div className="affiliate-hero">
          <div>
            <div className="eyebrow">AFFILIATE PROGRAM</div>
            <h2>Affiliate link paused.</h2>
            <p>
              Your affiliate account is currently {affiliateAccount.status}. Contact the admin team
              if you need it reactivated.
            </p>
          </div>
          <span className="status-pill status-bad">{affiliateAccount.status}</span>
        </div>
      </div>
    );
  }

  if (affiliateAccount.status === "pending") {
    return (
      <div className="account-section">
        <div className="affiliate-hero">
          <div>
            <div className="eyebrow">AFFILIATE PROGRAM</div>
            <h2>Activating your affiliate dashboard.</h2>
            <p>Your partner account is being finalized. Refresh in a moment.</p>
          </div>
          <span className="status-pill status-warm">Pending</span>
        </div>
        <div className="panel" style={{ padding: "40px 24px", textAlign: "center", marginTop: "18px" }}>
          <Clock size={36} color="#8C745A" style={{ margin: "0 auto 12px" }} />
          <p style={{ fontSize: "13px", color: "var(--mkt-muted)" }}>
            Loading your exclusive affiliate link…
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="account-section">
      <div className="affiliate-hero">
        <div>
          <div className="eyebrow">SELLER AFFILIATE PARTNER</div>
          <h2>
            {isSellerPlatformFee
              ? `Refer sellers. Earn ${commissionRatePct}% of Lelam's 10% fee.`
              : `Share the rail. Earn ${commissionRatePct}%`}
          </h2>
          <p>
            {isSellerPlatformFee
              ? `When someone registers using your link, posts an item, and that item is sold, you earn ${commissionRatePct}% of the 10% platform commission Lelam collects (0.1% of the item sale price). Earnings unlock after the ${db.settings.returnWindowDays}-day return window.`
              : `When someone buys through your link, you earn ${commissionRatePct}% of the item subtotal. Earnings unlock after the ${db.settings.returnWindowDays}-day return window.`}
          </p>
        </div>
        <span className="status-pill status-good">Active</span>
      </div>

      <div className="affiliate-link-card">
        <label htmlFor="affiliate-link">YOUR PERSONAL AFFILIATE LINK</label>
        <div className="affiliate-link-row">
          <input
            id="affiliate-link"
            readOnly
            value={affiliate.link}
            onFocus={(event) => event.currentTarget.select()}
          />
          <button type="button" className="button button-olive" onClick={copyLink}>
            {copiedLink ? <Check size={16} /> : <Copy size={16} />}
            {copiedLink ? "Copied" : "Copy link"}
          </button>
        </div>
        <span className="fineprint">
          Code <strong>{affiliate.code}</strong> · storefront link{" "}
          <code>{affiliateUrl(affiliate.code, "/")}</code> also attributes signups for 30 days ·{" "}
          {isSellerPlatformFee
            ? `${commissionRatePct}% of Lelam's 10% seller commission`
            : `${commissionRatePct}% per order`}
        </span>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <span>
            <MousePointerClick size={13} /> Clicks
          </span>
          <strong>{affiliate.clicks}</strong>
          <em>All time</em>
        </div>
        <div className="stat-card">
          <span>
            <UserPlus size={13} /> {isSellerPlatformFee ? "Referred sellers" : "Signups"}
          </span>
          <strong>{affiliate.signups}</strong>
          <em>
            {isSellerPlatformFee
              ? `${affiliate.listedItems} item${affiliate.listedItems === 1 ? "" : "s"} posted`
              : "People who joined"}
          </em>
        </div>
        <div className="stat-card">
          <span>
            {isSellerPlatformFee ? <Store size={13} /> : <Package size={13} />}{" "}
            {isSellerPlatformFee ? "Referred sales" : "Paid orders"}
          </span>
          <strong>{affiliate.orders}</strong>
          <em>{isSellerPlatformFee ? "Sold items from your signups" : "Completed purchases"}</em>
        </div>
        <div className="stat-card is-dark">
          <span>
            <Wallet size={13} /> Available
          </span>
          <strong>{formatMoney(affiliate.available)}</strong>
          <em>
            {formatMoney(affiliate.pending)} pending · {formatMoney(affiliate.paid)} paid
          </em>
        </div>
      </div>

      <div className="account-section-head">
        <h2>Recent earnings</h2>
        <span>
          {isSellerPlatformFee
            ? `${commissionRatePct}% of Lelam's platform commission on each sold item.`
            : `${commissionRatePct}% of the item subtotal, excluding shipping.`}
        </span>
      </div>

      {commissions.length ? (
        <div className="affiliate-commission-list">
          {commissions.map((entry) => {
            const order = db.orders.find((item) => item.id === entry.orderId);
            const eligibleAt = entry.eligibleAt ? new Date(entry.eligibleAt).getTime() : null;
            const daysLeft =
              eligibleAt === null
                ? null
                : Math.max(0, Math.ceil((eligibleAt - Date.now()) / 86_400_000));
            const timing =
              entry.status === "paid"
                ? `Paid ${entry.paidAt ? formatDate(entry.paidAt) : ""}`
                : entry.status === "approved"
                  ? "Return window closed · ready to pay out"
                  : entry.status === "void"
                    ? "Voided — order was returned or cancelled"
                    : eligibleAt === null
                      ? `Unlocks after delivery + ${entry.returnWindowDays}-day return window`
                      : daysLeft && daysLeft > 0
                        ? `${daysLeft} day${daysLeft === 1 ? "" : "s"} left in return window`
                        : "Return window closed";
            const basisText =
              entry.platformCommission != null
                ? `${formatMoney(entry.subtotal)} sale · ${formatMoney(entry.platformCommission)} Lelam fee`
                : `${formatMoney(entry.subtotal)} subtotal`;

            return (
              <article key={entry.id} className="affiliate-commission">
                <div>
                  <strong>{entry.orderNumber || order?.number || "Order"}</strong>
                  <span>
                    {formatDate(entry.createdAt)} · {basisText} · {timing}
                  </span>
                </div>
                <StatusPill
                  status={entry.status}
                  tone={
                    entry.status === "paid" || entry.status === "approved"
                      ? "good"
                      : entry.status === "void"
                        ? "bad"
                        : "warm"
                  }
                />
                <strong>{formatMoney(entry.amount)}</strong>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="account-callout">
          <Link2 size={17} />
          <span>
            {isSellerPlatformFee
              ? "Share your registration link. When a seller joins through it, posts an item, and that item sells, your 1% share of Lelam's 10% commission appears here."
              : "Share your link to start earning. Earnings appear here after a referred order is paid."}
          </span>
        </div>
      )}

      <div className="affiliate-steps">
        <div>
          <em>01</em>
          <strong>Share your link</strong>
          <span>
            {isSellerPlatformFee
              ? "Send your link to sellers, thrift creators, or friends with pieces to list."
              : "Send it to your college group, your audience, or a friend."}
          </span>
        </div>
        <div>
          <em>02</em>
          <strong>{isSellerPlatformFee ? "They register & list" : "They join and shop"}</strong>
          <span>
            {isSellerPlatformFee
              ? "They sign up via your link and post items for sale on lelam.co."
              : "The referral stays attached to their account for 30 days."}
          </span>
        </div>
        <div>
          <em>03</em>
          <strong>
            {isSellerPlatformFee
              ? `Earn ${commissionRatePct}% of our 10% fee`
              : `You earn ${commissionRatePct}%`}
          </strong>
          <span>
            Pending during the {db.settings.returnWindowDays}-day return window after delivery,
            then ready to pay out.
          </span>
        </div>
      </div>
    </div>
  );
}
