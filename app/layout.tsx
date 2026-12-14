import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { AuthProvider, HeaderAuth } from "@/components/auth-modal";
import { AppSidebar } from "@/components/app-sidebar";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://forgevyn.com"),
  applicationName: "ForgeVyn",
  title: {
    default: "ForgeVyn — Play. Build. Earn.",
    template: "%s · ForgeVyn",
  },
  description:
    "Discover community-made browser games, build your own in Studio, and earn from every play on ForgeVyn.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any", type: "image/x-icon" },
      { url: "/brand/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/brand/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand/forgevyn-icon-64.png", sizes: "64x64", type: "image/png" },
      { url: "/brand/forgevyn-mark.svg", type: "image/svg+xml" },
    ],
    shortcut: "/favicon.ico",
    apple: "/brand/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    title: "ForgeVyn",
    statusBarStyle: "black-translucent",
  },
  openGraph: {
    type: "website",
    siteName: "ForgeVyn",
    title: "ForgeVyn — Play. Build. Earn.",
    description:
      "Discover community-made browser games, build your own in Studio, and earn from every play on ForgeVyn.",
    url: "https://forgevyn.com",
    images: [
      {
        url: "/brand/forgevyn-social.png",
        width: 1200,
        height: 630,
        alt: "ForgeVyn — Play. Build. Earn.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "ForgeVyn — Play. Build. Earn.",
    description:
      "Discover community-made browser games, build your own in Studio, and earn from every play.",
    images: ["/brand/forgevyn-social.png"],
  },
  other: {
    "msapplication-TileColor": "#060913",
    "msapplication-TileImage": "/brand/mstile-150x150.png",
    "msapplication-config": "/brand/browserconfig.xml",
  },
};

export const viewport: Viewport = {
  themeColor: "#22c55e",
  colorScheme: "dark",
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "ForgeVyn",
  alternateName: "ForgeVyn.com",
  url: "https://forgevyn.com",
  description:
    "Discover community-made browser games, build your own in Studio, and earn from every play.",
  image: "https://forgevyn.com/brand/forgevyn-social.png",
  logo: {
    "@type": "ImageObject",
    url: "https://forgevyn.com/brand/forgevyn-mark.svg",
    width: 512,
    height: 512,
  },
  publisher: {
    "@type": "Organization",
    name: "ForgeVyn",
    url: "https://forgevyn.com",
    logo: {
      "@type": "ImageObject",
      url: "https://forgevyn.com/brand/forgevyn-mark.svg",
      width: 512,
      height: 512,
    },
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
        />
        <link
          rel="mask-icon"
          href="/brand/safari-pinned-tab.svg"
          color="#22c55e"
        />
      </head>
      <body className="bg-background text-slate-100 selection:bg-accent/30 selection:text-white">
        <AuthProvider>
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[#04120a]"
          >
            Skip to content
          </a>

          <div className="flex min-h-dvh">
            <Suspense fallback={<div className="w-16 shrink-0" aria-hidden="true" />}>
              <AppSidebar />
            </Suspense>

            <div className="flex min-w-0 flex-1 flex-col">
              <header className="sticky top-0 z-50 border-b border-white/[0.06] bg-background/80 backdrop-blur-xl">
                <div className="flex h-16 w-full items-center justify-between gap-3 px-4 sm:px-6">
                  <Link
                    href="/"
                    aria-label="ForgeVyn home"
                    className="group flex items-center gap-2.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 shadow-[0_0_24px_-6px_rgba(34,197,94,0.7)] transition-colors group-hover:border-accent/60 group-hover:bg-accent/15">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/brand/forgevyn-mark.svg"
                        alt=""
                        className="h-6 w-6"
                        aria-hidden="true"
                      />
                    </span>
                    <span className="text-lg font-semibold tracking-tight text-white">
                      Forge<span className="text-accent">Vyn</span>
                    </span>
                  </Link>

                  <div className="flex items-center gap-1 sm:gap-3">
                    <HeaderAuth />
                  </div>
                </div>
              </header>

              <main
                id="main-content"
                className="flex flex-1 flex-col pb-16 sm:pb-0"
              >
                {children}
              </main>
            </div>
          </div>
        </AuthProvider>
      </body>
    </html>
  );
}
