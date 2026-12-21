import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

import {
  getSingleLessonPaymentContext,
} from "@/lib/single-lesson-payment-guard";

import {
  createOrResumeSingleEmbeddedCheckout,
  SingleLessonEmbeddedCheckoutError,
} from "@/lib/single-lesson-embedded-checkout";

import {
  createOrResumePackageCheckout,
  PackageCheckoutError,
} from "@/lib/stripe-package-checkout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_BODY_BYTES = 4096;

type CheckoutRequest = {
  bookingId: string | null;
  packageId: string | null;
};

class InvalidCheckoutRequestError extends Error {
  constructor() {
    super("INVALID_CHECKOUT_REQUEST");
    this.name = "InvalidCheckoutRequestError";
  }
}

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error("CHECKOUT_CONFIGURATION_MISSING");
  }

  return value;
}

const supabaseAdmin = createClient(
  getRequiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
  getRequiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  }
);

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      Vary: "Authorization, Origin",
    },
  });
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

function normalizeOptionalId(
  value: unknown
): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value !== "string") {
    throw new InvalidCheckoutRequestError();
  }

  const normalized = value.trim().toLowerCase();

  if (!normalized) {
    return null;
  }

  if (!isUuid(normalized)) {
    throw new InvalidCheckoutRequestError();
  }

  return normalized;
}

/* -------------------------------------------------------------------------- */
/* Requestbody controleren                                                     */
/* -------------------------------------------------------------------------- */

async function readCheckoutRequest(
  request: Request
): Promise<CheckoutRequest> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();

  if (
    contentType !== "application/json" ||
    !request.body
  ) {
    throw new InvalidCheckoutRequestError();
  }

  const reader = request.body.getReader();

  const decoder = new TextDecoder(
    "utf-8",
    { fatal: true }
  );

  let bytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      bytes += value.byteLength;

      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new InvalidCheckoutRequestError();
      }

      text += decoder.decode(value, { stream: true });
    }

    text += decoder.decode();
  } catch {
    throw new InvalidCheckoutRequestError();
  } finally {
    reader.releaseLock();
  }

  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    throw new InvalidCheckoutRequestError();
  }

  if (!isObject(body)) {
    throw new InvalidCheckoutRequestError();
  }

  const permittedFields = new Set([
    "bookingId",
    "packageId",
  ]);

  if (
    Object.keys(body).some(
      (key) => !permittedFields.has(key)
    )
  ) {
    throw new InvalidCheckoutRequestError();
  }

  const bookingId = normalizeOptionalId(
    body.bookingId
  );

  const packageId = normalizeOptionalId(
    body.packageId
  );

  /*
   * Exact één betaaldoel per aanvraag.
   */

  if (
    (bookingId === null && packageId === null) ||
    (bookingId !== null && packageId !== null)
  ) {
    throw new InvalidCheckoutRequestError();
  }

  return {
    bookingId,
    packageId,
  };
}

/* -------------------------------------------------------------------------- */
/* Bestaande pakketbetalingen                                                  */
/* -------------------------------------------------------------------------- */

async function handlePackageCheckout(
  packageId: string,
  playerId: string,
  playerEmail: string
): Promise<NextResponse> {
  /*
   * De bestaande pakkethelper blijft verantwoordelijk
   * voor reservering, prijs, hervatting en sessiekoppeling.
   *
   * LIVE-029 en GT-011 worden afzonderlijk geïmplementeerd.
   */

  const checkout = await createOrResumePackageCheckout({
    packageId,
    playerId,
    playerEmail,
    mode: "embedded",
  });

  if (
    typeof checkout.clientSecret !== "string" ||
    !checkout.clientSecret.trim()
  ) {
    throw new Error(
      "PACKAGE_EMBEDDED_CLIENT_SECRET_MISSING"
    );
  }

  return jsonResponse({
    state: "ready",
    isPackage: true,
    clientSecret: checkout.clientSecret,
  });
}

/* -------------------------------------------------------------------------- */
/* Losse en terugkerende trainingen                                            */
/* -------------------------------------------------------------------------- */

async function handleSingleLessonCheckout(
  bookingId: string,
  playerId: string,
  playerEmail: string
): Promise<NextResponse> {
  /*
   * Eerst eigenaarschap bevestigen.
   *
   * Een bookingId uit de aanvraag verleent op zichzelf
   * geen toegang tot een reservering.
   */

  const { data: booking, error: bookingError } =
    await supabaseAdmin
      .from("bookings")
      .select(`
        id,
        player_id,
        status,
        paid_at,
        package_purchase_id,
        slot_id,
        availability_slots (
          id,
          package_id
        )
      `)
      .eq("id", bookingId)
      .eq("player_id", playerId)
      .maybeSingle();

  if (bookingError) {
    throw new Error(
      "SINGLE_CHECKOUT_BOOKING_LOOKUP_FAILED"
    );
  }

  if (
    !booking ||
    booking.id !== bookingId ||
    booking.player_id !== playerId
  ) {
    return jsonResponse(
      {
        code: "SINGLE_CHECKOUT_BOOKING_NOT_FOUND",
        error:
          "Deze reservering kon niet worden gevonden.",
      },
      404
    );
  }

  /*
   * Pakkettrainingen mogen nooit als afzonderlijke
   * losse training worden afgerekend.
   */

  const slot: unknown = booking.availability_slots;

  if (
    booking.package_purchase_id !== null ||
    !isObject(slot) ||
    !isUuid(booking.slot_id) ||
    slot.id !== booking.slot_id ||
    slot.package_id !== null
  ) {
    return jsonResponse(
      {
        code: "SINGLE_CHECKOUT_SLOT_INVALID",
        error:
          "Dit trainingsmoment kan niet afzonderlijk worden afgerekend. Controleer je boekingen.",
      },
      409
    );
  }

  /*
   * Betaalroute centraal identificeren.
   */

  const context = await getSingleLessonPaymentContext(
    supabaseAdmin,
    bookingId
  );

  /*
   * Oude reserveringen zonder nieuwe betaalregistratie.
   *
   * Geen nieuwe Stripe-sessie starten.
   * De oorspronkelijke betaalstatus moet via de daarvoor
   * bestemde herstelprocedure worden gecontroleerd.
   */

  if (!context.registered) {
    if (
      booking.paid_at &&
      (
        booking.status === "confirmed" ||
        booking.status === "completed"
      )
    ) {
      return jsonResponse({
        state: "confirmed",
        isPackage: false,
        bookingId,
        message:
          "Deze training is al betaald en bevestigd.",
      });
    }

    if (
      booking.status !== "payment_pending" ||
      booking.paid_at !== null
    ) {
      return jsonResponse({
        state: "changed",
        isPackage: false,
        bookingId,
        message:
          "De status van deze boeking is gewijzigd. Bekijk Mijn boekingen voor de actuele situatie.",
      });
    }

    return jsonResponse(
      {
        state: "needs_review",
        isPackage: false,
        bookingId,
        code: "LEGACY_CHECKOUT_REQUIRES_REVIEW",
        message:
          "Deze eerdere reservering moet eerst worden gecontroleerd. Start geen nieuwe betaling.",
        error:
          "Deze eerdere reservering moet eerst worden gecontroleerd. Start geen nieuwe betaling.",
      },
      409
    );
  }

  /*
   * Betaalkanalen niet onderling verwisselen.
   */

  if (context.channel === "paymentsheet") {
    return jsonResponse(
      {
        code: "NATIVE_PAYMENT_REQUIRED",
        state: "changed",
        isPackage: false,
        bookingId,
        error:
          "Deze reservering is via de Gowtrain-app gemaakt. Open de app om je betaling te controleren of te hervatten.",
      },
      409
    );
  }

  if (context.channel === "hosted") {
    return jsonResponse(
      {
        code: "HOSTED_PAYMENT_REQUIRED",
        state: "changed",
        isPackage: false,
        bookingId,
        error:
          "Deze reservering gebruikt een andere betaalpagina. Controleer je boekingen voordat je verdergaat.",
      },
      409
    );
  }

  if (context.channel !== "embedded") {
    return jsonResponse(
      {
        code: "PAYMENT_FLOW_MISMATCH",
        state: "needs_review",
        isPackage: false,
        bookingId,
        error:
          "De betaalroute kon niet worden vastgesteld. Start geen nieuwe betaling.",
      },
      409
    );
  }

  /*
   * De gezamenlijke backendhelper verzorgt:
   *
   * - controle speler en reservering;
   * - controle prijs en deelnemers;
   * - Stripe-betaalvoorbereiding;
   * - gecontroleerde sessieaanmaak;
   * - definitieve sessiekoppeling;
   * - hervatten van bestaande betalingen;
   * - beoordeling van de actuele betaalstatus.
   */

  const checkout =
    await createOrResumeSingleEmbeddedCheckout({
      bookingId,
      playerId,
      playerEmail,
    });

  if (checkout.bookingId !== bookingId) {
    throw new Error(
      "SINGLE_CHECKOUT_RESULT_CONTEXT_MISMATCH"
    );
  }

  /*
   * Alleen een gecontroleerde, actuele en betaalbare
   * sessie krijgt een client secret terug.
   */

  switch (checkout.state) {
    case "ready": {
      return jsonResponse({
        state: "ready",
        isPackage: false,
        bookingId: checkout.bookingId,
        clientSecret: checkout.clientSecret,
        amountCents: checkout.amountCents,
        currency: checkout.currency,
        reservationExpiresAt:
          checkout.reservationExpiresAt,
      });
    }

    case "confirmed": {
      return jsonResponse({
        state: "confirmed",
        isPackage: false,
        bookingId: checkout.bookingId,
        message: checkout.message,
      });
    }

    case "pending": {
      return jsonResponse(
        {
          state: "pending",
          isPackage: false,
          bookingId: checkout.bookingId,
          message: checkout.message,
        },
        202
      );
    }

    case "expired": {
      return jsonResponse(
        {
          state: "expired",
          isPackage: false,
          bookingId: checkout.bookingId,
          code: "RESERVATION_EXPIRED",
          message: checkout.message,
          error: checkout.message,
        },
        409
      );
    }

    case "needs_review": {
      return jsonResponse(
        {
          state: "needs_review",
          isPackage: false,
          bookingId: checkout.bookingId,
          code: "PAYMENT_REQUIRES_REVIEW",
          message: checkout.message,
          error: checkout.message,
        },
        409
      );
    }

    case "changed": {
      return jsonResponse(
        {
          state: "changed",
          isPackage: false,
          bookingId: checkout.bookingId,
          code: "BOOKING_STATUS_CHANGED",
          message: checkout.message,
          error: checkout.message,
        },
        409
      );
    }

    default: {
      throw new Error(
        "SINGLE_CHECKOUT_UNKNOWN_RESULT"
      );
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Centrale API-route                                                          */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: Request
): Promise<NextResponse> {
  let stage = "request";

  try {
    /*
     * 1. Supabase-sessie controleren.
     */

    const accessToken = request.headers
      .get("authorization")
      ?.match(/^Bearer\s+(\S+)$/i)?.[1];

    if (!accessToken) {
      return jsonResponse(
        {
          code: "CHECKOUT_AUTH_REQUIRED",
          error:
            "Log in om je betaling te openen.",
        },
        401
      );
    }

    stage = "authentication";

    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(accessToken);

    if (authError || !user) {
      return jsonResponse(
        {
          code: "CHECKOUT_SESSION_EXPIRED",
          error:
            "Je sessie is verlopen. Log opnieuw in.",
        },
        401
      );
    }

    const playerEmail = user.email?.trim();

    if (!playerEmail || !user.email_confirmed_at) {
      return jsonResponse(
        {
          code: "EMAIL_CONFIRMATION_REQUIRED",
          error:
            "Bevestig eerst je e-mailadres.",
        },
        403
      );
    }

    /*
     * 2. Invoer valideren.
     */

    stage = "input_validation";

    const { bookingId, packageId } =
      await readCheckoutRequest(request);

    /*
     * 3. Speleraccount controleren.
     */

    stage = "player_profile";

    const { data: profile, error: profileError } =
      await supabaseAdmin
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle();

    if (profileError) {
      throw new Error(
        "CHECKOUT_PROFILE_LOOKUP_FAILED"
      );
    }

    if (profile?.role !== "player") {
      return jsonResponse(
        {
          code: "PLAYER_ACCOUNT_REQUIRED",
          error:
            "Log in met een speleraccount om een training te betalen.",
        },
        403
      );
    }

    /*
     * 4. Lespakket.
     */

    if (packageId) {
      stage = "package_checkout";

      return await handlePackageCheckout(
        packageId,
        user.id,
        playerEmail
      );
    }

    /*
     * 5. Losse of terugkerende training.
     */

    if (bookingId) {
      stage = "single_lesson_checkout";

      return await handleSingleLessonCheckout(
        bookingId,
        user.id,
        playerEmail
      );
    }

    throw new InvalidCheckoutRequestError();
  } catch (error: unknown) {
    /*
     * Ongeldige aanvraag.
     */

    if (error instanceof InvalidCheckoutRequestError) {
      return jsonResponse(
        {
          code: "INVALID_CHECKOUT_REQUEST",
          error:
            "Geef één geldige boeking of één geldig lespakket op.",
        },
        400
      );
    }

    /*
     * Gecontroleerde foutmeldingen losse trainingen.
     */

    if (
      error instanceof SingleLessonEmbeddedCheckoutError
    ) {
      const state =
        error.code === "RESERVATION_EXPIRED"
          ? "expired"
          : error.code === "PAYMENT_BUSY"
            ? "pending"
            : "needs_review";

      return jsonResponse(
        {
          code: error.code,
          state,
          isPackage: false,
          message: error.message,
          error: error.message,
        },
        error.status
      );
    }

    /*
     * Bestaande gecontroleerde pakketmeldingen.
     */

    if (error instanceof PackageCheckoutError) {
      return jsonResponse(
        {
          code: "PACKAGE_CHECKOUT_ERROR",
          isPackage: true,
          message: error.message,
          error: error.message,
        },
        error.status
      );
    }

    /*
     * Geen Stripe-objecten, klantgegevens, tokens,
     * client secrets of ruwe databasefouten loggen.
     */

    console.error(
      "Gowtrain Embedded Checkout niet bevestigd.",
      {
        stage,
        code: "EMBEDDED_CHECKOUT_NOT_CONFIRMED",
      }
    );

    return jsonResponse(
      {
        code: "EMBEDDED_CHECKOUT_NOT_CONFIRMED",
        state: "needs_review",
        error:
          "De betaalpagina kon niet betrouwbaar worden geopend. Controleer je boekingen en start geen nieuwe betaling als je mogelijk al hebt betaald.",
      },
      503
    );
  }
}