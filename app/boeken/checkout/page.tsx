"use client";

import Link from "next/link";

import {
  useRouter,
  useSearchParams,
} from "next/navigation";

import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { loadStripe } from "@stripe/stripe-js";

import {
  EmbeddedCheckoutProvider,
  EmbeddedCheckout,
} from "@stripe/react-stripe-js";

import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

import { supabase } from "@/lib/supabase-browser";

/* -------------------------------------------------------------------------- */
/* Configuratie                                                                */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REQUEST_TIMEOUT_MS = 75_000;

const publishableKey =
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();

const stripePromise = publishableKey
  ? loadStripe(publishableKey)
  : null;

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type CheckoutState =
  | "loading"
  | "ready"
  | "pending"
  | "confirmed"
  | "expired"
  | "needs_review"
  | "changed"
  | "error"
  | "invalid"
  | "account_changed";

type CheckoutDetails = {
  clientSecret: string;
  amountCents: number | null;
  currency: string | null;
  reservationExpiresAt: string | null;
  isPackage: boolean;
};

type StatusPresentation = {
  title: string;
  description: string;
  positive: boolean;
};

type CheckoutScreenProps = {
  bookingId: string | null;
  packageId: string | null;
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

function validTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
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

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatRemainingTime(
  expiresAt: string,
  now: number
): string {
  const totalSeconds = Math.max(
    0,
    Math.ceil(
      (Date.parse(expiresAt) - now) / 1000
    )
  );

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return (
    `${String(minutes).padStart(2, "0")}:` +
    String(seconds).padStart(2, "0")
  );
}

function getCheckoutPath(
  bookingId: string | null,
  packageId: string | null
): string {
  if (bookingId && isUuid(bookingId)) {
    return (
      "/boeken/checkout?bookingId=" +
      encodeURIComponent(bookingId)
    );
  }

  if (packageId && isUuid(packageId)) {
    return (
      "/boeken/checkout?packageId=" +
      encodeURIComponent(packageId)
    );
  }

  return "/mijn-boekingen";
}

function getStatusPresentation(
  state: CheckoutState,
  isPackage: boolean
): StatusPresentation {
  switch (state) {
    case "confirmed":
      return {
        title: "BETALING BEVESTIGD!",
        description: isPackage
          ? "Je betaling is verwerkt. Bekijk je lespakket via Mijn boekingen."
          : "Je betaling is verwerkt en je training is bevestigd.",
        positive: true,
      };

    case "pending":
      return {
        title: "BETALING IN BEHANDELING",
        description:
          "Je betaling of betaalverificatie wordt nog verwerkt. Start geen nieuwe betaling. Controleer de actuele status via Mijn boekingen.",
        positive: true,
      };

    case "expired":
      return {
        title: "BETAALTERMIJN VERSTREKEN",
        description:
          "De betaaltermijn is verstreken. Een eventueel gestarte betaling wordt nog gecontroleerd. Bekijk eerst Mijn boekingen voordat je opnieuw reserveert.",
        positive: false,
      };

    case "needs_review":
      return {
        title: "BETALING CONTROLEREN",
        description:
          "De betaalstatus kon niet definitief worden vastgesteld. Start geen nieuwe betaling. Controleer Mijn boekingen of neem contact op met GowTrain.",
        positive: false,
      };

    case "changed":
      return {
        title: "BOEKINGSSTATUS GEWIJZIGD",
        description:
          "De status van je reservering is gewijzigd. Bekijk Mijn boekingen voor de actuele situatie.",
        positive: false,
      };

    case "account_changed":
      return {
        title: "ACCOUNT GEWIJZIGD",
        description:
          "Je bent uitgelogd of gebruikt inmiddels een ander account. Open je boekingen opnieuw met het oorspronkelijke speleraccount.",
        positive: false,
      };

    case "invalid":
      return {
        title: "BETAALPAGINA NIET BESCHIKBAAR",
        description:
          "De verwijzing naar deze betaling is ongeldig. Open de juiste reservering via Mijn boekingen.",
        positive: false,
      };

    case "error":
      return {
        title: "BETALING NIET BEVESTIGD",
        description:
          "De betaalpagina kon niet betrouwbaar worden geopend. Controleer je boekingen voordat je opnieuw probeert te betalen.",
        positive: false,
      };

    default:
      return {
        title: "BETAALPAGINA OPENEN...",
        description:
          "We controleren je reservering en bereiden het betaalscherm voor.",
        positive: true,
      };
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe-betaalscherm                                                         */
/* -------------------------------------------------------------------------- */

function StripeCheckoutPanel({
  clientSecret,
}: {
  clientSecret: string;
}) {
  const router = useRouter();

  const options = useMemo(
    () => ({
      clientSecret,

      /*
       * Een afgerond betaalscherm is niet zelfstandig
       * het bewijs van een definitieve boekingsbevestiging.
       *
       * Bij een Stripe-redirect wordt de bestaande
       * succesroute gebruikt. Zonder redirect gaat de
       * speler naar de actuele boekingen.
       */

      onComplete: () => {
        router.replace("/mijn-boekingen");
      },
    }),
    [clientSecret, router]
  );

  if (!stripePromise) {
    return null;
  }

  return (
    <EmbeddedCheckoutProvider
      stripe={stripePromise}
      options={options}
    >
      <EmbeddedCheckout className="gowtrain-stripe-embedded" />
    </EmbeddedCheckoutProvider>
  );
}

/* -------------------------------------------------------------------------- */
/* Betaalpagina                                                                */
/* -------------------------------------------------------------------------- */

function CheckoutScreen({
  bookingId,
  packageId,
}: CheckoutScreenProps) {
  const router = useRouter();

  const isPackage = packageId !== null;

  const [state, setState] =
    useState<CheckoutState>("loading");

  const [details, setDetails] =
    useState<CheckoutDetails | null>(null);

  const [now, setNow] = useState(() => Date.now());

  const [stripeLoadFailed, setStripeLoadFailed] =
    useState(false);

  const currentPlayerIdRef =
    useRef<string | null>(null);

  const requestGenerationRef = useRef(0);

  /* ------------------------------------------------------------------------ */
  /* Checkout initialiseren                                                    */
  /* ------------------------------------------------------------------------ */

  useEffect(() => {
    let active = true;

    const generation = ++requestGenerationRef.current;

    const controller = new AbortController();

    let timeout: ReturnType<typeof setTimeout> | null =
      null;

    const isCurrent = (): boolean =>
      active &&
      generation === requestGenerationRef.current;

    function updateState(nextState: CheckoutState): void {
      if (!isCurrent()) return;

      if (nextState !== "ready") {
        setDetails(null);
      }

      setState(nextState);
    }

    function redirectToLogin(): void {
      if (!isCurrent()) return;

      const redirectTo = getCheckoutPath(
        bookingId,
        packageId
      );

      router.replace(
        `/speler-login?redirectTo=${encodeURIComponent(
          redirectTo
        )}`
      );
    }

    async function initializeCheckout(): Promise<void> {
      /*
       * Exact één geldig betaaldoel.
       */

      if (
        (bookingId === null && packageId === null) ||
        (bookingId !== null && packageId !== null) ||
        (bookingId !== null && !isUuid(bookingId)) ||
        (packageId !== null && !isUuid(packageId))
      ) {
        updateState("invalid");
        return;
      }

      if (!stripePromise || !publishableKey) {
        updateState("error");
        return;
      }

      /*
       * De nieuwe losse betaalroute is momenteel
       * uitsluitend beschikbaar in de Stripe-testomgeving.
       */

      if (
        bookingId &&
        !publishableKey.startsWith("pk_test_")
      ) {
        updateState("error");
        return;
      }

      try {
        /*
         * 1. Actuele gebruikerssessie controleren.
         */

        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (!isCurrent()) return;

        if (sessionError || !session?.access_token) {
          redirectToLogin();
          return;
        }

        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();

        if (!isCurrent()) return;

        if (
          userError ||
          !user ||
          user.id !== session.user.id
        ) {
          redirectToLogin();
          return;
        }

        currentPlayerIdRef.current = user.id;

        /*
         * 2. Bestaande betaalregistratie openen.
         *
         * Geen automatische retry bij een onzekere
         * uitkomst of netwerkonderbreking.
         */

        timeout = setTimeout(() => {
          controller.abort();
        }, REQUEST_TIMEOUT_MS);

        const response = await fetch(
          "/api/stripe/checkout/embedded",
          {
            method: "POST",

            headers: {
              "Content-Type": "application/json",
              Authorization:
                `Bearer ${session.access_token}`,
            },

            body: JSON.stringify(
              bookingId
                ? { bookingId }
                : { packageId }
            ),

            signal: controller.signal,

            cache: "no-store",

            credentials: "same-origin",
          }
        );

        if (!isCurrent()) return;

        let body: unknown;

        try {
          body = await response.json();
        } catch {
          updateState("needs_review");
          return;
        }

        if (!isCurrent()) return;

        if (!isObject(body)) {
          updateState("needs_review");
          return;
        }

        /*
         * 3. Controleer of tijdens het openen
         * geen accountwisseling heeft plaatsgevonden.
         */

        const {
          data: { session: latestSession },
        } = await supabase.auth.getSession();

        if (!isCurrent()) return;

        if (
          !latestSession?.user ||
          latestSession.user.id !== user.id ||
          currentPlayerIdRef.current !== user.id
        ) {
          updateState("account_changed");
          return;
        }

        /*
         * 4. Afzonderlijke verwerking van bekende statussen.
         */

        if (response.status === 401) {
          redirectToLogin();
          return;
        }

        if (
          typeof body.isPackage === "boolean" &&
          body.isPackage !== isPackage
        ) {
          updateState("needs_review");
          return;
        }

        if (
          bookingId &&
          body.bookingId !== undefined &&
          body.bookingId !== bookingId
        ) {
          updateState("needs_review");
          return;
        }

        if (body.code === "NATIVE_PAYMENT_REQUIRED") {
          updateState("changed");
          return;
        }

        if (
          body.code === "LEGACY_CHECKOUT_REQUIRES_REVIEW"
        ) {
          updateState("needs_review");
          return;
        }

        switch (body.state) {
          case "confirmed": {
            if (
              !response.ok ||
              (
                bookingId !== null &&
                body.bookingId !== bookingId
              )
            ) {
              updateState("needs_review");
              return;
            }

            updateState("confirmed");
            return;
          }

          case "pending": {
            updateState("pending");
            return;
          }

          case "expired": {
            updateState("expired");
            return;
          }

          case "needs_review": {
            updateState("needs_review");
            return;
          }

          case "changed": {
            updateState("changed");
            return;
          }

          case "ready": {
            break;
          }

          default: {
            if (
              body.code === "RESERVATION_EXPIRED"
            ) {
              updateState("expired");
              return;
            }

            if (
              response.status === 400 ||
              response.status === 403 ||
              response.status === 404
            ) {
              updateState("invalid");
              return;
            }

            updateState("needs_review");
            return;
          }
        }

        /*
         * 5. Alleen een bevestigde ready-response
         * mag het Stripe-betaalscherm openen.
         */

        if (
          !response.ok ||
          body.state !== "ready" ||
          body.isPackage !== isPackage ||
          typeof body.clientSecret !== "string" ||
          !body.clientSecret.trim()
        ) {
          updateState("needs_review");
          return;
        }

        let amountCents: number | null = null;
        let currency: string | null = null;

        let reservationExpiresAt: string | null =
          null;

        /*
         * 6. Nieuwe losse en terugkerende trainingen.
         */

        if (bookingId) {
          if (
            body.bookingId !== bookingId ||
            typeof body.amountCents !== "number" ||
            !Number.isSafeInteger(body.amountCents) ||
            body.amountCents <= 0 ||
            body.currency !== "eur" ||
            !validTime(body.reservationExpiresAt)
          ) {
            updateState("needs_review");
            return;
          }

          amountCents = body.amountCents;
          currency = body.currency;

          reservationExpiresAt =
            body.reservationExpiresAt;

          if (
            Date.parse(reservationExpiresAt) <=
            Date.now()
          ) {
            updateState("expired");
            return;
          }
        }

        /*
         * 7. Pakketten.
         *
         * De volledige pakketprijs en betaaltermijn
         * worden bij de afzonderlijke pakketimplementatie
         * centraal toegevoegd.
         *
         * Geen zelfberekende vervaltijd gebruiken.
         */

        if (packageId) {
          if (
            typeof body.amountCents === "number" &&
            Number.isSafeInteger(body.amountCents) &&
            body.amountCents > 0 &&
            body.currency === "eur"
          ) {
            amountCents = body.amountCents;
            currency = body.currency;
          }

          if (
            validTime(body.reservationExpiresAt)
          ) {
            reservationExpiresAt =
              body.reservationExpiresAt;

            if (
              Date.parse(reservationExpiresAt) <=
              Date.now()
            ) {
              updateState("expired");
              return;
            }
          }
        }

        /*
         * 8. Stripe-bibliotheek beschikbaar.
         */

        const stripeInstance = await stripePromise;

        if (!isCurrent()) return;

        if (!stripeInstance) {
          setStripeLoadFailed(true);
          updateState("error");
          return;
        }

        if (
          reservationExpiresAt &&
          Date.parse(reservationExpiresAt) <=
            Date.now()
        ) {
          updateState("expired");
          return;
        }

        /*
         * Client secret uitsluitend in geheugen.
         * Niet opslaan in URL, localStorage of logs.
         */

        setDetails({
          clientSecret: body.clientSecret,
          amountCents,
          currency,
          reservationExpiresAt,
          isPackage,
        });

        setNow(Date.now());
        setState("ready");
      } catch {
        if (!isCurrent()) return;

        /*
         * Een verbindingsfout geeft geen definitief
         * uitsluitsel over de betaalstatus.
         */

        updateState("needs_review");
      } finally {
        if (timeout !== null) {
          clearTimeout(timeout);
        }
      }
    }

    /*
     * Uitgestelde initialisatie voorkomt bij de gebruikelijke
     * React Strict Mode-effectcontrole een dubbele start
     * binnen dezelfde rendercyclus.
     *
     * Definitieve deduplicatie blijft een backendtaak.
     */

    const initializationTimer = window.setTimeout(
      () => {
        void initializeCheckout();
      },
      0
    );

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (!isCurrent()) return;

        const expectedPlayer =
          currentPlayerIdRef.current;

        if (
          event === "SIGNED_OUT" ||
          (
            expectedPlayer !== null &&
            session?.user.id !== expectedPlayer
          )
        ) {
          requestGenerationRef.current += 1;

          controller.abort();

          currentPlayerIdRef.current = null;

          setDetails(null);
          setState("account_changed");
        }
      }
    );

    return () => {
      active = false;

      window.clearTimeout(initializationTimer);

      if (timeout !== null) {
        clearTimeout(timeout);
      }

      controller.abort();
      subscription.unsubscribe();
    };
  }, [bookingId, packageId, isPackage, router]);

  /* ------------------------------------------------------------------------ */
  /* Zichtbare reserveringstermijn                                              */
  /* ------------------------------------------------------------------------ */

  useEffect(() => {
    if (
      state !== "ready" ||
      !details?.reservationExpiresAt
    ) {
      return;
    }

    const expiresAt = Date.parse(
      details.reservationExpiresAt
    );

    const updateClock = () => {
      const currentTime = Date.now();

      setNow(currentTime);

      if (currentTime >= expiresAt) {
        /*
         * Alleen het lokaal aanbieden van het betaalscherm
         * beëindigen.
         *
         * Geen financiële status aanpassen.
         * Geen reservering vrijgeven.
         *
         * De backend controleert de werkelijke uitkomst.
         */

        setDetails(null);
        setState("expired");
      }
    };

    const interval = window.setInterval(
      updateClock,
      1000
    );

    document.addEventListener(
      "visibilitychange",
      updateClock
    );

    return () => {
      window.clearInterval(interval);

      document.removeEventListener(
        "visibilitychange",
        updateClock
      );
    };
  }, [state, details]);

  const presentation = getStatusPresentation(
    state,
    isPackage
  );

  const hasCheckout =
    state === "ready" && details !== null;

  const remainingTime = details?.reservationExpiresAt
    ? formatRemainingTime(
        details.reservationExpiresAt,
        now
      )
    : null;

  const remainingMilliseconds =
    details?.reservationExpiresAt
      ? Date.parse(details.reservationExpiresAt) - now
      : null;

  const lastFiveMinutes =
    remainingMilliseconds !== null &&
    remainingMilliseconds <= 5 * 60 * 1000;

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <section className="relative flex-1 overflow-hidden py-10 sm:py-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 select-none font-display text-[17rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[26rem] lg:text-[34rem]"
        >
          GOW
        </div>

        <div className="relative mx-auto max-w-7xl px-5 sm:px-8">
          {/* Hoofdtitel */}

          <div className="mb-8 flex flex-col justify-between gap-4 border-b-2 border-white/20 pb-6 sm:flex-row sm:items-end">
            <div>
              <p className="font-display text-lg text-[#FF4B3E]">
                {isPackage
                  ? "LESPAKKET AFREKENEN"
                  : "VEILIG AFREKENEN"}
              </p>

              <h1 className="mt-2 font-display text-4xl leading-tight sm:text-5xl lg:text-6xl">
                {state === "confirmed"
                  ? "JE BETALING IS VERWERKT."
                  : hasCheckout || state === "loading"
                    ? "ROND JE BETALING AF. GOW!"
                    : "CONTROLEER JE BETALING."}
              </h1>
            </div>

            <Link
              href="/mijn-boekingen"
              className="inline-flex shrink-0 items-center justify-center border-2 border-white px-4 py-3 font-display text-xs text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
            >
              ← MIJN BOEKINGEN
            </Link>
          </div>

          {/* Laden */}

          {state === "loading" && (
            <section
              role="status"
              className="border-2 border-white bg-white p-3 shadow-[8px_8px_0_0_#D6FF3F]"
            >
              <div className="flex min-h-[360px] flex-col items-center justify-center bg-[#14171A] px-5 py-12 text-center">
                <div
                  aria-hidden="true"
                  className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-[#D6FF3F]"
                />

                <h2 className="mt-6 font-display text-2xl text-[#D6FF3F]">
                  BETAALPAGINA OPENEN...
                </h2>

                <p className="mt-3 max-w-md text-sm leading-relaxed text-[#B9BEC2]">
                  We controleren je reservering en bereiden
                  het beveiligde betaalscherm voor.
                </p>

                <p className="mt-3 text-xs text-[#B9BEC2]">
                  Vernieuw de pagina niet tijdens het laden.
                </p>
              </div>
            </section>
          )}

          {/* Betaalstatussen */}

          {state !== "loading" && !hasCheckout && (
            <section
              role={
                state === "confirmed" ||
                state === "pending"
                  ? "status"
                  : "alert"
              }
              className={`border-2 border-white bg-white p-3 ${
                presentation.positive
                  ? "shadow-[8px_8px_0_0_#D6FF3F]"
                  : "shadow-[8px_8px_0_0_#FF4B3E]"
              }`}
            >
              <div className="bg-[#14171A] px-6 py-10 text-white sm:px-10 sm:py-14">
                <div className="max-w-2xl">
                  <p
                    className={`font-display text-sm ${
                      presentation.positive
                        ? "text-[#D6FF3F]"
                        : "text-[#FF4B3E]"
                    }`}
                  >
                    {state === "confirmed"
                      ? "BETALING VERWERKT"
                      : state === "pending"
                        ? "EVEN GEDULD"
                        : "BETAALSTATUS"}
                  </p>

                  <h2 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">
                    {presentation.title}
                  </h2>

                  <p className="mt-5 max-w-xl text-base leading-relaxed text-[#D7D9DA]">
                    {presentation.description}
                  </p>

                  {stripeLoadFailed && (
                    <p className="mt-4 text-sm leading-relaxed text-[#B9BEC2]">
                      Het beveiligde betaalscherm kon niet
                      worden geladen. Controleer je
                      internetverbinding.
                    </p>
                  )}

                  {(
                    state === "pending" ||
                    state === "needs_review" ||
                    state === "expired"
                  ) && (
                    <div className="mt-6 border-l-4 border-[#D6FF3F] bg-white/5 p-4">
                      <p className="font-display text-sm text-[#D6FF3F]">
                        AL BETAALD?
                      </p>

                      <p className="mt-2 text-sm leading-relaxed text-[#D7D9DA]">
                        Start geen tweede betaling. Een
                        bevestiging vanuit je bank kan enige
                        tijd nodig hebben.
                      </p>
                    </div>
                  )}

                  {state === "changed" && (
                    <p className="mt-4 text-sm leading-relaxed text-[#B9BEC2]">
                      Heb je de training via de GowTrain-app
                      gereserveerd? Controleer of hervat de
                      betaling dan via de app.
                    </p>
                  )}

                  <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                    <Link
                      href="/mijn-boekingen"
                      className="inline-flex items-center justify-center bg-[#D6FF3F] px-6 py-4 font-display text-base !text-[#14171A] transition hover:bg-white"
                    >
                      MIJN BOEKINGEN →
                    </Link>

                    {state === "account_changed" && (
                      <Link
                        href="/speler-login"
                        className="inline-flex items-center justify-center border-2 border-white px-6 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        OPNIEUW INLOGGEN
                      </Link>
                    )}

                    {(
                      state === "needs_review" ||
                      state === "error" ||
                      state === "pending"
                    ) && (
                      <Link
                        href="/support"
                        className="inline-flex items-center justify-center border-2 border-white px-6 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        CONTACT OPNEMEN
                      </Link>
                    )}

                    {(
                      state === "invalid" ||
                      state === "confirmed"
                    ) && (
                      <Link
                        href="/trainers"
                        className="inline-flex items-center justify-center border-2 border-white px-6 py-4 font-display text-base text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F]"
                      >
                        NAAR ALLE TRAINERS
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Gecontroleerde betaalpagina */}

          {hasCheckout && details && (
            <div>
              {/* Samenvatting en betaaltermijn */}

              {(
                details.amountCents !== null ||
                details.reservationExpiresAt !== null
              ) && (
                <section className="mb-7 border-2 border-[#D6FF3F] bg-[#1E2327] p-5 sm:p-6">
                  <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
                    {details.amountCents !== null &&
                      details.currency !== null && (
                        <div>
                          <p className="font-display text-xs text-[#B9BEC2]">
                            TOTAALBEDRAG
                          </p>

                          <p className="mt-1 font-display text-4xl text-[#D6FF3F]">
                            {formatEuro(
                              details.amountCents,
                              details.currency
                            )}
                          </p>

                          <p className="mt-1 text-xs text-[#D7D9DA]">
                            Voor de volledige groep,
                            inclusief baanhuur.
                          </p>
                        </div>
                      )}

                    {details.reservationExpiresAt &&
                      remainingTime && (
                        <div className="border-t border-white/20 pt-4 sm:border-l sm:border-t-0 sm:pl-8 sm:pt-0 sm:text-right">
                          <p className="font-display text-xs text-[#B9BEC2]">
                            RESTERENDE BETAALTIJD
                          </p>

                          <p
                            role="timer"
                            aria-label="Resterende betaaltijd"
                            className={`mt-1 font-display text-4xl tabular-nums ${
                              lastFiveMinutes
                                ? "text-[#FF4B3E]"
                                : "text-[#D6FF3F]"
                            }`}
                          >
                            {remainingTime}
                          </p>

                          <p className="mt-1 text-xs text-[#D7D9DA]">
                            Tot{" "}
                            {formatTime(
                              details.reservationExpiresAt
                            )}{" "}
                            uur
                          </p>
                        </div>
                      )}
                  </div>

                  {lastFiveMinutes && (
                    <div
                      role="status"
                      className="mt-5 border-t border-white/20 pt-4"
                    >
                      <p className="text-sm font-semibold text-white">
                        Je betaaltermijn verloopt binnenkort.
                        Rond een eventueel gestarte betaling
                        af en start geen tweede betaling.
                      </p>
                    </div>
                  )}
                </section>
              )}

              {/* Stripe Embedded Checkout */}

              <section
                aria-label="Beveiligd betaalscherm"
                className="border-2 border-white bg-white p-3 text-[#14171A] shadow-[10px_10px_0_0_#D6FF3F]"
              >
                <div className="min-h-[500px] bg-[#14171A] p-3 sm:p-6">
                  <StripeCheckoutPanel
                    clientSecret={details.clientSecret}
                  />
                </div>
              </section>

              {/* Betaalinformatie */}

              <section className="mt-8 grid gap-5 border-t border-white/20 pt-6 sm:grid-cols-2">
                <div>
                  <p className="font-display text-sm text-[#D6FF3F]">
                    VEILIG BETALEN
                  </p>

                  <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                    Je betaling wordt verwerkt via Stripe.
                    Je boeking is definitief zodra de betaling
                    en boeking zijn bevestigd.
                  </p>
                </div>

                <div>
                  <p className="font-display text-sm text-[#D6FF3F]">
                    BETALING ONDERBROKEN?
                  </p>

                  <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                    Controleer eerst{" "}
                    <Link
                      href="/mijn-boekingen"
                      className="text-white underline underline-offset-4 hover:text-[#D6FF3F]"
                    >
                      Mijn boekingen
                    </Link>
                    . Start geen nieuwe betaling wanneer
                    je mogelijk al hebt betaald.
                  </p>
                </div>
              </section>

              <p className="mt-6 text-xs leading-relaxed text-[#B9BEC2]">
                Bekijk onze{" "}
                <Link
                  href="/voorwaarden"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#D6FF3F] underline underline-offset-4"
                >
                  algemene voorwaarden
                </Link>
                {" "}en{" "}
                <Link
                  href="/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#D6FF3F] underline underline-offset-4"
                >
                  privacyverklaring
                </Link>
                .
              </p>
            </div>
          )}
        </div>
      </section>

      <SiteFooter />
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Routeparameters                                                             */
/* -------------------------------------------------------------------------- */

function EmbeddedCheckoutContent() {
  const searchParams = useSearchParams();

  const bookingValues =
    searchParams.getAll("bookingId");

  const packageValues =
    searchParams.getAll("packageId");

  const duplicateParameters =
    bookingValues.length > 1 ||
    packageValues.length > 1;

  const bookingId = duplicateParameters
    ? null
    : searchParams.get("bookingId")
        ?.trim()
        .toLowerCase() ?? null;

  const packageId = duplicateParameters
    ? null
    : searchParams.get("packageId")
        ?.trim()
        .toLowerCase() ?? null;

  /*
   * Bij een ander betaaldoel een volledig nieuwe
   * componentinstantie gebruiken.
   *
   * Geen oude client secret of betaalstatus meenemen.
   */

  return (
    <CheckoutScreen
      key={
        `${bookingId ?? "none"}:` +
        `${packageId ?? "none"}`
      }
      bookingId={bookingId}
      packageId={packageId}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Laadscherm                                                                  */
/* -------------------------------------------------------------------------- */

function CheckoutFallback() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#14171A] px-5 text-white">
      <div className="flex flex-col items-center">
        <div className="flex items-center gap-2">
          <span className="font-display text-5xl text-[#D6FF3F]">
            GOWTRAIN
          </span>

          <span className="h-0 w-0 animate-pulse border-b-[14px] border-l-[12px] border-t-[14px] border-b-transparent border-l-[#D6FF3F] border-t-transparent" />
        </div>

        <p className="mt-4 font-display text-sm tracking-widest text-[#FF4B3E]">
          BETAALSCHERM OPENEN...
        </p>
      </div>
    </main>
  );
}

export default function EmbeddedCheckoutPage() {
  return (
    <Suspense fallback={<CheckoutFallback />}>
      <EmbeddedCheckoutContent />
    </Suspense>
  );
}