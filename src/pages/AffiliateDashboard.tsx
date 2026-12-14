import { Lock, UserRound } from "lucide-react";
import { AffiliateDashboardView } from "../components/AffiliateDashboardView";
import { Link } from "../components/Link";
import { accountForUser, hasAffiliateAccess } from "../lib/affiliate";
import { useSeo } from "../lib/seo";
import { useStore } from "../lib/store";

export function AffiliateDashboardPage() {
  const { db, user } = useStore();

  useSeo({
    title: "Affiliate Dashboard · lelam.co",
    description: "Partner affiliate dashboard on lelam.co.",
    path: "/affiliate",
    noIndex: true,
  });

  if (!user) {
    return (
      <main className="page-shell">
        <div className="section-wrap empty-state page-empty">
          <UserRound size={38} />
          <h2>Sign in to view your affiliate dashboard.</h2>
          <p>This partner route is restricted to authorized affiliate accounts.</p>
          <div className="modal-actions center">
            <Link href="/login?next=/affiliate" className="button button-olive">
              Sign in
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const affiliateAccount = accountForUser(user, db.affiliates);
  const allowed = hasAffiliateAccess(affiliateAccount);

  if (!allowed || !affiliateAccount) {
    return (
      <main className="page-shell">
        <div className="section-wrap empty-state page-empty">
          <Lock size={38} />
          <h2>Affiliate access is invite-only.</h2>
          <p>Your account does not have access to the partner affiliate dashboard.</p>
          <div className="modal-actions center">
            <Link href="/account" className="button button-olive">
              Go to my account
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <section className="account-shell">
        <div className="section-wrap">
          <div className="account-header">
            <span className="account-avatar">{user.name.slice(0, 1)}</span>
            <div>
              <div className="eyebrow">PARTNER DASHBOARD</div>
              <h1>{user.name}</h1>
              <p>
                {user.email} · Affiliate code <strong>{affiliateAccount.code}</strong>
              </p>
            </div>
            <div className="account-header-actions">
              <Link href="/account" className="button button-ghost">
                My account
              </Link>
            </div>
          </div>

          <AffiliateDashboardView />
        </div>
      </section>
    </main>
  );
}
