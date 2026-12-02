import { NextResponse } from "next/server";
import {
  auditMetricsCompleteness,
  repairMismatchedDailyReports,
} from "@/lib/admin-metrics";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminUser } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// Full-history audit can paginate many payments + regenerate PDFs.
// Repair can regenerate many historical Lisbon days in one request.
export const maxDuration = 300;

export async function GET() {
  const user = await getAdminUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const supabase = createAdminClient();
    const audit = await auditMetricsCompleteness(supabase);
    return NextResponse.json(audit);
  } catch (error) {
    console.error("Admin metrics audit error:", error);
    const message = error instanceof Error ? error.message : "Erreur audit métriques";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getAdminUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as { repair?: boolean };
    const supabase = createAdminClient();
    const audit = await auditMetricsCompleteness(supabase);

    if (!body.repair) {
      return NextResponse.json(audit);
    }

    const repaired = await repairMismatchedDailyReports(
      supabase,
      audit.daily_report_mismatches
    );
    const after = await auditMetricsCompleteness(supabase);

    return NextResponse.json({
      before: audit,
      repaired,
      after,
    });
  } catch (error) {
    console.error("Admin metrics audit repair error:", error);
    const message = error instanceof Error ? error.message : "Erreur réparation audit";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
