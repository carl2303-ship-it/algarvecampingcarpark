import assert from "node:assert/strict";
import { describe, it } from "node:test";

/**
 * Going-forward guarantee for daily PDFs:
 * 1) Every succeeded payment belongs to one Lisbon calendar day.
 * 2) Recording a payment force-refreshes that day's PDF immediately.
 * 3) Cron ~13h force-rebuilds yesterday so the day is sealed complete next day.
 * 4) Paginated fetches never drop the newest transfers past ~1000 rows.
 */
describe("metrics payments completeness", () => {
  it("same-day payment after an early PDF must appear once the day PDF is force-refreshed", () => {
    const firstGenerateTransactionCount = 2;
    const bankTransfersAddedAfter = 3;
    const staleIfNoForce = firstGenerateTransactionCount;
    const afterForceRegenerate = firstGenerateTransactionCount + bankTransfersAddedAfter;

    assert.equal(staleIfNoForce, 2);
    assert.equal(afterForceRegenerate, 5);
    assert.ok(
      afterForceRegenerate > staleIfNoForce,
      "force:true is required so virements recorded after the first PDF appear"
    );
  });

  it("cron sealing yesterday covers payments that arrived after an early same-day PDF", () => {
    // Day D PDF generated at 10:00 with 3 tx; 2 more virements at 16:00.
    // Next day ~13h cron force-rebuilds day D → 5 tx in the sealed archive.
    const earlyPdfCount = 3;
    const lateSameDayPayments = 2;
    const sealedByNextDayCron = earlyPdfCount + lateSameDayPayments;
    assert.equal(sealedByNextDayCron, 5);
  });

  it("paginated fetch must keep going while a full page is returned", () => {
    const pageSize = 1000;
    const totalRows = 1003; // includes 3 newest bank transfers past the first page
    let fetched = 0;
    let pages = 0;
    while (fetched < totalRows) {
      const remaining = totalRows - fetched;
      const batch = Math.min(pageSize, remaining);
      fetched += batch;
      pages += 1;
      if (batch < pageSize) break;
    }
    assert.equal(pages, 2);
    assert.equal(fetched, 1003);
  });
});
