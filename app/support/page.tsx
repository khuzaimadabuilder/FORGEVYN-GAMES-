import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  FileText,
  Gamepad2,
  LifeBuoy,
  Mail,
  ShieldCheck,
} from "lucide-react";

export const metadata: Metadata = {
  title: "Support",
  description:
    "Get help with your ForgeVyn account, games, creator earnings, messages and moderation.",
};

const FAQS = [
  {
    question: "How do I report a game or a player?",
    answer:
      "Use the Report button on a game card, profile menu or chat message. Moderators review every report, and repeated abuse can lead to a ban.",
  },
  {
    question: "How do message requests work?",
    answer:
      "If you clicked each other, you can chat immediately. Otherwise a request appears in Messages, and the other person can Accept or Decline. You can also turn requests on or off in Settings.",
  },
  {
    question: "How do I become a developer?",
    answer:
      "Sign in, open Studio and create a developer profile. Developers can publish games through MCP, manage their library and track earnings.",
  },
  {
    question: "How do creator earnings work?",
    answer:
      "Monetization unlocks at 10,000 plays and 10,000 minutes of active play, then goes through review. Revenue is calculated in Supabase and shown in Studio → Earnings.",
  },
  {
    question: "How do I delete my account?",
    answer:
      "Go to Settings → Security → Delete account. This removes your profile, games, saves and messages, and cannot be undone.",
  },
  {
    question: "Where can I read the rules?",
    answer:
      "The game rules are in Studio → Resources → Rules. Community rules are on the Content Policy page.",
  },
];

export default function SupportPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <div className="mt-5 flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
          <LifeBuoy className="h-6 w-6" />
        </span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Support
          </h1>
          <p className="mt-0.5 text-sm text-slate-400">
            Answers and contact for ForgeVyn.
          </p>
        </div>
      </div>

      <a
        href="mailto:support@forgevyn.com"
        className="mt-6 flex items-center gap-3 rounded-2xl border border-accent/25 bg-accent/[0.06] p-4 transition-colors hover:bg-accent/10"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
          <Mail className="h-5 w-5" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-white">
            support@forgevyn.com
          </span>
          <span className="block text-xs text-slate-400">
            For account, creator and moderation questions.
          </span>
        </span>
      </a>

      <section className="mt-6">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
          Common questions
        </h2>
        <div className="mt-3 space-y-2">
          {FAQS.map((item) => (
            <details
              key={item.question}
              className="group rounded-2xl border border-white/[0.08] bg-white/[0.03]"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium text-white [&::-webkit-details-marker]:hidden">
                {item.question}
                <span className="text-lg leading-none text-slate-500 transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="px-4 pb-4 text-xs leading-5 text-slate-400">
                {item.answer}
              </p>
            </details>
          ))}
        </div>
      </section>

      <section className="mt-6 grid gap-3 sm:grid-cols-2">
        {[
          {
            href: "/terms",
            label: "Terms of Service",
            hint: "What you agree to.",
            icon: <FileText className="h-4 w-4" />,
          },
          {
            href: "/privacy",
            label: "Privacy Policy",
            hint: "What we collect and why.",
            icon: <ShieldCheck className="h-4 w-4" />,
          },
          {
            href: "/content-policy",
            label: "Content Policy",
            hint: "What is and isn't allowed.",
            icon: <BookOpen className="h-4 w-4" />,
          },
          {
            href: "/templates",
            label: "Starter Templates",
            hint: "Playable 9:16 starting points.",
            icon: <Gamepad2 className="h-4 w-4" />,
          },
        ].map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 transition-all hover:-translate-y-0.5 hover:border-accent/30"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-accent">
              {item.icon}
            </span>
            <span>
              <span className="block text-sm font-medium text-white">
                {item.label}
              </span>
              <span className="block text-xs text-slate-500">{item.hint}</span>
            </span>
          </Link>
        ))}
      </section>
    </div>
  );
}
