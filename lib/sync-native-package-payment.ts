import "server-only";

import Stripe from "stripe";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAYMENT_INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const CHARGE_PATTERN =
  /^(ch|py)_[A-Za-z0-9]+$/;

const SUPPORTED_LESSON_COUNTS = [
  5,
  8,
  10,
  12,
];

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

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

  commission_rate_bps: number;
  commission_amount_cents: number;
  trainer_net_amount_cents: number;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_idempotency_key: string;

  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;

  checkout_parameters: unknown;
  purchase_snapshot: unknown;

  reservation_expires_at: string;
  stripe_session_expires_at: string | null;

  first_stripe_request_at: string | null;
  paid_at: string | null;
  closed_at: string | null;
};

type NativePackageSnapshot = {
  packageId: string;
  lessonCount: number;
  participantCount: number;
  maxParticipants: number;
  originalFirstLessonAt: string;
};

export type NativePackagePaymentSyncResult =
  | {
      handled: false;
    }
  | {
      handled: true;

      outcome:
        | "not_succeeded"
        | "payment_pending";

      attemptId: string;
      packageId: string;

      paymentRecorded: false;
    }
  | {
      handled: true;

      outcome: "needs_review";

      attemptId: string;
      packageId: string;

      paymentRecorded: boolean;

      reviewCode: string;
    }
  | {
      handled: true;

      outcome:
        | "applied"
        | "already_applied";

      attemptId: string;
      packageId: string;
      purchaseId: string;

      lessonCount: number;
      participantCount: number;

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
      "NATIVE_PACKAGE_CONFIGURATION_MISSING"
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

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function isPositiveInteger(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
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

/* -------------------------------------------------------------------------- */
/* Oorspronkelijke pakketregistratie                                           */
/* -------------------------------------------------------------------------- */

function readPackageSnapshot(
  attempt: NativePackageAttempt
): NativePackageSnapshot {
  const snapshot = attempt.purchase_snapshot;

  if (
    !isObject(snapshot) ||
    snapshot.snapshot_version !== 2 ||
    snapshot.package_id !== attempt.package_id ||
    typeof snapshot.package_title !== "string" ||
    !snapshot.package_title.trim() ||
    !isPositiveInteger(snapshot.lesson_count) ||
    !SUPPORTED_LESSON_COUNTS.includes(
      snapshot.lesson_count
    ) ||
    !isPositiveInteger(snapshot.participant_count) ||
    snapshot.participant_count > 4 ||
    !isPositiveInteger(snapshot.max_participants) ||
    snapshot.max_participants > 4 ||
    snapshot.participant_count >
      snapshot.max_participants ||
    !validTime(snapshot.original_first_lesson_at) ||
    !Array.isArray(snapshot.slots) ||
    snapshot.slots.length !== snapshot.lesson_count
  ) {
    throw new Error(
      "NATIVE_PACKAGE_SNAPSHOT_INVALID"
    );
  }

  const slotIds = new Set<string>();

  let previousStart = -Infinity;

  for (const slot of snapshot.slots) {
    if (
      !isObject(slot) ||
      !isUuid(slot.slot_id) ||
      slotIds.has(slot.slot_id) ||
      !validTime(slot.starts_at) ||
      !validTime(slot.ends_at) ||
      Date.parse(slot.ends_at) <=
        Date.parse(slot.starts_at) ||
      !isUuid(slot.location_id) ||
      (
        slot.sport !== "padel" &&
        slot.sport !== "tennis"
      ) ||
      slot.max_participants !==
        snapshot.max_participants
    ) {
      throw new Error(
        "NATIVE_PACKAGE_SCHEDULE_INVALID"
      );
    }

    const start = Date.parse(slot.starts_at);

    if (start <= previousStart) {
      throw new Error(
        "NATIVE_PACKAGE_SCHEDULE_ORDER_INVALID"
      );
    }

    slotIds.add(slot.slot_id);

    previousStart = start;
  }

  const firstSlot: unknown = snapshot.slots[0];

  if (
    !isObject(firstSlot) ||
    !validTime(firstSlot.starts_at) ||
    Date.parse(firstSlot.starts_at) !==
      Date.parse(snapshot.original_first_lesson_at)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_FIRST_LESSON_MISMATCH"
    );
  }

  return {
    packageId: attempt.package_id,

    lessonCount: snapshot.lesson_count,

    participantCount: snapshot.participant_count,

    maxParticipants: snapshot.max_participants,

    originalFirstLessonAt:
      snapshot.original_first_lesson_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Stripe-metadata                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Gedeelde metadata voor aanmaak en verificatie.
 *
 * Native pakketten krijgen een eigen herkenbare
 * metadataregistratie, los van native losse lessen
 * en bestaande websitebetalingen.
 */

export function nativePackagePaymentMetadata(input: {
  attemptId: string;
  packageId: string;
  trainerId: string;
  playerId: string;
  participantCount: number;
  lessonCount: number;
}): Record<string, string> {
  return {
    gowtrain_package_payment_attempt_id:
      input.attemptId,

    gowtrain_package_id:
      input.packageId,

    gowtrain_trainer_id:
      input.trainerId,

    gowtrain_player_id:
      input.playerId,

    gowtrain_payment_channel:
      "paymentsheet",

    gowtrain_booking_type:
      "package",

    gowtrain_funds_flow:
      "separate_transfers_v1",

    gowtrain_participant_count:
      String(input.participantCount),

    gowtrain_lesson_count:
      String(input.lessonCount),
  };
}

/* -------------------------------------------------------------------------- */
/* Betaalpoging ophalen                                                        */
/* -------------------------------------------------------------------------- */

async function readNativePackageAttempt(
  admin: SupabaseClient,
  attemptId: string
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
      commission_rate_bps,
      commission_amount_cents,
      trainer_net_amount_cents,
      stripe_livemode,
      funds_flow,
      stripe_idempotency_key,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      checkout_parameters,
      purchase_snapshot,
      reservation_expires_at,
      stripe_session_expires_at,
      first_stripe_request_at,
      paid_at,
      closed_at
    `)
    .eq("id", attemptId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(
      "NATIVE_PACKAGE_ATTEMPT_NOT_FOUND"
    );
  }

  if (
    data.id !== attemptId ||
    !isUuid(data.package_id) ||
    !isUuid(data.player_id) ||
    !isUuid(data.trainer_id) ||
    data.booking_id !== null ||
    data.checkout_mode !== "paymentsheet" ||
    data.stripe_livemode !== false ||
    data.funds_flow !== "separate_transfers_v1" ||
    data.currency !== "eur" ||
    !isPositiveInteger(data.amount_cents) ||
    data.stripe_checkout_session_id !== null ||
    data.stripe_session_expires_at !== null ||
    !validTime(data.reservation_expires_at) ||
    !validTime(data.first_stripe_request_at) ||
    !isObject(data.checkout_parameters) ||
    data.stripe_idempotency_key !==
      `gowtrain-checkout-attempt/${data.id}`
  ) {
    throw new Error(
      "NATIVE_PACKAGE_ATTEMPT_CONTEXT_INVALID"
    );
  }

  if (
    !Number.isSafeInteger(data.commission_rate_bps) ||
    data.commission_rate_bps < 0 ||
    data.commission_rate_bps > 3000 ||
    !Number.isSafeInteger(
      data.commission_amount_cents
    ) ||
    data.commission_amount_cents < 0 ||
    !Number.isSafeInteger(
      data.trainer_net_amount_cents
    ) ||
    data.trainer_net_amount_cents < 0 ||
    data.commission_amount_cents +
      data.trainer_net_amount_cents !==
      data.amount_cents
  ) {
    throw new Error(
      "NATIVE_PACKAGE_FINANCIAL_ALLOCATION_INVALID"
    );
  }

  return data as NativePackageAttempt;
}

/* -------------------------------------------------------------------------- */
/* Oorspronkelijke betaalvoorbereiding controleren                              */
/* -------------------------------------------------------------------------- */

function validatePreparedPayment(
  attempt: NativePackageAttempt,
  metadata: Record<string, string>
): void {
  const parameters = attempt.checkout_parameters;

  if (
    !isObject(parameters) ||
    parameters.amount !== attempt.amount_cents ||
    parameters.currency !== attempt.currency ||
    parameters.capture_method !== "automatic" ||
    parameters.confirmation_method !== "automatic" ||
    !metadataMatches(
      parameters.metadata,
      metadata
    ) ||
    !Array.isArray(parameters.payment_method_types) ||
    parameters.payment_method_types.length !== 2 ||
    !parameters.payment_method_types.includes("card") ||
    !parameters.payment_method_types.includes("ideal") ||
    parameters.transfer_data != null ||
    parameters.application_fee_amount != null ||
    parameters.on_behalf_of != null
  ) {
    throw new Error(
      "NATIVE_PACKAGE_PREPARATION_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Actuele Stripe PaymentIntent controleren                                    */
/* -------------------------------------------------------------------------- */

function validatePaymentIntent(
  intent: Stripe.PaymentIntent,
  expectedIntentId: string,
  attempt: NativePackageAttempt,
  metadata: Record<string, string>
): void {
  if (
    intent.id !== expectedIntentId ||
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
    intent.application_fee_amount != null ||
    intent.on_behalf_of != null ||
    intent.customer != null ||
    intent.setup_future_usage != null ||
    !metadataMatches(
      intent.metadata,
      metadata
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_INTENT_CONTEXT_MISMATCH"
    );
  }

  if (
    attempt.stripe_payment_intent_id !== null &&
    attempt.stripe_payment_intent_id !== intent.id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_INTENT_REFERENCE_CONFLICT"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe Charge controleren                                                   */
/* -------------------------------------------------------------------------- */

function validateCharge(
  charge: Stripe.Charge,
  chargeId: string,
  intent: Stripe.PaymentIntent,
  attempt: NativePackageAttempt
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
    throw new Error(
      "NATIVE_PACKAGE_CHARGE_CONTEXT_MISMATCH"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Financiële uitzondering registreren                                         */
/* -------------------------------------------------------------------------- */

async function registerPaymentReview(
  admin: SupabaseClient,
  attempt: NativePackageAttempt,
  paymentIntentId: string,
  reviewCode: string
): Promise<NativePackagePaymentSyncResult> {
  if (
    !/^[A-Z][A-Z0-9_]{0,79}$/.test(reviewCode)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_REVIEW_CODE_INVALID"
    );
  }

  /*
   * Een succesvolle, reeds geregistreerde aankoop
   * niet terugzetten naar review_required.
   *
   * Geen andere PaymentIntent overschrijven.
   */

  if (
    attempt.status === "paid" ||
    attempt.paid_at !== null ||
    (
      attempt.stripe_payment_intent_id !== null &&
      attempt.stripe_payment_intent_id !==
        paymentIntentId
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_REVIEW_STATE_CONFLICT"
    );
  }

  const checkedAt = new Date().toISOString();

  let update = admin
    .from("checkout_attempts")
    .update({
      status: "review_required",
      stripe_payment_intent_id: paymentIntentId,

      last_error: reviewCode,
      last_stripe_check_at: checkedAt,
      updated_at: checkedAt,
    })
    .eq("id", attempt.id)
    .eq("package_id", attempt.package_id)
    .eq("player_id", attempt.player_id)
    .eq("trainer_id", attempt.trainer_id)
    .eq("checkout_mode", "paymentsheet")
    .eq("stripe_livemode", false)
    .eq("status", attempt.status)
    .is("booking_id", null)
    .is("paid_at", null)
    .is("stripe_checkout_session_id", null);

  if (attempt.stripe_payment_intent_id === null) {
    update = update.is(
      "stripe_payment_intent_id",
      null
    );
  } else {
    update = update.eq(
      "stripe_payment_intent_id",
      paymentIntentId
    );
  }

  const { data, error } = await update
    .select(`
      id,
      package_id,
      status,
      stripe_payment_intent_id,
      last_error
    `)
    .maybeSingle();

  if (
    error ||
    !data ||
    data.id !== attempt.id ||
    data.package_id !== attempt.package_id ||
    data.status !== "review_required" ||
    data.stripe_payment_intent_id !==
      paymentIntentId ||
    data.last_error !== reviewCode
  ) {
    throw new Error(
      "NATIVE_PACKAGE_REVIEW_NOT_RECORDED"
    );
  }

  /*
   * De Stripe-referentie en beoordelingscode zijn
   * geregistreerd, maar er is nog geen pakketaankoop
   * bevestigd.
   */

  return {
    handled: true,
    outcome: "needs_review",

    attemptId: attempt.id,
    packageId: attempt.package_id,

    paymentRecorded: false,
    reviewCode,
  };
}

/* -------------------------------------------------------------------------- */
/* Centrale synchronisatie                                                     */
/* -------------------------------------------------------------------------- */

/**
 * GT-011 / LIVE-021 / LIVE-029 / LIVE-089
 *
 * Uitsluitend vanuit een vertrouwde servercontext aanroepen.
 *
 * Deze helper:
 *
 * - haalt de actuele PaymentIntent op bij Stripe;
 * - controleert de daadwerkelijke Charge;
 * - controleert pakket, koper en deelnemers;
 * - bevestigt het pakket via confirm_paid_package_v2;
 * - voorkomt dubbele aankoopregistraties;
 * - registreert gecontroleerde financiële uitzonderingen;
 * - maakt geen nieuwe betaling aan;
 * - voert geen refund of trainertransfer uit.
 */

export async function syncNativePackagePayment(
  paymentIntentId: string
): Promise<NativePackagePaymentSyncResult> {
  if (
    typeof paymentIntentId !== "string" ||
    paymentIntentId.length > 255 ||
    !PAYMENT_INTENT_PATTERN.test(paymentIntentId)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_INTENT_ID_INVALID"
    );
  }

  const stripeKey = requiredEnv("STRIPE_SECRET_KEY");

  /*
   * LIVE-068:
   * Productieondersteuning volgt in werkblok 3.
   */

  if (
    !stripeKey.startsWith("sk_test_") &&
    !stripeKey.startsWith("rk_test_")
  ) {
    throw new Error(
      "NATIVE_PACKAGE_TEST_MODE_REQUIRED"
    );
  }

  const stripe = new Stripe(stripeKey, {
    timeout: 15_000,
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
   * 1. Bestaande databasekoppeling controleren.
   */

  const {
    data: linkedAttempt,
    error: linkedError,
  } = await admin
    .from("checkout_attempts")
    .select(`
      id,
      package_id,
      checkout_mode
    `)
    .eq(
      "stripe_payment_intent_id",
      paymentIntentId
    )
    .maybeSingle();

  if (linkedError) {
    throw new Error(
      "NATIVE_PACKAGE_LINK_LOOKUP_FAILED"
    );
  }

  /*
   * 2. Actuele PaymentIntent rechtstreeks ophalen.
   */

  let intent: Stripe.PaymentIntent;

  try {
    intent = await stripe.paymentIntents.retrieve(
      paymentIntentId
    );
  } catch {
    throw new Error(
      "NATIVE_PACKAGE_STRIPE_LOOKUP_FAILED"
    );
  }

  if (
    intent.id !== paymentIntentId ||
    intent.livemode !== false
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STRIPE_IDENTITY_MISMATCH"
    );
  }

  const metadataAttemptId =
    intent.metadata
      ?.gowtrain_package_payment_attempt_id;

  /*
   * Geen native pakketbetaling.
   *
   * Andere betaalroutes mogen hun eigen
   * financiële verwerking uitvoeren.
   */

  if (!metadataAttemptId) {
    if (
      linkedAttempt?.checkout_mode ===
      "paymentsheet"
    ) {
      throw new Error(
        "NATIVE_PACKAGE_LINKED_METADATA_MISSING"
      );
    }

    return {
      handled: false,
    };
  }

  if (
    !isUuid(metadataAttemptId) ||
    metadataAttemptId !==
      metadataAttemptId.toLowerCase()
  ) {
    throw new Error(
      "NATIVE_PACKAGE_METADATA_INVALID"
    );
  }

  if (
    linkedAttempt &&
    (
      linkedAttempt.id !== metadataAttemptId ||
      linkedAttempt.checkout_mode !==
        "paymentsheet"
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_LINK_CONFLICT"
    );
  }

  /*
   * 3. Oorspronkelijke pakketregistratie controleren.
   */

  const attempt = await readNativePackageAttempt(
    admin,
    metadataAttemptId
  );

  const snapshot = readPackageSnapshot(attempt);

  const metadata = nativePackagePaymentMetadata({
    attemptId: attempt.id,
    packageId: attempt.package_id,
    trainerId: attempt.trainer_id,
    playerId: attempt.player_id,

    participantCount:
      snapshot.participantCount,

    lessonCount:
      snapshot.lessonCount,
  });

  validatePreparedPayment(attempt, metadata);

  validatePaymentIntent(
    intent,
    paymentIntentId,
    attempt,
    metadata
  );

  const baseResult = {
    handled: true as const,
    attemptId: attempt.id,
    packageId: attempt.package_id,
  };

  /*
   * 4. Niet-definitieve uitkomsten.
   *
   * Geen reservering vrijgeven.
   * Geen nieuwe betaling starten.
   */

  if (intent.status !== "succeeded") {
    if (
      attempt.status === "paid" ||
      attempt.paid_at !== null ||
      intent.amount_received !== 0
    ) {
      throw new Error(
        "NATIVE_PACKAGE_PAYMENT_STATUS_CONFLICT"
      );
    }

    if (
      intent.status === "processing" ||
      intent.status === "requires_action"
    ) {
      return {
        ...baseResult,
        outcome: "payment_pending",
        paymentRecorded: false,
      };
    }

    if (intent.status === "requires_capture") {
      return registerPaymentReview(
        admin,
        attempt,
        intent.id,
        "NATIVE_PACKAGE_CAPTURE_REVIEW"
      );
    }

    return {
      ...baseResult,
      outcome: "not_succeeded",
      paymentRecorded: false,
    };
  }

  /*
   * 5. Werkelijk ontvangen bedrag controleren.
   */

  if (
    intent.amount_received !==
      attempt.amount_cents
  ) {
    return registerPaymentReview(
      admin,
      attempt,
      intent.id,
      "NATIVE_PACKAGE_RECEIVED_AMOUNT_MISMATCH"
    );
  }

  const chargeId =
    typeof intent.latest_charge === "string"
      ? intent.latest_charge
      : intent.latest_charge?.id ?? null;

  if (
    !chargeId ||
    chargeId.length > 255 ||
    !CHARGE_PATTERN.test(chargeId)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CHARGE_NOT_AVAILABLE"
    );
  }

  /*
   * 6. Werkelijke Charge ophalen.
   */

  let charge: Stripe.Charge;

  try {
    charge = await stripe.charges.retrieve(
      chargeId
    );
  } catch {
    throw new Error(
      "NATIVE_PACKAGE_CHARGE_LOOKUP_FAILED"
    );
  }

  validateCharge(
    charge,
    chargeId,
    intent,
    attempt
  );

  /*
   * 7. Eventuele bestaande pakketaankoop controleren.
   */

  const {
    data: purchase,
    error: purchaseError,
  } = await admin
    .from("package_purchases")
    .select(`
      id,
      checkout_attempt_id,
      package_id,
      player_id,
      trainer_id,
      participant_count,
      lesson_count,
      total_price_cents,
      currency,
      payment_channel,
      stripe_livemode,
      funds_flow,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_charge_id,
      paid_at
    `)
    .eq("checkout_attempt_id", attempt.id)
    .maybeSingle();

  if (purchaseError) {
    throw new Error(
      "NATIVE_PACKAGE_PURCHASE_LOOKUP_FAILED"
    );
  }

  const financialReviewRequired =
    charge.refunded ||
    charge.amount_refunded !== 0 ||
    charge.disputed;

  if (purchase) {
    if (
      !isUuid(purchase.id) ||
      purchase.checkout_attempt_id !== attempt.id ||
      purchase.package_id !== attempt.package_id ||
      purchase.player_id !== attempt.player_id ||
      purchase.trainer_id !== attempt.trainer_id ||
      purchase.participant_count !==
        snapshot.participantCount ||
      purchase.lesson_count !==
        snapshot.lessonCount ||
      purchase.total_price_cents !==
        attempt.amount_cents ||
      purchase.currency !== attempt.currency ||
      purchase.payment_channel !== "paymentsheet" ||
      purchase.stripe_livemode !== false ||
      purchase.funds_flow !==
        "separate_transfers_v1" ||
      purchase.stripe_checkout_session_id !== null ||
      purchase.stripe_payment_intent_id !== intent.id ||
      purchase.stripe_charge_id !== charge.id ||
      !validTime(purchase.paid_at) ||
      attempt.status !== "paid" ||
      attempt.stripe_payment_intent_id !== intent.id ||
      !validTime(attempt.paid_at)
    ) {
      throw new Error(
        "NATIVE_PACKAGE_EXISTING_PURCHASE_MISMATCH"
      );
    }

    /*
     * Een latere annulering of refund niet ongedaan maken.
     */

    return {
      ...baseResult,

      outcome: "already_applied",

      purchaseId: purchase.id,

      lessonCount: snapshot.lessonCount,

      participantCount:
        snapshot.participantCount,

      paymentRecorded: true,

      financialReviewRequired,
    };
  }

  /*
   * 8. Financiële uitzonderingen vóór nieuwe aankoop.
   */

  if (financialReviewRequired) {
    return registerPaymentReview(
      admin,
      attempt,
      intent.id,
      "NATIVE_PACKAGE_REFUND_OR_DISPUTE"
    );
  }

  if (
    attempt.status === "review_required" ||
    attempt.status === "expired" ||
    attempt.status === "cancelled" ||
    attempt.closed_at !== null
  ) {
    return registerPaymentReview(
      admin,
      attempt,
      intent.id,
      "NATIVE_PACKAGE_PAYMENT_AFTER_CLOSURE"
    );
  }

  /*
   * De PaymentIntent moet duurzaam aan de oorspronkelijke
   * betaalpoging gekoppeld zijn.
   *
   * Herstel van een ontbrekende koppeling wordt door
   * de afzonderlijke aanmaak-/herstelprocedure verzorgd.
   */

  if (
    attempt.stripe_payment_intent_id !== intent.id ||
    attempt.status === "creating"
  ) {
    throw new Error(
      "NATIVE_PACKAGE_ATTACHMENT_PENDING"
    );
  }

  if (
    !["open", "payment_processing"].includes(
      attempt.status
    )
  ) {
    return registerPaymentReview(
      admin,
      attempt,
      intent.id,
      "NATIVE_PACKAGE_STATE_REQUIRES_REVIEW"
    );
  }

  if (
    Date.parse(snapshot.originalFirstLessonAt) <=
    Date.now()
  ) {
    return registerPaymentReview(
      admin,
      attempt,
      intent.id,
      "NATIVE_PACKAGE_PAYMENT_AFTER_START"
    );
  }

  /*
   * 9. Pakket en alle lessen atomair bevestigen.
   *
   * De database controleert de actuele planning,
   * financiële verdeling, deelnemers en boekingshistorie.
   */

  const {
    data: result,
    error: confirmationError,
  } = await admin.rpc(
    "confirm_paid_package_v2",
    {
      p_attempt_id: attempt.id,

      p_checkout_session_id: null,

      p_payment_intent_id: intent.id,

      p_charge_id: charge.id,

      p_amount_total: intent.amount_received,

      p_currency: intent.currency,

      p_stripe_livemode: intent.livemode,
    }
  );

  if (confirmationError) {
    /*
     * Alleen expliciet afgewezen financiële contexten
     * als beoordelingsgeval registreren.
     *
     * Bij een tijdelijk databaseprobleem, een lockconflict
     * of onbekende uitkomst niet veronderstellen dat de
     * aankoop definitief mislukt is.
     */

    if (confirmationError.code === "55P03") {
      throw new Error(
        "NATIVE_PACKAGE_CONFIRMATION_BUSY"
      );
    }

    const reviewReasons = new Set([
      "PACKAGE_V2_PURCHASE_CONFLICT",
      "PACKAGE_V2_PAYMENT_SOURCE_CONFLICT",
      "PACKAGE_V2_PAYMENT_REVIEW_REQUIRED",
      "PACKAGE_V2_PACKAGE_CHANGED",
      "PACKAGE_V2_FINANCIAL_MISMATCH",
      "PACKAGE_V2_PLAYER_UNAVAILABLE",
      "PACKAGE_V2_LESSON_COUNT_CHANGED",
      "PACKAGE_V2_LESSON_MISSING",
      "PACKAGE_V2_DUPLICATE_LESSON",
      "PACKAGE_V2_LESSON_CHANGED",
      "PACKAGE_V2_FIRST_LESSON_CHANGED",
      "PACKAGE_V2_BOOKING_HISTORY",
      "PACKAGE_V2_SCHEDULE_MISMATCH",
      "PACKAGE_V2_PAYMENT_AFTER_START",
      "PACKAGE_V2_CANCELLATION_TERMS_INVALID",
      "PACKAGE_V2_ALLOCATION_CHANGED",
      "PACKAGE_V2_ALLOCATION_MISMATCH",
      "PACKAGE_V2_STORED_TOTALS_MISMATCH",
    ]);

    if (
      typeof confirmationError.details === "string" &&
      reviewReasons.has(confirmationError.details)
    ) {
      return registerPaymentReview(
        admin,
        attempt,
        intent.id,
        confirmationError.details
      );
    }

    throw new Error(
      "NATIVE_PACKAGE_CONFIRMATION_NOT_CONFIRMED"
    );
  }

  /*
   * 10. Definitief databaseresultaat controleren.
   */

  if (
    !isObject(result) ||
    result.payment_recorded !== true ||
    result.attempt_id !== attempt.id ||
    result.package_id !== attempt.package_id ||
    !isUuid(result.purchase_id) ||
    result.lesson_count !== snapshot.lessonCount ||
    result.participant_count !==
      snapshot.participantCount ||
    (
      result.outcome !== "applied" &&
      result.outcome !== "already_applied"
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CONFIRMATION_RESULT_INVALID"
    );
  }

  if (
    result.outcome === "applied" &&
    (
      result.payment_channel !== "paymentsheet" ||
      result.total_price_cents !== attempt.amount_cents ||
      result.commission_amount_cents !==
        attempt.commission_amount_cents ||
      result.trainer_net_amount_cents !==
        attempt.trainer_net_amount_cents ||
      !validTime(result.original_first_lesson_at) ||
      Date.parse(result.original_first_lesson_at) !==
        Date.parse(snapshot.originalFirstLessonAt) ||
      !validTime(
        result.player_free_cancellation_deadline
      ) ||
      Date.parse(
        result.player_free_cancellation_deadline
      ) !==
        Date.parse(snapshot.originalFirstLessonAt) -
          48 * 60 * 60 * 1000
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STORED_TOTALS_INVALID"
    );
  }

  return {
    ...baseResult,

    outcome: result.outcome,

    purchaseId: result.purchase_id,

    lessonCount: snapshot.lessonCount,

    participantCount:
      snapshot.participantCount,

    paymentRecorded: true,

    financialReviewRequired: false,
  };
}