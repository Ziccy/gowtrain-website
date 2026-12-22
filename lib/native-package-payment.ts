import "server-only";

import Stripe from "stripe";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

import {
  nativePackagePaymentMetadata,
  syncNativePackagePayment,
} from "@/lib/sync-native-package-payment";

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PAYMENT_INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const PACKAGE_LESSON_COUNTS = [5, 8, 10, 12];

const FREE_CANCELLATION_MS =
  48 * 60 * 60 * 1000;

const PURCHASE_DEADLINE_MS =
  2 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type NativePackagePaymentInput = {
  packageId: string;
  playerId: string;
  playerEmail: string;
  participantCount: number;
  expectedAmountCents: number;
  expectedFirstLessonAt: string;
  cancellationAcknowledged: boolean;
};

type PackagePaymentAttempt = {
  id: string;
  package_id: string;
  booking_id: string | null;
  trainer_id: string;
  player_id: string;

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
  stripe_session_expires_at: string | null;
  stripe_payment_intent_id: string | null;

  checkout_parameters: unknown;
  purchase_snapshot: unknown;

  reservation_expires_at: string;
  first_stripe_request_at: string | null;

  paid_at: string | null;
  closed_at: string | null;
};

type PackageSnapshot = {
  title: string;
  lessonCount: number;
  participantCount: number;
  maxParticipants: number;
  originalFirstLessonAt: string;
};

type ReadyPayment = {
  state: "ready";

  packageId: string;
  attemptId: string;

  paymentIntentClientSecret: string;

  amountCents: number;
  currency: string;

  participantCount: number;
  lessonCount: number;

  reservationExpiresAt: string;

  originalFirstLessonAt: string;

  freeCancellationDeadline: string;
  freeCancellationExpired: boolean;
};

type ConfirmedPayment = {
  state: "confirmed";

  packageId: string;
  attemptId: string;
  purchaseId: string;

  participantCount: number;
  lessonCount: number;
};

type PaymentNotice = {
  state:
    | "pending"
    | "needs_review"
    | "expired"
    | "closed";

  packageId: string;
  attemptId: string;

  paymentRecorded: boolean;
  message: string;
};

export type NativePackagePaymentResult =
  | ReadyPayment
  | ConfirmedPayment
  | PaymentNotice;

/* -------------------------------------------------------------------------- */
/* Gecontroleerde foutmeldingen                                                */
/* -------------------------------------------------------------------------- */

export class NativePackagePaymentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409
  ) {
    super(message);

    this.name = "NativePackagePaymentError";
  }
}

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

function validTime(
  value: unknown
): value is string {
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

function createAdmin(): SupabaseClient {
  return createClient(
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
}

function createStripe(): Stripe {
  const key = requiredEnv("STRIPE_SECRET_KEY");

  if (
    !key.startsWith("sk_test_") &&
    !key.startsWith("rk_test_")
  ) {
    throw new Error(
      "NATIVE_PACKAGE_TEST_MODE_REQUIRED"
    );
  }

  return new Stripe(key, {
    timeout: 20_000,
    maxNetworkRetries: 0,
  });
}

/* -------------------------------------------------------------------------- */
/* Invoer controleren                                                          */
/* -------------------------------------------------------------------------- */

function validateInput(
  input: NativePackagePaymentInput
): void {
  if (
    !isUuid(input.packageId) ||
    !isUuid(input.playerId) ||
    typeof input.playerEmail !== "string" ||
    !input.playerEmail.trim() ||
    !isPositiveInteger(input.participantCount) ||
    input.participantCount > 4 ||
    !isPositiveInteger(input.expectedAmountCents) ||
    !validTime(input.expectedFirstLessonAt) ||
    typeof input.cancellationAcknowledged !== "boolean"
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_INPUT_INVALID",
      "De gegevens van de pakketaanvraag zijn ongeldig.",
      400
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Vastgelegde pakketplanning lezen                                            */
/* -------------------------------------------------------------------------- */

function readSnapshot(
  attempt: PackagePaymentAttempt
): PackageSnapshot {
  const snapshot = attempt.purchase_snapshot;

  if (
    !isObject(snapshot) ||
    snapshot.snapshot_version !== 2 ||
    snapshot.package_id !== attempt.package_id ||
    typeof snapshot.package_title !== "string" ||
    !snapshot.package_title.trim() ||
    !isPositiveInteger(snapshot.lesson_count) ||
    !PACKAGE_LESSON_COUNTS.includes(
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
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_SNAPSHOT_INVALID",
      "De oorspronkelijke pakketgegevens konden niet worden bevestigd."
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
      !isUuid(slot.location_id) ||
      (
        slot.sport !== "padel" &&
        slot.sport !== "tennis"
      ) ||
      slot.max_participants !==
        snapshot.max_participants
    ) {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_SCHEDULE_INVALID",
        "De volledige pakketplanning kon niet worden bevestigd."
      );
    }

    const start = Date.parse(slot.starts_at);
    const end = Date.parse(slot.ends_at);

    if (
      start <= previousStart ||
      end <= start
    ) {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_SCHEDULE_INVALID",
        "De trainingsmomenten van dit pakket zijn ongeldig."
      );
    }

    previousStart = start;

    slotIds.add(slot.slot_id);
  }

  const firstSlot: unknown = snapshot.slots[0];

  if (
    !isObject(firstSlot) ||
    !validTime(firstSlot.starts_at) ||
    Date.parse(firstSlot.starts_at) !==
      Date.parse(snapshot.original_first_lesson_at)
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_FIRST_LESSON_CHANGED",
      "Het eerste trainingsmoment is gewijzigd."
    );
  }

  return {
    title: snapshot.package_title.trim(),

    lessonCount: snapshot.lesson_count,

    participantCount:
      snapshot.participant_count,

    maxParticipants:
      snapshot.max_participants,

    originalFirstLessonAt:
      snapshot.original_first_lesson_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Betaalpoging controleren                                                    */
/* -------------------------------------------------------------------------- */

function validateAttempt(
  value: unknown,
  input: NativePackagePaymentInput
): PackagePaymentAttempt {
  if (
    !isObject(value) ||
    !isUuid(value.id) ||
    !isUuid(value.trainer_id) ||
    value.package_id !== input.packageId ||
    value.player_id !== input.playerId ||
    value.booking_id !== null ||
    value.checkout_mode !== "paymentsheet" ||
    value.stripe_livemode !== false ||
    value.funds_flow !== "separate_transfers_v1" ||
    value.currency !== "eur" ||
    !isPositiveInteger(value.amount_cents) ||
    value.stripe_checkout_session_id !== null ||
    value.stripe_session_expires_at !== null ||
    !validTime(value.reservation_expires_at) ||
    value.stripe_idempotency_key !==
      `gowtrain-checkout-attempt/${value.id}` ||
    typeof value.status !== "string"
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_CONTEXT_INVALID",
      "De pakketbetaling kon niet betrouwbaar worden gecontroleerd."
    );
  }

  const attempt = value as PackagePaymentAttempt;

  if (
    !Number.isSafeInteger(
      attempt.commission_rate_bps
    ) ||
    attempt.commission_rate_bps < 0 ||
    attempt.commission_rate_bps > 3000 ||
    !Number.isSafeInteger(
      attempt.commission_amount_cents
    ) ||
    attempt.commission_amount_cents < 0 ||
    !Number.isSafeInteger(
      attempt.trainer_net_amount_cents
    ) ||
    attempt.trainer_net_amount_cents < 0 ||
    attempt.commission_amount_cents +
      attempt.trainer_net_amount_cents !==
      attempt.amount_cents
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_FINANCIAL_MISMATCH",
      "De financiële gegevens van dit pakket moeten worden gecontroleerd."
    );
  }

  const snapshot = readSnapshot(attempt);

  if (
    snapshot.participantCount !==
    input.participantCount
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PARTICIPANTS_CHANGED",
      "Het aantal spelers wijkt af van de oorspronkelijke reservering."
    );
  }

  if (
    attempt.amount_cents !==
    input.expectedAmountCents
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PRICE_CHANGED",
      "De pakketprijs is gewijzigd. Controleer het actuele bedrag voordat je verdergaat."
    );
  }

  if (
    Date.parse(snapshot.originalFirstLessonAt) !==
    Date.parse(input.expectedFirstLessonAt)
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_FIRST_LESSON_CHANGED",
      "De eerste trainingsdatum is gewijzigd. Controleer opnieuw de pakketplanning."
    );
  }

  return attempt;
}

/* -------------------------------------------------------------------------- */
/* Databasefouten vertalen naar stabiele codes                                  */
/* -------------------------------------------------------------------------- */

function reservationError(
  detail: unknown,
  databaseCode: string
): NativePackagePaymentError {
  if (databaseCode === "55P03") {
    return new NativePackagePaymentError(
      "PACKAGE_PAYMENT_BUSY",
      "Dit lespakket wordt momenteel verwerkt. Controleer de status over enkele ogenblikken."
    );
  }

  switch (detail) {
    case "GOWTRAIN_PACKAGE_CHECKOUT_ALREADY_SOLD":
    case "GOWTRAIN_PACKAGE_CHECKOUT_ALREADY_PAID":
      return new NativePackagePaymentError(
        "PACKAGE_ALREADY_SOLD",
        "Dit lespakket is al gekocht. Controleer Mijn boekingen."
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_RESERVED_FOR_OTHER":
      return new NativePackagePaymentError(
        "PACKAGE_RESERVED_FOR_OTHER",
        "Dit lespakket is momenteel tijdelijk gereserveerd door een andere speler."
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_MODE_MISMATCH":
      return new NativePackagePaymentError(
        "PACKAGE_OTHER_PAYMENT_CHANNEL",
        "Er bestaat al een betaling via een andere betaalroute. Controleer eerst die betaling."
      );

    case "GOWTRAIN_PACKAGE_CAPACITY_EXCEEDED":
    case "GOWTRAIN_PACKAGE_PARTICIPANTS_INVALID":
      return new NativePackagePaymentError(
        "PACKAGE_PARTICIPANTS_INVALID",
        "Kies een geldig aantal spelers voor dit pakket."
      );

    case "GOWTRAIN_PACKAGE_EXISTING_ATTEMPT_MISMATCH":
      return new NativePackagePaymentError(
        "PACKAGE_EXISTING_RESERVATION_CHANGED",
        "Er bestaat al een reservering met andere gegevens. Controleer eerst de oorspronkelijke reservering."
      );

    case "GOWTRAIN_PACKAGE_RESERVATION_EXPIRED":
      return new NativePackagePaymentError(
        "PACKAGE_RESERVATION_EXPIRED",
        "De betaaltermijn is verstreken. De bestaande betaling moet eerst worden gecontroleerd."
      );

    case "GOWTRAIN_PACKAGE_PAYMENT_PROCESSING":
      return new NativePackagePaymentError(
        "PACKAGE_PAYMENT_PROCESSING",
        "De pakketbetaling is al in behandeling. Start geen nieuwe betaling."
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_REVIEW_REQUIRED":
      return new NativePackagePaymentError(
        "PACKAGE_PAYMENT_REVIEW_REQUIRED",
        "Deze pakketbetaling vereist aanvullende controle."
      );

    case "GOWTRAIN_PACKAGE_DEADLINE_INVALID":
    case "GOWTRAIN_PACKAGE_CHECKOUT_DEADLINE_PASSED":
    case "GOWTRAIN_PACKAGE_CHECKOUT_START_TOO_SOON":
    case "GOWTRAIN_PACKAGE_CHECKOUT_LESSON_STARTED":
      return new NativePackagePaymentError(
        "PACKAGE_PURCHASE_DEADLINE_EXPIRED",
        "De aankoopdeadline voor dit lespakket is verstreken."
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_TRAINER_NOT_READY":
      return new NativePackagePaymentError(
        "PACKAGE_TRAINER_NOT_READY",
        "Deze trainer kan momenteel geen nieuwe pakketbetalingen ontvangen."
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_PRICE_MISMATCH":
    case "GOWTRAIN_PACKAGE_CHECKOUT_LESSON_MISMATCH":
    case "GOWTRAIN_PACKAGE_CHECKOUT_INVALID_SCHEDULE":
      return new NativePackagePaymentError(
        "PACKAGE_SCHEDULE_CHANGED",
        "De pakketgegevens zijn gewijzigd of onvolledig. Open het pakket opnieuw."
      );

    case "GOWTRAIN_PACKAGE_PLAYER_REQUIRED":
      return new NativePackagePaymentError(
        "PACKAGE_PLAYER_REQUIRED",
        "Log in met een speleraccount.",
        403
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_BUYER_UNCONFIRMED":
      return new NativePackagePaymentError(
        "PACKAGE_EMAIL_CONFIRMATION_REQUIRED",
        "Bevestig eerst je e-mailadres.",
        403
      );

    case "GOWTRAIN_PACKAGE_CHECKOUT_NOT_FOUND":
    case "GOWTRAIN_PACKAGE_CHECKOUT_UNAVAILABLE":
    case "GOWTRAIN_PACKAGE_CHECKOUT_EXISTING_BOOKINGS":
      return new NativePackagePaymentError(
        "PACKAGE_NOT_AVAILABLE",
        "Dit lespakket is niet meer beschikbaar."
      );

    default:
      return new NativePackagePaymentError(
        "PACKAGE_RESERVATION_NOT_CONFIRMED",
        "De reservering kon niet betrouwbaar worden bevestigd. Controleer je boekingen voordat je opnieuw reserveert.",
        503
      );
  }
}

/* -------------------------------------------------------------------------- */
/* Pakket reserveren of oorspronkelijke reservering hervatten                    */
/* -------------------------------------------------------------------------- */

async function reservePackage(
  admin: SupabaseClient,
  input: NativePackagePaymentInput
): Promise<PackagePaymentAttempt> {
  const { data, error } = await admin.rpc(
    "reserve_package_checkout_v2",
    {
      p_package_id: input.packageId,

      p_player_id: input.playerId,

      p_checkout_mode: "paymentsheet",

      p_stripe_livemode: false,

      p_participant_count:
        input.participantCount,
    }
  );

  if (error) {
    throw reservationError(
      error.details,
      error.code
    );
  }

  if (!Array.isArray(data) || data.length !== 1) {
    throw new NativePackagePaymentError(
      "PACKAGE_RESERVATION_NOT_CONFIRMED",
      "De pakketreservering kon niet worden bevestigd. Controleer je boekingen.",
      503
    );
  }

  return validateAttempt(data[0], input);
}

/* -------------------------------------------------------------------------- */
/* Actuele betaalpoging opnieuw ophalen                                        */
/* -------------------------------------------------------------------------- */

async function readAttempt(
  admin: SupabaseClient,
  attemptId: string,
  input: NativePackagePaymentInput
): Promise<PackagePaymentAttempt> {
  const { data, error } = await admin
    .from("checkout_attempts")
    .select("*")
    .eq("id", attemptId)
    .eq("package_id", input.packageId)
    .eq("player_id", input.playerId)
    .eq("checkout_mode", "paymentsheet")
    .maybeSingle();

  if (error || !data) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_LOOKUP_FAILED",
      "De actuele pakketbetaling kon niet worden opgehaald.",
      503
    );
  }

  return validateAttempt(data, input);
}

/* -------------------------------------------------------------------------- */
/* Reservering en annuleringsvoorwaarden                                       */
/* -------------------------------------------------------------------------- */

function assertPaymentWindow(
  attempt: PackagePaymentAttempt,
  snapshot: PackageSnapshot,
  cancellationAcknowledged: boolean
): void {
  const now = Date.now();

  const reservationExpiry = Date.parse(
    attempt.reservation_expires_at
  );

  const firstLesson = Date.parse(
    snapshot.originalFirstLessonAt
  );

  if (
    !Number.isFinite(reservationExpiry) ||
    reservationExpiry <= now
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_RESERVATION_EXPIRED",
      "De betaaltermijn is verstreken. Controleer eerst je boekingen."
    );
  }

  if (
    !Number.isFinite(firstLesson) ||
    firstLesson <= now + PURCHASE_DEADLINE_MS
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PURCHASE_DEADLINE_EXPIRED",
      "De aankoopdeadline van twee uur vóór de eerste training is verstreken."
    );
  }

  if (
    firstLesson - FREE_CANCELLATION_MS <= now &&
    !cancellationAcknowledged
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_CANCELLATION_ACKNOWLEDGEMENT_REQUIRED",
      "Bevestig eerst dat kosteloos annuleren van dit lespakket niet meer mogelijk is."
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Betaalstatus controleren                                                    */
/* -------------------------------------------------------------------------- */

function existingPaymentNotice(
  attempt: PackagePaymentAttempt
): PaymentNotice | null {
  const base = {
    packageId: attempt.package_id,
    attemptId: attempt.id,
  };

  if (attempt.status === "review_required") {
    return {
      ...base,

      state: "needs_review",

      paymentRecorded:
        attempt.paid_at !== null,

      message:
        "Deze pakketbetaling moet worden gecontroleerd. Start geen nieuwe betaling.",
    };
  }

  if (
    attempt.status === "expired" ||
    attempt.status === "cancelled" ||
    attempt.closed_at !== null
  ) {
    return {
      ...base,

      state: "closed",

      paymentRecorded: false,

      message:
        "Deze betaalpoging is afgesloten. Controleer je boekingen.",
    };
  }

  if (attempt.status === "payment_processing") {
    return {
      ...base,

      state: "pending",

      paymentRecorded: false,

      message:
        "De betaling wordt verwerkt. Start geen nieuwe betaling.",
    };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent-parameters                                                    */
/* -------------------------------------------------------------------------- */

function makePaymentParameters(
  attempt: PackagePaymentAttempt,
  snapshot: PackageSnapshot,
  playerEmail: string
): Stripe.PaymentIntentCreateParams {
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

  return {
    amount: attempt.amount_cents,

    currency: attempt.currency,

    payment_method_types: [
      "card",
      "ideal",
    ],

    capture_method: "automatic",

    confirmation_method: "automatic",

    receipt_email: playerEmail,

    description:
      `Gowtrain lespakket - ${snapshot.lessonCount} trainingen inclusief baanhuur`,

    metadata,
  };
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent valideren                                                     */
/* -------------------------------------------------------------------------- */

function validateIntent(
  intent: Stripe.PaymentIntent,
  attempt: PackagePaymentAttempt,
  snapshot: PackageSnapshot,
  playerEmail: string
): void {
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

  if (
    !PAYMENT_INTENT_PATTERN.test(intent.id) ||
    intent.livemode !== false ||
    intent.amount !== attempt.amount_cents ||
    intent.currency !== attempt.currency ||
    (
      intent.capture_method !== "automatic" &&
      intent.capture_method !== "automatic_async"
    ) ||
    intent.confirmation_method !== "automatic" ||
    intent.receipt_email !== playerEmail ||
    intent.customer != null ||
    intent.setup_future_usage != null ||
    intent.transfer_data != null ||
    intent.on_behalf_of != null ||
    intent.application_fee_amount != null ||
    intent.payment_method_types.length !== 2 ||
    !intent.payment_method_types.includes("card") ||
    !intent.payment_method_types.includes("ideal") ||
    !metadataMatches(intent.metadata, metadata)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_INTENT_MISMATCH"
    );
  }

  if (
    attempt.stripe_payment_intent_id !== null &&
    attempt.stripe_payment_intent_id !== intent.id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_INTENT_LINK_CONFLICT"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe-betaalvoorbereiding vastleggen                                       */
/* -------------------------------------------------------------------------- */

async function preparePayment(
  admin: SupabaseClient,
  attempt: PackagePaymentAttempt,
  input: NativePackagePaymentInput,
  parameters: Stripe.PaymentIntentCreateParams
): Promise<PackagePaymentAttempt | null> {
  /*
   * Alleen de oorspronkelijke reserved-poging mag
   * de eerste aanmaak voorbereiden.
   *
   * De voorwaardelijke UPDATE zorgt dat bij twee
   * gelijktijdige aanvragen slechts één aanvraag
   * de overgang naar creating kan uitvoeren.
   */

  const now = new Date().toISOString();

  const { data, error } = await admin
    .from("checkout_attempts")
    .update({
      checkout_parameters: parameters,

      status: "creating",

      first_stripe_request_at: now,

      updated_at: now,
    })
    .eq("id", attempt.id)
    .eq("package_id", input.packageId)
    .eq("player_id", input.playerId)
    .eq("trainer_id", attempt.trainer_id)
    .eq("checkout_mode", "paymentsheet")
    .eq("stripe_livemode", false)
    .eq("status", "reserved")
    .eq("amount_cents", input.expectedAmountCents)
    .is("checkout_parameters", null)
    .is("first_stripe_request_at", null)
    .is("stripe_payment_intent_id", null)
    .is("stripe_checkout_session_id", null)
    .is("stripe_session_expires_at", null)
    .is("paid_at", null)
    .is("closed_at", null)
    .gt("reservation_expires_at", now)
    .select("*")
    .maybeSingle();

  if (error) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_PREPARATION_NOT_CONFIRMED",
      "De betaalvoorbereiding kon niet worden bevestigd. Controleer de status voordat je verdergaat.",
      503
    );
  }

  if (!data) {
    return null;
  }

  const prepared = validateAttempt(
    data,
    input
  );

  if (
    prepared.id !== attempt.id ||
    prepared.status !== "creating" ||
    !validTime(prepared.first_stripe_request_at) ||
    !isObject(prepared.checkout_parameters) ||
    prepared.stripe_payment_intent_id !== null
  ) {
    throw new Error(
      "NATIVE_PACKAGE_PREPARATION_INVALID"
    );
  }

  const stored = prepared.checkout_parameters;

  if (
    stored.amount !== parameters.amount ||
    stored.currency !== parameters.currency ||
    stored.receipt_email !== parameters.receipt_email ||
    stored.description !== parameters.description ||
    stored.capture_method !== "automatic" ||
    stored.confirmation_method !== "automatic" ||
    !Array.isArray(stored.payment_method_types) ||
    stored.payment_method_types.length !== 2 ||
    !stored.payment_method_types.includes("card") ||
    !stored.payment_method_types.includes("ideal") ||
    !metadataMatches(
      stored.metadata,
      nativePackagePaymentMetadata({
        attemptId: prepared.id,
        packageId: prepared.package_id,
        playerId: prepared.player_id,
        trainerId: prepared.trainer_id,
        participantCount: input.participantCount,
        lessonCount: readSnapshot(prepared).lessonCount,
      })
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STORED_PARAMETERS_MISMATCH"
    );
  }

  return prepared;
}

/* -------------------------------------------------------------------------- */
/* PaymentIntent koppelen                                                      */
/* -------------------------------------------------------------------------- */

async function attachPaymentIntent(
  admin: SupabaseClient,
  attempt: PackagePaymentAttempt,
  intent: Stripe.PaymentIntent,
  input: NativePackagePaymentInput
): Promise<PackagePaymentAttempt> {
  /*
   * Geen Stripe-client secret opslaan.
   * Alleen de gecontroleerde PaymentIntent-ID registreren.
   *
   * Een gelijktijdige webhook of een latere status
   * mag niet opnieuw op open worden gezet.
   */

  const now = new Date().toISOString();

  const { data, error } = await admin
    .from("checkout_attempts")
    .update({
      stripe_payment_intent_id: intent.id,

      status: "open",

      last_stripe_check_at: now,

      last_error: null,

      updated_at: now,
    })
    .eq("id", attempt.id)
    .eq("package_id", input.packageId)
    .eq("player_id", input.playerId)
    .eq("trainer_id", attempt.trainer_id)
    .eq("checkout_mode", "paymentsheet")
    .eq("stripe_livemode", false)
    .eq("status", "creating")
    .eq("amount_cents", intent.amount)
    .is("stripe_payment_intent_id", null)
    .is("stripe_checkout_session_id", null)
    .is("paid_at", null)
    .is("closed_at", null)
    .select("*")
    .maybeSingle();

  if (error) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_ATTACHMENT_NOT_CONFIRMED",
      "De betaling is mogelijk voorbereid, maar de koppeling kon niet worden bevestigd. Start geen nieuwe betaling.",
      503
    );
  }

  const current = data
    ? validateAttempt(data, input)
    : await readAttempt(
        admin,
        attempt.id,
        input
      );

  if (
    current.id !== attempt.id ||
    current.stripe_payment_intent_id !== intent.id
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_ATTACHMENT_UNCERTAIN",
      "De betaalregistratie moet eerst worden gecontroleerd.",
      503
    );
  }

  return current;
}

/* -------------------------------------------------------------------------- */
/* Succesvolle betaling verwerken                                              */
/* -------------------------------------------------------------------------- */

async function synchronizePayment(
  attempt: PackagePaymentAttempt,
  intentId: string
): Promise<NativePackagePaymentResult> {
  const result = await syncNativePackagePayment(
    intentId
  );

  if (
    !result.handled ||
    result.attemptId !== attempt.id ||
    result.packageId !== attempt.package_id
  ) {
    throw new Error(
      "NATIVE_PACKAGE_SYNC_CONTEXT_INVALID"
    );
  }

  if (
    result.outcome === "applied" ||
    result.outcome === "already_applied"
  ) {
    if (result.financialReviewRequired) {
      return {
        state: "needs_review",

        packageId: attempt.package_id,

        attemptId: attempt.id,

        paymentRecorded: true,

        message:
          "Je betaling is geregistreerd, maar vereist aanvullende financiële controle.",
      };
    }

    return {
      state: "confirmed",

      packageId: result.packageId,

      attemptId: result.attemptId,

      purchaseId: result.purchaseId,

      participantCount:
        result.participantCount,

      lessonCount:
        result.lessonCount,
    };
  }

  if (result.outcome === "needs_review") {
    return {
      state: "needs_review",

      packageId: attempt.package_id,

      attemptId: attempt.id,

      paymentRecorded:
        result.paymentRecorded,

      message:
        "Je pakketbetaling vereist aanvullende controle. Betaal niet opnieuw.",
    };
  }

  return {
    state: "pending",

    packageId: attempt.package_id,

    attemptId: attempt.id,

    paymentRecorded: false,

    message:
      "De pakketbetaling wordt gecontroleerd. Start geen nieuwe betaling.",
  };
}

/* -------------------------------------------------------------------------- */
/* Centrale aanmaak- en hervattingsprocedure                                   */
/* -------------------------------------------------------------------------- */

/**
 * GT-011 / LIVE-021 / LIVE-029
 *
 * Alleen server-side aanroepen.
 *
 * playerId en playerEmail moeten afkomstig zijn uit
 * een door de API-route geverifieerde Supabase-gebruiker.
 *
 * Prijs, deelnemers en planning worden vergeleken met
 * de centraal opgeslagen reservering.
 */

export async function createOrResumeNativePackagePayment(
  input: NativePackagePaymentInput
): Promise<NativePackagePaymentResult> {
  validateInput(input);

  const stripe = createStripe();
  const admin = createAdmin();

  /*
   * 1. Alleen een nieuwe reservering starten als de
   * getoonde aankoopvoorwaarden dit nog toelaten.
   */

  const expectedFirstLesson = Date.parse(
    input.expectedFirstLessonAt
  );

  const now = Date.now();

  if (
    expectedFirstLesson <=
      now + PURCHASE_DEADLINE_MS
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PURCHASE_DEADLINE_EXPIRED",
      "De aankoopdeadline voor dit lespakket is verstreken."
    );
  }

  if (
    expectedFirstLesson -
      FREE_CANCELLATION_MS <= now &&
    !input.cancellationAcknowledged
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_CANCELLATION_ACKNOWLEDGEMENT_REQUIRED",
      "Bevestig dat kosteloos annuleren niet meer mogelijk is."
    );
  }

  /*
   * 2. Eén gezamenlijke reservering voor het volledige
   * lespakket en de gekozen groepsgrootte.
   */

  let attempt = await reservePackage(
    admin,
    input
  );

  const snapshot = readSnapshot(attempt);

  const previousNotice = existingPaymentNotice(
    attempt
  );

  if (previousNotice) {
    return previousNotice;
  }

  let intent: Stripe.PaymentIntent;

  /*
   * 3. Eerder gekoppelde PaymentIntent hervatten.
   */

  if (attempt.stripe_payment_intent_id !== null) {
    const existingIntentId =
      attempt.stripe_payment_intent_id;

    if (
      !PAYMENT_INTENT_PATTERN.test(
        existingIntentId
      )
    ) {
      throw new Error(
        "NATIVE_PACKAGE_STORED_INTENT_INVALID"
      );
    }

    try {
      intent = await stripe.paymentIntents.retrieve(
        existingIntentId
      );
    } catch {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_LOOKUP_UNCERTAIN",
        "De bestaande betaling kon niet worden gecontroleerd. Start geen nieuwe betaling.",
        503
      );
    }
  } else {
    /*
     * 4. Eerder onderbroken Stripe-aanmaak.
     *
     * Geen nieuwe PaymentIntent aanmaken wanneer
     * een oorspronkelijke voorbereiding bestaat.
     */

    if (
      attempt.status === "creating" ||
      attempt.first_stripe_request_at !== null ||
      attempt.checkout_parameters !== null
    ) {
      return {
        state: "pending",

        packageId: attempt.package_id,

        attemptId: attempt.id,

        paymentRecorded: false,

        message:
          "De eerdere betaalvoorbereiding wordt gecontroleerd. Start geen nieuwe betaling.",
      };
    }

    if (attempt.status !== "reserved") {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_STATE_INVALID",
        "De huidige pakketreservering vereist controle."
      );
    }

    assertPaymentWindow(
      attempt,
      snapshot,
      input.cancellationAcknowledged
    );

    const parameters = makePaymentParameters(
      attempt,
      snapshot,
      input.playerEmail
    );

    /*
     * 5. Exacte betaalvoorbereiding eerst vastleggen.
     */

    const prepared = await preparePayment(
      admin,
      attempt,
      input,
      parameters
    );

    if (!prepared) {
      return {
        state: "pending",

        packageId: attempt.package_id,

        attemptId: attempt.id,

        paymentRecorded: false,

        message:
          "Deze pakketreservering wordt al verwerkt. Controleer de betaalstatus.",
      };
    }

    attempt = prepared;

    assertPaymentWindow(
      attempt,
      snapshot,
      input.cancellationAcknowledged
    );

    /*
     * 6. Nieuwe PaymentIntent aanmaken.
     *
     * De oorspronkelijke reservering wordt niet verlengd.
     * De vaste idempotentiesleutel hoort bij deze aankoop.
     */

    try {
      intent = await stripe.paymentIntents.create(
        parameters,
        {
          idempotencyKey:
            attempt.stripe_idempotency_key,
        }
      );
    } catch {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_CREATION_UNCERTAIN",
        "Het openen van de pakketbetaling kon niet worden bevestigd. Controleer de betaalstatus voordat je verdergaat.",
        503
      );
    }

    validateIntent(
      intent,
      attempt,
      snapshot,
      input.playerEmail
    );

    /*
     * 7. PaymentIntent duurzaam koppelen voordat
     * het mobiele betaalscherm beschikbaar komt.
     */

    attempt = await attachPaymentIntent(
      admin,
      attempt,
      intent,
      input
    );

    /*
     * De actuele Stripe-status opnieuw ophalen.
     */

    const attachedIntentId =
      attempt.stripe_payment_intent_id;

    if (
      !attachedIntentId ||
      attachedIntentId !== intent.id
    ) {
      throw new Error(
        "NATIVE_PACKAGE_ATTACHMENT_MISMATCH"
      );
    }

    try {
      intent = await stripe.paymentIntents.retrieve(
        attachedIntentId
      );
    } catch {
      throw new NativePackagePaymentError(
        "PACKAGE_PAYMENT_STATUS_UNCERTAIN",
        "De betaling is voorbereid, maar de actuele status kon niet worden bevestigd.",
        503
      );
    }
  }

  /*
   * 8. Actuele financiële context controleren.
   */

  validateIntent(
    intent,
    attempt,
    snapshot,
    input.playerEmail
  );

  if (intent.status === "succeeded") {
    return synchronizePayment(
      attempt,
      intent.id
    );
  }

  if (
    intent.status === "processing" ||
    intent.status === "requires_action"
  ) {
    return {
      state: "pending",

      packageId: attempt.package_id,

      attemptId: attempt.id,

      paymentRecorded: false,

      message:
        "Je betaling of bankverificatie is nog in behandeling. Start geen nieuwe betaling.",
    };
  }

  if (
    intent.status === "requires_capture" ||
    intent.amount_received !== 0
  ) {
    return {
      state: "needs_review",

      packageId: attempt.package_id,

      attemptId: attempt.id,

      paymentRecorded: false,

      message:
        "Deze betaling moet eerst financieel worden gecontroleerd.",
    };
  }

  if (intent.status === "canceled") {
    return {
      state: "closed",

      packageId: attempt.package_id,

      attemptId: attempt.id,

      paymentRecorded: false,

      message:
        "De betaalpoging is beëindigd. De reservering moet nog worden afgehandeld.",
    };
  }

  if (
    intent.status !== "requires_payment_method" &&
    intent.status !== "requires_confirmation"
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_STATUS_UNSUPPORTED",
      "Deze betaalstatus vereist aanvullende controle."
    );
  }

  /*
   * 9. Laatste controle vóór afgifte
   * van het PaymentSheet client secret.
   */

  const current = await readAttempt(
    admin,
    attempt.id,
    input
  );

  const currentNotice = existingPaymentNotice(
    current
  );

  if (currentNotice) {
    return currentNotice;
  }

  if (
    current.status === "paid" ||
    current.paid_at !== null
  ) {
    return synchronizePayment(
      current,
      intent.id
    );
  }

  if (
    current.status !== "open" ||
    current.stripe_payment_intent_id !== intent.id ||
    current.closed_at !== null ||
    !validTime(current.first_stripe_request_at) ||
    !isObject(current.checkout_parameters)
  ) {
    throw new NativePackagePaymentError(
      "PACKAGE_PAYMENT_LINK_NOT_CONFIRMED",
      "De betaalregistratie is gewijzigd. Controleer je reservering."
    );
  }

  const currentSnapshot = readSnapshot(current);

  validateIntent(
    intent,
    current,
    currentSnapshot,
    input.playerEmail
  );

  assertPaymentWindow(
    current,
    currentSnapshot,
    input.cancellationAcknowledged
  );

  /*
   * 10. Geen client secret beschikbaar stellen
   * wanneer de Stripe-koppeling ongeldig is.
   */

  if (
    typeof intent.client_secret !== "string" ||
    !intent.client_secret.startsWith(
      `${intent.id}_secret_`
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_CLIENT_SECRET_MISSING"
    );
  }

  const firstLessonAt = Date.parse(
    currentSnapshot.originalFirstLessonAt
  );

  const freeCancellationDeadline =
    firstLessonAt - FREE_CANCELLATION_MS;

  /*
   * Alleen de noodzakelijke PaymentSheet-gegevens
   * retourneren aan de geverifieerde koper.
   */

  return {
    state: "ready",

    packageId: current.package_id,

    attemptId: current.id,

    paymentIntentClientSecret:
      intent.client_secret,

    amountCents: current.amount_cents,

    currency: current.currency,

    participantCount:
      currentSnapshot.participantCount,

    lessonCount:
      currentSnapshot.lessonCount,

    reservationExpiresAt:
      current.reservation_expires_at,

    originalFirstLessonAt:
      currentSnapshot.originalFirstLessonAt,

    freeCancellationDeadline:
      new Date(
        freeCancellationDeadline
      ).toISOString(),

    freeCancellationExpired:
      freeCancellationDeadline <= Date.now(),
  };
}