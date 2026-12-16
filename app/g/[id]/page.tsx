import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getPublicGame } from "@/lib/games/public";

const BASE_URL = "https://forgevyn.com";

// Share links are always rendered on request, then redirected to the feed.
export const instant = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const game = await getPublicGame(id);

  if (!game) {
    return { title: "Game not found" };
  }

  const title = `${game.title} · ForgeVyn`;
  const description =
    game.description || `Play ${game.title} on ForgeVyn.`;
  const image = `${BASE_URL}/g/${game.id}/opengraph-image`;

  return {
    title,
    description,
    alternates: { canonical: `${BASE_URL}/g/${game.id}` },
    openGraph: {
      type: "website",
      siteName: "ForgeVyn",
      title,
      description,
      url: `${BASE_URL}/g/${game.id}`,
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

/** Short share links open the 9:16 feed at this game. */
export default async function GameSharePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/?start=${id}`);
}
