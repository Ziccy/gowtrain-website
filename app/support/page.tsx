import type { Metadata } from "next";
import Link from "next/link";

import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import SupportForm from "@/components/SupportForm";

export const metadata: Metadata = {
  title: "Contact en account verwijderen | GowTrain",
  description:
    "Neem contact op met GowTrain of vraag verwijdering van je speler- of traineraccount en bijbehorende gegevens aan. Ook zonder app of login.",
};

export default function SupportPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <main className="relative isolate flex-1">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
        >
          <div className="absolute -right-40 top-0 h-96 w-96 rounded-full bg-[#D6FF3F] opacity-[0.06] blur-[100px]" />
        </div>

        <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8 sm:py-20 lg:py-24">
          <div className="grid items-start gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-20">
            <div>
              <p className="font-display text-lg text-[#FF4B3E]">
                WE HELPEN JE VERDER
              </p>

              <h1 className="mt-4 font-display text-6xl leading-[0.9] sm:text-8xl">
                CONTACT.
              </h1>

              <p className="mt-6 max-w-md text-lg leading-relaxed text-[#D7D9DA]">
                Heb je een vraag over GowTrain, een training,
                een betaling of je account? Stuur ons een
                bericht. We reageren via het e-mailadres
                dat je invult.
              </p>

              <div
                aria-hidden="true"
                className="mt-8 h-1 w-20 bg-[#D6FF3F]"
              />

              <div className="mt-8 space-y-5">
                <div>
                  <h2 className="font-display text-2xl text-[#D6FF3F]">
                    ACCOUNT VERWIJDEREN?
                  </h2>

                  <p className="mt-3 max-w-md text-sm leading-relaxed text-[#B9BEC2]">
                    Je kunt ook zonder de app of zonder in te
                    loggen een verzoek indienen om je
                    GowTrain-account en bijbehorende
                    persoonsgegevens te laten verwijderen.
                  </p>

                  <a
                    href="#account-verwijderen"
                    className="mt-5 inline-flex min-h-11 items-center gap-3 border-2 border-[#D6FF3F] px-5 py-3 font-display text-base text-[#D6FF3F] transition hover:bg-[#D6FF3F] hover:!text-[#14171A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
                  >
                    ACCOUNT VERWIJDEREN
                    <span aria-hidden="true">↓</span>
                  </a>
                </div>

                <div className="border-t border-white/20 pt-5">
                  <h2 className="font-display text-xl text-white">
                    ONGEPAST GEDRAG MELDEN?
                  </h2>

                  <p className="mt-3 max-w-md text-sm leading-relaxed text-[#B9BEC2]">
                    Meld ongepaste berichten, profielen,
                    beoordelingen of ander ongewenst gedrag
                    via dit formulier. Gebruik als onderwerp
                    Gedragsmelding en beschrijf wat er is
                    gebeurd.
                  </p>

                  <p className="mt-3 max-w-md text-sm leading-relaxed text-[#B9BEC2]">
                    Een gedragsmelding annuleert geen
                    training en start geen automatische
                    terugbetaling.
                  </p>
                </div>
              </div>
            </div>

            <div
              id="contactformulier"
              className="w-full min-w-0 scroll-mt-28"
            >
              <SupportForm />

              <p className="mt-6 max-w-2xl text-sm leading-relaxed text-[#B9BEC2]">
                Je hoeft niet ingelogd te zijn om dit
                formulier te gebruiken. Deel geen
                wachtwoorden, verificatiecodes,
                statusbewijzen, volledige betaalgegevens
                of kopieën van identiteitsdocumenten.
              </p>
            </div>
          </div>

          {/* LIVE-125-A - Publieke accountverwijdering */}

          <section
            id="account-verwijderen"
            aria-labelledby="account-verwijderen-titel"
            className="mt-16 scroll-mt-28 border-t-2 border-white/20 pt-12 sm:mt-24"
          >
            <p className="font-display text-lg text-[#FF4B3E]">
              GOWTRAIN! / ACCOUNT EN PRIVACY
            </p>

            <h2
              id="account-verwijderen-titel"
              className="mt-4 font-display text-5xl leading-[0.95] sm:text-6xl lg:text-7xl"
            >
              JE GOWTRAIN-ACCOUNT
              <br />
              <span className="text-[#D6FF3F]">
                VERWIJDEREN.
              </span>
            </h2>

            <p className="mt-6 max-w-3xl text-lg leading-relaxed text-[#D7D9DA]">
              Wil je stoppen met GowTrain? Je kunt als
              speler of trainer de verwijdering van je
              account en de bijbehorende persoonsgegevens
              aanvragen. Dat kan in de app of rechtstreeks
              via deze website.
            </p>

            <div className="mt-10 grid gap-6 lg:grid-cols-2">
              <article className="border-2 border-white/20 bg-[#191D21] p-6 sm:p-8">
                <p className="font-display text-lg text-[#FF4B3E]">
                  01 / VIA DE APP
                </p>

                <h3 className="mt-3 font-display text-3xl text-[#D6FF3F]">
                  VERWIJDEREN IN DE APP.
                </h3>

                <ol className="mt-5 list-decimal space-y-3 pl-5 leading-relaxed text-[#D7D9DA]">
                  <li>
                    Open de GowTrain-app en log in met
                    het account dat je wilt verwijderen.
                  </li>

                  <li>
                    Open je accountinstellingen en kies
                    de optie voor accountverwijdering.
                  </li>

                  <li>
                    Lees de gevolgen en bevestig je
                    identiteit met je huidige wachtwoord.
                  </li>

                  <li>
                    Bevestig afzonderlijk dat je de
                    accountverwijdering wilt starten.
                  </li>

                  <li>
                    Bewaar het statusbewijs op je apparaat
                    om de voortgang te kunnen volgen.
                  </li>
                </ol>

                <p className="mt-5 text-sm leading-relaxed text-[#B9BEC2]">
                  Alleen het verwijderen van de app van je
                  telefoon verwijdert je account niet.
                </p>
              </article>

              <article className="border-2 border-[#D6FF3F] bg-[#191D21] p-6 sm:p-8">
                <p className="font-display text-lg text-[#FF4B3E]">
                  02 / VIA DE WEBSITE
                </p>

                <h3 className="mt-3 font-display text-3xl text-[#D6FF3F]">
                  ZONDER APP OF LOGIN.
                </h3>

                <p className="mt-5 leading-relaxed text-[#D7D9DA]">
                  Je hoeft de app niet opnieuw te installeren.
                  Je kunt je verwijderverzoek rechtstreeks
                  via ons contactformulier indienen.
                </p>

                <ol className="mt-5 list-decimal space-y-3 pl-5 leading-relaxed text-[#D7D9DA]">
                  <li>
                    Vul bij voorkeur het e-mailadres van
                    je GowTrain-account in.
                  </li>

                  <li>
                    Gebruik als onderwerp:
                    <strong className="text-white">
                      {" "}Account verwijderen
                    </strong>.
                  </li>

                  <li>
                    Vermeld in je bericht dat je je
                    speler- of traineraccount en bijbehorende
                    persoonsgegevens wilt laten verwijderen.
                  </li>

                  <li>
                    Verstuur het formulier. We nemen via
                    e-mail contact met je op voor de
                    noodzakelijke verificatie en afhandeling.
                  </li>
                </ol>

                <a
                  href="#contactformulier"
                  className="mt-6 mb-4 inline-flex min-h-14 w-full items-center justify-center gap-3 bg-[#D6FF3F] px-6 py-4 text-center font-display text-lg !text-[#14171A] transition hover:bg-white hover:!text-[#14171A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white sm:w-auto"
                >
                  VERWIJDERVERZOEK AANVRAGEN
                  <span aria-hidden="true">↑</span>
                </a>

                <p className="mt-5 text-sm leading-relaxed text-[#B9BEC2]">
                  Heb je geen toegang meer tot het gekoppelde
                  e-mailadres? Vermeld dit in je bericht.
                  We bekijken hoe we je identiteit op een
                  passende manier kunnen controleren.
                </p>
              </article>
            </div>

            <div className="mt-8 space-y-8 border-2 border-white/20 p-6 sm:p-8">
              <div>
                <h3 className="font-display text-2xl text-[#D6FF3F]">
                  WELKE GEGEVENS WORDEN VERWIJDERD?
                </h3>

                <p className="mt-3 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  Je verzoek heeft betrekking op je account
                  en de daaraan gekoppelde persoonsgegevens.
                  Voor zover deze niet meer noodzakelijk zijn
                  en geen wettelijke uitzondering geldt,
                  verwijderen we deze of maken we ze
                  daadwerkelijk anoniem.
                </p>

                <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#B9BEC2]">
                  <li>
                    Inloggegevens en persoonlijke
                    accountgegevens.
                  </li>

                  <li>
                    Persoonlijke profielinformatie en
                    openbare trainerprofielen.
                  </li>

                  <li>
                    Profielfoto&apos;s en bijbehorende
                    persoonlijke bestanden.
                  </li>

                  <li>
                    Registraties voor pushnotificaties
                    en persoonlijke voorkeuren.
                  </li>

                  <li>
                    Chatberichten, beoordelingen en
                    andere gekoppelde gebruikersinhoud.
                  </li>

                  <li>
                    Niet meer noodzakelijke persoonsgegevens
                    in overige platformregistraties.
                  </li>
                </ul>
              </div>

              <div className="border-t border-white/20 pt-6">
                <h3 className="font-display text-2xl text-[#D6FF3F]">
                  WELKE GEGEVENS KUNNEN BEWAARD BLIJVEN?
                </h3>

                <p className="mt-3 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  Sommige gegevens moeten of mogen we
                  gedurende een aanvullende periode bewaren.
                  We beperken dat tot de gegevens die voor
                  het betreffende doel noodzakelijk zijn.
                </p>

                <ul className="mt-4 list-disc space-y-3 pl-5 text-sm leading-relaxed text-[#B9BEC2]">
                  <li>
                    Financiële basisadministratie, waaronder
                    noodzakelijke betalings- en
                    terugbetalingsgegevens, bewaren we in
                    beginsel zeven jaar wanneer de Nederlandse
                    fiscale bewaarplicht van toepassing is.
                    Voor specifieke gegevens kunnen andere
                    wettelijke termijnen gelden.
                  </li>

                  <li>
                    Gegevens over openstaande boekingen,
                    lespakketten, betalingen en
                    trainervergoedingen kunnen nodig blijven
                    tot de betreffende verplichtingen zijn
                    afgehandeld.
                  </li>

                  <li>
                    Gegevens over klachten, misbruik en
                    geschillen kunnen bewaard blijven zolang
                    dat noodzakelijk en rechtmatig is voor
                    onderzoek, beveiliging of de behandeling
                    van rechtsvorderingen.
                  </li>

                  <li>
                    Beperkte gegevens over het verwijderverzoek
                    kunnen nodig blijven om de afhandeling
                    te kunnen aantonen.
                  </li>

                  <li>
                    Beveiligde back-ups worden niet altijd
                    onmiddellijk overschreven. Hiervoor
                    gelden de toepasselijke herstel- en
                    bewaartermijnen.
                  </li>
                </ul>

                <p className="mt-4 max-w-4xl text-sm leading-relaxed text-[#B9BEC2]">
                  Een zelfstandige wettelijke bewaarplicht
                  van een betaaldienstverlener of trainer
                  kan ook na verwijdering van je
                  GowTrain-account blijven gelden.
                </p>
              </div>

              <div className="border-t border-white/20 pt-6">
                <h3 className="font-display text-2xl text-[#D6FF3F]">
                  HOE VERLOOPT DE AFHANDELING?
                </h3>

                <p className="mt-3 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  We controleren eerst of het verzoek van
                  de accounthouder afkomstig is. Het invullen
                  van een e-mailadres is op zichzelf geen
                  voldoende bewijs van identiteit.
                </p>

                <p className="mt-4 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  Eenvoudige verzoeken kunnen automatisch
                  worden verwerkt. Bij bestaande boekingen,
                  financiële historie, profielfoto&apos;s of
                  andere afhankelijkheden kan aanvullende
                  handmatige afhandeling nodig zijn.
                </p>

                <p className="mt-4 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  We behandelen je verzoek zonder onnodige
                  vertraging en informeren je in beginsel
                  binnen één maand na ontvangst over de
                  afhandeling. Als een wettelijke verlenging
                  noodzakelijk is, informeren we je binnen
                  die eerste maand over de reden en de
                  aanvullende termijn van maximaal twee
                  maanden.
                </p>

                <p className="mt-4 max-w-4xl leading-relaxed text-[#D7D9DA]">
                  Wanneer de verwijdering is afgerond,
                  informeren we je daarover. Als bepaalde
                  gegevens niet kunnen worden verwijderd,
                  leggen we uit welke gegevens dat betreft
                  en waarom.
                </p>
              </div>

              <div className="border-l-4 border-[#FF4B3E] bg-[#FF4B3E]/5 p-5">
                <h3 className="font-display text-xl text-white">
                  LET OP BIJ BESTAANDE BOEKINGEN.
                </h3>

                <p className="mt-3 max-w-4xl text-sm leading-relaxed text-[#D7D9DA]">
                  Een verzoek tot accountverwijdering
                  annuleert geen trainingen en start geen
                  automatische terugbetalingen. Bestaande
                  boekingen, annuleringsvoorwaarden en
                  financiële verplichtingen worden
                  afzonderlijk afgehandeld. Je kunt ook
                  wanneer zulke verplichtingen bestaan
                  een verwijderverzoek indienen.
                </p>
              </div>

              <div className="flex flex-wrap gap-5 border-t border-white/20 pt-6">
                <Link
                  href="/privacy"
                  className="font-display text-base text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                >
                  PRIVACYVERKLARING
                </Link>

                <Link
                  href="/voorwaarden"
                  className="font-display text-base text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                >
                  ALGEMENE VOORWAARDEN
                </Link>

                <a
                  href="#contactformulier"
                  className="font-display text-base text-white underline underline-offset-4 hover:text-[#D6FF3F]"
                >
                  VERWIJDERVERZOEK INDIENEN
                </a>
              </div>
            </div>
          </section>
        </div>
      </main>

      <SiteFooter showAppBadges={false} />
    </div>
  );
}
