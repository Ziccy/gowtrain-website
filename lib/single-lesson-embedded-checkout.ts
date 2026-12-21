import "server-only";

import Stripe from "stripe";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN = /^cs_test_[A-Za-z0-9]+$/;

const ALLOWED_RETURN_ORIGINS = new Set([
  "https://www.gowtrain.com",
  "https://gowtrain.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

type EmbeddedCheckoutInput = {
  bookingId: string;
  playerId: string;
  playerEmail: string;
};

type PaymentAttempt = {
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

  player_email: string;

  starts_at: string;
  reservation_expires_at: string;

  stripe_idempotency_key: string;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  stripe_session_expires_at: string | null;

  first_stripe_request_at: string | null;
  payment_verified_at: string | null;
  booking_confirmed_at: string | null;
  cancellation_verified_at: string | null;

  review_code: string | null;
};

type EmbeddedCheckoutResult =
  | {
      state: "ready";
      bookingId: string;
      clientSecret: string;
      amountCents: number;
      currency: string;
      reservationExpiresAt: string;
    }
  | {
      state:
        | "pending"
        | "confirmed"
        | "expired"
        | "needs_review"
        | "changed";
      bookingId: string;
      message: string;
    };

type PreparedCheckout = {
  attemptId: string;
  bookingId: string;
  idempotencyKey: string;

  parameters: Stripe.Checkout.SessionCreateParams;

  reservationExpiresAt: string;
  stripeSessionExpiresAt: string;
  firstStripeRequestAt: string;
};

export class SingleLessonEmbeddedCheckoutError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409
  ) {
    super(message);

    this.name = "SingleLessonEmbeddedCheckoutError";
  }
}

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "SINGLE_EMBEDDED_CONFIGURATION_MISSING"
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

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function sameTime(
  first: unknown,
  second: unknown
): boolean {
  return (
    validTime(first) &&
    validTime(second) &&
    Date.parse(first) === Date.parse(second)
  );
}

function getReturnUrl(): string {
  const url = new URL(
    requiredEnv("NEXT_PUBLIC_APP_URL")
  );

  if (
    url.username ||
    url.password ||
    !ALLOWED_RETURN_ORIGINS.has(url.origin)
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_RETURN_URL_INVALID"
    );
  }

  const local =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1";

  if (local && process.env.NODE_ENV !== "development") {
    throw new Error(
      "SINGLE_EMBEDDED_LOCAL_RETURN_NOT_ALLOWED"
    );
  }

  return (
    `${url.origin}/boeken/succes` +
    "?session_id={CHECKOUT_SESSION_ID}"
  );
}

function getExpectedMetadata(
  attempt: PaymentAttempt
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

/* -------------------------------------------------------------------------- */
/* Betaalregistratie ophalen                                                   */
/* -------------------------------------------------------------------------- */

async function readPaymentAttempt(
  admin: SupabaseClient,
  bookingId: string,
  playerId: string
): Promise<PaymentAttempt> {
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
      player_email,
      starts_at,
      reservation_expires_at,
      stripe_idempotency_key,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_charge_id,
      stripe_session_expires_at,
      first_stripe_request_at,
      payment_verified_at,
      booking_confirmed_at,
      cancellation_verified_at,
      review_code
    `)
    .eq("booking_id", bookingId)
    .eq("player_id", playerId)
    .maybeSingle();

  if (error) {
    throw new Error(
      "SINGLE_EMBEDDED_ATTEMPT_LOOKUP_FAILED"
    );
  }

  if (!data) {
    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_ATTEMPT_NOT_AVAILABLE",
      "Voor deze reservering is geen betaalregistratie beschikbaar. Controleer je boekingen.",
      404
    );
  }

  if (
    !isUuid(data.id) ||
    !isUuid(data.trainer_id) ||
    !isUuid(data.slot_id) ||
    data.booking_id !== bookingId ||
    data.player_id !== playerId ||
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
    data.stripe_idempotency_key !==
      `gowtrain-single-payment/${data.id}`
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_FLOW_MISMATCH",
      "Deze reservering kan niet via dit betaalscherm worden geopend."
    );
  }

  return data as PaymentAttempt;
}

/* -------------------------------------------------------------------------- */
/* Actuele boekings- en tijdslotcontrole                                        */
/* -------------------------------------------------------------------------- */

async function assertReservationPayable(
  admin: SupabaseClient,
  attempt: PaymentAttempt,
  playerEmail: string
): Promise<void> {
  if (
    !["reserved", "creating", "open"].includes(
      attempt.status
    ) ||
    attempt.player_email !== playerEmail ||
    attempt.review_code !== null ||
    attempt.payment_verified_at !== null ||
    attempt.booking_confirmed_at !== null ||
    attempt.cancellation_verified_at !== null ||
    attempt.stripe_charge_id !== null
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_REQUIRES_STATUS_CHECK",
      "De betaalstatus moet eerst worden gecontroleerd. Start geen nieuwe betaling."
    );
  }

  const [
    bookingResult,
    slotResult,
    trainerResult,
    checkoutResult,
  ] = await Promise.all([
    admin
      .from("bookings")
      .select(`
        id,
        player_id,
        trainer_id,
        slot_id,
        package_purchase_id,
        status,
        paid_at,
        cancelled_at,
        refunded_at,
        completed_at,
        hold_expires_at,
        original_starts_at,
        total_price_cents,
        currency,
        participant_count,
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        stripe_charge_id,
        stripe_refund_id,
        stripe_transfer_id,
        trainer_paid_at,
        trainer_payout_status
      `)
      .eq("id", attempt.booking_id)
      .eq("player_id", attempt.player_id)
      .maybeSingle(),

    admin
      .from("availability_slots")
      .select(`
        id,
        trainer_id,
        package_id,
        status,
        starts_at,
        hold_expires_at
      `)
      .eq("id", attempt.slot_id)
      .maybeSingle(),

    admin
      .from("trainers")
      .select(`
        id,
        is_active,
        approval_status,
        stripe_account_id,
        stripe_account_api,
        stripe_account_livemode,
        stripe_account_closed,
        stripe_transfers_status,
        stripe_payouts_status,
        stripe_account_checked_at
      `)
      .eq("id", attempt.trainer_id)
      .maybeSingle(),

    admin
      .from("checkout_attempts")
      .select("id")
      .eq("booking_id", attempt.booking_id)
      .limit(1),
  ]);

  if (
    bookingResult.error ||
    slotResult.error ||
    trainerResult.error ||
    checkoutResult.error
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_RESERVATION_LOOKUP_FAILED"
    );
  }

  const booking = bookingResult.data;
  const slot = slotResult.data;
  const trainer = trainerResult.data;

  if (
    !booking ||
    booking.id !== attempt.booking_id ||
    booking.player_id !== attempt.player_id ||
    booking.trainer_id !== attempt.trainer_id ||
    booking.slot_id !== attempt.slot_id ||
    booking.package_purchase_id !== null ||
    booking.status !== "payment_pending" ||
    booking.paid_at !== null ||
    booking.cancelled_at !== null ||
    booking.refunded_at !== null ||
    booking.completed_at !== null ||
    booking.total_price_cents !== attempt.amount_cents ||
    booking.currency !== attempt.currency ||
    booking.participant_count !== attempt.participant_count ||
    booking.stripe_checkout_session_id !== null ||
    booking.stripe_payment_intent_id !== null ||
    booking.stripe_charge_id !== null ||
    booking.stripe_refund_id !== null ||
    booking.stripe_transfer_id !== null ||
    booking.trainer_paid_at !== null ||
    booking.trainer_payout_status !== "pending" ||
    !sameTime(
      booking.hold_expires_at,
      attempt.reservation_expires_at
    ) ||
    !sameTime(
      booking.original_starts_at,
      attempt.starts_at
    )
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "BOOKING_NOT_PAYABLE",
      "Deze reservering kan niet meer als nieuwe betaling worden geopend. Controleer je boekingen."
    );
  }

  if (
    !slot ||
    slot.id !== attempt.slot_id ||
    slot.trainer_id !== attempt.trainer_id ||
    slot.package_id !== null ||
    slot.status !== "held" ||
    !sameTime(slot.starts_at, attempt.starts_at) ||
    !sameTime(
      slot.hold_expires_at,
      attempt.reservation_expires_at
    )
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "RESERVATION_CHANGED",
      "Het gereserveerde trainingsmoment is gewijzigd. Controleer je boekingen."
    );
  }

  if ((checkoutResult.data?.length ?? 0) > 0) {
    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_REGISTRATION_CONFLICT",
      "Er is een andere betaalregistratie gevonden. Start geen nieuwe betaling."
    );
  }

  if (
    !trainer ||
    trainer.id !== attempt.trainer_id ||
    trainer.is_active !== true ||
    trainer.approval_status !== "approved" ||
    typeof trainer.stripe_account_id !== "string" ||
    !/^acct_[A-Za-z0-9]+$/.test(
      trainer.stripe_account_id
    ) ||
    trainer.stripe_account_api !== "accounts_v2" ||
    trainer.stripe_account_livemode !== false ||
    trainer.stripe_account_closed !== false ||
    trainer.stripe_transfers_status !== "active" ||
    trainer.stripe_payouts_status !== "active" ||
    !validTime(trainer.stripe_account_checked_at) ||
    Date.parse(trainer.stripe_account_checked_at) >
      Date.now() + 120_000
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "TRAINER_NOT_PAYMENT_READY",
      "Deze trainer kan momenteel geen nieuwe betalingen ontvangen."
    );
  }

  const { data: incidents, error: incidentError } =
    await admin
      .from("connect_attention_incidents")
      .select("stripe_account_id")
      .eq("stripe_account_id", trainer.stripe_account_id)
      .eq("stripe_livemode", false)
      .eq("status", "open")
      .limit(1);

  if (incidentError) {
    throw new Error(
      "SINGLE_EMBEDDED_CONNECT_CHECK_FAILED"
    );
  }

  if ((incidents?.length ?? 0) > 0) {
    throw new SingleLessonEmbeddedCheckoutError(
      "TRAINER_PAYMENT_REVIEW",
      "De betaalmogelijkheden van deze trainer worden gecontroleerd."
    );
  }

  if (
    Date.parse(attempt.reservation_expires_at) <= Date.now() ||
    Date.parse(attempt.starts_at) <= Date.now()
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "RESERVATION_EXPIRED",
      "Je tijdelijke reservering is verlopen. Controleer eerst je boekingen voordat je opnieuw reserveert."
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Betaalparameters voorbereiden                                               */
/* -------------------------------------------------------------------------- */

async function prepareCheckout(
  admin: SupabaseClient,
  attempt: PaymentAttempt
): Promise<PreparedCheckout> {
  const { data, error } = await admin.rpc(
    "prepare_single_embedded_checkout_v1",
    {
      p_attempt_id: attempt.id,
      p_player_id: attempt.player_id,
    }
  );

  if (error) {
    const detail = error.details;

    if (detail === "SINGLE_EMBEDDED_RESERVATION_EXPIRED") {
      throw new SingleLessonEmbeddedCheckoutError(
        "RESERVATION_EXPIRED",
        "Je tijdelijke reservering is verlopen. Controleer je boekingen."
      );
    }

    if (
      detail === "SINGLE_EMBEDDED_TRAINER_NOT_READY" ||
      detail === "SINGLE_EMBEDDED_CONNECT_REVIEW"
    ) {
      throw new SingleLessonEmbeddedCheckoutError(
        "TRAINER_NOT_PAYMENT_READY",
        "Deze trainer kan momenteel geen nieuwe betalingen ontvangen."
      );
    }

    if (error.code === "55P03") {
      throw new SingleLessonEmbeddedCheckoutError(
        "PAYMENT_BUSY",
        "Je reservering wordt momenteel verwerkt. Controleer de status over enkele ogenblikken."
      );
    }

    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_PREPARATION_NOT_CONFIRMED",
      "De betaalvoorbereiding kon niet worden bevestigd. Controleer je boekingen en start niet automatisch een nieuwe betaling.",
      503
    );
  }

  if (
    !isObject(data) ||
    data.attempt_id !== attempt.id ||
    data.booking_id !== attempt.booking_id ||
    data.channel !== "embedded" ||
    data.status !== "creating" ||
    data.stripe_livemode !== false ||
    data.stripe_idempotency_key !==
      attempt.stripe_idempotency_key ||
    !isObject(data.stripe_create_parameters) ||
    !validTime(data.first_stripe_request_at) ||
    !validTime(data.reservation_expires_at) ||
    !validTime(data.stripe_session_expires_at) ||
    !sameTime(
      data.reservation_expires_at,
      attempt.reservation_expires_at
    )
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_PREPARATION_INVALID"
    );
  }

  const parameters = data.stripe_create_parameters;

  const lineItems = parameters.line_items;
  const paymentIntentData = parameters.payment_intent_data;
  const methods = parameters.payment_method_types;

  const expectedMetadata = getExpectedMetadata(attempt);

  if (
    parameters.ui_mode !== "embedded_page" ||
    parameters.mode !== "payment" ||
    parameters.customer_email !== attempt.player_email ||
    !Array.isArray(methods) ||
    methods.length !== 2 ||
    !methods.includes("card") ||
    !methods.includes("ideal") ||
    !metadataMatches(
      parameters.metadata,
      expectedMetadata
    ) ||
    !isObject(paymentIntentData) ||
    !metadataMatches(
      paymentIntentData.metadata,
      expectedMetadata
    ) ||
    Object.keys(paymentIntentData).length !== 1 ||
    !Array.isArray(lineItems) ||
    lineItems.length !== 1 ||
    !isObject(lineItems[0])
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_PARAMETERS_INVALID"
    );
  }

  const line = lineItems[0];
  const price = line.price_data;

  if (
    line.quantity !== 1 ||
    !isObject(price) ||
    price.currency !== attempt.currency ||
    price.unit_amount !== attempt.amount_cents ||
    !isObject(price.product_data) ||
    typeof price.product_data.name !== "string" ||
    !price.product_data.name.trim() ||
    typeof price.product_data.description !== "string"
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_PRICE_INVALID"
    );
  }

  const expectedExpiry = Math.floor(
    Date.parse(data.stripe_session_expires_at) / 1000
  );

  if (
    parameters.expires_at !== expectedExpiry ||
    !Number.isSafeInteger(expectedExpiry)
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_EXPIRY_INVALID"
    );
  }

  /*
   * Uitsluitend gecontroleerde velden naar Stripe sturen.
   * Geen externe of aanvullende Stripe-instellingen overnemen.
   */

  const stripeParameters: Stripe.Checkout.SessionCreateParams = {
    ui_mode: "embedded_page",
    mode: "payment",

    customer_email: attempt.player_email,

    payment_method_types: ["card", "ideal"],

    expires_at: expectedExpiry,

    line_items: [
      {
        quantity: 1,

        price_data: {
          currency: attempt.currency,
          unit_amount: attempt.amount_cents,

          product_data: {
            name: price.product_data.name,
            description: price.product_data.description,
          },
        },
      },
    ],

    metadata: expectedMetadata,

    payment_intent_data: {
      metadata: expectedMetadata,
    },

    return_url: getReturnUrl(),
  };

  return {
    attemptId: attempt.id,
    bookingId: attempt.booking_id,

    idempotencyKey: attempt.stripe_idempotency_key,

    parameters: stripeParameters,

    reservationExpiresAt: data.reservation_expires_at,
    stripeSessionExpiresAt: data.stripe_session_expires_at,
    firstStripeRequestAt: data.first_stripe_request_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Stripe Checkout Session controleren                                         */
/* -------------------------------------------------------------------------- */

function validateStripeSession(
  session: Stripe.Checkout.Session,
  attempt: PaymentAttempt,
  expectedSessionExpiry: string
): void {
  if (
    !SESSION_PATTERN.test(session.id) ||
    session.id.length > 255 ||
    session.object !== "checkout.session" ||
    session.livemode !== false ||
    session.mode !== "payment" ||
    session.ui_mode !== "embedded_page" ||
    session.amount_total !== attempt.amount_cents ||
    session.currency !== attempt.currency ||
    !validTime(expectedSessionExpiry) ||
    session.expires_at !==
      Math.floor(Date.parse(expectedSessionExpiry) / 1000) ||
    !metadataMatches(
      session.metadata,
      getExpectedMetadata(attempt)
    )
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_STRIPE_CONTEXT_MISMATCH"
    );
  }

  if (
    attempt.stripe_checkout_session_id !== null &&
    attempt.stripe_checkout_session_id !== session.id
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_SESSION_LINK_MISMATCH"
    );
  }

  if (
    session.customer_email !== null &&
    session.customer_email !== attempt.player_email
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_EMAIL_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe Checkout Session koppelen                                            */
/* -------------------------------------------------------------------------- */

async function attachCheckoutSession(
  admin: SupabaseClient,
  attempt: PaymentAttempt,
  session: Stripe.Checkout.Session
): Promise<string> {
  /*
   * Geen client secret of volledig Stripe-object aan
   * de database doorgeven.
   */

  const { data, error } = await admin.rpc(
    "attach_single_embedded_checkout_v1",
    {
      p_attempt_id: attempt.id,

      p_checkout_session: {
        id: session.id,
        object: session.object,
        mode: session.mode,
        ui_mode: session.ui_mode,
        livemode: session.livemode,
        amount_total: session.amount_total,
        currency: session.currency,
        expires_at: session.expires_at,
        metadata: session.metadata,
        status: session.status,
        payment_status: session.payment_status,
      },
    }
  );

  if (
    error ||
    !isObject(data) ||
    data.attempt_id !== attempt.id ||
    data.booking_id !== attempt.booking_id ||
    typeof data.outcome !== "string"
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "PAYMENT_ATTACHMENT_NOT_CONFIRMED",
      "De betaalpagina is mogelijk aangemaakt, maar de koppeling kon niet worden bevestigd. Start geen nieuwe betaling.",
      503
    );
  }

  const outcomes = [
    "attached",
    "already_attached",
    "attached_cleanup_required",
    "requires_review",
    "requires_reconciliation",
  ];

  if (!outcomes.includes(data.outcome)) {
    throw new Error(
      "SINGLE_EMBEDDED_ATTACH_OUTCOME_INVALID"
    );
  }

  return data.outcome;
}

/* -------------------------------------------------------------------------- */
/* Bestaande betalingsstatus                                                   */
/* -------------------------------------------------------------------------- */

async function getTerminalState(
  admin: SupabaseClient,
  attempt: PaymentAttempt
): Promise<EmbeddedCheckoutResult | null> {
  const bookingId = attempt.booking_id;

  if (
    attempt.status === "needs_review" ||
    attempt.review_code !== null
  ) {
    return {
      state: "needs_review",
      bookingId,
      message:
        "Deze betaling vereist aanvullende controle. Start geen nieuwe betaling.",
    };
  }

  if (attempt.status === "cancelled") {
    return {
      state: "expired",
      bookingId,
      message:
        "Deze betaalpoging is afgesloten. Controleer je boekingen.",
    };
  }

  if (attempt.status === "succeeded") {
    const { data: booking, error } = await admin
      .from("bookings")
      .select(`
        id,
        status,
        paid_at,
        stripe_checkout_session_id,
        stripe_payment_intent_id
      `)
      .eq("id", bookingId)
      .eq("player_id", attempt.player_id)
      .maybeSingle();

    if (error || !booking) {
      throw new Error(
        "SINGLE_EMBEDDED_CONFIRMED_BOOKING_LOOKUP_FAILED"
      );
    }

    if (
      attempt.payment_verified_at !== null &&
      attempt.booking_confirmed_at !== null &&
      attempt.stripe_checkout_session_id !== null &&
      attempt.stripe_payment_intent_id !== null &&
      booking.stripe_checkout_session_id ===
        attempt.stripe_checkout_session_id &&
      booking.stripe_payment_intent_id ===
        attempt.stripe_payment_intent_id &&
      booking.paid_at !== null &&
      ["confirmed", "completed"].includes(booking.status)
    ) {
      return {
        state: "confirmed",
        bookingId,
        message:
          "Je betaling is verwerkt en je training is bevestigd.",
      };
    }

    return {
      state: "changed",
      bookingId,
      message:
        "Deze betaling is eerder verwerkt. Bekijk Mijn boekingen voor de actuele status.",
    };
  }

  if (
    attempt.status === "processing" ||
    attempt.payment_verified_at !== null ||
    attempt.booking_confirmed_at !== null
  ) {
    return {
      state: "pending",
      bookingId,
      message:
        "Je betaling wordt gecontroleerd. Start geen nieuwe betaling.",
    };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Hoofdfunctie                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Alleen aanroepen vanuit een geautoriseerde serverroute.
 *
 * playerId en playerEmail moeten afkomstig zijn uit een
 * server-side geverifieerde Supabase-gebruiker.
 *
 * Deze helper:
 * - maakt uitsluitend Embedded Checkout voor losse lessen;
 * - gebruikt uitsluitend Stripe-testbetalingen;
 * - start geen refunds of trainertransfers;
 * - bevestigt geen betaling op basis van alleen een browserredirect;
 * - verlengt de commerciële reservering niet.
 */
export async function createOrResumeSingleEmbeddedCheckout(
  input: EmbeddedCheckoutInput
): Promise<EmbeddedCheckoutResult> {
  if (
    !isUuid(input.bookingId) ||
    !isUuid(input.playerId) ||
    typeof input.playerEmail !== "string" ||
    !input.playerEmail.trim()
  ) {
    throw new SingleLessonEmbeddedCheckoutError(
      "INVALID_CHECKOUT_INPUT",
      "De reserveringsgegevens zijn ongeldig.",
      400
    );
  }

  const bookingId = input.bookingId.toLowerCase();
  const playerId = input.playerId.toLowerCase();
  const playerEmail = input.playerEmail.trim();

  const stripeKey = requiredEnv("STRIPE_SECRET_KEY");

  if (
    !stripeKey.startsWith("sk_test_") &&
    !stripeKey.startsWith("rk_test_")
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_TEST_MODE_REQUIRED"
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

  let attempt = await readPaymentAttempt(
    admin,
    bookingId,
    playerId
  );

  const terminalState = await getTerminalState(
    admin,
    attempt
  );

  if (terminalState) {
    return terminalState;
  }

  const originalAttemptId = attempt.id;

  let stripeSessionId: string;

  /*
   * 1. Bestaande sessie hervatten.
   *
   * Bij een bestaande sessie nooit nogmaals create aanroepen.
   */

  if (attempt.stripe_checkout_session_id !== null) {
    if (
      !SESSION_PATTERN.test(
        attempt.stripe_checkout_session_id
      ) ||
      !validTime(attempt.stripe_session_expires_at) ||
      attempt.status !== "open"
    ) {
      return {
        state: "needs_review",
        bookingId,
        message:
          "De bestaande betaalregistratie vereist controle. Start geen nieuwe betaling.",
      };
    }

    stripeSessionId =
      attempt.stripe_checkout_session_id;
  } else {
    /*
     * 2. Eerdere aanmaak mogelijk onderbroken.
     *
     * Een eerdere voorbereiding zonder sessiekoppeling
     * bewijst niet dat Stripe geen sessie heeft aangemaakt.
     *
     * Geen blinde automatische herhaling.
     * Herstel wordt via de afzonderlijke reconciliatie
     * afgehandeld.
     */

    if (
      attempt.status === "creating" ||
      attempt.first_stripe_request_at !== null
    ) {
      return {
        state: "pending",
        bookingId,
        message:
          "De eerdere aanvraag voor je betaalpagina wordt gecontroleerd. Start geen nieuwe betaling.",
      };
    }

    if (
      attempt.status !== "reserved" ||
      attempt.stripe_payment_intent_id !== null ||
      attempt.stripe_charge_id !== null ||
      attempt.stripe_session_expires_at !== null
    ) {
      return {
        state: "needs_review",
        bookingId,
        message:
          "Deze reservering vereist aanvullende controle.",
      };
    }

    await assertReservationPayable(
      admin,
      attempt,
      playerEmail
    );

    /*
     * 3. Betaalparameters eerst duurzaam vastleggen.
     */

    const prepared = await prepareCheckout(
      admin,
      attempt
    );

    if (
      prepared.attemptId !== attempt.id ||
      prepared.bookingId !== bookingId ||
      Date.parse(prepared.reservationExpiresAt) <=
        Date.now() ||
      Date.parse(attempt.starts_at) <= Date.now()
    ) {
      return {
        state: "expired",
        bookingId,
        message:
          "Je tijdelijke reservering is verlopen. Controleer je boekingen.",
      };
    }

    /*
     * Een oude voorbereiding niet voor een nieuwe
     * Stripe-aanmaak gebruiken.
     */

    const preparationAge =
      Date.now() -
      Date.parse(prepared.firstStripeRequestAt);

    if (
      preparationAge < -5_000 ||
      preparationAge > 45_000
    ) {
      return {
        state: "pending",
        bookingId,
        message:
          "De betaalvoorbereiding moet opnieuw worden gecontroleerd.",
      };
    }

    /*
     * De Stripe-sessie moet bij eerste aanmaak nog langer
     * dan 30 minuten geldig zijn.
     */

    if (
      Date.parse(prepared.stripeSessionExpiresAt) <=
      Date.now() + 30 * 60 * 1000
    ) {
      return {
        state: "pending",
        bookingId,
        message:
          "De betaalpagina kon niet tijdig worden voorbereid. Controleer je reservering.",
      };
    }

    /*
     * 4. Stripe-sessie aanmaken met de vaste sleutel
     * van deze betaalpoging.
     */

    let createdSession: Stripe.Checkout.Session;

    try {
      createdSession =
        await stripe.checkout.sessions.create(
          prepared.parameters,
          {
            idempotencyKey: prepared.idempotencyKey,
          }
        );
    } catch {
      throw new SingleLessonEmbeddedCheckoutError(
        "CHECKOUT_CREATION_NOT_CONFIRMED",
        "Het openen van de betaalpagina kon niet worden bevestigd. Controleer je reservering en start geen nieuwe betaling.",
        503
      );
    }

    validateStripeSession(
      createdSession,
      attempt,
      prepared.stripeSessionExpiresAt
    );

    /*
     * 5. Koppeling opslaan vóór een client secret
     * aan de website wordt teruggegeven.
     */

    const attached = await attachCheckoutSession(
      admin,
      attempt,
      createdSession
    );

    if (attached === "attached_cleanup_required") {
      return {
        state: "expired",
        bookingId,
        message:
          "Je tijdelijke reservering is verlopen. De betaalpagina wordt gecontroleerd afgesloten.",
      };
    }

    if (attached === "requires_review") {
      return {
        state: "needs_review",
        bookingId,
        message:
          "De reservering is gewijzigd en vereist aanvullende controle.",
      };
    }

    if (attached === "requires_reconciliation") {
      return {
        state: "pending",
        bookingId,
        message:
          "De actuele betaalstatus wordt gecontroleerd. Start geen nieuwe betaling.",
      };
    }

    stripeSessionId = createdSession.id;
  }

  /*
   * 6. Altijd de actuele Stripe-sessie ophalen.
   *
   * Een eerdere create-response kan inmiddels verouderd zijn.
   */

  let session: Stripe.Checkout.Session;

  try {
    session = await stripe.checkout.sessions.retrieve(
      stripeSessionId
    );
  } catch {
    throw new SingleLessonEmbeddedCheckoutError(
      "CHECKOUT_LOOKUP_NOT_CONFIRMED",
      "De bestaande betaalpagina kon niet worden gecontroleerd. Probeer het later opnieuw via Mijn boekingen.",
      503
    );
  }

  /*
   * 7. De betaalregistratie opnieuw lezen.
   */

  attempt = await readPaymentAttempt(
    admin,
    bookingId,
    playerId
  );

  if (
    attempt.id !== originalAttemptId ||
    attempt.stripe_checkout_session_id !== stripeSessionId ||
    session.id !== stripeSessionId ||
    !validTime(attempt.stripe_session_expires_at)
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_ATTACHMENT_NOT_CONFIRMED"
    );
  }

  validateStripeSession(
    session,
    attempt,
    attempt.stripe_session_expires_at
  );

  const latestTerminalState = await getTerminalState(
    admin,
    attempt
  );

  if (latestTerminalState) {
    return latestTerminalState;
  }

  /*
   * 8. Betaalde of lopende sessies niet opnieuw aanbieden.
   *
   * De webhook en reconciliatie verzorgen de uiteindelijke
   * financiële bevestiging.
   */

  if (
    session.payment_status === "paid" ||
    session.status === "complete"
  ) {
    return {
      state: "pending",
      bookingId,
      message:
        "De betaalstatus wordt verwerkt. Controleer je boekingen en betaal niet opnieuw.",
    };
  }

  if (
    session.status === "expired" ||
    session.expires_at * 1000 <= Date.now() ||
    Date.parse(attempt.reservation_expires_at) <=
      Date.now() ||
    Date.parse(attempt.starts_at) <= Date.now()
  ) {
    return {
      state: "expired",
      bookingId,
      message:
        "De betaaltermijn is verstreken. Controleer eerst je boekingen voordat je opnieuw reserveert.",
    };
  }

  if (
    session.status !== "open" ||
    session.payment_status !== "unpaid" ||
    attempt.status !== "open"
  ) {
    return {
      state: "needs_review",
      bookingId,
      message:
        "De betaling kan niet veilig worden hervat. Controleer je boekingen.",
    };
  }

  /*
   * Een bestaande PaymentIntent kan al in verwerking zijn
   * terwijl een Checkout Session nog open lijkt.
   */

  if (session.payment_intent !== null) {
    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent.id;

    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)) {
      throw new Error(
        "SINGLE_EMBEDDED_INTENT_INVALID"
      );
    }

    let intent: Stripe.PaymentIntent;

    try {
      intent = await stripe.paymentIntents.retrieve(
        paymentIntentId
      );
    } catch {
      throw new SingleLessonEmbeddedCheckoutError(
        "PAYMENT_STATUS_NOT_CONFIRMED",
        "De actuele betaalstatus kon niet worden bevestigd. Start geen nieuwe betaling.",
        503
      );
    }

    if (
      intent.id !== paymentIntentId ||
      intent.livemode !== false ||
      intent.amount !== attempt.amount_cents ||
      intent.currency !== attempt.currency ||
      intent.transfer_data != null ||
      intent.on_behalf_of != null ||
      intent.application_fee_amount != null ||
      !metadataMatches(
        intent.metadata,
        getExpectedMetadata(attempt)
      )
    ) {
      throw new Error(
        "SINGLE_EMBEDDED_INTENT_CONTEXT_MISMATCH"
      );
    }

    if (
      attempt.stripe_payment_intent_id !== null &&
      attempt.stripe_payment_intent_id !== intent.id
    ) {
      throw new Error(
        "SINGLE_EMBEDDED_INTENT_LINK_MISMATCH"
      );
    }

    if (
      intent.status === "succeeded" ||
      intent.status === "processing" ||
      intent.status === "requires_action" ||
      intent.status === "requires_capture"
    ) {
      return {
        state: "pending",
        bookingId,
        message:
          "Er is al een betaling of verificatie in behandeling. Controleer de betaalstatus en betaal niet opnieuw.",
      };
    }

    if (
      intent.status === "canceled" ||
      intent.amount_received !== 0
    ) {
      return {
        state: "needs_review",
        bookingId,
        message:
          "De bestaande betaling moet eerst worden gecontroleerd.",
      };
    }

    if (
      intent.status !== "requires_payment_method" &&
      intent.status !== "requires_confirmation"
    ) {
      return {
        state: "needs_review",
        bookingId,
        message:
          "Deze betaalpoging kan momenteel niet worden hervat.",
      };
    }
  } else if (attempt.stripe_payment_intent_id !== null) {
    throw new Error(
      "SINGLE_EMBEDDED_INTENT_REFERENCE_MISSING"
    );
  }

  /*
   * 9. Laatste controle vóór beschikbaar stellen
   * van het bestaande betaalscherm.
   */

  const finalAttempt = await readPaymentAttempt(
    admin,
    bookingId,
    playerId
  );

  if (
    finalAttempt.id !== attempt.id ||
    finalAttempt.status !== "open" ||
    finalAttempt.stripe_checkout_session_id !== session.id ||
    finalAttempt.amount_cents !== attempt.amount_cents ||
    finalAttempt.currency !== attempt.currency ||
    finalAttempt.stripe_payment_intent_id !==
      attempt.stripe_payment_intent_id
  ) {
    return {
      state: "pending",
      bookingId,
      message:
        "De betaalstatus is gewijzigd. Controleer je boekingen.",
    };
  }

  await assertReservationPayable(
    admin,
    finalAttempt,
    playerEmail
  );

  if (
    session.expires_at * 1000 <= Date.now() ||
    Date.parse(finalAttempt.reservation_expires_at) <=
      Date.now()
  ) {
    return {
      state: "expired",
      bookingId,
      message: "De reserveringstermijn is verstreken.",
    };
  }

  if (
    typeof session.client_secret !== "string" ||
    !session.client_secret.startsWith(
      `${session.id}_secret_`
    )
  ) {
    throw new Error(
      "SINGLE_EMBEDDED_CLIENT_SECRET_MISSING"
    );
  }

  /*
   * Uitsluitend retourneren voor de geverifieerde eigenaar.
   * Niet loggen of opslaan in algemene browseropslag.
   */

  return {
    state: "ready",
    bookingId,
    clientSecret: session.client_secret,
    amountCents: finalAttempt.amount_cents,
    currency: finalAttempt.currency,
    reservationExpiresAt:
      finalAttempt.reservation_expires_at,
  };
}