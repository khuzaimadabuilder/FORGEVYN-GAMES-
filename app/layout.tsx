import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AuthProvider } from "@/components/auth-modal";
import { AppSidebar } from "@/components/app-sidebar";
import { OfflineBanner } from "@/components/offline-banner";
import { SwGuard } from "@/components/sw-guard";
import { ConfirmProvider } from "@/components/confirm-dialog";
import { ToastProvider } from "@/components/toast";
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
    default: "ForgeVyn – Free Browser Games to Play, Build & Earn",
    template: "%s · ForgeVyn",
  },
  description:
    "Play free 9:16 browser games, discover indie creators, build HTML5 games with AI, and earn from your games on ForgeVyn.",
  keywords: [
    "free browser games",
    "online games",
    "HTML5 games",
    "indie games",
    "play games online",
    "game development",
    "create games",
    "earn from games",
    "vertical games",
    "ForgeVyn",
  ],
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
    title: "ForgeVyn – Free Browser Games to Play, Build & Earn",
    description:
      "Play free 9:16 browser games, discover indie creators, build HTML5 games with AI, and earn from your games on ForgeVyn.",
    url: "https://forgevyn.com",
    images: [
      {
        url: "/brand/forgevyn-social.png",
        width: 1200,
        height: 630,
        alt: "ForgeVyn — Your next gaming home.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "ForgeVyn – Free Browser Games to Play, Build & Earn",
    description:
      "Play free 9:16 browser games, build HTML5 games with AI, and earn from your games.",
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
        <SwGuard />
        <AuthProvider>
          <ConfirmProvider>
          <ToastProvider>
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

            <main
              id="main-content"
              className="flex min-w-0 flex-1 flex-col pb-16 sm:pb-0"
            >
              <OfflineBanner />
              {children}
            </main>
          </div>
          </ToastProvider>
          </ConfirmProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
