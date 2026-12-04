import { createAdminClient } from "@/lib/supabase/admin";
import { isReservationFullyPaid } from "@/lib/admin-reservation-payments";
import { getPitchMapSpots } from "@/lib/pitch-map";
import {
  isHabitualOverstay,
  lisbonToday,
  reservationOnSiteOnDate,
} from "@/lib/reservation-hold";
import {
  spotEffectiveMaxAmperage,
  spotInventoryCategory,
  type PitchMapSpot,
} from "@/lib/park-pitch-map-defaults";

export type PitchOperationalStatus =
  | "free"
  | "occupied"
  | "checkout_today"
  | "unpaid"
  | "habitual_overstay"
  | "maintenance";

export type PitchWithBooking = PitchMapSpot & {
  status: "available" | "occupied" | "maintenance";
  category: string | null;
  max_amperage: number;
  operational_status: PitchOperationalStatus;
  reservation: {
    id: string;
    guest_name: string;
    guest_phone: string;
    vehicle_plate: string | null;
    check_in: string;
    check_out: string;
    operational_notes: string | null;
    payment_status: string;
    paid_cents: number;
    total_cents: number;
    manual_checkout_required: boolean;
  } | null;
};

export async function getPitchesWithOperationalStatus(
  date = lisbonToday()
): Promise<PitchWithBooking[]> {
  const supabase = createAdminClient();
  const spots = await getPitchMapSpots();

  // Habitual holds remain on the map after paid check_out until manual checkout.
  const { data: reservations } = await supabase
    .from("reservations")
    .select(
      "id, pitch_code, guest_name, guest_phone, vehicle_plate, check_in, check_out, operational_notes, payment_status, status, paid_cents, total_cents, manual_checkout_required"
    )
    .in("status", ["confirmed", "checked_in", "pending_payment"])
    .lte("check_in", date);

  const onSiteReservations = (reservations ?? []).filter((reservation) =>
    reservationOnSiteOnDate(
      {
        check_in: reservation.check_in,
        check_out: reservation.check_out,
        manual_checkout_required: Boolean(reservation.manual_checkout_required),
      },
      date
    )
  );

  const { data: spotRows } = await supabase
    .from("pitch_map_spots")
    .select("code, status, category, max_amperage");

  const spotMeta = new Map(
    (spotRows ?? []).map((row) => [
      row.code,
      {
        status: (row.status as PitchWithBooking["status"]) ?? "available",
        category: row.category as string | null,
        max_amperage: Number(row.max_amperage ?? 16),
      },
    ])
  );

  const reservationByPitch = new Map<string, (typeof onSiteReservations)[number]>();
  for (const reservation of onSiteReservations) {
    if (!reservation.pitch_code) continue;
    if (reservation.status === "pending_payment") continue;
    reservationByPitch.set(reservation.pitch_code, reservation);
  }

  const checkoutToday = onSiteReservations.filter(
    (r) => r.check_out === date && r.pitch_code && ["confirmed", "checked_in"].includes(r.status)
  );

  const checkoutSet = new Set(checkoutToday?.map((r) => r.pitch_code) ?? []);

  return spots.map((spot) => {
    const meta = spotMeta.get(spot.code);
    const reservation = reservationByPitch.get(spot.code) ?? null;
    const dbStatus = meta?.status ?? "available";
    const paidCents = reservation?.paid_cents ?? 0;
    const totalCents = reservation?.total_cents ?? 0;
    const unpaid =
      Boolean(reservation) && !isReservationFullyPaid(paidCents, totalCents);
    const habitualOverstay =
      reservation != null &&
      isHabitualOverstay(
        {
          check_out: reservation.check_out,
          manual_checkout_required: Boolean(reservation.manual_checkout_required),
        },
        date
      );

    let operational_status: PitchOperationalStatus = "free";
    if (dbStatus === "maintenance") {
      operational_status = "maintenance";
    } else if (habitualOverstay) {
      // Past paid departure, still on site — extension / manual checkout pending.
      operational_status = "habitual_overstay";
    } else if (unpaid) {
      operational_status = "unpaid";
    } else if (checkoutSet.has(spot.code) && reservation) {
      operational_status = "checkout_today";
    } else if (reservation) {
      operational_status = "occupied";
    }

    const inventorySpot = {
      electric: spot.electric,
      category: meta?.category ?? spot.category ?? null,
      max_amperage: meta?.max_amperage ?? spot.max_amperage,
    };

    return {
      ...spot,
      status: dbStatus,
      // Prefer electric flag over stale category / 0A left by older map saves.
      category: spotInventoryCategory(inventorySpot),
      max_amperage: spotEffectiveMaxAmperage(inventorySpot),
      operational_status,
      reservation: reservation
        ? {
            id: reservation.id,
            guest_name: reservation.guest_name,
            guest_phone: reservation.guest_phone,
            vehicle_plate: reservation.vehicle_plate,
            check_in: reservation.check_in,
            check_out: reservation.check_out,
            operational_notes: reservation.operational_notes,
            payment_status: reservation.payment_status,
            paid_cents: paidCents,
            total_cents: totalCents,
            manual_checkout_required: Boolean(reservation.manual_checkout_required),
          }
        : null,
    };
  });
}
