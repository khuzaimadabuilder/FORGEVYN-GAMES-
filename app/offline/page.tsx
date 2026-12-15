import Link from "next/link";
import { WifiOff } from "lucide-react";

export default function OfflinePage() {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-20">
      <div className="w-full max-w-md text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-slate-300">
          <WifiOff className="h-7 w-7" />
        </span>
        <h1 className="mt-5 text-2xl font-semibold text-white">You&apos;re offline</h1>
        <p className="mt-2 text-sm text-slate-400">
          Check your connection and try again. Your saved games and drafts
          aren&apos;t lost.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-[#04120a] transition hover:brightness-110"
        >
          Retry
        </Link>
      </div>
    </div>
  );
}
