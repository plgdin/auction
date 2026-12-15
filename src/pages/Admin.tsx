import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BadgeCheck,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Gavel,
  Globe,
  IndianRupee,
  Link2,
  MapPin,
  Package,
  Plus,
  RotateCw,
  Search,
  Settings2,
  Shield,
  Sparkles,
  Tag,
  Trash2,
  Truck,
  UserCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { Link, navigate } from "../components/Link";
import { Countdown } from "../components/Countdown";
import { Modal } from "../components/Modal";
import { EmptyState, Field, StatusPill, Tabs } from "../components/Ui";
import { formatDate, formatMoney, timeAgo } from "../lib/format";
import { affiliateUrl, summariseAffiliate } from "../lib/affiliate";
import { fetchAdminAuditLogs, formatDeviceBrowser } from "../lib/audit";
import { useRoute } from "../lib/router";
import { useStore } from "../lib/store";
import type { AffiliateAccount, AuditLog, VisitorStats } from "../lib/types";
import { toast } from "../lib/toast";

export function AdminPage() {
  const {
    db,
    user,
    refreshCatalog,
    refreshRemoteCommerce,
    approveProduct,
    rejectProduct,
    adminDeleteProduct,
    setUserBlocked,
    updateSellerTier,
    generateAuctions,
    startAuctionNow,
    endAuctionNow,
    cancelAuction,
    markSettlementPaid,
    updateSettings,
    resolveReport,
    createAffiliate,
    updateAffiliate,
    reviewAffiliateCommission,
    adminApproveAffiliate,
    adminRejectAffiliate,
  } = useStore();
  const route = useRoute();
  const [tab, setTab] = useState(route.query.get("tab") || "overview");
  const [rejectId, setRejectId] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [deleteId, setDeleteId] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [reviewingId, setReviewingId] = useState("");
  const [auctionBusyId, setAuctionBusyId] = useState("");
  const [listingStatusFilter, setListingStatusFilter] = useState("all");
  const [refreshingListings, setRefreshingListings] = useState(false);
  const settingsDirtyRef = useRef(false);
  const [settings, setSettingsState] = useState(db.settings);
  const setSettings: typeof setSettingsState = (updater) => {
    settingsDirtyRef.current = true;
    setSettingsState(updater);
  };
  const [affiliateForm, setAffiliateForm] = useState({
    name: "",
    email: "",
    code: "",
    kind: "creator" as AffiliateAccount["kind"],
    commissionPct: db.settings.affiliateCommissionPct || 1,
  });
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditTotalCount, setAuditTotalCount] = useState(0);
  const [auditStats, setAuditStats] = useState<VisitorStats>({
    totalViews: 0,
    uniqueIps: 0,
    registeredViews: 0,
    guestViews: 0,
    topPages: [],
  });
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditPage, setAuditPage] = useState(1);
  const [auditUserType, setAuditUserType] = useState<"all" | "registered" | "guest">("all");
  const [auditActionFilter, setAuditActionFilter] = useState("all");
  const [auditSearch, setAuditSearch] = useState("");
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");

  const loadAuditData = async () => {
    setAuditLoading(true);
    try {
      const res = await fetchAdminAuditLogs(
        {
          page: auditPage,
          limit: 25,
          userType: auditUserType,
          action: auditActionFilter,
          search: auditSearch,
        },
        db.auditLogs,
      );
      setAuditLogs(res.logs);
      setAuditTotalCount(res.totalCount);
      setAuditStats(res.stats);
    } catch (err) {
      console.warn("Failed to load audit data:", err);
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "audit") {
      void loadAuditData();
    }
  }, [tab, auditPage, auditUserType, auditActionFilter]);

  useEffect(() => {
    setTab(route.query.get("tab") || "overview");
  }, [route.query]);

  useEffect(() => {
    if (user?.role === "admin") {
      void refreshCatalog();
      void refreshRemoteCommerce();
    }
  }, [user?.role, tab, refreshCatalog, refreshRemoteCommerce]);

  useEffect(() => {
    if (!settingsDirtyRef.current) {
      setSettingsState(db.settings);
    }
  }, [db.settings]);

  if (!user || user.role !== "admin") {
    return (
      <main className="page-shell">
        <div className="section-wrap empty-state page-empty">
          <Shield size={38} />
          <h2>Admin only.</h2>
          <p>Sign in with an admin account to open this panel.</p>
          <Link href="/login" className="button button-olive">
            Sign in as admin
          </Link>
        </div>
      </main>
    );
  }

  const setTabAndHash = (next: string) => {
    setTab(next);
    navigate(`/admin?tab=${next}`);
  };

  const handleApprove = async (productId: string) => {
    if (reviewingId) return;
    setReviewingId(productId);
    const result = await approveProduct(productId);
    setReviewingId("");
    if (result.ok) toast("Listing approved and live in the shop.", "success");
    else toast(result.error, "error");
  };

  const handleReject = async () => {
    if (!rejectReason.trim()) {
      toast("Add a reason.", "error");
      return;
    }
    if (reviewingId) return;
    setReviewingId(rejectId);
    const result = await rejectProduct(rejectId, rejectReason.trim());
    setReviewingId("");
    if (!result.ok) {
      toast(result.error, "error");
      return;
    }
    toast("Listing rejected. Seller notified.", "success");
    setRejectId("");
  };

  const pending = db.products.filter((product) => product.status === "pending");
  const reports = db.reports.filter((report) => report.status === "open" || report.status === "reviewing");
  const liveAuctions = db.auctions.filter((auction) => auction.status === "live");
  const scheduledAuctions = db.auctions.filter((auction) => auction.status === "scheduled");
  const paidOrders = db.orders.filter((order) => order.paymentStatus === "paid");
  const gmv = paidOrders.reduce((total, order) => total + order.total, 0);
  const pendingSettlements = db.settlements.filter((settlement) => settlement.status !== "paid");
  const payoutDue = pendingSettlements.reduce(
    (total, settlement) => total + settlement.sellerPayout,
    0,
  );
  const platformRevenue = db.settlements.reduce(
    (total, settlement) =>
      total + settlement.platformCommission + (settlement.buyerPlatformFee ?? 0),
    0,
  );
  const affiliateAccounts = [...(db.affiliates ?? [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const pendingAffiliateAccounts = affiliateAccounts.filter((account) => account.status === "pending");
  const approvedAffiliateAccounts = affiliateAccounts.filter((account) => account.status !== "pending");
  const affiliateCommissions = [...(db.affiliateCommissions ?? [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const affiliatePendingCount = affiliateCommissions.filter(
    (entry) => entry.status === "pending" || entry.status === "approved",
  ).length;
  const affiliateApprovedTotal = affiliateCommissions
    .filter((entry) => entry.status === "approved")
    .reduce((total, entry) => total + entry.amount, 0);
  const affiliatePaidTotal = affiliateCommissions
    .filter((entry) => entry.status === "paid")
    .reduce((total, entry) => total + entry.amount, 0);

  const filteredOrders = db.orders.filter((order) => {
    if (orderStatusFilter !== "all") {
      if (orderStatusFilter === "paid" && order.paymentStatus !== "paid") return false;
      if (orderStatusFilter === "cod" && order.paymentMethod !== "cod") return false;
      if (orderStatusFilter !== "paid" && orderStatusFilter !== "cod" && order.status !== orderStatusFilter) return false;
    }
    if (orderSearch.trim()) {
      const q = orderSearch.trim().toLowerCase();
      const buyer = db.users.find((u) => u.id === order.buyerId);
      const seller = db.users.find((u) => u.id === order.sellerId);
      const matchNumber = (order.number ?? "").toLowerCase().includes(q) || order.id.toLowerCase().includes(q);
      const matchBuyer = (buyer?.name ?? "").toLowerCase().includes(q) || (buyer?.email ?? "").toLowerCase().includes(q);
      const matchSeller = (seller?.name ?? "").toLowerCase().includes(q);
      const matchAddress = `${order.address?.name ?? ""} ${order.address?.city ?? ""} ${order.address?.state ?? ""} ${order.address?.pincode ?? ""} ${order.address?.phone ?? ""}`.toLowerCase().includes(q);
      const matchItems = (order.items ?? []).some((i) => (i.title ?? "").toLowerCase().includes(q));
      if (!matchNumber && !matchBuyer && !matchSeller && !matchAddress && !matchItems) return false;
    }
    return true;
  });

  const copyAffiliate = async (code: string) => {
    try {
      await navigator.clipboard.writeText(affiliateUrl(code));
      toast("Link copied.", "success");
    } catch {
      toast("Could not copy the link.", "error");
    }
  };

  const submitAffiliate = async () => {
    const result = await createAffiliate({
      name: affiliateForm.name,
      email: affiliateForm.email,
      code: affiliateForm.code,
      kind: affiliateForm.kind,
      commissionPct: Number(affiliateForm.commissionPct) || 0,
    });
    if (!result.ok) {
      toast(result.error, "error");
      return;
    }
    toast("Affiliate link created.", "success");
    setAffiliateForm((previous) => ({
      ...previous,
      name: "",
      email: "",
      code: "",
    }));
  };

  const saveAffiliateRate = async (account: AffiliateAccount) => {
    const draft = rateDrafts[account.id];
    if (draft === undefined) return;
    const next = Number(draft);
    if (!Number.isFinite(next) || next < 0 || next > 50) {
      toast("Use a rate between 0 and 50%.", "error");
      setRateDrafts((previous) => {
        const copy = { ...previous };
        delete copy[account.id];
        return copy;
      });
      return;
    }
    if (next / 100 === account.commissionRate) return;
    const result = await updateAffiliate(account.id, { commissionPct: next });
    if (!result.ok) toast(result.error, "error");
    else toast(`${account.name} now earns ${next}%.`, "success");
    setRateDrafts((previous) => {
      const copy = { ...previous };
      delete copy[account.id];
      return copy;
    });
  };

  const deleteTarget = db.products.find((product) => product.id === deleteId) ?? null;

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    const result = await adminDeleteProduct(deleteTarget.id);
    setDeleting(false);
    if (!result.ok) {
      toast(result.error, "error");
      return;
    }
    toast("Listing deleted permanently.", "success");
    setDeleteId("");
  };

  return (
    <main className="page-shell dashboard-page admin-page">
      <div className="section-wrap">
        <div className="page-header">
          <div>
            <div className="eyebrow">ADMIN</div>
            <h1>
              The running <em>list.</em>
            </h1>
            <p>Review listings, keep auctions fair, and track the money.</p>
          </div>
          <div className="admin-header-actions">
            <button
              type="button"
              className="button button-ghost"
              disabled={auctionBusyId === "generate"}
              onClick={async () => {
                setAuctionBusyId("generate");
                const result = await generateAuctions();
                setAuctionBusyId("");
                if (result.ok) toast("Auction schedule generated.", "success");
                else toast(result.error, "error");
              }}
            >
              <Sparkles size={15} /> {auctionBusyId === "generate" ? "Generating…" : "Generate auctions"}
            </button>
            <Link
              href="/sell/new?next=%2Fadmin%3Ftab%3Dlistings"
              className="button button-olive"
            >
              <Plus size={15} /> New listing
            </Link>
            <Link href="/products" className="button button-ghost">
              Marketplace <ArrowUpRight size={15} />
            </Link>
          </div>
        </div>

        <div className="stat-grid admin-stat-grid">
          <div className="stat-card">
            <span>
              <Tag size={15} /> Pending listings
            </span>
            <strong>{pending.length}</strong>
            <em>{reports.length} open reports</em>
          </div>
          <div className="stat-card">
            <span>
              <Gavel size={15} /> Live auctions
            </span>
            <strong>{liveAuctions.length}</strong>
            <em>{scheduledAuctions.length} scheduled</em>
          </div>
          <div className="stat-card">
            <span>
              <IndianRupee size={15} /> Paid GMV
            </span>
            <strong>{formatMoney(gmv)}</strong>
            <em>{paidOrders.length} paid orders</em>
          </div>
          <div className="stat-card">
            <span>
              <Wallet size={15} /> Payouts due
            </span>
            <strong>{formatMoney(payoutDue)}</strong>
            <em>{formatMoney(platformRevenue)} platform revenue</em>
          </div>
        </div>

        <Tabs
          tabs={[
            { id: "overview", label: "Overview" },
            { id: "orders", label: "Orders", count: db.orders.length },
            { id: "listings", label: "Listings", count: db.products.length },
            { id: "reports", label: "Reports", count: reports.length },
            { id: "users", label: "Users", count: db.users.length },
            { id: "auctions", label: "Auctions", count: db.auctions.length },
            { id: "finance", label: "Finance", count: pendingSettlements.length },
            { id: "affiliates", label: "Affiliates", count: affiliatePendingCount + pendingAffiliateAccounts.length },
            { id: "audit", label: "Visitors & Audit" },
            { id: "settings", label: "Settings" },
          ]}
          active={tab}
          onChange={setTabAndHash}
        />

        {tab === "overview" && (
          <div className="dashboard-section">
            <div className="dashboard-two-col">
              <section className="panel">
                <div className="panel-head">
                  <h2>{pending.length ? "Review queue" : "Latest listings"}</h2>
                  <span>
                    {pending.length
                      ? `${pending.length} waiting`
                      : `${db.products.length} total`}
                  </span>
                </div>
                {pending.length ? (
                  <ul className="attention-list">
                    {pending.slice(0, 4).map((product) => (
                      <li key={product.id}>
                        <img src={product.images[0]} alt={product.title} />
                        <div>
                          <strong>{product.title}</strong>
                          <span>
                            {product.sellerName} · {formatMoney(product.askingPrice)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="text-link"
                          disabled={reviewingId === product.id}
                          onClick={() => void handleApprove(product.id)}
                        >
                          Approve
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : db.products.length ? (
                  <ul className="attention-list">
                    {[...db.products]
                      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                      .slice(0, 4)
                      .map((product) => (
                        <li key={product.id}>
                          <img src={product.images[0]} alt={product.title} />
                          <div>
                            <strong>{product.title}</strong>
                            <span>
                              {product.sellerName} · {formatMoney(product.askingPrice)} ·{" "}
                              {timeAgo(product.createdAt)}
                            </span>
                          </div>
                          <StatusPill status={product.status} />
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="panel-empty">No listings yet.</p>
                )}
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2>Audit log</h2>
                  <span>Latest actions</span>
                </div>
                <ul className="activity-list">
                  {db.auditLogs.slice(0, 6).map((log) => (
                    <li key={log.id}>
                      <span className="activity-dot" />
                      <div>
                        <strong>{log.action}</strong>
                        <span>{log.detail || log.entityType}</span>
                      </div>
                      <em>{timeAgo(log.createdAt)}</em>
                    </li>
                  ))}
                  {db.auditLogs.length === 0 && <p className="panel-empty">No activity yet.</p>}
                </ul>
              </section>
            </div>

            <section className="panel">
              <div className="panel-head">
                <h2>Live auctions</h2>
                <button type="button" className="text-link" onClick={() => setTabAndHash("auctions")}>
                  Manage
                </button>
              </div>
              {liveAuctions.length ? (
                <div className="mini-auction-grid">
                  {liveAuctions.map((auction) => {
                    const product = db.products.find(
                      (item) => item.id === auction.productId || item.serverId === auction.productId,
                    );
                    const title = product?.title ?? `Listing #${auction.productId.slice(0, 8)}`;
                    const image = product?.images?.[0] ?? "/images/denim.jpg";
                    return (
                      <div key={auction.id} className="mini-auction">
                        <img src={image} alt={title} />
                        <div>
                          <strong>{title}</strong>
                          <span>
                            {formatMoney(auction.currentBid ?? auction.startingPrice)} ·{" "}
                            {auction.bidCount} bids
                          </span>
                          <Countdown to={auction.endsAt} compact />
                        </div>
                        <button
                          type="button"
                          className="text-link"
                          disabled={auctionBusyId === auction.id}
                          onClick={async () => {
                            setAuctionBusyId(auction.id);
                            const result = await endAuctionNow(auction.id);
                            setAuctionBusyId("");
                            if (result.ok) toast("Auction ended and settled.", "success");
                            else toast(result.error, "error");
                          }}
                        >
                          End
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="panel-empty">No live auctions.</p>
              )}
            </section>
          </div>
        )}

        {tab === "orders" && (
          <div className="dashboard-section">
            <div className="earning-cards">
              <div className="stat-card is-dark">
                <span>
                  <Package size={15} /> Total Orders
                </span>
                <strong>{db.orders.length}</strong>
                <em>{paidOrders.length} paid · {db.orders.filter((o) => o.paymentMethod === "cod").length} COD</em>
              </div>
              <div className="stat-card">
                <span>
                  <IndianRupee size={15} /> Order Volume
                </span>
                <strong>{formatMoney(paidOrders.reduce((sum, o) => sum + o.total, 0))}</strong>
                <em>Paid order GMV</em>
              </div>
              <div className="stat-card">
                <span>
                  <Truck size={15} /> Active Delivery
                </span>
                <strong>
                  {
                    db.orders.filter((o) =>
                      ["processing", "shipped", "out_for_delivery"].includes(o.status),
                    ).length
                  }
                </strong>
                <em>In transit or processing</em>
              </div>
              <div className="stat-card">
                <span>
                  <Check size={15} /> Delivered
                </span>
                <strong>{db.orders.filter((o) => o.status === "delivered").length}</strong>
                <em>Completed deliveries</em>
              </div>
            </div>

            <section className="panel">
              <div className="panel-head">
                <h2>Customer Orders</h2>
                <span>View who ordered what and delivery locations</span>
              </div>

              <div className="orders-filter-bar">
                <div className="orders-search-input">
                  <Search size={15} />
                  <input
                    type="text"
                    placeholder="Search by order #, buyer, phone, city, or product title…"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                  />
                </div>
                <select
                  className="orders-status-select"
                  value={orderStatusFilter}
                  onChange={(e) => setOrderStatusFilter(e.target.value)}
                  aria-label="Filter orders by status"
                >
                  <option value="all">All Orders</option>
                  <option value="paid">Paid Only</option>
                  <option value="cod">Cash on Delivery</option>
                  <option value="processing">Processing</option>
                  <option value="shipped">In Transit / Shipped</option>
                  <option value="delivered">Delivered</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="pending_payment">Pending Payment</option>
                </select>
              </div>

              {filteredOrders.length ? (
                <div className="listing-table orders-table">
                  <div className="table-head">
                    <span>Order & Date</span>
                    <span>Customer (Buyer)</span>
                    <span>Item(s) Ordered</span>
                    <span>Delivery Location</span>
                    <span>Total & Pay</span>
                    <span>Status</span>
                    <span>Action</span>
                  </div>
                  {filteredOrders.map((order) => {
                    const buyer = db.users.find((u) => u.id === order.buyerId);
                    const seller = db.users.find((u) => u.id === order.sellerId);
                    const firstItem = order.items?.[0];
                    const moreItemsCount = (order.items?.length ?? 1) - 1;
                    const addr = order.address;

                    return (
                      <div key={order.id} className="table-row">
                        <div className="orders-customer-cell">
                          <strong>{order.number || `#${order.id.slice(0, 8)}`}</strong>
                          <span>{formatDate(order.createdAt)} · {timeAgo(order.createdAt)}</span>
                          <span className="orders-method-tag">
                            {order.paymentMethod?.toUpperCase() ?? "ONLINE"} · {order.source}
                          </span>
                        </div>

                        <div className="orders-customer-cell">
                          <strong>{buyer?.name || addr?.name || "Customer"}</strong>
                          <span>{buyer?.email || "No email"}</span>
                          <span>{addr?.phone || buyer?.phone || "No phone"}</span>
                        </div>

                        <div className="orders-items-cell">
                          {firstItem?.image ? (
                            <img
                              src={firstItem.image}
                              alt={firstItem.title || "Item"}
                              className="orders-item-thumb"
                            />
                          ) : (
                            <div className="orders-item-thumb-placeholder">
                              <Package size={16} />
                            </div>
                          )}
                          <div className="orders-item-meta">
                            <strong>{firstItem?.title || "Purchased item"}</strong>
                            {moreItemsCount > 0 && (
                              <span>+{moreItemsCount} more item{moreItemsCount > 1 ? "s" : ""}</span>
                            )}
                            <span>Seller: {seller?.name || "Lelam Seller"}</span>
                          </div>
                        </div>

                        <div className="orders-location-cell">
                          <div className="orders-location-main">
                            <MapPin size={12} />
                            <span>
                              {addr?.city
                                ? `${addr.city}, ${addr.state || ""} ${addr.pincode ? `- ${addr.pincode}` : ""}`
                                : "No city specified"}
                            </span>
                          </div>
                          <span className="orders-location-street">
                            {addr?.line1 || "Street address not provided"}
                            {addr?.line2 ? `, ${addr.line2}` : ""}
                          </span>
                          <span className="orders-location-contact">
                            Recipient: {addr?.name || "—"} ({addr?.phone || "—"})
                          </span>
                        </div>

                        <div className="orders-amount-cell">
                          <strong>{formatMoney(order.total)}</strong>
                          <span
                            style={{
                              fontSize: "11px",
                              color: order.paymentStatus === "paid" ? "#15803d" : "#b45309",
                              fontWeight: 600,
                            }}
                          >
                            {order.paymentStatus === "paid" ? "PAID" : "PAYMENT PENDING"}
                          </span>
                        </div>

                        <div>
                          <StatusPill status={order.status} />
                        </div>

                        <div>
                          <Link
                            href={`/orders/${order.id}`}
                            className="button button-ghost"
                            style={{
                              padding: "6px 10px",
                              fontSize: "11px",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px",
                            }}
                          >
                            View <ArrowUpRight size={12} />
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={<Package size={34} />}
                  title="No orders found."
                  body={
                    orderSearch || orderStatusFilter !== "all"
                      ? "Try clearing your search or filter."
                      : "Orders placed by buyers will show up here."
                  }
                />
              )}
            </section>
          </div>
        )}

        {tab === "listings" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <h2>Listing review</h2>
              <span>Approve or reject new listings</span>
            </div>
            {pending.length ? (
              <div className="admin-listing-list">
                {pending.map((product) => (
                  <article key={product.id} className="admin-listing">
                    <img src={product.images[0]} alt={product.title} />
                    <div className="admin-listing-info">
                      <strong>{product.title}</strong>
                      <span>
                        {product.sellerName} · {product.category} · {product.condition}
                      </span>
                      <p>{product.description}</p>
                      <em>Listed {timeAgo(product.createdAt)}</em>
                    </div>
                    <strong className="admin-listing-price">{formatMoney(product.askingPrice)}</strong>
                    <div className="admin-listing-actions">
                      <button
                        type="button"
                        className="button button-olive"
                        disabled={reviewingId === product.id}
                        onClick={() => void handleApprove(product.id)}
                      >
                        <Check size={14} /> {reviewingId === product.id ? "Approving…" : "Approve"}
                      </button>
                      <button
                        type="button"
                        className="button button-ghost"
                        onClick={() => {
                          setRejectId(product.id);
                          setRejectReason("");
                        }}
                      >
                        <X size={14} /> Reject
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<Check size={34} />}
                title="Queue is clear."
                body="Every submitted listing has been reviewed."
              />
            )}

            {rejectId && (
              <div className="panel reject-panel">
                <h3>Reject listing</h3>
                <Field label="Reason" hint="The seller sees this message.">
                  <textarea
                    rows={3}
                    value={rejectReason}
                    onChange={(event) => setRejectReason(event.target.value)}
                    placeholder="Photos do not match the description."
                  />
                </Field>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button button-olive"
                    disabled={reviewingId === rejectId}
                    onClick={() => void handleReject()}
                  >
                    {reviewingId === rejectId ? "Sending…" : "Send rejection"}
                  </button>
                  <button
                    type="button"
                    className="button button-ghost"
                    onClick={() => setRejectId("")}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <section className="panel admin-all-listings">
              <div className="panel-head">
                <h2>All listings</h2>
                <div className="admin-listings-head">
                  <select
                    className="orders-status-select"
                    value={listingStatusFilter}
                    onChange={(event) => setListingStatusFilter(event.target.value)}
                    aria-label="Filter listings by status"
                  >
                    <option value="all">All statuses ({db.products.length})</option>
                    <option value="pending">Pending ({pending.length})</option>
                    <option value="active">
                      Active ({db.products.filter((p) => p.status === "active").length})
                    </option>
                    <option value="reserved">
                      Reserved ({db.products.filter((p) => p.status === "reserved").length})
                    </option>
                    <option value="sold">
                      Sold ({db.products.filter((p) => p.status === "sold").length})
                    </option>
                    <option value="rejected">
                      Rejected ({db.products.filter((p) => p.status === "rejected").length})
                    </option>
                    <option value="removed">
                      Removed ({db.products.filter((p) => p.status === "removed").length})
                    </option>
                  </select>
                  <button
                    type="button"
                    className="button button-ghost admin-new-listing"
                    disabled={refreshingListings}
                    onClick={async () => {
                      setRefreshingListings(true);
                      await Promise.all([refreshCatalog(), refreshRemoteCommerce()]);
                      setRefreshingListings(false);
                      toast("Listings synced.", "success");
                    }}
                  >
                    <RotateCw size={14} /> {refreshingListings ? "Syncing…" : "Refresh"}
                  </button>
                  <Link
                    href="/sell/new?next=%2Fadmin%3Ftab%3Dlistings"
                    className="button button-ghost admin-new-listing"
                  >
                    <Plus size={14} /> Add listing
                  </Link>
                </div>
              </div>
              {(() => {
                const filteredProducts = [...db.products]
                  .filter((p) => listingStatusFilter === "all" || p.status === listingStatusFilter)
                  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
                return filteredProducts.length ? (
                  <div className="listing-table admin-delete-table">
                    <div className="table-head">
                      <span>Item</span>
                      <span>Seller</span>
                      <span>Price</span>
                      <span>Status</span>
                      <span>Action</span>
                    </div>
                    {filteredProducts.map((product) => (
                      <div key={product.id} className="table-row">
                        <div className="table-product">
                          <img src={product.images[0]} alt={product.title} />
                          <div>
                            <strong>{product.title}</strong>
                            <span>
                              {product.category} · listed {timeAgo(product.createdAt)}
                            </span>
                          </div>
                        </div>
                        <span className="admin-delete-seller">{product.sellerName}</span>
                        <strong>{formatMoney(product.askingPrice)}</strong>
                        <StatusPill status={product.status} />
                        <div className="table-actions admin-delete-actions">
                          {product.status === "pending" && (
                            <button
                              type="button"
                              className="text-link"
                              disabled={reviewingId === product.id}
                              onClick={() => void handleApprove(product.id)}
                            >
                              Approve
                            </button>
                          )}
                          <button
                            type="button"
                            className="button button-danger-ghost admin-delete-button"
                            onClick={() => setDeleteId(product.id)}
                          >
                            <Trash2 size={14} /> Delete
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={<Tag size={34} />}
                    title="No listings match."
                    body="New user and admin listings will appear here after sync."
                  />
                );
              })()}
            </section>

            {deleteTarget && (
              <Modal
                title="Delete listing"
                onClose={() => {
                  if (!deleting) setDeleteId("");
                }}
              >
                <div className="delete-listing">
                  <div className="delete-listing-item">
                    <img src={deleteTarget.images[0]} alt={deleteTarget.title} />
                    <div>
                      <strong>{deleteTarget.title}</strong>
                      <span>
                        {deleteTarget.sellerName} · {formatMoney(deleteTarget.askingPrice)}
                      </span>
                    </div>
                  </div>
                  <p className="delete-listing-note">
                    This permanently removes the listing from the shop, along with its auctions,
                    bids, offers and saved references. Order history is kept.{" "}
                    <strong>This cannot be undone.</strong>
                  </p>
                  <div className="modal-actions">
                    <button
                      type="button"
                      className="button button-danger"
                      onClick={confirmDelete}
                      disabled={deleting}
                    >
                      {deleting ? "Deleting…" : "Delete permanently"}
                    </button>
                    <button
                      type="button"
                      className="button button-ghost"
                      onClick={() => setDeleteId("")}
                      disabled={deleting}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </Modal>
            )}
          </div>
        )}

        {tab === "reports" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <h2>Reports</h2>
              <span>Buyer-submitted listing reports</span>
            </div>
            {db.reports.length ? (
              <div className="admin-report-list">
                {db.reports.map((report) => {
                  const product = db.products.find((item) => item.id === report.productId);
                  const reporter = db.users.find((item) => item.id === report.reporterId);
                  return (
                    <article key={report.id} className="admin-report">
                      <div>
                        <strong>{report.reason}</strong>
                        <span>
                          {product?.title ?? "Removed listing"} · reported by{" "}
                          {reporter?.name ?? "buyer"} · {timeAgo(report.createdAt)}
                        </span>
                        {report.details && <p>{report.details}</p>}
                      </div>
                      <StatusPill status={report.status} />
                      <div className="admin-report-actions">
                        {(["reviewing", "resolved", "dismissed"] as const).map((status) => (
                          <button
                            key={status}
                            type="button"
                            className="text-link"
                            onClick={async () => {
                              const result = await resolveReport(report.id, status);
                              if (result.ok) toast(`Report marked ${status}.`, "success");
                              else toast(result.error, "error");
                            }}
                          >
                            {status}
                          </button>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                icon={<Shield size={34} />}
                title="No reports."
                body="Buyer reports about listings will appear here."
              />
            )}
          </div>
        )}

        {tab === "users" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <h2>Users</h2>
              <span>Registered users and accounts</span>
            </div>
            <div className="listing-table">
              <div className="table-head">
                <span>User</span>
                <span>Role</span>
                <span>Seller Tier & Fee</span>
                <span>Joined</span>
                <span>Action</span>
              </div>
              {db.users.map((account) => (
                <div key={account.id} className="table-row">
                  <div className="table-product">
                    <span className="account-avatar">{account.name.slice(0, 1)}</span>
                    <div>
                      <strong>{account.name}</strong>
                      <span>{account.email}</span>
                    </div>
                  </div>
                  <StatusPill status={account.role === "admin" ? "admin" : "active"} />
                  <div>
                    {account.role !== "admin" ? (
                      <select
                        aria-label={`Seller tier for ${account.name}`}
                        value={account.sellerTier || "normal"}
                        onChange={async (e) => {
                          const tier = e.target.value as "normal" | "verified";
                          const result = await updateSellerTier(account.id, tier);
                          if (!result.ok) {
                            toast(result.error, "error");
                            return;
                          }
                          toast(
                            tier === "verified"
                              ? `Verified ${account.name}. Commission set to 5%, inclusive of GST.`
                              : `Updated ${account.name} to normal tier (10% commission).`,
                            "success",
                          );
                        }}
                        style={{
                          fontSize: "12px",
                          fontWeight: 500,
                          padding: "4px 8px",
                          borderRadius: "6px",
                          border: account.sellerTier === "verified" ? "1px solid #15803d" : "1px solid #cbd5e1",
                          background: account.sellerTier === "verified" ? "#f0fdf4" : "#ffffff",
                          color: account.sellerTier === "verified" ? "#15803d" : "#334155",
                          cursor: "pointer",
                        }}
                      >
                        <option value="normal">Normal Seller (10%)</option>
                        <option value="verified">Verified seller (5% commission)</option>
                      </select>
                    ) : (
                      <span>—</span>
                    )}
                  </div>
                  <span>{formatDate(account.joinedAt)}</span>
                  <div className="table-actions">
                    {account.role !== "admin" && (
                      <button
                        type="button"
                        className="text-link danger"
                        onClick={async () => {
                          const result = await setUserBlocked(account.id, !account.blocked);
                          if (result.ok) {
                            toast(account.blocked ? "User unblocked." : "User blocked.", "success");
                          } else {
                            toast(result.error, "error");
                          }
                        }}
                      >
                        <Ban size={13} /> {account.blocked ? "Unblock" : "Block"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "auctions" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <h2>Auctions</h2>
              <button
                type="button"
                className="text-link"
                disabled={auctionBusyId === "generate"}
                onClick={async () => {
                  setAuctionBusyId("generate");
                  const result = await generateAuctions();
                  setAuctionBusyId("");
                  if (result.ok) toast("Auction schedule generated.", "success");
                  else toast(result.error, "error");
                }}
              >
                <Sparkles size={14} /> {auctionBusyId === "generate" ? "Generating…" : "Generate schedule"}
              </button>
            </div>
            {db.auctions.length ? (
              <div className="seller-auction-list">
                {[...db.auctions]
                  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                  .map((auction) => {
                    const product = db.products.find(
                      (item) => item.id === auction.productId || item.serverId === auction.productId,
                    );
                    const seller = db.users.find((item) => item.id === auction.sellerId);
                    const title = product?.title ?? `Listing #${auction.productId.slice(0, 8)}`;
                    const image = product?.images?.[0] ?? "/images/denim.jpg";
                    const sellerName = product?.sellerName ?? seller?.name ?? "Seller";
                    return (
                      <article key={auction.id} className="seller-auction">
                        <img src={image} alt={title} />
                        <div className="seller-auction-info">
                          <div>
                            <strong>{title}</strong>
                            <span>
                              {sellerName} · asking {formatMoney(auction.askingPrice)}
                            </span>
                          </div>
                          <div className="seller-auction-stats">
                            <span>{formatMoney(auction.currentBid ?? auction.startingPrice)}</span>
                            <em>{auction.bidCount} bids</em>
                            {auction.status === "live" && <Countdown to={auction.endsAt} compact />}
                          </div>
                        </div>
                        <div className="seller-auction-actions">
                          <StatusPill
                            status={auction.status}
                            tone={auction.status === "live" ? "live" : undefined}
                          />
                          {auction.status === "scheduled" && (
                            <button
                              type="button"
                              className="text-link"
                              disabled={auctionBusyId === auction.id}
                              onClick={async () => {
                                setAuctionBusyId(auction.id);
                                const result = await startAuctionNow(auction.id);
                                setAuctionBusyId("");
                                if (result.ok) toast("Auction started.", "success");
                                else toast(result.error, "error");
                              }}
                            >
                              Start
                            </button>
                          )}
                          {auction.status === "live" && (
                            <button
                              type="button"
                              className="text-link"
                              disabled={auctionBusyId === auction.id}
                              onClick={async () => {
                                setAuctionBusyId(auction.id);
                                const result = await endAuctionNow(auction.id);
                                setAuctionBusyId("");
                                if (result.ok) toast("Auction ended and settled.", "success");
                                else toast(result.error, "error");
                              }}
                            >
                              End
                            </button>
                          )}
                          {["scheduled", "live"].includes(auction.status) && (
                            <button
                              type="button"
                              className="text-link danger"
                              disabled={auctionBusyId === auction.id}
                              onClick={async () => {
                                if (!window.confirm("Cancel this auction?")) return;
                                setAuctionBusyId(auction.id);
                                const result = await cancelAuction(auction.id, "Cancelled by admin.");
                                setAuctionBusyId("");
                                if (result.ok) toast("Auction cancelled.");
                                else toast(result.error, "error");
                              }}
                            >
                              Cancel
                            </button>
                          )}
                          <Link href={`/auction/${auction.id}`} className="text-link">
                            View
                          </Link>
                        </div>
                      </article>
                    );
                  })}
              </div>
            ) : (
              <EmptyState
                icon={<Gavel size={34} />}
                title="No auctions."
                body="Generate a schedule from eligible listings."
              />
            )}
          </div>
        )}

        {tab === "finance" && (
          <div className="dashboard-section">
            <div className="earning-cards">
              <div className="stat-card is-dark">
                <span>
                  <IndianRupee size={15} /> Paid GMV
                </span>
                <strong>{formatMoney(gmv)}</strong>
                <em>Across {paidOrders.length} paid orders</em>
              </div>
              <div className="stat-card">
                <span>
                  <Wallet size={15} /> Payouts due
                </span>
                <strong>{formatMoney(payoutDue)}</strong>
                <em>{pendingSettlements.length} settlements</em>
              </div>
              <div className="stat-card">
                <span>
                  <BadgeCheck size={15} /> Platform revenue
                </span>
                <strong>{formatMoney(platformRevenue)}</strong>
                <em>Seller commission + buyer fees</em>
              </div>
            </div>

            <section className="panel">
              <div className="panel-head">
                <h2>Settlements</h2>
                <span>Mark payouts as paid manually</span>
              </div>
              {db.settlements.length ? (
                <div className="listing-table">
                  <div className="table-head">
                    <span>Seller</span>
                    <span>Source</span>
                    <span>Payout</span>
                    <span>Status</span>
                    <span>Action</span>
                  </div>
                  {db.settlements.map((settlement) => {
                    const seller = db.users.find((item) => item.id === settlement.sellerId);
                    return (
                      <div key={settlement.id} className="table-row">
                        <div className="table-product">
                          <div>
                            <strong>{seller?.name ?? "Seller"}</strong>
                            <span>{formatDate(settlement.createdAt)}</span>
                          </div>
                        </div>
                        <span>{settlement.source}</span>
                        <strong>{formatMoney(settlement.sellerPayout)}</strong>
                        <StatusPill status={settlement.status} />
                        <div className="table-actions">
                          {settlement.status !== "paid" && (
                            <button
                              type="button"
                              className="text-link"
                              onClick={async () => {
                                const result = await markSettlementPaid(settlement.id);
                                if (result.ok) toast("Payout recorded as sent. No transfer was initiated.", "success");
                                else toast(result.error, "error");
                              }}
                            >
                              Mark paid
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="panel-empty">No settlements yet.</p>
              )}
            </section>
          </div>
        )}

        {tab === "affiliates" && (
          <div className="dashboard-section">
            <div className="earning-cards">
              <div className="stat-card">
                <span>
                  <Link2 size={15} /> Links
                </span>
                <strong>{affiliateAccounts.length}</strong>
                <em>{affiliateAccounts.filter((account) => account.status === "active").length} active</em>
              </div>
              <div className="stat-card">
                <span>
                  <Wallet size={15} /> Ready to pay
                </span>
                <strong>{formatMoney(affiliateApprovedTotal)}</strong>
                <em>{affiliateCommissions.filter((entry) => entry.status === "approved").length} earnings released</em>
              </div>
              <div className="stat-card is-dark">
                <span>
                  <BadgeCheck size={15} /> Paid out
                </span>
                <strong>{formatMoney(affiliatePaidTotal)}</strong>
                <em>All time</em>
              </div>
            </div>

            {/* Pending Applications Section */}
            {pendingAffiliateAccounts.length > 0 && (
              <section className="panel" style={{ border: "1px solid #c9b08f", background: "#fdfbf7" }}>
                <div className="panel-head">
                  <h2>Pending affiliate applications</h2>
                  <span>Review and approve user affiliate requests ({pendingAffiliateAccounts.length})</span>
                </div>
                <div className="listing-table affiliate-table">
                  <div className="table-head">
                    <span>Applicant</span>
                    <span>Link code</span>
                    <span>Applied</span>
                    <span>Note / Channel</span>
                    <span style={{ textAlign: "right" }}>Actions</span>
                  </div>
                  {pendingAffiliateAccounts.map((account) => (
                    <div key={account.id} className="table-row">
                      <div className="table-product">
                        <div>
                          <strong>{account.name}</strong>
                          <span>{account.email || "Member account"} · site user</span>
                        </div>
                      </div>
                      <span>?ref={account.code}</span>
                      <span>{timeAgo(account.createdAt)}</span>
                      <span style={{ fontSize: "12px", color: "#5c5a52" }}>
                        {account.applicationNote || "Standard member request"}
                      </span>
                      <div className="table-actions" style={{ justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="button button-olive"
                          style={{ minHeight: "34px", padding: "6px 12px", fontSize: "11.5px" }}
                          onClick={async () => {
                            const res = await adminApproveAffiliate(account.id, 1);
                            if (res.ok) toast(`Approved ${account.name} at 1% commission.`, "success");
                            else toast(res.error, "error");
                          }}
                        >
                          <Check size={13} /> Approve (1%)
                        </button>
                        <button
                          type="button"
                          className="button button-ghost"
                          style={{ minHeight: "34px", padding: "6px 12px", fontSize: "11.5px" }}
                          onClick={async () => {
                            const res = await adminRejectAffiliate(account.id);
                            if (res.ok) toast(`Rejected ${account.name}'s request.`);
                            else toast(res.error, "error");
                          }}
                        >
                          <X size={13} /> Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="panel">
              <div className="panel-head">
                <h2>Create a link</h2>
                <span>For colleges, creators, and partners</span>
              </div>
              <form
                className="settings-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitAffiliate();
                }}
              >
                <div className="form-grid">
                  <Field label="Name" hint="Shown in your reports.">
                    <input
                      value={affiliateForm.name}
                      onChange={(event) =>
                        setAffiliateForm((previous) => ({ ...previous, name: event.target.value }))
                      }
                      placeholder="Campus Finds Club"
                    />
                  </Field>
                  <Field label="Contact email">
                    <input
                      type="email"
                      value={affiliateForm.email}
                      onChange={(event) =>
                        setAffiliateForm((previous) => ({ ...previous, email: event.target.value }))
                      }
                      placeholder="hello@college.edu"
                    />
                  </Field>
                  <Field label="Link code" hint="4–20 letters or numbers. Left blank, we make one.">
                    <input
                      value={affiliateForm.code}
                      onChange={(event) =>
                        setAffiliateForm((previous) => ({ ...previous, code: event.target.value }))
                      }
                      placeholder="collegefinds"
                    />
                  </Field>
                  <Field label="Type">
                    <select
                      value={affiliateForm.kind}
                      onChange={(event) =>
                        setAffiliateForm((previous) => ({
                          ...previous,
                          kind: event.target.value as AffiliateAccount["kind"],
                        }))
                      }
                    >
                      <option value="creator">Creator</option>
                      <option value="college">College</option>
                      <option value="partner">Partner</option>
                    </select>
                  </Field>
                  <Field label="Commission (%)" hint="Share of the item subtotal.">
                    <input
                      type="number"
                      min={0}
                      max={50}
                      step={0.5}
                      value={affiliateForm.commissionPct}
                      onChange={(event) =>
                        setAffiliateForm((previous) => ({
                          ...previous,
                          commissionPct: Number(event.target.value),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div className="modal-actions">
                  <button type="submit" className="button button-olive">
                    <Link2 size={15} /> Create link
                  </button>
                </div>
              </form>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>Links</h2>
                <span>Change the rate or pause a partner anytime</span>
              </div>
              {approvedAffiliateAccounts.length ? (
                <div className="listing-table affiliate-table">
                  <div className="table-head">
                    <span>Partner</span>
                    <span>Link</span>
                    <span>Rate</span>
                    <span>Clicks / orders</span>
                    <span>Status</span>
                    <span>Actions</span>
                  </div>
                  {approvedAffiliateAccounts.map((account) => {
                    const summary = summariseAffiliate(account, db);
                    return (
                      <div key={account.id} className="table-row">
                        <div className="table-product">
                          <div>
                            <strong>{account.name}</strong>
                            <span>
                              {account.kind}
                              {account.referralMode === "seller" ? " · seller referrals" : ""}
                              {account.commissionBasis === "platform_fee" ? " · % of platform fee" : ""}
                              {account.userId ? " · site member" : ""}
                              {account.email ? ` · ${account.email}` : ""}
                            </span>
                          </div>
                        </div>
                        <span>?ref={account.code}</span>
                        <input
                          className="affiliate-rate-input"
                          type="number"
                          min={0}
                          max={50}
                          step={0.5}
                          value={rateDrafts[account.id] ?? (account.commissionRate * 100).toString()}
                          onChange={(event) =>
                            setRateDrafts((previous) => ({
                              ...previous,
                              [account.id]: event.target.value,
                            }))
                          }
                          onBlur={() => saveAffiliateRate(account)}
                          aria-label={`Commission percent for ${account.name}`}
                        />
                        <span>
                          {summary.clicks} clicks · {summary.orders} orders
                        </span>
                        <StatusPill
                          status={account.status}
                          tone={account.status === "active" ? "good" : account.status === "paused" ? "warm" : "bad"}
                        />
                        <div className="table-actions">
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => copyAffiliate(account.code)}
                          >
                            <Copy size={13} /> Copy
                          </button>
                          <button
                            type="button"
                            className="text-link"
                            onClick={async () => {
                              const result = await updateAffiliate(account.id, {
                                status: account.status === "active" ? "paused" : "active",
                              });
                              if (!result.ok) toast(result.error, "error");
                              else toast(account.status === "active" ? "Link paused." : "Link active.", "success");
                            }}
                          >
                            {account.status === "active" ? "Pause" : "Activate"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={<Link2 size={34} />}
                  title="No links yet."
                  body="Create the first college or creator link above."
                />
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>Earnings</h2>
                <span>Released only after the {db.settings.returnWindowDays}-day return window</span>
              </div>
              {affiliateCommissions.length ? (
                <div className="listing-table affiliate-table">
                  <div className="table-head">
                    <span>Partner</span>
                    <span>Order</span>
                    <span>Amount</span>
                    <span>Unlocks</span>
                    <span>Status</span>
                    <span>Actions</span>
                  </div>
                  {affiliateCommissions.map((entry) => {
                    const account = affiliateAccounts.find((item) => item.id === entry.affiliateId);
                    const order = db.orders.find((item) => item.id === entry.orderId);
                    const unlockable =
                      entry.eligibleAt && new Date(entry.eligibleAt).getTime() <= Date.now();
                    return (
                      <div key={entry.id} className="table-row">
                        <div className="table-product">
                          <div>
                            <strong>{account?.name ?? "Partner"}</strong>
                            <span>
                              {entry.platformCommission != null
                                ? `${(entry.rate * 100).toFixed(1)}% of ${formatMoney(entry.platformCommission)} fee (${formatMoney(entry.subtotal)} sale)`
                                : `${(entry.rate * 100).toFixed(1)}% of ${formatMoney(entry.subtotal)}`}
                            </span>
                          </div>
                        </div>
                        <span>{order?.number ?? entry.orderId.slice(0, 8)}</span>
                        <strong>{formatMoney(entry.amount)}</strong>
                        <span>
                          {entry.eligibleAt ? formatDate(entry.eligibleAt) : "After delivery"}
                        </span>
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
                        <div className="table-actions">
                          {entry.status === "pending" && (
                            <button
                              type="button"
                              className="text-link"
                              disabled={!unlockable}
                              title={unlockable ? "Release this earning" : "Return window still open"}
                              onClick={async () => {
                                const result = await reviewAffiliateCommission(entry.id, "approve");
                                if (!result.ok) toast(result.error, "error");
                                else toast("Earning released.", "success");
                              }}
                            >
                              Release
                            </button>
                          )}
                          {entry.status === "approved" && (
                            <button
                              type="button"
                              className="text-link"
                              onClick={async () => {
                                const result = await reviewAffiliateCommission(entry.id, "pay");
                                if (!result.ok) toast(result.error, "error");
                                else toast("Marked paid.", "success");
                              }}
                            >
                              Mark paid
                            </button>
                          )}
                          {entry.status !== "void" && entry.status !== "paid" && (
                            <button
                              type="button"
                              className="text-link"
                              onClick={async () => {
                                const result = await reviewAffiliateCommission(entry.id, "void");
                                if (!result.ok) toast(result.error, "error");
                                else toast("Earning voided.", "success");
                              }}
                            >
                              Void
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={<Wallet size={34} />}
                  title="No earnings yet."
                  body="When a referred customer pays for an order, it shows up here as pending."
                />
              )}
            </section>
          </div>
        )}

        {tab === "audit" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <div>
                <h2>Visitor traffic & audit trail</h2>
                <span>Track page views, registered vs guest traffic, IP addresses, and locations</span>
              </div>
              <button
                type="button"
                className="button button-ghost"
                onClick={() => void loadAuditData()}
                disabled={auditLoading}
              >
                <RotateCw size={14} className={auditLoading ? "animate-spin" : ""} /> Refresh
              </button>
            </div>

            {/* Quick Visitor Stats */}
            <div className="stat-grid admin-stat-grid">
              <div className="stat-card">
                <span>
                  <Eye size={15} /> Total views
                </span>
                <strong>{auditStats.totalViews}</strong>
                <em>Recorded site events</em>
              </div>
              <div className="stat-card">
                <span>
                  <Globe size={15} /> Unique IPs
                </span>
                <strong>{auditStats.uniqueIps}</strong>
                <em>Visitor network addresses</em>
              </div>
              <div className="stat-card">
                <span>
                  <UserCheck size={15} /> Registered users
                </span>
                <strong>{auditStats.registeredViews}</strong>
                <em>Authenticated sessions</em>
              </div>
              <div className="stat-card">
                <span>
                  <Users size={15} /> Guests & visitors
                </span>
                <strong>{auditStats.guestViews}</strong>
                <em>Anonymous storefront traffic</em>
              </div>
            </div>

            {/* Top Visited Pages */}
            {auditStats.topPages.length > 0 && (
              <div className="audit-overview-grid">
                <div className="top-pages-card">
                  <h3>
                    Top visited pages
                    <span>{auditStats.topPages.length} active routes</span>
                  </h3>
                  <div className="top-pages-list">
                    {auditStats.topPages.map((tp) => {
                      const maxCount = auditStats.topPages[0]?.count || 1;
                      const pct = Math.min(100, Math.round((tp.count / maxCount) * 100));
                      return (
                        <div key={tp.path} className="top-page-row">
                          <span className="top-page-path" title={tp.path}>
                            {tp.path}
                          </span>
                          <div className="top-page-bar-wrap">
                            <div className="top-page-bar" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="top-page-count">{tp.count}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="top-pages-card">
                  <h3>
                    Traffic breakdown
                    <span>Audience split</span>
                  </h3>
                  <div style={{ display: "grid", gap: "10px", marginTop: "4px" }}>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "4px" }}>
                        <span>Registered users</span>
                        <strong>{auditStats.registeredViews}</strong>
                      </div>
                      <div className="top-page-bar-wrap">
                        <div
                          className="top-page-bar"
                          style={{
                            width: `${
                              auditStats.totalViews
                                ? Math.round((auditStats.registeredViews / auditStats.totalViews) * 100)
                                : 0
                            }%`,
                            background: "#2e6037",
                          }}
                        />
                      </div>
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "4px" }}>
                        <span>Anonymous guests</span>
                        <strong>{auditStats.guestViews}</strong>
                      </div>
                      <div className="top-page-bar-wrap">
                        <div
                          className="top-page-bar"
                          style={{
                            width: `${
                              auditStats.totalViews
                                ? Math.round((auditStats.guestViews / auditStats.totalViews) * 100)
                                : 0
                            }%`,
                            background: "#8c5e3c",
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Filter and Search Controls */}
            <div className="audit-controls">
              <div className="audit-filter-group">
                <button
                  type="button"
                  className={`audit-pill-button ${auditUserType === "all" ? "is-active" : ""}`}
                  onClick={() => {
                    setAuditUserType("all");
                    setAuditPage(1);
                  }}
                >
                  All traffic
                </button>
                <button
                  type="button"
                  className={`audit-pill-button ${auditUserType === "registered" ? "is-active" : ""}`}
                  onClick={() => {
                    setAuditUserType("registered");
                    setAuditPage(1);
                  }}
                >
                  Registered only
                </button>
                <button
                  type="button"
                  className={`audit-pill-button ${auditUserType === "guest" ? "is-active" : ""}`}
                  onClick={() => {
                    setAuditUserType("guest");
                    setAuditPage(1);
                  }}
                >
                  Guests only
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <select
                  value={auditActionFilter}
                  onChange={(e) => {
                    setAuditActionFilter(e.target.value);
                    setAuditPage(1);
                  }}
                  className="audit-pill-button"
                  style={{ background: "#fff", outline: "none" }}
                >
                  <option value="all">All actions</option>
                  <option value="page_view">Page view</option>
                  <option value="listing.approve">Listing approved</option>
                  <option value="listing.reject">Listing rejected</option>
                  <option value="listing.delete">Listing deleted</option>
                  <option value="auction.complete">Auction complete</option>
                  <option value="auction.win">Auction won</option>
                  <option value="offer.accept">Offer accepted</option>
                  <option value="settings.update">Settings update</option>
                </select>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setAuditPage(1);
                    void loadAuditData();
                  }}
                  className="audit-search-input"
                >
                  <Search size={14} color="#8C745A" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Search IP, email, path, location…"
                  />
                </form>
              </div>
            </div>

            {/* Audit Logs Table */}
            <div className="listing-table audit-table">
              <div className="table-head">
                <span>Visitor / User</span>
                <span>IP & Location</span>
                <span>Page / Action</span>
                <span>Device & Browser</span>
                <span style={{ textAlign: "right" }}>Timestamp</span>
              </div>

              {auditLogs.length ? (
                auditLogs.map((log) => {
                  const isExpanded = expandedLogId === log.id;
                  const isRegistered = Boolean(log.actorId || log.userEmail);
                  return (
                    <div key={log.id} style={{ display: "contents" }}>
                      <div
                        className="table-row"
                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                      >
                        <div className="audit-visitor-cell">
                          {isRegistered ? (
                            <>
                              <strong>{log.userName || "Registered User"}</strong>
                              <span>{log.userEmail || log.actorId}</span>
                            </>
                          ) : (
                            <>
                              <strong>Guest visitor</strong>
                              <span>Anonymous browser</span>
                            </>
                          )}
                        </div>

                        <div className="audit-location-cell">
                          <span className="audit-ip-tag">{log.ipAddress || "Unknown IP"}</span>
                          <span className="audit-geo-tag">
                            <MapPin size={11} /> {log.location || log.country || "Unknown Location"}
                          </span>
                        </div>

                        <div className="audit-action-cell">
                          <span className="audit-path-tag" title={log.pagePath || "/"}>
                            {log.pagePath || "/"}
                          </span>
                          <span className="audit-action-tag">{log.action}</span>
                        </div>

                        <div className="audit-device-cell">
                          {formatDeviceBrowser(log.userAgent)}
                        </div>

                        <div className="audit-time-cell">
                          <span title={formatDate(log.createdAt)}>{timeAgo(log.createdAt)}</span>
                          <span style={{ marginLeft: "6px", display: "inline-block", verticalAlign: "middle" }}>
                            {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </span>
                        </div>
                      </div>

                      {/* Expandable detail box */}
                      {isExpanded && (
                        <div className="audit-expanded-detail">
                          <div className="audit-detail-grid">
                            <div className="audit-detail-item">
                              <label>Event ID</label>
                              <code>{log.id}</code>
                            </div>
                            <div className="audit-detail-item">
                              <label>User ID</label>
                              <code>{log.actorId || "Guest (none)"}</code>
                            </div>
                            <div className="audit-detail-item">
                              <label>Action & Entity</label>
                              <span>
                                {log.action} {log.entityType ? `· ${log.entityType}` : ""} {log.entityId ? `(#${log.entityId})` : ""}
                              </span>
                            </div>
                            <div className="audit-detail-item">
                              <label>Page URL</label>
                              <span>{log.metadata?.url || log.pagePath || "/"}</span>
                            </div>
                            <div className="audit-detail-item">
                              <label>Referrer</label>
                              <span>{log.metadata?.referrer || "Direct / Internal"}</span>
                            </div>
                            <div className="audit-detail-item">
                              <label>Full User Agent</label>
                              <span>{log.userAgent || "Unknown"}</span>
                            </div>
                          </div>

                          {log.metadata && Object.keys(log.metadata).length > 0 && (
                            <div>
                              <label style={{ fontSize: "10px", textTransform: "uppercase", color: "var(--mkt-muted)", fontWeight: 600, display: "block", marginBottom: "4px" }}>
                                Raw Metadata Payload
                              </label>
                              <pre className="audit-json-box">
                                {JSON.stringify(log.metadata, null, 2)}
                              </pre>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div style={{ padding: "40px 20px", textAlign: "center" }}>
                  <EmptyState
                    icon={<Globe size={32} />}
                    title={auditLoading ? "Loading traffic records…" : "No visitor events recorded yet."}
                    body="Page views and site actions will automatically stream into this audit ledger."
                  />
                </div>
              )}

              {/* Pagination controls */}
              {auditTotalCount > 25 && (
                <div className="audit-pagination">
                  <span>
                    Showing {(auditPage - 1) * 25 + 1}–{Math.min(auditPage * 25, auditTotalCount)} of {auditTotalCount} events
                  </span>
                  <div className="audit-pagination-btns">
                    <button
                      type="button"
                      className="button button-ghost"
                      style={{ minHeight: "34px", padding: "4px 12px", fontSize: "11px" }}
                      disabled={auditPage <= 1 || auditLoading}
                      onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="button button-ghost"
                      style={{ minHeight: "34px", padding: "4px 12px", fontSize: "11px" }}
                      disabled={auditPage * 25 >= auditTotalCount || auditLoading}
                      onClick={() => setAuditPage((p) => p + 1)}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "settings" && (
          <div className="dashboard-section">
            <div className="panel-head">
              <h2>Platform settings</h2>
              <span>Global marketplace controls and fees</span>
            </div>
            <form
              className="panel settings-form"
              onSubmit={async (event) => {
                event.preventDefault();
                const result = await updateSettings(settings);
                if (result.ok) {
                  settingsDirtyRef.current = false;
                  toast("Settings saved.", "success");
                } else {
                  toast(result.error, "error");
                }
              }}
            >
              <div className="settings-grid">
                <Field label="Auction engine">
                  <label className="checkbox-line">
                    <input
                      type="checkbox"
                      checked={settings.auctionEngineEnabled}
                      onChange={(event) =>
                        setSettings((previous) => ({
                          ...previous,
                          auctionEngineEnabled: event.target.checked,
                        }))
                      }
                    />
                    Enabled
                  </label>
                </Field>
                <Field label="Daily auction slots">
                  <input
                    type="number"
                    min={1}
                    value={settings.auctionDailyCount}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        auctionDailyCount: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Starting price (% of base)" hint="Fixed at 50%; rounded to the nearest rupee.">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={50}
                    readOnly
                  />
                </Field>
                <Field label="Auction duration (minutes)">
                  <input
                    type="number"
                    min={1}
                    value={settings.auctionDurationMinutes}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        auctionDurationMinutes: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Min. increment (₹)">
                  <input
                    type="number"
                    min={1}
                    value={settings.auctionMinIncrement / 100}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        auctionMinIncrement: Math.round(Number(event.target.value) * 100),
                      }))
                    }
                  />
                </Field>
                <Field label="Anti-snipe window (seconds)">
                  <input
                    type="number"
                    min={1}
                    value={settings.auctionAntiSnipeSeconds}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        auctionAntiSnipeSeconds: Number(event.target.value),
                        auctionAntiSnipeTriggerSeconds: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Auction winner payment deadline (minutes)">
                  <input
                    type="number"
                    min={1}
                    value={settings.auctionPaymentDeadlineMinutes}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        auctionPaymentDeadlineMinutes: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Offer validity (hours)">
                  <input
                    type="number"
                    min={1}
                    value={settings.offerValidityHours}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        offerValidityHours: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Offer checkout window (hours)">
                  <input
                    type="number"
                    min={1}
                    value={settings.offerCheckoutHours}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        offerCheckoutHours: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Shipping fee (₹)">
                  <input
                    type="number"
                    min={0}
                    value={settings.shippingFee / 100}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        shippingFee: Math.round(Number(event.target.value) * 100),
                      }))
                    }
                  />
                </Field>
                <Field label="Free shipping over (₹)">
                  <input
                    type="number"
                    min={0}
                    value={settings.freeShippingThreshold / 100}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        freeShippingThreshold: Math.round(Number(event.target.value) * 100),
                      }))
                    }
                  />
                </Field>
                <Field
                  label="Affiliate commission (%)"
                  hint="Default share for new creator and college links."
                >
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={settings.affiliateCommissionPct}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        affiliateCommissionPct: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field
                  label="Affiliate return window (days)"
                  hint="Earnings unlock this many days after delivery."
                >
                  <input
                    type="number"
                    min={0}
                    value={settings.returnWindowDays}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        returnWindowDays: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Seller commission (%)" hint="Configured in platform settings.">
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={settings.platformCommissionPct}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        platformCommissionPct: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <Field label="Bid rate limit (per minute)">
                  <input
                    type="number"
                    min={1}
                    value={settings.bidRateLimitPerMinute}
                    onChange={(event) =>
                      setSettings((previous) => ({
                        ...previous,
                        bidRateLimitPerMinute: Number(event.target.value),
                      }))
                    }
                  />
                </Field>
                <div className="admin-setting-note">
                  <strong>Delivery coverage</strong>
                  <span>Pan-India. Checkout accepts valid six-digit Indian PIN codes.</span>
                </div>
                <Field label="Seller auto-approve listings">
                  <label className="checkbox-line">
                    <input
                      type="checkbox"
                      checked={settings.sellerAutoApprove}
                      onChange={(event) =>
                        setSettings((previous) => ({
                          ...previous,
                          sellerAutoApprove: event.target.checked,
                        }))
                      }
                    />
                    New listings go live immediately
                  </label>
                </Field>
              </div>
              <div className="modal-actions">
                <button type="submit" className="button button-olive">
                  <Settings2 size={15} /> Save settings
                </button>
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={() => {
                    settingsDirtyRef.current = false;
                    setSettingsState(db.settings);
                    toast("Changes reset.");
                  }}
                >
                  Reset form
                </button>
              </div>
            </form>

            <div className="panel audit-panel">
              <div className="panel-head">
                <h2>Audit log</h2>
                <span>{db.auditLogs.length} entries</span>
              </div>
              <ul className="activity-list">
                {db.auditLogs.map((log) => (
                  <li key={log.id}>
                    <span className="activity-dot" />
                    <div>
                      <strong>{log.action}</strong>
                      <span>{log.detail || log.entityType}</span>
                    </div>
                    <em>{timeAgo(log.createdAt)}</em>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        <div className="dashboard-footnote">
          <Shield size={15} />
          Admin portal. Changes are saved and synced across the platform.
          <Link href="/products" className="text-link">
            Back to marketplace
          </Link>
        </div>
      </div>
    </main>
  );
}
