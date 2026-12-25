import "server-only";

import Stripe from "stripe";

import type {
  SupabaseClient,
} from "@supabase/supabase-js";

import {
  nativePackagePaymentMetadata,
  syncNativePackagePayment,
} from "@/lib/sync-native-package-payment";

/* -------------------------------------------------------------------------- */
/* GT-011 — Automatische native pakketverwerking                               */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const STRIPE_TIMEOUT_MS = 10_000;

const MAX_RECOVERY_PAGES = 3;

const MINIMUM_LEASE_MS = 95_000;

const EXECUTION_BUDGET_MS = 75_000;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type CleanupOutcome =
  | "not_due"
  | "intent_recovered"
  | "payment_pending"
  | "payment_applied"
  | "closed"
  | "already_closed"
  | "requires_review"
  | "error";

type CleanupDecision = {
  outcome: CleanupOutcome;
  reviewCode?: string;
};

type NativePackageClaim = {
  attemptId: string;
  packageId: string;
  claimToken: string;
  leaseExpiresAt: string;

  action:
    | "recover_intent"
    | "verify_intent";
};

type NativePackageAttempt = {
  id: string;
  package_id: string;
  booking_id: string | null;
  player_id: string;
  trainer_id: string;

  checkout_mode: string;
  status: string;

  amount_cents: number;
  currency: string;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_idempotency_key: string;

  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_session_expires_at: string | null;

  first_stripe_request_at: string;
  reservation_expires_at: string;

  checkout_parameters: unknown;
  purchase_snapshot: unknown;

  paid_at: string | null;
  closed_at: string | null;

  native_cleanup_token: string | null;
  native_cleanup_locked_until: string | null;
};

type PackageSnapshot = {
  participantCount: number;
  lessonCount: number;
  maxParticipants: number;
  originalFirstLessonAt: string;
};

type IntentRecoveryResult =
  | {
      state: "found";
      intentId: string;
    }
  | {
      state:
        | "not_found"
        | "ambiguous"
        | "incomplete";
    };

export type NativePackageCleanupResult =
  | {
      success: true;
      state: "idle";
      processed: 0;
    }
  | {
      success: true;
      state: "checked";
      processed: 1;

      outcome: Exclude<
        CleanupOutcome,
        "error"
      >;

      diagnosticRecorded: true;
    }
  | {
      success: false;
      state: "error";

      processed: 0 | 1;

      stage: string;

      outcome: CleanupOutcome | null;

      diagnosticRecorded: boolean;
    };

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_CONFIGURATION_MISSING"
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

function isUuid(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function validTime(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function positiveInteger(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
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
  claim: NativePackageClaim,
  startedAt: number,
  requiredMs = 12_000
): void {
  const now = Date.now();

  if (
    Date.parse(claim.leaseExpiresAt) <=
      now + requiredMs ||
    startedAt + EXECUTION_BUDGET_MS <=
      now + requiredMs
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_TIME_LIMIT"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Werkopdracht claimen                                                        */
/* -------------------------------------------------------------------------- */

async function claimCleanupJob(
  admin: SupabaseClient
): Promise<NativePackageClaim | null> {
  const { data, error } = await admin.rpc(
    "claim_native_package_cleanup_v1"
  );

  if (error || !isObject(data)) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_CLAIM_FAILED"
    );
  }

  if (data.state === "idle") {
    return null;
  }

  if (
    data.state !== "claimed" ||
    !isUuid(data.attempt_id) ||
    !isUuid(data.package_id) ||
    !isUuid(data.claim_token) ||
    !validTime(data.lease_expires_at) ||
    Date.parse(data.lease_expires_at) <=
      Date.now() + MINIMUM_LEASE_MS ||
    (
      data.action !== "recover_intent" &&
      data.action !== "verify_intent"
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_CLAIM_INVALID"
    );
  }

  return {
    attemptId: data.attempt_id,
    packageId: data.package_id,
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
  claim: NativePackageClaim,
  decision: CleanupDecision
): Promise<boolean> {
  /*
   * De afsluitfunctie verwijdert bij een succesvolle
   * afsluiting zelf de claim.
   *
   * Voor closed is dus geen tweede finish-RPC nodig.
   */

  if (
    decision.outcome === "closed" ||
    decision.outcome === "already_closed"
  ) {
    return true;
  }

  const { data, error } = await admin.rpc(
    "finish_native_package_cleanup_v1",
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
/* Actuele betaalpoging ophalen                                                */
/* -------------------------------------------------------------------------- */

async function readAttempt(
  admin: SupabaseClient,
  claim: NativePackageClaim
): Promise<NativePackageAttempt> {
  const { data, error } = await admin
    .from("checkout_attempts")
    .select(`
      id,
      package_id,
      booking_id,
      player_id,
      trainer_id,
      checkout_mode,
      status,
      amount_cents,
      currency,
      stripe_livemode,
      funds_flow,
      stripe_idempotency_key,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_session_expires_at,
      first_stripe_request_at,
      reservation_expires_at,
      checkout_parameters,
      purchase_snapshot,
      paid_at,
      closed_at,
      native_cleanup_token,
      native_cleanup_locked_until
    `)
    .eq("id", claim.attemptId)
    .eq("package_id", claim.packageId)
    .maybeSingle();

  if (
    error ||
    !data ||
    data.id !== claim.attemptId ||
    data.package_id !== claim.packageId ||
    data.booking_id !== null ||
    !isUuid(data.player_id) ||
    !isUuid(data.trainer_id) ||
    data.checkout_mode !== "paymentsheet" ||
    data.stripe_livemode !== false ||
    data.funds_flow !== "separate_transfers_v1" ||
    data.currency !== "eur" ||
    !positiveInteger(data.amount_cents) ||
    data.stripe_checkout_session_id !== null ||
    data.stripe_session_expires_at !== null ||
    !validTime(data.first_stripe_request_at) ||
    !validTime(data.reservation_expires_at) ||
    !isObject(data.checkout_parameters) ||
    !isObject(data.purchase_snapshot) ||
    data.stripe_idempotency_key !==
      `gowtrain-checkout-attempt/${data.id}`
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_ATTEMPT_INVALID"
    );
  }

  return data as NativePackageAttempt;
}

function assertClaimOwnership(
  attempt: NativePackageAttempt,
  claim: NativePackageClaim
): void {
  if (
    attempt.native_cleanup_token !==
      claim.claimToken ||
    !validTime(
      attempt.native_cleanup_locked_until
    ) ||
    Date.parse(
      attempt.native_cleanup_locked_until
    ) <= Date.now()
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_CLAIM_LOST"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Vastgelegde pakketplanning controleren                                      */
/* -------------------------------------------------------------------------- */

function readSnapshot(
  attempt: NativePackageAttempt
): PackageSnapshot {
  const snapshot = attempt.purchase_snapshot;

  if (
    !isObject(snapshot) ||
    snapshot.snapshot_version !== 2 ||
    snapshot.package_id !== attempt.package_id ||
    !positiveInteger(snapshot.lesson_count) ||
    ![5, 8, 10, 12].includes(
      snapshot.lesson_count
    ) ||
    !positiveInteger(snapshot.participant_count) ||
    snapshot.participant_count > 4 ||
    !positiveInteger(snapshot.max_participants) ||
    snapshot.max_participants > 4 ||
    snapshot.participant_count >
      snapshot.max_participants ||
    !validTime(snapshot.original_first_lesson_at) ||
    !Array.isArray(snapshot.slots) ||
    snapshot.slots.length !== snapshot.lesson_count
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_SNAPSHOT_INVALID"
    );
  }

  const first: unknown = snapshot.slots[0];

  if (
    !isObject(first) ||
    !validTime(first.starts_at) ||
    Date.parse(first.starts_at) !==
      Date.parse(snapshot.original_first_lesson_at)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_FIRST_LESSON_INVALID"
    );
  }

  return {
    participantCount:
      snapshot.participant_count,

    lessonCount:
      snapshot.lesson_count,

    maxParticipants:
      snapshot.max_participants,

    originalFirstLessonAt:
      snapshot.original_first_lesson_at,
  };
}

function expectedMetadata(
  attempt: NativePackageAttempt
): Record<string, string> {
  const snapshot = readSnapshot(attempt);

  return nativePackagePaymentMetadata({
    attemptId: attempt.id,

    packageId: attempt.package_id,

    trainerId: attempt.trainer_id,

    playerId: attempt.player_id,

    participantCount:
      snapshot.participantCount,

    lessonCount:
      snapshot.lessonCount,
  });
}

/* -------------------------------------------------------------------------- */
/* Oorspronkelijke Stripe-voorbereiding controleren                             */
/* -------------------------------------------------------------------------- */

function validatePreparation(
  attempt: NativePackageAttempt
): void {
  const parameters = attempt.checkout_parameters;

  if (
    !isObject(parameters) ||
    parameters.amount !== attempt.amount_cents ||
    parameters.currency !== attempt.currency ||
    parameters.capture_method !== "automatic" ||
    parameters.confirmation_method !== "automatic" ||
    parameters.transfer_data != null ||
    parameters.on_behalf_of != null ||
    parameters.application_fee_amount != null ||
    !Array.isArray(parameters.payment_method_types) ||
    parameters.payment_method_types.length !== 2 ||
    !parameters.payment_method_types.includes(
      "card"
    ) ||
    !parameters.payment_method_types.includes(
      "ideal"
    ) ||
    !metadataMatches(
      parameters.metadata,
      expectedMetadata(attempt)
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_PREPARATION_INVALID"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent controleren                                                   */
/* -------------------------------------------------------------------------- */

function validateIntent(
  intent: Stripe.PaymentIntent,
  attempt: NativePackageAttempt
): void {
  if (
    !INTENT_PATTERN.test(intent.id) ||
    intent.id.length > 255 ||
    intent.object !== "payment_intent" ||
    intent.livemode !== false ||
    intent.amount !== attempt.amount_cents ||
    intent.currency !== attempt.currency ||
    (
      intent.capture_method !== "automatic" &&
      intent.capture_method !== "automatic_async"
    ) ||
    intent.confirmation_method !== "automatic" ||
    intent.transfer_data != null ||
    intent.on_behalf_of != null ||
    intent.application_fee_amount != null ||
    intent.customer != null ||
    intent.setup_future_usage != null ||
    !metadataMatches(
      intent.metadata,
      expectedMetadata(attempt)
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_INTENT_MISMATCH"
    );
  }

  if (
    attempt.stripe_payment_intent_id !== null &&
    attempt.stripe_payment_intent_id !== intent.id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_INTENT_CONFLICT"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Bestaande administratieve uitkomst                                          */
/* -------------------------------------------------------------------------- */

function existingOutcome(
  attempt: NativePackageAttempt
): CleanupDecision | null {
  if (
    attempt.status === "paid" &&
    validTime(attempt.paid_at) &&
    attempt.stripe_payment_intent_id !== null
  ) {
    return {
      outcome: "payment_applied",
    };
  }

  if (attempt.status === "review_required") {
    return review(
      "NATIVE_PACKAGE_EXISTING_REVIEW"
    );
  }

  if (
    attempt.status === "expired" &&
    validTime(attempt.closed_at) &&
    attempt.paid_at === null &&
    attempt.native_cleanup_token === null &&
    attempt.native_cleanup_locked_until === null
  ) {
    return {
      outcome: "already_closed",
    };
  }

  if (
    attempt.paid_at !== null ||
    attempt.closed_at !== null ||
    ![
      "creating",
      "open",
      "payment_processing",
    ].includes(attempt.status)
  ) {
    return review(
      "NATIVE_PACKAGE_UNEXPECTED_STATE"
    );
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Onderbroken PaymentIntent-aanmaak herstellen                                */
/* -------------------------------------------------------------------------- */

async function findExistingPaymentIntent(
  stripe: Stripe,
  attempt: NativePackageAttempt,
  claim: NativePackageClaim,
  startedAt: number
): Promise<IntentRecoveryResult> {
  /*
   * Uitsluitend bestaande PaymentIntents zoeken.
   *
   * Geen nieuwe PaymentIntent aanmaken vanuit
   * de automatische herstelprocedure.
   */

  const firstRequestAt = Math.floor(
    Date.parse(attempt.first_stripe_request_at) /
      1000
  );

  const currentTime = Math.floor(
    Date.now() / 1000
  );

  if (
    !Number.isFinite(firstRequestAt) ||
    firstRequestAt > currentTime + 120
  ) {
    return {
      state: "incomplete",
    };
  }

  const lowerBound = firstRequestAt - 120;

  /*
   * De oorspronkelijke aanmaak kan door een
   * netwerkonderbreking vertraagd zijn.
   *
   * De volledige periode vanaf de voorbereiding
   * tot het controlemoment onderzoeken, binnen
   * de begrensde paginering.
   */

  const upperBound = currentTime;

  const matches = new Set<string>();

  let cursor: string | undefined;

  for (
    let pageNumber = 0;
    pageNumber < MAX_RECOVERY_PAGES;
    pageNumber += 1
  ) {
    assertExecutionTime(
      claim,
      startedAt
    );

    const page =
      await stripe.paymentIntents.list({
        limit: 100,

        created: {
          gte: lowerBound,
          lte: upperBound,
        },

        ...(cursor
          ? { starting_after: cursor }
          : {}),
      });

    for (const intent of page.data) {
      const metadata = intent.metadata ?? {};

      const matchingAttempt =
        metadata.gowtrain_package_payment_attempt_id ===
        attempt.id;

      if (!matchingAttempt) {
        continue;
      }

      if (
        metadata.gowtrain_package_id !==
          attempt.package_id ||
        metadata.gowtrain_player_id !==
          attempt.player_id ||
        metadata.gowtrain_trainer_id !==
          attempt.trainer_id
      ) {
        return {
          state: "ambiguous",
        };
      }

      validateIntent(
        intent,
        attempt
      );

      matches.add(intent.id);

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

        intentId:
          Array.from(matches)[0],
      };
    }

    const lastIntent =
      page.data[page.data.length - 1];

    if (!lastIntent) {
      return {
        state: "incomplete",
      };
    }

    cursor = lastIntent.id;
  }

  /*
   * Een gedeeltelijk onderzochte Stripe-historie
   * is onvoldoende bewijs voor automatische verwerking.
   */

  return {
    state: "incomplete",
  };
}

/* -------------------------------------------------------------------------- */
/* Teruggevonden PaymentIntent koppelen                                        */
/* -------------------------------------------------------------------------- */

async function attachRecoveredIntent(
  admin: SupabaseClient,
  attempt: NativePackageAttempt,
  intent: Stripe.PaymentIntent,
  claim: NativePackageClaim
): Promise<NativePackageAttempt> {
  validateIntent(
    intent,
    attempt
  );

  assertClaimOwnership(
    attempt,
    claim
  );

  const now = new Date().toISOString();

  /*
   * Alleen een bestaande creating-poging herstellen.
   *
   * Geen nieuwe reservering.
   * Geen verlenging van de betaaltermijn.
   * Geen overschrijving van betaalde pogingen.
   */

  const {
    error: attachmentError,
  } = await admin
    .from("checkout_attempts")
    .update({
      stripe_payment_intent_id:
        intent.id,

      status:
        intent.status === "processing" ||
        intent.status === "succeeded"
          ? "payment_processing"
          : "open",

      last_stripe_check_at: now,

      updated_at: now,
    })
    .eq("id", attempt.id)
    .eq("package_id", attempt.package_id)
    .eq("player_id", attempt.player_id)
    .eq("trainer_id", attempt.trainer_id)
    .eq("checkout_mode", "paymentsheet")
    .eq("stripe_livemode", false)
    .eq("status", "creating")
    .eq("native_cleanup_token", claim.claimToken)
    .eq("amount_cents", intent.amount)
    .eq("currency", intent.currency)
    .gt("native_cleanup_locked_until", now)
    .is("booking_id", null)
    .is("stripe_checkout_session_id", null)
    .is("stripe_payment_intent_id", null)
    .is("paid_at", null)
    .is("closed_at", null);

  if (attachmentError) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_ATTACHMENT_FAILED"
    );
  }

  /*
   * Altijd opnieuw lezen.
   *
   * Een gelijktijdige webhook kan de betaling
   * ondertussen al verwerkt hebben.
   */

  const current = await readAttempt(
    admin,
    claim
  );

  if (
    current.stripe_payment_intent_id !== intent.id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_ATTACHMENT_UNCONFIRMED"
    );
  }

  return current;
}

/* -------------------------------------------------------------------------- */
/* Succesvolle pakketbetaling verwerken                                        */
/* -------------------------------------------------------------------------- */

async function synchronizePayment(
  attempt: NativePackageAttempt,
  intentId: string
): Promise<CleanupDecision> {
  const result =
    await syncNativePackagePayment(
      intentId
    );

  if (
    !result.handled ||
    result.attemptId !== attempt.id ||
    result.packageId !== attempt.package_id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_SYNC_MISMATCH"
    );
  }

  if (
    result.outcome === "applied" ||
    result.outcome === "already_applied"
  ) {
    if (result.financialReviewRequired) {
      /*
       * Een eerdere aankoop kan inmiddels een refund
       * of betaalgeschil hebben.
       *
       * De oorspronkelijke aankoop blijft behouden.
       */

      console.warn(
        "Gowtrain native pakketbetaling vereist financiële controle.",
        {
          code:
            "NATIVE_PACKAGE_FINANCIAL_REVIEW",
        }
      );
    }

    return {
      outcome: "payment_applied",
    };
  }

  if (result.outcome === "needs_review") {
    return review(
      result.reviewCode
    );
  }

  if (result.outcome === "payment_pending") {
    return {
      outcome: "payment_pending",
    };
  }

  throw new Error(
    "NATIVE_PACKAGE_CLEANUP_SUCCESS_NOT_CONFIRMED"
  );
}

/* -------------------------------------------------------------------------- */
/* Definitief onbetaalde pakketreservering afsluiten                           */
/* -------------------------------------------------------------------------- */

async function closeCancelledPayment(
  admin: SupabaseClient,
  attempt: NativePackageAttempt,
  claim: NativePackageClaim,
  intent: Stripe.PaymentIntent
): Promise<CleanupDecision> {
  if (
    intent.status !== "canceled" ||
    intent.amount_received !== 0 ||
    !positiveInteger(intent.canceled_at) ||
    intent.id !== attempt.stripe_payment_intent_id
  ) {
    return review(
      "NATIVE_PACKAGE_CANCELLATION_UNCONFIRMED"
    );
  }

  validateIntent(
    intent,
    attempt
  );

  assertClaimOwnership(
    attempt,
    claim
  );

  /*
   * Alleen noodzakelijke Stripe-bewijsgegevens.
   *
   * Geen client secret of volledige Stripe-objecten
   * naar Supabase sturen.
   */

  const { data, error } = await admin.rpc(
    "close_cancelled_native_package_payment_v1",
    {
      p_attempt_id: attempt.id,

      p_claim_token: claim.claimToken,

      p_payment_intent: {
        id: intent.id,

        object: intent.object,

        status: intent.status,

        livemode: intent.livemode,

        amount: intent.amount,

        amount_received:
          intent.amount_received,

        currency: intent.currency,

        canceled_at: intent.canceled_at,

        transfer_data:
          intent.transfer_data,

        on_behalf_of:
          intent.on_behalf_of,

        application_fee_amount:
          intent.application_fee_amount,

        metadata: intent.metadata,
      },
    }
  );

  if (error || !isObject(data)) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_CLOSE_NOT_CONFIRMED"
    );
  }

  if (
    data.outcome === "closed" ||
    data.outcome === "already_closed"
  ) {
    if (
      data.attempt_id !== attempt.id ||
      data.package_id !== attempt.package_id
    ) {
      throw new Error(
        "NATIVE_PACKAGE_CLEANUP_CLOSE_CONTEXT_INVALID"
      );
    }

    /*
     * De afsluit-RPC verwerkt de claim zelf.
     * Controleer de werkelijk opgeslagen eindstatus.
     */

    const {
      data: stored,
      error: storedError,
    } = await admin
      .from("checkout_attempts")
      .select(`
        id,
        package_id,
        status,
        paid_at,
        closed_at,
        stripe_payment_intent_id,
        native_cleanup_token,
        native_cleanup_locked_until
      `)
      .eq("id", attempt.id)
      .eq("package_id", attempt.package_id)
      .maybeSingle();

    if (
      storedError ||
      !stored ||
      stored.status !== "expired" ||
      stored.paid_at !== null ||
      !validTime(stored.closed_at) ||
      stored.stripe_payment_intent_id !==
        intent.id ||
      stored.native_cleanup_token !== null ||
      stored.native_cleanup_locked_until !== null
    ) {
      throw new Error(
        "NATIVE_PACKAGE_CLEANUP_STORED_CLOSURE_INVALID"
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
    const code =
      typeof data.reason === "string" &&
      /^[A-Z][A-Z0-9_]{0,79}$/.test(data.reason)
        ? data.reason
        : "NATIVE_PACKAGE_CLOSURE_REVIEW";

    return review(code);
  }

  throw new Error(
    "NATIVE_PACKAGE_CLEANUP_UNKNOWN_CLOSE_RESULT"
  );
}

/* -------------------------------------------------------------------------- */
/* Centrale werkopdracht                                                       */
/* -------------------------------------------------------------------------- */

async function processClaim(
  admin: SupabaseClient,
  stripe: Stripe,
  claim: NativePackageClaim,
  startedAt: number
): Promise<CleanupDecision> {
  let attempt = await readAttempt(
    admin,
    claim
  );

  const previous = existingOutcome(attempt);

  if (previous) {
    return previous;
  }

  assertClaimOwnership(
    attempt,
    claim
  );

  validatePreparation(attempt);

  let intentId =
    attempt.stripe_payment_intent_id;

  let recovered = false;

  /*
   * 1. Ontbrekende PaymentIntent herstellen.
   */

  if (!intentId) {
    if (
      attempt.status !== "creating" ||
      claim.action !== "recover_intent"
    ) {
      return review(
        "NATIVE_PACKAGE_INTENT_REFERENCE_MISSING"
      );
    }

    const recovery =
      await findExistingPaymentIntent(
        stripe,
        attempt,
        claim,
        startedAt
      );

    if (recovery.state === "ambiguous") {
      return review(
        "NATIVE_PACKAGE_MULTIPLE_INTENT_MATCHES"
      );
    }

    if (recovery.state === "incomplete") {
      return review(
        "NATIVE_PACKAGE_INTENT_SEARCH_INCOMPLETE"
      );
    }

    if (recovery.state === "not_found") {
      /*
       * Geen resultaat is geen bewijs dat Stripe
       * nooit een PaymentIntent heeft aangemaakt.
       *
       * Hercontrole via bestaande databasefunctie.
       * Na herhaalde onzekerheid volgt escalatie.
       */

      return {
        outcome: "error",
      };
    }

    if (recovery.state !== "found") {
      return review(
        "NATIVE_PACKAGE_RECOVERY_UNKNOWN"
      );
    }

    intentId = recovery.intentId;

    recovered = true;
  }

  if (
    !INTENT_PATTERN.test(intentId) ||
    intentId.length > 255
  ) {
    return review(
      "NATIVE_PACKAGE_INVALID_INTENT_REFERENCE"
    );
  }

  /*
   * 2. Actuele PaymentIntent rechtstreeks ophalen.
   */

  assertExecutionTime(
    claim,
    startedAt
  );

  let intent =
    await stripe.paymentIntents.retrieve(
      intentId
    );

  if (intent.id !== intentId) {
    throw new Error(
      "NATIVE_PACKAGE_CLEANUP_INTENT_ID_MISMATCH"
    );
  }

  validateIntent(
    intent,
    attempt
  );

  /*
   * 3. Teruggevonden betaalpoging duurzaam koppelen.
   */

  if (recovered) {
    attempt = await attachRecoveredIntent(
      admin,
      attempt,
      intent,
      claim
    );

    const updatedOutcome =
      existingOutcome(attempt);

    if (updatedOutcome) {
      return updatedOutcome;
    }

    assertClaimOwnership(
      attempt,
      claim
    );

    validatePreparation(attempt);

    validateIntent(
      intent,
      attempt
    );
  }

  /*
   * 4. Betaling inmiddels succesvol.
   */

  if (intent.status === "succeeded") {
    assertExecutionTime(
      claim,
      startedAt,
      35_000
    );

    return synchronizePayment(
      attempt,
      intent.id
    );
  }

  if (intent.amount_received !== 0) {
    return review(
      "NATIVE_PACKAGE_NONZERO_RECEIVED_AMOUNT"
    );
  }

  /*
   * 5. Lopende iDEAL- of kaartverificatie.
   *
   * Niet zelfstandig vrijgeven of annuleren.
   */

  if (
    intent.status === "processing" ||
    intent.status === "requires_action"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (intent.status === "requires_capture") {
    return review(
      "NATIVE_PACKAGE_CAPTURE_REQUIRES_REVIEW"
    );
  }

  /*
   * 6. Nog geldige reservering.
   */

  if (
    Date.parse(attempt.reservation_expires_at) >
    Date.now()
  ) {
    return {
      outcome: recovered
        ? "intent_recovered"
        : "not_due",
    };
  }

  /*
   * 7. Verlopen en nog niet betaalde PaymentIntent.
   *
   * Alleen annuleren wanneer de actuele Stripe-status
   * daarvoor geschikt is.
   */

  if (
    intent.status === "requires_payment_method" ||
    intent.status === "requires_confirmation"
  ) {
    /*
     * Laatste databasecontrole vóór annulering.
     */

    const latest = await readAttempt(
      admin,
      claim
    );

    const latestOutcome =
      existingOutcome(latest);

    if (latestOutcome) {
      return latestOutcome;
    }

    assertClaimOwnership(
      latest,
      claim
    );

    validatePreparation(latest);

    validateIntent(
      intent,
      latest
    );

    if (
      latest.id !== attempt.id ||
      latest.package_id !== attempt.package_id ||
      latest.player_id !== attempt.player_id ||
      latest.trainer_id !== attempt.trainer_id ||
      latest.stripe_payment_intent_id !==
        intent.id ||
      !["open", "payment_processing"].includes(
        latest.status
      ) ||
      Date.parse(latest.reservation_expires_at) >
        Date.now()
    ) {
      return review(
        "NATIVE_PACKAGE_CHANGED_BEFORE_CANCEL"
      );
    }

    attempt = latest;

    assertExecutionTime(
      claim,
      startedAt,
      25_000
    );

    try {
      await stripe.paymentIntents.cancel(
        intent.id,
        {
          cancellation_reason: "abandoned",
        },
        {
          idempotencyKey:
            `gowtrain-package-cancel/${attempt.id}`,
        }
      );
    } catch {
      /*
       * Geen blinde herhaling.
       *
       * De annulering kan zijn gelukt, maar de betaling
       * kan ook ondertussen zijn gestart of geslaagd.
       * Daarom altijd opnieuw ophalen.
       */
    }

    /*
     * Het cancelantwoord niet zelfstandig gebruiken
     * als definitief financieel bewijs.
     */

    assertExecutionTime(
      claim,
      startedAt
    );

    intent =
      await stripe.paymentIntents.retrieve(
        intentId
      );

    if (intent.id !== intentId) {
      throw new Error(
        "NATIVE_PACKAGE_CANCEL_INTENT_MISMATCH"
      );
    }

    validateIntent(
      intent,
      attempt
    );
  }

  /*
   * 8. Actuele Stripe-uitkomst na annulering.
   */

  if (intent.status === "succeeded") {
    assertExecutionTime(
      claim,
      startedAt,
      35_000
    );

    return synchronizePayment(
      attempt,
      intent.id
    );
  }

  if (intent.amount_received !== 0) {
    return review(
      "NATIVE_PACKAGE_PAYMENT_AMOUNT_UNCERTAIN"
    );
  }

  if (
    intent.status === "processing" ||
    intent.status === "requires_action"
  ) {
    return {
      outcome: "payment_pending",
    };
  }

  if (intent.status === "requires_capture") {
    return review(
      "NATIVE_PACKAGE_CAPTURE_UNCERTAIN"
    );
  }

  if (intent.status !== "canceled") {
    return {
      outcome: "error",
    };
  }

  /*
   * 9. Definitieve administratieve afsluiting.
   *
   * De database controleert opnieuw:
   *
   * - de financiële gegevens;
   * - de verwerkingsclaim;
   * - de pakketrelatie;
   * - bestaande aankopen;
   * - historische boekingen;
   * - bestaande refunds en transfers.
   */

  assertExecutionTime(
    claim,
    startedAt,
    5_000
  );

  return closeCancelledPayment(
    admin,
    attempt,
    claim,
    intent
  );
}

/* -------------------------------------------------------------------------- */
/* Centrale server-side workerhelper                                           */
/* -------------------------------------------------------------------------- */

/**
 * GT-011
 *
 * Verwerkt maximaal één gestarte native pakketbetaling
 * per aanroep.
 *
 * Nieuwe aankopen kunnen uitgeschakeld zijn terwijl
 * bestaande betalingen wel gecontroleerd moeten worden.
 *
 * Daarom wordt PACKAGE_PAYMENTSHEET_ENABLED hier niet
 * gebruikt als voorwaarde om bestaande betalingen
 * administratief af te handelen.
 */

export async function processNativePackageCleanup(
  admin: SupabaseClient
): Promise<NativePackageCleanupResult> {
  const startedAt = Date.now();

  let stage = "configuration";

  let claim: NativePackageClaim | null = null;

  let decision: CleanupDecision | null = null;

  let finishRequested = false;

  try {
    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    /*
     * LIVE-068:
     * Geen native productiebetalingen verwerken
     * met de huidige sandboxprocedure.
     */

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error(
        "NATIVE_PACKAGE_CLEANUP_TEST_MODE_REQUIRED"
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
        "NATIVE_PACKAGE_CLEANUP_FINISH_FAILED"
      );
    }

    if (decision.outcome === "error") {
      return {
        success: false,

        state: "error",

        processed: 1,

        stage: "payment_verification",

        outcome: "error",

        diagnosticRecorded: true,
      };
    }

    return {
      success: true,

      state: "checked",

      processed: 1,

      outcome: decision.outcome,

      diagnosticRecorded: true,
    };
  } catch (error: unknown) {
    let diagnosticRecorded = false;

    /*
     * Alleen administratieve foutregistratie.
     *
     * Geen nieuwe Stripe-aanmaak, annulering of
     * financiële verwerking vanuit deze foutafhandeling.
     */

    if (claim && !finishRequested) {
      try {
        diagnosticRecorded =
          await finishCleanupJob(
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

    const diagnosticCode =
      error instanceof Error &&
      /^NATIVE_PACKAGE_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "NATIVE_PACKAGE_CLEANUP_UNEXPECTED_ERROR";

    console.error(
      "Gowtrain native pakketverwerking niet bevestigd.",
      {
        revision: "native-package-cleanup-v1",
        stage,
        code: diagnosticCode,
        diagnosticRecorded,
      }
    );

    return {
      success: false,

      state: "error",

      processed: decision ? 1 : 0,

      stage,

      outcome: decision?.outcome ?? null,

      diagnosticRecorded,
    };
  }
}