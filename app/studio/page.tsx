"use client";

import { useState } from "react";
import { BookOpen, ChevronDown, Gamepad2, Loader, Sparkles } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { DeveloperRequiredCard } from "@/components/developer-required-card";
import { DeveloperSettingsPanel } from "@/components/developer-settings-panel";
import { MfaGate } from "@/components/mfa-gate";
import { StudioLibrary } from "@/components/studio-library";
import { StudioEarnings } from "@/components/studio-earnings";
import { StudioMonetizationInbox } from "@/components/studio-monetization-inbox";
import { StudioAnalytics } from "@/components/studio-analytics";
import { StudioRules } from "@/components/studio-rules";
import { StarterGallery } from "@/components/starter-gallery";

type StudioTab =
  | "rules"
  | "starters"
  | "library"
  | "earnings"
  | "analytics"
  | "dev"
  | "payouts";

const TIER_LABELS: Record<string, string> = {
  free: "Free",
  tier100: "Tier 100",
  tier500: "Tier 500",
  tier1000: "Tier 1000",
};

export default function StudioPage() {
  const {
    user,
    loading: authLoading,
    developer,
    developerLoading,
    openAuthModal,
  } = useAuth();

  const [tab, setTab] = useState<StudioTab>("library");
  const [resourcesOpen, setResourcesOpen] = useState(false);

  if (authLoading || (user && developerLoading)) {
    return (
      <PageShell>
        <div className="flex flex-1 items-center justify-center py-24">
          <Loader className="h-6 w-6 animate-spin text-accent" />
        </div>
      </PageShell>
    );
  }

  if (!user) {
    return (
      <PageShell>
        <SignedOutCard
          onSignIn={() =>
            openAuthModal("Sign in, then create a developer account to use Studio.")
          }
        />
      </PageShell>
    );
  }

  if (!developer) {
    return (
      <PageShell>
        <DeveloperRequiredCard signedIn />
      </PageShell>
    );
  }

  const tierLabel = TIER_LABELS[developer.tier] ?? developer.tier;

  const isMonetized = developer.monetization_status === "approved";

  const tabs: Array<{ value: StudioTab; label: string }> = [
    { value: "library", label: "Game Library" },
    { value: "earnings", label: "Earnings" },
    { value: "analytics", label: "Analytics" },
    ...(isMonetized
      ? [{ value: "payouts" as StudioTab, label: "Moderation inbox" }]
      : []),
    { value: "dev", label: "Dev Settings" },
  ];
  const resourceTabs: Array<{ value: StudioTab; label: string }> = [
    { value: "starters", label: "Starters" },
    { value: "rules", label: "Rules" },
  ];
  const resourcesActive = tab === "starters" || tab === "rules";

  return (
    <PageShell>
      <MfaGate area="studio">
        <div className="mx-auto w-full max-w-7xl px-4 pb-16 pt-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Studio
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Manage your games, track earnings and configure your developer
              account. Games are deployed through MCP.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              title={`Developer account · ${developer.team_name}`}
              className="flex items-center gap-1.5 truncate rounded-full border border-accent/30 bg-accent/10 px-3 py-1.5 font-medium text-accent"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">@{developer.developer_name}</span>
              {developer.is_founding_dev && (
                <span className="shrink-0 rounded-full border border-amber-400/40 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                  Founding Dev #{developer.founding_dev_number}
                </span>
              )}
            </span>
            <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-slate-300">
              {tierLabel} tier
            </span>
          </div>
        </div>

        <div className="mb-6 flex flex-wrap items-center gap-2">
          {tabs.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setTab(item.value)}
              aria-pressed={tab === item.value}
              className={`rounded-xl border px-4 py-2 text-sm font-medium transition-all active:scale-95 ${
                tab === item.value
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          ))}

          <div className="relative">
            <button
              type="button"
              onClick={() => setResourcesOpen((value) => !value)}
              aria-expanded={resourcesOpen}
              className={`flex items-center gap-1.5 rounded-xl border px-4 py-2 text-sm font-medium transition-all active:scale-95 ${
                resourcesActive
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:text-white"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Resources
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${resourcesOpen ? "rotate-180" : ""}`}
              />
            </button>

            {resourcesOpen && (
              <>
                <button
                  type="button"
                  aria-hidden="true"
                  tabIndex={-1}
                  onClick={() => setResourcesOpen(false)}
                  className="fixed inset-0 z-10 cursor-default"
                />
                <div className="animate-pop absolute left-0 top-11 z-20 w-40 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-2xl">
                  {resourceTabs.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => {
                        setTab(item.value);
                        setResourcesOpen(false);
                      }}
                      className={`block w-full px-3 py-2.5 text-left text-sm transition-colors hover:bg-white/5 ${
                        tab === item.value ? "text-accent" : "text-slate-200"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {tab === "starters" ? (
          <StarterGallery />
        ) : tab === "library" ? (
          <StudioLibrary />
        ) : tab === "earnings" ? (
          <StudioEarnings />
        ) : tab === "analytics" ? (
          <StudioAnalytics developerId={developer.id} />
        ) : tab === "dev" ? (
          <DeveloperSettingsPanel developer={developer} />
        ) : tab === "payouts" ? (
          <StudioMonetizationInbox devId={developer.id} approved={isMonetized} />
        ) : (
          <StudioRules />
        )}
        </div>
      </MfaGate>
    </PageShell>
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 flex-col">{children}</div>;
}

function SignedOutCard({ onSignIn }: { onSignIn: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center px-4 pb-16">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.06] bg-white/[0.03] p-8 text-center">
        <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
          <Gamepad2 className="h-6 w-6" />
        </span>
        <h2 className="text-xl font-semibold text-white">Developer access only</h2>
        <p className="mt-2 text-sm text-slate-400">
          Studio is an exclusive developer feature. Sign in, then create a
          developer account to unlock it.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
        >
          Sign in or create account
        </button>
      </div>
    </div>
  );
}
