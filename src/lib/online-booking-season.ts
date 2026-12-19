import type { ParkSettings } from "@/lib/constants";

/** Calendar day (yyyy-MM-dd) in Europe/Lisbon for an ISO timestamp. */
export function lisbonDateFromIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function monthDay(ymd: string): string {
  return ymd.slice(5, 10);
}

function yearOf(ymd: string): number {
  return Number(ymd.slice(0, 4));
}

export function addCalendarDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export type OnlineBookableSeason = {
  /**
   * annual: day/month repeats every year (ex. 01/04→19/09 or 01/12→31/03).
   * absolute: exact calendar dates, used when the admin end year is more than
   * one year after the start (ex. 01/12/2025 → 31/12/2029).
   */
  mode: "open" | "annual" | "absolute";
  /** First bookable night / check-in, as MM-DD (annual mode) */
  fromMd: string | null;
  /** Last bookable night, as MM-DD (annual mode). Check-out may be the next day. */
  untilMd: string | null;
  fromYmd: string | null;
  untilYmd: string | null;
};

/**
 * Season from admin dates.
 * - Same year, or next year with a wrap (01/12/2025 → 31/03/2026): repeats every year.
 * - End year more than one year after start (01/12/2025 → 31/12/2029): exact range.
 *   Ignoring the year in that case turned 31/12/2029 into "December only" and blocked January.
 */
export function getOnlineBookableSeason(settings: ParkSettings): OnlineBookableSeason {
  const fromYmd = lisbonDateFromIso(settings.online_booking_starts_at);
  const untilYmd = lisbonDateFromIso(settings.online_booking_ends_at);
  const fromMd = fromYmd ? monthDay(fromYmd) : null;
  const untilMd = untilYmd ? monthDay(untilYmd) : null;

  if (!fromYmd && !untilYmd) {
    return { mode: "open", fromMd, untilMd, fromYmd, untilYmd };
  }

  if (fromYmd && untilYmd && yearOf(untilYmd) > yearOf(fromYmd) + 1) {
    return { mode: "absolute", fromMd, untilMd, fromYmd, untilYmd };
  }

  return { mode: "annual", fromMd, untilMd, fromYmd, untilYmd };
}

/** @deprecated Use getOnlineBookableSeason — kept for display helpers */
export function getOnlineBookableDateRange(settings: ParkSettings): {
  from: string | null;
  until: string | null;
} {
  const season = getOnlineBookableSeason(settings);
  return { from: season.fromMd, until: season.untilMd };
}

/**
 * Annual MM-DD window. Supports seasons that wrap the year
 * (e.g. 12-01 → 01-31).
 */
export function isNightInSeason(ymd: string, season: OnlineBookableSeason): boolean {
  const md = monthDay(ymd);
  const { fromMd, untilMd } = season;

  if (!fromMd && !untilMd) return true;
  if (fromMd && !untilMd) return md >= fromMd;
  if (!fromMd && untilMd) return md <= untilMd;

  if (fromMd! <= untilMd!) {
    return md >= fromMd! && md <= untilMd!;
  }

  return md >= fromMd! || md <= untilMd!;
}

export function isNightBookable(ymd: string, season: OnlineBookableSeason): boolean {
  if (season.mode === "open") return true;
  if (season.mode === "absolute") {
    if (season.fromYmd && ymd < season.fromYmd) return false;
    if (season.untilYmd && ymd > season.untilYmd) return false;
    return true;
  }
  return isNightInSeason(ymd, season);
}

export function isSeasonConfigured(season: OnlineBookableSeason): boolean {
  return season.mode !== "open";
}

/** Labels for the public calendar hint. */
export function formatOnlineBookablePeriod(season: OnlineBookableSeason): {
  from: string;
  until: string;
  repeatsAnnually: boolean;
} {
  if (season.mode === "absolute") {
    return {
      from: formatSeasonDatePt(season.fromYmd),
      until: formatSeasonDatePt(season.untilYmd),
      repeatsAnnually: false,
    };
  }
  return {
    from: formatSeasonDayPt(season.fromMd),
    until: formatSeasonDayPt(season.untilMd),
    repeatsAnnually: true,
  };
}

/** Check-in day selectable on the public calendar. */
export function isOnlineBookableCheckInDay(
  settings: ParkSettings,
  ymd: string
): boolean {
  return isNightBookable(ymd, getOnlineBookableSeason(settings));
}

/**
 * Check-out day selectable: previous calendar day must be a bookable night
 * (so last night 19/09 → check-out 20/09 is allowed).
 */
export function isOnlineBookableCheckOutDay(
  settings: ParkSettings,
  ymd: string
): boolean {
  const season = getOnlineBookableSeason(settings);
  if (season.mode === "open") return true;
  return isNightBookable(addCalendarDays(ymd, -1), season);
}

/**
 * Every night of the stay (check_in .. check_out exclusive) must fall in the season.
 */
export function isStayWithinOnlineBookableWindow(
  settings: ParkSettings,
  checkIn: string,
  checkOut: string
): boolean {
  const season = getOnlineBookableSeason(settings);
  if (season.mode === "open") return true;
  if (checkOut <= checkIn) return false;

  let night = checkIn;
  while (night < checkOut) {
    if (!isNightBookable(night, season)) return false;
    night = addCalendarDays(night, 1);
  }
  return true;
}

export function formatSeasonDayPt(md: string | null): string {
  if (!md || !/^\d{2}-\d{2}$/.test(md)) return "…";
  const [mm, dd] = md.split("-");
  return `${dd}/${mm}`;
}

export function formatSeasonDatePt(ymd: string | null): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "…";
  const [yy, mm, dd] = ymd.split("-");
  return `${dd}/${mm}/${yy}`;
}

export function isOnlineBookingOpen(settings: ParkSettings): boolean {
  // Period starts/ends only block stay dates on the calendar — they do not close the portal.
  return settings.online_booking_enabled;
}
