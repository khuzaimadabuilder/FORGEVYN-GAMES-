import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ForgeVyn — Your next gaming home.",
    short_name: "ForgeVyn",
    description:
      "Discover community-made browser games, build your own in Studio, and earn from every play.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#060913",
    theme_color: "#22c55e",
    orientation: "any",
    categories: ["games", "entertainment", "developer"],
    icons: [
      {
        src: "/brand/forgevyn-icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/forgevyn-icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/maskable-icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/brand/maskable-icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/brand/forgevyn-mark.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
    shortcuts: [
      {
        name: "Feed",
        short_name: "Feed",
        url: "/",
        icons: [
          {
            src: "/brand/forgevyn-icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
        ],
      },
      {
        name: "Studio",
        short_name: "Studio",
        url: "/studio",
        icons: [
          {
            src: "/brand/forgevyn-icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
        ],
      },
    ],
  };
}
