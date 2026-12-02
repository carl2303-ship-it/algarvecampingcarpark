import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { paymentMethodLabel } from "@/lib/admin-payment-methods";

export type MetricsPeriod = {
  start: string;
  end: string;
};

export type PeriodSnapshot = {
  reservationsCount: number;
  paymentsTotalCents: number;
  paymentsCount: number;
  byMethod: Array<{ method: string; label: string; totalCents: number; count: number }>;
  byClient: Array<{
    vehiclePlate: string;
    guestName: string;
    totalCents: number;
    paymentsCount: number;
    reservationsCount: number;
  }>;
};

export type MetricsComparison = {
  current: PeriodSnapshot;
  previous: PeriodSnapshot;
  previousPeriod: MetricsPeriod;
  deltas: {
    reservationsCount: number;
    reservationsPct: number | null;
    paymentsTotalCents: number;
    paymentsTotalPct: number | null;
    paymentsCount: number;
    paymentsCountPct: number | null;
  };
};

export type DailyReportRow = {
  id: string;
  report_date: string;
  period_start: string;
  period_end: string;
  transaction_count: number;
  total_cents: number;
  created_at: string;
};

export type PaymentTransactionRow = {
  id: string;
  amount_cents: number;
  payment_method: string | null;
  created_at: string;
  vehicle_plate: string | null;
  guest_name: string;
  country: string | null;
};

function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return date.toISOString().slice(0, 10);
}

function daysBetweenInclusive(start: string, end: string): number {
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  const a = Date.UTC(ys, ms - 1, ds);
  const b = Date.UTC(ye, me - 1, de);
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

export function previousEquivalentPeriod(period: MetricsPeriod): MetricsPeriod {
  const length = daysBetweenInclusive(period.start, period.end);
  const prevEnd = addDays(period.start, -1);
  const prevStart = addDays(prevEnd, -(length - 1));
  return { start: prevStart, end: prevEnd };
}

function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

function lisbonOffsetForDay(day: string): string {
  const probe = new Date(`${day}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Lisbon",
    timeZoneName: "shortOffset",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(probe);
  const tz = parts.find((part) => part.type === "timeZoneName")?.value ?? "GMT+0";
  const match = tz.match(/GMT([+-]\d{1,2})(?::?(\d{2}))?/);
  if (!match) return "+00:00";
  const hours = Number(match[1]);
  const mins = match[2] ? Number(match[2]) : 0;
  const negative = String(match[1]).startsWith("-");
  const sign = negative ? "-" : "+";
  return `${sign}${String(Math.abs(hours)).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function periodBounds(period: MetricsPeriod): { startIso: string; endIsoExclusive: string } {
  const startIso = new Date(
    `${period.start}T00:00:00${lisbonOffsetForDay(period.start)}`
  ).toISOString();
  const endExclusiveDay = addDays(period.end, 1);
  const endIsoExclusive = new Date(
    `${endExclusiveDay}T00:00:00${lisbonOffsetForDay(endExclusiveDay)}`
  ).toISOString();
  return { startIso, endIsoExclusive };
}

type PaymentRow = {
  id: string;
  amount_cents: number;
  payment_method: string | null;
  created_at: string;
  reservation_id: string;
};

type ReservationLite = {
  id: string;
  guest_name: string;
  vehicle_plate: string | null;
  guest_id: string | null;
  created_at: string;
};

async function loadCountryByGuestId(
  supabase: SupabaseClient,
  guestIds: string[]
): Promise<Map<string, string | null>> {
  const unique = [...new Set(guestIds.filter(Boolean))];
  const map = new Map<string, string | null>();
  if (unique.length === 0) return map;

  for (let i = 0; i < unique.length; i += IN_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + IN_CHUNK_SIZE);
    const { data } = await supabase.from("guests").select("id, country").in("id", chunk);
    for (const guest of data ?? []) {
      map.set(guest.id, guest.country);
    }
  }
  return map;
}

const PAYMENTS_PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 100;

/** PostgREST caps a single response (~1000 rows). Paginate so today's transfers are never dropped. */
async function fetchAllSucceededPayments(
  supabase: SupabaseClient,
  startIso: string,
  endIsoExclusive: string
): Promise<PaymentRow[]> {
  const all: PaymentRow[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("payments")
      .select("id, amount_cents, payment_method, created_at, reservation_id")
      .eq("status", "succeeded")
      .gte("created_at", startIso)
      .lt("created_at", endIsoExclusive)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAYMENTS_PAGE_SIZE - 1);

    if (error) throw error;
    const batch = (data ?? []) as PaymentRow[];
    all.push(...batch);
    if (batch.length < PAYMENTS_PAGE_SIZE) break;
    from += PAYMENTS_PAGE_SIZE;
  }
  return all;
}

async function loadReservationsByIds(
  supabase: SupabaseClient,
  reservationIds: string[]
): Promise<Map<string, ReservationLite>> {
  const reservationsById = new Map<string, ReservationLite>();
  for (let i = 0; i < reservationIds.length; i += IN_CHUNK_SIZE) {
    const chunk = reservationIds.slice(i, i + IN_CHUNK_SIZE);
    const { data: reservations, error: reservationError } = await supabase
      .from("reservations")
      .select("id, guest_name, vehicle_plate, guest_id, created_at")
      .in("id", chunk);
    if (reservationError) throw reservationError;
    for (const reservation of (reservations ?? []) as ReservationLite[]) {
      reservationsById.set(reservation.id, reservation);
    }
  }
  return reservationsById;
}

async function loadPaymentsWindow(
  supabase: SupabaseClient,
  startIso: string,
  endIsoExclusive: string
): Promise<{
  payments: PaymentRow[];
  reservationsById: Map<string, ReservationLite>;
  countryByGuestId: Map<string, string | null>;
}> {
  const payments = await fetchAllSucceededPayments(supabase, startIso, endIsoExclusive);

  const reservationIds = [...new Set(payments.map((p) => p.reservation_id))];
  const reservationsById = await loadReservationsByIds(supabase, reservationIds);

  const countryByGuestId = await loadCountryByGuestId(
    supabase,
    [...reservationsById.values()].map((r) => r.guest_id ?? "")
  );

  return {
    payments,
    reservationsById,
    countryByGuestId,
  };
}

export async function buildPeriodSnapshot(
  supabase: SupabaseClient,
  period: MetricsPeriod
): Promise<PeriodSnapshot> {
  const { startIso, endIsoExclusive } = periodBounds(period);

  const [{ payments, reservationsById }, reservationsCreated] = await Promise.all([
    loadPaymentsWindow(supabase, startIso, endIsoExclusive),
    (async () => {
      const all: Array<{
        id: string;
        guest_name: string;
        vehicle_plate: string | null;
        created_at: string;
      }> = [];
      let from = 0;
      for (;;) {
        const { data, error } = await supabase
          .from("reservations")
          .select("id, guest_name, vehicle_plate, created_at")
          .gte("created_at", startIso)
          .lt("created_at", endIsoExclusive)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAYMENTS_PAGE_SIZE - 1);
        if (error) throw error;
        const batch = data ?? [];
        all.push(...batch);
        if (batch.length < PAYMENTS_PAGE_SIZE) break;
        from += PAYMENTS_PAGE_SIZE;
      }
      return all;
    })(),
  ]);

  const byMethodMap = new Map<string, { totalCents: number; count: number }>();
  const byClientMap = new Map<
    string,
    {
      vehiclePlate: string;
      guestName: string;
      totalCents: number;
      paymentsCount: number;
      reservationIds: Set<string>;
    }
  >();

  let paymentsTotalCents = 0;

  for (const payment of payments) {
    const method = payment.payment_method || "unknown";
    const methodRow = byMethodMap.get(method) ?? { totalCents: 0, count: 0 };
    methodRow.totalCents += payment.amount_cents;
    methodRow.count += 1;
    byMethodMap.set(method, methodRow);
    paymentsTotalCents += payment.amount_cents;

    const reservation = reservationsById.get(payment.reservation_id);
    const plate = reservation?.vehicle_plate || "—";
    const name = reservation?.guest_name || "—";
    const key = `${plate}::${name}`.toUpperCase();
    const client = byClientMap.get(key) ?? {
      vehiclePlate: plate,
      guestName: name,
      totalCents: 0,
      paymentsCount: 0,
      reservationIds: new Set<string>(),
    };
    client.totalCents += payment.amount_cents;
    client.paymentsCount += 1;
    if (reservation) client.reservationIds.add(reservation.id);
    byClientMap.set(key, client);
  }

  for (const reservation of reservationsCreated) {
    const plate = reservation.vehicle_plate || "—";
    const key = `${plate}::${reservation.guest_name}`.toUpperCase();
    const client = byClientMap.get(key) ?? {
      vehiclePlate: plate,
      guestName: reservation.guest_name,
      totalCents: 0,
      paymentsCount: 0,
      reservationIds: new Set<string>(),
    };
    client.reservationIds.add(reservation.id);
    byClientMap.set(key, client);
  }

  return {
    reservationsCount: reservationsCreated.length,
    paymentsTotalCents,
    paymentsCount: payments.length,
    byMethod: [...byMethodMap.entries()]
      .map(([method, row]) => ({
        method,
        label: method === "unknown" ? "—" : paymentMethodLabel(method),
        totalCents: row.totalCents,
        count: row.count,
      }))
      .sort((a, b) => b.totalCents - a.totalCents),
    byClient: [...byClientMap.values()]
      .map((row) => ({
        vehiclePlate: row.vehiclePlate,
        guestName: row.guestName,
        totalCents: row.totalCents,
        paymentsCount: row.paymentsCount,
        reservationsCount: row.reservationIds.size,
      }))
      .sort((a, b) =>
        a.vehiclePlate.localeCompare(b.vehiclePlate, "fr", {
          sensitivity: "base",
          numeric: true,
        })
      ),
  };
}

export async function getMetricsComparison(
  supabase: SupabaseClient,
  period: MetricsPeriod
): Promise<MetricsComparison> {
  const previousPeriod = previousEquivalentPeriod(period);
  const [current, previous] = await Promise.all([
    buildPeriodSnapshot(supabase, period),
    buildPeriodSnapshot(supabase, previousPeriod),
  ]);

  return {
    current,
    previous,
    previousPeriod,
    deltas: {
      reservationsCount: current.reservationsCount - previous.reservationsCount,
      reservationsPct: pctChange(current.reservationsCount, previous.reservationsCount),
      paymentsTotalCents: current.paymentsTotalCents - previous.paymentsTotalCents,
      paymentsTotalPct: pctChange(current.paymentsTotalCents, previous.paymentsTotalCents),
      paymentsCount: current.paymentsCount - previous.paymentsCount,
      paymentsCountPct: pctChange(current.paymentsCount, previous.paymentsCount),
    },
  };
}

function formatLisbonDateTime(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

/** Helvetica/WinAnsi cannot encode em-dashes, euros, or most accents — sanitize for pdf-lib. */
function sanitizePdfText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[—–−]/g, "-")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/€/g, "EUR")
    .replace(/[^\x20-\x7E]/g, "?");
}

function formatPdfMoney(cents: number): string {
  return `${(cents / 100).toFixed(2)} EUR`;
}

export async function fetchTransactionsForWindow(
  supabase: SupabaseClient,
  periodStart: Date,
  periodEnd: Date
): Promise<PaymentTransactionRow[]> {
  const { payments, reservationsById, countryByGuestId } = await loadPaymentsWindow(
    supabase,
    periodStart.toISOString(),
    periodEnd.toISOString()
  );

  return payments.map((payment) => {
    const reservation = reservationsById.get(payment.reservation_id);
    const country = reservation?.guest_id
      ? (countryByGuestId.get(reservation.guest_id) ?? null)
      : null;
    return {
      id: payment.id,
      amount_cents: payment.amount_cents,
      payment_method: payment.payment_method,
      created_at: payment.created_at,
      vehicle_plate: reservation?.vehicle_plate ?? null,
      guest_name: reservation?.guest_name ?? "—",
      country,
    };
  });
}

export async function buildDailyTransactionsPdf(params: {
  reportDate: string;
  periodStart: Date;
  periodEnd: Date;
  transactions: PaymentTransactionRow[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const margin = 40;
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = pdf.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  page.drawText(sanitizePdfText("Algarve Camping Car Park - Transactions du jour"), {
    x: margin,
    y,
    size: 14,
    font: bold,
  });
  y -= 18;
  page.drawText(sanitizePdfText(`Rapport du ${params.reportDate} (jour civil, Lisbonne)`), {
    x: margin,
    y,
    size: 10,
    font,
  });
  y -= 14;
  page.drawText(
    sanitizePdfText(
      `Periode : ${formatLisbonDateTime(params.periodStart.toISOString())} -> ${formatLisbonDateTime(params.periodEnd.toISOString())} (excl.)`
    ),
    { x: margin, y, size: 9, font }
  );
  y -= 14;
  const total = params.transactions.reduce((sum, row) => sum + row.amount_cents, 0);
  page.drawText(
    sanitizePdfText(
      `${params.transactions.length} transaction(s) - Total ${formatPdfMoney(total)}`
    ),
    { x: margin, y, size: 10, font: bold }
  );
  y -= 20;

  const cols = [
    { label: "Heure", x: margin, width: 95 },
    { label: "Immat.", x: margin + 95, width: 75 },
    { label: "Nom", x: margin + 170, width: 120 },
    { label: "Pays", x: margin + 290, width: 70 },
    { label: "Montant", x: margin + 360, width: 70 },
    { label: "Methode", x: margin + 430, width: 90 },
  ];

  ensureSpace(24);
  for (const col of cols) {
    page.drawText(sanitizePdfText(col.label), {
      x: col.x,
      y,
      size: 8,
      font: bold,
      color: rgb(0.25, 0.25, 0.25),
    });
  }
  y -= 6;
  page.drawLine({
    start: { x: margin, y },
    end: { x: pageWidth - margin, y },
    thickness: 0.8,
    color: rgb(0.7, 0.7, 0.7),
  });
  y -= 14;

  if (params.transactions.length === 0) {
    page.drawText(sanitizePdfText("Aucune transaction sur les dernieres 24 heures."), {
      x: margin,
      y,
      size: 10,
      font,
    });
  } else {
    for (const row of params.transactions) {
      ensureSpace(16);
      const values = [
        formatLisbonDateTime(row.created_at),
        row.vehicle_plate || "-",
        row.guest_name || "-",
        row.country || "-",
        formatPdfMoney(row.amount_cents),
        paymentMethodLabel(row.payment_method).replace(/—/g, "-"),
      ].map(sanitizePdfText);
      values.forEach((value, index) => {
        const col = cols[index];
        const clipped = value.length > 28 ? `${value.slice(0, 27)}...` : value;
        page.drawText(clipped, {
          x: col.x,
          y,
          size: 8,
          font,
          maxWidth: col.width - 4,
        });
      });
      y -= 14;
    }
  }

  return pdf.save();
}

function lisbonCalendarDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** Previous complete Lisbon calendar day (for the ~13h cron). */
export function previousLisbonCalendarDay(at: Date = new Date()): string {
  return addDays(lisbonCalendarDay(at), -1);
}

/**
 * After a succeeded payment: rebuild that Lisbon calendar day's PDF so the
 * archive never stays stale when reception records cash/transfer or Stripe pays.
 * Failures are logged but never block the payment itself.
 *
 * Guarantee going forward:
 * - Payment on day D → appears in day D's PDF (regenerated now if a PDF already existed).
 * - Cron ~13h force-rebuilds yesterday so day D is sealed complete the next day.
 */
export async function refreshDailyReportAfterSucceededPayment(
  supabase: SupabaseClient,
  paymentCreatedAt: string | Date = new Date()
): Promise<void> {
  const at =
    paymentCreatedAt instanceof Date ? paymentCreatedAt : new Date(paymentCreatedAt);
  const reportDate = lisbonCalendarDay(at);
  try {
    await generateAndStoreDailyPaymentReport(supabase, {
      force: true,
      reportDate,
    });
  } catch (error) {
    console.error(
      `Daily PDF refresh failed for ${reportDate} after payment:`,
      error instanceof Error ? error.message : error
    );
  }
}

export async function generateAndStoreDailyPaymentReport(
  supabase: SupabaseClient,
  options?: {
    force?: boolean;
    at?: Date;
    /** YYYY-MM-DD in Lisbon; defaults to the Lisbon calendar day of `at`. */
    reportDate?: string;
  }
): Promise<{
  report_date: string;
  transaction_count: number;
  total_cents: number;
  created: boolean;
  id: string;
}> {
  const at = options?.at ?? new Date();
  const reportDate =
    options?.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(options.reportDate)
      ? options.reportDate
      : lisbonCalendarDay(at);

  // Calendar day in Lisbon — never a rolling 24h window from cron clock time.
  // Rolling windows left gaps/overlaps when the job did not run at the same hour each day
  // (e.g. RECH883 €50 on 2026-11-22 10:29 fell between two reports).
  const { startIso, endIsoExclusive } = periodBounds({
    start: reportDate,
    end: reportDate,
  });
  const periodStart = new Date(startIso);
  const periodEnd = new Date(endIsoExclusive);

  if (!options?.force) {
    const { data: existing } = await supabase
      .from("daily_payment_reports")
      .select("id, transaction_count, total_cents, report_date")
      .eq("report_date", reportDate)
      .maybeSingle();
    if (existing) {
      return {
        id: existing.id,
        report_date: existing.report_date,
        transaction_count: existing.transaction_count,
        total_cents: existing.total_cents,
        created: false,
      };
    }
  }

  const transactions = await fetchTransactionsForWindow(supabase, periodStart, periodEnd);
  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await buildDailyTransactionsPdf({
      reportDate,
      periodStart,
      periodEnd,
      transactions,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Échec génération PDF du rapport journalier: ${detail}`);
  }
  const totalCents = transactions.reduce((sum, row) => sum + row.amount_cents, 0);
  const payload = {
    report_date: reportDate,
    period_start: periodStart.toISOString(),
    period_end: periodEnd.toISOString(),
    transaction_count: transactions.length,
    total_cents: totalCents,
    pdf_base64: Buffer.from(pdfBytes).toString("base64"),
  };

  const { data, error } = await supabase
    .from("daily_payment_reports")
    .upsert(payload, { onConflict: "report_date" })
    .select("id, report_date, transaction_count, total_cents")
    .single();

  if (error || !data) {
    if (error && /could not find the table|relation .* does not exist|schema cache/i.test(error.message)) {
      throw new Error(
        "La table daily_payment_reports n'existe pas encore. Exécutez la migration 027 dans Supabase (SQL Editor)."
      );
    }
    throw error ?? new Error("Impossible d'enregistrer le rapport PDF");
  }

  return {
    id: data.id,
    report_date: data.report_date,
    transaction_count: data.transaction_count,
    total_cents: data.total_cents,
    created: true,
  };
}

export async function listDailyPaymentReports(
  supabase: SupabaseClient,
  limit = 30
): Promise<DailyReportRow[]> {
  const { data, error } = await supabase
    .from("daily_payment_reports")
    .select("id, report_date, period_start, period_end, transaction_count, total_cents, created_at")
    .order("report_date", { ascending: false })
    .limit(limit);

  if (error) {
    if (/could not find the table|relation .* does not exist|schema cache/i.test(error.message)) {
      throw new Error(
        "La table daily_payment_reports n'existe pas encore. Exécutez la migration 027 dans Supabase (SQL Editor)."
      );
    }
    throw error;
  }
  return (data ?? []) as DailyReportRow[];
}

export function defaultMetricsPeriod(): MetricsPeriod {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return { start: addDays(today, -29), end: today };
}

export type MetricsAuditPayment = {
  id: string;
  amount_cents: number;
  status: string;
  payment_method: string | null;
  created_at: string;
  lisbon_day: string;
  vehicle_plate: string | null;
  guest_name: string;
};

export type MetricsAuditDayMismatch = {
  report_date: string;
  live_count: number;
  live_total_cents: number;
  stored_count: number | null;
  stored_total_cents: number | null;
  /** live_count - stored_count (null stored counts as 0). */
  delta_count: number;
  /** live_total_cents - stored_total_cents (null stored counts as 0). */
  delta_total_cents: number;
  issue: "no_report" | "count_mismatch" | "total_mismatch";
  /** All succeeded payments on this Lisbon calendar day (used to rebuild the PDF). */
  payments: MetricsAuditPayment[];
};

export type MetricsAuditResult = {
  generated_at: string;
  payments_total_rows: number;
  succeeded_count: number;
  succeeded_total_cents: number;
  /** Intentionally excluded from live metrics (status != succeeded). */
  excluded_from_live_metrics: MetricsAuditPayment[];
  excluded_total_cents: number;
  /** Days where archived daily PDF totals diverge from live succeeded payments. */
  daily_report_mismatches: MetricsAuditDayMismatch[];
  /**
   * Sum of (live − archived) per mismatched day.
   * Positive = archive under-counts vs calendar day; negative = archive over-counts
   * (typical of the old rolling-24h PDF window that pulled neighboring days).
   */
  archive_delta_total_cents: number;
  archive_delta_abs_total_cents: number;
  /** Succeeded payments on mismatched archive days (NOT "unpaid" — see auditVerdict). */
  payments_on_mismatched_days: MetricsAuditPayment[];
  payments_on_mismatched_days_total_cents: number;
  /** Live period totals already include all succeeded payments. */
  live_metrics_ok: true;
  /**
   * Human verdict: archive PDFs drifted (old 24h window / stale force:false),
   * not that money is missing from live metrics.
   */
  audit_verdict: string;
  /** @deprecated use payments_on_mismatched_days */
  missing_from_daily_pdf: MetricsAuditPayment[];
  /** @deprecated use archive_delta_total_cents */
  missing_from_daily_pdf_total_cents: number;
  live_metrics_code_ok: true;
};

type AuditPaymentRow = {
  id: string;
  amount_cents: number;
  status: string;
  payment_method: string | null;
  created_at: string;
  reservation_id: string;
};

/** Lisbon calendar YYYY-MM-DD for an ISO timestamp (metrics / PDF day key). */
export function lisbonDayFromIso(iso: string): string {
  return lisbonCalendarDay(new Date(iso));
}

/**
 * Compare archived daily PDF rows to live succeeded payments for the same Lisbon day.
 * Pure helper — used by auditMetricsCompleteness and unit tests.
 */
export function buildDailyReportMismatches(params: {
  succeeded: MetricsAuditPayment[];
  reports: Array<{ report_date: string; transaction_count: number; total_cents: number }>;
}): MetricsAuditDayMismatch[] {
  const byDay = new Map<string, MetricsAuditPayment[]>();
  for (const payment of params.succeeded) {
    const list = byDay.get(payment.lisbon_day) ?? [];
    list.push(payment);
    byDay.set(payment.lisbon_day, list);
  }

  const reportByDay = new Map(
    params.reports.map((report) => [report.report_date, report] as const)
  );

  const mismatches: MetricsAuditDayMismatch[] = [];
  const days = [...byDay.keys()].sort();
  for (const day of days) {
    const payments = byDay.get(day) ?? [];
    const liveCount = payments.length;
    const liveTotal = payments.reduce((sum, row) => sum + row.amount_cents, 0);
    const stored = reportByDay.get(day);
    if (!stored) {
      mismatches.push({
        report_date: day,
        live_count: liveCount,
        live_total_cents: liveTotal,
        stored_count: null,
        stored_total_cents: null,
        delta_count: liveCount,
        delta_total_cents: liveTotal,
        issue: "no_report",
        payments,
      });
      continue;
    }
    if (stored.transaction_count !== liveCount) {
      mismatches.push({
        report_date: day,
        live_count: liveCount,
        live_total_cents: liveTotal,
        stored_count: stored.transaction_count,
        stored_total_cents: stored.total_cents,
        delta_count: liveCount - stored.transaction_count,
        delta_total_cents: liveTotal - stored.total_cents,
        issue: "count_mismatch",
        payments,
      });
      continue;
    }
    if (stored.total_cents !== liveTotal) {
      mismatches.push({
        report_date: day,
        live_count: liveCount,
        live_total_cents: liveTotal,
        stored_count: stored.transaction_count,
        stored_total_cents: stored.total_cents,
        delta_count: 0,
        delta_total_cents: liveTotal - stored.total_cents,
        issue: "total_mismatch",
        payments,
      });
    }
  }
  return mismatches;
}

async function fetchAllPayments(supabase: SupabaseClient): Promise<AuditPaymentRow[]> {
  const all: AuditPaymentRow[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("payments")
      .select("id, amount_cents, status, payment_method, created_at, reservation_id")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAYMENTS_PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as AuditPaymentRow[];
    all.push(...batch);
    if (batch.length < PAYMENTS_PAGE_SIZE) break;
    from += PAYMENTS_PAGE_SIZE;
  }
  return all;
}

async function fetchAllDailyReportSummaries(
  supabase: SupabaseClient
): Promise<Array<{ report_date: string; transaction_count: number; total_cents: number }>> {
  const all: Array<{ report_date: string; transaction_count: number; total_cents: number }> = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("daily_payment_reports")
      .select("report_date, transaction_count, total_cents")
      .order("report_date", { ascending: true })
      .range(from, from + PAYMENTS_PAGE_SIZE - 1);
    if (error) {
      if (/could not find the table|relation .* does not exist|schema cache/i.test(error.message)) {
        return [];
      }
      throw error;
    }
    const batch = data ?? [];
    all.push(...batch);
    if (batch.length < PAYMENTS_PAGE_SIZE) break;
    from += PAYMENTS_PAGE_SIZE;
  }
  return all;
}

/**
 * Full audit from the first payment: what live metrics count vs what daily PDF archives show.
 * Live metrics only include status=succeeded (pending/failed/refunded/adjustment are excluded on purpose).
 */
export async function auditMetricsCompleteness(
  supabase: SupabaseClient
): Promise<MetricsAuditResult> {
  const rows = await fetchAllPayments(supabase);
  const reservationIds = [...new Set(rows.map((row) => row.reservation_id))];
  const reservationsById = await loadReservationsByIds(supabase, reservationIds);

  const toAuditPayment = (row: AuditPaymentRow): MetricsAuditPayment => {
    const reservation = reservationsById.get(row.reservation_id);
    return {
      id: row.id,
      amount_cents: row.amount_cents,
      status: row.status,
      payment_method: row.payment_method,
      created_at: row.created_at,
      lisbon_day: lisbonDayFromIso(row.created_at),
      vehicle_plate: reservation?.vehicle_plate ?? null,
      guest_name: reservation?.guest_name ?? "—",
    };
  };

  const succeeded = rows.filter((row) => row.status === "succeeded").map(toAuditPayment);
  const excluded = rows.filter((row) => row.status !== "succeeded").map(toAuditPayment);
  const reports = await fetchAllDailyReportSummaries(supabase);
  const mismatches = buildDailyReportMismatches({ succeeded, reports });
  const onMismatchDays = mismatches.flatMap((day) => day.payments);
  const archiveDelta = mismatches.reduce((sum, day) => sum + day.delta_total_cents, 0);
  const archiveDeltaAbs = mismatches.reduce(
    (sum, day) => sum + Math.abs(day.delta_total_cents),
    0
  );

  const verdict =
    mismatches.length === 0
      ? "Live metrics and daily PDF archives match."
      : `Live metrics are complete (${succeeded.length} succeeded). ${mismatches.length} archived daily PDF(s) drifted (old rolling-24h window and/or stale force:false). Click repair to regenerate those Lisbon calendar days — this does not mean money is missing from period totals.`;

  return {
    generated_at: new Date().toISOString(),
    payments_total_rows: rows.length,
    succeeded_count: succeeded.length,
    succeeded_total_cents: succeeded.reduce((sum, row) => sum + row.amount_cents, 0),
    excluded_from_live_metrics: excluded,
    excluded_total_cents: excluded.reduce((sum, row) => sum + row.amount_cents, 0),
    daily_report_mismatches: mismatches,
    archive_delta_total_cents: archiveDelta,
    archive_delta_abs_total_cents: archiveDeltaAbs,
    payments_on_mismatched_days: onMismatchDays,
    payments_on_mismatched_days_total_cents: onMismatchDays.reduce(
      (sum, row) => sum + row.amount_cents,
      0
    ),
    live_metrics_ok: true,
    audit_verdict: verdict,
    missing_from_daily_pdf: onMismatchDays,
    missing_from_daily_pdf_total_cents: archiveDelta,
    live_metrics_code_ok: true,
  };
}

/** Force-regenerate daily PDFs for every mismatched Lisbon day found by the audit. */
export async function repairMismatchedDailyReports(
  supabase: SupabaseClient,
  mismatches: MetricsAuditDayMismatch[]
): Promise<Array<{ report_date: string; transaction_count: number; total_cents: number }>> {
  const repaired: Array<{ report_date: string; transaction_count: number; total_cents: number }> =
    [];
  const dates = [...new Set(mismatches.map((row) => row.report_date))].sort();
  for (const reportDate of dates) {
    const result = await generateAndStoreDailyPaymentReport(supabase, {
      force: true,
      reportDate,
    });
    repaired.push({
      report_date: result.report_date,
      transaction_count: result.transaction_count,
      total_cents: result.total_cents,
    });
  }
  return repaired;
}
