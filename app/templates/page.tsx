import type { Metadata } from "next";
import { StarterGallery } from "@/components/starter-gallery";

export const metadata: Metadata = {
  title: "9:16 starter templates",
  description:
    "Four playable, self-contained 9:16 Canvas starters for ForgeVyn games, with the ForgeVynMini engine inlined.",
};

export default function TemplatesPage() {
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6">
      <h1 className="sr-only">Free 9:16 Browser Game Templates</h1>
      <StarterGallery />
    </main>
  );
}
