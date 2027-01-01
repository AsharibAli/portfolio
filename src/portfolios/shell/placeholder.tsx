"use client";

import { getCategory, getPortfolio } from "@/portfolios/registry";
import { pad, useProfile } from "@/portfolios/kit";

/** Temporary stand-in rendered by a portfolio that has not been built yet. */
export function PortfolioPlaceholder({ id }: { id: number }) {
  const entry = getPortfolio(id);
  const category = getCategory(entry.category);
  const profile = useProfile();

  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "2rem",
        background: entry.palette.bg,
        color: entry.palette.fg,
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      }}
    >
      <div style={{ maxWidth: "40rem" }}>
        <p style={{ fontSize: 12, letterSpacing: "0.14em", textTransform: "uppercase", opacity: 0.7 }}>
          {category.label} · No. {pad(id)}
        </p>
        <h1 style={{ fontSize: "clamp(2.4rem, 8vw, 5rem)", lineHeight: 1, margin: "0.4em 0", color: entry.palette.accent }}>
          {entry.title}
        </h1>
        <p style={{ fontSize: "1.15rem", lineHeight: 1.5 }}>{entry.tagline}</p>
        <p style={{ marginTop: "2rem", opacity: 0.75 }}>
          {profile.name} — {profile.about}
        </p>
      </div>
    </main>
  );
}
