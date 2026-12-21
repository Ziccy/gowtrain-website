import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SingleLessonPaymentChannel =
  | "paymentsheet"
  | "embedded"
  | "hosted";

export type SingleLessonPaymentContext =
  | {
      registered: false;
      bookingId: string;
      attemptId: null;
      channel: null;
    }
  | {
      registered: true;
      bookingId: string;
      attemptId: string;
      channel: SingleLessonPaymentChannel;
    };

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function isPaymentChannel(
  value: unknown
): value is SingleLessonPaymentChannel {
  return (
    value === "paymentsheet" ||
    value === "embedded" ||
    value === "hosted"
  );
}

/**
 * Centrale identificatie van de betaalroute voor losse lessen.
 *
 * LIVE-001 / LIVE-002 / LIVE-007 / LIVE-017 / LIVE-081
 *
 * Een ontbrekende registratie is niet hetzelfde als een
 * mislukte databasecontrole.
 *
 * Deze helper bepaalt uitsluitend de geregistreerde betaalroute.
 * Hij geeft geen toestemming om een betaling te starten,
 * een boeking te bevestigen of een tijdslot vrij te geven.
 *
 * De aanroepende backend blijft verantwoordelijk voor
 * autorisatie, eigenaarscontrole en financiële validatie.
 */
export async function getSingleLessonPaymentContext(
  admin: SupabaseClient,
  bookingId: string
): Promise<SingleLessonPaymentContext> {
  if (!isUuid(bookingId)) {
    throw new Error("SINGLE_PAYMENT_BOOKING_ID_INVALID");
  }

  const normalizedBookingId = bookingId.toLowerCase();

  const { data, error } = await admin
    .from("single_lesson_payment_attempts")
    .select(`
      id,
      booking_id,
      channel
    `)
    .eq("booking_id", normalizedBookingId)
    .maybeSingle();

  if (error) {
    throw new Error(
      "SINGLE_PAYMENT_GUARD_NOT_CONFIRMED"
    );
  }

  /*
   * Alleen een succesvol uitgevoerde databasecontrole
   * zonder resultaat geldt als ontbrekende registratie.
   */
  if (data === null) {
    return {
      registered: false,
      bookingId: normalizedBookingId,
      attemptId: null,
      channel: null,
    };
  }

  /*
   * Een onbekende of inconsistente betaalregistratie
   * mag nooit terugvallen op de oude betaalroute.
   */
  if (
    !isUuid(data.id) ||
    !isUuid(data.booking_id) ||
    data.booking_id !== normalizedBookingId ||
    !isPaymentChannel(data.channel)
  ) {
    throw new Error(
      "SINGLE_PAYMENT_GUARD_CONTEXT_INVALID"
    );
  }

  return {
    registered: true,
    bookingId: normalizedBookingId,
    attemptId: data.id,
    channel: data.channel,
  };
}

/**
 * Bestaande controle voor routes die nog uitsluitend
 * de oorspronkelijke Checkout-verwerking ondersteunen.
 *
 * Tijdens de migratie blijft iedere geregistreerde
 * betaalpoging via deze oude ingang geblokkeerd.
 */
export async function hasSingleLessonPaymentAttempt(
  admin: SupabaseClient,
  bookingId: string
): Promise<boolean> {
  const context = await getSingleLessonPaymentContext(
    admin,
    bookingId
  );

  return context.registered;
}