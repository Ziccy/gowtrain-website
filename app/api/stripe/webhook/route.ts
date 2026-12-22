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

import {
  syncNativePackagePayment,
} from "@/lib/sync-native-package-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const WEBHOOK_REVISION = "gowtrain-stripe-webhook-v4";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN = /^cs_test_[A-Za-z0-9]+$/;

const INTENT_PATTERN = /^pi_[A-Za-z0-9]+$/;

/* -------------------------------------------------------------------------- */
/* Algemene configuratie                                                       */
/* -------------------------------------------------------------------------- */

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "STRIPE_WEBHOOK_CONFIGURATION_MISSING"
    );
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
      "X-Gowtrain-Webhook-Revision":
        WEBHOOK_REVISION,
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
  const {
    data: trainer,
    error: trainerError,
  } = await supabaseAdmin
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
        revision: WEBHOOK_REVISION,
        reason: "NO_STORED_ACCOUNT_LINK",
      }
    );

    return;
  }

  /*
   * Accounts v2 hebben een afzonderlijke
   * statusverwerking.
   */

  if (
    trainer.stripe_account_api === "accounts_v2"
  ) {
    return;
  }

  const account = await stripe.accounts.retrieve(
    eventAccount.id
  );

  if (
    account.id !== trainer.stripe_account_id ||
    account.type !== "express" ||
    account.metadata?.gowtrain_trainer_id !==
      trainer.id
  ) {
    throw new Error(
      "CONNECT_ACCOUNT_CONTEXT_MISMATCH"
    );
  }

  const onboardingComplete =
    account.details_submitted === true &&
    account.payouts_enabled === true;

  const {
    data: updated,
    error: updateError,
  } = await supabaseAdmin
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
/* Websitebetalingen lespakketten                                              */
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
    "Gowtrain website-pakketaankoop verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      outcome: "package_confirmed",
    }
  );
}

/* -------------------------------------------------------------------------- */
/* GT-011 — Native pakketbetalingen                                            */
/* -------------------------------------------------------------------------- */

async function processNativePackagePayment(
  paymentIntent: Stripe.PaymentIntent,
  attemptId: string,
  packageId: string
): Promise<void> {
  if (
    !isUuid(attemptId) ||
    !isUuid(packageId) ||
    !INTENT_PATTERN.test(paymentIntent.id) ||
    paymentIntent.livemode !== false
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_INPUT_INVALID"
    );
  }

  const metadata = paymentIntent.metadata ?? {};

  /*
   * Een native pakketbetaling mag niet worden
   * verward met een losse training of Checkout.
   */

  if (
    metadata.gowtrain_package_payment_attempt_id !==
      attemptId ||
    metadata.gowtrain_package_id !== packageId ||
    metadata.gowtrain_booking_type !== "package" ||
    metadata.gowtrain_payment_channel !==
      "paymentsheet" ||
    metadata.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    !isUuid(metadata.gowtrain_trainer_id) ||
    !isUuid(metadata.gowtrain_player_id) ||
    metadata.gowtrain_single_payment_attempt_id ||
    metadata.gowtrain_checkout_attempt_id ||
    metadata.gowtrain_booking_id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_METADATA_INVALID"
    );
  }

  /*
   * De actuele PaymentIntent en Charge worden
   * opnieuw rechtstreeks bij Stripe opgehaald.
   *
   * Niet uitsluitend vertrouwen op de gegevens
   * uit het ontvangen webhookevent.
   */

  const result = await syncNativePackagePayment(
    paymentIntent.id
  );

  if (!result.handled) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_NOT_RECOGNIZED"
    );
  }

  if (
    result.attemptId !== attemptId ||
    result.packageId !== packageId
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_RESULT_MISMATCH"
    );
  }

  /*
   * Betaling vereist administratieve beoordeling.
   *
   * De synchronisatiehelper moet hiervoor eerst
   * een duurzame registratie hebben opgeslagen.
   */

  if (result.outcome === "needs_review") {
    const {
      data: reviewAttempt,
      error: reviewError,
    } = await supabaseAdmin
      .from("checkout_attempts")
      .select(`
        id,
        package_id,
        checkout_mode,
        status,
        stripe_payment_intent_id,
        stripe_livemode,
        last_error
      `)
      .eq("id", attemptId)
      .eq("package_id", packageId)
      .maybeSingle();

    if (
      reviewError ||
      !reviewAttempt ||
      reviewAttempt.checkout_mode !==
        "paymentsheet" ||
      reviewAttempt.stripe_livemode !== false ||
      reviewAttempt.status !== "review_required" ||
      reviewAttempt.stripe_payment_intent_id !==
        paymentIntent.id ||
      reviewAttempt.last_error !== result.reviewCode
    ) {
      throw new Error(
        "NATIVE_PACKAGE_WEBHOOK_REVIEW_NOT_CONFIRMED"
      );
    }

    console.warn(
      "Gowtrain native pakketbetaling geregistreerd voor beoordeling.",
      {
        revision: WEBHOOK_REVISION,
        outcome: result.outcome,
        reviewCode: result.reviewCode,
      }
    );

    return;
  }

  /*
   * Een geslaagde Stripe-webhook mag niet als
   * succesvol verwerkt worden beschouwd zolang
   * de financiële verificatie nog niet rond is.
   */

  if (
    result.outcome === "not_succeeded" ||
    result.outcome === "payment_pending"
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_SUCCESS_NOT_CONFIRMED"
    );
  }

  if (
    result.outcome !== "applied" &&
    result.outcome !== "already_applied"
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_UNKNOWN_OUTCOME"
    );
  }

  if (
    !result.paymentRecorded ||
    !isUuid(result.purchaseId) ||
    ![5, 8, 10, 12].includes(result.lessonCount) ||
    !Number.isInteger(result.participantCount) ||
    result.participantCount < 1 ||
    result.participantCount > 4 ||
    metadata.gowtrain_participant_count !==
      String(result.participantCount) ||
    metadata.gowtrain_lesson_count !==
      String(result.lessonCount)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_WEBHOOK_CONFIRMATION_INVALID"
    );
  }

  /*
   * LATERE REFUNDS OF BETAALGESCHILLEN
   *
   * Geen bestaande boekingen opnieuw bevestigen.
   * Geen automatische trainertransfer uitvoeren.
   */

  if (result.financialReviewRequired) {
    console.warn(
      "Gowtrain bestaande native pakketaankoop vereist financiële beoordeling.",
      {
        revision: WEBHOOK_REVISION,
        outcome: result.outcome,
        financialReviewRequired: true,
      }
    );

    return;
  }

  console.info(
    "Gowtrain native pakketaankoop verwerkt.",
    {
      revision: WEBHOOK_REVISION,
      outcome: result.outcome,
      lessonCount: result.lessonCount,
      participantCount: result.participantCount,
    }
  );
}

/* -------------------------------------------------------------------------- */
/* Embedded Checkout losse trainingen                                         */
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

  if (paymentExpected) {
    throw new Error(
      "EMBEDDED_WEBHOOK_SUCCESS_NOT_CONFIRMED"
    );
  }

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
   * De automatische worker behandelt de
   * daadwerkelijke reserveringsafsluiting.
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
    !INTENT_PATTERN.test(paymentIntentId)
  ) {
    throw new Error(
      "LEGACY_CHECKOUT_INTENT_MISSING"
    );
  }

  const context = await getSingleLessonPaymentContext(
    supabaseAdmin,
    bookingId
  );

  if (context.registered) {
    throw new Error(
      "LEGACY_CHECKOUT_NEW_PAYMENT_CONFLICT"
    );
  }

  const {
    data: booking,
    error: bookingError,
  } = await supabaseAdmin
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

  const intent =
    await stripe.paymentIntents.retrieve(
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
    metadata.gowtrain_single_payment_attempt_id
      ?.trim() || null;

  const channel =
    metadata.gowtrain_payment_channel?.trim() || null;

  /*
   * Een native pakketaankoop gebruikt geen
   * Stripe Checkout Session.
   */

  if (
    metadata.gowtrain_package_payment_attempt_id ||
    metadata.gowtrain_booking_type === "package"
  ) {
    throw new Error(
      "NATIVE_PACKAGE_UNEXPECTED_CHECKOUT_SESSION"
    );
  }

  const packageCheckout =
    metadata.booking_type === "package" ||
    packageId !== null;

  const paymentExpected =
    session.payment_status === "paid" ||
    event.type ===
      "checkout.session.async_payment_succeeded";

  /*
   * 1. Bestaande websitebetalingen lespakketten.
   */

  if (packageCheckout) {
    if (
      attemptId ||
      channel === "embedded" ||
      channel === "paymentsheet"
    ) {
      throw new Error(
        "PACKAGE_CHECKOUT_SINGLE_PAYMENT_CONFLICT"
      );
    }

    if (
      event.type === "checkout.session.expired" ||
      event.type ===
        "checkout.session.async_payment_failed"
    ) {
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
   * 2. Embedded Checkout losse trainingen.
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
   * 3. Bestaande sessiekoppeling controleren.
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

  const singleAttemptId =
    metadata.gowtrain_single_payment_attempt_id
      ?.trim() || null;

  const nativePackageAttemptId =
    metadata.gowtrain_package_payment_attempt_id
      ?.trim() || null;

  const nativePackageId =
    metadata.gowtrain_package_id?.trim() || null;

  const bookingId =
    metadata.gowtrain_booking_id?.trim() || null;

  const channel =
    metadata.gowtrain_payment_channel?.trim() || null;

  const declaresNativePackage =
    nativePackageAttemptId !== null ||
    nativePackageId !== null ||
    metadata.gowtrain_booking_type === "package";

  /*
   * LIVE-068:
   * Live-betalingen en betalingen op connected
   * accounts vallen buiten deze testimplementatie.
   */

  if (event.livemode || event.account) {
    if (
      singleAttemptId ||
      declaresNativePackage ||
      channel === "embedded"
    ) {
      throw new Error(
        "PAYMENT_UNSUPPORTED_EVENT_CONTEXT"
      );
    }

    return;
  }

  assertPlatformTestEvent(event);

  if (
    paymentIntent.livemode !== false ||
    paymentIntent.status !== "succeeded" ||
    !INTENT_PATTERN.test(paymentIntent.id)
  ) {
    throw new Error(
      "PAYMENT_INTENT_EVENT_INVALID"
    );
  }

  /*
   * Beide potentiële betaalregistraties controleren.
   *
   * Eén PaymentIntent mag niet zowel een pakket
   * als een losse training financieren.
   */

  const [
    singleLinkResult,
    packageLinkResult,
  ] = await Promise.all([
    supabaseAdmin
      .from("single_lesson_payment_attempts")
      .select(`
        id,
        booking_id,
        channel,
        stripe_checkout_session_id
      `)
      .eq(
        "stripe_payment_intent_id",
        paymentIntent.id
      )
      .maybeSingle(),

    supabaseAdmin
      .from("checkout_attempts")
      .select(`
        id,
        package_id,
        booking_id,
        checkout_mode,
        stripe_livemode
      `)
      .eq(
        "stripe_payment_intent_id",
        paymentIntent.id
      )
      .maybeSingle(),
  ]);

  if (
    singleLinkResult.error ||
    packageLinkResult.error
  ) {
    throw new Error(
      "PAYMENT_INTENT_ATTEMPT_LOOKUP_FAILED"
    );
  }

  const linked = singleLinkResult.data;

  const linkedPackage = packageLinkResult.data;

  if (linked && linkedPackage) {
    throw new Error(
      "PAYMENT_INTENT_MULTIPLE_SOURCE_CONFLICT"
    );
  }

  /*
   * 1. GT-011 Native pakketaankoop.
   */

  if (
    declaresNativePackage ||
    linkedPackage?.checkout_mode === "paymentsheet"
  ) {
    if (
      !nativePackageAttemptId ||
      !nativePackageId ||
      !isUuid(nativePackageAttemptId) ||
      !isUuid(nativePackageId) ||
      singleAttemptId ||
      bookingId ||
      linked ||
      channel !== "paymentsheet" ||
      metadata.gowtrain_booking_type !== "package"
    ) {
      throw new Error(
        "NATIVE_PACKAGE_INTENT_METADATA_INVALID"
      );
    }

    if (
      linkedPackage &&
      (
        linkedPackage.id !== nativePackageAttemptId ||
        linkedPackage.package_id !== nativePackageId ||
        linkedPackage.booking_id !== null ||
        linkedPackage.checkout_mode !== "paymentsheet" ||
        linkedPackage.stripe_livemode !== false
      )
    ) {
      throw new Error(
        "NATIVE_PACKAGE_INTENT_LINK_CONFLICT"
      );
    }

    /*
     * De activeringsschakelaar voor nieuwe aankopen
     * wordt hier bewust niet gecontroleerd.
     *
     * Een reeds ontvangen betaling moet ook na het
     * uitschakelen van nieuwe verkopen verwerkt worden.
     */

    await processNativePackagePayment(
      paymentIntent,
      nativePackageAttemptId,
      nativePackageId
    );

    return;
  }

  /*
   * 2. Websitepakketbetalingen.
   *
   * Deze worden via checkout.session-events
   * bevestigd, niet via de native betaalhelper.
   */

  const websitePackage =
    metadata.booking_type === "package" ||
    Boolean(metadata.package_id) ||
    Boolean(metadata.gowtrain_checkout_attempt_id) ||
    Boolean(linkedPackage?.package_id);

  if (websitePackage) {
    if (
      singleAttemptId ||
      linked ||
      channel === "paymentsheet" ||
      channel === "embedded"
    ) {
      throw new Error(
        "WEBSITE_PACKAGE_INTENT_CHANNEL_CONFLICT"
      );
    }

    if (
      linkedPackage &&
      (
        linkedPackage.booking_id !== null ||
        linkedPackage.stripe_livemode !== false ||
        !["hosted", "embedded"].includes(
          linkedPackage.checkout_mode
        )
      )
    ) {
      throw new Error(
        "WEBSITE_PACKAGE_INTENT_CONTEXT_INVALID"
      );
    }

    return;
  }

  /*
   * 3. Embedded Checkout losse training.
   */

  const embeddedPayment =
    channel === "embedded" ||
    linked?.channel === "embedded";

  if (embeddedPayment) {
    if (
      !singleAttemptId ||
      !bookingId ||
      !isUuid(singleAttemptId) ||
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
        linked.id !== singleAttemptId ||
        linked.booking_id !== bookingId ||
        linked.channel !== "embedded"
      )
    ) {
      throw new Error(
        "EMBEDDED_INTENT_LINK_CONFLICT"
      );
    }

    const {
      data: attempt,
      error: attemptError,
    } = await supabaseAdmin
      .from("single_lesson_payment_attempts")
      .select(`
        id,
        booking_id,
        channel,
        stripe_livemode,
        stripe_checkout_session_id,
        stripe_payment_intent_id
      `)
      .eq("id", singleAttemptId)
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
      attempt.stripe_checkout_session_id as
        | string
        | null;

    /*
     * Een ontbrekende Embedded-sessiekoppeling
     * herstellen via de gekoppelde PaymentIntent.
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
            singleAttemptId ||
        matchedSession.metadata
          ?.gowtrain_booking_id !== bookingId ||
        matchedSession.metadata
          ?.gowtrain_payment_channel !== "embedded"
      ) {
        throw new Error(
          "EMBEDDED_INTENT_SESSION_CONTEXT_INVALID"
        );
      }

      sessionId = matchedSession.id;
    }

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
      singleAttemptId,
      bookingId,
      true
    );

    return;
  }

  /*
   * 4. Native PaymentSheet losse training.
   */

  if (
    channel !== null &&
    channel !== "paymentsheet"
  ) {
    throw new Error(
      "SINGLE_PAYMENT_CHANNEL_UNSUPPORTED"
    );
  }

  if (
    linkedPackage &&
    (
      singleAttemptId ||
      channel === "paymentsheet"
    )
  ) {
    throw new Error(
      "SINGLE_PAYMENT_PACKAGE_SOURCE_CONFLICT"
    );
  }

  /*
   * Bestaande Checkout-betalingen zonder nieuwe
   * native registratie houden hun eigen verwerking.
   */

  const result = await syncSingleLessonPayment(
    paymentIntent.id
  );

  if (!result.handled) {
    if (
      singleAttemptId ||
      linked ||
      channel === "paymentsheet"
    ) {
      throw new Error(
        "SINGLE_PAYMENT_EVENT_NOT_RECONCILED"
      );
    }

    return;
  }

  if (
    singleAttemptId &&
    result.attemptId !== singleAttemptId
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
     * Uitsluitend de ongewijzigde requestbody gebruiken
     * voor verificatie van de Stripe-handtekening.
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
       * GT-011:
       *
       * - Native lespakketten.
       * - Native losse trainingen.
       * - Embedded losse trainingen.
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
       * Websitebetalingen.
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

        for (
          const refund of charge.refunds?.data ?? []
        ) {
          await processStripeRefundEvent(refund);
        }

        break;
      }

      default: {
        break;
      }
    }

    return jsonResponse({
      received: true,
    });
  } catch (error: unknown) {
    /*
     * Alleen gecontroleerde technische foutcodes loggen.
     *
     * Geen volledige Stripe-objecten, persoonsgegevens,
     * betaalreferenties of geheime sleutels loggen.
     */

    const diagnosticCode =
      error instanceof Error &&
      /^[A-Z][A-Z0-9_]{2,120}$/.test(error.message)
        ? error.message
        : "STRIPE_WEBHOOK_PROCESSING_FAILED";

    console.error(
      "Gowtrain Stripe-webhookverwerking niet bevestigd.",
      {
        revision: WEBHOOK_REVISION,
        eventId: event.id,
        eventType: event.type,
        code: diagnosticCode,
      }
    );

    /*
     * Stripe mag een onbevestigde verwerking
     * later opnieuw aanbieden.
     */

    return jsonResponse(
      {
        error:
          "Webhook kon niet volledig worden verwerkt.",
      },
      500
    );
  }
}