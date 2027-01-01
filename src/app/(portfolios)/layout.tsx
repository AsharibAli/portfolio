import type { ReactNode } from "react";

import { getResumeData } from "@/lib/data";
import { referenceDate } from "@/lib/launch";
import { ProfileProvider } from "@/portfolios/kit/context";
import { PortfolioChrome } from "@/portfolios/shell/chrome";

/**
 * The reference date every portfolio derives durations, "Present" and age
 * from. Fixed when the server module loads (i.e. at build time for these
 * static pages) and handed to the client, so both render identical output.
 */
const REFERENCE_DATE = referenceDate();

/**
 * Shared shell for /1 … /N. The layout persists while visitors hop between
 * portfolios, so the profile is built once and the navigator never remounts.
 */
export default async function PortfoliosLayout({ children }: { children: ReactNode }) {
  const data = await getResumeData();

  return (
    <ProfileProvider data={data} now={REFERENCE_DATE}>
      {children}
      <PortfolioChrome />
    </ProfileProvider>
  );
}
