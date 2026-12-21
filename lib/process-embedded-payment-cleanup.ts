import "server-only";

import Stripe from "stripe";

import type {
  SupabaseClient,
} from "@supabase/supabase-js";

import {
  syncSingleEmbeddedPayment,
} from "@/lib/sync-single-embedded-payment";

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN =
  /^cs_test_[A-Za-z0-9]+$/;

const INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const MAX_RECOVERY_PAGES = 3;

const STRIPE_TIMEOUT_MS = 10_000;

const MINIMUM_LEASE_MS = 95_000;

const MAX_WORKER_TIME_MS = 75_000;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type CleanupOutcome =
  | "not_due"
  | "session_recovered"
  | "payment_pending"
  | "payment_applied"
  | "closed"
  | "already_closed"
  | "requires_review"
  | "error";

type EmbeddedAttempt = {
  id: string;
  booking_id: string;
  player_id: string;
  trainer_id: string;
  slot_id: string;

  channel: string;
  status: string;

  amount_cents: number;
  currency: string;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;

  first_stripe_request_at: string;
  stripe_session_expires_at: string;
  reservation_expires_at: string;

  stripe_create_parameters: unknown;

  payment_verified_at: string | null;
  booking_confirmed_at: string | null;
  cancellation_verified_at: string | null;

  review_code: string | null;
};

type CleanupClaim = {
  attemptId: string;
  bookingId: string;
  claimToken: string;
  leaseExpiresAt: string;

  action:
    | "recover_session"
    | "verify_session";
};

type CleanupDecision = {
  outcome: CleanupOutcome;
  reviewCode?: string;
};

export type EmbeddedCleanupResult =
  | {
      success: true;
      state: "idle";
      processed: 0;
    }
  | {
      success: true;
      state: "checked";
      processed: 1;
      outcome: Exclude<CleanupOutcome, "error">;
      diagnosticRecorded: true;
    }
  | {
      success: false;
      state: "error";
      processed: 0 | 1;
      stage: string;
      diagnosticRecorded: boolean;
      outcome: CleanupOutcome | null;
    };

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "EMBEDDED_CLEANUP_CONFIGURATION_MISSING"
    );
  }

  return value;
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

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function review(
  reviewCode: string
): CleanupDecision {
  return {
    outcome: "requires_review",
    reviewCode,
  };
}

function expectedMetadata(
  attempt: EmbeddedAttempt
): Record<string, string> {
  return {
    gowtrain_single_payment_attempt_id:
      attempt.id,

    gowtrain_booking_id:
      attempt.booking_id,

    gowtrain_trainer_id:
      attempt.trainer_id,

    gowtrain_funds_flow:
      "separate_transfers_v1",

    gowtrain_payment_channel:
      "embedded",

    booking_type:
      "single_slot",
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

function assertExecutionTime(
  claim: CleanupClaim,
  startedAt: number,
  requiredMs = 12_000
): void {
  const now = Date.now();

  if (
    Date.parse(claim.leaseExpiresAt) <=
      now + requiredMs ||
    startedAt + MAX_WORKER_TIME_MS <= now + requiredMs
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_TIME_LIMIT"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Werkopdracht ophalen                                                        */
/* -------------------------------------------------------------------------- */

async function claimCleanupJob(
  admin: SupabaseClient
): Promise<CleanupClaim | null> {
  const { data, error } = await admin.rpc(
    "claim_embedded_payment_cleanup_v1"
  );

  if (error || !isObject(data)) {
    throw new Error(
      "EMBEDDED_CLEANUP_CLAIM_NOT_CONFIRMED"
    );
  }

  if (data.state === "idle") {
    return null;
  }

  if (
    data.state !== "claimed" ||
    !isUuid(data.attempt_id) ||
    !isUuid(data.booking_id) ||
    !isUuid(data.claim_token) ||
    !validDate(data.lease_expires_at) ||
    Date.parse(data.lease_expires_at) <=
      Date.now() + MINIMUM_LEASE_MS ||
    (
      data.action !== "recover_session" &&
      data.action !== "verify_session"
    )
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_CLAIM_INVALID"
    );
  }

  return {
    attemptId: data.attempt_id,
    bookingId: data.booking_id,
    claimToken: data.claim_token,
    leaseExpiresAt: data.lease_expires_at,
    action: data.action,
  };
}

/* -------------------------------------------------------------------------- */
/* Verwerkingsresultaat registreren                                            */
/* -------------------------------------------------------------------------- */

async function finishCleanupJob(
  admin: SupabaseClient,
  claim: CleanupClaim,
  decision: CleanupDecision
): Promise<boolean> {
  const { data, error } = await admin.rpc(
    "finish_embedded_payment_cleanup_v1",
    {
      p_attempt_id: claim.attemptId,
      p_claim_token: claim.claimToken,
      p_outcome: decision.outcome,
      p_review_code: decision.reviewCode ?? null,
    }
  );

  return !error && data === true;
}

/* -------------------------------------------------------------------------- */
/* Betaalpoging opnieuw ophalen                                                */
/* -------------------------------------------------------------------------- */

async function readAttempt(
  admin: SupabaseClient,
  claim: CleanupClaim
): Promise<EmbeddedAttempt> {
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
      stripe_livemode,
      funds_flow,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_charge_id,
      first_stripe_request_at,
      stripe_session_expires_at,
      reservation_expires_at,
      stripe_create_parameters,
      payment_verified_at,
      booking_confirmed_at,
      cancellation_verified_at,
      review_code
    `)
    .eq("id", claim.attemptId)
    .maybeSingle();

  if (
    error ||
    !data ||
    data.id !== claim.attemptId ||
    data.booking_id !== claim.bookingId ||
    !isUuid(data.player_id) ||
    !isUuid(data.trainer_id) ||
    !isUuid(data.slot_id) ||
    data.channel !== "embedded" ||
    data.stripe_livemode !== false ||
    data.funds_flow !== "separate_transfers_v1" ||
    data.currency !== "eur" ||
    !Number.isSafeInteger(data.amount_cents) ||
    data.amount_cents <= 0 ||
    !validDate(data.first_stripe_request_at) ||
    !validDate(data.stripe_session_expires_at) ||
    !validDate(data.reservation_expires_at) ||
    !isObject(data.stripe_create_parameters)
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_ATTEMPT_INVALID"
    );
  }

  return data as EmbeddedAttempt;
}

/* -------------------------------------------------------------------------- */
/* Betaalpogingstatus controleren                                              */
/* -------------------------------------------------------------------------- */

function existingOutcome(
  attempt: EmbeddedAttempt
): CleanupDecision | null {
  if (
    attempt.status === "succeeded" &&
    attempt.payment_verified_at !== null &&
    attempt.booking_confirmed_at !== null
  ) {
    return {
      outcome: "payment_applied",
    };
  }

  if (
    attempt.status === "cancelled" &&
    attempt.cancellation_verified_at !== null &&
    attempt.payment_verified_at === null
  ) {
    return {
      outcome: "already_closed",
    };
  }

  if (
    attempt.status === "needs_review" ||
    attempt.review_code !== null ||
    attempt.payment_verified_at !== null ||
    attempt.booking_confirmed_at !== null ||
    attempt.cancellation_verified_at !== null ||
    attempt.stripe_charge_id !== null
  ) {
    return review(
      "EMBEDDED_EXISTING_PAYMENT_REVIEW"
    );
  }

  if (
    ![
      "creating",
      "open",
      "processing",
    ].includes(attempt.status)
  ) {
    return review(
      "EMBEDDED_UNEXPECTED_ATTEMPT_STATE"
    );
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Stripe-sessie controleren                                                   */
/* -------------------------------------------------------------------------- */

function validateSession(
  session: Stripe.Checkout.Session,
  attempt: EmbeddedAttempt
): void {
  const metadata = expectedMetadata(attempt);
  const parameters = attempt.stripe_create_parameters;

  if (
    !isObject(parameters) ||
    !isObject(parameters.payment_intent_data) ||
    !metadataMatches(
      parameters.metadata,
      metadata
    ) ||
    !metadataMatches(
      parameters.payment_intent_data.metadata,
      metadata
    )
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_PARAMETERS_INVALID"
    );
  }

  const expectedExpiry = Math.floor(
    Date.parse(attempt.stripe_session_expires_at) /
      1000
  );

  if (
    !SESSION_PATTERN.test(session.id) ||
    session.id.length > 255 ||
    session.object !== "checkout.session" ||
    session.mode !== "payment" ||
    session.ui_mode !== "embedded_page" ||
    session.livemode !== false ||
    session.amount_total !== attempt.amount_cents ||
    session.currency !== attempt.currency ||
    session.expires_at !== expectedExpiry ||
    parameters.expires_at !== expectedExpiry ||
    !metadataMatches(session.metadata, metadata)
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_SESSION_MISMATCH"
    );
  }

  if (
    attempt.stripe_checkout_session_id !== null &&
    attempt.stripe_checkout_session_id !== session.id
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_SESSION_LINK_MISMATCH"
    );
  }
}

function getIntentId(
  session: Stripe.Checkout.Session
): string | null {
  if (session.payment_intent === null) {
    return null;
  }

  const id =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;

  if (
    typeof id !== "string" ||
    !INTENT_PATTERN.test(id)
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_INTENT_ID_INVALID"
    );
  }

  return id;
}

function sessionEvidence(
  session: Stripe.Checkout.Session
): Record<string, unknown> {
  return {
    id: session.id,
    object: session.object,
    mode: session.mode,
    ui_mode: session.ui_mode,
    livemode: session.livemode,
    status: session.status,
    payment_status: session.payment_status,
    amount_total: session.amount_total,
    currency: session.currency,
    expires_at: session.expires_at,
    payment_intent: getIntentId(session),
    metadata: session.metadata,
  };
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent controleren                                                   */
/* -------------------------------------------------------------------------- */

async function readIntent(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  attempt: EmbeddedAttempt
): Promise<Stripe.PaymentIntent | null> {
  const intentId = getIntentId(session);

  if (!intentId) {
    if (attempt.stripe_payment_intent_id !== null) {
      throw new Error(
        "EMBEDDED_CLEANUP_INTENT_MISSING"
      );
    }

    return null;
  }

  if (
    attempt.stripe_payment_intent_id !== null &&
    attempt.stripe_payment_intent_id !== intentId
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_INTENT_CONFLICT"
    );
  }

  const intent =
    await stripe.paymentIntents.retrieve(intentId);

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
    throw new Error(
      "EMBEDDED_CLEANUP_INTENT_MISMATCH"
    );
  }

  return intent;
}

function intentEvidence(
  intent: Stripe.PaymentIntent
): Record<string, unknown> {
  return {
    id: intent.id,
    object: intent.object,
    status: intent.status,
    livemode: intent.livemode,
    amount: intent.amount,
    amount_received: intent.amount_received,
    currency: intent.currency,
    metadata: intent.metadata,
    transfer_data: intent.transfer_data,
    on_behalf_of: intent.on_behalf_of,
    application_fee_amount:
      intent.application_fee_amount,
  };
}

/* -------------------------------------------------------------------------- */
/* Onderbroken Stripe-sessieaanmaak herstellen                                 */
/* -------------------------------------------------------------------------- */

async function findExistingSession(
  stripe: Stripe,
  attempt: EmbeddedAttempt,
  claim: CleanupClaim,
  startedAt: number
): Promise<
  | {
      state: "found";
      sessionId: string;
    }
  | {
      state: "not_found" | "ambiguous" | "incomplete";
    }
> {
  /*
   * Zoek uitsluitend bestaande Stripe-sessies.
   *
   * Geen nieuwe Checkout-sessie aanmaken vanuit
   * de automatische herstelprocedure.
   */

  const firstRequestAt = Math.floor(
    Date.parse(attempt.first_stripe_request_at) /
      1000
  );

  const sessionExpiry = Math.floor(
    Date.parse(attempt.stripe_session_expires_at) /
      1000
  );

  const currentTime = Math.floor(Date.now() / 1000);

  if (
    firstRequestAt > currentTime + 120 ||
    sessionExpiry <= firstRequestAt
  ) {
    return {
      state: "incomplete",
    };
  }

  const lowerBound = firstRequestAt - 120;

  const upperBound = Math.min(
    currentTime,
    sessionExpiry
  );

  if (upperBound < lowerBound) {
    return {
      state: "incomplete",
    };
  }

  const matches = new Set<string>();

  let cursor: string | undefined;

  for (
    let pageNumber = 0;
    pageNumber < MAX_RECOVERY_PAGES;
    pageNumber += 1
  ) {
    assertExecutionTime(claim, startedAt);

    const page = await stripe.checkout.sessions.list({
      limit: 100,

      created: {
        gte: lowerBound,
        lte: upperBound,
      },

      ...(cursor ? { starting_after: cursor } : {}),
    });

    for (const session of page.data) {
      const metadata = session.metadata ?? {};

      const matchingAttempt =
        metadata.gowtrain_single_payment_attempt_id ===
        attempt.id;

      const matchingBooking =
        metadata.gowtrain_booking_id ===
        attempt.booking_id;

      if (!matchingAttempt && !matchingBooking) {
        continue;
      }

      /*
       * Een gedeeltelijk overeenkomende relatie
       * mag niet automatisch worden overgenomen.
       */

      if (!matchingAttempt || !matchingBooking) {
        return {
          state: "ambiguous",
        };
      }

      validateSession(session, attempt);

      matches.add(session.id);

      if (matches.size > 1) {
        return {
          state: "ambiguous",
        };
      }
    }

    if (!page.has_more) {
      if (matches.size === 0) {
        return {
          state: "not_found",
        };
      }

      return {
        state: "found",
        sessionId: Array.from(matches)[0],
      };
    }

    const lastSession =
      page.data[page.data.length - 1];

    if (!lastSession) {
      return {
        state: "incomplete",
      };
    }

    cursor = lastSession.id;
  }

  /*
   * De inspectielimiet is bereikt.
   * Niet doen alsof de volledige historie is onderzocht.
   */

  return {
    state: "incomplete",
  };
}

/* -------------------------------------------------------------------------- */
/* Herstelde openstaande sessie opnieuw koppelen                               */
/* -------------------------------------------------------------------------- */

async function attachRecoveredSession(
  admin: SupabaseClient,
  attempt: EmbeddedAttempt,
  session: Stripe.Checkout.Session
): Promise<CleanupDecision> {
  const { data, error } = await admin.rpc(
    "attach_single_embedded_checkout_v1",
    {
      p_attempt_id: attempt.id,

      p_checkout_session:
        sessionEvidence(session),
    }
  );

  if (
    error ||
    !isObject(data) ||
    data.attempt_id !== attempt.id ||
    data.booking_id !== attempt.booking_id
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_RECOVERY_NOT_CONFIRMED"
    );
  }

  if (
    data.outcome === "attached" ||
    data.outcome === "already_attached" ||
    data.outcome === "attached_cleanup_required"
  ) {
    return {
      outcome: "session_recovered",
    };
  }

  if (
    data.outcome === "requires_review" ||
    data.outcome === "requires_reconciliation"
  ) {
    return review(
      "EMBEDDED_RECOVERY_REQUIRES_REVIEW"
    );
  }

  throw new Error(
    "EMBEDDED_CLEANUP_RECOVERY_RESULT_INVALID"
  );
}

/* -------------------------------------------------------------------------- */
/* Succesvolle betaling synchroniseren                                         */
/* -------------------------------------------------------------------------- */

async function synchronizePayment(
  sessionId: string,
  attempt: EmbeddedAttempt
): Promise<CleanupDecision> {
  const result = await syncSingleEmbeddedPayment(
    sessionId
  );

  if (
    !result.handled ||
    result.attemptId !== attempt.id ||
    result.bookingId !== attempt.booking_id
  ) {
    throw new Error(
      "EMBEDDED_CLEANUP_SYNC_CONTEXT_MISMATCH"
    );
  }

  if (
    result.paymentRecorded &&
    result.outcome === "needs_review"
  ) {
    return review(result.reviewCode);
  }

  if (
    result.paymentRecorded &&
    (
      result.outcome === "applied" ||
      result.outcome === "already_applied"
    )
  ) {
    if (result.financialReviewRequired) {
      return review(
        "EMBEDDED_FINANCIAL_REVIEW"
      );
    }

    return {
      outcome: "payment_applied",
    };
  }

  if (result.outcome === "payment_pending") {
    return {
      outcome: "payment_pending",
    };
  }

  if (result.outcome === "requires_review") {
    return review(
      "EMBEDDED_PAYMENT_RECONCILIATION"
    );
  }

  /*
   * Een eerder gesignaleerde succesvolle betaling
   * is financieel nog niet bevestigd.
   */

  throw new Error(
    "EMBEDDED_CLEANUP_SUCCESS_NOT_CONFIRMED"
  );
}

/* -------------------------------------------------------------------------- */
/* Definitief onbetaalde reservering sluiten                                   */
/* -------------------------------------------------------------------------- */

async function closeExpiredReservation(
  admin: SupabaseClient,
  claim: CleanupClaim,
  attempt: EmbeddedAttempt,
  session: Stripe.Checkout.Session,
  intent: Stripe.PaymentIntent | null
): Promise<CleanupDecision> {
  if (
    session.status !== "expired" ||
    session.payment_status !== "unpaid" ||
    attempt.stripe_checkout_session_id !== session.id
  ) {
    return review(
      "EMBEDDED_EXPIRY_NOT_CONFIRMED"
    );
  }

  if (
    intent !== null &&
    (
      intent.status !== "canceled" ||
      intent.amount_received !== 0
    )
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (
    intent === null &&
    (
      getIntentId(session) !== null ||
      attempt.stripe_payment_intent_id !== null
    )
  ) {
    return review(
      "EMBEDDED_INTENT_REFERENCE_UNCERTAIN"
    );
  }

  const { data, error } = await admin.rpc(
    "close_expired_single_embedded_payment_v1",
    {
      p_attempt_id: claim.attemptId,
      p_claim_token: claim.claimToken,

      p_checkout_session:
        sessionEvidence(session),

      p_payment_intent:
        intent ? intentEvidence(intent) : null,
    }
  );

  if (error || !isObject(data)) {
    throw new Error(
      "EMBEDDED_CLEANUP_CLOSURE_NOT_CONFIRMED"
    );
  }

  if (
    data.outcome === "closed" ||
    data.outcome === "already_closed"
  ) {
    if (
      data.attempt_id !== attempt.id ||
      data.booking_id !== attempt.booking_id
    ) {
      throw new Error(
        "EMBEDDED_CLEANUP_CLOSURE_CONTEXT_INVALID"
      );
    }

    return {
      outcome: data.outcome,
    };
  }

  if (data.outcome === "not_due") {
    return {
      outcome: "not_due",
    };
  }

  if (data.outcome === "requires_review") {
    const reason =
      typeof data.reason === "string" &&
      /^[A-Z][A-Z0-9_]{0,79}$/.test(data.reason)
        ? data.reason
        : "EMBEDDED_CLOSURE_REQUIRES_REVIEW";

    return review(reason);
  }

  throw new Error(
    "EMBEDDED_CLEANUP_CLOSURE_OUTCOME_INVALID"
  );
}

/* -------------------------------------------------------------------------- */
/* Centrale verwerking van één gestarte webbetaling                            */
/* -------------------------------------------------------------------------- */

async function processClaim(
  admin: SupabaseClient,
  stripe: Stripe,
  claim: CleanupClaim,
  startedAt: number
): Promise<CleanupDecision> {
  let attempt = await readAttempt(admin, claim);

  const previousOutcome = existingOutcome(attempt);

  if (previousOutcome) {
    return previousOutcome;
  }

  let sessionId =
    attempt.stripe_checkout_session_id;

  /*
   * 1. Onderbroken sessieaanmaak.
   */

  if (!sessionId) {
    if (
      attempt.status !== "creating" ||
      claim.action !== "recover_session"
    ) {
      return review(
        "EMBEDDED_SESSION_REFERENCE_MISSING"
      );
    }

    const recovery = await findExistingSession(
      stripe,
      attempt,
      claim,
      startedAt
    );

    if (recovery.state === "ambiguous") {
      return review(
        "EMBEDDED_MULTIPLE_SESSION_MATCHES"
      );
    }

    if (recovery.state === "incomplete") {
      return review(
        "EMBEDDED_SESSION_SEARCH_INCOMPLETE"
      );
    }

    if (recovery.state === "not_found") {
      /*
       * Geen resultaat is geen bewijs dat er nooit
       * een Stripe-aanvraag is verwerkt.
       *
       * De database plant hercontrole en escaleert
       * na herhaalde technische onzekerheid.
       */

      return {
        outcome: "error",
      };
    }

    if (recovery.state !== "found") {
      return review(
        "EMBEDDED_RECOVERY_UNKNOWN"
      );
    }

    sessionId = recovery.sessionId;
  }

  if (
    !SESSION_PATTERN.test(sessionId) ||
    sessionId.length > 255
  ) {
    return review(
      "EMBEDDED_INVALID_SESSION_REFERENCE"
    );
  }

  /*
   * 2. Actuele Stripe-sessie ophalen.
   */

  assertExecutionTime(claim, startedAt);

  let session =
    await stripe.checkout.sessions.retrieve(
      sessionId
    );

  if (session.id !== sessionId) {
    throw new Error(
      "EMBEDDED_CLEANUP_SESSION_ID_MISMATCH"
    );
  }

  validateSession(session, attempt);

  /*
   * 3. Betaling inmiddels ontvangen.
   */

  if (session.payment_status === "paid") {
    assertExecutionTime(claim, startedAt, 35_000);

    return synchronizePayment(
      session.id,
      attempt
    );
  }

  /*
   * 4. Controleer een eventuele PaymentIntent.
   */

  assertExecutionTime(claim, startedAt);

  let intent = await readIntent(
    stripe,
    session,
    attempt
  );

  if (intent?.status === "succeeded") {
    assertExecutionTime(claim, startedAt, 35_000);

    return synchronizePayment(
      session.id,
      attempt
    );
  }

  if (
    intent &&
    intent.amount_received !== 0
  ) {
    return review(
      "EMBEDDED_NONZERO_RECEIVED_AMOUNT"
    );
  }

  if (
    intent?.status === "processing" ||
    intent?.status === "requires_action"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (intent?.status === "requires_capture") {
    return review(
      "EMBEDDED_CAPTURE_REQUIRES_REVIEW"
    );
  }

  if (
    session.status === "complete" &&
    session.payment_status !== "paid"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  /*
   * 5. Gevonden maar nog niet gekoppelde sessie.
   */

  if (!attempt.stripe_checkout_session_id) {
    if (
      session.status !== "open" ||
      session.payment_status !== "unpaid"
    ) {
      /*
       * De bestaande attachment-RPC accepteert voor een
       * nieuwe koppeling uitsluitend open/onbetaalde
       * Stripe-sessies.
       *
       * Een reeds verlopen, niet-gekoppelde sessie niet
       * alsnog als open registreren.
       */

      return review(
        "EMBEDDED_UNLINKED_TERMINAL_SESSION"
      );
    }

    const attachment = await attachRecoveredSession(
      admin,
      attempt,
      session
    );

    if (
      attachment.outcome !== "session_recovered"
    ) {
      return attachment;
    }

    attempt = await readAttempt(admin, claim);

    const updatedOutcome = existingOutcome(
      attempt
    );

    if (updatedOutcome) {
      return updatedOutcome;
    }

    if (
      attempt.stripe_checkout_session_id !==
      session.id
    ) {
      throw new Error(
        "EMBEDDED_RECOVERY_LINK_NOT_CONFIRMED"
      );
    }

    if (
      Date.parse(attempt.reservation_expires_at) >
      Date.now()
    ) {
      return {
        outcome: "session_recovered",
      };
    }
  }

  /*
   * 6. Commerciële reservering nog geldig.
   */

  if (
    Date.parse(attempt.reservation_expires_at) >
    Date.now()
  ) {
    return {
      outcome: "not_due",
    };
  }

  /*
   * 7. Een nog openstaande Stripe Checkout Session
   * gecontroleerd beëindigen.
   *
   * Nooit zelfstandig een PaymentIntent van Checkout
   * annuleren. De Checkout Session wordt beëindigd.
   */

  if (
    session.status === "open" &&
    session.payment_status === "unpaid"
  ) {
    if (
      intent &&
      ![
        "requires_payment_method",
        "requires_confirmation",
        "canceled",
      ].includes(intent.status)
    ) {
      return {
        outcome: "payment_pending",
      };
    }

    attempt = await readAttempt(admin, claim);

    const currentOutcome = existingOutcome(
      attempt
    );

    if (currentOutcome) {
      return currentOutcome;
    }

    if (
      attempt.stripe_checkout_session_id !==
        session.id ||
      !["open", "processing"].includes(
        attempt.status
      ) ||
      Date.parse(attempt.reservation_expires_at) >
        Date.now()
    ) {
      return review(
        "EMBEDDED_CONTEXT_CHANGED_BEFORE_EXPIRY"
      );
    }

    validateSession(session, attempt);

    assertExecutionTime(claim, startedAt, 25_000);

    try {
      await stripe.checkout.sessions.expire(
        session.id,
        {},
        {
          idempotencyKey:
            `gowtrain-embedded-expire/${attempt.id}`,
        }
      );
    } catch {
      /*
       * Geen blinde herhaling.
       *
       * De sessie kan inmiddels verlopen, betaald of
       * al door een ander proces verwerkt zijn.
       * Daarom altijd de actuele toestand herlezen.
       */
    }

    /*
     * Het antwoord van expire nooit zelfstandig
     * als financieel eindbewijs gebruiken.
     */

    assertExecutionTime(claim, startedAt);

    session =
      await stripe.checkout.sessions.retrieve(
        sessionId
      );

    if (session.id !== sessionId) {
      throw new Error(
        "EMBEDDED_EXPIRY_SESSION_ID_MISMATCH"
      );
    }

    validateSession(session, attempt);

    if (session.payment_status === "paid") {
      assertExecutionTime(
        claim,
        startedAt,
        35_000
      );

      return synchronizePayment(
        session.id,
        attempt
      );
    }

    assertExecutionTime(claim, startedAt);

    intent = await readIntent(
      stripe,
      session,
      attempt
    );

    if (intent?.status === "succeeded") {
      assertExecutionTime(
        claim,
        startedAt,
        35_000
      );

      return synchronizePayment(
        session.id,
        attempt
      );
    }
  }

  /*
   * 8. Definitieve financiële uitkomst beoordelen.
   */

  if (
    intent?.status === "processing" ||
    intent?.status === "requires_action"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (
    intent?.status === "requires_capture" ||
    (
      intent !== null &&
      intent.amount_received !== 0
    )
  ) {
    return review(
      "EMBEDDED_PAYMENT_OUTCOME_UNCERTAIN"
    );
  }

  if (
    session.status === "complete" &&
    session.payment_status !== "paid"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (
    session.status !== "expired" ||
    session.payment_status !== "unpaid"
  ) {
    return {
      outcome: "error",
    };
  }

  if (
    intent !== null &&
    intent.status !== "canceled"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  /*
   * 9. Alleen een definitief onbetaalde reservering
   * door de database laten afsluiten.
   */

  assertExecutionTime(claim, startedAt, 5_000);

  return closeExpiredReservation(
    admin,
    claim,
    attempt,
    session,
    intent
  );
}

/* -------------------------------------------------------------------------- */
/* Publieke server-side workerhelper                                           */
/* -------------------------------------------------------------------------- */

/**
 * Verwerkt maximaal één gestarte Embedded-betaling per aanroep.
 *
 * De bestaande ongebruikte reserveringsbatch en native
 * PaymentSheet-verwerking blijven afzonderlijk bestaan.
 *
 * Geen persoonsgegevens, claimtokens, client secrets of
 * volledige Stripe-objecten loggen of retourneren.
 */

export async function processEmbeddedPaymentCleanup(
  admin: SupabaseClient
): Promise<EmbeddedCleanupResult> {
  const startedAt = Date.now();

  let stage = "configuration";

  let claim: CleanupClaim | null = null;

  let decision: CleanupDecision | null = null;

  let finishRequested = false;

  try {
    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error(
        "EMBEDDED_CLEANUP_TEST_MODE_REQUIRED"
      );
    }

    const stripe = new Stripe(stripeKey, {
      timeout: STRIPE_TIMEOUT_MS,
      maxNetworkRetries: 0,
    });

    stage = "claim";

    claim = await claimCleanupJob(admin);

    if (!claim) {
      return {
        success: true,
        state: "idle",
        processed: 0,
      };
    }

    stage = claim.action;

    decision = await processClaim(
      admin,
      stripe,
      claim,
      startedAt
    );

    stage = "finish_claim";

    finishRequested = true;

    const recorded = await finishCleanupJob(
      admin,
      claim,
      decision
    );

    if (!recorded) {
      throw new Error(
        "EMBEDDED_CLEANUP_FINISH_NOT_CONFIRMED"
      );
    }

    if (decision.outcome === "error") {
      return {
        success: false,
        state: "error",
        processed: 1,
        stage: "payment_verification",
        diagnosticRecorded: true,
        outcome: "error",
      };
    }

    return {
      success: true,
      state: "checked",
      processed: 1,
      outcome: decision.outcome,
      diagnosticRecorded: true,
    };
  } catch {
    let diagnosticRecorded = false;

    /*
     * Alleen de administratieve foutregistratie uitvoeren
     * wanneer de afronding nog niet is aangevraagd.
     *
     * Geen Stripe-opdracht herhalen bij een onzekere uitkomst.
     */

    if (claim && !finishRequested) {
      try {
        diagnosticRecorded = await finishCleanupJob(
          admin,
          claim,
          decision ?? {
            outcome: "error",
          }
        );
      } catch {
        diagnosticRecorded = false;
      }
    }

    return {
      success: false,
      state: "error",
      processed: decision ? 1 : 0,
      stage,
      diagnosticRecorded,
      outcome: decision?.outcome ?? null,
    };
  }
}