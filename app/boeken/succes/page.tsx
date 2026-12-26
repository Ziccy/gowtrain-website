"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import {
  Suspense,
  useEffect,
  useState,
} from "react";

import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

import { supabase } from "@/lib/supabase-browser";

import {
  getWhatsAppShareUrl,
  getGoogleCalendarUrl,
  downloadIcsFile,
} from "@/lib/calendar-share";

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const MAX_ATTEMPTS = 10;

const RETRY_INTERVAL_MS = 3000;

const REQUEST_TIMEOUT_MS = 15_000;

const SESSION_PATTERN =
  /^cs_(test|live)_[A-Za-z0-9]+$/;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type BookingStatus =
  | "payment_pending"
  | "confirmed"
  | "cancelled"
  | "refund_pending"
  | "refunded"
  | "completed";

type Booking = {
  id: string;
  status: BookingStatus;
  participant_count: number;
  total_price_cents: number;
  currency: string;
  paid_at: string | null;

  trainers: {
    id: string;
    name: string;
  } | null;

  availability_slots: {
    starts_at: string;
    ends_at: string;
    sport: string;

    venues: {
      name: string;
      city: string;
      address_line: string;
      postal_code: string | null;
    } | null;
  } | null;
};

type ConfirmationState =
  | "loading"
  | "pending"
  | "confirmed"
  | "changed"
  | "needs_review"
  | "expired"
  | "account_changed"
  | "login_required"
  | "invalid"
  | "error";

type ConfirmationResult =
  | {
      state: "confirmed";
      booking: Booking;
      isPackage: boolean;
    }
  | {
      state: Exclude<ConfirmationState, "confirmed">;
      booking: null;
      isPackage: boolean;
    };

type ConfirmationScreenProps = {
  checkoutSessionId: string | null;
  onRetry: () => void;
};

type StatusPresentation = {
  title: string;
  message: string;
  allowRetry: boolean;
  showContact: boolean;
};

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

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

function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function validCheckoutSessionId(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    SESSION_PATTERN.test(value)
  );
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  })
    .format(new Date(value))
    .toUpperCase();
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatEuro(
  cents: number,
  currency = "eur"
): string {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

function getAmsterdamDate(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function formatTrainingTime(
  startsAt: string,
  endsAt: string
): string {
  const nextDay =
    getAmsterdamDate(startsAt) !==
    getAmsterdamDate(endsAt);

  return (
    `${formatTime(startsAt)} – ${formatTime(endsAt)}` +
    (nextDay ? " (+1 dag)" : "")
  );
}

function getDurationMinutes(
  startsAt: string,
  endsAt: string
): number {
  return Math.round(
    (Date.parse(endsAt) - Date.parse(startsAt)) /
      60_000
  );
}

/* -------------------------------------------------------------------------- */
/* Bevestigde boekingsgegevens controleren                                     */
/* -------------------------------------------------------------------------- */

function isConfirmedBooking(
  value: unknown
): value is Booking {
  if (!isObject(value)) {
    return false;
  }

  if (
    !isUuid(value.id) ||
    !validDate(value.paid_at) ||
    (
      value.status !== "confirmed" &&
      value.status !== "completed"
    ) ||
    typeof value.participant_count !== "number" ||
    !Number.isInteger(value.participant_count) ||
    value.participant_count < 1 ||
    value.participant_count > 4 ||
    typeof value.total_price_cents !== "number" ||
    !Number.isSafeInteger(value.total_price_cents) ||
    value.total_price_cents <= 0 ||
    value.currency !== "eur"
  ) {
    return false;
  }

  const trainer = value.trainers;

  if (trainer !== null) {
    if (
      !isObject(trainer) ||
      !isUuid(trainer.id) ||
      typeof trainer.name !== "string"
    ) {
      return false;
    }
  }

  const slot = value.availability_slots;

  if (!isObject(slot)) {
    return false;
  }

  if (
    !validDate(slot.starts_at) ||
    !validDate(slot.ends_at) ||
    Date.parse(slot.ends_at) <=
      Date.parse(slot.starts_at) ||
    typeof slot.sport !== "string" ||
    !["padel", "tennis"].includes(slot.sport)
  ) {
    return false;
  }

  const venue = slot.venues;

  if (venue !== null) {
    if (
      !isObject(venue) ||
      typeof venue.name !== "string" ||
      typeof venue.city !== "string" ||
      typeof venue.address_line !== "string" ||
      (
        venue.postal_code !== null &&
        typeof venue.postal_code !== "string"
      )
    ) {
      return false;
    }
  }

  return true;
}

/* -------------------------------------------------------------------------- */
/* Statusmeldingen                                                             */
/* -------------------------------------------------------------------------- */

function getStatusPresentation(
  state: ConfirmationState
): StatusPresentation {
  switch (state) {
    case "pending":
      return {
        title: "NOG GEEN BEVESTIGING.",
        message:
          "Je betaling of boekingsbevestiging wordt mogelijk nog verwerkt. Heb je al betaald? Betaal dan niet opnieuw. Controleer over enkele ogenblikken Mijn boekingen.",
        allowRetry: true,
        showContact: true,
      };

    case "changed":
      return {
        title: "BOEKINGSSTATUS GEWIJZIGD.",
        message:
          "De status van je boeking is inmiddels gewijzigd. Bekijk Mijn boekingen voor de actuele situatie.",
        allowRetry: true,
        showContact: false,
      };

    case "needs_review":
      return {
        title: "BETALING CONTROLEREN.",
        message:
          "Je betaling of boeking vereist aanvullende controle. Start geen nieuwe betaling. Bekijk Mijn boekingen of neem contact op met GowTrain.",
        allowRetry: true,
        showContact: true,
      };

    case "expired":
      return {
        title: "BETAALTERMIJN VERSTREKEN.",
        message:
          "De reserveringstermijn is verstreken. Een eventueel gestarte betaling wordt afzonderlijk gecontroleerd. Bekijk eerst Mijn boekingen voordat je opnieuw reserveert.",
        allowRetry: true,
        showContact: true,
      };

    case "account_changed":
      return {
        title: "ACCOUNT GEWIJZIGD.",
        message:
          "Je bent uitgelogd of gebruikt inmiddels een ander account. Log in met het speleraccount waarmee je de reservering hebt gemaakt.",
        allowRetry: false,
        showContact: false,
      };

    case "login_required":
      return {
        title: "LOG OPNIEUW IN.",
        message:
          "Log in met het speleraccount waarmee je hebt geboekt om de actuele boekingsstatus te bekijken.",
        allowRetry: false,
        showContact: false,
      };

    case "invalid":
      return {
        title: "ONGELDIGE VERWIJZING.",
        message:
          "De verwijzing naar de betaalpagina ontbreekt of is ongeldig. Bekijk Mijn boekingen voor de actuele status.",
        allowRetry: false,
        showContact: true,
      };

    case "error":
      return {
        title: "CONTROLEER JE BOEKING.",
        message:
          "De bevestiging kon tijdelijk niet worden opgehaald. Controleer je internetverbinding. Heb je al betaald? Start dan geen nieuwe betaling.",
        allowRetry: true,
        showContact: true,
      };

    default:
      return {
        title: "BETALING CONTROLEREN...",
        message:
          "We controleren de actuele status van je boeking.",
        allowRetry: false,
        showContact: false,
      };
  }
}

/* -------------------------------------------------------------------------- */
/* Laadscherm                                                                  */
/* -------------------------------------------------------------------------- */

function BookingSuccesFallback() {
  return (
    <main
      role="status"
      className="flex min-h-screen flex-col items-center justify-center bg-[#14171A] px-5 text-white"
    >
      <div className="flex flex-col items-center text-center">
        <div className="flex items-center gap-2">
          <span className="font-display text-5xl text-[#D6FF3F] sm:text-6xl">
            GOWTRAIN
          </span>

          <span
            aria-hidden="true"
            className="h-0 w-0 animate-pulse border-b-[14px] border-l-[12px] border-t-[14px] border-b-transparent border-l-[#D6FF3F] border-t-transparent"
          />
        </div>

        <p className="mt-4 font-display text-sm tracking-widest text-[#FF4B3E]">
          BETALING CONTROLEREN...
        </p>

        <div
          aria-hidden="true"
          className="mt-7 h-9 w-9 animate-spin rounded-full border-4 border-white/20 border-t-[#D6FF3F]"
        />

        <p className="mt-5 max-w-md text-sm leading-relaxed text-[#B9BEC2]">
          We controleren je betaling en boekingsbevestiging.
        </p>

        <p className="mt-2 text-xs text-[#B9BEC2]">
          Dit kan enkele ogenblikken duren.
        </p>
      </div>
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Bevestiging controleren                                                     */
/* -------------------------------------------------------------------------- */

function ConfirmationScreen({
  checkoutSessionId,
  onRetry,
}: ConfirmationScreenProps) {
  /*
   * De initiële status wordt bij componentinitialisatie
   * bepaald, niet via synchrone setState-aanroepen
   * binnen useEffect.
   */

  const [result, setResult] =
    useState<ConfirmationResult>(() => ({
      state: validCheckoutSessionId(checkoutSessionId)
        ? "loading"
        : "invalid",
      booking: null,
      isPackage: false,
    }));

  useEffect(() => {
    if (!validCheckoutSessionId(checkoutSessionId)) {
      return;
    }

    const sessionId = checkoutSessionId;

    let active = true;
    let attempts = 0;

    let expectedPlayerId: string | null = null;

    let retryTimer:
      | ReturnType<typeof setTimeout>
      | undefined;

    let requestTimeout:
      | ReturnType<typeof setTimeout>
      | undefined;

    let activeController: AbortController | null =
      null;

    function finish(
      state: Exclude<
        ConfirmationState,
        "confirmed" | "loading"
      >,
      isPackage = false
    ): void {
      if (!active) return;

      setResult({
        state,
        booking: null,
        isPackage,
      });
    }

    function scheduleNextCheck(
      finalState: "pending" | "error",
      isPackage = false
    ): void {
      if (!active) return;

      if (attempts >= MAX_ATTEMPTS) {
        finish(finalState, isPackage);
        return;
      }

      retryTimer = setTimeout(() => {
        void checkConfirmation();
      }, RETRY_INTERVAL_MS);
    }

    async function checkConfirmation(): Promise<void> {
      if (!active) return;

      attempts += 1;

      const controller = new AbortController();

      activeController = controller;

      try {
        /*
         * 1. Actuele sessie controleren.
         */

        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (!active) return;

        if (
          sessionError ||
          !session?.access_token ||
          !session.user
        ) {
          finish("login_required");
          return;
        }

        if (expectedPlayerId === null) {
          expectedPlayerId = session.user.id;
        }

        if (session.user.id !== expectedPlayerId) {
          finish("account_changed");
          return;
        }

        /*
         * 2. Bevestiging uitsluitend via backend ophalen.
         *
         * Deze GET-aanvraag maakt geen nieuwe betaling
         * of reservering aan.
         */

        requestTimeout = setTimeout(() => {
          controller.abort();
        }, REQUEST_TIMEOUT_MS);

        const response = await fetch(
          "/api/stripe/checkout/confirmation" +
            `?session_id=${encodeURIComponent(sessionId)}`,
          {
            method: "GET",

            headers: {
              Authorization:
                `Bearer ${session.access_token}`,
            },

            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
          }
        );

        if (!active) return;

        /*
         * 3. HTTP-status afzonderlijk beoordelen.
         */

        if (response.status === 401) {
          finish("login_required");
          return;
        }

        if (
          response.status === 400 ||
          response.status === 403 ||
          response.status === 404
        ) {
          finish("invalid");
          return;
        }

        if (response.status === 429) {
          finish("pending");
          return;
        }

        if (!response.ok) {
          if (response.status >= 500) {
            scheduleNextCheck("error");
            return;
          }

          finish("error");
          return;
        }

        const body: unknown = await response.json();

        if (!active) return;

        if (!isObject(body)) {
          finish("needs_review");
          return;
        }

        /*
         * 4. Voorkom weergave van een boeking
         * na een accountwisseling.
         */

        const {
          data: { session: currentSession },
          error: currentSessionError,
        } = await supabase.auth.getSession();

        if (!active) return;

        if (
          currentSessionError ||
          !currentSession?.user ||
          currentSession.user.id !== expectedPlayerId
        ) {
          finish("account_changed");
          return;
        }

        const packageBooking =
          body.isPackage === true;

        /*
         * 5. Alleen een bevestigde backendstatus met
         * geldige betaal- en boekingsgegevens accepteren.
         */

        if (body.state === "confirmed") {
          if (
            typeof body.isPackage !== "boolean" ||
            !isConfirmedBooking(body.booking)
          ) {
            finish("needs_review", packageBooking);
            return;
          }

          setResult({
            state: "confirmed",
            booking: body.booking,
            isPackage: packageBooking,
          });

          return;
        }

        /*
         * 6. Andere bekende boekingsstatussen.
         */

        if (body.state === "changed") {
          finish("changed", packageBooking);
          return;
        }

        if (body.state === "needs_review") {
          finish("needs_review", packageBooking);
          return;
        }

        if (body.state === "expired") {
          finish("expired", packageBooking);
          return;
        }

        if (body.state === "pending") {
          scheduleNextCheck(
            "pending",
            packageBooking
          );

          return;
        }

        /*
         * Een onbekende uitkomst nooit als
         * succesvolle betaling presenteren.
         */

        finish("needs_review", packageBooking);
      } catch {
        if (!active) return;

        scheduleNextCheck("error");
      } finally {
        if (requestTimeout !== undefined) {
          clearTimeout(requestTimeout);
          requestTimeout = undefined;
        }

        if (activeController === controller) {
          activeController = null;
        }
      }
    }

    /*
     * Accountwijzigingen tijdens én na de controle
     * direct verwerken.
     */

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (!active) return;

        if (
          event === "SIGNED_OUT" ||
          (
            expectedPlayerId !== null &&
            session?.user.id !== expectedPlayerId
          )
        ) {
          active = false;

          activeController?.abort();

          if (retryTimer !== undefined) {
            clearTimeout(retryTimer);
          }

          if (requestTimeout !== undefined) {
            clearTimeout(requestTimeout);
          }

          setResult({
            state: "account_changed",
            booking: null,
            isPackage: false,
          });
        }
      }
    );

    /*
     * De eerste controle starten.
     * Alle statuswijzigingen vinden plaats na asynchrone
     * gegevensverwerking of in een externe callback.
     */

    void checkConfirmation();

    return () => {
      active = false;

      activeController?.abort();

      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
      }

      if (requestTimeout !== undefined) {
        clearTimeout(requestTimeout);
      }

      subscription.unsubscribe();
    };
  }, [checkoutSessionId]);

  /* ------------------------------------------------------------------------ */
  /* Laden                                                                     */
  /* ------------------------------------------------------------------------ */

  if (result.state === "loading") {
    return <BookingSuccesFallback />;
  }

  /* ------------------------------------------------------------------------ */
  /* Gegevens voor presentatie                                                 */
  /* ------------------------------------------------------------------------ */

  const booking = result.booking;
  const isPackage = result.isPackage;

  const slot = booking?.availability_slots;

  const trainerName =
    booking?.trainers?.name || "de trainer";

  const venueName = slot?.venues
    ? `${slot.venues.city} — ${slot.venues.name}`
    : "de club";

  const venueAddress = slot?.venues
    ? [
        slot.venues.address_line,
        [
          slot.venues.postal_code,
          slot.venues.city,
        ]
          .filter(Boolean)
          .join(" "),
      ]
        .filter(Boolean)
        .join(", ")
    : "";

  const dateLabel = slot
    ? formatDate(slot.starts_at)
    : "";

  const timeLabel = slot
    ? formatTrainingTime(
        slot.starts_at,
        slot.ends_at
      )
    : "";

  const calendarTitle = slot
    ? `GowTrain ${slot.sport.toUpperCase()}training bij ${trainerName}`
    : "";

  const calendarDescription =
    `GowTrain training bij ${trainerName}. ` +
    `Locatie: ${venueName}. ` +
    "Inclusief baanhuur.";

  const presentation = getStatusPresentation(
    result.state
  );

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <section className="relative flex flex-1 items-center justify-center overflow-hidden px-5 py-10 sm:py-16">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 select-none font-display text-[17rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[26rem] lg:text-[34rem]"
        >
          GOW
        </div>

        <div className="relative w-full max-w-7xl">
          <div className="mx-auto max-w-3xl">
            {result.state === "confirmed" &&
            booking &&
            slot ? (
              <div className="border-2 border-[#D6FF3F] bg-[#D6FF3F] p-5 text-[#14171A] shadow-[10px_10px_0_0_#FF4B3E] sm:p-8">
                {/* Succesmelding */}

                <div role="status">
                  <p className="font-display text-lg">
                    {isPackage
                      ? "LESPAKKET GEBOEKT!"
                      : "BETAALD. BEVESTIGD."}
                  </p>

                  <h1 className="mt-3 font-display text-5xl leading-[0.9] sm:text-6xl">
                    JE STAAT
                    <br />
                    OP DE BAAN.
                  </h1>

                  <p className="mt-5 max-w-2xl text-base font-semibold leading-relaxed">
                    {isPackage
                      ? `Je lespakket bij ${trainerName} is succesvol afgerekend. Alle trainingen staan in Mijn boekingen.`
                      : `Je training bij ${trainerName} is definitief geboekt. Tijd om te Gow!en.`}
                  </p>
                </div>

                {/* Trainingsgegevens */}

                <div className="mt-6 border-y-2 border-[#14171A]/20 py-5">
                  <p className="font-display text-xs text-[#14171A]/70">
                    {isPackage
                      ? "EERSTE LES VAN JOUW TRAJECT"
                      : "JOUW TRAINING"}
                  </p>

                  <p className="mt-2 font-display text-xl">
                    {dateLabel}
                  </p>

                  <p className="mt-1 font-display text-3xl sm:text-4xl">
                    {timeLabel}
                  </p>

                  <p className="mt-2 text-sm font-semibold">
                    {getDurationMinutes(
                      slot.starts_at,
                      slot.ends_at
                    )}{" "}
                    minuten
                  </p>

                  <div className="mt-5 grid gap-5 sm:grid-cols-2">
                    <div>
                      <p className="font-display text-xs text-[#14171A]/70">
                        TRAINER
                      </p>

                      <p className="mt-1 font-display text-xl">
                        {trainerName}
                      </p>
                    </div>

                    <div>
                      <p className="font-display text-xs text-[#14171A]/70">
                        SPORT
                      </p>

                      <p className="mt-1 font-display text-xl">
                        {slot.sport.toUpperCase()}
                      </p>
                    </div>

                    <div>
                      <p className="font-display text-xs text-[#14171A]/70">
                        AANTAL SPELERS
                      </p>

                      <p className="mt-1 font-display text-xl">
                        {booking.participant_count}{" "}
                        {booking.participant_count === 1
                          ? "SPELER"
                          : "SPELERS"}
                      </p>
                    </div>

                    <div>
                      <p className="font-display text-xs text-[#14171A]/70">
                        LOCATIE
                      </p>

                      <p className="mt-1 font-display text-xl">
                        {slot.venues
                          ? venueName
                          : "Locatie volgt"}
                      </p>

                      {venueAddress && (
                        <p className="mt-1 text-sm font-semibold">
                          {venueAddress}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Betalingsgegevens */}

                <div className="mt-5 border-b-2 border-[#14171A]/20 pb-5">
                  <p className="font-display text-xs text-[#14171A]/70">
                    BETALING
                  </p>

                  {isPackage ? (
                    <div>
                      <p className="mt-1 font-display text-2xl">
                        LESPAKKET BETAALD
                      </p>

                      <p className="mt-2 text-sm font-semibold">
                        De betaling voor het volledige lespakket
                        is bevestigd.
                      </p>

                      <p className="mt-1 text-sm">
                        Bekijk alle afzonderlijke trainingen via
                        Mijn boekingen.
                      </p>
                    </div>
                  ) : (
                    <div>
                      <p className="mt-1 font-display text-4xl">
                        {formatEuro(
                          booking.total_price_cents,
                          booking.currency
                        )}
                      </p>

                      <p className="mt-1 text-sm font-semibold">
                        Totaalbedrag voor de volledige groep,
                        inclusief baanhuur.
                      </p>

                      {booking.participant_count > 1 && (
                        <p className="mt-2 text-sm">
                          Circa{" "}
                          {formatEuro(
                            booking.total_price_cents /
                              booking.participant_count,
                            booking.currency
                          )}{" "}
                          per speler.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* WhatsApp en agenda */}

                <div className="mt-6 space-y-3">
                  <p className="font-display text-xs text-[#14171A] opacity-80">
                    {isPackage
                      ? "DEEL OF BEWAAR JE EERSTE LES:"
                      : "DEEL OF BEWAAR JE LES:"}
                  </p>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <a
                      href={getWhatsAppShareUrl(
                        trainerName,
                        slot.sport,
                        dateLabel,
                        timeLabel,
                        venueName
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-2 bg-[#14171A] px-4 py-3.5 font-display text-sm !text-white transition hover:bg-white hover:!text-[#14171A]"
                    >
                      DEEL VIA WHATSAPP
                    </a>

                    <a
                      href={getGoogleCalendarUrl(
                        calendarTitle,
                        slot.starts_at,
                        slot.ends_at,
                        venueName,
                        calendarDescription
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-2 border-2 border-[#14171A] bg-transparent px-4 py-3.5 font-display text-sm !text-[#14171A] transition hover:bg-[#14171A] hover:!text-white"
                    >
                      ZET IN GOOGLE CALENDAR
                    </a>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      downloadIcsFile(
                        calendarTitle,
                        slot.starts_at,
                        slot.ends_at,
                        venueName,
                        calendarDescription
                      )
                    }
                    className="w-full py-2 text-center font-display text-xs text-[#14171A] underline underline-offset-4 transition hover:text-[#FF4B3E]"
                  >
                    Download .ics voor Apple Calendar / Outlook
                  </button>

                  {isPackage && (
                    <p className="text-center text-xs leading-relaxed">
                      De agendakoppeling hierboven betreft de
                      eerste training van je lespakket.
                    </p>
                  )}
                </div>

                {/* Navigatie */}

                <div className="mt-8 flex flex-col gap-3 border-t-2 border-[#14171A]/20 pt-5 sm:flex-row">
                  <Link
                    href={
                      isPackage
                        ? "/mijn-boekingen?tab=packages"
                        : "/mijn-boekingen"
                    }
                    className="inline-flex items-center justify-center bg-[#14171A] px-6 py-4 font-display text-lg !text-white transition hover:bg-white hover:!text-[#14171A]"
                  >
                    {isPackage
                      ? "BEKIJK AL JE LESDATUMS →"
                      : "MIJN BOEKINGEN →"}
                  </Link>

                  <Link
                    href="/trainers"
                    className="inline-flex items-center justify-center border-2 border-[#14171A] bg-transparent px-5 py-4 font-display text-base !text-[#14171A] transition hover:bg-[#14171A] hover:!text-white"
                  >
                    MEER TRAINERS
                  </Link>
                </div>
              </div>
            ) : (
              <div className="border-2 border-white bg-white p-3 text-[#14171A] shadow-[10px_10px_0_0_#FF4B3E]">
                <div className="bg-[#14171A] p-6 text-white sm:p-8">
                  <div
                    role={
                      result.state === "pending"
                        ? "status"
                        : "alert"
                    }
                  >
                    <p className="font-display text-lg text-[#FF4B3E]">
                      BOEKINGSSTATUS
                    </p>

                    <h1 className="mt-3 font-display text-4xl leading-[0.95] sm:text-5xl">
                      {presentation.title}
                    </h1>

                    <p className="mt-5 max-w-xl text-base leading-relaxed text-[#D7D9DA]">
                      {presentation.message}
                    </p>
                  </div>

                  {(
                    result.state === "pending" ||
                    result.state === "needs_review" ||
                    result.state === "expired" ||
                    result.state === "error"
                  ) && (
                    <div className="mt-6 border-l-4 border-[#D6FF3F] bg-white/5 p-4">
                      <p className="font-display text-sm text-[#D6FF3F]">
                        AL BETAALD?
                      </p>

                      <p className="mt-2 text-sm leading-relaxed text-[#D7D9DA]">
                        Start geen tweede betaling. Een bevestiging
                        vanuit je bank kan enige tijd nodig hebben.
                      </p>
                    </div>
                  )}

                  <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                    <Link
                      href="/mijn-boekingen"
                      className="inline-flex items-center justify-center bg-[#D6FF3F] px-6 py-4 font-display text-lg !text-[#14171A] transition hover:bg-white"
                    >
                      NAAR MIJN BOEKINGEN →
                    </Link>

                    {presentation.allowRetry && (
                      <button
                        type="button"
                        onClick={onRetry}
                        className="inline-flex items-center justify-center border-2 border-white px-5 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        OPNIEUW CONTROLEREN
                      </button>
                    )}

                    {(
                      result.state === "login_required" ||
                      result.state === "account_changed"
                    ) && (
                      <Link
                        href="/speler-login"
                        className="inline-flex items-center justify-center border-2 border-white px-5 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        OPNIEUW INLOGGEN
                      </Link>
                    )}

                    {presentation.showContact && (
                      <Link
                        href="/support"
                        className="inline-flex items-center justify-center border-2 border-white px-5 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        CONTACT OPNEMEN
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <SiteFooter />
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Route en opnieuw controleren                                                */
/* -------------------------------------------------------------------------- */

function BookingSuccesContent() {
  const searchParams = useSearchParams();

  const [retryCount, setRetryCount] = useState(0);

  const sessionIds =
    searchParams.getAll("session_id");

  const checkoutSessionId =
    sessionIds.length === 1
      ? sessionIds[0].trim()
      : null;

  /*
   * Een nieuwe sessie of handmatige hercontrole
   * krijgt een nieuwe componentinstantie.
   *
   * Hierdoor worden alle lokale gegevens automatisch
   * opnieuw geïnitialiseerd zonder synchrone
   * setState-aanroepen binnen useEffect.
   */

  return (
    <ConfirmationScreen
      key={`${checkoutSessionId ?? "invalid"}:${retryCount}`}
      checkoutSessionId={checkoutSessionId}
      onRetry={() =>
        setRetryCount((current) => current + 1)
      }
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Pagina                                                                      */
/* -------------------------------------------------------------------------- */

export default function BookingSuccesPage() {
  return (
    <Suspense fallback={<BookingSuccesFallback />}>
      <BookingSuccesContent />
    </Suspense>
  );
}