import Link from "next/link";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

import {
  legalPublication,
  organisation,
  organisationDetailsComplete,
} from "@/lib/organisation";

const lastUpdated = "26 december 2026";

const isDraft =
  !organisationDetailsComplete ||
  !legalPublication.termsApproved;

const sections = [
  {
    number: "02",
    title: "WIE DOET WAT?",
    paragraphs: [
      "GowTrain biedt een website en mobiele app waarmee spelers padel- en tennistrainers kunnen vinden, trainingen kunnen vergelijken en losse trainingen en lespakketten kunnen boeken.",

      "De trainingsovereenkomst komt volgens het platformmodel tot stand tussen de boeker en de trainer die de training aanbiedt, handelend voor zichzelf of vanuit diens onderneming. Een sportclub of trainingslocatie is niet uitsluitend vanwege het beschikbaar stellen van een baan de aanbieder van de training.",

      "GowTrain verzorgt de platformdienst en faciliteert onder meer de boeking, communicatie en betalingsverwerking via Stripe. GowTrain geeft de aangeboden trainingen niet zelf.",

      "De identiteit en relevante hoedanigheid van de aanbieder en de verdeling van verantwoordelijkheden moeten vóór het boeken duidelijk zijn. Wanneer een trainer niet als handelaar optreedt, kunnen de Europese consumentenrechten die specifiek gelden voor overeenkomsten met handelaren niet van toepassing zijn op de trainingsovereenkomst.",

      "De positie van GowTrain als platformaanbieder neemt de verantwoordelijkheid van GowTrain voor de eigen dienstverlening en toepasselijke wettelijke verplichtingen niet weg.",
    ],
  },
  {
    number: "03",
    title: "JE ACCOUNT EN HET GEBRUIK.",
    paragraphs: [
      "Om een eigen speler- of traineraccount aan te maken en zelfstandig trainingen te boeken of aan te bieden, moet je minimaal 18 jaar zijn.",

      "Een ouder of wettelijke vertegenwoordiger mag via het eigen account een training boeken voor een minderjarige deelnemer, voor zover de training daarvoor geschikt is. De volwassen boeker blijft verantwoordelijk voor de boeking, betaling en noodzakelijke toestemming.",

      "Deel over een minderjarige deelnemer alleen de informatie die noodzakelijk is voor de training. Gebruik hiervoor geen onnodige persoonsgegevens of medische informatie.",

      "Gebruik correcte en actuele accountgegevens en houd je inloggegevens vertrouwelijk. Neem contact met GowTrain op als je vermoedt dat iemand onbevoegd toegang tot je account heeft.",

      "Gebruik GowTrain niet voor fraude, misleiding, spam, ongeoorloofde toegang of andere onrechtmatige activiteiten. Gebruik geen account van iemand anders zonder geldige bevoegdheid.",

      "Bij een boeking voor meerdere deelnemers is de hoofdboeker verantwoordelijk voor de volledige boeking en betaling. De hoofdboeker moet bevoegd zijn de betreffende afspraken te maken.",

      "Spelers en trainers behandelen elkaar respectvol en houden zich aan de gedragsregels en afspraken over gebruikersinhoud in deze voorwaarden.",
    ],
  },
  {
    number: "04",
    title: "VERANTWOORDELIJKHEDEN VAN DE TRAINER.",
    paragraphs: [
      "GowTrain stelt zelfstandig ondernemerschap niet als algemene toelatingseis voor trainers. Trainers mogen uitsluitend trainingen aanbieden wanneer dit wettelijk is toegestaan en zij voldoen aan de toepasselijke voorwaarden voor hun werkzaamheden en het ontvangen van betalingen.",

      "Een trainer meldt zich met correcte en volledige gegevens aan. De trainer verstrekt waar nodig informatie over de hoedanigheid waarin de trainingen worden aangeboden en houdt deze informatie actueel.",

      "Een nieuw trainerprofiel wordt pas voor spelers gepubliceerd nadat het door een beheerder van GowTrain is beoordeeld, goedgekeurd en geactiveerd.",

      "Goedkeuring van een trainerprofiel is geen garantie voor een bepaald trainingsresultaat en vormt geen bevestiging van diploma's, certificeringen, verzekeringen of achtergrondcontroles die GowTrain niet daadwerkelijk heeft geverifieerd.",

      "De trainer houdt profielinformatie, tarieven, locaties, beschikbaarheid en pakketgegevens correct en actueel. Aangeboden trainingen kunnen rechtstreeks worden geboekt zonder een afzonderlijke acceptatiestap van de trainer.",

      "De trainer is verantwoordelijk voor een zorgvuldige en veilige uitvoering van de training en voor het reserveren en betalen van de benodigde baan of trainingslocatie. De baanhuur is inbegrepen in de aangeboden trainingsprijs.",

      "De trainer zorgt voor de bevoegdheden, verzekeringen en overige voorzieningen die voor de betreffende werkzaamheden vereist zijn en voldoet aan de eigen toepasselijke fiscale en administratieve verplichtingen.",

      "Voor het ontvangen van trainervergoedingen kan een geschikte en geverifieerde Stripe Connect-koppeling noodzakelijk zijn. De trainer verstrekt daarvoor de vereiste correcte gegevens.",

      "De trainer gebruikt persoonsgegevens van spelers uitsluitend voor rechtmatige doelen die verband houden met de training, boeking en noodzakelijke administratie. Voor ander gebruik is een afzonderlijke geldige grondslag nodig.",
    ],
  },
  {
    number: "05",
    title: "KIEZEN. BETALEN. BEVESTIGD.",
    paragraphs: [
      "Je kiest een beschikbare losse training of een aangeboden lespakket. Controleer vóór het betalen de trainer, locatie, sport, lestijden, het aantal deelnemers, de totale prijs en de toepasselijke annuleringsvoorwaarden.",

      "Een terugkerend trainingsmoment dat afzonderlijk wordt aangeboden, leidt niet automatisch tot de aankoop van een volledige trainingsreeks.",

      "Bij een lespakket koop je de bij dat aanbod vermelde trainingen gezamenlijk. Controleer vooraf de volledige planning, inclusief eventuele feestdagen.",

      "De hoofdboeker betaalt het volledige bedrag voor alle deelnemers binnen het toegestane maximale aantal spelers. GowTrain verdeelt het bedrag niet automatisch over de deelnemers.",

      "Tijdens het betalen kan een training tijdelijk worden gereserveerd. Een tijdelijke reservering is nog geen definitieve boeking.",

      "De boeking is bevestigd wanneer de betaling succesvol is verwerkt en de boeking door het platform als bevestigd is geregistreerd. De trainer hoeft de betaalde boeking niet nog afzonderlijk te accepteren.",

      "Een vertraagd betaalscherm of een ontbrekende e-mail bewijst niet dat een betaling is mislukt. Controleer bij twijfel eerst je boeking en neem contact op voordat je opnieuw betaalt.",

      "Latere wijzigingen van een trainingsaanbod veranderen niet automatisch de overeengekomen prijs of voorwaarden van een bestaande bevestigde boeking.",
    ],
  },
  {
    number: "06",
    title: "PRIJS EN BETALING.",
    paragraphs: [
      "De trainer bepaalt de aangeboden trainingsprijs. De weergegeven totaalprijs geldt voor de volledige groep binnen het toegestane aantal deelnemers en is inclusief baanhuur en toepasselijke belastingen voor zover verschuldigd.",

      "Een eventueel getoond bedrag per speler is een rekenvoorbeeld. De hoofdboeker is verantwoordelijk voor het volledige overeengekomen groepsbedrag.",

      "Betalingen verlopen via Stripe. Welke betaalmethoden beschikbaar zijn, zie je in het betaalscherm. Voor onderdelen van de betaaldienst kunnen ook voorwaarden van Stripe of de gekozen betaaldienstverlener gelden.",

      "De standaardcommissie van GowTrain bedraagt 5% van het toepasselijke boekingsbedrag, tenzij met de trainer uitdrukkelijk een ander commissiepercentage is overeengekomen. Voor bestaande boekingen geldt de bij die boeking vastgelegde commissieafspraak.",

      "De reguliere Stripe-transactiekosten komen voor rekening van GowTrain en worden niet daarnaast als Stripe-transactiekosten op de trainer verhaald.",

      "De trainer houdt bij de vaststelling van de trainingsprijs rekening met de eigen kosten, waaronder de baanhuur. Deze baanhuur wordt niet nog afzonderlijk aan de speler in rekening gebracht.",

      "Eventuele toepasselijke aanvullende kosten moeten vóór de boeking duidelijk zijn meegedeeld en rechtsgeldig zijn overeengekomen.",
    ],
  },
  {
    number: "07",
    title: "ANNULEREN DOOR DE SPELER.",
    paragraphs: [
      "Gebruik voor een annulering de daarvoor beschikbare functie bij je boeking. Is die niet beschikbaar of kun je niet meer inloggen, neem dan direct contact op met GowTrain. Bewaar de bevestiging van je annulering of contactverzoek.",

      "Een losse training kan kosteloos worden geannuleerd wanneer de annulering minimaal 24 uur vóór de oorspronkelijke geplande starttijd plaatsvindt. Bij tijdige annulering wordt het volledige vastgelegde lesbedrag terugbetaald.",

      "Een volledig lespakket kan kosteloos worden geannuleerd wanneer de annulering minimaal 48 uur vóór de oorspronkelijke geplande starttijd van de eerste training van het pakket plaatsvindt. Bij tijdige annulering wordt het volledige pakket geannuleerd en terugbetaald.",

      "Bij een latere annulering door de speler bestaat volgens het standaard annuleringsbeleid in beginsel geen recht op een reguliere terugbetaling. De toepasselijke wettelijke rechten en de beoordeling van bijzondere omstandigheden blijven onverlet.",

      "De kosteloze annuleringsregeling voor een lespakket geldt voor het volledige pakket. Deze regeling geeft geen afzonderlijk recht om iedere individuele pakkettraining kosteloos te annuleren.",

      "Wanneer een speler zonder tijdige annulering niet verschijnt, volgt volgens het standaardbeleid in beginsel geen terugbetaling voor de betreffende training.",

      "Een bericht aan de trainer of een algemeen contactbericht annuleert een boeking niet automatisch. Neem bij twijfel over de verwerking contact op met GowTrain.",

      "Deze afspraken sluiten een afzonderlijke beoordeling of een wettelijk recht op terugbetaling niet uit. Een technisch probleem met de annuleringsfunctie kan via Contact worden gemeld en wordt afzonderlijk beoordeeld.",
    ],
  },
  {
    number: "08",
    title: "ANNULEREN DOOR DE TRAINER EN SLECHT WEER.",
    paragraphs: [
      "Kan de trainer een geboekte training niet uitvoeren, dan informeert de trainer de speler zo snel mogelijk en laat de trainer de annulering via de beschikbare platformfunctie of via GowTrain verwerken.",

      "Bij annulering van een training door de trainer wordt het volledige vastgelegde bedrag van die training terugbetaald. Bij één training uit een lespakket betreft dit uitsluitend het vastgelegde bedrag van die training. De overige pakkettrainingen blijven behouden, tenzij anders wordt overeengekomen of uit de wet volgt.",

      "Voor een door de trainer geannuleerde en volledig terugbetaalde training is geen trainervergoeding verschuldigd.",

      "Bij slecht weer beoordelen de speler en trainer of de training veilig en verantwoord kan doorgaan. Als dat niet mogelijk is, proberen zij in overleg een passende alternatieve datum of locatie te vinden.",

      "Wanneer een training door slecht weer niet kan doorgaan en het niet lukt om in onderling overleg een passend alternatief af te spreken, wordt het volledige vastgelegde lesbedrag van de betreffende training terugbetaald.",

      "Bij een pakkettraining geldt deze terugbetaling uitsluitend voor de niet-uitgevoerde training. De overige pakkettrainingen blijven in beginsel ongewijzigd.",

      "Een andere datum of locatie wordt niet eenzijdig opgelegd. Een onderlinge afspraak wijzigt niet automatisch de boekings- of betaalstatus in GowTrain. Neem contact op met GowTrain wanneer de wijziging of terugbetaling niet via de beschikbare functies kan worden verwerkt.",

      "De trainer blijft verantwoordelijk voor het afzonderlijk beheren of annuleren van een externe baanreservering.",
    ],
  },
  {
    number: "09",
    title: "TERUGBETALINGEN EN TRAINERVERGOEDINGEN.",
    paragraphs: [
      "Een geregistreerde terugbetalingsopdracht is nog geen bevestiging dat het bedrag al is teruggestort. Terugbetalingen worden via de betaaldienst verwerkt, in beginsel naar de oorspronkelijke betaalmethode. Wanneer het bedrag zichtbaar is, hangt mede af van de bank en betaalmethode.",

      "De trainervergoeding wordt berekend op basis van het vastgelegde lesbedrag na aftrek van de toepasselijke GowTrain-commissie. De door de trainer betaalde baanhuur wordt niet nog afzonderlijk door GowTrain op deze vergoeding ingehouden.",

      "De verwerking van de trainervergoeding vindt in beginsel niet eerder plaats dan 24 uur na het geplande einde van de betreffende training, mits aan de toepasselijke voorwaarden en financiële controles is voldaan.",

      "Bij een lespakket worden de trainervergoedingen per afzonderlijke training beoordeeld en verwerkt.",

      "Een relevante openstaande probleemmelding of klacht blokkeert de betreffende trainertransfer tijdelijk. Ook een terugbetaling, onzekere betaalstatus, ontbrekende verificatie of andere relevante financiële blokkade kan de verwerking tegenhouden.",

      "Bij een late spelersannulering zonder terugbetaling blijft de trainervergoeding volgens het annuleringsbeleid in beginsel verschuldigd. De toepasselijke financiële controles en eventuele afzonderlijke besluiten over klachten of terugbetalingen blijven gelden.",

      "Een Stripe-transfer naar het gekoppelde Stripe-account is niet hetzelfde als een uitbetaling naar de bankrekening van de trainer. De bankuitbetaling is daarnaast afhankelijk van de Stripe-accountstatus, het uitbetalingsschema en de verwerking door de bank.",

      "Een toekomstige training of een weergegeven verwachte vergoeding vormt nog geen garantie dat het bedrag definitief is verdiend of ontvangen.",

      "Een onzekere betalings- of terugbetalingsuitkomst wordt eerst onderzocht. Dien dezelfde betaling of terugbetaling niet opnieuw in zonder de actuele status te controleren.",
    ],
  },
  {
    number: "10",
    title: "KLACHTEN EN PROBLEMEN.",
    paragraphs: [
      "Meld een probleem met een training of boeking zo snel mogelijk via de beschikbare meldingsfunctie of via Contact.",

      "De probleemmeldingsfunctie bij een boeking is volgens de reguliere platformprocedure beschikbaar vanaf de geplande aanvang tot 24 uur na de geplande afloop van de betreffende training.",

      "Deze termijn betreft de reguliere meldingsfunctie in het platform en beperkt niet de toepasselijke wettelijke rechten om ook daarna een klacht of aanspraak kenbaar te maken.",

      "Vermeld voldoende informatie om de boeking te vinden, maar stuur geen wachtwoorden, verificatiecodes, volledige betaalgegevens of identiteitsdocumenten mee.",

      "GowTrain kan de melding onderzoeken en de betrokken partijen om aanvullende informatie vragen. Het indienen van een klacht is geen vaststelling van schuld en geeft niet automatisch recht op een terugbetaling.",

      "Tijdens de beoordeling kan de betreffende trainervergoeding tijdelijk worden tegengehouden. Na de beoordeling wordt de verdere financiële afhandeling bepaald volgens het besluit en de toepasselijke voorwaarden.",

      "Een besluit tot terugbetaling en de daadwerkelijke uitvoering daarvan zijn afzonderlijke stappen.",

      "Meldingen van ongepast gedrag of ongepaste gebruikersinhoud staan los van deze financiële klachtenprocedure en kunnen ook buiten de reguliere meldingsperiode worden ingediend.",

      "Een beoordeling door GowTrain neemt wettelijke rechten of de mogelijkheid om een geschil aan een bevoegde rechter voor te leggen niet weg.",
    ],
  },
  {
    number: "11",
    title: "ANNULERINGSBELEID EN WETTELIJKE RECHTEN.",
    paragraphs: [
      "Het annuleringsbeleid van GowTrain staat los van een eventueel wettelijk herroepingsrecht.",

      "Voor bepaalde vrijetijdsdiensten die op een specifieke datum of binnen een specifieke periode worden uitgevoerd, kan een wettelijke uitzondering op het herroepingsrecht gelden.",

      "De toepasselijkheid van deze uitzondering hangt af van de aard van de overeenkomst, de dienst en de hoedanigheid van de aanbieder. De toepasselijke informatie en rechten moeten vóór het sluiten van de overeenkomst duidelijk zijn.",

      "De voorwaarden beperken geen dwingende consumentenrechten, waaronder rechten die kunnen gelden wanneer een overeengekomen dienst niet of niet behoorlijk wordt uitgevoerd.",

      "Wanneer een training wordt aangeboden door een partij die niet als handelaar optreedt, kan de wettelijke consumentenbescherming voor overeenkomsten met handelaren op die trainingsovereenkomst niet van toepassing zijn. De wettelijke verplichtingen van GowTrain voor de eigen platformdienst blijven gelden.",
    ],
  },
  {
    number: "12",
    title: "VEILIGHEID EN AANSPRAKELIJKHEID.",
    paragraphs: [
      "De trainer is verantwoordelijk voor de veilige en zorgvuldige uitvoering van de aangeboden training. De speler houdt rekening met de eigen fysieke mogelijkheden en volgt redelijke veiligheidsinstructies op.",

      "Sportbeoefening brengt risico's met zich mee. De eigen verantwoordelijkheid van deelnemers ontslaat een trainer niet van de toepasselijke zorgplicht.",

      "Een ouder of wettelijke vertegenwoordiger die een training voor een minderjarige boekt, zorgt voor noodzakelijke toestemming en maakt waar nodig afspraken over begeleiding en toezicht.",

      "GowTrain is verantwoordelijk voor de eigen verplichtingen als platformaanbieder. De rol als tussenpersoon vormt geen algemene uitsluiting van aansprakelijkheid voor eigen tekortkomingen of onrechtmatig handelen.",

      "Of en in welke omvang een partij aansprakelijk is, wordt bepaald door de toepasselijke wet, de gemaakte afspraken en de omstandigheden van het geval.",

      "GowTrain streeft naar een beschikbaar en betrouwbaar platform, maar kan niet garanderen dat de website, app of diensten van derden altijd zonder storing werken. Een storing verandert niet automatisch bestaande boekingen of betaalverplichtingen.",
    ],
  },
  {
    number: "13",
    title: "BEPERKING OF BEËINDIGING VAN EEN ACCOUNT.",
    paragraphs: [
      "Bij een concrete aanleiding, zoals misbruik, fraude, overtreding van gedragsregels of een veiligheidsrisico, kan GowTrain noodzakelijke en proportionele maatregelen nemen.",

      "Afhankelijk van de omstandigheden kan GowTrain gebruikersinhoud beperken of verwijderen, een trainerprofiel deactiveren, functionaliteiten beperken of de toegang tot een account tijdelijk of definitief beëindigen.",

      "Waar vereist informeren we de betrokken gebruiker over de reden en de mogelijkheden om te reageren of bezwaar te maken. Voor zover onmiddellijke maatregelen noodzakelijk zijn voor de veiligheid of een wettelijke verplichting, kan vooraf informeren niet altijd mogelijk zijn.",

      "Je kunt verwijdering van je account aanvragen via de accountinstellingen in de app of via de openbare contactpagina op de website. Voor een verzoek via de website hoef je de app niet opnieuw te installeren of ingelogd te zijn.",

      "GowTrain controleert de identiteit van de aanvrager op een passende manier. Bij financiële historie, bestaande boekingen, profielfoto's of andere afhankelijkheden kan aanvullende beoordeling nodig zijn.",

      "Een accountblokkering, beëindiging of verwijderverzoek annuleert bestaande trainingen niet automatisch en start geen automatische terugbetalingen.",

      "Openstaande boekingen, rechtmatige betaalverplichtingen, lespakketten, terugbetalingen, trainervergoedingen en klachten worden afzonderlijk afgehandeld.",

      "Niet meer noodzakelijke persoonsgegevens worden verwijderd of daadwerkelijk geanonimiseerd voor zover geen geldige uitzondering geldt. De privacyverklaring beschrijft welke gegevens noodzakelijk kunnen blijven en waarom.",
    ],
  },
  {
    number: "14",
    title: "GEDRAGSREGELS EN GEBRUIKERSINHOUD.",
    paragraphs: [
      "Binnen GowTrain verwachten we dat spelers en trainers respectvol, eerlijk en sportief met elkaar omgaan.",

      "Deze gedragsregels gelden voor chatberichten, beoordelingen, profielteksten, profielfoto's, boekingsinformatie en andere inhoud die via het platform wordt gedeeld.",

      "Het is niet toegestaan om beledigende, intimiderende, bedreigende, discriminerende, seksueel expliciete, gewelddadige of anderszins ongepaste inhoud te plaatsen of te verspreiden.",

      "Ook misleiding, fraude, ongewenste reclame, spam, het aanzetten tot haat of geweld en het in gevaar brengen van de veiligheid van andere gebruikers zijn niet toegestaan.",

      "Gebruik de chatfunctie uitsluitend voor communicatie die verband houdt met de betreffende training of boeking. Respecteer de persoonlijke grenzen en privacy van andere gebruikers.",

      "GowTrain kan bij het invoeren van chatberichten en bepaalde trainerprofielteksten automatisch controleren op ongepaste inhoud. Een automatische controle herkent niet iedere overtreding en kan soms een toegestaan bericht tegenhouden.",

      "Spelers kunnen na een daarvoor in aanmerking komende afgeronde training een beoordeling geven. Beoordelingen moeten betrekking hebben op een werkelijke eigen ervaring en mogen niet misleidend of ongepast zijn.",

      "GowTrain kan beoordelingen controleren en modereren. Openbaar weergegeven beoordelingen kunnen meetellen in de openbare trainerbeoordeling.",

      "GowTrain kan beoordelingen die in strijd zijn met deze voorwaarden verborgen houden of verwijderen. Een negatieve maar eerlijke beoordeling wordt niet uitsluitend vanwege de negatieve strekking geweigerd.",

      "Via de beschikbare meldingsmogelijkheden in de app of het contactformulier kunnen gebruikers ongepaste gesprekken, berichten, profielen, beoordelingen en ongewenst gedrag melden.",

      "Gebruikers kunnen andere deelnemers aan een boekingschat blokkeren voor verdere onderlinge chatcommunicatie. De blokkering geldt voor de gezamenlijke boekingsgesprekken en kan door de gebruiker worden opgeheven voor zover het de eigen blokkering betreft.",

      "Een blokkering of gedragsmelding leidt niet automatisch tot annulering van bestaande trainingen, terugbetaling, blokkering van trainervergoedingen of het vervallen van financiële verplichtingen.",

      "GowTrain beoordeelt meldingen en kan passende maatregelen treffen. De betrokken gebruiker kan via Contact om toelichting of herbeoordeling vragen.",

      "Plaats uitsluitend foto's, teksten, afbeeldingen en andere inhoud die je rechtmatig mag gebruiken. Maak geen inbreuk op de privacy, intellectuele eigendomsrechten of andere rechten van derden.",

      "Voor zover noodzakelijk voor de uitvoering van de platformdienst verleen je GowTrain het niet-exclusieve recht om de door jou aangeleverde inhoud daarvoor technisch te verwerken, te tonen en beschikbaar te stellen. Je draagt daarmee niet automatisch het eigendom van je inhoud over.",

      "De rechten op de software, vormgeving, teksten, logo's en overige platformonderdelen behoren toe aan de betreffende rechthebbenden. Wettelijk toegestaan gebruik blijft mogelijk.",
    ],
  },
  {
    number: "15",
    title: "WIJZIGINGEN EN TOEPASSELIJK RECHT.",
    paragraphs: [
      "GowTrain kan deze voorwaarden wijzigen wanneer daarvoor een geldige aanleiding bestaat, zoals wijzigingen in de dienstverlening, technische inrichting of toepasselijke wetgeving.",

      "Belangrijke wijzigingen worden passend en waar vereist vooraf aangekondigd. Waar noodzakelijk vragen we instemming of bieden we de wettelijk vereiste mogelijkheid tot beëindiging.",

      "Een nieuwe versie verandert niet automatisch met terugwerkende kracht de prijs of annuleringsafspraken van reeds bevestigde boekingen.",

      "Op de dienstverlening van GowTrain is Nederlands recht van toepassing. Deze rechtskeuze ontneemt consumenten niet de bescherming van dwingende bepalingen die zonder deze rechtskeuze op hen van toepassing zouden zijn.",

      "Dit geldt ook voor gebruikers in België voor zover zij aanspraak hebben op toepasselijke dwingende consumentenbescherming.",

      "Geschillen kunnen worden voorgelegd aan de rechter die volgens de toepasselijke regels bevoegd is.",
    ],
  },
];

export default function VoorwaardenPage() {
  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <section className="relative flex-1 overflow-hidden py-12 sm:py-16 lg:py-20">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 -top-16 select-none font-display text-[15rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[24rem] lg:text-[32rem]"
        >
          TERMS
        </div>

        <div className="relative mx-auto max-w-5xl px-5 sm:px-8">
          <div className="border-b-2 border-white/20 pb-8">
            <p className="font-display text-lg text-[#FF4B3E]">
              GOWTRAIN · AFSPRAKEN
            </p>

            <h1 className="mt-3 font-display text-6xl leading-[0.83] sm:text-7xl lg:text-8xl">
              ALGEMENE
              <br />
              VOORWAARDEN.
            </h1>

            <p className="mt-7 max-w-3xl text-lg leading-relaxed text-[#D7D9DA] sm:text-xl">
              Afspraken over de website en app, trainingen,
              betalingen, annuleringen en ondersteuning.
              Voor spelers, trainers en GowTrain.
            </p>

            <p className="mt-5 font-display text-sm text-[#D6FF3F]">
              LAATST BIJGEWERKT: {lastUpdated.toUpperCase()}
            </p>
          </div>

          {isDraft && (
            <aside className="mt-8 border-2 border-[#FF4B3E] bg-white/5 p-5">
              <h2 className="font-display text-xl text-[#FF8A80]">
                CONCEPT · NOG NIET DEFINITIEF
              </h2>

              <p className="mt-3 text-sm leading-relaxed text-[#D7D9DA]">
                Deze voorwaarden zijn voorbereid voor de
                eerste publicatie van GowTrain in Nederland
                en België. De bedrijfsgegevens, juridische
                beoordeling en aansluiting op de definitieve
                dienstverlening moeten nog worden afgerond.
              </p>
            </aside>
          )}

          <div className="mt-10 border-2 border-white bg-white p-3 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E]">
            <div className="bg-[#14171A] p-5 text-white sm:p-8 lg:p-10">
              <div className="space-y-12">
                <section>
                  <p className="font-display text-lg text-[#FF4B3E]">
                    01 / ONDERNEMING EN CONTACT
                  </p>

                  <h2 className="mt-3 font-display text-3xl leading-tight text-[#D6FF3F] sm:text-4xl">
                    GOWTRAIN.
                  </h2>

                  <p className="mt-5 leading-relaxed text-[#D7D9DA]">
                    Deze voorwaarden beschrijven het gebruik
                    van GowTrain en de afspraken die bij de
                    platformdienst en de aangeboden trainingen
                    horen. Aanvullende aanbodspecifieke afspraken
                    moeten vóór het boeken duidelijk worden
                    meegedeeld.
                  </p>

                  <div className="mt-6 space-y-2 border-l-2 border-[#D6FF3F] pl-5 text-sm leading-relaxed text-[#B9BEC2]">
                    <p>
                      <strong className="text-white">
                        Onderneming:
                      </strong>{" "}
                      {organisation.legalName}
                    </p>

                    <p>
                      <strong className="text-white">
                        Handelsnaam:
                      </strong>{" "}
                      {organisation.tradeName}
                    </p>

                    <p>
                      <strong className="text-white">
                        Adres:
                      </strong>{" "}
                      {organisation.address}
                    </p>

                    <p>
                      <strong className="text-white">
                        KvK-nummer:
                      </strong>{" "}
                      {organisation.chamberOfCommerce}
                    </p>

                    <p>
                      <strong className="text-white">
                        Rechtsvorm:
                      </strong>{" "}
                      {organisation.legalForm}
                    </p>

                    <p>
                      <strong className="text-white">
                        Btw-identificatienummer:
                      </strong>{" "}
                      {organisation.vatId}
                    </p>

                    <p>
                      <strong className="text-white">
                        E-mailadres:
                      </strong>{" "}
                      <span className="break-all">
                        {organisation.supportEmail}
                      </span>
                    </p>

                    <p>
                      <strong className="text-white">
                        Telefoon:
                      </strong>{" "}
                      {organisation.phone}
                    </p>

                    <p>
                      <strong className="text-white">
                        Contact:
                      </strong>{" "}
                      <Link
                        href="/support"
                        className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                      >
                        Contactformulier
                      </Link>
                      , ook zonder login bereikbaar.
                    </p>
                  </div>
                </section>

                {sections.map((section) => (
                  <section key={section.number}>
                    <p className="font-display text-lg text-[#FF4B3E]">
                      {section.number} / VOORWAARDEN
                    </p>

                    <h2 className="mt-3 font-display text-3xl leading-tight text-[#D6FF3F] sm:text-4xl">
                      {section.title}
                    </h2>

                    <div className="mt-5 space-y-4">
                      {section.paragraphs.map((paragraph) => (
                        <p
                          key={paragraph}
                          className="leading-relaxed text-[#D7D9DA]"
                        >
                          {paragraph}
                        </p>
                      ))}

                      {section.number === "13" && (
                        <p>
                          <Link
                            href="/support#account-verwijderen"
                            className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                          >
                            Accountverwijdering aanvragen
                          </Link>
                        </p>
                      )}

                      {section.number === "14" && (
                        <p>
                          <Link
                            href="/support"
                            className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                          >
                            Ongepast gedrag of inhoud melden
                          </Link>
                        </p>
                      )}
                    </div>
                  </section>
                ))}

                <section className="border-t-2 border-white/20 pt-8">
                  <h2 className="font-display text-3xl text-[#D6FF3F]">
                    PRIVACY EN VRAGEN.
                  </h2>

                  <p className="mt-4 leading-relaxed text-[#B9BEC2]">
                    In onze{" "}
                    <Link
                      href="/privacy"
                      className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                    >
                      privacyverklaring
                    </Link>{" "}
                    lees je hoe we persoonsgegevens verwerken
                    en welke rechten je hebt.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#B9BEC2]">
                    Heb je vragen over een boeking, deze
                    voorwaarden of je account? Gebruik{" "}
                    <Link
                      href="/support"
                      className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                    >
                      Contact
                    </Link>{" "}
                    op de website of in de app.
                  </p>
                </section>
              </div>
            </div>
          </div>

          <div className="mt-10 flex flex-col justify-between gap-5 border-t-2 border-white/20 pt-8 sm:flex-row sm:items-center">
            <p className="font-display text-2xl">
              VRAGEN OVER DE AFSPRAKEN?
            </p>

            <Link
              href="/support"
              className="inline-flex w-fit items-center gap-3 bg-[#FF4B3E] px-6 py-4 font-display text-lg text-white transition hover:bg-[#D6FF3F] hover:!text-[#14171A]"
            >
              NEEM CONTACT OP
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>

      <SiteFooter showAppBadges={false} />
    </main>
  );
}