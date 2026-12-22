import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import Stripe from "stripe";

import { createClient } from "@supabase/supabase-js";

import {
  confirmPaidPackageSessionById,
} from "@/lib/confirm-paid-package-session";

import {
  processNativePackageCleanup,
  type NativePackageCleanupResult,
} from "@/lib/process-native-package-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const WORKER_REVISION =
  "package-payment-cleanup-v2";

const WEBSITE_BATCH_LIMIT = 5;

const UNSTARTED_BATCH_LIMIT = 20;

const WEBSITE_RECHECK_MS =
  10 * 60 * 1000;

const SESSION_PATTERN =
  /^cs_test_[A-Za-z0-9]+$/;

const INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type PackageAttempt = {
  id: string;
  package_id: string;
  booking_id: string | null;
  player_id: string;
  trainer_id: string;

  checkout_mode: "hosted" | "embedded";
  status: string;

  amount_cents: number;
  currency: string;

  stripe_livemode: boolean;
  funds_flow: string;

  stripe_checkout_session_id: string;
  stripe_payment_intent_id: string | null;

  paid_at: string | null;
  closed_at: string | null;

  reservation_expires_at: string;
};

type CleanupResult = {
  outcome:
    | "released"
    | "confirmed"
    | "pending"
    | "skipped"
    | "requires_review"
    | "error";

  reason: string;
};

type WebsiteCleanupSummary = {
  success: boolean;
  checked: number;
  confirmed: number;
  released: number;
  pending: number;
  skipped: number;
  requiresReview: number;
  errors: number;
  batchLimitReached: boolean;
};

type UnstartedCleanupResult = {
  success: boolean;
  closed: number | null;
};

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "PACKAGE_CLEANUP_CONFIGURATION_MISSING"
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

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function json(
  body: Record<string, unknown>,
  status = 200
): NextResponse {
  return NextResponse.json(body, {
    status,

    headers: {
      "Cache-Control": "no-store",

      "X-Gowtrain-Worker-Revision":
        WORKER_REVISION,
    },
  });
}

function isAuthorized(
  request: NextRequest,
  secret: string
): boolean {
  const authorization =
    request.headers.get("authorization");

  if (!authorization) {
    return false;
  }

  const supplied = Buffer.from(
    authorization,
    "utf8"
  );

  const expected = Buffer.from(
    `Bearer ${secret}`,
    "utf8"
  );

  return (
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected)
  );
}

function getStripeLivemode(
  stripeKey: string
): boolean {
  if (
    stripeKey.startsWith("sk_test_") ||
    stripeKey.startsWith("rk_test_")
  ) {
    return false;
  }

  if (
    stripeKey.startsWith("sk_live_") ||
    stripeKey.startsWith("rk_live_")
  ) {
    return true;
  }

  throw new Error(
    "PACKAGE_CLEANUP_STRIPE_CONFIGURATION_INVALID"
  );
}

function createAdmin() {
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

type AdminClient = ReturnType<typeof createAdmin>;

function result(
  outcome: CleanupResult["outcome"],
  reason: string
): CleanupResult {
  return {
    outcome,
    reason,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. Ongebruikte pakketreserveringen                                          */
/* -------------------------------------------------------------------------- */

async function processUnstartedPackages(
  admin: AdminClient
): Promise<UnstartedCleanupResult> {
  try {
    /*
     * De bestaande databasefunctie behandelt ongebruikte
     * pakketreserveringen zonder eerdere Stripe-voorbereiding.
     *
     * Dit betreft Hosted, Embedded en PaymentSheet.
     */

    const { data, error } = await admin.rpc(
      "close_unstarted_package_checkouts",
      {
        p_stripe_livemode: false,

        p_limit: UNSTARTED_BATCH_LIMIT,
      }
    );

    if (
      error ||
      typeof data !== "number" ||
      !Number.isSafeInteger(data) ||
      data < 0 ||
      data > UNSTARTED_BATCH_LIMIT
    ) {
      throw new Error(
        "PACKAGE_UNSTARTED_CLEANUP_NOT_CONFIRMED"
      );
    }

    return {
      success: true,
      closed: data,
    };
  } catch {
    console.error(
      "Gowtrain ongebruikte pakketreserveringen niet volledig verwerkt.",
      {
        revision: WORKER_REVISION,

        code:
          "PACKAGE_UNSTARTED_CLEANUP_NOT_CONFIRMED",
      }
    );

    return {
      success: false,
      closed: null,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 2. Websitebetalingen controleren                                            */
/* -------------------------------------------------------------------------- */

function validateWebsiteAttempt(
  attempt: PackageAttempt
): boolean {
  return (
    isUuid(attempt.id) &&
    isUuid(attempt.package_id) &&
    isUuid(attempt.player_id) &&
    isUuid(attempt.trainer_id) &&
    attempt.booking_id === null &&
    (
      attempt.checkout_mode === "hosted" ||
      attempt.checkout_mode === "embedded"
    ) &&
    (
      attempt.status === "open" ||
      attempt.status === "payment_processing"
    ) &&
    attempt.stripe_livemode === false &&
    attempt.funds_flow ===
      "separate_transfers_v1" &&
    attempt.currency === "eur" &&
    Number.isSafeInteger(attempt.amount_cents) &&
    attempt.amount_cents > 0 &&
    typeof attempt.stripe_checkout_session_id ===
      "string" &&
    SESSION_PATTERN.test(
      attempt.stripe_checkout_session_id
    ) &&
    attempt.stripe_checkout_session_id.length <=
      255 &&
    (
      attempt.stripe_payment_intent_id === null ||
      INTENT_PATTERN.test(
        attempt.stripe_payment_intent_id
      )
    ) &&
    attempt.paid_at === null &&
    attempt.closed_at === null &&
    validTime(attempt.reservation_expires_at)
  );
}

function matchesWebsiteSession(
  session: Stripe.Checkout.Session,
  attempt: PackageAttempt
): boolean {
  const uiMode = String(session.ui_mode);

  /*
   * De huidige Checkout-implementatie gebruikt:
   *
   * - embedded_page
   * - hosted_page
   *
   * De oudere Hosted-benaming blijft herkenbaar
   * voor bestaande Stripe-sessies.
   */

  const uiModeMatches =
    attempt.checkout_mode === "embedded"
      ? uiMode === "embedded_page"
      : uiMode === "hosted_page" ||
        uiMode === "hosted";

  return (
    uiModeMatches &&
    session.id ===
      attempt.stripe_checkout_session_id &&
    session.object === "checkout.session" &&
    session.mode === "payment" &&
    session.livemode === false &&
    session.client_reference_id === attempt.id &&
    session.metadata
      ?.gowtrain_checkout_attempt_id === attempt.id &&
    session.metadata?.package_id ===
      attempt.package_id &&
    session.metadata?.player_id ===
      attempt.player_id &&
    session.metadata?.trainer_id ===
      attempt.trainer_id &&
    session.metadata?.booking_type === "package" &&
    session.metadata?.gowtrain_funds_flow ===
      "separate_transfers_v1" &&
    session.amount_total === attempt.amount_cents &&
    session.currency === attempt.currency
  );
}

function getPaymentIntentId(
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
      "PACKAGE_CLEANUP_INTENT_REFERENCE_INVALID"
    );
  }

  return id;
}

function matchesPaymentIntent(
  intent: Stripe.PaymentIntent,
  intentId: string,
  attempt: PackageAttempt
): boolean {
  return (
    intent.id === intentId &&
    intent.object === "payment_intent" &&
    intent.livemode === false &&
    intent.amount === attempt.amount_cents &&
    intent.currency === attempt.currency &&
    intent.metadata.gowtrain_checkout_attempt_id ===
      attempt.id &&
    intent.metadata.package_id ===
      attempt.package_id &&
    intent.metadata.player_id ===
      attempt.player_id &&
    intent.metadata.trainer_id ===
      attempt.trainer_id &&
    intent.metadata.booking_type === "package" &&
    intent.metadata.gowtrain_funds_flow ===
      "separate_transfers_v1" &&
    intent.transfer_data == null &&
    intent.application_fee_amount == null &&
    intent.on_behalf_of == null &&
    (
      attempt.stripe_payment_intent_id === null ||
      attempt.stripe_payment_intent_id === intent.id
    )
  );
}

/* -------------------------------------------------------------------------- */
/* Succesvolle websitebetaling herstellen                                      */
/* -------------------------------------------------------------------------- */

async function confirmWebsitePayment(
  session: Stripe.Checkout.Session,
  attempt: PackageAttempt
): Promise<CleanupResult> {
  const purchaseId =
    await confirmPaidPackageSessionById(
      session.id,
      attempt.id
    );

  if (!isUuid(purchaseId)) {
    throw new Error(
      "PACKAGE_CLEANUP_PURCHASE_NOT_CONFIRMED"
    );
  }

  return result(
    "confirmed",
    "PACKAGE_PAYMENT_CONFIRMED"
  );
}

/* -------------------------------------------------------------------------- */
/* Bestaande websitebetaling inspecteren                                       */
/* -------------------------------------------------------------------------- */

async function inspectAndRelease(
  admin: AdminClient,
  stripe: Stripe,
  attempt: PackageAttempt
): Promise<CleanupResult> {
  try {
    if (!validateWebsiteAttempt(attempt)) {
      return result(
        "requires_review",
        "PACKAGE_ATTEMPT_CONTEXT_INVALID"
      );
    }

    if (
      Date.parse(
        attempt.reservation_expires_at
      ) > Date.now()
    ) {
      return result(
        "skipped",
        "PACKAGE_RESERVATION_NOT_DUE"
      );
    }

    /*
     * Actuele Checkout Session rechtstreeks
     * bij Stripe ophalen.
     */

    const session =
      await stripe.checkout.sessions.retrieve(
        attempt.stripe_checkout_session_id
      );

    if (
      !matchesWebsiteSession(
        session,
        attempt
      )
    ) {
      return result(
        "requires_review",
        "PACKAGE_SESSION_CONTEXT_MISMATCH"
      );
    }

    /*
     * Een succesvolle betaling altijd eerst
     * langs de financiële bevestigingsprocedure.
     */

    if (session.payment_status === "paid") {
      return await confirmWebsitePayment(
        session,
        attempt
      );
    }

    /*
     * Een afgeronde Checkout zonder definitieve
     * betaling kan nog in verwerking zijn.
     */

    if (session.status === "complete") {
      return result(
        "pending",
        "PACKAGE_CHECKOUT_PAYMENT_PENDING"
      );
    }

    /*
     * Alleen definitief verlopen en onbetaalde
     * Checkout Sessions kunnen worden afgesloten.
     *
     * Voor de huidige websitecheckout blijft Stripe
     * de technische sessietermijn beheren.
     */

    if (session.status === "open") {
      return result(
        "pending",
        "PACKAGE_CHECKOUT_STILL_OPEN"
      );
    }

    if (
      session.status !== "expired" ||
      session.payment_status !== "unpaid"
    ) {
      return result(
        "requires_review",
        "PACKAGE_CHECKOUT_STATUS_UNCERTAIN"
      );
    }

    const paymentIntentId =
      getPaymentIntentId(session);

    let cancelledPaymentIntentId:
      | string
      | null = null;

    /*
     * Eventuele PaymentIntent afzonderlijk controleren.
     */

    if (paymentIntentId) {
      const intent =
        await stripe.paymentIntents.retrieve(
          paymentIntentId
        );

      if (
        !matchesPaymentIntent(
          intent,
          paymentIntentId,
          attempt
        )
      ) {
        return result(
          "requires_review",
          "PACKAGE_INTENT_CONTEXT_MISMATCH"
        );
      }

      /*
       * Nooit vrijgeven wanneer Stripe een bedrag
       * heeft ontvangen.
       */

      if (
        intent.status === "succeeded" ||
        intent.amount_received !== 0
      ) {
        return result(
          "requires_review",
          "PACKAGE_PAYMENT_EVIDENCE_PRESENT"
        );
      }

      if (
        intent.status === "processing" ||
        intent.status === "requires_action"
      ) {
        return result(
          "pending",
          "PACKAGE_INTENT_PROCESSING"
        );
      }

      if (
        intent.status !== "canceled" ||
        intent.canceled_at === null
      ) {
        return result(
          "requires_review",
          "PACKAGE_INTENT_NOT_CANCELLED"
        );
      }

      cancelledPaymentIntentId = intent.id;
    } else if (
      attempt.stripe_payment_intent_id !== null
    ) {
      return result(
        "requires_review",
        "PACKAGE_INTENT_REFERENCE_MISSING"
      );
    }

    /*
     * De bestaande databasefuncties controleren
     * onder pakket- en betaalpoginglocks opnieuw
     * of vrijgave nog verantwoord is.
     */

    const {
      data: closed,
      error: closeError,
    } = cancelledPaymentIntentId
      ? await admin.rpc(
          "close_cancelled_package_payment",
          {
            p_attempt_id: attempt.id,

            p_checkout_session_id: session.id,

            p_payment_intent_id:
              cancelledPaymentIntentId,
          }
        )
      : await admin.rpc(
          "close_expired_package_checkout",
          {
            p_attempt_id: attempt.id,

            p_checkout_session_id: session.id,
          }
        );

    if (closeError) {
      throw new Error(
        "PACKAGE_WEBSITE_CLOSURE_FAILED"
      );
    }

    if (closed !== true) {
      return result(
        "skipped",
        "PACKAGE_DATABASE_RELEASE_NOT_ALLOWED"
      );
    }

    return result(
      "released",
      "PACKAGE_CHECKOUT_EXPIRED_UNPAID"
    );
  } catch (error: unknown) {
    const code =
      error instanceof Error &&
      /^PACKAGE_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "PACKAGE_WEBSITE_INSPECTION_FAILED";

    console.error(
      "Gowtrain websitepakketcontrole niet bevestigd.",
      {
        revision: WORKER_REVISION,
        code,
      }
    );

    return result(
      "error",
      code
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Websitecontrole reserveren                                                  */
/* -------------------------------------------------------------------------- */

async function scheduleAndInspect(
  admin: AdminClient,
  stripe: Stripe,
  attempt: PackageAttempt
): Promise<CleanupResult> {
  try {
    /*
     * Alleen Hosted en Embedded.
     * Native PaymentSheet heeft een eigen workerclaim.
     */

    if (
      attempt.checkout_mode !== "hosted" &&
      attempt.checkout_mode !== "embedded"
    ) {
      return result(
        "skipped",
        "PACKAGE_NON_WEBSITE_CHANNEL"
      );
    }

    const checkedAt = new Date();

    const nextCheckAt = new Date(
      checkedAt.getTime() +
        WEBSITE_RECHECK_MS
    );

    /*
     * Volgende controle reserveren voordat Stripe
     * wordt benaderd.
     *
     * De voorwaardelijke update voorkomt dat twee
     * gelijktijdige uitvoeringen dezelfde nog niet
     * ingeplande controle overnemen.
     */

    const {
      data: scheduled,
      error: scheduleError,
    } = await admin
      .from("checkout_attempts")
      .update({
        next_cleanup_check_at:
          nextCheckAt.toISOString(),

        updated_at:
          checkedAt.toISOString(),
      })
      .eq("id", attempt.id)
      .eq("package_id", attempt.package_id)
      .eq("checkout_mode", attempt.checkout_mode)
      .eq("stripe_livemode", false)
      .eq("funds_flow", "separate_transfers_v1")
      .in("status", [
        "open",
        "payment_processing",
      ])
      .eq(
        "stripe_checkout_session_id",
        attempt.stripe_checkout_session_id
      )
      .is("booking_id", null)
      .is("paid_at", null)
      .is("closed_at", null)
      .lte(
        "reservation_expires_at",
        checkedAt.toISOString()
      )
      .lte(
        "next_cleanup_check_at",
        checkedAt.toISOString()
      )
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
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        paid_at,
        closed_at,
        reservation_expires_at
      `)
      .maybeSingle();

    if (scheduleError) {
      throw new Error(
        "PACKAGE_WEBSITE_SCHEDULE_FAILED"
      );
    }

    if (!scheduled) {
      return result(
        "skipped",
        "PACKAGE_ALREADY_SCHEDULED_OR_CHANGED"
      );
    }

    /*
     * De daadwerkelijk opgeslagen actuele poging
     * gebruiken in plaats van het eerdere selectieresultaat.
     */

    return await inspectAndRelease(
      admin,
      stripe,
      scheduled as PackageAttempt
    );
  } catch {
    console.error(
      "Gowtrain websitepakketcontrole niet ingepland.",
      {
        revision: WORKER_REVISION,

        code:
          "PACKAGE_WEBSITE_SCHEDULE_NOT_CONFIRMED",
      }
    );

    return result(
      "error",
      "PACKAGE_WEBSITE_SCHEDULE_NOT_CONFIRMED"
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Websitebatch                                                                */
/* -------------------------------------------------------------------------- */

async function processWebsitePackages(
  admin: AdminClient,
  stripe: Stripe
): Promise<WebsiteCleanupSummary> {
  try {
    const selectionTime =
      new Date().toISOString();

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
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        paid_at,
        closed_at,
        reservation_expires_at
      `)
      .not("package_id", "is", null)
      .is("booking_id", null)
      .in("checkout_mode", [
        "hosted",
        "embedded",
      ])
      .not(
        "stripe_checkout_session_id",
        "is",
        null
      )
      .in("status", [
        "open",
        "payment_processing",
      ])
      .eq("stripe_livemode", false)
      .eq("funds_flow", "separate_transfers_v1")
      .is("paid_at", null)
      .is("closed_at", null)
      .lte(
        "reservation_expires_at",
        selectionTime
      )
      .lte(
        "next_cleanup_check_at",
        selectionTime
      )
      .order("next_cleanup_check_at", {
        ascending: true,
      })
      .order("reservation_expires_at", {
        ascending: true,
      })
      .order("id", {
        ascending: true,
      })
      .limit(WEBSITE_BATCH_LIMIT);

    if (error) {
      throw new Error(
        "PACKAGE_WEBSITE_SELECTION_FAILED"
      );
    }

    const attempts =
      (data ?? []) as PackageAttempt[];

    const results = await Promise.all(
      attempts.map((attempt) =>
        scheduleAndInspect(
          admin,
          stripe,
          attempt
        )
      )
    );

    const count = (
      outcome: CleanupResult["outcome"]
    ): number =>
      results.filter(
        (item) => item.outcome === outcome
      ).length;

    const errors = count("error");

    const requiresReview =
      count("requires_review");

    if (requiresReview > 0) {
      const reviewReasons = results
        .filter(
          (item) =>
            item.outcome === "requires_review"
        )
        .map((item) => item.reason);

      console.warn(
        "Gowtrain websitepakketbetalingen vereisen beoordeling.",
        {
          revision: WORKER_REVISION,

          count: requiresReview,

          reasons: reviewReasons,
        }
      );
    }

    return {
      success: errors === 0,

      checked: attempts.length,

      confirmed: count("confirmed"),

      released: count("released"),

      pending: count("pending"),

      skipped: count("skipped"),

      requiresReview,

      errors,

      batchLimitReached:
        attempts.length === WEBSITE_BATCH_LIMIT,
    };
  } catch {
    console.error(
      "Gowtrain automatische websitepakketverwerking mislukt.",
      {
        revision: WORKER_REVISION,

        code:
          "PACKAGE_WEBSITE_BATCH_NOT_CONFIRMED",
      }
    );

    return {
      success: false,

      checked: 0,
      confirmed: 0,
      released: 0,
      pending: 0,
      skipped: 0,
      requiresReview: 0,
      errors: 1,

      batchLimitReached: false,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 3. Native PaymentSheet-pakketten                                            */
/* -------------------------------------------------------------------------- */

async function processNativePackages(
  admin: AdminClient
): Promise<NativePackageCleanupResult> {
  try {
    /*
     * GT-011:
     *
     * - onderbroken PaymentIntent-aanmaak herstellen;
     * - succesvolle betalingen alsnog bevestigen;
     * - lopende betalingen hercontroleren;
     * - verlopen, definitief onbetaalde pogingen afsluiten;
     * - uitzonderingen registreren.
     *
     * De native helper verwerkt haar eigen claims
     * en Stripe-verificatie.
     */

    return await processNativePackageCleanup(
      admin
    );
  } catch {
    return {
      success: false,

      state: "error",

      processed: 0,

      stage: "native_package_unexpected_error",

      outcome: null,

      diagnosticRecorded: false,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* 4. Centrale automatische pakketworker                                       */
/* -------------------------------------------------------------------------- */

export async function GET(
  request: NextRequest
): Promise<NextResponse> {
  const startedAt = Date.now();

  let stage = "configuration";

  try {
    const cronSecret = requiredEnv(
      "CRON_SECRET"
    );

    if (
      !isAuthorized(
        request,
        cronSecret
      )
    ) {
      return json(
        {
          error: "Niet geautoriseerd.",
        },
        401
      );
    }

    /*
     * LIVE-068:
     * De volledige nieuwe pakketverwerking draait
     * uitsluitend in de Stripe-testomgeving.
     *
     * Productieondersteuning wordt gezamenlijk
     * geconfigureerd in werkblok 3.
     */

    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    const livemode = getStripeLivemode(
      stripeKey
    );

    if (livemode) {
      return json(
        {
          success: false,

          revision: WORKER_REVISION,

          code:
            "PACKAGE_CLEANUP_LIVE_NOT_ENABLED",

          error:
            "De productieomgeving voor pakketverwerking is nog niet geactiveerd.",
        },
        503
      );
    }

    const stripe = new Stripe(stripeKey, {
      timeout: 10_000,
      maxNetworkRetries: 0,
    });

    const admin = createAdmin();

    stage = "package_processing";

    /*
     * Drie afzonderlijke verwerkingsroutes.
     *
     * 1. Ongebruikte reserveringen:
     *    maximaal 20 per uitvoering.
     *
     * 2. Gestarte websitebetalingen:
     *    maximaal 5 per uitvoering.
     *
     * 3. Gestarte native pakketbetalingen:
     *    maximaal 1 per uitvoering.
     *
     * Geen tweede Cron Job noodzakelijk.
     */

    const [
      unstarted,
      website,
      native,
    ] = await Promise.all([
      processUnstartedPackages(admin),

      processWebsitePackages(
        admin,
        stripe
      ),

      processNativePackages(admin),
    ]);

    stage = "result_validation";

    const nativeOutcome =
      "outcome" in native
        ? native.outcome
        : null;

    const successful =
      unstarted.success &&
      website.success &&
      native.success;

    const nativeClosed =
      native.success &&
      nativeOutcome === "closed"
        ? 1
        : 0;

    const nativeConfirmed =
      native.success &&
      nativeOutcome === "payment_applied"
        ? 1
        : 0;

    const nativePending =
      native.success &&
      nativeOutcome === "payment_pending"
        ? 1
        : 0;

    const nativeReview =
      native.success &&
      nativeOutcome === "requires_review"
        ? 1
        : 0;

    const nativeRecovered =
      native.success &&
      nativeOutcome === "intent_recovered"
        ? 1
        : 0;

    const closedBeforeStripe =
      unstarted.closed ?? 0;

    const totalReleased =
      closedBeforeStripe +
      website.released +
      nativeClosed;

    const totalConfirmed =
      website.confirmed +
      nativeConfirmed;

    const totalPending =
      website.pending +
      nativePending;

    const requiresReview =
      website.requiresReview +
      nativeReview;

    const technicalErrors =
      (unstarted.success ? 0 : 1) +
      website.errors +
      (native.success ? 0 : 1);

    const durationMs =
      Date.now() - startedAt;

    const summary = {
      closedBeforeStripe,

      websiteChecked:
        website.checked,

      websiteReleased:
        website.released,

      websiteConfirmed:
        website.confirmed,

      websitePending:
        website.pending,

      websiteSkipped:
        website.skipped,

      nativeChecked:
        native.processed,

      nativeClosed,

      nativeConfirmed,

      nativeRecovered,

      nativePending,

      totalReleased,

      totalConfirmed,

      totalPending,

      requiresReview,

      technicalErrors,

      unstartedBatchLimitReached:
        unstarted.closed ===
        UNSTARTED_BATCH_LIMIT,

      websiteBatchLimitReached:
        website.batchLimitReached,

      durationMs,
    };

    const diagnostic = {
      revision: WORKER_REVISION,

      success: successful,

      ...summary,

      nativeState:
        native.state,

      nativeOutcome,

      nativeErrorStage:
        native.success
          ? null
          : native.stage,
    };

    /*
     * Geen persoonsgegevens, Stripe-objecten,
     * betalingsreferenties of claimtokens loggen.
     */

    if (!successful) {
      console.error(
        "Gowtrain automatische pakketverwerking niet volledig bevestigd.",
        diagnostic
      );

      return json(
        {
          success: false,

          revision: WORKER_REVISION,

          code:
            "PACKAGE_CLEANUP_INCOMPLETE",

          summary,

          unstarted,

          website,

          native,

          error:
            "De pakketverwerking kon niet volledig worden bevestigd.",
        },
        503
      );
    }

    if (
      requiresReview > 0 ||
      website.batchLimitReached ||
      unstarted.closed ===
        UNSTARTED_BATCH_LIMIT ||
      durationMs >= 60_000
    ) {
      console.warn(
        "Gowtrain automatische pakketverwerking vereist aandacht.",
        diagnostic
      );
    } else if (
      totalReleased > 0 ||
      totalConfirmed > 0 ||
      website.checked > 0 ||
      native.processed > 0
    ) {
      console.info(
        "Gowtrain automatische pakketverwerking uitgevoerd.",
        diagnostic
      );
    }

    return json({
      success: true,

      revision: WORKER_REVISION,

      closedBeforeStripe,

      checked:
        website.checked + native.processed,

      confirmed:
        totalConfirmed,

      released:
        totalReleased,

      skipped:
        website.skipped,

      errors:
        technicalErrors,

      summary,

      unstarted,

      website,

      native,
    });
  } catch (error: unknown) {
    const diagnosticCode =
      error instanceof Error &&
      /^PACKAGE_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "PACKAGE_CLEANUP_UNEXPECTED_ERROR";

    console.error(
      "Gowtrain automatische pakketworker mislukt.",
      {
        revision: WORKER_REVISION,
        stage,
        code: diagnosticCode,
        durationMs: Date.now() - startedAt,
      }
    );

    return json(
      {
        success: false,

        revision: WORKER_REVISION,

        code: "PACKAGE_CLEANUP_NOT_CONFIRMED",

        error:
          "De automatische pakketverwerking kon niet worden afgerond.",
      },
      503
    );
  }
}