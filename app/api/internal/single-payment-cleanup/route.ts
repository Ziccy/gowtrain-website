import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

import {
  closeExpiredSingleLessonPayment,
} from "@/lib/close-expired-single-lesson-payment";

import {
  processEmbeddedPaymentCleanup,
  type EmbeddedCleanupResult,
} from "@/lib/process-embedded-payment-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const WORKER_REVISION = "single-payment-cleanup-v4";

const UNSTARTED_BATCH_LIMIT = 25;

const UNSTARTED_BATCH_TIMEOUT_MS = 30_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type Outcome =
  | "not_due"
  | "requires_review"
  | "payment_pending"
  | "payment_applied"
  | "closed"
  | "already_closed"
  | "error";

const ALLOWED_OUTCOMES: readonly Outcome[] = [
  "not_due",
  "requires_review",
  "payment_pending",
  "payment_applied",
  "closed",
  "already_closed",
  "error",
];

type UnstartedBatchSummary = {
  processed: number;
  closed: number;
  alreadyClosed: number;
  requiresReview: number;
  notDue: number;
  errors: number;
  skipped: number;
  batchLimit: number;
};

type UnstartedBatchResult =
  | {
      success: true;
      state: "checked";
      summary: UnstartedBatchSummary;
    }
  | {
      success: false;
      state: "error";
      stage: "unstarted_batch";
      summary: UnstartedBatchSummary | null;
    };

type StripeCleanupResult =
  | {
      success: true;
      state: "idle" | "busy";
      processed: 0;
    }
  | {
      success: true;
      state: "checked";
      processed: 1;
      outcome: Outcome;
      diagnosticRecorded: true;
    }
  | {
      success: false;
      state: "error";
      stage: string;
      diagnosticRecorded: boolean;
      outcome: Outcome | null;
    };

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
      "X-Gowtrain-Worker-Revision": WORKER_REVISION,
    },
  });
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error("CLEANUP_CONFIGURATION_MISSING");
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

function isBatchCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= UNSTARTED_BATCH_LIMIT
  );
}

function secretMatches(
  supplied: string | null,
  expected: string
): boolean {
  if (
    !supplied ||
    !/^[0-9a-f]{64}$/i.test(supplied)
  ) {
    return false;
  }

  const actualBytes = Buffer.from(supplied, "utf8");

  const expectedBytes = Buffer.from(expected, "utf8");

  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Ongebruikte reserveringen                                                */
/* -------------------------------------------------------------------------- */

function parseUnstartedBatchSummary(
  data: unknown
): UnstartedBatchSummary {
  if (
    !isObject(data) ||
    !isBatchCount(data.processed) ||
    !isBatchCount(data.closed) ||
    !isBatchCount(data.already_closed) ||
    !isBatchCount(data.requires_review) ||
    !isBatchCount(data.not_due) ||
    !isBatchCount(data.errors) ||
    !isBatchCount(data.skipped) ||
    data.batch_limit !== UNSTARTED_BATCH_LIMIT
  ) {
    throw new Error(
      "UNSTARTED_BATCH_RESULT_INVALID"
    );
  }

  const accountedFor =
    data.closed +
    data.already_closed +
    data.requires_review +
    data.not_due +
    data.errors;

  if (
    accountedFor !== data.processed ||
    data.processed + data.skipped >
      UNSTARTED_BATCH_LIMIT
  ) {
    throw new Error(
      "UNSTARTED_BATCH_TOTALS_INVALID"
    );
  }

  return {
    processed: data.processed,
    closed: data.closed,
    alreadyClosed: data.already_closed,
    requiresReview: data.requires_review,
    notDue: data.not_due,
    errors: data.errors,
    skipped: data.skipped,
    batchLimit: data.batch_limit,
  };
}

async function processUnstartedPayments(
  admin: SupabaseClient
): Promise<UnstartedBatchResult> {
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, UNSTARTED_BATCH_TIMEOUT_MS);

  try {
    /*
     * LIVE-001 / LIVE-002 / LIVE-004 / LIVE-081
     *
     * Gezamenlijke databaseverwerking voor:
     *
     * - ongebruikte PaymentSheet-reserveringen;
     * - ongebruikte Embedded-reserveringen.
     *
     * Uitsluitend wanneer geen Stripe-voorbereiding
     * of financiële registratie aanwezig is.
     */

    const { data, error } = await admin
      .rpc("process_unstarted_single_payments_v1")
      .abortSignal(controller.signal);

    if (error) {
      throw new Error(
        "UNSTARTED_BATCH_NOT_CONFIRMED"
      );
    }

    const summary = parseUnstartedBatchSummary(data);

    if (summary.errors > 0) {
      return {
        success: false,
        state: "error",
        stage: "unstarted_batch",
        summary,
      };
    }

    return {
      success: true,
      state: "checked",
      summary,
    };
  } catch {
    /*
     * Geen directe herhaling bij een onzekere uitkomst.
     * De database kan de opdracht al hebben verwerkt.
     */

    return {
      success: false,
      state: "error",
      stage: "unstarted_batch",
      summary: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/* -------------------------------------------------------------------------- */
/* 2. Gestarte native PaymentSheet-betalingen                                  */
/* -------------------------------------------------------------------------- */

async function processStripePayment(
  admin: SupabaseClient
): Promise<StripeCleanupResult> {
  let stage = "claim";

  let finishClaim:
    | ((outcome: Outcome) => Promise<boolean>)
    | null = null;

  let executionOutcome: Outcome | null = null;

  try {
    /*
     * De database selecteert uitsluitend native
     * betaalpogingen met een gekoppelde PaymentIntent.
     */

    const { data: claim, error: claimError } =
      await admin.rpc(
        "claim_single_payment_cleanup_job"
      );

    if (claimError || !isObject(claim)) {
      throw new Error(
        "CLEANUP_CLAIM_NOT_CONFIRMED"
      );
    }

    if (
      claim.state === "idle" ||
      claim.state === "busy"
    ) {
      return {
        success: true,
        state: claim.state,
        processed: 0,
      };
    }

    if (
      claim.state !== "claimed" ||
      !isUuid(claim.attempt_id) ||
      !isUuid(claim.booking_id) ||
      !isUuid(claim.claim_token) ||
      typeof claim.lease_expires_at !== "string" ||
      !Number.isFinite(
        Date.parse(claim.lease_expires_at)
      )
    ) {
      throw new Error("CLEANUP_CLAIM_INVALID");
    }

    const attemptId = claim.attempt_id;
    const bookingId = claim.booking_id;
    const claimToken = claim.claim_token;

    finishClaim = async (
      outcome: Outcome
    ): Promise<boolean> => {
      const { data, error } = await admin.rpc(
        "finish_single_payment_cleanup_job",
        {
          p_attempt_id: attemptId,
          p_claim_token: claimToken,
          p_outcome: outcome,
        }
      );

      return !error && data === true;
    };

    stage = "verify_claim";

    const { data: job, error: jobError } =
      await admin
        .from("single_payment_cleanup_jobs")
        .select("attempt_id, lease_expires_at")
        .eq("attempt_id", attemptId)
        .eq("claim_token", claimToken)
        .maybeSingle();

    if (
      jobError ||
      !job ||
      job.attempt_id !== attemptId ||
      typeof job.lease_expires_at !== "string" ||
      !Number.isFinite(
        Date.parse(job.lease_expires_at)
      ) ||
      Date.parse(job.lease_expires_at) <=
        Date.now() + 90_000
    ) {
      throw new Error(
        "CLEANUP_CLAIM_NO_LONGER_CONFIRMED"
      );
    }

    stage = "verify_payment_attempt";

    const { data: attempt, error: attemptError } =
      await admin
        .from("single_lesson_payment_attempts")
        .select(`
          id,
          booking_id,
          player_id,
          channel,
          stripe_livemode,
          funds_flow,
          stripe_payment_intent_id,
          stripe_checkout_session_id
        `)
        .eq("id", attemptId)
        .maybeSingle();

    if (
      attemptError ||
      !attempt ||
      attempt.id !== attemptId ||
      attempt.booking_id !== bookingId ||
      !isUuid(attempt.player_id) ||
      attempt.channel !== "paymentsheet" ||
      attempt.stripe_livemode !== false ||
      attempt.funds_flow !==
        "separate_transfers_v1" ||
      typeof attempt.stripe_payment_intent_id !==
        "string" ||
      !/^pi_[A-Za-z0-9]+$/.test(
        attempt.stripe_payment_intent_id
      ) ||
      attempt.stripe_checkout_session_id !== null
    ) {
      throw new Error(
        "CLEANUP_ATTEMPT_SCOPE_NOT_CONFIRMED"
      );
    }

    stage = "close_expired_payment";

    const closed =
      await closeExpiredSingleLessonPayment(
        attemptId
      );

    if (
      closed.attemptId !== attemptId ||
      closed.bookingId !== bookingId ||
      !ALLOWED_OUTCOMES.includes(closed.outcome)
    ) {
      throw new Error(
        "CLEANUP_RESULT_CONTEXT_MISMATCH"
      );
    }

    executionOutcome = closed.outcome;

    stage = "finish_claim";

    const recorded = await finishClaim(
      executionOutcome
    );

    if (!recorded) {
      throw new Error(
        "CLEANUP_FINISH_NOT_CONFIRMED"
      );
    }

    return {
      success: true,
      state: "checked",
      processed: 1,
      outcome: executionOutcome,
      diagnosticRecorded: true,
    };
  } catch {
    let diagnosticRecorded = false;

    /*
     * Alleen administratieve afronding proberen.
     * Geen financiële Stripe-opdracht herhalen.
     */

    if (finishClaim) {
      try {
        diagnosticRecorded = await finishClaim(
          executionOutcome ?? "error"
        );
      } catch {
        diagnosticRecorded = false;
      }
    }

    return {
      success: false,
      state: "error",
      stage,
      diagnosticRecorded,
      outcome: executionOutcome,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 3. Gestarte Embedded Checkout-betalingen                                    */
/* -------------------------------------------------------------------------- */

async function processWebsitePayment(
  admin: SupabaseClient
): Promise<EmbeddedCleanupResult> {
  try {
    /*
     * Afzonderlijke gezamenlijke helper voor:
     *
     * - herstel van onderbroken sessieaanmaak;
     * - actuele Stripe-statuscontrole;
     * - gecontroleerde sessiebeëindiging;
     * - automatische betalingsbevestiging;
     * - administratieve afsluiting;
     * - hercontroles en beoordelingsgevallen.
     */

    return await processEmbeddedPaymentCleanup(
      admin
    );
  } catch {
    /*
     * Een onverwachte fout in de websiteverwerking
     * mag de overige betalingen niet onderbreken.
     */

    return {
      success: false,
      state: "error",
      processed: 0,
      stage: "embedded_unexpected_error",
      diagnosticRecorded: false,
      outcome: null,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 4. Centrale automatische worker                                             */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  const startedAt = Date.now();

  if (
    process.env.SINGLE_PAYMENT_CLEANUP_WORKER_ENABLED !==
    "true"
  ) {
    return json(
      { error: "Niet beschikbaar." },
      404
    );
  }

  const localDevelopment =
    process.env.NODE_ENV === "development" &&
    [
      "localhost",
      "127.0.0.1",
      "[::1]",
    ].includes(request.nextUrl.hostname);

  const deployedWebsite =
    process.env.NODE_ENV === "production" &&
    request.nextUrl.protocol === "https:" &&
    [
      "www.gowtrain.com",
      "gowtrain.com",
    ].includes(request.nextUrl.hostname);

  if (!localDevelopment && !deployedWebsite) {
    return json(
      { error: "Niet beschikbaar." },
      404
    );
  }

  if (request.headers.has("origin")) {
    return json(
      { error: "Geen browsertoegang." },
      403
    );
  }

  let stage = "configuration";

  try {
    const secret = requiredEnv(
      "SINGLE_PAYMENT_CLEANUP_WORKER_SECRET"
    );

    if (!/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error(
        "CLEANUP_SECRET_FORMAT_INVALID"
      );
    }

    if (
      !secretMatches(
        request.headers.get(
          "x-single-payment-cleanup-secret"
        ),
        secret
      )
    ) {
      return json(
        { error: "Geen workertoegang." },
        401
      );
    }

    if (request.nextUrl.search) {
      return json(
        {
          error:
            "Deze worker accepteert geen queryparameters.",
        },
        400
      );
    }

    /*
     * LIVE-008:
     * Alleen de huidige Stripe-testomgeving.
     *
     * Productieondersteuning wordt gezamenlijk
     * geïmplementeerd in het financiële werkblok.
     */

    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error(
        "CLEANUP_TEST_MODE_REQUIRED"
      );
    }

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

    stage = "payment_processing";

    /*
     * Drie onafhankelijke verwerkingsroutes.
     *
     * A. Ongebruikte native en Embedded-reserveringen.
     * B. Native betalingen met gekoppelde PaymentIntent.
     * C. Gestarte Embedded Checkout-betalingen.
     *
     * De routes gebruiken afzonderlijke selecties
     * en gecontroleerde databasevergrendelingen.
     */

    const [
      unstarted,
      stripePayment,
      embeddedPayment,
    ] = await Promise.all([
      processUnstartedPayments(admin),
      processStripePayment(admin),
      processWebsitePayment(admin),
    ]);

    stage = "result_validation";

    /*
     * Aantallen per betaalroute.
     */

    const unstartedProcessed =
      unstarted.summary?.processed ?? 0;

    const nativeProcessed =
      stripePayment.success
        ? stripePayment.processed
        : 0;

    const embeddedProcessed =
      embeddedPayment.processed;

    const processed =
      unstartedProcessed +
      nativeProcessed +
      embeddedProcessed;

    /*
     * Alleen bevestigde uitkomsten meetellen
     * bij resultaten en financiële totalen.
     */

    const nativeOutcome =
      "outcome" in stripePayment
        ? stripePayment.outcome
        : null;

    const embeddedOutcome =
      "outcome" in embeddedPayment
        ? embeddedPayment.outcome
        : null;

    const closed =
      (unstarted.summary?.closed ?? 0) +
      (
        stripePayment.success &&
        nativeOutcome === "closed"
          ? 1
          : 0
      ) +
      (
        embeddedPayment.success &&
        embeddedOutcome === "closed"
          ? 1
          : 0
      );

    const alreadyClosed =
      (unstarted.summary?.alreadyClosed ?? 0) +
      (
        stripePayment.success &&
        nativeOutcome === "already_closed"
          ? 1
          : 0
      ) +
      (
        embeddedPayment.success &&
        embeddedOutcome === "already_closed"
          ? 1
          : 0
      );

    const paymentsApplied =
      (
        stripePayment.success &&
        nativeOutcome === "payment_applied"
          ? 1
          : 0
      ) +
      (
        embeddedPayment.success &&
        embeddedOutcome === "payment_applied"
          ? 1
          : 0
      );

    const paymentsPending =
      (
        stripePayment.success &&
        nativeOutcome === "payment_pending"
          ? 1
          : 0
      ) +
      (
        embeddedPayment.success &&
        embeddedOutcome === "payment_pending"
          ? 1
          : 0
      );

    const sessionsRecovered =
      embeddedPayment.success &&
      embeddedOutcome === "session_recovered"
        ? 1
        : 0;

    const requiresReview =
      (unstarted.summary?.requiresReview ?? 0) +
      (
        stripePayment.success &&
        nativeOutcome === "requires_review"
          ? 1
          : 0
      ) +
      (
        embeddedPayment.success &&
        embeddedOutcome === "requires_review"
          ? 1
          : 0
      );

    const successful =
      unstarted.success &&
      stripePayment.success &&
      embeddedPayment.success;

    const durationMs = Date.now() - startedAt;

    /*
     * Een volle batch kan wijzen op achterstanden.
     * Dit is een signaal voor capaciteitscontrole,
     * geen bewijs dat er nog werk klaarstaat.
     */

    const batchLimitReached =
      unstarted.summary !== null &&
      unstarted.summary.processed +
        unstarted.summary.skipped >=
        UNSTARTED_BATCH_LIMIT;

    const summary = {
      processed,
      closed,
      alreadyClosed,
      paymentsApplied,
      paymentsPending,
      sessionsRecovered,
      requiresReview,
      batchLimitReached,
      durationMs,
    };

    /*
     * Uitsluitend technische totalen registreren.
     *
     * Geen namen, e-mailadressen, Stripe-objecten,
     * betaalreferenties, claimtokens of client secrets.
     */

    const diagnosticSummary = {
      workerRevision: WORKER_REVISION,

      successful,

      ...summary,

      unstartedProcessed:
        unstarted.summary?.processed ?? null,

      unstartedErrors:
        unstarted.summary?.errors ?? null,

      unstartedSkipped:
        unstarted.summary?.skipped ?? null,

      nativeState: stripePayment.state,

      nativeOutcome,

      nativeErrorStage:
        !stripePayment.success
          ? stripePayment.stage
          : null,

      embeddedState: embeddedPayment.state,

      embeddedOutcome,

      embeddedErrorStage:
        !embeddedPayment.success
          ? embeddedPayment.stage
          : null,
    };

    /*
     * Niet alle processen succesvol bevestigd.
     */

    if (!successful) {
      console.error(
        "Gowtrain automatische betalingsverwerking niet volledig bevestigd.",
        diagnosticSummary
      );

      return json(
        {
          workerRevision: WORKER_REVISION,

          code: "CLEANUP_EXECUTION_NOT_CONFIRMED",

          state: "incomplete",

          processed,

          processedCountComplete: false,

          requiresReview,

          summary,

          unstarted,

          stripePayment,

          embeddedPayment,

          error:
            "De automatische betalingsverwerking kon niet volledig worden bevestigd. Controleer de opgeslagen resultaten.",
        },
        503
      );
    }

    /*
     * Afwijkende situaties afzonderlijk signaleren.
     */

    if (
      requiresReview > 0 ||
      batchLimitReached ||
      durationMs >= 60_000
    ) {
      console.warn(
        "Gowtrain automatische betalingsverwerking vereist aandacht.",
        diagnosticSummary
      );
    } else if (processed > 0) {
      console.info(
        "Gowtrain automatische betalingsverwerking uitgevoerd.",
        diagnosticSummary
      );
    }

    const workerState =
      processed > 0
        ? "checked"
        : stripePayment.state === "busy"
          ? "busy"
          : "idle";

    return json({
      workerRevision: WORKER_REVISION,

      state: workerState,

      processed,

      processedCountComplete: true,

      requiresReview,

      summary,

      unstarted,

      stripePayment,

      embeddedPayment,
    });
  } catch {
    console.error(
      "Gowtrain automatische worker niet volledig bevestigd.",
      {
        workerRevision: WORKER_REVISION,
        stage,
        durationMs: Date.now() - startedAt,
      }
    );

    return json(
      {
        workerRevision: WORKER_REVISION,

        code: "CLEANUP_EXECUTION_NOT_CONFIRMED",

        state: "incomplete",

        stage,

        error:
          "De automatische verwerking kon niet volledig worden bevestigd.",
      },
      503
    );
  }
}