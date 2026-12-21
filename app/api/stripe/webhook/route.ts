import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";

import { createClient } from "@supabase/supabase-js";

import {
  getSingleLessonPaymentContext,
} from "@/lib/single-lesson-payment-guard";

import {
  confirmPaidPackageSessionById,
} from "@/lib/confirm-paid-package-session";

import {
  syncStripeRefund,
} from "@/lib/sync-stripe-refund";

import {
  syncSingleLessonPayment,
} from "@/lib/sync-single-lesson-payment";

import {
  syncSingleEmbeddedPayment,
} from "@/lib/sync-single-embedded-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const WEBHOOK_REVISION = "gowtrain-stripe-webhook-v3";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN = /^cs_test_[A-Za-z0-9]+$/;

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error("STRIPE_WEBHOOK_CONFIGURATION_MISSING");
  }

  return value;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Gowtrain-Webhook-Revision": WEBHOOK_REVISION,
    },
  });
}

const stripeSecretKey = getRequiredEnv(
  "STRIPE_SECRET_KEY"
);

const stripeWebhookSecret = getRequiredEnv(
  "STRIPE_WEBHOOK_SECRET"
);

const stripe = new Stripe(stripeSecretKey, {
  timeout: 20_000,
  maxNetworkRetries: 0,
});

const supabaseAdmin = createClient(
  getRequiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
  getRequiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  }
);

/* -------------------------------------------------------------------------- */
/* Stripe-omgeving                                                             */
/* -------------------------------------------------------------------------- */

function assertPlatformTestEvent(
  event: Stripe.Event
): void {
  const testKey =
    stripeSecretKey.startsWith("sk_test_") ||
    stripeSecretKey.startsWith("rk_test_");

  if (!testKey || event.livemode || event.account) {
    throw new Error(
      "STRIPE_PLATFORM_TEST_CONTEXT_REQUIRED"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe Connect                                                              */
/* -------------------------------------------------------------------------- */

async function syncTrainerStripeStatus(
  eventAccount: Stripe.Account
): Promise<void> {
  const { data: trainer, error: trainerError } =
    await supabaseAdmin
      .from("trainers")
      .select(`
        id,
        stripe_account_id,
        stripe_account_api
      `)
      .eq("stripe_account_id", eventAccount.id)
      .maybeSingle();

  if (trainerError) {
    throw new Error(
      "CONNECT_TRAINER_LOOKUP_FAILED"
    );
  }

  if (!trainer) {
    console.warn(
      "Gowtrain Stripe Connect-event zonder opgeslagen koppeling.",
      {
        reason: "NO_STORED_ACCOUNT_LINK",
      }
    );

    return;
  }

  /*
   * Accounts v2 hebben een afzonderlijke statusverwerking.
   * Een v1 account.updated-event mag deze gegevens niet
   * met een afwijkende interpretatie overschrijven.
   */

  if (trainer.stripe_account_api === "accounts_v2") {
    return;
  }

  const account = await stripe.accounts.retrieve(
    eventAccount.id
  );

  if (
    account.id !== trainer.stripe_account_id ||
    account.type !== "express" ||
    account.metadata?.gowtrain_trainer_id !== trainer.id
  ) {
    throw new Error(
      "CONNECT_ACCOUNT_CONTEXT_MISMATCH"
    );
  }

  const onboardingComplete =
    account.details_submitted === true &&
    account.payouts_enabled === true;

  const { data: updated, error: updateError } =
    await supabaseAdmin
      .from("trainers")
      .update({
        stripe_details_submitted:
          account.details_submitted === true,

        stripe_charges_enabled:
          account.charges_enabled === true,

        stripe_payouts_enabled:
          account.payouts_enabled === true,

        stripe_onboarding_completed_at:
          onboardingComplete
            ? new Date().toISOString()
            : null,
      })
      .eq("id", trainer.id)
      .eq("stripe_account_id", account.id)
      .or(
        "stripe_account_api.is.null,stripe_account_api.eq.accounts_v1"
      )
      .select("id")
      .maybeSingle();

  if (updateError || !updated) {
    throw new Error(
      "CONNECT_ACCOUNT_STATUS_NOT_CONFIRMED"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Lespakketbetalingen                                                        */
/* -------------------------------------------------------------------------- */

async function confirmPaidPackageSession(
  session: Stripe.Checkout.Session
): Promise<void> {
  const purchaseId =
    await confirmPaidPackageSessionById(
      session.id
    );

  if (!purchaseId) {
    throw new Error(
      "PACKAGE_PAYMENT_NOT_CONFIRMED"
    );
  }

  console.info(
    "Gowtrain pakketaankoop verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      outcome: "package_confirmed",
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Nieuwe Embedded Checkout-betalingen                                          */
/* -------------------------------------------------------------------------- */

async function processEmbeddedPayment(
  sessionId: string,
  expectedAttemptId: string,
  expectedBookingId: string,
  paymentExpected: boolean
): Promise<void> {
  if (
    !SESSION_PATTERN.test(sessionId) ||
    sessionId.length > 255 ||
    !isUuid(expectedAttemptId) ||
    !isUuid(expectedBookingId)
  ) {
    throw new Error(
      "EMBEDDED_WEBHOOK_CONTEXT_INVALID"
    );
  }

  const result = await syncSingleEmbeddedPayment(
    sessionId
  );

  if (!result.handled) {
    throw new Error(
      "EMBEDDED_WEBHOOK_PAYMENT_NOT_RECOGNIZED"
    );
  }

  if (
    result.attemptId !== expectedAttemptId ||
    result.bookingId !== expectedBookingId
  ) {
    throw new Error(
      "EMBEDDED_WEBHOOK_RESULT_MISMATCH"
    );
  }

  /*
   * Financieel geverifieerde betaling.
   */

  if (result.paymentRecorded) {
    if (result.outcome === "needs_review") {
      console.warn(
        "Gowtrain Embedded-betaling geregistreerd voor beoordeling.",
        {
          revision: WEBHOOK_REVISION,
          outcome: result.outcome,
          reviewCode: result.reviewCode,
        }
      );

      return;
    }

    if (
      result.outcome === "applied" ||
      result.outcome === "already_applied"
    ) {
      if (result.financialReviewRequired) {
        console.warn(
          "Gowtrain Embedded-betaling vereist financiële beoordeling.",
          {
            revision: WEBHOOK_REVISION,
            outcome: result.outcome,
            bookingStatus: result.bookingStatus,
          }
        );
      } else {
        console.info(
          "Gowtrain Embedded-betaling verwerkt.",
          {
            revision: WEBHOOK_REVISION,
            outcome: result.outcome,
            bookingStatus: result.bookingStatus,
          }
        );
      }

      return;
    }

    throw new Error(
      "EMBEDDED_WEBHOOK_UNKNOWN_PAYMENT_RESULT"
    );
  }

  /*
   * Een Stripe-event dat een succesvolle betaling meldt
   * mag niet worden afgehandeld als definitief verwerkt
   * zolang de actuele verificatie dat niet bevestigt.
   */

  if (paymentExpected) {
    throw new Error(
      "EMBEDDED_WEBHOOK_SUCCESS_NOT_CONFIRMED"
    );
  }

  /*
   * Een afwijkende financiële uitkomst zonder duurzame
   * betalingsregistratie mag niet stilzwijgend verdwijnen.
   */

  if (result.outcome === "requires_review") {
    console.warn(
      "Gowtrain Embedded-betaling vereist aanvullende controle.",
      {
        revision: WEBHOOK_REVISION,
        reason: result.reason,
      }
    );

    throw new Error(
      "EMBEDDED_WEBHOOK_RECONCILIATION_REQUIRED"
    );
  }

  /*
   * LIVE-001 / LIVE-081:
   * Openstaande, verlopen en nog verwerkte betalingen
   * worden niet rechtstreeks vanuit de webhook vrijgegeven.
   *
   * De automatische opruimprocedure wordt in fase 1.5D
   * aangesloten.
   */

  console.info(
    "Gowtrain Embedded-betaalstatus vastgesteld.",
    {
      revision: WEBHOOK_REVISION,
      outcome: result.outcome,
      reason: result.reason,
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Bestaande Hosted / legacy Checkout-betalingen                              */
/* -------------------------------------------------------------------------- */

async function confirmLegacyCheckoutSession(
  session: Stripe.Checkout.Session,
  bookingId: string
): Promise<void> {
  /*
   * De actuele sessie opnieuw bij Stripe ophalen.
   */

  const currentSession =
    await stripe.checkout.sessions.retrieve(
      session.id
    );

  if (
    currentSession.id !== session.id ||
    currentSession.livemode !== false ||
    currentSession.mode !== "payment" ||
    currentSession.status !== "complete" ||
    currentSession.payment_status !== "paid" ||
    currentSession.metadata?.gowtrain_booking_id !==
      bookingId
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_PAYMENT_NOT_CONFIRMED"
    );
  }

  const paymentIntentId =
    typeof currentSession.payment_intent === "string"
      ? currentSession.payment_intent
      : currentSession.payment_intent?.id ?? null;

  if (
    !paymentIntentId ||
    !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_INTENT_MISSING"
    );
  }

  /*
   * Een nieuwe geregistreerde betaalpoging nooit via
   * de oude bevestigingsfunctie afronden.
   */

  const context = await getSingleLessonPaymentContext(
    supabaseAdmin,
    bookingId
  );

  if (context.registered) {
    throw new Error(
      "LEGACY_CHECKOUT_NEW_PAYMENT_CONFLICT"
    );
  }

  const { data: booking, error: bookingError } =
    await supabaseAdmin
      .from("bookings")
      .select(`
        id,
        trainer_id,
        slot_id,
        package_purchase_id,
        status,
        total_price_cents,
        currency,
        paid_at,
        stripe_checkout_session_id,
        stripe_payment_intent_id
      `)
      .eq("id", bookingId)
      .maybeSingle();

  if (
    bookingError ||
    !booking ||
    booking.id !== bookingId ||
    booking.package_purchase_id !== null ||
    currentSession.metadata?.gowtrain_trainer_id !==
      booking.trainer_id ||
    currentSession.metadata?.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    currentSession.currency !== booking.currency ||
    currentSession.amount_total !==
      booking.total_price_cents ||
    !Number.isSafeInteger(booking.total_price_cents) ||
    booking.total_price_cents <= 0
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_BOOKING_MISMATCH"
    );
  }

  if (
    booking.stripe_checkout_session_id !== null &&
    booking.stripe_checkout_session_id !==
      currentSession.id
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_SESSION_CONFLICT"
    );
  }

  if (
    booking.stripe_payment_intent_id !== null &&
    booking.stripe_payment_intent_id !==
      paymentIntentId
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_INTENT_CONFLICT"
    );
  }

  /*
   * Een eerder volledig geregistreerde betaling niet
   * opnieuw bevestigen en latere annuleringen behouden.
   */

  if (
    booking.paid_at !== null &&
    booking.stripe_checkout_session_id ===
      currentSession.id &&
    booking.stripe_payment_intent_id ===
      paymentIntentId &&
    [
      "confirmed",
      "completed",
      "cancelled",
      "refund_pending",
      "refunded",
    ].includes(booking.status)
  ) {
    return;
  }

  if (
    booking.status !== "payment_pending" ||
    booking.paid_at !== null
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_BOOKING_REVIEW_REQUIRED"
    );
  }

  const intent = await stripe.paymentIntents.retrieve(
    paymentIntentId
  );

  if (
    intent.id !== paymentIntentId ||
    intent.livemode !== false ||
    intent.status !== "succeeded" ||
    intent.amount !== booking.total_price_cents ||
    intent.amount_received !== booking.total_price_cents ||
    intent.currency !== booking.currency ||
    intent.metadata?.gowtrain_booking_id !==
      booking.id ||
    intent.metadata?.gowtrain_trainer_id !==
      booking.trainer_id ||
    intent.metadata?.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    intent.transfer_data != null ||
    intent.on_behalf_of != null ||
    intent.application_fee_amount != null
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_INTENT_NOT_CONFIRMED"
    );
  }

  const chargeId =
    typeof intent.latest_charge === "string"
      ? intent.latest_charge
      : intent.latest_charge?.id ?? null;

  if (
    !chargeId ||
    !/^(ch|py)_[A-Za-z0-9]+$/.test(chargeId)
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_CHARGE_MISSING"
    );
  }

  const charge = await stripe.charges.retrieve(
    chargeId
  );

  if (
    charge.id !== chargeId ||
    charge.payment_intent !== intent.id ||
    charge.livemode !== false ||
    charge.status !== "succeeded" ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.amount !== booking.total_price_cents ||
    charge.amount_captured !== booking.total_price_cents ||
    charge.currency !== booking.currency ||
    charge.refunded !== false ||
    charge.amount_refunded !== 0 ||
    charge.disputed !== false ||
    charge.transfer_data != null ||
    charge.on_behalf_of != null ||
    charge.application_fee != null
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_CHARGE_REVIEW_REQUIRED"
    );
  }

  /*
   * Bestaande legacy-bevestigingsfunctie.
   *
   * Een false-resultaat niet meer als succesvolle
   * betalingsverwerking beschouwen.
   */

  const { data: confirmed, error } =
    await supabaseAdmin.rpc(
      "confirm_paid_booking",
      {
        p_booking_id: bookingId,
        p_checkout_session_id: currentSession.id,
        p_payment_intent_id: paymentIntentId,
      }
    );

  if (error || confirmed !== true) {
    throw new Error(
      "LEGACY_CHECKOUT_CONFIRMATION_NOT_APPLIED"
    );
  }

  /*
   * Controleer de werkelijk opgeslagen betalingsrelatie.
   */

  const {
    data: storedBooking,
    error: storedBookingError,
  } = await supabaseAdmin
    .from("bookings")
    .select(`
      id,
      status,
      paid_at,
      stripe_checkout_session_id,
      stripe_payment_intent_id
    `)
    .eq("id", bookingId)
    .maybeSingle();

  if (
    storedBookingError ||
    !storedBooking ||
    storedBooking.paid_at === null ||
    storedBooking.stripe_checkout_session_id !==
      currentSession.id ||
    storedBooking.stripe_payment_intent_id !==
      paymentIntentId ||
    ![
      "confirmed",
      "completed",
      "cancelled",
      "refund_pending",
      "refunded",
    ].includes(storedBooking.status)
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_STORED_RESULT_MISMATCH"
    );
  }

  console.info(
    "Gowtrain bestaande Checkout-betaling verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      outcome: "legacy_confirmed",
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Checkout-events verdelen                                                    */
/* -------------------------------------------------------------------------- */

async function processCheckoutSessionEvent(
  event: Stripe.Event,
  session: Stripe.Checkout.Session
): Promise<void> {
  assertPlatformTestEvent(event);

  if (
    !SESSION_PATTERN.test(session.id) ||
    session.id.length > 255 ||
    session.livemode !== false
  ) {
    throw new Error(
      "CHECKOUT_WEBHOOK_SESSION_INVALID"
    );
  }

  const metadata = session.metadata ?? {};

  const packageId =
    metadata.package_id?.trim() || null;

  const bookingId =
    metadata.gowtrain_booking_id?.trim() || null;

  const attemptId =
    metadata.gowtrain_single_payment_attempt_id?.trim() ||
    null;

  const channel =
    metadata.gowtrain_payment_channel?.trim() || null;

  const packageCheckout =
    metadata.booking_type === "package" ||
    packageId !== null;

  const paymentExpected =
    session.payment_status === "paid" ||
    event.type ===
      "checkout.session.async_payment_succeeded";

  /*
   * 1. Lespakketten.
   */

  if (packageCheckout) {
    if (attemptId || channel === "embedded") {
      throw new Error(
        "PACKAGE_CHECKOUT_SINGLE_PAYMENT_CONFLICT"
      );
    }

    if (
      event.type === "checkout.session.expired" ||
      event.type ===
        "checkout.session.async_payment_failed"
    ) {
      /*
       * Bestaande pakketworkers behandelen de werkelijke
       * financiële afsluiting en het herstel.
       */

      console.info(
        "Gowtrain pakketcheckout vereist statuscontrole.",
        {
          revision: WEBHOOK_REVISION,
          eventType: event.type,
        }
      );

      return;
    }

    if (!paymentExpected) {
      return;
    }

    await confirmPaidPackageSession(session);

    return;
  }

  /*
   * 2. Nieuwe Embedded Checkout voor losse trainingen.
   */

  if (attemptId || channel === "embedded") {
    if (
      !attemptId ||
      !bookingId ||
      !isUuid(attemptId) ||
      !isUuid(bookingId) ||
      channel !== "embedded"
    ) {
      throw new Error(
        "EMBEDDED_CHECKOUT_METADATA_INVALID"
      );
    }

    await processEmbeddedPayment(
      session.id,
      attemptId,
      bookingId,
      paymentExpected
    );

    return;
  }

  /*
   * 3. Controleer een eventueel reeds opgeslagen
   * Embedded-sessieverband als metadata ontbreekt.
   */

  const {
    data: linkedAttempt,
    error: linkedAttemptError,
  } = await supabaseAdmin
    .from("single_lesson_payment_attempts")
    .select("id, booking_id, channel")
    .eq("stripe_checkout_session_id", session.id)
    .maybeSingle();

  if (linkedAttemptError) {
    throw new Error(
      "CHECKOUT_WEBHOOK_LINK_LOOKUP_FAILED"
    );
  }

  if (linkedAttempt) {
    if (
      linkedAttempt.channel !== "embedded" ||
      !isUuid(linkedAttempt.id) ||
      !isUuid(linkedAttempt.booking_id)
    ) {
      throw new Error(
        "CHECKOUT_WEBHOOK_LINK_CONTEXT_INVALID"
      );
    }

    await processEmbeddedPayment(
      session.id,
      linkedAttempt.id,
      linkedAttempt.booking_id,
      paymentExpected
    );

    return;
  }

  /*
   * 4. Oude Hosted / Embedded Checkout.
   */

  if (!bookingId) {
    if (paymentExpected) {
      throw new Error(
        "CHECKOUT_PAID_SESSION_BOOKING_MISSING"
      );
    }

    return;
  }

  if (!isUuid(bookingId)) {
    throw new Error(
      "CHECKOUT_WEBHOOK_BOOKING_ID_INVALID"
    );
  }

  if (
    event.type === "checkout.session.expired" ||
    event.type ===
      "checkout.session.async_payment_failed"
  ) {
    /*
     * Alleen signaleren. Nooit rechtstreeks een bestaande
     * reservering vrijgeven op basis van dit event.
     */

    console.info(
      "Gowtrain bestaande Checkout vereist controle.",
      {
        revision: WEBHOOK_REVISION,
        eventType: event.type,
      }
    );

    return;
  }

  if (!paymentExpected) {
    return;
  }

  await confirmLegacyCheckoutSession(
    session,
    bookingId
  );
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent-events verdelen                                               */
/* -------------------------------------------------------------------------- */

async function processSucceededPaymentIntent(
  event: Stripe.Event,
  paymentIntent: Stripe.PaymentIntent
): Promise<void> {
  const metadata = paymentIntent.metadata ?? {};

  const attemptId =
    metadata.gowtrain_single_payment_attempt_id?.trim() ||
    null;

  const bookingId =
    metadata.gowtrain_booking_id?.trim() || null;

  const channel =
    metadata.gowtrain_payment_channel?.trim() || null;

  /*
   * Productiebetalingen en connected-accountbetalingen
   * vallen buiten de huidige testimplementatie.
   */

  if (event.livemode || event.account) {
    if (attemptId || channel === "embedded") {
      throw new Error(
        "SINGLE_PAYMENT_UNSUPPORTED_EVENT_CONTEXT"
      );
    }

    return;
  }

  assertPlatformTestEvent(event);

  if (
    paymentIntent.livemode !== false ||
    !/^pi_[A-Za-z0-9]+$/.test(paymentIntent.id)
  ) {
    throw new Error(
      "PAYMENT_INTENT_EVENT_INVALID"
    );
  }

  /*
   * Controleer een eventueel bestaande databasekoppeling.
   */

  const { data: linked, error: linkedError } =
    await supabaseAdmin
      .from("single_lesson_payment_attempts")
      .select(`
        id,
        booking_id,
        channel,
        stripe_checkout_session_id
      `)
      .eq("stripe_payment_intent_id", paymentIntent.id)
      .maybeSingle();

  if (linkedError) {
    throw new Error(
      "PAYMENT_INTENT_ATTEMPT_LOOKUP_FAILED"
    );
  }

  const embeddedPayment =
    channel === "embedded" ||
    linked?.channel === "embedded";

  /*
   * 1. Nieuwe Embedded Checkout.
   *
   * Niet door de native PaymentSheet-helper laten verwerken.
   */

  if (embeddedPayment) {
    if (
      !attemptId ||
      !bookingId ||
      !isUuid(attemptId) ||
      !isUuid(bookingId) ||
      channel !== "embedded"
    ) {
      throw new Error(
        "EMBEDDED_INTENT_METADATA_INVALID"
      );
    }

    if (
      linked &&
      (
        linked.id !== attemptId ||
        linked.booking_id !== bookingId ||
        linked.channel !== "embedded"
      )
    ) {
      throw new Error(
        "EMBEDDED_INTENT_LINK_CONFLICT"
      );
    }

    const { data: attempt, error: attemptError } =
      await supabaseAdmin
        .from("single_lesson_payment_attempts")
        .select(`
          id,
          booking_id,
          channel,
          stripe_livemode,
          stripe_checkout_session_id,
          stripe_payment_intent_id
        `)
        .eq("id", attemptId)
        .maybeSingle();

    if (
      attemptError ||
      !attempt ||
      attempt.booking_id !== bookingId ||
      attempt.channel !== "embedded" ||
      attempt.stripe_livemode !== false ||
      (
        attempt.stripe_payment_intent_id !== null &&
        attempt.stripe_payment_intent_id !==
          paymentIntent.id
      )
    ) {
      throw new Error(
        "EMBEDDED_INTENT_ATTEMPT_INVALID"
      );
    }

    let sessionId =
      attempt.stripe_checkout_session_id as string | null;

    /*
     * Herstel wanneer de oorspronkelijke Stripe-sessie
     * na aanmaak nog niet in Supabase is gekoppeld.
     */

    if (!sessionId) {
      const sessions =
        await stripe.checkout.sessions.list({
          payment_intent: paymentIntent.id,
          limit: 2,
        });

      if (
        sessions.has_more ||
        sessions.data.length !== 1
      ) {
        throw new Error(
          "EMBEDDED_INTENT_SESSION_NOT_UNIQUE"
        );
      }

      const matchedSession = sessions.data[0];

      if (
        matchedSession.livemode !== false ||
        matchedSession.metadata
          ?.gowtrain_single_payment_attempt_id !==
            attemptId ||
        matchedSession.metadata?.gowtrain_booking_id !==
          bookingId ||
        matchedSession.metadata
          ?.gowtrain_payment_channel !== "embedded"
      ) {
        throw new Error(
          "EMBEDDED_INTENT_SESSION_CONTEXT_INVALID"
        );
      }

      sessionId = matchedSession.id;
    }

    /*
     * De Stripe-sessie moet aantoonbaar bij deze
     * specifieke PaymentIntent horen.
     */

    const session =
      await stripe.checkout.sessions.retrieve(
        sessionId
      );

    const sessionIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? null;

    if (
      session.id !== sessionId ||
      sessionIntentId !== paymentIntent.id ||
      session.livemode !== false
    ) {
      throw new Error(
        "EMBEDDED_INTENT_SESSION_LINK_MISMATCH"
      );
    }

    await processEmbeddedPayment(
      sessionId,
      attemptId,
      bookingId,
      true
    );

    return;
  }

  /*
   * 2. Native PaymentSheet.
   */

  if (
    channel !== null &&
    channel !== "paymentsheet"
  ) {
    throw new Error(
      "SINGLE_PAYMENT_CHANNEL_UNSUPPORTED"
    );
  }

  /*
   * Bestaande Checkout- en pakketbetalingen zonder
   * nieuwe losse betaalregistratie worden via de
   * checkout.session-events afgehandeld.
   */

  const result = await syncSingleLessonPayment(
    paymentIntent.id
  );

  if (!result.handled) {
    if (attemptId || linked) {
      throw new Error(
        "SINGLE_PAYMENT_EVENT_NOT_RECONCILED"
      );
    }

    return;
  }

  if (
    attemptId &&
    result.attemptId !== attemptId
  ) {
    throw new Error(
      "SINGLE_PAYMENT_EVENT_ATTEMPT_MISMATCH"
    );
  }

  if (
    bookingId &&
    result.bookingId !== bookingId
  ) {
    throw new Error(
      "SINGLE_PAYMENT_EVENT_BOOKING_MISMATCH"
    );
  }

  if (result.outcome === "not_succeeded") {
    throw new Error(
      "SINGLE_PAYMENT_SUCCESS_NOT_CONFIRMED"
    );
  }

  if (result.outcome === "needs_review") {
    console.warn(
      "Gowtrain native betaling vereist beoordeling.",
      {
        revision: WEBHOOK_REVISION,
        reviewCode: result.reviewCode,
      }
    );

    return;
  }

  console.info(
    "Gowtrain native betaling verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      outcome: result.outcome,
      bookingStatus: result.bookingStatus,
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Stripe-terugbetalingen                                                      */
/* -------------------------------------------------------------------------- */

async function processStripeRefundEvent(
  refund: Stripe.Refund
): Promise<void> {
  const result = await syncStripeRefund(refund.id);

  if (result.handled) {
    return;
  }

  console.warn(
    "Gowtrain refund niet automatisch administratief verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      reason: "NO_GOWTRAIN_REFUND_REQUEST_METADATA",
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Centrale Stripe-webhook                                                     */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  const signature = request.headers.get(
    "stripe-signature"
  );

  if (!signature) {
    return jsonResponse(
      {
        error: "Stripe-signature ontbreekt.",
      },
      400
    );
  }

  let event: Stripe.Event;

  try {
    /*
     * De oorspronkelijke, ongewijzigde requestbody
     * gebruiken voor Stripe-handtekeningcontrole.
     */

    const rawBody = await request.text();

    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      stripeWebhookSecret
    );
  } catch {
    console.error(
      "Gowtrain Stripe-webhookhandtekening niet bevestigd.",
      {
        revision: WEBHOOK_REVISION,
      }
    );

    return jsonResponse(
      {
        error: "Webhook-signature is ongeldig.",
      },
      400
    );
  }

  try {
    switch (event.type) {
      /*
       * Stripe Connect.
       */

      case "account.updated": {
        const account =
          event.data.object as Stripe.Account;

        await syncTrainerStripeStatus(account);

        break;
      }

      /*
       * Native en Embedded PaymentIntents.
       */

      case "payment_intent.succeeded": {
        const paymentIntent =
          event.data.object as Stripe.PaymentIntent;

        await processSucceededPaymentIntent(
          event,
          paymentIntent
        );

        break;
      }

      /*
       * Reguliere en vertraagde Checkout-betalingen.
       */

      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired": {
        const session =
          event.data.object as Stripe.Checkout.Session;

        await processCheckoutSessionEvent(
          event,
          session
        );

        break;
      }

      /*
       * Refundadministratie.
       */

      case "refund.created":
      case "refund.updated":
      case "refund.failed": {
        const refund =
          event.data.object as Stripe.Refund;

        await processStripeRefundEvent(refund);

        break;
      }

      case "charge.refunded": {
        const charge =
          event.data.object as Stripe.Charge;

        /*
         * Aanvullende verwerking.
         * Individuele refund-events blijven leidend.
         */

        for (const refund of charge.refunds?.data ?? []) {
          await processStripeRefundEvent(refund);
        }

        break;
      }

      default: {
        /*
         * Niet-gebruikte Stripe-events vereisen geen
         * administratieve wijzigingen.
         */

        break;
      }
    }

    return jsonResponse({
      received: true,
    });
  } catch {
    /*
     * Geen volledige Stripe-objecten, persoonsgegevens,
     * tokens of databasefouten registreren.
     *
     * HTTP 500 maakt een nieuwe Stripe-webhookpoging
     * mogelijk wanneer verwerking niet bevestigd is.
     */

    console.error(
      "Gowtrain Stripe-webhookverwerking niet bevestigd.",
      {
        revision: WEBHOOK_REVISION,
        eventId: event.id,
        eventType: event.type,
      }
    );

    return jsonResponse(
      {
        error:
          "Webhook kon niet volledig worden verwerkt.",
      },
      500
    );
  }
}