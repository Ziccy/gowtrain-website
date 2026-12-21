import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  createClient,
  type SupabaseClient,
} from "@supabase/supabase-js";

import { closeExpiredSingleLessonPayment } from
  "@/lib/close-expired-single-lesson-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const WORKER_REVISION = "single-payment-cleanup-v3";

const UNSTARTED_BATCH_LIMIT = 25;
const UNSTARTED_BATCH_TIMEOUT_MS = 30_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (!supplied || !/^[0-9a-f]{64}$/i.test(supplied)) {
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
/* 1. Resultaat ongebruikte reserveringen valideren                            */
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
    throw new Error("UNSTARTED_BATCH_RESULT_INVALID");
  }

  const accountedFor =
    data.closed +
    data.already_closed +
    data.requires_review +
    data.not_due +
    data.errors;

  if (
    accountedFor !== data.processed ||
    data.processed + data.skipped > UNSTARTED_BATCH_LIMIT
  ) {
    throw new Error("UNSTARTED_BATCH_TOTALS_INVALID");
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

/* -------------------------------------------------------------------------- */
/* 2. Verlopen native reserveringen zonder Stripe-voorbereiding                  */
/* -------------------------------------------------------------------------- */

async function processUnstartedPayments(
  admin: SupabaseClient
): Promise<UnstartedBatchResult> {
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, UNSTARTED_BATCH_TIMEOUT_MS);

  try {
    /*
     * De database selecteert uitsluitend verlopen native
     * testreserveringen zonder geregistreerde Stripe-aanvraag.
     *
     * Geen boekings-ID of betaalgegevens vanuit de HTTP-aanvraag.
     * Geen Stripe-aanroep vanuit dit onderdeel.
     */

    const { data, error } = await admin
      .rpc("process_unstarted_single_payments_v1")
      .abortSignal(controller.signal);

    if (error) {
      throw new Error("UNSTARTED_BATCH_NOT_CONFIRMED");
    }

    const summary = parseUnstartedBatchSummary(data);

    /*
     * Een succesvolle RPC kan afzonderlijke verwerkingsfouten
     * bevatten. Deze niet presenteren als volledig geslaagd.
     */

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
     * Een time-out of verloren antwoord bewijst niet dat
     * de databasetransactie niet is uitgevoerd.
     *
     * Daarom geen directe herhaling vanuit deze aanvraag.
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
/* 3. Bestaande native betalingen met gekoppelde PaymentIntent                  */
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
     * Deze bestaande claimfunctie selecteert uitsluitend
     * betaalpogingen met een gekoppelde PaymentIntent.
     */

    const { data: claim, error: claimError } =
      await admin.rpc(
        "claim_single_payment_cleanup_job"
      );

    if (claimError || !isObject(claim)) {
      throw new Error("CLEANUP_CLAIM_NOT_CONFIRMED");
    }

    if (claim.state === "idle" || claim.state === "busy") {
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
      !Number.isFinite(Date.parse(claim.lease_expires_at))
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

    const { data: job, error: jobError } = await admin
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
      !Number.isFinite(Date.parse(job.lease_expires_at)) ||
      Date.parse(job.lease_expires_at) <= Date.now() + 90_000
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
      attempt.funds_flow !== "separate_transfers_v1" ||
      typeof attempt.stripe_payment_intent_id !== "string" ||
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

    /*
     * Geen nieuwe PaymentIntent aanmaken.
     *
     * De bestaande helper controleert de actuele Stripe-status,
     * eventuele succesvolle betaling en veilige annulering.
     */

    const closed = await closeExpiredSingleLessonPayment(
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

    const recorded = await finishClaim(executionOutcome);

    if (!recorded) {
      throw new Error("CLEANUP_FINISH_NOT_CONFIRMED");
    }

    return {
      success: true,
      state: "checked",
      processed: 1,
      outcome: executionOutcome,
      diagnosticRecorded: true,
    };
  } catch {
    /*
     * Alleen de diagnostische afronding opnieuw proberen.
     * De financiële handeling zelf nooit blind herhalen.
     */

    let diagnosticRecorded = false;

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
/* 4. Centrale automatische worker                                             */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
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
    ["localhost", "127.0.0.1", "[::1]"].includes(
      request.nextUrl.hostname
    );

  const deployedWebsite =
    process.env.NODE_ENV === "production" &&
    request.nextUrl.protocol === "https:" &&
    ["www.gowtrain.com", "gowtrain.com"].includes(
      request.nextUrl.hostname
    );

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

  try {
    const secret = requiredEnv(
      "SINGLE_PAYMENT_CLEANUP_WORKER_SECRET"
    );

    if (!/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error("CLEANUP_SECRET_FORMAT_INVALID");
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
     * Stripe Live wordt in de afzonderlijke productiefase
     * gecontroleerd geïmplementeerd.
     */

    const stripeKey = requiredEnv("STRIPE_SECRET_KEY");

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error("CLEANUP_TEST_MODE_REQUIRED");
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

    /*
     * Twee afzonderlijke verwerkingsroutes:
     *
     * A. Ongebruikte reserveringen zonder Stripe-voorbereiding.
     * B. Betaalpogingen met bestaande PaymentIntent.
     *
     * De selecties zijn gescheiden in de database.
     * Beide onderdelen verwerken hun eigen fouten.
     */

    const [unstarted, stripePayment] =
      await Promise.all([
        processUnstartedPayments(admin),
        processStripePayment(admin),
      ]);

    const unstartedProcessed =
      unstarted.summary?.processed ?? 0;

    const stripeProcessed = stripePayment.success
      ? stripePayment.processed
      : 0;

    const processed =
      unstartedProcessed + stripeProcessed;

    const requiresReview =
      (unstarted.summary?.requiresReview ?? 0) +
      (
        stripePayment.success &&
        stripePayment.state === "checked" &&
        stripePayment.outcome === "requires_review"
          ? 1
          : 0
      );

    const successful =
      unstarted.success && stripePayment.success;

    /*
     * Alleen technische samenvattingen loggen.
     * Geen persoonsgegevens, claimtokens, betaalreferenties,
     * Stripe-objecten of geheime sleutels.
     */

    const diagnosticSummary = {
      workerRevision: WORKER_REVISION,
      successful,
      unstartedProcessed:
        unstarted.summary?.processed ?? null,
      unstartedClosed:
        unstarted.summary?.closed ?? null,
      unstartedErrors:
        unstarted.summary?.errors ?? null,
      unstartedSkipped:
        unstarted.summary?.skipped ?? null,
      stripeState: stripePayment.state,
      stripeOutcome:
        "outcome" in stripePayment
          ? stripePayment.outcome
          : null,
      stripeErrorStage:
        !stripePayment.success
          ? stripePayment.stage
          : null,
      requiresReview,
    };

    if (!successful) {
      console.error(
        "Gowtrain payment cleanup niet volledig bevestigd.",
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
          unstarted,
          stripePayment,
          error:
            "De automatische verwerking kon niet volledig worden bevestigd. Controleer de opgeslagen resultaten voordat een actie wordt herhaald.",
        },
        503
      );
    }

    if (requiresReview > 0) {
      console.warn(
        "Gowtrain payment cleanup vereist beoordeling.",
        diagnosticSummary
      );
    } else if (processed > 0) {
      console.info(
        "Gowtrain payment cleanup uitgevoerd.",
        diagnosticSummary
      );
    }

    return json({
      workerRevision: WORKER_REVISION,

      state:
        processed > 0
          ? "checked"
          : stripePayment.state,

      processed,
      processedCountComplete: true,
      requiresReview,

      unstarted,
      stripePayment,
    });
  } catch {
    console.error(
      "Gowtrain payment cleanup configuratie niet bevestigd.",
      {
        workerRevision: WORKER_REVISION,
        stage: "configuration",
      }
    );

    return json(
      {
        workerRevision: WORKER_REVISION,
        code: "CLEANUP_CONFIGURATION_NOT_CONFIRMED",
        stage: "configuration",
        error:
          "De automatische verwerking kon niet worden gestart.",
      },
      503
    );
  }
}