import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDailyReportMismatches,
  lisbonDayFromIso,
  type MetricsAuditPayment,
} from "@/lib/admin-metrics";

function payment(
  partial: Partial<MetricsAuditPayment> & Pick<MetricsAuditPayment, "id" | "amount_cents" | "lisbon_day">
): MetricsAuditPayment {
  return {
    status: "succeeded",
    payment_method: "transfer",
    created_at: `${partial.lisbon_day}T12:00:00.000Z`,
    vehicle_plate: "AA-00-AA",
    guest_name: "Test",
    ...partial,
  };
}

describe("metrics completeness audit", () => {
  it("maps ISO timestamps to Lisbon calendar days", () => {
    // Winter: Lisbon = UTC
    assert.equal(lisbonDayFromIso("2026-11-22T10:29:00.000Z"), "2026-11-22");
  });

  it("flags days with succeeded payments but no archived PDF", () => {
    const mismatches = buildDailyReportMismatches({
      succeeded: [
        payment({ id: "1", amount_cents: 5000, lisbon_day: "2026-11-22" }),
        payment({ id: "2", amount_cents: 3000, lisbon_day: "2026-11-22" }),
      ],
      reports: [],
    });
    assert.equal(mismatches.length, 1);
    assert.equal(mismatches[0].issue, "no_report");
    assert.equal(mismatches[0].live_total_cents, 8000);
    assert.equal(mismatches[0].delta_total_cents, 8000);
    assert.equal(mismatches[0].payments.length, 2);
  });

  it("flags stale PDF when count or total diverges and reports live−PDF delta", () => {
    const succeeded = [
      payment({ id: "a", amount_cents: 1000, lisbon_day: "2026-12-01" }),
      payment({ id: "b", amount_cents: 2000, lisbon_day: "2026-12-01" }),
      payment({ id: "c", amount_cents: 3000, lisbon_day: "2026-12-01" }),
    ];
    const countMismatch = buildDailyReportMismatches({
      succeeded,
      reports: [{ report_date: "2026-12-01", transaction_count: 2, total_cents: 3000 }],
    });
    assert.equal(countMismatch[0].issue, "count_mismatch");
    assert.equal(countMismatch[0].delta_count, 1);
    assert.equal(countMismatch[0].delta_total_cents, 3000);

    const totalMismatch = buildDailyReportMismatches({
      succeeded,
      reports: [{ report_date: "2026-12-01", transaction_count: 3, total_cents: 5000 }],
    });
    assert.equal(totalMismatch[0].issue, "total_mismatch");
    assert.equal(totalMismatch[0].delta_total_cents, 1000);
  });

  it("can report negative delta when old rolling PDF over-counted the day", () => {
    const mismatches = buildDailyReportMismatches({
      succeeded: [payment({ id: "x", amount_cents: 1000, lisbon_day: "2026-09-14" })],
      reports: [{ report_date: "2026-09-14", transaction_count: 7, total_cents: 12100 }],
    });
    assert.equal(mismatches[0].delta_count, -6);
    assert.equal(mismatches[0].delta_total_cents, -11100);
  });

  it("returns no mismatches when PDF matches live succeeded totals", () => {
    const mismatches = buildDailyReportMismatches({
      succeeded: [payment({ id: "ok", amount_cents: 5000, lisbon_day: "2026-12-02" })],
      reports: [{ report_date: "2026-12-02", transaction_count: 1, total_cents: 5000 }],
    });
    assert.equal(mismatches.length, 0);
  });
});
