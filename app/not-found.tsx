import Link from "next/link";
import { Gamepad2, Search } from "lucide-react";

export default function NotFound() {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-20">
      <div className="w-full max-w-md text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
          <Gamepad2 className="h-7 w-7" />
        </span>
        <h1 className="mt-5 text-2xl font-semibold text-white">
          This page doesn&apos;t exist
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          The link may be old, or the game may have been removed.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link
            href="/"
            className="rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Back to feed
          </Link>
          <Link
            href="/search"
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:text-accent"
          >
            <Search className="h-4 w-4" />
            Search games
          </Link>
        </div>
      </div>
    </div>
  );
}
