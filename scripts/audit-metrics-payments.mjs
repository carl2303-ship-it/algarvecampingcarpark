/**
 * Full payments-vs-metrics audit against production Supabase.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/audit-metrics-payments.mjs
 *   ... node scripts/audit-metrics-payments.mjs --repair
 */
import { createClient } from "@supabase/supabase-js";
import {
  auditMetricsCompleteness,
  repairMismatchedDailyReports,
} from "../src/lib/admin-metrics.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const repair = process.argv.includes("--repair");
const supabase = createClient(url, key, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const audit = await auditMetricsCompleteness(supabase);

const euro = (cents) => `${(cents / 100).toFixed(2)} EUR`;

console.log("=== AUDIT MÉTRIQUES ===");
console.log(`Gerado: ${audit.generated_at}`);
console.log(audit.audit_verdict);
console.log(`Pagamentos totais: ${audit.payments_total_rows}`);
console.log(
  `Succeeded (métricas live OK): ${audit.succeeded_count} / ${euro(audit.succeeded_total_cents)}`
);
console.log(
  `Excluídos (status ≠ succeeded): ${audit.excluded_from_live_metrics.length} / ${euro(audit.excluded_total_cents)}`
);
console.log(
  `Dias com PDF desalinhado (archive): ${audit.daily_report_mismatches.length}`
);
console.log(
  `Δ archive (live − PDF): ${euro(audit.archive_delta_total_cents)} | |Δ| ${euro(audit.archive_delta_abs_total_cents)}`
);

if (audit.excluded_from_live_metrics.length > 0) {
  console.log("\n--- Excluídos das métricas live (intencional) ---");
  for (const row of audit.excluded_from_live_metrics) {
    console.log(
      `${row.lisbon_day} | ${euro(row.amount_cents)} | ${row.status} | ${row.payment_method ?? "—"} | ${row.vehicle_plate ?? "—"} | ${row.guest_name}`
    );
  }
}

if (audit.daily_report_mismatches.length > 0) {
  console.log("\n--- Dias PDF ≠ pagamentos succeeded ---");
  for (const day of audit.daily_report_mismatches) {
    console.log(
      `${day.report_date} | ${day.issue} | live ${day.live_count}/${euro(day.live_total_cents)} | stored ${day.stored_count ?? "∅"}/${day.stored_total_cents == null ? "∅" : euro(day.stored_total_cents)} | Δ ${euro(day.delta_total_cents)}`
    );
    for (const payment of day.payments) {
      console.log(
        `  - ${euro(payment.amount_cents)} | ${payment.payment_method ?? "—"} | ${payment.vehicle_plate ?? "—"} | ${payment.guest_name} | ${payment.created_at}`
      );
    }
  }
} else {
  console.log("\nNenhum desalinhamento nos PDFs diários.");
}

if (repair && audit.daily_report_mismatches.length > 0) {
  console.log("\n=== REPAIR (force regenerate) ===");
  const repaired = await repairMismatchedDailyReports(
    supabase,
    audit.daily_report_mismatches
  );
  for (const row of repaired) {
    console.log(
      `OK ${row.report_date}: ${row.transaction_count} tx / ${euro(row.total_cents)}`
    );
  }
  const after = await auditMetricsCompleteness(supabase);
  console.log(
    `\nApós repair: mismatches=${after.daily_report_mismatches.length}, missing_pdf=${after.missing_from_daily_pdf.length}`
  );
}
