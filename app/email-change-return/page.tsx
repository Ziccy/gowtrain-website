"use client";

import Link from "next/link";
import {
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

/*
 * null  = retourlink wordt gecontroleerd
 * true  = retourlink bevat een foutindicatie
 * false = geen foutindicatie gevonden
 *
 * Geen foutindicatie betekent niet automatisch dat de
 * volledige e-mailwijziging is afgerond.
 */

type LinkStatus = boolean | null;

function createLinkStatusStore() {
  let status: LinkStatus = null;

  const listeners = new Set<() => void>();

  return {
    getSnapshot: (): LinkStatus => status,

    getServerSnapshot: (): LinkStatus => null,

    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    capture(nextStatus: boolean) {
      if (status !== null) return;

      status = nextStatus;

      for (const listener of listeners) {
        listener();
      }
    },
  };
}

export default function EmailChangeReturnPage() {
  const [linkStatusStore] = useState(createLinkStatusStore);

  const linkError = useSyncExternalStore(
    linkStatusStore.subscribe,
    linkStatusStore.getSnapshot,
    linkStatusStore.getServerSnapshot
  );

  useEffect(() => {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));

    const hasLinkError =
      url.searchParams.has("error") ||
      url.searchParams.has("error_code") ||
      url.searchParams.has("error_description") ||
      fragment.has("error") ||
      fragment.has("error_code") ||
      fragment.has("error_description");

    /*
     * Alleen de foutindicatie bewaren.
     * Geen accountgegevens of tokens verwerken.
     */
    linkStatusStore.capture(hasLinkError);

    /*
     * Verwijder queryparameters en fragmenten uit
     * de zichtbare browser-URL.
     */
    if (url.search || url.hash) {
      window.history.replaceState(
        window.history.state,
        "",
        url.pathname
      );
    }
  }, [linkStatusStore]);

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">

      {/* HEADER */}
      <SiteHeader />

      {/* HERO */}
      <section className="relative flex-1 overflow-hidden py-12 sm:py-16 lg:py-20">

        {/* ACHTERGROND WATERMERK */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-12 top-0 select-none font-display text-[15rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[23rem] lg:text-[32rem]"
        >
          GOW
        </div>

        <div className="relative mx-auto max-w-5xl px-5 sm:px-8">

          {/* PAGINATITEL */}
          <div className="border-b-2 border-white/20 pb-8">
            <p className="font-display text-lg text-[#FF4B3E]">
              JOUW ACCOUNT. JOUW GEGEVENS.
            </p>

            <h1 className="mt-3 font-display text-5xl leading-[0.93] sm:text-7xl lg:text-8xl">
              E-MAILADRES
              <br />
              <span className="text-[#D6FF3F]">
                WIJZIGEN.
              </span>
            </h1>

            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[#D7D9DA] sm:text-xl">
              Je bent terug bij Gowtrain. Hieronder lees je
              hoe je de wijziging van je e-mailadres afrondt.
            </p>
          </div>

          {/* STATUS BEVESTIGINGSLINK */}
          <div
            className="mt-10"
            aria-live="polite"
            aria-busy={linkError === null}
          >
            {linkError === null ? (

              /* LADEN */
              <div className="border-2 border-white/30 p-6 sm:p-8">
                <div className="flex items-center gap-4">

                  <div
                    aria-hidden="true"
                    className="h-8 w-8 animate-spin rounded-full border-4 border-white/20 border-t-[#D6FF3F] motion-reduce:animate-none"
                  />

                  <p className="font-display text-2xl">
                    EVEN GEDULD...
                  </p>

                </div>
              </div>

            ) : linkError ? (

              /* ONGELDIGE OF VERLOPEN LINK */
              <div
                role="alert"
                className="border-2 border-[#FF4B3E] bg-white text-[#14171A] shadow-[6px_6px_0_0_#FF4B3E]"
              >
                <div className="flex items-center gap-4 p-5 sm:p-8">

                  <div
                    aria-hidden="true"
                    className="flex h-14 w-14 shrink-0 items-center justify-center bg-[#FF4B3E] font-display text-4xl text-[#14171A]"
                  >
                    !
                  </div>

                  <h2 className="font-display text-2xl leading-tight sm:text-4xl">
                    DEZE LINK KON NIET WORDEN BEVESTIGD.
                  </h2>

                </div>

                <div className="border-t-2 border-[#14171A] bg-[#14171A] p-5 text-white sm:p-8">

                  <p className="text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                    Deze bevestigingslink is mogelijk verlopen,
                    ongeldig of al eerder gebruikt.
                  </p>

                  <p className="mt-4 text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                    Open de Gowtrain-app en controleer bij
                    <strong className="text-white">
                      {" "}Account
                    </strong>{" "}
                    of je e-mailadres al is gewijzigd.
                  </p>

                  <p className="mt-4 text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                    Is de wijziging nog niet afgerond?
                    Controleer je meest recente bevestigingsmail
                    of neem contact met ons op via de app.
                  </p>

                </div>
              </div>

            ) : (

              /* TERUGKEER ZONDER FOUTINDICATIE */
              <div className="border-2 border-[#D6FF3F] bg-white text-[#14171A] shadow-[6px_6px_0_0_#FF4B3E]">

                <div className="flex items-center gap-4 p-5 sm:p-8">

                  <div
                    aria-hidden="true"
                    className="flex h-14 w-14 shrink-0 items-center justify-center bg-[#D6FF3F] text-[#14171A]"
                  >
                    <svg
                      width="32"
                      height="32"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect
                        x="2"
                        y="4"
                        width="20"
                        height="16"
                        rx="2"
                      />
                      <path d="m22 6-10 7L2 6" />
                    </svg>
                  </div>

                  <h2 className="font-display text-2xl leading-tight sm:text-4xl">
                    CONTROLEER JE BEVESTIGING.
                  </h2>

                </div>

                <div className="border-t-2 border-[#14171A] bg-[#14171A] p-5 text-white sm:p-8">

                  <p className="text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                    Heb je een wijziging van je e-mailadres
                    aangevraagd? Controleer dan of je alle
                    benodigde bevestigingsmails hebt geopend.
                  </p>

                  <p className="mt-4 text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                    Om je account te beschermen, kan een
                    bevestiging via zowel je huidige als je
                    nieuwe e-mailadres nodig zijn.
                  </p>

                  <p className="mt-4 text-base font-semibold leading-relaxed text-[#D6FF3F] sm:text-lg">
                    Controleer de definitieve status van je
                    wijziging in de Gowtrain-app.
                  </p>

                </div>
              </div>
            )}
          </div>

          {/* STAPPENPLAN */}
          <div className="mt-14">

            <p className="font-display text-lg text-[#FF4B3E]">
              ZO WERKT HET
            </p>

            <h2 className="mt-2 font-display text-4xl leading-tight sm:text-5xl">
              IN DRIE STAPPEN.
            </h2>

            <ol className="mt-8 grid gap-4 md:grid-cols-3">

              {/* STAP 1 */}
              <li className="border-2 border-white/30 bg-[#14171A] p-6">

                <span
                  aria-hidden="true"
                  className="font-display text-5xl text-[#D6FF3F]"
                >
                  01.
                </span>

                <h3 className="mt-5 font-display text-2xl leading-tight">
                  CHECK JE MAIL.
                </h3>

                <p className="mt-3 text-base leading-relaxed text-[#D7D9DA]">
                  Controleer de inbox van je huidige en je
                  nieuwe e-mailadres. Kijk ook even in je
                  spamfolder.
                </p>

              </li>

              {/* STAP 2 */}
              <li className="border-2 border-white/30 bg-[#14171A] p-6">

                <span
                  aria-hidden="true"
                  className="font-display text-5xl text-[#D6FF3F]"
                >
                  02.
                </span>

                <h3 className="mt-5 font-display text-2xl leading-tight">
                  BEVESTIG JE WIJZIGING.
                </h3>

                <p className="mt-3 text-base leading-relaxed text-[#D7D9DA]">
                  Open de bevestigingslinks in de ontvangen
                  e-mails om je wijziging af te ronden.
                </p>

              </li>

              {/* STAP 3 */}
              <li className="border-2 border-white/30 bg-[#14171A] p-6">

                <span
                  aria-hidden="true"
                  className="font-display text-5xl text-[#D6FF3F]"
                >
                  03.
                </span>

                <h3 className="mt-5 font-display text-2xl leading-tight">
                  TERUG NAAR DE APP.
                </h3>

                <p className="mt-3 text-base leading-relaxed text-[#D7D9DA]">
                  Open de Gowtrain-app. Ga naar Account
                  en kies Status controleren. Je ziet daar
                  welk e-mailadres actief is.
                </p>

              </li>

            </ol>
          </div>

          {/* VEILIGHEIDSINFORMATIE */}
          <div className="mt-10 border-l-4 border-[#FF4B3E] bg-white/5 p-5 sm:p-6">

            <h2 className="font-display text-2xl text-white">
              NIET DOOR JOU AANGEVRAAGD?
            </h2>

            <p className="mt-3 max-w-3xl text-base leading-relaxed text-[#D7D9DA]">
              Heb je zelf geen wijziging van je e-mailadres
              aangevraagd? Bevestig dan geen verdere wijzigingen
              en neem direct contact met ons op via de
              Gowtrain-app.
            </p>

          </div>

          {/* AFSLUITENDE BANNER */}
          <div className="mt-14 border-2 border-white bg-white p-3 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E]">

            <div className="flex flex-col justify-between gap-6 bg-[#14171A] p-6 text-white sm:flex-row sm:items-center sm:p-8">

              <div>

                <p className="font-display text-3xl text-[#D6FF3F]">
                  KLAAR? GOW!
                </p>

                <p className="mt-2 text-base leading-relaxed text-[#B9BEC2]">
                  Je kunt deze pagina nu sluiten en terugkeren
                  naar de Gowtrain-app.
                </p>

              </div>

              <Link
                href="/"
                className="inline-flex shrink-0 items-center justify-center bg-[#D6FF3F] px-6 py-4 font-display text-lg text-[#14171A] transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              >
                NAAR GOWTRAIN →
              </Link>

            </div>
          </div>

        </div>
      </section>

      {/* FOOTER */}
      <SiteFooter />

    </main>
  );
}