import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Content Policy" };

export default function ContentPolicyPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:px-6">
      <Link href="/" className="text-xs font-medium text-slate-400 hover:text-accent">
        ← Back to ForgeVyn
      </Link>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white">
        Content Policy
      </h1>
      <p className="mt-2 text-sm text-slate-500">
        These rules apply to games, thumbnails, profiles, comments and messages.
      </p>

      <div className="mt-8 space-y-7 text-sm leading-6 text-slate-300">
        <section>
          <h2 className="text-base font-semibold text-white">Not allowed</h2>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            <li>Sexual content involving minors, or any illegal content.</li>
            <li>Hate speech, threats, harassment or encouraging violence.</li>
            <li>Malware, phishing, scams, or fake downloads.</li>
            <li>Misleading or clickbait thumbnails and titles.</li>
            <li>Spam, repeated low-effort uploads, or fake engagement.</li>
            <li>Content that infringes someone else&apos;s copyright or trademarks.</li>
            <li>Sharing someone&apos;s private information without consent.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Games and thumbnails</h2>
          <p className="mt-1.5">
            A thumbnail must honestly represent the game. Games that mislead
            players can lose monetization, be reported, or be removed. Banned
            games are locked from republishing.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Reporting</h2>
          <p className="mt-1.5">
            Use the Report button on a game, profile or message. Reports go to
            the moderation team, and repeated abuse can lead to a ban.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">Enforcement</h2>
          <p className="mt-1.5">
            We may warn, remove content, restrict features or ban accounts. If
            you believe a decision was a mistake, contact{" "}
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
