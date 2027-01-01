"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { PORTFOLIO_COUNT } from "@/portfolios/registry";

/** Keeps a single failing experience from taking the visitor down with it. */
export default function PortfolioError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const id = Number(usePathname()?.split("/")[1]) || 1;
  const next = id >= PORTFOLIO_COUNT ? 1 : id + 1;

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "2rem",
        background: "#141312",
        color: "#f2efe9",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
        textAlign: "center",
      }}
    >
      <div style={{ maxWidth: "36rem" }}>
        <p style={{ fontSize: 12, letterSpacing: "0.12em", textTransform: "uppercase", opacity: 0.7 }}>
          Portfolio {id} hit a snag
        </p>
        <h1 style={{ fontSize: "clamp(1.8rem, 5vw, 2.6rem)", margin: "0.5rem 0 1rem", lineHeight: 1.1 }}>
          This experience couldn&apos;t start on your device.
        </h1>
        <p style={{ opacity: 0.8, lineHeight: 1.6 }}>
          Try it again, jump to the next one, or read the same profile in the classic view.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "center", marginTop: 24 }}>
          <button
            type="button"
            onClick={reset}
            style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: 0, background: "#f2efe9", color: "#141312", fontWeight: 600, cursor: "pointer" }}
          >
            Try again
          </button>
          {PORTFOLIO_COUNT > 1 ? (
            <Link href={`/${next}`} style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "1px solid rgb(255 255 255 / 0.3)", display: "inline-flex", alignItems: "center", color: "inherit", textDecoration: "none" }}>
              Next portfolio →
            </Link>
          ) : (
            <Link href="/" style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "1px solid rgb(255 255 255 / 0.3)", display: "inline-flex", alignItems: "center", color: "inherit", textDecoration: "none" }}>
              Back to index →
            </Link>
          )}
          <Link href="/full" style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "1px solid rgb(255 255 255 / 0.3)", display: "inline-flex", alignItems: "center", color: "inherit", textDecoration: "none" }}>
            Classic view
          </Link>
        </div>
      </div>
    </main>
  );
}
