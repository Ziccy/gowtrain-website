import { NextRequest, NextResponse } from "next/server";

import { createClient } from "@supabase/supabase-js";

import {
  createOrResumeNativePackagePayment,
  NativePackagePaymentError,
} from "@/lib/native-package-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_BODY_BYTES = 4096;

const PURCHASE_DEADLINE_MS =
  2 * 60 * 60 * 1000;

const FREE_CANCELLATION_MS =
  48 * 60 * 60 * 1000;

const ROUTE_REVISION =
  "native-package-payment-v1";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type PackagePaymentRequest = {
  packageId: string;

  participantCount: number;

  expectedAmountCents: number;

  expectedFirstLessonAt: string;

  cancellationAcknowledged: boolean;
};

class InvalidRequestError extends Error {
  constructor() {
    super("INVALID_PACKAGE_PAYMENT_REQUEST");

    this.name = "InvalidRequestError";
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
      "NATIVE_PACKAGE_CONFIGURATION_MISSING"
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
    value.length <= 64 &&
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

/* -------------------------------------------------------------------------- */
/* Requestbody controleren                                                     */
/* -------------------------------------------------------------------------- */

async function readPackagePaymentRequest(
  request: NextRequest
): Promise<PackagePaymentRequest> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();

  if (
    contentType !== "application/json" ||
    !request.body
  ) {
    throw new InvalidRequestError();
  }

  const reader = request.body.getReader();

  const decoder = new TextDecoder(
    "utf-8",
    { fatal: true }
  );

  let totalBytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalBytes += value.byteLength;

      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();

        throw new InvalidRequestError();
      }

      text += decoder.decode(value, {
        stream: true,
      });
    }

    text += decoder.decode();
  } catch {
    throw new InvalidRequestError();
  } finally {
    reader.releaseLock();
  }

  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    throw new InvalidRequestError();
  }

  if (!isObject(body)) {
    throw new InvalidRequestError();
  }

  /*
   * De mobiele app mag uitsluitend deze vijf
   * gegevens aanleveren.
   *
   * Geen eigen speler-ID, trainer-ID, commissie,
   * Stripe-omgeving of PaymentIntent-parameters.
   */

  const permittedFields = new Set([
    "packageId",
    "participantCount",
    "expectedAmountCents",
    "expectedFirstLessonAt",
    "cancellationAcknowledged",
  ]);

  if (
    Object.keys(body).length !==
      permittedFields.size ||
    Object.keys(body).some(
      (key) => !permittedFields.has(key)
    )
  ) {
    throw new InvalidRequestError();
  }

  if (
    !isUuid(body.packageId) ||
    !isPositiveInteger(body.participantCount) ||
    body.participantCount > 4 ||
    !isPositiveInteger(body.expectedAmountCents) ||
    !validTime(body.expectedFirstLessonAt) ||
    typeof body.cancellationAcknowledged !==
      "boolean"
  ) {
    throw new InvalidRequestError();
  }

  return {
    packageId: body.packageId.toLowerCase(),

    participantCount: body.participantCount,

    expectedAmountCents:
      body.expectedAmountCents,

    expectedFirstLessonAt:
      body.expectedFirstLessonAt,

    cancellationAcknowledged:
      body.cancellationAcknowledged,
  };
}

/* -------------------------------------------------------------------------- */
/* Centrale native pakketbetaalroute                                           */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  /*
   * GT-011
   *
   * Standaard uitgeschakeld totdat de volledige
   * betalingsketen is geïmplementeerd.
   */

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

  /*
   * Websitebetalingen gebruiken Stripe Checkout.
   * Deze route is uitsluitend bedoeld voor native gebruik.
   *
   * De daadwerkelijke toegangscontrole vindt plaats
   * via de geverifieerde Supabase-gebruiker.
   */

  if (request.headers.has("origin")) {
    return json(
      {
        code: "NATIVE_PACKAGE_ROUTE_ONLY",

        error:
          "Gebruik voor websitebetalingen de pakketcheckout.",
      },
      403
    );
  }

  if (request.nextUrl.search) {
    return json(
      {
        code: "INVALID_PACKAGE_PAYMENT_REQUEST",

        error:
          "Deze betaalroute accepteert geen queryparameters.",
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

        error:
          "Log in met je speleraccount.",
      },
      401
    );
  }

  let stage = "configuration";

  try {
    /*
     * 1. Stripe-testomgeving controleren.
     *
     * LIVE-068:
     * Productieondersteuning volgt in werkblok 3.
     */

    const stripeKey = requiredEnv(
      "STRIPE_SECRET_KEY"
    );

    if (
      !stripeKey.startsWith("sk_test_") &&
      !stripeKey.startsWith("rk_test_")
    ) {
      throw new Error(
        "NATIVE_PACKAGE_TEST_MODE_REQUIRED"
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

    /*
     * 2. Invoer valideren.
     */

    stage = "input_validation";

    const body =
      await readPackagePaymentRequest(request);

    /*
     * 3. Actuele gebruiker controleren.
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

    const playerEmail = user.email?.trim();

    if (
      !playerEmail ||
      !user.email_confirmed_at
    ) {
      return json(
        {
          code: "PACKAGE_EMAIL_CONFIRMATION_REQUIRED",

          error:
            "Bevestig eerst je e-mailadres.",
        },
        403
      );
    }

    /*
     * 4. Uitsluitend speleraccounts.
     */

    stage = "player_profile";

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
        "NATIVE_PACKAGE_PROFILE_LOOKUP_FAILED"
      );
    }

    if (!profile || profile.role !== "player") {
      return json(
        {
          code: "PACKAGE_PLAYER_REQUIRED",

          error:
            "Je hebt een speleraccount nodig om een lespakket te kopen.",
        },
        403
      );
    }

    /*
     * 5. Actuele pakketgegevens ophalen vóór reservering.
     *
     * Hiermee voorkomen we waar mogelijk een reservering
     * wanneer de getoonde prijs, capaciteit of eerste
     * trainingsdatum inmiddels is gewijzigd.
     *
     * De transactionele databasefunctie blijft leidend.
     */

    stage = "package_preflight";

    const {
      data: currentPackage,
      error: packageError,
    } = await admin
      .from("trainer_packages")
      .select(`
        id,
        trainer_id,
        is_active,
        starts_at,
        price_cents,
        currency,
        max_participants,
        lesson_count,
        duration_minutes
      `)
      .eq("id", body.packageId)
      .maybeSingle();

    if (packageError) {
      throw new Error(
        "NATIVE_PACKAGE_LOOKUP_FAILED"
      );
    }

    if (
      !currentPackage ||
      currentPackage.id !== body.packageId
    ) {
      return json(
        {
          code: "PACKAGE_NOT_AVAILABLE",

          error:
            "Dit lespakket is niet beschikbaar.",
        },
        404
      );
    }

    /*
     * 6. Een bestaande aankoop van dezelfde speler
     * herkennen voordat opnieuw wordt gereserveerd.
     */

    stage = "existing_purchase";

    const {
      data: purchase,
      error: purchaseError,
    } = await admin
      .from("package_purchases")
      .select(`
        id,
        package_id,
        player_id,
        lesson_count,
        participant_count,
        paid_at,
        payment_channel,
        checkout_attempt_id,
        stripe_livemode
      `)
      .eq("package_id", body.packageId)
      .eq("player_id", user.id)
      .maybeSingle();

    if (purchaseError) {
      throw new Error(
        "NATIVE_PACKAGE_PURCHASE_LOOKUP_FAILED"
      );
    }

    if (purchase) {
      /*
       * Een eerdere aankoop is geen toestemming
       * om opnieuw te betalen.
       *
       * Ook na een latere annulering blijft de
       * oorspronkelijke aankoopregistratie bestaan.
       */

      if (
        !isUuid(purchase.id) ||
        purchase.package_id !== body.packageId ||
        purchase.player_id !== user.id ||
        !validTime(purchase.paid_at) ||
        purchase.stripe_livemode !== false
      ) {
        return json(
          {
            code: "PACKAGE_PAYMENT_REVIEW_REQUIRED",

            state: "needs_review",

            packageId: body.packageId,

            message:
              "De bestaande pakketaankoop moet worden gecontroleerd. Betaal niet opnieuw.",
          },
          202
        );
      }

      return json({
        state: "already_purchased",

        packageId: body.packageId,

        purchaseId: purchase.id,

        participantCount:
          purchase.participant_count,

        lessonCount:
          purchase.lesson_count,

        message:
          "Dit lespakket is al eerder gekocht. Bekijk Mijn boekingen voor de actuele status.",
      });
    }

    /*
     * 7. Geldigheid pakketgegevens.
     */

    if (
      currentPackage.is_active !== true ||
      !isUuid(currentPackage.trainer_id) ||
      !validTime(currentPackage.starts_at) ||
      currentPackage.currency !== "eur" ||
      !isPositiveInteger(currentPackage.price_cents) ||
      !isPositiveInteger(
        currentPackage.max_participants
      ) ||
      currentPackage.max_participants > 4 ||
      ![5, 8, 10, 12].includes(
        currentPackage.lesson_count
      ) ||
      ![60, 90, 120].includes(
        currentPackage.duration_minutes
      )
    ) {
      return json(
        {
          code: "PACKAGE_NOT_AVAILABLE",

          error:
            "Dit lespakket is niet meer beschikbaar voor aankoop.",
        },
        409
      );
    }

    /*
     * 8. Werkelijk gekozen deelnemersaantal.
     */

    if (
      body.participantCount >
      currentPackage.max_participants
    ) {
      return json(
        {
          code: "PACKAGE_PARTICIPANTS_INVALID",

          error:
            "Het gekozen aantal spelers overschrijdt de capaciteit van dit lespakket.",
        },
        409
      );
    }

    /*
     * 9. Oorspronkelijk getoonde prijs vergelijken.
     *
     * De prijs wordt nooit vanuit de app bepaald.
     */

    if (
      currentPackage.price_cents !==
      body.expectedAmountCents
    ) {
      return json(
        {
          code: "PACKAGE_PRICE_CHANGED",

          error:
            "De pakketprijs is gewijzigd. Controleer het actuele bedrag voordat je verdergaat.",
        },
        409
      );
    }

    /*
     * 10. Oorspronkelijke eerste trainingsdatum.
     */

    const firstLessonAt = Date.parse(
      currentPackage.starts_at
    );

    if (
      firstLessonAt !==
      Date.parse(body.expectedFirstLessonAt)
    ) {
      return json(
        {
          code: "PACKAGE_FIRST_LESSON_CHANGED",

          error:
            "De eerste trainingsdatum is gewijzigd. Controleer de pakketplanning opnieuw.",
        },
        409
      );
    }

    const checkedAt = Date.now();

    /*
     * 11. Aankoopdeadline van twee uur.
     */

    if (
      firstLessonAt <=
      checkedAt + PURCHASE_DEADLINE_MS
    ) {
      return json(
        {
          code: "PACKAGE_PURCHASE_DEADLINE_EXPIRED",

          error:
            "De aankoopdeadline van dit lespakket is verstreken.",
        },
        409
      );
    }

    /*
     * 12. Kosteloze annulering tot 48 uur vóór
     * de oorspronkelijke eerste training.
     */

    const freeCancellationDeadline =
      firstLessonAt - FREE_CANCELLATION_MS;

    if (
      freeCancellationDeadline <= checkedAt &&
      !body.cancellationAcknowledged
    ) {
      return json(
        {
          code:
            "PACKAGE_CANCELLATION_ACKNOWLEDGEMENT_REQUIRED",

          error:
            "Bevestig eerst dat kosteloos annuleren van dit lespakket niet meer mogelijk is.",

          freeCancellationDeadline:
            new Date(
              freeCancellationDeadline
            ).toISOString(),
        },
        409
      );
    }

    /*
     * 13. Centrale reservering en PaymentIntent.
     */

    stage = "payment_preparation";

    const result =
      await createOrResumeNativePackagePayment({
        packageId: body.packageId,

        playerId: user.id,

        playerEmail,

        participantCount:
          body.participantCount,

        expectedAmountCents:
          body.expectedAmountCents,

        expectedFirstLessonAt:
          body.expectedFirstLessonAt,

        cancellationAcknowledged:
          body.cancellationAcknowledged,
      });

    stage = "payment_result";

    if (
      result.packageId !== body.packageId ||
      !isUuid(result.attemptId)
    ) {
      throw new Error(
        "NATIVE_PACKAGE_RESULT_CONTEXT_INVALID"
      );
    }

    /*
     * 14. Resultaat per betaalstatus.
     */

    switch (result.state) {
      case "ready": {
        if (
          result.amountCents !==
            body.expectedAmountCents ||
          result.currency !== "eur" ||
          result.participantCount !==
            body.participantCount ||
          result.lessonCount !==
            currentPackage.lesson_count ||
          !validTime(result.reservationExpiresAt) ||
          !validTime(result.originalFirstLessonAt) ||
          !validTime(result.freeCancellationDeadline) ||
          Date.parse(result.originalFirstLessonAt) !==
            firstLessonAt ||
          Date.parse(
            result.freeCancellationDeadline
          ) !== freeCancellationDeadline ||
          typeof result.paymentIntentClientSecret !==
            "string" ||
          !/^pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/.test(
            result.paymentIntentClientSecret
          )
        ) {
          throw new Error(
            "NATIVE_PACKAGE_READY_RESULT_INVALID"
          );
        }

        /*
         * Laatste tijdscontrole vóór afgifte
         * van het client secret.
         */

        const responseTime = Date.now();

        if (
          Date.parse(result.reservationExpiresAt) <=
            responseTime ||
          firstLessonAt <=
            responseTime + PURCHASE_DEADLINE_MS
        ) {
          return json(
            {
              code: "PACKAGE_RESERVATION_EXPIRED",

              state: "expired",

              packageId: result.packageId,

              attemptId: result.attemptId,

              error:
                "De betaaltermijn is inmiddels verstreken. Controleer je boekingen.",
            },
            409
          );
        }

        if (
          freeCancellationDeadline <= responseTime &&
          !body.cancellationAcknowledged
        ) {
          return json(
            {
              code:
                "PACKAGE_CANCELLATION_ACKNOWLEDGEMENT_REQUIRED",

              packageId: result.packageId,

              attemptId: result.attemptId,

              error:
                "De kosteloze annuleringstermijn is inmiddels verstreken. Bevestig dit voordat je verdergaat.",
            },
            409
          );
        }

        /*
         * Client secret uitsluitend teruggeven aan
         * de geverifieerde koper.
         */

        return json({
          state: "ready",

          packageId: result.packageId,

          attemptId: result.attemptId,

          paymentIntentClientSecret:
            result.paymentIntentClientSecret,

          amountCents: result.amountCents,

          currency: result.currency,

          participantCount:
            result.participantCount,

          lessonCount:
            result.lessonCount,

          reservationExpiresAt:
            result.reservationExpiresAt,

          originalFirstLessonAt:
            result.originalFirstLessonAt,

          freeCancellationDeadline:
            result.freeCancellationDeadline,

          freeCancellationExpired:
            freeCancellationDeadline <= responseTime,
        });
      }

      case "confirmed": {
        if (
          !isUuid(result.purchaseId) ||
          result.participantCount !==
            body.participantCount ||
          result.lessonCount !==
            currentPackage.lesson_count
        ) {
          throw new Error(
            "NATIVE_PACKAGE_CONFIRMATION_INVALID"
          );
        }

        return json({
          state: "confirmed",

          packageId: result.packageId,

          attemptId: result.attemptId,

          purchaseId: result.purchaseId,

          participantCount:
            result.participantCount,

          lessonCount:
            result.lessonCount,

          message:
            "Je pakketbetaling is verwerkt en de trainingen zijn geregistreerd.",
        });
      }

      case "pending": {
        return json(
          {
            state: "pending",

            packageId: result.packageId,

            attemptId: result.attemptId,

            paymentRecorded:
              result.paymentRecorded,

            message: result.message,
          },
          202
        );
      }

      case "needs_review": {
        return json(
          {
            state: "needs_review",

            packageId: result.packageId,

            attemptId: result.attemptId,

            paymentRecorded:
              result.paymentRecorded,

            message: result.message,
          },
          202
        );
      }

      case "expired": {
        return json(
          {
            state: "expired",

            code: "PACKAGE_RESERVATION_EXPIRED",

            packageId: result.packageId,

            attemptId: result.attemptId,

            message: result.message,

            error: result.message,
          },
          409
        );
      }

      case "closed": {
        return json(
          {
            state: "closed",

            code: "PACKAGE_PAYMENT_CLOSED",

            packageId: result.packageId,

            attemptId: result.attemptId,

            message: result.message,

            error: result.message,
          },
          409
        );
      }

      default: {
        throw new Error(
          "NATIVE_PACKAGE_UNKNOWN_RESULT"
        );
      }
    }
  } catch (error: unknown) {
    /*
     * Ongeldige invoer.
     */

    if (error instanceof InvalidRequestError) {
      return json(
        {
          code: "INVALID_PACKAGE_PAYMENT_REQUEST",

          error:
            "De gegevens van de pakketbetaling zijn ongeldig.",
        },
        400
      );
    }

    /*
     * Gecontroleerde foutcodes uit de betalingshelper.
     */

    if (error instanceof NativePackagePaymentError) {
      if (
        error.code === "PACKAGE_PAYMENT_PROCESSING" ||
        error.code === "PACKAGE_PAYMENT_BUSY"
      ) {
        return json(
          {
            state: "pending",

            code: error.code,

            message: error.message,
          },
          202
        );
      }

      return json(
        {
          code: error.code,

          error: error.message,
        },
        error.status
      );
    }

    /*
     * Alleen interne technische foutcodes registreren.
     *
     * Geen persoonsgegevens, Stripe-objecten,
     * client secrets of autorisatiegegevens loggen.
     */

    const diagnosticCode =
      error instanceof Error &&
      /^NATIVE_PACKAGE_[A-Z0-9_]{1,100}$/.test(
        error.message
      )
        ? error.message
        : "NATIVE_PACKAGE_UNEXPECTED_ERROR";

    console.error(
      "Gowtrain native pakketbetaling niet bevestigd.",
      {
        revision: ROUTE_REVISION,
        stage,
        code: diagnosticCode,
      }
    );

    return json(
      {
        code: "PACKAGE_PAYMENT_OPEN_NOT_CONFIRMED",

        error:
          "Het openen van de pakketbetaling kon niet worden bevestigd. Controleer je boekingen en start geen tweede betaling wanneer je mogelijk al hebt betaald.",
      },
      503
    );
  }
}