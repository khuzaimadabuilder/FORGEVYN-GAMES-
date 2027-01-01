import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Terms of Service" };

export default function TermsPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:px-6">
      <Link href="/" className="text-xs font-medium text-slate-400 hover:text-accent">
        ← Back to ForgeVyn
      </Link>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white">
        Terms of Service
      </h1>
      <p className="mt-2 text-sm text-slate-500">Last updated: December 2026</p>

      <div className="mt-8 space-y-7 text-sm leading-6 text-slate-300">
        <section>
          <h2 className="text-base font-semibold text-white">1. Who can use ForgeVyn</h2>
          <p className="mt-1.5">
            You must be at least 13 years old (or the minimum age in your
            country) to create an account. If you are under 18, you need a
            parent or guardian&apos;s permission.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">2. Your account</h2>
          <p className="mt-1.5">
            You are responsible for your account and for keeping your login
            secure. Use accurate information, and do not impersonate someone
            else. You can delete your account at any time from Settings.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">3. Games you publish</h2>
          <p className="mt-1.5">
            You keep ownership of the games you create. By publishing on
            ForgeVyn you give us permission to host, display and distribute
            them on the platform. You must have the rights to everything you
            upload, and your games must follow the{" "}
            <Link href="/content-policy" className="text-accent hover:underline">
              Content Policy
            </Link>
            .
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">4. Earnings, taxes and payouts</h2>
          <p className="mt-1.5">
            Creator earnings depend on verified ad points: 1 point per 6-scroll
            feed ad card and 6 points per in-game reward ad. 35% of net ad
            proceeds goes to the platform and 65% goes to the developer pool,
            split by points <strong className="text-white">before tax</strong>.
            Manipulating plays, clicks or impressions can forfeit earnings.
            Monetization requires 5,000 verified ads played for Founding Devs
            (the first 100 developers) and 10,000 verified ads played for
            standard developers, plus manual approval. Only approved developers
            can access payout coordination and receipt uploads.
          </p>
          <p className="mt-2">
            <strong className="text-white">Taxes are handled at payout time</strong>
            , not pre-split from the ad pool. Withholding tax and transfer fees
            are applied when your payout is reviewed and settled according to
            your country of tax residency and applicable rules. Balances shown
            in Studio are pre-tax and are not final after-tax payouts. All
            payouts are subject to review and adjustment against final
            ad-network reports, including deductions for invalid traffic or
            refunds. The minimum payout is $50, and earnings attached to games
            that are deleted or banned are forfeited. Developers may be asked to
            provide invoices, tax residency documents and payout receipts.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">5. Moderation</h2>
          <p className="mt-1.5">
            We may remove content or suspend accounts that break these terms or
            the Content Policy. Banned games are locked and cannot be
            republished.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">6. No warranty</h2>
          <p className="mt-1.5">
            ForgeVyn is provided &quot;as is&quot;. Games are made by the
            community, and we do not guarantee that any game or the service will
            always be available or error-free.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">7. Contact</h2>
          <p className="mt-1.5">
            Questions about these terms? Email{" "}
            <a href="mailto:support@forgevyn.com" className="text-accent hover:underline">
              support@forgevyn.com
            </a>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
