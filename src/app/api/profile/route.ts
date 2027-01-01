import { NextResponse } from "next/server";
import { getResumeData } from "@/lib/data";

// The data only changes with a deploy, so render this once at build time and
// serve it as a static file (the Edge Runtime is deprecated since Next 16.4).
export const dynamic = "force-static";

/**
 * API Route to fetch resume data
 * This endpoint provides the resume data in JSON format
 */
export async function GET() {
  const data = await getResumeData();
  return NextResponse.json(data);
}
