import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import Stripe from "stripe";

import { createClient } from "@supabase/supabase-js";

import {
  confirmPaidPackageSessionById,
} from "@/lib/confirm-paid-package-session";

import {
  findPackageCheckoutSession,
} from "@/lib/find-package-checkout-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const WORKER_REVISION =
  "package-checkout-recovery-v2";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SESSION_PATTERN =
  /^cs_test_[A-Za-z0-9]+$/;

const INTENT_PATTERN =
  /^pi_[A-Za-z0-9]+$/;

const MINIMUM_RECOVERY_AGE_MS =
  2 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "PACKAGE_RECOVERY_CONFIGURATION_MISSING"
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

function matchesWebsiteMode(
  checkoutMode: string,
  stripeUiMode: unknown
): boolean {
  if (checkoutMode === "embedded") {
    return stripeUiMode === "embedded_page";
  }

  if (checkoutMode === "hosted") {
    return (
      stripeUiMode === "hosted_page" ||
      stripeUiMode === "hosted"
    );
  }

  return false;
}

/* -------------------------------------------------------------------------- */
/* Centrale herstelroute                                                       */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  const startedAt = Date.now();

  let stage = "configuration";

  try {
    const cronSecret = requiredEnv(
      "CRON_SECRET"
    );

    if (!isAuthorized(request, cronSecret)) {
      return json(
        {
          error: "Niet geautoriseerd.",
        },
        401
      );
    }

    /*
     * LIVE-068:
     * Deze herstelprocedure ondersteunt voorlopig
     * uitsluitend de Stripe-testomgeving.
     */

    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      return json(
        {
          success: false,

          revision: WORKER_REVISION,

          code:
            "PACKAGE_RECOVERY_TEST_MODE_REQUIRED",

          error:
            "Productieherstel is nog niet geactiveerd.",
        },
        503
      );
    }

    const stripe = new Stripe(stripeKey, {
      timeout: 10_000,
      maxNetworkRetries: 0,
    });

    const supabaseAdmin = createClient(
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

    /* ---------------------------------------------------------------------- */
    /* 1. Invoer controleren                                                   */
    /* ---------------------------------------------------------------------- */

    stage = "input_validation";

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return json(
        {
          success: false,

          code: "PACKAGE_RECOVERY_INVALID_JSON",

          error: "Ongeldige JSON.",
        },
        400
      );
    }

    if (
      !isObject(body) ||
      !isUuid(body.attemptId)
    ) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_ATTEMPT_ID_INVALID",

          error:
            "Een geldig betaalpoging-ID is verplicht.",
        },
        400
      );
    }

    const attemptId =
      body.attemptId.toLowerCase();

    /* ---------------------------------------------------------------------- */
    /* 2. Bestaande betaalpoging ophalen                                       */
    /* ---------------------------------------------------------------------- */

    stage = "attempt_lookup";

    const {
      data: attempt,
      error: attemptError,
    } = await supabaseAdmin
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
        funds_flow,
        stripe_livemode,
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        stripe_idempotency_key,
        first_stripe_request_at,
        checkout_parameters,
        reservation_expires_at,
        paid_at,
        closed_at
      `)
      .eq("id", attemptId)
      .maybeSingle();

    if (attemptError) {
      throw new Error(
        "PACKAGE_RECOVERY_ATTEMPT_LOOKUP_FAILED"
      );
    }

    if (!attempt) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_ATTEMPT_NOT_FOUND",

          error:
            "Betaalpoging niet gevonden.",
        },
        404
      );
    }

    /* ---------------------------------------------------------------------- */
    /* 3. GT-011: native betalingen afzonderlijk verwerken                     */
    /* ---------------------------------------------------------------------- */

    if (attempt.checkout_mode === "paymentsheet") {
      /*
       * Native betalingen hebben geen Checkout Session.
       *
       * Zij worden verwerkt via de afzonderlijke native
       * PaymentIntent-helper in de gezamenlijke
       * automatische pakketopruiming.
       *
       * Geen Stripe Checkout-zoekactie uitvoeren.
       * Geen betaalgegevens wijzigen.
       */

      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        skipped: true,

        reason: "NATIVE_PAYMENT_HANDLED_SEPARATELY",
      });
    }

    /*
     * Uitsluitend de twee websitebetaalkanalen
     * ondersteunen.
     */

    if (
      attempt.checkout_mode !== "hosted" &&
      attempt.checkout_mode !== "embedded"
    ) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_CHANNEL_INVALID",

          error:
            "Dit betaalkanaal wordt niet ondersteund.",
        },
        409
      );
    }

    /* ---------------------------------------------------------------------- */
    /* 4. Pakketcontext controleren                                            */
    /* ---------------------------------------------------------------------- */

    if (
      attempt.id !== attemptId ||
      !isUuid(attempt.package_id) ||
      !isUuid(attempt.player_id) ||
      !isUuid(attempt.trainer_id) ||
      attempt.booking_id !== null ||
      attempt.stripe_livemode !== false ||
      attempt.funds_flow !==
        "separate_transfers_v1" ||
      attempt.currency !== "eur" ||
      !Number.isSafeInteger(attempt.amount_cents) ||
      attempt.amount_cents <= 0 ||
      attempt.stripe_idempotency_key !==
        `gowtrain-checkout-attempt/${attempt.id}`
    ) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_CONTEXT_INVALID",

          error:
            "De oorspronkelijke pakketbetaling kon niet worden bevestigd.",
        },
        409
      );
    }

    /*
     * Een inmiddels verwerkte betaalpoging
     * nooit terugzetten naar een eerdere status.
     */

    if (
      attempt.status !== "creating" ||
      attempt.stripe_checkout_session_id !== null ||
      attempt.paid_at !== null ||
      attempt.closed_at !== null
    ) {
      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        skipped: true,

        reason:
          "PACKAGE_ALREADY_PROCESSED_OR_CHANGED",
      });
    }

    /* ---------------------------------------------------------------------- */
    /* 5. Oorspronkelijke Stripe-voorbereiding                                 */
    /* ---------------------------------------------------------------------- */

    if (
      !validTime(
        attempt.first_stripe_request_at
      ) ||
      !validTime(
        attempt.reservation_expires_at
      ) ||
      !isObject(attempt.checkout_parameters)
    ) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_PREPARATION_MISSING",

          error:
            "De oorspronkelijke betaalvoorbereiding vereist controle.",
        },
        409
      );
    }

    const firstRequestAt = Date.parse(
      attempt.first_stripe_request_at
    );

    const requestAge =
      Date.now() - firstRequestAt;

    if (requestAge < 0) {
      return json(
        {
          success: false,

          code:
            "PACKAGE_RECOVERY_REQUEST_TIME_INVALID",

          error:
            "Het oorspronkelijke aanvraagmoment is ongeldig.",
        },
        409
      );
    }

    /*
     * Geef een oorspronkelijke aanmaakaanvraag
     * eerst tijd om af te ronden.
     */

    if (
      requestAge < MINIMUM_RECOVERY_AGE_MS
    ) {
      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        skipped: true,

        reason: "PACKAGE_RECOVERY_NOT_DUE",
      });
    }

    /* ---------------------------------------------------------------------- */
    /* 6. Uitsluitend bestaande Stripe-sessie zoeken                           */
    /* ---------------------------------------------------------------------- */

    stage = "stripe_session_search";

    const lookup =
      await findPackageCheckoutSession(
        stripe,
        {
          attemptId: attempt.id,

          firstStripeRequestAt:
            attempt.first_stripe_request_at,
        }
      );

    /*
     * Geen resultaat is geen bewijs dat Stripe
     * nooit een sessie heeft aangemaakt.
     */

    if (lookup.outcome === "not_found") {
      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        finding: "NOT_FOUND",

        reason:
          "Geen overeenkomstige Stripe-sessie gevonden. Reservering blijft beschermd.",
      });
    }

    if (lookup.outcome === "inconclusive") {
      console.warn(
        "Gowtrain pakketcheckout-herstel niet eenduidig.",
        {
          revision: WORKER_REVISION,

          code:
            "PACKAGE_RECOVERY_SEARCH_INCONCLUSIVE",
        }
      );

      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        finding: "INCONCLUSIVE",

        reason:
          "De oorspronkelijke Stripe-sessie kon niet eenduidig worden vastgesteld.",
      });
    }

    /* ---------------------------------------------------------------------- */
    /* 7. Actuele Stripe Checkout Session ophalen                              */
    /* ---------------------------------------------------------------------- */

    stage = "stripe_session_verification";

    if (
      typeof lookup.session.id !== "string" ||
      !SESSION_PATTERN.test(lookup.session.id) ||
      lookup.session.id.length > 255
    ) {
      throw new Error(
        "PACKAGE_RECOVERY_SESSION_ID_INVALID"
      );
    }

    const session =
      await stripe.checkout.sessions.retrieve(
        lookup.session.id
      );

    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? null;

    if (
      paymentIntentId !== null &&
      !INTENT_PATTERN.test(paymentIntentId)
    ) {
      throw new Error(
        "PACKAGE_RECOVERY_INTENT_ID_INVALID"
      );
    }

    /* ---------------------------------------------------------------------- */
    /* 8. Financiële identiteit van de Stripe-sessie                           */
    /* ---------------------------------------------------------------------- */

    const matches =
      session.id === lookup.session.id &&

      session.object === "checkout.session" &&

      session.mode === "payment" &&

      matchesWebsiteMode(
        attempt.checkout_mode,
        session.ui_mode
      ) &&

      session.livemode === false &&

      session.client_reference_id === attempt.id &&

      session.metadata
        ?.gowtrain_checkout_attempt_id ===
          attempt.id &&

      session.metadata?.package_id ===
        attempt.package_id &&

      session.metadata?.player_id ===
        attempt.player_id &&

      session.metadata?.trainer_id ===
        attempt.trainer_id &&

      session.metadata?.booking_type ===
        "package" &&

      session.metadata?.gowtrain_funds_flow ===
        "separate_transfers_v1" &&

      session.amount_total ===
        attempt.amount_cents &&

      session.currency === attempt.currency &&

      Number.isSafeInteger(session.expires_at) &&

      session.expires_at > 0 &&

      (
        attempt.stripe_payment_intent_id === null ||
        attempt.stripe_payment_intent_id ===
          paymentIntentId
      );

    if (!matches) {
      console.warn(
        "Gowtrain pakketcheckout-herstel geblokkeerd.",
        {
          revision: WORKER_REVISION,

          code:
            "PACKAGE_RECOVERY_SESSION_MISMATCH",
        }
      );

      return json(
        {
          success: false,

          recovered: false,

          code:
            "PACKAGE_RECOVERY_SESSION_MISMATCH",

          reason:
            "De gevonden Stripe-sessie wijkt af van de oorspronkelijke betaalpoging.",
        },
        409
      );
    }

    /*
     * Controleer ook de oorspronkelijk opgeslagen
     * sessieparameters.
     */

    const parameters =
      attempt.checkout_parameters;

    if (
      parameters.mode !== "payment" ||
      !matchesWebsiteMode(
        attempt.checkout_mode,
        parameters.ui_mode
      ) ||
      parameters.client_reference_id !==
        attempt.id ||
      parameters.expires_at !==
        session.expires_at ||
      !isObject(parameters.metadata) ||
      parameters.metadata
        .gowtrain_checkout_attempt_id !==
          attempt.id ||
      parameters.metadata.package_id !==
        attempt.package_id ||
      parameters.metadata.player_id !==
        attempt.player_id ||
      parameters.metadata.trainer_id !==
        attempt.trainer_id
    ) {
      return json(
        {
          success: false,

          recovered: false,

          code:
            "PACKAGE_RECOVERY_PARAMETERS_MISMATCH",

          reason:
            "De oorspronkelijke betaalparameters komen niet overeen.",
        },
        409
      );
    }

    /* ---------------------------------------------------------------------- */
    /* 9. Stripe-status beoordelen                                             */
    /* ---------------------------------------------------------------------- */

    if (
      session.status !== "open" &&
      session.status !== "complete" &&
      session.status !== "expired"
    ) {
      return json(
        {
          success: false,

          recovered: false,

          code:
            "PACKAGE_RECOVERY_STATUS_UNKNOWN",

          reason:
            "De Stripe-status kon niet betrouwbaar worden vastgesteld.",
        },
        409
      );
    }

    const needsPaymentReconciliation =
      session.status === "complete" ||
      session.payment_status === "paid";

    /*
     * Een verlopen Stripe-sessie wordt technisch op
     * open geregistreerd voor de bestaande, Stripe-bewuste
     * afsluitprocedure.
     *
     * Dit is geen toestemming om opnieuw te betalen.
     * De Stripe-status en reserveringstermijn blijven
     * afzonderlijk gecontroleerd worden.
     */

    const nextStatus = needsPaymentReconciliation
      ? "payment_processing"
      : "open";

    const now = new Date().toISOString();

    /* ---------------------------------------------------------------------- */
    /* 10. Oorspronkelijke sessie herstellen                                   */
    /* ---------------------------------------------------------------------- */

    stage = "session_attachment";

    /*
     * Alleen de juiste, nog ongewijzigde websitepoging
     * mag worden bijgewerkt.
     *
     * Geen wijziging van reservation_expires_at.
     * Geen verlenging van de commerciële betaaltermijn.
     */

    const {
      data: saved,
      error: saveError,
    } = await supabaseAdmin
      .from("checkout_attempts")
      .update({
        stripe_checkout_session_id:
          session.id,

        stripe_session_expires_at:
          new Date(
            session.expires_at * 1000
          ).toISOString(),

        status: nextStatus,

        next_cleanup_check_at: now,

        last_stripe_check_at: now,

        last_error: null,

        updated_at: now,
      })
      .eq("id", attempt.id)
      .eq("package_id", attempt.package_id)
      .eq("player_id", attempt.player_id)
      .eq("trainer_id", attempt.trainer_id)
      .eq("checkout_mode", attempt.checkout_mode)
      .eq("stripe_livemode", false)
      .eq("status", "creating")
      .eq(
        "stripe_idempotency_key",
        attempt.stripe_idempotency_key
      )
      .eq("amount_cents", attempt.amount_cents)
      .eq("currency", attempt.currency)
      .is("booking_id", null)
      .is("stripe_checkout_session_id", null)
      .is("paid_at", null)
      .is("closed_at", null)
      .select(`
        id,
        package_id,
        checkout_mode,
        status,
        stripe_checkout_session_id
      `)
      .maybeSingle();

    if (saveError) {
      throw new Error(
        "PACKAGE_RECOVERY_ATTACHMENT_FAILED"
      );
    }

    /*
     * Een parallelle webhook of ander herstelproces
     * kan de oorspronkelijke poging al hebben verwerkt.
     */

    if (!saved) {
      const {
        data: current,
        error: currentError,
      } = await supabaseAdmin
        .from("checkout_attempts")
        .select(`
          id,
          package_id,
          checkout_mode,
          status,
          stripe_checkout_session_id
        `)
        .eq("id", attempt.id)
        .eq("package_id", attempt.package_id)
        .maybeSingle();

      if (
        currentError ||
        !current ||
        current.checkout_mode !==
          attempt.checkout_mode ||
        current.stripe_checkout_session_id !==
          session.id
      ) {
        throw new Error(
          "PACKAGE_RECOVERY_ATTACHMENT_UNCERTAIN"
        );
      }

      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: false,

        skipped: true,

        reason:
          "PACKAGE_RECOVERY_ALREADY_PROCESSED",
      });
    }

    if (
      saved.id !== attempt.id ||
      saved.package_id !== attempt.package_id ||
      saved.checkout_mode !==
        attempt.checkout_mode ||
      saved.stripe_checkout_session_id !==
        session.id ||
      saved.status !== nextStatus
    ) {
      throw new Error(
        "PACKAGE_RECOVERY_STORED_RESULT_INVALID"
      );
    }

    /* ---------------------------------------------------------------------- */
    /* 11. Eventuele succesvolle betaling bevestigen                           */
    /* ---------------------------------------------------------------------- */

    if (session.payment_status === "paid") {
      stage = "payment_confirmation";

      const purchaseId =
        await confirmPaidPackageSessionById(
          session.id,
          attempt.id
        );

      if (!isUuid(purchaseId)) {
        throw new Error(
          "PACKAGE_RECOVERY_PURCHASE_NOT_CONFIRMED"
        );
      }

      console.info(
        "Gowtrain websitepakketbetaling succesvol hersteld.",
        {
          revision: WORKER_REVISION,

          outcome: "payment_confirmed",

          checkoutMode:
            attempt.checkout_mode,

          durationMs:
            Date.now() - startedAt,
        }
      );

      return json({
        success: true,

        revision: WORKER_REVISION,

        recovered: true,

        purchaseConfirmed: true,

        databaseStatus: "paid",

        needsPaymentReconciliation: false,
      });
    }

    /*
     * Een nog lopende of verlopen Stripe-sessie
     * blijft bereikbaar voor de automatische
     * pakketverwerkingsroute.
     */

    console.info(
      "Gowtrain websitepakketsessie hersteld.",
      {
        revision: WORKER_REVISION,

        outcome: "session_recovered",

        checkoutMode:
          attempt.checkout_mode,

        stripeStatus:
          session.status,

        databaseStatus:
          nextStatus,

        durationMs:
          Date.now() - startedAt,
      }
    );

    return json({
      success: true,

      revision: WORKER_REVISION,

      recovered: true,

      purchaseConfirmed: false,

      databaseStatus: nextStatus,

      stripeCheckoutStatus: session.status,

      stripePaymentStatus:
        session.payment_status,

      needsPaymentReconciliation,
    });
  } catch (error: unknown) {
    /*
     * Geen Stripe-objecten, klantgegevens,
     * PaymentIntent-referenties of geheime
     * configuratiegegevens loggen.
     */

    const diagnosticCode =
      error instanceof Error &&
      /^PACKAGE_RECOVERY_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "PACKAGE_RECOVERY_UNEXPECTED_ERROR";

    console.error(
      "Gowtrain pakketcheckout-herstel niet bevestigd.",
      {
        revision: WORKER_REVISION,

        stage,

        code: diagnosticCode,

        durationMs:
          Date.now() - startedAt,
      }
    );

    return json(
      {
        success: false,

        revision: WORKER_REVISION,

        code:
          "PACKAGE_RECOVERY_NOT_CONFIRMED",

        error:
          "Het herstel kon niet worden afgerond. De reservering wordt niet op basis van deze fout vrijgegeven.",
      },
      503
    );
  }
}