"use client";

import Link from "next/link";
import { useState } from "react";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

type FAQCategory = "players" | "trainers" | "payments";

type FAQItem = {
  question: string;
  answer: string;
  category: FAQCategory;
};

const faqItems: FAQItem[] = [
  {
    "category": "players",
    "question": "HOE BOEK IK EEN TRAINING?",
    "answer": "Zoek een padel- of tennistrainer in Nederland. Vergelijk het aanbod en kies een losse training of een lespakket. Controleer de locatie, planning en totaalprijs. Je boeking is definitief na succesvolle betaling en bevestiging. De trainer hoeft je boeking niet apart te accepteren."
  },
  {
    "category": "players",
    "question": "IS DE BAANHUUR INBEGREPEN?",
    "answer": "Ja. De aangeboden trainingsprijs is inclusief baanhuur. De trainer reserveert en betaalt de baan. Je hoeft hiervoor niet afzonderlijk met de club af te rekenen."
  },
  {
    "category": "players",
    "question": "KAN IK SAMEN MET ANDEREN TRAINEN?",
    "answer": "Ja, als de trainer dit aanbiedt. Een training is geschikt voor maximaal vier spelers. Het maximum staat bij het aanbod. De hoofdboeker betaalt de volledige groepsprijs."
  },
  {
    "category": "players",
    "question": "HOE OUD MOET IK ZIJN?",
    "answer": "Voor een eigen account en zelfstandig boeken moet je minimaal 18 jaar zijn. Ouders en wettelijke vertegenwoordigers mogen via hun eigen account een geschikte training voor een minderjarige boeken."
  },
  {
    "category": "players",
    "question": "HOELANG DUURT EEN TRAINING?",
    "answer": "Losse trainingen duren 30, 60, 90 of 120 minuten. Een lespakket bestaat uit 5, 8, 10 of 12 trainingen van 60, 90 of 120 minuten per training. De trainer bepaalt het aangeboden aantal en de duur."
  },
  {
    "category": "players",
    "question": "TOT WANNEER KAN IK BOEKEN?",
    "answer": "De boekingsdeadline voor een losse training is twee uur vóór de geplande aanvang. Voor een lespakket geldt de aankoopdeadline van twee uur vóór de eerste training. Controleer altijd de actuele beschikbaarheid."
  },
  {
    "category": "players",
    "question": "WAT GEBEURT ER BIJ SLECHT WEER?",
    "answer": "Als de training niet veilig kan doorgaan, proberen jij en de trainer eerst een passende nieuwe datum of locatie af te spreken. Lukt dat niet, dan wordt het volledige bedrag van de betreffende training terugbetaald. Bij een pakket blijven de overige trainingen in beginsel behouden."
  },
  {
    "category": "players",
    "question": "HOE KAN IK MIJN ACCOUNT VERWIJDEREN?",
    "answer": "Je kunt accountverwijdering aanvragen via de accountinstellingen in de app of via Contact op deze website, ook zonder login. We controleren eerst je identiteit. Een verwijderverzoek annuleert geen bestaande trainingen of betalingen."
  },
  {
    "category": "trainers",
    "question": "HOE WORD IK TRAINER OP GOWTRAIN?",
    "answer": "Maak een traineraccount aan en vul je profiel in. GowTrain beoordeelt je aanmelding handmatig. Na goedkeuring en activering kun je trainingen aanbieden. Voor het ontvangen van vergoedingen moet je aan de toepasselijke betaalvoorwaarden voldoen."
  },
  {
    "category": "trainers",
    "question": "MOET IK ZELFSTANDIG ONDERNEMER ZIJN?",
    "answer": "GowTrain stelt zelfstandig ondernemerschap niet als algemene toelatingseis. Je moet wel voldoen aan de wettelijke, fiscale en administratieve regels die voor jouw situatie gelden en aan de voorwaarden voor het ontvangen van betalingen."
  },
  {
    "category": "trainers",
    "question": "WAT KOST GOWTRAIN?",
    "answer": "Registreren is gratis en er zijn geen maandelijkse abonnementskosten. De standaardcommissie bedraagt 5% per boeking, tenzij individueel anders afgesproken. GowTrain draagt de reguliere Stripe-transactiekosten."
  },
  {
    "category": "trainers",
    "question": "WANNEER ONTVANG IK MIJN VERGOEDING?",
    "answer": "Je vergoeding wordt via Stripe Connect verwerkt, niet eerder dan 24 uur na de geplande afloop van de training. Een relevante openstaande klacht of andere financiële blokkade kan de overdracht uitstellen. Een Stripe-transfer is niet hetzelfde als de daaropvolgende uitbetaling op je bankrekening."
  },
  {
    "category": "trainers",
    "question": "WIE REGELT DE BAAN?",
    "answer": "Als trainer ben je verantwoordelijk voor het reserveren en betalen van de baan. Je neemt deze kosten op in de trainingsprijs. De speler betaalt geen afzonderlijke baanhuur."
  },
  {
    "category": "trainers",
    "question": "HOE BEHEER IK MIJN AGENDA?",
    "answer": "Je beheert je aanbod via het trainerdashboard. Je kunt losse trainingen en lespakketten aanbieden en terugkerende beschikbaarheid instellen. Vaste roosters worden binnen de bestaande horizon van acht weken aangevuld."
  },
  {
    "category": "trainers",
    "question": "HOE WERKEN LESPAKKETTEN?",
    "answer": "Je biedt 5, 8, 10 of 12 trainingen als één pakket aan. De speler betaalt de volledige pakketprijs vooraf. De trainervergoeding wordt per afzonderlijke training beoordeeld en verwerkt."
  },
  {
    "category": "payments",
    "question": "HOE KAN IK BETALEN?",
    "answer": "Betalingen verlopen via Stripe. In het betaalscherm zie je welke betaalmethoden voor jouw boeking beschikbaar zijn."
  },
  {
    "category": "payments",
    "question": "WANNEER IS MIJN BOEKING DEFINITIEF?",
    "answer": "Je boeking is definitief zodra de betaling succesvol is verwerkt en de boeking is bevestigd. Een tijdelijke reservering is nog geen definitieve boeking. Controleer de actuele status via Mijn boekingen."
  },
  {
    "category": "payments",
    "question": "KAN IK EEN LOSSE TRAINING ANNULEREN?",
    "answer": "Je kunt een losse training kosteloos annuleren als je dit minimaal 24 uur vóór de oorspronkelijke geplande aanvang doet. Je ontvangt dan het volledige vastgelegde lesbedrag terug. Bij een latere annulering of wanneer je niet verschijnt, volgt in beginsel geen reguliere terugbetaling. Je wettelijke rechten blijven behouden."
  },
  {
    "category": "payments",
    "question": "KAN IK EEN LESPAKKET ANNULEREN?",
    "answer": "Je kunt het volledige pakket kosteloos annuleren als je dit minimaal 48 uur vóór de oorspronkelijke geplande aanvang van de eerste training doet. Voor afzonderlijke pakketlessen geldt geen afzonderlijk standaardrecht op kosteloze annulering. Je wettelijke rechten blijven behouden."
  },
  {
    "category": "payments",
    "question": "WAT ALS DE TRAINER ANNULEERT?",
    "answer": "Als de trainer annuleert, wordt het volledige vastgelegde bedrag van de betreffende training terugbetaald. Bij een lespakket betreft dit alleen de geannuleerde pakketles. De overige lessen blijven in beginsel behouden."
  },
  {
    "category": "payments",
    "question": "WANNEER ONTVANG IK EEN TERUGBETALING?",
    "answer": "Een terugbetalingsopdracht wordt via de betaaldienst verwerkt, in beginsel naar de oorspronkelijke betaalmethode. Wanneer het bedrag zichtbaar is, hangt mede af van je bank en betaalmethode."
  },
  {
    "category": "payments",
    "question": "MIJN BETALING IS ONDERBROKEN. WAT NU?",
    "answer": "Controleer eerst Mijn boekingen. Een vertraagde bevestiging betekent niet automatisch dat de betaling mislukt is. Heb je mogelijk al betaald? Betaal niet opnieuw en neem bij twijfel contact op met GowTrain."
  },
  {
    "category": "payments",
    "question": "HOE MELD IK EEN PROBLEEM MET EEN TRAINING?",
    "answer": "Open de betreffende boeking via Mijn boekingen of het trainerdashboard. Melden kan vanaf de geplande aanvang tot 24 uur na de geplande afloop. GowTrain beoordeelt de melding. Dit betekent niet automatisch dat een terugbetaling volgt. De meldtermijn beperkt je wettelijke rechten niet."
  },
  {
    "category": "payments",
    "question": "HOE MELD IK ONGEPAST GEDRAG?",
    "answer": "Gebruik de beschikbare meldingsmogelijkheden in de app of het contactformulier met als onderwerp Gedragsmelding. Dit kan ook buiten de reguliere meldtermijn voor trainingen. Een gedragsmelding staat los van een financiële klacht."
  }
];

export default function FAQPage() {
  const [activeCategory, setActiveCategory] = useState<FAQCategory>("players");
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  const filteredItems = faqItems.filter(
    (item) => item.category === activeCategory
  );

  const toggleAccordion = (index: number) => {
    setOpenIndex(openIndex === index ? null : index);
  };

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      
      {/* HEADER */}
      <SiteHeader />

      {/* HERO / INTRO */}
      <section className="relative flex-1 overflow-hidden py-12 sm:py-16 lg:py-20">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-12 top-0 select-none font-display text-[15rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[23rem] lg:text-[32rem]"
        >
          GOW
        </div>

        <div className="relative mx-auto max-w-5xl px-5 sm:px-8">
          <div className="border-b-2 border-white/20 pb-8">
            <p className="font-display text-lg text-[#FF4B3E]">
              DUIDELIJKE AFSPRAKEN.
            </p>
            <h1 className="mt-3 font-display text-6xl leading-[0.83] sm:text-7xl lg:text-8xl">
              VEELGESTELDE<br />VRAGEN.
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[#D7D9DA] sm:text-xl">
              Alles wat je wilt weten over boeken, betalingen, kosten en het geven of volgen van trainingen op GowTrain.
            </p>
          </div>

          {/* CATEGORIE SWITCHER */}
          <div className="mt-10 flex flex-wrap gap-3">
            <button
              type="button"
              aria-pressed={activeCategory === "players"}
              onClick={() => {
                setActiveCategory("players");
                setOpenIndex(0);
              }}
              className={`border-2 px-6 py-4 font-display text-base transition ${
                activeCategory === "players"
                  ? "border-[#D6FF3F] bg-[#D6FF3F] text-[#14171A] shadow-[4px_4px_0_0_#FF4B3E]"
                  : "border-white/30 text-white hover:border-white"
              }`}
            >
              🎾 VOOR SPELERS
            </button>

            <button
              type="button"
              aria-pressed={activeCategory === "trainers"}
              onClick={() => {
                setActiveCategory("trainers");
                setOpenIndex(0);
              }}
              className={`border-2 px-6 py-4 font-display text-base transition ${
                activeCategory === "trainers"
                  ? "border-[#D6FF3F] bg-[#D6FF3F] text-[#14171A] shadow-[4px_4px_0_0_#FF4B3E]"
                  : "border-white/30 text-white hover:border-white"
              }`}
            >
              🏆 VOOR TRAINERS
            </button>

            <button
              type="button"
              aria-pressed={activeCategory === "payments"}
              onClick={() => {
                setActiveCategory("payments");
                setOpenIndex(0);
              }}
              className={`border-2 px-6 py-4 font-display text-base transition ${
                activeCategory === "payments"
                  ? "border-[#D6FF3F] bg-[#D6FF3F] text-[#14171A] shadow-[4px_4px_0_0_#FF4B3E]"
                  : "border-white/30 text-white hover:border-white"
              }`}
            >
              💳 BETALEN &amp; ANNULEREN
            </button>
          </div>

          {/* ACCORDEONS LIJST */}
          <div className="mt-10 space-y-4">
            {filteredItems.map((item, index) => {
              const isOpen = openIndex === index;

              return (
                <article
                  key={item.question}
                  className={`border-2 transition duration-200 ${
                    isOpen
                      ? "border-[#D6FF3F] bg-white text-[#14171A] shadow-[6px_6px_0_0_#FF4B3E]"
                      : "border-white/30 bg-[#14171A] text-white hover:border-white"
                  }`}
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? "faq-answer-" + index : undefined}
                    onClick={() => toggleAccordion(index)}
                    className="flex w-full items-center justify-between p-5 text-left sm:p-6 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF4B3E]"
                  >
                    <span className="font-display text-xl sm:text-2xl leading-tight">
                      {item.question}
                    </span>

                    <span
                      aria-hidden="true"
                      className={`ml-4 flex h-10 w-10 shrink-0 items-center justify-center font-display text-2xl transition-transform ${
                        isOpen
                          ? "bg-[#14171A] text-[#D6FF3F] rotate-180"
                          : "border-2 border-white/40 text-white"
                      }`}
                    >
                      {isOpen ? "−" : "+"}
                    </span>
                  </button>

                  {isOpen && (
                    <div id={"faq-answer-" + index} className="border-t-2 border-[#14171A] bg-[#14171A] p-5 text-white sm:p-6">
                      <p className="text-base leading-relaxed text-[#D7D9DA] sm:text-lg">
                        {item.answer}
                      </p>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {/* HULP BANNER ONDERAAN */}
          <div className="mt-16 border-2 border-white bg-white p-3 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E]">
            <div className="bg-[#14171A] p-6 text-white sm:p-8 flex flex-col justify-between gap-6 sm:flex-row sm:items-center">
              <div>
                <p className="font-display text-2xl text-[#D6FF3F]">
                  NOG EEN ANDERE VRAAG?
                </p>
                <p className="mt-2 text-sm text-[#B9BEC2]">
                  Staat je vraag er niet bij? Neem contact met ons op.
                </p>
              </div>

              <Link
                href="/support"
                className="inline-flex shrink-0 items-center justify-center bg-[#FF4B3E] px-6 py-4 font-display text-lg text-white transition hover:bg-[#D6FF3F] hover:!text-[#14171A]"
              >
                NEEM CONTACT OP →
              </Link>
            </div>
          </div>

        </div>
      </section>

      <SiteFooter />
    </main>
  );
}