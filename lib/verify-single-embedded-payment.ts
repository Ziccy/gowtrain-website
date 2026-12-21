import "server-only";

import Stripe from "stripe";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN = /^cs_test_[A-Za-z0-9]+$/;
const INTENT_PATTERN = /^pi_[A-Za-z0-9]+$/;
const CHARGE_PATTERN = /^(ch|py)_[A-Za-z0-9]+$/;

type SupportedCaptureMethod =
  | "automatic"
  | "automatic_async";

type EmbeddedPaymentAttempt = {
  id: string;
  booking_id: string;
  player_id: string;
  trainer_id: string;
  slot_id: string;

  channel: string;
  status: string;

  amount_cents: number;
  currency: string;
  participant_count: number;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;

  stripe_session_expires_at: string | null;
  first_stripe_request_at: string | null;

  reservation_expires_at: string;
  starts_at: string;

  stripe_idempotency_key: string;
  stripe_create_parameters: unknown;

  payment_verified_at: string | null;
  booking_confirmed_at: string | null;
  cancellation_verified_at: string | null;

  review_code: string | null;
};

type EmbeddedSessionEvidence = {
  id: string;
  object: "checkout.session";
  mode: "payment";
  ui_mode: "embedded_page";
  livemode: false;
  status: "complete";
  payment_status: "paid";
  amount_total: number;
  currency: string;
  expires_at: number;
  payment_intent: string;
  metadata: Record<string, string>;
};

type EmbeddedIntentEvidence = {
  id: string;
  object: "payment_intent";
  status: "succeeded";
  livemode: false;
  amount: number;
  amount_received: number;
  currency: string;
  capture_method: SupportedCaptureMethod;
  latest_charge: string;
  metadata: Record<string, string>;
  transfer_data: null;
  on_behalf_of: null;
  application_fee_amount: null;
};

type EmbeddedChargeEvidence = {
  id: string;
  object: "charge";
  payment_intent: string;
  status: "succeeded";
  livemode: false;
  amount: number;
  amount_captured: number;
  amount_refunded: number;
  currency: string;
  paid: true;
  captured: true;
  refunded: boolean;
  disputed: boolean;
  transfer_data: null;
  on_behalf_of: null;
  application_fee: null;
};

export type VerifiedSingleEmbeddedPayment =
  | {
      handled: false;
    }
  | {
      handled: true;
      attemptId: string;
      bookingId: string;
      sessionId: string;

      outcome:
        | "open"
        | "expired"
        | "payment_pending"
        | "requires_review";

      reason: string;
    }
  | {
      handled: true;
      attemptId: string;
      bookingId: string;
      sessionId: string;

      outcome: "payment_verified";

      checkoutSession: EmbeddedSessionEvidence;
      paymentIntent: EmbeddedIntentEvidence;
      charge: EmbeddedChargeEvidence;

      requiresFinancialReview: boolean;
    };

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function verificationError(code: string): never {
  console.error(
    "Gowtrain Embedded-betalingsverificatie mislukt.",
    {
      revision: "embedded-verification-v2",
      code,
    }
  );

  throw new Error(code);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_CONFIGURATION_MISSING"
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

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function isSupportedCaptureMethod(
  value: unknown
): value is SupportedCaptureMethod {
  return (
    value === "automatic" ||
    value === "automatic_async"
  );
}

function metadataMatches(
  actual: unknown,
  expected: Record<string, string>
): boolean {
  if (!isObject(actual)) {
    return false;
  }

  if (
    Object.keys(actual).length !==
    Object.keys(expected).length
  ) {
    return false;
  }

  return Object.entries(expected).every(
    ([key, value]) => actual[key] === value
  );
}

function expectedMetadata(
  attempt: EmbeddedPaymentAttempt
): Record<string, string> {
  return {
    gowtrain_single_payment_attempt_id: attempt.id,
    gowtrain_booking_id: attempt.booking_id,
    gowtrain_trainer_id: attempt.trainer_id,
    gowtrain_funds_flow: "separate_transfers_v1",
    gowtrain_payment_channel: "embedded",
    booking_type: "single_slot",
  };
}

/* -------------------------------------------------------------------------- */
/* Betaalpoging vanuit de database ophalen                                      */
/* -------------------------------------------------------------------------- */

async function readEmbeddedAttempt(
  admin: SupabaseClient,
  attemptId: string
): Promise<EmbeddedPaymentAttempt> {
  const { data, error } = await admin
    .from("single_lesson_payment_attempts")
    .select(`
      id,
      booking_id,
      player_id,
      trainer_id,
      slot_id,
      channel,
      status,
      amount_cents,
      currency,
      participant_count,
      stripe_livemode,
      funds_flow,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_charge_id,
      stripe_session_expires_at,
      first_stripe_request_at,
      reservation_expires_at,
      starts_at,
      stripe_idempotency_key,
      stripe_create_parameters,
      payment_verified_at,
      booking_confirmed_at,
      cancellation_verified_at,
      review_code
    `)
    .eq("id", attemptId)
    .maybeSingle();

  if (error || !data) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_ATTEMPT_MISSING"
    );
  }

  if (
    data.id !== attemptId ||
    !isUuid(data.booking_id) ||
    !isUuid(data.player_id) ||
    !isUuid(data.trainer_id) ||
    !isUuid(data.slot_id) ||
    data.channel !== "embedded" ||
    data.stripe_livemode !== false ||
    data.funds_flow !== "separate_transfers_v1" ||
    data.currency !== "eur" ||
    !Number.isSafeInteger(data.amount_cents) ||
    data.amount_cents <= 0 ||
    !Number.isSafeInteger(data.participant_count) ||
    data.participant_count < 1 ||
    data.participant_count > 4 ||
    !validTime(data.starts_at) ||
    !validTime(data.reservation_expires_at) ||
    !validTime(data.stripe_session_expires_at) ||
    !validTime(data.first_stripe_request_at) ||
    !isObject(data.stripe_create_parameters) ||
    data.stripe_idempotency_key !==
      `gowtrain-single-payment/${data.id}`
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_ATTEMPT_INVALID"
    );
  }

  return data as EmbeddedPaymentAttempt;
}

/* -------------------------------------------------------------------------- */
/* Oorspronkelijke Stripe-aanmaakparameters controleren                         */
/* -------------------------------------------------------------------------- */

function validateStoredParameters(
  attempt: EmbeddedPaymentAttempt
): void {
  const parameters = attempt.stripe_create_parameters;

  if (
    !isObject(parameters) ||
    !validTime(attempt.stripe_session_expires_at)
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_PARAMETERS_MISSING"
    );
  }

  const metadata = expectedMetadata(attempt);

  const paymentIntentData =
    parameters.payment_intent_data;

  const lineItems = parameters.line_items;
  const methods = parameters.payment_method_types;

  if (
    parameters.mode !== "payment" ||
    parameters.ui_mode !== "embedded_page" ||
    parameters.expires_at !==
      Math.floor(
        Date.parse(attempt.stripe_session_expires_at) /
          1000
      ) ||
    !metadataMatches(parameters.metadata, metadata) ||
    !isObject(paymentIntentData) ||
    !metadataMatches(
      paymentIntentData.metadata,
      metadata
    ) ||
    Object.keys(paymentIntentData).length !== 1 ||
    !Array.isArray(methods) ||
    methods.length !== 2 ||
    !methods.includes("card") ||
    !methods.includes("ideal") ||
    !Array.isArray(lineItems) ||
    lineItems.length !== 1 ||
    !isObject(lineItems[0])
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_PARAMETERS_MISMATCH"
    );
  }

  const line = lineItems[0];

  if (
    line.quantity !== 1 ||
    !isObject(line.price_data) ||
    line.price_data.unit_amount !==
      attempt.amount_cents ||
    line.price_data.currency !== attempt.currency
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_STORED_PRICE_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Actuele Checkout Session controleren                                        */
/* -------------------------------------------------------------------------- */

function validateSession(
  session: Stripe.Checkout.Session,
  attempt: EmbeddedPaymentAttempt
): void {
  if (
    !validTime(attempt.stripe_session_expires_at) ||
    !SESSION_PATTERN.test(session.id) ||
    session.id.length > 255 ||
    session.object !== "checkout.session" ||
    session.livemode !== false ||
    session.mode !== "payment" ||
    session.ui_mode !== "embedded_page" ||
    session.currency !== attempt.currency ||
    session.amount_total !== attempt.amount_cents ||
    session.expires_at !==
      Math.floor(
        Date.parse(attempt.stripe_session_expires_at) /
          1000
      ) ||
    !metadataMatches(
      session.metadata,
      expectedMetadata(attempt)
    )
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_SESSION_MISMATCH"
    );
  }

  if (
    attempt.stripe_checkout_session_id !== null &&
    attempt.stripe_checkout_session_id !== session.id
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_SESSION_LINK_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Actuele PaymentIntent controleren                                           */
/* -------------------------------------------------------------------------- */

function validatePaymentIntent(
  intent: Stripe.PaymentIntent,
  intentId: string,
  attempt: EmbeddedPaymentAttempt
): SupportedCaptureMethod {
  /*
   * LIVE-017 / LIVE-089
   *
   * Stripe Checkout ondersteunt zowel automatic
   * als automatic_async.
   *
   * Handmatige capture blijft uitgesloten.
   * Het daadwerkelijk ontvangen en geïncasseerde
   * bedrag wordt afzonderlijk gecontroleerd.
   */

  if (
    !isSupportedCaptureMethod(
      intent.capture_method
    )
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_CAPTURE_UNSUPPORTED"
    );
  }

  if (
    intent.id !== intentId ||
    intent.object !== "payment_intent" ||
    intent.livemode !== false ||
    intent.amount !== attempt.amount_cents ||
    intent.currency !== attempt.currency ||
    intent.transfer_data != null ||
    intent.on_behalf_of != null ||
    intent.application_fee_amount != null ||
    !metadataMatches(
      intent.metadata,
      expectedMetadata(attempt)
    )
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_INTENT_MISMATCH"
    );
  }

  if (
    attempt.stripe_payment_intent_id !== null &&
    attempt.stripe_payment_intent_id !== intent.id
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_INTENT_LINK_MISMATCH"
    );
  }

  return intent.capture_method;
}

/* -------------------------------------------------------------------------- */
/* Werkelijke Stripe Charge controleren                                        */
/* -------------------------------------------------------------------------- */

function validateCharge(
  charge: Stripe.Charge,
  intent: Stripe.PaymentIntent,
  chargeId: string,
  attempt: EmbeddedPaymentAttempt
): void {
  if (
    charge.id !== chargeId ||
    charge.object !== "charge" ||
    charge.payment_intent !== intent.id ||
    charge.livemode !== false ||
    charge.status !== "succeeded" ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.amount !== attempt.amount_cents ||
    charge.amount_captured !== attempt.amount_cents ||
    charge.currency !== attempt.currency ||
    !Number.isSafeInteger(charge.amount_refunded) ||
    charge.amount_refunded < 0 ||
    charge.amount_refunded > attempt.amount_cents ||
    typeof charge.refunded !== "boolean" ||
    typeof charge.disputed !== "boolean" ||
    charge.transfer_data != null ||
    charge.on_behalf_of != null ||
    charge.application_fee != null
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_CHARGE_MISMATCH"
    );
  }

  if (
    attempt.stripe_charge_id !== null &&
    attempt.stripe_charge_id !== charge.id
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_CHARGE_LINK_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Centrale verificatiefunctie                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Uitsluitend server-side gebruiken.
 *
 * Deze helper:
 * - haalt actuele gegevens rechtstreeks bij Stripe op;
 * - ondersteunt automatic en automatic_async;
 * - controleert de werkelijk ontvangen betaling;
 * - maakt geen nieuwe betalingen aan;
 * - wijzigt geen boekingen of reserveringen;
 * - start geen refunds of trainertransfers;
 * - retourneert geen client secrets.
 */

export async function verifySingleEmbeddedPayment(
  checkoutSessionId: string
): Promise<VerifiedSingleEmbeddedPayment> {
  if (
    typeof checkoutSessionId !== "string" ||
    !SESSION_PATTERN.test(checkoutSessionId) ||
    checkoutSessionId.length > 255
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_SESSION_ID_INVALID"
    );
  }

  const stripeKey = requiredEnv("STRIPE_SECRET_KEY");

  if (
    !stripeKey.startsWith("sk_test_") &&
    !stripeKey.startsWith("rk_test_")
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_TEST_MODE_REQUIRED"
    );
  }

  const stripe = new Stripe(stripeKey, {
    timeout: 20_000,
    maxNetworkRetries: 0,
  });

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
   * 1. Controleer de bestaande registratie.
   */

  const {
    data: linkedAttempt,
    error: linkedError,
  } = await admin
    .from("single_lesson_payment_attempts")
    .select("id, channel")
    .eq(
      "stripe_checkout_session_id",
      checkoutSessionId
    )
    .maybeSingle();

  if (linkedError) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_LINK_LOOKUP_FAILED"
    );
  }

  /*
   * 2. Actuele Checkout Session ophalen.
   */

  let session: Stripe.Checkout.Session;

  try {
    session = await stripe.checkout.sessions.retrieve(
      checkoutSessionId
    );
  } catch {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_SESSION_LOOKUP_FAILED"
    );
  }

  if (
    session.id !== checkoutSessionId ||
    session.livemode !== false
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_SESSION_IDENTITY_MISMATCH"
    );
  }

  const metadataAttemptId =
    session.metadata?.gowtrain_single_payment_attempt_id;

  const metadataChannel =
    session.metadata?.gowtrain_payment_channel;

  /*
   * 3. Andere betaalroutes niet overnemen.
   */

  if (!metadataAttemptId) {
    if (
      linkedAttempt ||
      metadataChannel === "embedded"
    ) {
      verificationError(
        "SINGLE_EMBEDDED_VERIFY_METADATA_MISSING"
      );
    }

    return {
      handled: false,
    };
  }

  if (
    !isUuid(metadataAttemptId) ||
    metadataAttemptId !== metadataAttemptId.toLowerCase()
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_METADATA_INVALID"
    );
  }

  if (metadataChannel !== "embedded") {
    if (linkedAttempt?.channel === "embedded") {
      verificationError(
        "SINGLE_EMBEDDED_VERIFY_CHANNEL_MISMATCH"
      );
    }

    return {
      handled: false,
    };
  }

  if (
    linkedAttempt &&
    (
      linkedAttempt.id !== metadataAttemptId ||
      linkedAttempt.channel !== "embedded"
    )
  ) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_LINK_CONFLICT"
    );
  }

  /*
   * 4. Betaalpoging en voorbereiding controleren.
   */

  const attempt = await readEmbeddedAttempt(
    admin,
    metadataAttemptId
  );

  validateStoredParameters(attempt);
  validateSession(session, attempt);

  const baseResult = {
    handled: true as const,
    attemptId: attempt.id,
    bookingId: attempt.booking_id,
    sessionId: session.id,
  };

  const intentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

  /*
   * 5. Checkout zonder PaymentIntent.
   */

  if (!intentId) {
    if (
      session.payment_status === "paid" ||
      attempt.stripe_payment_intent_id !== null ||
      attempt.stripe_charge_id !== null ||
      attempt.payment_verified_at !== null ||
      attempt.booking_confirmed_at !== null
    ) {
      return {
        ...baseResult,
        outcome: "requires_review",
        reason: "PAYMENT_INTENT_REFERENCE_MISSING",
      };
    }

    if (
      session.status === "expired" &&
      session.payment_status === "unpaid"
    ) {
      return {
        ...baseResult,
        outcome: "expired",
        reason: "SESSION_EXPIRED_WITHOUT_INTENT",
      };
    }

    if (
      session.status === "open" &&
      session.payment_status === "unpaid"
    ) {
      return {
        ...baseResult,
        outcome: "open",
        reason: "SESSION_OPEN_WITHOUT_INTENT",
      };
    }

    return {
      ...baseResult,
      outcome: "requires_review",
      reason: "SESSION_WITHOUT_INTENT_UNCERTAIN",
    };
  }

  if (!INTENT_PATTERN.test(intentId)) {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_INTENT_ID_INVALID"
    );
  }

  /*
   * 6. Actuele PaymentIntent ophalen.
   */

  let intent: Stripe.PaymentIntent;

  try {
    intent = await stripe.paymentIntents.retrieve(
      intentId
    );
  } catch {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_INTENT_LOOKUP_FAILED"
    );
  }

  const captureMethod = validatePaymentIntent(
    intent,
    intentId,
    attempt
  );

  /*
   * 7. Niet-definitieve betalingsuitkomsten.
   */

  if (intent.status !== "succeeded") {
    if (
      session.payment_status === "paid" ||
      intent.amount_received !== 0 ||
      attempt.payment_verified_at !== null ||
      attempt.booking_confirmed_at !== null
    ) {
      return {
        ...baseResult,
        outcome: "requires_review",
        reason: "PAYMENT_STATUS_CONFLICT",
      };
    }

    if (
      intent.status === "processing" ||
      intent.status === "requires_action"
    ) {
      return {
        ...baseResult,
        outcome: "payment_pending",
        reason: "PAYMENT_PROCESSING",
      };
    }

    if (intent.status === "requires_capture") {
      return {
        ...baseResult,
        outcome: "requires_review",
        reason: "PAYMENT_CAPTURE_REQUIRED",
      };
    }

    if (
      intent.status === "canceled" &&
      session.status === "expired" &&
      session.payment_status === "unpaid"
    ) {
      return {
        ...baseResult,
        outcome: "expired",
        reason: "SESSION_AND_INTENT_CLOSED",
      };
    }

    if (
      session.status === "open" &&
      session.payment_status === "unpaid" &&
      (
        intent.status === "requires_payment_method" ||
        intent.status === "requires_confirmation"
      )
    ) {
      return {
        ...baseResult,
        outcome: "open",
        reason: "SESSION_OPEN_UNPAID",
      };
    }

    return {
      ...baseResult,
      outcome: "requires_review",
      reason: "UNCONFIRMED_PAYMENT_OUTCOME",
    };
  }

  /*
   * 8. Checkout en PaymentIntent moeten beide
   * de succesvolle betaling bevestigen.
   */

  if (
    session.status !== "complete" ||
    session.payment_status !== "paid" ||
    session.amount_total !== attempt.amount_cents ||
    intent.amount_received !== attempt.amount_cents
  ) {
    return {
      ...baseResult,
      outcome: "requires_review",
      reason: "SUCCEEDED_PAYMENT_SESSION_MISMATCH",
    };
  }

  const chargeId =
    typeof intent.latest_charge === "string"
      ? intent.latest_charge
      : intent.latest_charge?.id ?? null;

  if (!chargeId || !CHARGE_PATTERN.test(chargeId)) {
    return {
      ...baseResult,
      outcome: "requires_review",
      reason: "PAYMENT_CHARGE_MISSING",
    };
  }

  /*
   * 9. Werkelijke Stripe Charge ophalen.
   */

  let charge: Stripe.Charge;

  try {
    charge = await stripe.charges.retrieve(chargeId);
  } catch {
    verificationError(
      "SINGLE_EMBEDDED_VERIFY_CHARGE_LOOKUP_FAILED"
    );
  }

  validateCharge(
    charge,
    intent,
    chargeId,
    attempt
  );

  const requiresFinancialReview =
    charge.refunded ||
    charge.amount_refunded !== 0 ||
    charge.disputed ||
    attempt.status === "needs_review" ||
    attempt.status === "cancelled" ||
    attempt.cancellation_verified_at !== null ||
    attempt.review_code !== null;

  /*
   * 10. Financieel bewijs samenstellen.
   *
   * De werkelijke capture_method wordt doorgegeven.
   * Geen vaste of gesimuleerde capture_method gebruiken.
   */

  return {
    ...baseResult,

    outcome: "payment_verified",

    requiresFinancialReview,

    checkoutSession: {
      id: session.id,
      object: "checkout.session",
      mode: "payment",
      ui_mode: "embedded_page",
      livemode: false,
      status: "complete",
      payment_status: "paid",
      amount_total: session.amount_total,
      currency: attempt.currency,
      expires_at: session.expires_at,
      payment_intent: intent.id,
      metadata: expectedMetadata(attempt),
    },

    paymentIntent: {
      id: intent.id,
      object: "payment_intent",
      status: "succeeded",
      livemode: false,
      amount: intent.amount,
      amount_received: intent.amount_received,
      currency: intent.currency,

      capture_method: captureMethod,

      latest_charge: charge.id,
      metadata: expectedMetadata(attempt),
      transfer_data: null,
      on_behalf_of: null,
      application_fee_amount: null,
    },

    charge: {
      id: charge.id,
      object: "charge",
      payment_intent: intent.id,
      status: "succeeded",
      livemode: false,
      amount: charge.amount,
      amount_captured: charge.amount_captured,
      amount_refunded: charge.amount_refunded,
      currency: charge.currency,
      paid: true,
      captured: true,
      refunded: charge.refunded,
      disputed: charge.disputed,
      transfer_data: null,
      on_behalf_of: null,
      application_fee: null,
    },
  };
}