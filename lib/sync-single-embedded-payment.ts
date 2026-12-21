import "server-only";

import { createClient } from "@supabase/supabase-js";

import {
  verifySingleEmbeddedPayment,
} from "@/lib/verify-single-embedded-payment";

const SESSION_PATTERN = /^cs_test_[A-Za-z0-9]+$/;

const REVIEW_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,79}$/;

const BOOKING_STATUSES = new Set([
  "payment_pending",
  "confirmed",
  "completed",
  "cancelled",
  "refund_pending",
  "refunded",
]);

export type SingleEmbeddedPaymentSyncResult =
  | {
      handled: false;
    }
  | {
      handled: true;
      attemptId: string;
      bookingId: string;

      outcome:
        | "open"
        | "expired"
        | "payment_pending"
        | "requires_review";

      reason: string;
      paymentRecorded: false;
    }
  | {
      handled: true;
      attemptId: string;
      bookingId: string;

      outcome: "needs_review";

      reviewCode: string;
      bookingStatus: string;
      paymentRecorded: true;
      financialReviewRequired: true;
    }
  | {
      handled: true;
      attemptId: string;
      bookingId: string;

      outcome: "applied" | "already_applied";

      bookingStatus: string;
      paymentRecorded: true;
      financialReviewRequired: boolean;
    };

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_CONFIGURATION_MISSING"
    );
  }

  return value;
}

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function isBookingStatus(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    BOOKING_STATUSES.has(value)
  );
}

/* -------------------------------------------------------------------------- */
/* Centrale synchronisatie Embedded Checkout                                   */
/* -------------------------------------------------------------------------- */

/**
 * LIVE-001 / LIVE-007 / LIVE-017 / LIVE-089
 *
 * Uitsluitend server-side gebruiken vanuit:
 *
 * - een geverifieerde Stripe-webhook;
 * - een geautoriseerde automatische worker;
 * - een geautoriseerde betalingsstatuscontrole.
 *
 * Deze functie:
 *
 * - verifieert de actuele Stripe-betaling;
 * - bevestigt uitsluitend gecontroleerde betalingen;
 * - maakt geen nieuwe Stripe-sessie aan;
 * - voert geen refund uit;
 * - voert geen trainertransfer uit;
 * - geeft geen tijdslot zelfstandig vrij;
 * - retourneert geen client secrets.
 *
 * De databasefunctie verzorgt de atomaire verwerking
 * van betaalpoging, boeking en tijdslot.
 */

export async function syncSingleEmbeddedPayment(
  checkoutSessionId: string
): Promise<SingleEmbeddedPaymentSyncResult> {
  if (
    typeof checkoutSessionId !== "string" ||
    checkoutSessionId.length > 255 ||
    !SESSION_PATTERN.test(checkoutSessionId)
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_SESSION_ID_INVALID"
    );
  }

  /*
   * 1. Stripe-testomgeving verplicht.
   *
   * LIVE-008:
   * Productieondersteuning wordt afzonderlijk en
   * configuratiegestuurd geïmplementeerd.
   */

  const stripeKey = requiredEnv("STRIPE_SECRET_KEY");

  if (
    !stripeKey.startsWith("sk_test_") &&
    !stripeKey.startsWith("rk_test_")
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_TEST_MODE_REQUIRED"
    );
  }

  /*
   * 2. Actuele Checkout Session, PaymentIntent en Charge
   * rechtstreeks bij Stripe controleren.
   *
   * Geen financiële bevestiging uitsluitend op basis van
   * een browserredirect of ontvangen webhookobject.
   */

  const verified = await verifySingleEmbeddedPayment(
    checkoutSessionId
  );

  /*
   * Geen nieuwe Embedded-betaling voor een losse training.
   *
   * De aanroepende route bepaalt vervolgens of de betaling
   * tot een andere ondersteunde betaalroute behoort.
   */

  if (!verified.handled) {
    return {
      handled: false,
    };
  }

  if (verified.sessionId !== checkoutSessionId) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_SESSION_MISMATCH"
    );
  }

  /*
   * 3. Niet-definitieve of afwijkende uitkomsten.
   *
   * Deze uitkomsten mogen geen nieuwe boekingsbevestiging
   * of automatische tijdslotvrijgave veroorzaken.
   */

  if (verified.outcome !== "payment_verified") {
    return {
      handled: true,
      attemptId: verified.attemptId,
      bookingId: verified.bookingId,
      outcome: verified.outcome,
      reason: verified.reason,
      paymentRecorded: false,
    };
  }

  /*
   * 4. Controleer de samenhang van de financiële
   * bewijsgegevens vóór de databaseaanroep.
   */

  if (
    verified.checkoutSession.id !== checkoutSessionId ||
    verified.checkoutSession.payment_status !== "paid" ||
    verified.checkoutSession.status !== "complete" ||
    verified.checkoutSession.livemode !== false ||
    verified.paymentIntent.livemode !== false ||
    verified.charge.livemode !== false ||
    verified.checkoutSession.payment_intent !==
      verified.paymentIntent.id ||
    verified.paymentIntent.latest_charge !==
      verified.charge.id ||
    verified.charge.payment_intent !==
      verified.paymentIntent.id ||
    verified.paymentIntent.status !== "succeeded" ||
    verified.charge.status !== "succeeded" ||
    verified.charge.paid !== true ||
    verified.charge.captured !== true ||
    !Number.isSafeInteger(
      verified.checkoutSession.amount_total
    ) ||
    verified.checkoutSession.amount_total <= 0 ||
    verified.checkoutSession.amount_total !==
      verified.paymentIntent.amount ||
    verified.paymentIntent.amount !==
      verified.paymentIntent.amount_received ||
    verified.paymentIntent.amount !==
      verified.charge.amount ||
    verified.charge.amount !==
      verified.charge.amount_captured ||
    verified.checkoutSession.currency !== "eur" ||
    verified.paymentIntent.currency !== "eur" ||
    verified.charge.currency !== "eur"
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_EVIDENCE_MISMATCH"
    );
  }

  /*
   * 5. Identiteit van betaalpoging en boeking.
   */

  const sessionMetadata =
    verified.checkoutSession.metadata;

  const intentMetadata =
    verified.paymentIntent.metadata;

  if (
    sessionMetadata.gowtrain_single_payment_attempt_id !==
      verified.attemptId ||
    intentMetadata.gowtrain_single_payment_attempt_id !==
      verified.attemptId ||
    sessionMetadata.gowtrain_booking_id !==
      verified.bookingId ||
    intentMetadata.gowtrain_booking_id !==
      verified.bookingId ||
    sessionMetadata.gowtrain_payment_channel !==
      "embedded" ||
    intentMetadata.gowtrain_payment_channel !==
      "embedded" ||
    sessionMetadata.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    intentMetadata.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    sessionMetadata.gowtrain_trainer_id !==
      intentMetadata.gowtrain_trainer_id
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_METADATA_MISMATCH"
    );
  }

  /*
   * 6. Databaseclient uitsluitend voor server-side verwerking.
   */

  const admin = createClient(
    requiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    }
  );

  /*
   * 7. Betaling atomair verwerken.
   *
   * Alleen de gecontroleerde financiële velden doorgeven.
   * Geen volledige Stripe-objecten of client secrets.
   *
   * De database vergrendelt zelfstandig:
   *
   * 1. Betaalpoging.
   * 2. Boeking.
   * 3. Tijdslot.
   */

  const { data: result, error } = await admin.rpc(
    "apply_single_embedded_payment_success_v1",
    {
      p_attempt_id: verified.attemptId,

      p_checkout_session:
        verified.checkoutSession,

      p_payment_intent:
        verified.paymentIntent,

      p_charge:
        verified.charge,
    }
  );

  /*
   * Een databasefout of verloren antwoord betekent niet
   * automatisch dat de betaling niet is geregistreerd.
   *
   * Geen tweede financiële handeling starten.
   */

  if (error) {
    if (error.code === "55P03") {
      throw new Error(
        "SINGLE_EMBEDDED_SYNC_DATABASE_BUSY"
      );
    }

    throw new Error(
      "SINGLE_EMBEDDED_SYNC_APPLICATION_NOT_CONFIRMED"
    );
  }

  /*
   * 8. Controleer het bevestigde databaseresultaat.
   */

  if (
    !isObject(result) ||
    result.attempt_id !== verified.attemptId ||
    result.booking_id !== verified.bookingId ||
    result.payment_recorded !== true ||
    !isBookingStatus(result.booking_status) ||
    typeof result.financial_review_required !== "boolean"
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SYNC_RESULT_INVALID"
    );
  }

  /*
   * 9. Stripe heeft de betaling bevestigd, maar de
   * boeking vereist aanvullende administratieve beoordeling.
   *
   * De database heeft de betaling duurzaam vastgelegd.
   * Geen automatische refund of transfer uitvoeren.
   */

  if (result.outcome === "needs_review") {
    if (
      typeof result.review_code !== "string" ||
      !REVIEW_CODE_PATTERN.test(result.review_code) ||
      result.financial_review_required !== true
    ) {
      throw new Error(
        "SINGLE_EMBEDDED_SYNC_REVIEW_NOT_CONFIRMED"
      );
    }

    return {
      handled: true,

      attemptId: verified.attemptId,
      bookingId: verified.bookingId,

      outcome: "needs_review",

      reviewCode: result.review_code,
      bookingStatus: result.booking_status,

      paymentRecorded: true,
      financialReviewRequired: true,
    };
  }

  /*
   * 10. Nieuwe succesvolle boekingsbevestiging.
   */

  if (result.outcome === "applied") {
    if (
      result.booking_status !== "confirmed" ||
      result.financial_review_required !== false ||
      verified.requiresFinancialReview
    ) {
      throw new Error(
        "SINGLE_EMBEDDED_SYNC_CONFIRMATION_CONFLICT"
      );
    }

    return {
      handled: true,

      attemptId: verified.attemptId,
      bookingId: verified.bookingId,

      outcome: "applied",

      bookingStatus: result.booking_status,

      paymentRecorded: true,
      financialReviewRequired: false,
    };
  }

  /*
   * 11. Eerder verwerkte betaling.
   *
   * De boeking kan inmiddels afgerond, geannuleerd of
   * terugbetaald zijn. Deze latere toestand niet wijzigen.
   */

  if (result.outcome === "already_applied") {
    if (result.booking_status === "payment_pending") {
      throw new Error(
        "SINGLE_EMBEDDED_SYNC_PREVIOUS_STATE_INVALID"
      );
    }

    return {
      handled: true,

      attemptId: verified.attemptId,
      bookingId: verified.bookingId,

      outcome: "already_applied",

      bookingStatus: result.booking_status,

      paymentRecorded: true,

      financialReviewRequired:
        result.financial_review_required ||
        verified.requiresFinancialReview,
    };
  }

  /*
   * Geen onbekende database-uitkomst als succes accepteren.
   */

  throw new Error(
    "SINGLE_EMBEDDED_SYNC_UNKNOWN_OUTCOME"
  );
}