import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:px-6">
      <Link href="/" className="text-xs font-medium text-slate-400 hover:text-accent">
        ← Back to ForgeVyn
      </Link>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white">
        Privacy Policy
      </h1>
      <p className="mt-2 text-sm text-slate-500">Last updated: December 2026</p>

      <div className="mt-8 space-y-7 text-sm leading-6 text-slate-300">
        <section>
          <h2 className="text-base font-semibold text-white">What we collect</h2>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            <li>Account details: email, username, display name and avatar.</li>
            <li>Activity: games you play, likes, saves, clicks, comments and reports.</li>
            <li>Chat messages in encrypted form, plus who sent them and when.</li>
            <li>Creator data: games you publish, play time and earnings.</li>
            <li>
              If you are a monetized developer: payout messages, support images
              and receipts you attach for moderation, stored in private buckets
              (<code>payout-receipts</code> and <code>mod-support-images</code>)
              and used only to verify and settle payouts.
            </li>
            <li>Basic technical data needed to run and secure the service.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">How we use it</h2>
          <p className="mt-1.5">
            To run ForgeVyn, rank the feed, show your profile, deliver messages,
            calculate creator earnings, verify payouts and apply withholding
            taxes at payout time, prevent abuse and moderate content. We do not
            sell your personal data.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Messages</h2>
          <p className="mt-1.5">
            Direct messages are encrypted in your browser before they are
            stored. ForgeVyn stores the encrypted text, not the readable
            message. Your private chat key is stored so your own chats stay
            readable across sessions.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Who can see your data</h2>
          <p className="mt-1.5">
            Your public profile (username, display name, bio, avatar, click
            counts) is visible to others. Email addresses and earnings are
            private. We use Supabase for database and file storage, and
            Cloudflare to host the site.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Your choices</h2>
          <p className="mt-1.5">
            You can edit your profile, make your account private, control
            message requests, block users and delete your account from
            Settings. Deleting your account removes your profile, games and
            related data.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Children</h2>
          <p className="mt-1.5">
            ForgeVyn is not intended for children under 13. If we learn that a
            child under 13 created an account, we will remove it.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Contact</h2>
          <p className="mt-1.5">
            Privacy questions:{" "}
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
