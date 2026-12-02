import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getStripe, getCheckoutReceiptUrl } from "@/lib/stripe";
import { getStripeSecrets } from "@/lib/stripe-settings";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  receiptBalanceDescription,
  receiptDepositDescription,
  receiptExtensionDescription,
  sendBookingConfirmation,
  sendPaymentReceipt,
} from "@/lib/email";
import { resolveLocale } from "@/lib/email-i18n";
import { getParkSettings } from "@/lib/park-settings";
import { syncReservationPaymentState } from "@/lib/admin-reservation-payments";
import { maybeSendPreArrivalAfterFullPayment } from "@/lib/balance-payment";
import { saveMoloniPaymentSync } from "@/lib/moloni-kv";
import { isMissingColumnError } from "@/lib/schema-errors";
import { issueMoloniInvoiceFromCheckout } from "@/lib/moloni-invoice";
import { refreshDailyReportAfterSucceededPayment } from "@/lib/admin-metrics";
import type Stripe from "stripe";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const body = await request.text();
  const headersList = await headers();
  const signature = headersList.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    const { secretKey, webhookSecret } = await getStripeSecrets();
    if (!secretKey || !webhookSecret) {
      return NextResponse.json({ error: "Stripe not configured" }, { status: 500 });
    }

    const stripe = await getStripe();
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (err) {
    console.error("Webhook signature error:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const supabase = createAdminClient();

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const reservationId = session.metadata?.reservation_id;

    if (!reservationId) {
      return NextResponse.json({ error: "Missing reservation_id" }, { status: 400 });
    }

    const receiptUrl = await getCheckoutReceiptUrl(session);
    const amountCents = session.amount_total ?? 0;
    const paymentType = session.metadata?.type ?? "";

    if (paymentType === "extension") {
      const extensionCents = Number(session.metadata?.extension_cents ?? amountCents);
      const applyOnPayment = session.metadata?.apply_on_payment === "true";
      const newCheckOut = session.metadata?.new_check_out;
      const metadataNewTotal = Number(session.metadata?.new_total_cents ?? NaN);

      const { data: reservation } = await supabase
        .from("reservations")
        .select("*")
        .eq("id", reservationId)
        .single();

      if (reservation) {
        const newPaid = (reservation.paid_cents ?? 0) + extensionCents;

        let nextTotal = reservation.total_cents;
        let nextCheckOut = reservation.check_out;

        if (applyOnPayment && newCheckOut && newCheckOut > reservation.check_out) {
          nextCheckOut = newCheckOut;
          // Prefer the total locked at checkout so paid/total stay aligned with Stripe.
          if (Number.isFinite(metadataNewTotal) && metadataNewTotal > 0) {
            nextTotal = metadataNewTotal;
          } else {
            const { quoteStayExtension } = await import("@/lib/stay-extension");
            const quote = await quoteStayExtension({
              reservation: {
                id: reservation.id,
                status: reservation.status,
                zone_id: reservation.zone_id,
                check_in: reservation.check_in,
                check_out: reservation.check_out,
                total_cents: reservation.total_cents,
                num_guests: reservation.num_guests,
                pitch_code: reservation.pitch_code,
                electricity_amperage:
                  reservation.electricity_amperage === 6 ||
                  reservation.electricity_amperage === 10
                    ? reservation.electricity_amperage
                    : null,
                motorhome_over_9m: Boolean(reservation.motorhome_over_9m),
                manual_supplement_ids: reservation.manual_supplement_ids ?? [],
              },
              newCheckOut,
            });

            if (quote.available) {
              nextTotal = quote.newTotalCents;
            } else {
              // Still apply checkout date; keep total in sync with amount charged.
              nextTotal = (reservation.total_cents ?? 0) + extensionCents;
              console.error(
                "Extension webhook conflict after payment:",
                quote.error,
                quote.conflict
              );
            }
          }
        }

        const paymentStatus = newPaid >= nextTotal ? "paid_stripe" : "partial";

        await supabase
          .from("reservations")
          .update({
            check_out: nextCheckOut,
            total_cents: nextTotal,
            paid_cents: newPaid,
            payment_status: paymentStatus,
            stripe_payment_intent_id:
              typeof session.payment_intent === "string"
                ? session.payment_intent
                : session.payment_intent?.id ?? null,
          })
          .eq("id", reservationId);

        await supabase
          .from("payments")
          .update({
            status: "succeeded",
            stripe_payment_intent_id:
              typeof session.payment_intent === "string"
                ? session.payment_intent
                : session.payment_intent?.id ?? null,
            payment_method: "stripe",
          })
          .eq("stripe_session_id", session.id);

        await sendPaymentReceipt({
          guestEmail: reservation.guest_email,
          guestName: reservation.guest_name,
          amountCents: extensionCents,
          receiptUrl,
          description: receiptExtensionDescription(
            resolveLocale(reservation.locale ?? session.metadata?.locale),
            nextCheckOut
          ),
          locale: resolveLocale(reservation.locale ?? session.metadata?.locale),
          reservationId,
        });
      }
    } else if (paymentType === "booking_balance") {
      const { data: reservation } = await supabase
        .from("reservations")
        .select("*, zone:zones(name)")
        .eq("id", reservationId)
        .maybeSingle();

      if (reservation) {
        await supabase
          .from("payments")
          .update({
            status: "succeeded",
            stripe_payment_intent_id:
              typeof session.payment_intent === "string"
                ? session.payment_intent
                : session.payment_intent?.id ?? null,
            payment_method: "stripe",
          })
          .eq("stripe_session_id", session.id);

        const { data: existingPayment } = await supabase
          .from("payments")
          .select("id")
          .eq("stripe_session_id", session.id)
          .maybeSingle();

        if (!existingPayment) {
          await supabase.from("payments").insert({
            reservation_id: reservationId,
            stripe_session_id: session.id,
            amount_cents: amountCents,
            status: "succeeded",
            stripe_payment_intent_id:
              typeof session.payment_intent === "string"
                ? session.payment_intent
                : session.payment_intent?.id ?? null,
            payment_method: "stripe",
            notes: "Solde 50% (48h avant arrivée)",
            period_check_in: reservation.check_in,
            period_check_out: reservation.check_out,
          });
        }

        const totals = await syncReservationPaymentState(supabase, reservationId);
        const locale = resolveLocale(reservation.locale ?? session.metadata?.locale);
        const zoneRaw = reservation.zone as { name: string } | { name: string }[] | null;
        const zoneName =
          (Array.isArray(zoneRaw) ? zoneRaw[0]?.name : zoneRaw?.name) ?? "Reserva";

        try {
          await sendPaymentReceipt({
            guestEmail: reservation.guest_email,
            guestName: reservation.guest_name,
            amountCents,
            receiptUrl,
            description: receiptBalanceDescription(locale, zoneName, reservation.pitch_code),
            locale,
            reservationId,
          });
        } catch (receiptError) {
          console.error("Stripe webhook: balance receipt email failed:", receiptError);
        }

        if (totals.paid_cents >= reservation.total_cents) {
          await maybeSendPreArrivalAfterFullPayment(reservationId);
        }
      }
    } else {
      const { data: updatedReservation } = await supabase
        .from("reservations")
        .update({
          status: "confirmed",
          stripe_payment_intent_id:
            typeof session.payment_intent === "string"
              ? session.payment_intent
              : session.payment_intent?.id ?? null,
          expires_at: null,
          paid_cents: amountCents,
          payment_status:
            amountCents >= (Number(session.metadata?.total_cents) || amountCents)
              ? "paid_stripe"
              : "partial",
        })
        .eq("id", reservationId)
        .eq("status", "pending_payment")
        .select("*, zone:zones(name)")
        .maybeSingle();

      let reservation = updatedReservation;

      await supabase
        .from("payments")
        .update({
          status: "succeeded",
          stripe_payment_intent_id:
            typeof session.payment_intent === "string"
              ? session.payment_intent
              : session.payment_intent?.id ?? null,
          payment_method: "stripe",
        })
        .eq("stripe_session_id", session.id);

      // Webhook retry: payment already confirmed → still send emails if first attempt failed.
      if (!reservation) {
        const { data: existing } = await supabase
          .from("reservations")
          .select("*, zone:zones(name)")
          .eq("id", reservationId)
          .in("status", ["confirmed", "checked_in"])
          .maybeSingle();
        reservation = existing;

        if (reservation) {
          await supabase
            .from("payments")
            .update({
              status: "succeeded",
              stripe_payment_intent_id:
                typeof session.payment_intent === "string"
                  ? session.payment_intent
                  : session.payment_intent?.id ?? null,
              payment_method: "stripe",
            })
            .eq("reservation_id", reservationId)
            .eq("status", "pending");
        }
      }

      if (reservation) {
        const zoneRaw = reservation.zone as { name: string } | { name: string }[] | null;
        const zoneName =
          (Array.isArray(zoneRaw) ? zoneRaw[0]?.name : zoneRaw?.name) ?? "Reserva";

        const parkSettings = await getParkSettings();
        const totalCents = reservation.total_cents ?? amountCents;
        const balanceCents = Math.max(0, totalCents - (reservation.paid_cents ?? amountCents));
        const locale = resolveLocale(reservation.locale ?? session.metadata?.locale);

        try {
          await sendBookingConfirmation({
            guestEmail: reservation.guest_email,
            guestName: reservation.guest_name,
            zoneName,
            pitchCode: reservation.pitch_code,
            checkIn: reservation.check_in,
            checkOut: reservation.check_out,
            checkInTime: parkSettings.check_in_time,
            checkOutTime: parkSettings.check_out_time,
            totalCents,
            paidCents: reservation.paid_cents ?? amountCents,
            balanceCents,
            reservationId: reservation.id,
            locale,
          });
        } catch (emailError) {
          console.error("Stripe webhook: confirmation email failed:", emailError);
        }

        try {
          await sendPaymentReceipt({
            guestEmail: reservation.guest_email,
            guestName: reservation.guest_name,
            amountCents: amountCents,
            receiptUrl,
            description: receiptDepositDescription(
              locale,
              zoneName,
              reservation.pitch_code
            ),
            locale,
            reservationId,
          });
        } catch (receiptError) {
          console.error("Stripe webhook: receipt email failed:", receiptError);
        }

        if (balanceCents === 0) {
          await maybeSendPreArrivalAfterFullPayment(reservation.id);
        }
      }
    }

    try {
      const moloniResult = await issueMoloniInvoiceFromCheckout(session);
      if (moloniResult?.skipped) {
        console.warn("Stripe webhook: Moloni invoice skipped:", moloniResult.skipped);
      } else if (moloniResult?.document_id) {
        console.log("Stripe webhook: Moloni invoice issued:", moloniResult.document_id);
      }
    } catch (moloniError) {
      console.error("Stripe webhook: Moloni invoice failed:", moloniError);
      try {
        const moloniErrorMessage =
          moloniError instanceof Error ? moloniError.message : String(moloniError);
        const { error: persistError } = await supabase
          .from("payments")
          .update({ moloni_error: moloniErrorMessage })
          .eq("stripe_session_id", session.id);
        if (persistError && isMissingColumnError(persistError)) {
          await saveMoloniPaymentSync(session.id, { moloni_error: moloniErrorMessage });
        } else if (persistError) {
          console.error("Stripe webhook: could not store Moloni error:", persistError);
        }
      } catch (persistError) {
        console.error("Stripe webhook: could not store Moloni error:", persistError);
      }
    }

    // Keep the Lisbon calendar-day PDF in sync (cash/transfer path does the same).
    await refreshDailyReportAfterSucceededPayment(supabase, new Date());
  }

  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;
    const reservationId = session.metadata?.reservation_id;
    const paymentType = session.metadata?.type ?? "";

    if (reservationId && paymentType !== "extension" && paymentType !== "booking_balance") {
      await supabase
        .from("reservations")
        .update({ status: "expired" })
        .eq("id", reservationId)
        .eq("status", "pending_payment");

      await supabase
        .from("payments")
        .update({ status: "failed" })
        .eq("reservation_id", reservationId);
    }

    if (reservationId && (paymentType === "extension" || paymentType === "booking_balance")) {
      await supabase
        .from("payments")
        .update({ status: "failed" })
        .eq("stripe_session_id", session.id);
    }
  }

  return NextResponse.json({ received: true });
}

