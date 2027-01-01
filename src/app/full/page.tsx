import type { Metadata } from "next";

import { getResumeData } from "@/lib/data";
import { DetailedView } from "@/components/detailed-view";
import { ViewRouteShell } from "@/components/view-route-shell";

export const metadata: Metadata = {
  title: "Full Portfolio",
  description:
    "The complete portfolio of Asharib Ali — experience, projects, achievements, education, and skills in one detailed page.",
  alternates: {
    canonical: "/full",
  },
};

/**
 * The classic detailed view. It used to live at "/", which is now the
 * index of the portfolio experiences; Quick (/quick) and API (/api)
 * are its sibling views.
 */
export default async function FullPage() {
  const data = await getResumeData();

  return (
    <ViewRouteShell wrapChatbot={false}>
      <DetailedView data={data} />
    </ViewRouteShell>
  );
}
