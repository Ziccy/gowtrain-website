import { NextRequest, NextResponse } from "next/server";

import Stripe from "stripe";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

import {
  nativePackagePaymentMetadata,
  syncNativePackagePayment,
} from "@/lib/sync-native-package-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const ROUTE_REVISION = "native-package-status-v1";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INTENT_PATTERN = /^pi_[A-Za-z0-9]+$/;

const MAX_BODY_BYTES = 2048;

const PURCHASE_DEADLINE_MS =
  2 * 60 * 60 * 1000;

const FREE_CANCELLATION_MS =
  48 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type PaymentStatusRequest = {
  packageId: string;
  attemptId: string | null;
};

type PackageSnapshot = {
  participantCount: number;
  maxParticipants: number;
  lessonCount: number;
  originalFirstLessonAt: string;
};

type PackageAttempt = {
  id: string;
  package_id: string;
  player_id: string;
  trainer_id: string;
  booking_id: string | null;

  checkout_mode: string;
  status: string;

  amount_cents: number;
  currency: string;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_payment_intent_id: string | null;
  stripe_checkout_session_id: string | null;

  first_stripe_request_at: string | null;

  reservation_expires_at: string;

  paid_at: string | null;
  closed_at: string | null;

  purchase_snapshot: unknown;
};

class InvalidStatusRequest extends Error {
  constructor() {
    super("INVALID_PACKAGE_STATUS_REQUEST");

    this.name = "InvalidStatusRequest";
  }
}

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function json(
  body: Record<string, unknown>,
  status = 200
): NextResponse {
  return NextResponse.json(body, {
    status,

    headers: {
      "Cache-Control": "no-store",
      Vary: "Authorization, Origin",

      "X-Gowtrain-Route-Revision":
        ROUTE_REVISION,
    },
  });
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_CONFIGURATION_MISSING"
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

/* -------------------------------------------------------------------------- */
/* Requestbody                                                                 */
/* -------------------------------------------------------------------------- */

async function readStatusRequest(
  request: NextRequest
): Promise<PaymentStatusRequest> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();

  if (
    contentType !== "application/json" ||
    !request.body
  ) {
    throw new InvalidStatusRequest();
  }

  const reader = request.body.getReader();

  const decoder = new TextDecoder(
    "utf-8",
    { fatal: true }
  );

  let text = "";
  let bytes = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();

      if (done) break;

      bytes += value.byteLength;

      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();

        throw new InvalidStatusRequest();
      }

      text += decoder.decode(value, {
        stream: true,
      });
    }

    text += decoder.decode();
  } catch {
    throw new InvalidStatusRequest();
  } finally {
    reader.releaseLock();
  }

  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    throw new InvalidStatusRequest();
  }

  if (
    !isObject(body) ||
    !isUuid(body.packageId) ||
    Object.keys(body).some(
      (key) =>
        key !== "packageId" &&
        key !== "attemptId"
    )
  ) {
    throw new InvalidStatusRequest();
  }

  if (
    body.attemptId !== undefined &&
    body.attemptId !== null &&
    !isUuid(body.attemptId)
  ) {
    throw new InvalidStatusRequest();
  }

  return {
    packageId: body.packageId.toLowerCase(),

    attemptId:
      typeof body.attemptId === "string"
        ? body.attemptId.toLowerCase()
        : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Oorspronkelijke pakketgegevens                                              */
/* -------------------------------------------------------------------------- */

function readSnapshot(
  attempt: PackageAttempt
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
      "NATIVE_PACKAGE_STATUS_SNAPSHOT_INVALID"
    );
  }

  const firstSlot: unknown = snapshot.slots[0];

  if (
    !isObject(firstSlot) ||
    !validTime(firstSlot.starts_at) ||
    Date.parse(firstSlot.starts_at) !==
      Date.parse(snapshot.original_first_lesson_at)
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_FIRST_LESSON_INVALID"
    );
  }

  return {
    participantCount:
      snapshot.participant_count,

    maxParticipants:
      snapshot.max_participants,

    lessonCount:
      snapshot.lesson_count,

    originalFirstLessonAt:
      snapshot.original_first_lesson_at,
  };
}

/* -------------------------------------------------------------------------- */
/* Bestaande pakketaankoop controleren                                         */
/* -------------------------------------------------------------------------- */

async function existingPurchaseResponse(
  admin: SupabaseClient,
  packageId: string,
  playerId: string,
  expectedAttemptId: string | null
): Promise<NextResponse | null> {
  const {
    data: purchase,
    error,
  } = await admin
    .from("package_purchases")
    .select(`
      id,
      package_id,
      player_id,
      checkout_attempt_id,
      payment_channel,
      participant_count,
      lesson_count,
      total_price_cents,
      currency,
      stripe_livemode,
      paid_at
    `)
    .eq("package_id", packageId)
    .eq("player_id", playerId)
    .maybeSingle();

  if (error) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_PURCHASE_LOOKUP_FAILED"
    );
  }

  if (!purchase) {
    return null;
  }

  if (
    !isUuid(purchase.id) ||
    purchase.package_id !== packageId ||
    purchase.player_id !== playerId ||
    purchase.stripe_livemode !== false ||
    !validTime(purchase.paid_at) ||
    !positiveInteger(purchase.lesson_count) ||
    !positiveInteger(purchase.participant_count) ||
    purchase.participant_count > 4 ||
    !positiveInteger(purchase.total_price_cents) ||
    purchase.currency !== "eur"
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_PURCHASE_INVALID"
    );
  }

  if (
    expectedAttemptId &&
    purchase.checkout_attempt_id !==
      expectedAttemptId
  ) {
    return json({
      state: "needs_review",
      packageId,

      canResume: false,
      paymentRecorded: true,
      purchaseConfirmed: false,
      reviewRequired: true,

      code: "PACKAGE_PURCHASE_CONTEXT_CHANGED",
    });
  }

  /*
   * Controleer tevens of de werkelijke lesboekingen
   * aanwezig zijn en bij deze koper horen.
   */

  const {
    data: bookings,
    error: bookingsError,
  } = await admin
    .from("bookings")
    .select(`
      id,
      slot_id,
      status,
      paid_at,
      participant_count,
      total_price_cents,
      currency
    `)
    .eq("package_purchase_id", purchase.id)
    .eq("player_id", playerId);

  if (bookingsError || !bookings) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_BOOKINGS_LOOKUP_FAILED"
    );
  }

  const uniqueSlots = new Set(
    bookings.map((booking) => booking.slot_id)
  );

  const completeRegistration =
    bookings.length === purchase.lesson_count &&
    uniqueSlots.size === purchase.lesson_count &&
    bookings.every(
      (booking) =>
        isUuid(booking.id) &&
        isUuid(booking.slot_id) &&
        validTime(booking.paid_at) &&
        positiveInteger(booking.total_price_cents) &&
        booking.currency === purchase.currency &&
        booking.participant_count ===
          purchase.participant_count
    );

  const registeredTotal = bookings.reduce(
    (total, booking) =>
      total + booking.total_price_cents,
    0
  );

  if (
    !completeRegistration ||
    registeredTotal !== purchase.total_price_cents
  ) {
    return json(
      {
        state: "needs_review",
        packageId,

        paymentRecorded: true,
        purchaseConfirmed: false,
        reviewRequired: true,
        canResume: false,

        code: "PACKAGE_REGISTRATION_INCOMPLETE",
      },
      202
    );
  }

  /*
   * Een later geannuleerde of terugbetaalde
   * pakkettraining niet opnieuw bevestigen.
   */

  const allLessonsActive = bookings.every(
    (booking) =>
      booking.status === "confirmed" ||
      booking.status === "completed"
  );

  return json({
    state: allLessonsActive
      ? "confirmed"
      : "changed",

    packageId,

    attemptId:
      purchase.checkout_attempt_id,

    purchaseId:
      purchase.id,

    paymentRecorded: true,

    purchaseConfirmed: allLessonsActive,

    reviewRequired: false,

    canResume: false,

    participantCount:
      purchase.participant_count,

    lessonCount:
      purchase.lesson_count,

    amountCents:
      purchase.total_price_cents,

    currency:
      purchase.currency,

    checkedAt: new Date().toISOString(),
  });
}

/* -------------------------------------------------------------------------- */
/* Eigen oorspronkelijke betaalpoging ophalen                                  */
/* -------------------------------------------------------------------------- */

async function readOwnAttempt(
  admin: SupabaseClient,
  input: PaymentStatusRequest,
  playerId: string
): Promise<PackageAttempt | null> {
  let query = admin
    .from("checkout_attempts")
    .select(`
      id,
      package_id,
      player_id,
      trainer_id,
      booking_id,
      checkout_mode,
      status,
      amount_cents,
      currency,
      stripe_livemode,
      funds_flow,
      stripe_payment_intent_id,
      stripe_checkout_session_id,
      first_stripe_request_at,
      reservation_expires_at,
      paid_at,
      closed_at,
      purchase_snapshot
    `)
    .eq("package_id", input.packageId)
    .eq("player_id", playerId)
    .eq("stripe_livemode", false)
    .is("booking_id", null);

  if (input.attemptId) {
    query = query.eq("id", input.attemptId);
  } else {
    /*
     * Bij een herstart kan het lokale attemptId
     * ontbreken. Zoek dan de bestaande blokkerende
     * betaalpoging van deze speler.
     */

    query = query.in("status", [
      "reserved",
      "creating",
      "open",
      "payment_processing",
      "paid",
      "review_required",
    ]);
  }

  const { data, error } = await query.maybeSingle();

  if (error) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_ATTEMPT_LOOKUP_FAILED"
    );
  }

  if (!data) {
    return null;
  }

  if (
    !isUuid(data.id) ||
    !isUuid(data.trainer_id) ||
    data.package_id !== input.packageId ||
    data.player_id !== playerId ||
    data.booking_id !== null ||
    data.stripe_livemode !== false ||
    data.funds_flow !== "separate_transfers_v1" ||
    !positiveInteger(data.amount_cents) ||
    data.currency !== "eur" ||
    !validTime(data.reservation_expires_at) ||
    typeof data.status !== "string" ||
    (
      input.attemptId !== null &&
      data.id !== input.attemptId
    )
  ) {
    throw new Error(
      "NATIVE_PACKAGE_STATUS_ATTEMPT_INVALID"
    );
  }

  return data as PackageAttempt;
}

/* -------------------------------------------------------------------------- */
/* Centrale statusroute                                                        */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  if (
    process.env.PACKAGE_PAYMENTSHEET_ENABLED !==
    "true"
  ) {
    return json(
      {
        code: "PACKAGE_PAYMENTSHEET_DISABLED",

        error:
          "Native pakketbetalingen zijn momenteel niet beschikbaar.",
      },
      503
    );
  }

  if (request.headers.has("origin")) {
    return json(
      {
        code: "NATIVE_PACKAGE_ROUTE_ONLY",

        error:
          "Gebruik de website voor websitebetalingen.",
      },
      403
    );
  }

  if (request.nextUrl.search) {
    return json(
      {
        code: "INVALID_PACKAGE_STATUS_REQUEST",

        error:
          "Ongeldige aanvraag voor betalingscontrole.",
      },
      400
    );
  }

  const accessToken = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i)?.[1];

  if (!accessToken) {
    return json(
      {
        code: "AUTH_REQUIRED",

        error: "Log in met je speleraccount.",
      },
      401
    );
  }

  let stage = "configuration";

  try {
    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error(
        "NATIVE_PACKAGE_STATUS_TEST_MODE_REQUIRED"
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

    stage = "input_validation";

    const input = await readStatusRequest(
      request
    );

    /*
     * 1. Actuele koper controleren.
     */

    stage = "authentication";

    const {
      data: { user },
      error: userError,
    } = await admin.auth.getUser(accessToken);

    if (userError || !user) {
      return json(
        {
          code: "AUTH_REQUIRED",

          error:
            "Je sessie kon niet worden bevestigd. Log opnieuw in.",
        },
        401
      );
    }

    const {
      data: profile,
      error: profileError,
    } = await admin
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      throw new Error(
        "NATIVE_PACKAGE_STATUS_PROFILE_FAILED"
      );
    }

    if (profile?.role !== "player") {
      return json(
        {
          code: "PACKAGE_PLAYER_REQUIRED",

          error:
            "Een speleraccount is vereist.",
        },
        403
      );
    }

    /*
     * 2. Reeds bevestigde pakketaankoop.
     */

    stage = "existing_purchase";

    const purchaseResponse =
      await existingPurchaseResponse(
        admin,
        input.packageId,
        user.id,
        input.attemptId
      );

    if (purchaseResponse) {
      return purchaseResponse;
    }

    /*
     * 3. Bestaande reservering zoeken.
     */

    stage = "attempt_lookup";

    const attempt = await readOwnAttempt(
      admin,
      input,
      user.id
    );

    if (!attempt) {
      if (input.attemptId) {
        return json(
          {
            state: "needs_review",

            packageId: input.packageId,

            paymentRecorded: null,
            purchaseConfirmed: false,
            reviewRequired: true,
            canResume: false,

            code: "PACKAGE_ATTEMPT_NOT_CONFIRMED",
          },
          202
        );
      }

      /*
       * Geen eigen actieve betaalpoging aangetroffen.
       * Dit is geen garantie dat het pakket nog
       * beschikbaar is voor aankoop.
       */

      return json({
        state: "none",

        packageId: input.packageId,

        paymentRecorded: false,
        purchaseConfirmed: false,
        reviewRequired: false,
        canResume: false,

        checkedAt: new Date().toISOString(),
      });
    }

    /*
     * 4. Pakketbetaling via website niet
     * via PaymentSheet overnemen.
     */

    if (
      attempt.checkout_mode === "hosted" ||
      attempt.checkout_mode === "embedded"
    ) {
      return json({
        state: "other_channel",

        packageId: input.packageId,

        paymentRecorded:
          attempt.paid_at !== null ? true : null,

        purchaseConfirmed: false,
        reviewRequired: false,
        canResume: false,

        code: "PACKAGE_OTHER_PAYMENT_CHANNEL",
      });
    }

    if (
      attempt.checkout_mode !== "paymentsheet" ||
      attempt.stripe_checkout_session_id !== null
    ) {
      throw new Error(
        "NATIVE_PACKAGE_STATUS_CHANNEL_INVALID"
      );
    }

    const snapshot = readSnapshot(attempt);

    const firstLessonTime = Date.parse(
      snapshot.originalFirstLessonAt
    );

    const reservationExpiry = Date.parse(
      attempt.reservation_expires_at
    );

    const freeCancellationDeadline =
      firstLessonTime - FREE_CANCELLATION_MS;

    const purchaseDeadline =
      firstLessonTime - PURCHASE_DEADLINE_MS;

    const baseResult = {
      packageId: attempt.package_id,

      attemptId: attempt.id,

      participantCount:
        snapshot.participantCount,

      lessonCount:
        snapshot.lessonCount,

      amountCents:
        attempt.amount_cents,

      currency:
        attempt.currency,

      reservationExpiresAt:
        attempt.reservation_expires_at,

      originalFirstLessonAt:
        snapshot.originalFirstLessonAt,

      freeCancellationDeadline:
        new Date(
          freeCancellationDeadline
        ).toISOString(),

      purchaseDeadline:
        new Date(
          purchaseDeadline
        ).toISOString(),
    };

    /*
     * 5. Afwijkende administratieve status.
     */

    if (
      attempt.status === "review_required" ||
      attempt.status === "paid" ||
      attempt.paid_at !== null
    ) {
      return json(
        {
          ...baseResult,

          state: "needs_review",

          paymentRecorded:
            attempt.paid_at !== null ? true : null,

          purchaseConfirmed: false,
          reviewRequired: true,
          canResume: false,

          code: "PACKAGE_PAYMENT_REVIEW_REQUIRED",
        },
        202
      );
    }

    /*
     * 6. Definitief afgesloten reservering.
     */

    if (
      attempt.status === "expired" ||
      attempt.status === "cancelled"
    ) {
      if (!validTime(attempt.closed_at)) {
        return json(
          {
            ...baseResult,

            state: "needs_review",

            paymentRecorded: null,
            purchaseConfirmed: false,
            reviewRequired: true,
            canResume: false,

            code: "PACKAGE_CLOSURE_NOT_CONFIRMED",
          },
          202
        );
      }

      return json({
        ...baseResult,

        state: "closed",

        paymentRecorded: false,
        purchaseConfirmed: false,
        reviewRequired: false,
        canResume: false,

        checkedAt: new Date().toISOString(),
      });
    }

    if (attempt.closed_at !== null) {
      return json(
        {
          ...baseResult,

          state: "needs_review",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: true,
          canResume: false,

          code: "PACKAGE_PAYMENT_STATE_CONFLICT",
        },
        202
      );
    }

    /*
     * 7. Reservering zonder gekoppelde PaymentIntent.
     */

    if (!attempt.stripe_payment_intent_id) {
      if (
        attempt.status === "reserved" &&
        attempt.first_stripe_request_at === null
      ) {
        const now = Date.now();

        const expired =
          reservationExpiry <= now ||
          purchaseDeadline <= now;

        return json({
          ...baseResult,

          state: expired
            ? "expired"
            : "reserved",

          paymentRecorded: false,
          purchaseConfirmed: false,
          reviewRequired: false,

          canResume: !expired,

          freeCancellationExpired:
            freeCancellationDeadline <= now,

          checkedAt: new Date(now).toISOString(),
        });
      }

      /*
       * Een mogelijk onderbroken Stripe-aanmaak
       * is geen toestemming voor een nieuwe betaling.
       */

      if (
        attempt.status === "creating" &&
        validTime(attempt.first_stripe_request_at)
      ) {
        return json(
          {
            ...baseResult,

            state: "pending",

            paymentRecorded: null,
            purchaseConfirmed: false,
            reviewRequired: false,
            canResume: false,

            code: "PACKAGE_PAYMENT_PREPARING",
          },
          202
        );
      }

      return json(
        {
          ...baseResult,

          state: "needs_review",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: true,
          canResume: false,

          code: "PACKAGE_PAYMENT_REFERENCE_MISSING",
        },
        202
      );
    }

    /*
     * 8. Actuele Stripe PaymentIntent ophalen.
     */

    stage = "stripe_status";

    const intentId =
      attempt.stripe_payment_intent_id;

    if (
      !INTENT_PATTERN.test(intentId) ||
      !validTime(attempt.first_stripe_request_at)
    ) {
      throw new Error(
        "NATIVE_PACKAGE_STATUS_INTENT_INVALID"
      );
    }

    const intent =
      await stripe.paymentIntents.retrieve(
        intentId
      );

    const expectedMetadata =
      nativePackagePaymentMetadata({
        attemptId: attempt.id,
        packageId: attempt.package_id,
        trainerId: attempt.trainer_id,
        playerId: attempt.player_id,

        participantCount:
          snapshot.participantCount,

        lessonCount:
          snapshot.lessonCount,
      });

    const metadata = intent.metadata ?? {};

    if (
      intent.id !== intentId ||
      intent.livemode !== false ||
      intent.currency !== attempt.currency ||
      intent.amount !== attempt.amount_cents ||
      intent.transfer_data != null ||
      intent.on_behalf_of != null ||
      intent.application_fee_amount != null ||
      Object.keys(metadata).length !==
        Object.keys(expectedMetadata).length ||
      Object.entries(expectedMetadata).some(
        ([key, value]) =>
          metadata[key] !== value
      )
    ) {
      throw new Error(
        "NATIVE_PACKAGE_STATUS_INTENT_MISMATCH"
      );
    }

    /*
     * 9. Betaling geslaagd.
     *
     * Ook wanneer de webhook vertraagd is,
     * kan de actuele betaling via de gezamenlijke
     * verificatiehelper worden verwerkt.
     */

    if (intent.status === "succeeded") {
      stage = "payment_synchronization";

      const result =
        await syncNativePackagePayment(
          intent.id
        );

      if (
        !result.handled ||
        result.attemptId !== attempt.id ||
        result.packageId !== attempt.package_id
      ) {
        throw new Error(
          "NATIVE_PACKAGE_STATUS_SYNC_MISMATCH"
        );
      }

      if (
        result.outcome === "applied" ||
        result.outcome === "already_applied"
      ) {
        if (result.financialReviewRequired) {
          return json(
            {
              ...baseResult,

              state: "needs_review",

              paymentRecorded: true,
              purchaseConfirmed: false,
              reviewRequired: true,
              canResume: false,

              code: "PACKAGE_FINANCIAL_REVIEW",
            },
            202
          );
        }

        /*
         * Werkelijk opgeslagen aankoop en
         * gekoppelde lessen opnieuw controleren.
         */

        const confirmed =
          await existingPurchaseResponse(
            admin,
            attempt.package_id,
            user.id,
            attempt.id
          );

        if (!confirmed) {
          throw new Error(
            "NATIVE_PACKAGE_STATUS_PURCHASE_NOT_CONFIRMED"
          );
        }

        return confirmed;
      }

      if (result.outcome === "needs_review") {
        return json(
          {
            ...baseResult,

            state: "needs_review",

            stripePaymentSucceeded: true,

            paymentRecorded:
              result.paymentRecorded,

            purchaseConfirmed: false,
            reviewRequired: true,
            canResume: false,

            code: "PACKAGE_PAYMENT_REVIEW_REQUIRED",
          },
          202
        );
      }

      return json(
        {
          ...baseResult,

          state: "pending",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: false,
          canResume: false,

          code: "PACKAGE_PAYMENT_PROCESSING",
        },
        202
      );
    }

    /*
     * 10. Financieel onzekere uitkomsten.
     */

    if (
      intent.amount_received !== 0 ||
      intent.status === "requires_capture"
    ) {
      return json(
        {
          ...baseResult,

          state: "needs_review",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: true,
          canResume: false,

          code: "PACKAGE_PAYMENT_REVIEW_REQUIRED",
        },
        202
      );
    }

    /*
     * 11. Betaling of bankverificatie in behandeling.
     */

    if (
      intent.status === "processing" ||
      intent.status === "requires_action" ||
      attempt.status === "payment_processing"
    ) {
      return json(
        {
          ...baseResult,

          state: "pending",

          paymentRecorded: false,
          purchaseConfirmed: false,
          reviewRequired: false,
          canResume: false,

          code: "PACKAGE_PAYMENT_PROCESSING",
        },
        202
      );
    }

    /*
     * 12. Door Stripe geannuleerde betaling.
     *
     * Niet zelfstandig de pakketreservering vrijgeven.
     * De automatische verwerking sluit deze af.
     */

    if (intent.status === "canceled") {
      return json(
        {
          ...baseResult,

          state: "pending",

          paymentRecorded: false,
          purchaseConfirmed: false,
          reviewRequired: false,
          canResume: false,

          code: "PACKAGE_PAYMENT_CLOSURE_PENDING",
        },
        202
      );
    }

    /*
     * 13. Nog betaalbare PaymentIntent.
     */

    if (
      intent.status !== "requires_payment_method" &&
      intent.status !== "requires_confirmation"
    ) {
      return json(
        {
          ...baseResult,

          state: "needs_review",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: true,
          canResume: false,

          code: "PACKAGE_PAYMENT_STATUS_UNSUPPORTED",
        },
        202
      );
    }

    /*
     * 14. Database opnieuw controleren na Stripe-lookup.
     */

    stage = "final_database_check";

    const current = await readOwnAttempt(
      admin,
      {
        packageId: attempt.package_id,
        attemptId: attempt.id,
      },
      user.id
    );

    if (
      !current ||
      current.status !== "open" ||
      current.checkout_mode !== "paymentsheet" ||
      current.paid_at !== null ||
      current.closed_at !== null ||
      current.stripe_payment_intent_id !==
        intent.id ||
      current.amount_cents !== attempt.amount_cents ||
      current.currency !== attempt.currency ||
      current.reservation_expires_at !==
        attempt.reservation_expires_at
    ) {
      return json(
        {
          ...baseResult,

          state: "pending",

          paymentRecorded: null,
          purchaseConfirmed: false,
          reviewRequired: false,
          canResume: false,

          code: "PACKAGE_PAYMENT_STATUS_CHANGED",
        },
        202
      );
    }

    const checkedAt = Date.now();

    const expired =
      reservationExpiry <= checkedAt ||
      purchaseDeadline <= checkedAt;

    /*
     * Deze statuscontrole geeft nooit een
     * PaymentIntent-client secret terug.
     *
     * Voor daadwerkelijke hervatting blijft de
     * afzonderlijke betaalroute verplicht.
     */

    return json({
      ...baseResult,

      state: expired
        ? "expired"
        : "open",

      paymentRecorded: false,
      purchaseConfirmed: false,
      reviewRequired: false,

      canResume: !expired,

      freeCancellationExpired:
        freeCancellationDeadline <= checkedAt,

      checkedAt:
        new Date(checkedAt).toISOString(),
    });
  } catch (error: unknown) {
    if (error instanceof InvalidStatusRequest) {
      return json(
        {
          code: "INVALID_PACKAGE_STATUS_REQUEST",

          error:
            "Geef een geldig lespakket op.",
        },
        400
      );
    }

    const diagnosticCode =
      error instanceof Error &&
      /^NATIVE_PACKAGE_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "NATIVE_PACKAGE_STATUS_UNEXPECTED_ERROR";

    console.error(
      "Gowtrain pakketbetaalstatus niet bevestigd.",
      {
        revision: ROUTE_REVISION,
        stage,
        code: diagnosticCode,
      }
    );

    return json(
      {
        code: "PACKAGE_PAYMENT_STATUS_UNCERTAIN",

        state: "needs_review",

        paymentRecorded: null,
        purchaseConfirmed: false,
        reviewRequired: true,
        canResume: false,

        error:
          "De pakketbetaling kon niet definitief worden gecontroleerd. Start geen nieuwe betaling wanneer je mogelijk al hebt betaald.",
      },
      503
    );
  }
}