import { ImageResponse } from "next/og";
import { getPublicGame } from "@/lib/games/public";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "ForgeVyn game";

export default async function Image({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const game = await getPublicGame(id);
  const title = game?.title ?? "Play on ForgeVyn";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          color: "white",
          background:
            "radial-gradient(circle at 85% 15%, rgba(34,197,94,0.35), transparent 45%), radial-gradient(circle at 10% 90%, rgba(14,165,233,0.25), transparent 40%), #060913",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 16,
              background: "rgba(34,197,94,0.18)",
              border: "2px solid rgba(34,197,94,0.55)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 30,
              fontWeight: 700,
              color: "#22c55e",
            }}
          >
            F
          </div>
          <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: -1 }}>
            Forge<span style={{ color: "#22c55e" }}>Vyn</span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div
            style={{
              fontSize: 76,
              fontWeight: 800,
              lineHeight: 1.05,
              letterSpacing: -2,
              maxWidth: 950,
            }}
          >
            {title}
          </div>
          <div style={{ fontSize: 30, color: "#94a3b8" }}>
            Your next gaming home. · forgevyn.com
          </div>
        </div>
      </div>
    ),
    size,
  );
}
