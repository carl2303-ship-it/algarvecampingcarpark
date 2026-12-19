import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isNightInSeason,
  isStayWithinOnlineBookableWindow,
  type OnlineBookableSeason,
} from "./online-booking-season";
import type { ParkSettings } from "./constants";
import { DEFAULT_PARK_SETTINGS } from "./constants";

const wrapSeason: OnlineBookableSeason = {
  mode: "annual",
  fromMd: "12-01",
  untilMd: "01-31",
  fromYmd: "2025-12-01",
  untilYmd: "2026-01-31",
};
const winterThroughMarch: OnlineBookableSeason = {
  mode: "annual",
  fromMd: "12-01",
  untilMd: "03-31",
  fromYmd: "2025-12-01",
  untilYmd: "2026-03-31",
};
const summerSeason: OnlineBookableSeason = {
  mode: "annual",
  fromMd: "04-01",
  untilMd: "09-19",
  fromYmd: "2026-04-01",
  untilYmd: "2026-09-19",
};

function settingsWithSeason(fromIso: string, untilIso: string): ParkSettings {
  return {
    ...DEFAULT_PARK_SETTINGS,
    online_booking_enabled: true,
    online_booking_starts_at: fromIso,
    online_booking_ends_at: untilIso,
  };
}

describe("isNightInSeason year wrap", () => {
  it("includes December and January for 12-01 → 01-31", () => {
    assert.equal(isNightInSeason("2026-12-01", wrapSeason), true);
    assert.equal(isNightInSeason("2026-12-15", wrapSeason), true);
    assert.equal(isNightInSeason("2026-12-31", wrapSeason), true);
    assert.equal(isNightInSeason("2027-01-01", wrapSeason), true);
    assert.equal(isNightInSeason("2027-01-31", wrapSeason), true);
  });

  it("excludes spring/summer nights for a winter wrap season", () => {
    assert.equal(isNightInSeason("2026-02-01", wrapSeason), false);
    assert.equal(isNightInSeason("2026-04-10", wrapSeason), false);
    assert.equal(isNightInSeason("2026-07-10", wrapSeason), false);
    assert.equal(isNightInSeason("2026-11-30", wrapSeason), false);
  });

  it("includes December through March for 12-01 → 03-31", () => {
    assert.equal(isNightInSeason("2026-12-19", winterThroughMarch), true);
    assert.equal(isNightInSeason("2026-12-31", winterThroughMarch), true);
    assert.equal(isNightInSeason("2027-01-15", winterThroughMarch), true);
    assert.equal(isNightInSeason("2027-03-31", winterThroughMarch), true);
    assert.equal(isNightInSeason("2027-04-01", winterThroughMarch), false);
    assert.equal(isNightInSeason("2026-11-30", winterThroughMarch), false);
  });

  it("keeps same-year summer windows working", () => {
    assert.equal(isNightInSeason("2026-04-01", summerSeason), true);
    assert.equal(isNightInSeason("2026-07-15", summerSeason), true);
    assert.equal(isNightInSeason("2026-09-19", summerSeason), true);
    assert.equal(isNightInSeason("2026-03-31", summerSeason), false);
    assert.equal(isNightInSeason("2026-09-20", summerSeason), false);
    assert.equal(isNightInSeason("2026-12-15", summerSeason), false);
  });
});

describe("isStayWithinOnlineBookableWindow wrap season", () => {
  const winter = settingsWithSeason("2025-12-01T12:00:00.000Z", "2026-01-31T12:00:00.000Z");

  it("allows a December stay and a January stay", () => {
    assert.equal(isStayWithinOnlineBookableWindow(winter, "2026-12-16", "2026-12-18"), true);
    assert.equal(isStayWithinOnlineBookableWindow(winter, "2027-01-10", "2027-01-12"), true);
  });

  it("allows a stay that crosses New Year within the window", () => {
    assert.equal(isStayWithinOnlineBookableWindow(winter, "2026-12-30", "2027-01-03"), true);
  });

  it("rejects stays outside the winter window", () => {
    assert.equal(isStayWithinOnlineBookableWindow(winter, "2026-04-10", "2026-04-12"), false);
    assert.equal(isStayWithinOnlineBookableWindow(winter, "2026-07-10", "2026-07-12"), false);
  });

  it("allows December stays for the live 01/12 → 31/03 season", () => {
    const liveWinter = settingsWithSeason(
      "2025-12-01T12:00:00.000Z",
      "2026-03-31T12:00:00.000Z"
    );
    assert.equal(isStayWithinOnlineBookableWindow(liveWinter, "2026-12-20", "2026-12-22"), true);
    assert.equal(isStayWithinOnlineBookableWindow(liveWinter, "2027-03-30", "2027-04-01"), true);
    assert.equal(isStayWithinOnlineBookableWindow(liveWinter, "2026-04-10", "2026-04-12"), false);
  });

  it("treats 01/12/2025 → 31/12/2029 as an exact range, so January stays open", () => {
    const multiYear = settingsWithSeason(
      "2025-12-01T12:00:00.000Z",
      "2029-12-31T12:00:00.000Z"
    );
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2026-12-20", "2026-12-22"), true);
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2027-01-10", "2027-01-12"), true);
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2027-04-10", "2027-04-12"), true);
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2029-12-30", "2030-01-01"), true);
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2030-01-02", "2030-01-04"), false);
    assert.equal(isStayWithinOnlineBookableWindow(multiYear, "2025-11-28", "2025-11-30"), false);
  });
});
