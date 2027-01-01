import resumeDataJSON from "@/data/resume-data.json";

import { validateResumeData, type ResumeData } from "./resume-schema";

export type { ResumeData } from "./resume-schema";

/**
 * The résumé, validated against `src/lib/resume-schema.ts` once per server
 * process. A bad edit to the JSON throws here with a list of what to fix, so
 * `next build` fails instead of publishing broken pages.
 */
export const resumeData: ResumeData = validateResumeData(resumeDataJSON);

/**
 * Server-side access to the résumé. Async so the source can move to an API or
 * CMS later without touching the pages that call it.
 */
export async function getResumeData(): Promise<ResumeData> {
  return resumeData;
}
