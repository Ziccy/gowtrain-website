import Link from "next/link";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

import {
  legalPublication,
  organisation,
  organisationDetailsComplete,
} from "@/lib/organisation";

/*
 * GOWTRAIN - LIVE-125-C
 *
 * Publicatie uitsluitend na controle van de daadwerkelijke
 * verwerking, bewaartermijnen en leveranciersafspraken.
 */

const lastUpdated = "26 december 2026";

const isDraft =
  !organisationDetailsComplete ||
  !legalPublication.privacyApproved;

const sections = [
  {
    number: "02",
    title: "WELKE GEGEVENS VERWERKEN WE?",
    paragraphs: [
      "Welke gegevens we verwerken, hangt af van hoe je de website en de mobiele app van GowTrain gebruikt. We verwerken gegevens die je zelf verstrekt en gegevens die ontstaan bij het gebruik van onze dienstverlening.",

      "Niet iedere gebruiker verstrekt dezelfde gegevens. Voor het bekijken van het aanbod, boeken van trainingen en aanbieden van trainingen kunnen verschillende gegevens nodig zijn.",
    ],
    items: [
      [
        "Accounts en authenticatie",
        "Naam, e-mailadres, accountrol, verificatiestatus en gegevens die nodig zijn voor toegang, authenticatie en beveiliging van je account. Wachtwoorden worden via onze authenticatiedienst gecontroleerd.",
      ],
      [
        "Trainerprofielen en trainingsaanbod",
        "Naam, initialen, profielfoto, biografie, sport, specialisaties, werkgebied, tarieven, beschikbaarheid, lespakketten, beoordelingsstatus en andere noodzakelijke profielgegevens. Gegevens die onderdeel zijn van een gepubliceerd trainerprofiel kunnen zichtbaar zijn voor bezoekers en gebruikers.",
      ],
      [
        "Locatie en zoeken in de omgeving",
        "Wanneer je de locatiefunctie gebruikt en daarvoor toegang geeft, kan de mobiele app je actuele geografische positie en een indicatie van de nauwkeurigheid opvragen. We gebruiken deze informatie om trainers en trainingslocaties in de omgeving te kunnen tonen. De zoekfunctie vraagt geen voortdurende achtergrondlocatie aan. Je kunt locatietoegang via de instellingen van je apparaat aanpassen.",
      ],
      [
        "Werkgebied van trainers",
        "Voor het aanbieden en vinden van trainingen kunnen we onder meer plaats, provincie, land, werkgebied, geografische coördinaten en gegevens van trainingslocaties verwerken.",
      ],
      [
        "Boekingen en lespakketten",
        "De gekozen trainer, sport, locatie, trainingsmomenten, deelnemersaantal, boekingsstatus, contactgegevens van de boeker, pakketgegevens, reserveringen, annuleringen en noodzakelijke informatie voor de uitvoering van de training.",
      ],
      [
        "Betalingen en terugbetalingen",
        "Bedragen, valuta, betaalstatussen, transactiereferenties, commissieafspraken, terugbetalingen, trainervergoedingen, transferregistraties en gegevens over Stripe-koppelingen. Stripe verwerkt daarnaast de gegevens die nodig zijn voor zijn betaaldiensten, identificatie en eventuele verificatiecontroles.",
      ],
      [
        "Chatberichten en communicatie",
        "Berichten die spelers en trainers via de boekingschat versturen, informatie over de afzender, de bijbehorende boeking, verzendmomenten en leesregistraties.",
      ],
      [
        "Reviews en beoordelingen",
        "Beoordelingsscores, eventuele toelichtingen, de bijbehorende training en de gegevens die nodig zijn voor beoordeling, publicatie en moderatie. Gepubliceerde beoordelingen kunnen bijdragen aan de weergegeven trainerbeoordeling.",
      ],
      [
        "Gebruikersblokkeringen en veiligheid",
        "Technische accountreferenties die nodig zijn om een door een gebruiker ingestelde chatblokkering te registreren, toe te passen en eventueel weer op te heffen.",
      ],
      [
        "Gedragsmeldingen en inhoudsmoderatie",
        "Meldingen over gesprekken, afzonderlijke berichten, profielen, beoordelingen en ander ongewenst gedrag. Daarbij kunnen we technische referenties, de toelichting van de melder en noodzakelijke gegevens voor onderzoek en opvolging verwerken.",
      ],
      [
        "Pushnotificaties en toestelregistraties",
        "Wanneer je pushnotificaties gebruikt, kunnen we een technisch pushtoken, het apparaatplatform, de gekoppelde accountreferentie, notificatievoorkeuren en gegevens over verzending, aflevering en technische foutmeldingen verwerken.",
      ],
      [
        "Ondersteuning en klachten",
        "Het ingevulde e-mailadres, onderwerp, bericht, onze correspondentie en de noodzakelijke gegevens over vragen, klachten, boekingen, betalingen en geschillen.",
      ],
      [
        "Privacy- en verwijderverzoeken",
        "Het verzoek, noodzakelijke identiteitscontrole, uitvoerstatussen, opvolgafspraken, technische referenties en registraties van beheer- en herstelacties. Voor het raadplegen van de verwijderstatus kan een statusbewijs worden uitgegeven waarvan op de server een hash wordt bewaard.",
      ],
      [
        "Technisch gebruik en beveiliging",
        "Technische gegevens die bij hosting, authenticatie, foutafhandeling en beveiliging ontstaan, zoals IP-adressen, aanvraaggegevens en foutregistraties. Voor begrenzing van het contactformulier gebruiken we onder meer een inzendnummer en een met een geheime sleutel gehashte versie van het ingevulde e-mailadres.",
      ],
    ],
  },
  {
    number: "03",
    title: "WAARVOOR EN OP WELKE GRONDSLAG?",
    paragraphs: [
      "We verwerken persoonsgegevens voor specifieke doelen. De toepasselijke rechtsgrond hangt af van de verwerking en jouw relatie met GowTrain.",

      "Gegevens die noodzakelijk zijn voor een account, boeking, betaling of wettelijke verplichting moeten beschikbaar zijn om de betreffende dienst te kunnen uitvoeren. Zonder deze gegevens kunnen bepaalde functies niet worden aangeboden. Optionele apparaatfuncties kun je afzonderlijk beheren.",
    ],
    items: [
      [
        "Uitvoering van de dienstverlening",
        "Voor accountbeheer, trainerprofielen, het aanbieden en boeken van trainingen, betalingen en noodzakelijke communicatie verwerken we gegevens voor het uitvoeren van een overeenkomst of voor stappen op jouw verzoek voorafgaand daaraan.",
      ],
      [
        "Vragen beantwoorden",
        "Vragen over een bestaande of beoogde overeenkomst behandelen we voor de uitvoering of voorbereiding daarvan. Andere gewone contactvragen behandelen we vanuit ons gerechtvaardigde belang om bereikbaar te zijn en ondersteuning te bieden.",
      ],
      [
        "Locatie en optionele apparaatfuncties",
        "Voor optionele functies zoals het opvragen van je actuele locatie vragen we waar nodig vooraf toestemming. Je kunt apparaatmachtigingen via de instellingen van je telefoon wijzigen. De toestemming voor een apparaatfunctie geeft geen toestemming voor ongerelateerde verwerking.",
      ],
      [
        "Notificaties en herinneringen",
        "We gebruiken notificaties om je te informeren over bijvoorbeeld boekingen, annuleringen, chatberichten en trainingsherinneringen. De verwerking berust afhankelijk van het doel op de uitvoering van onze dienstverlening, toestemming waar vereist of een gerechtvaardigd belang. Je kunt de beschikbare voorkeuren en apparaatmachtigingen aanpassen.",
      ],
      [
        "Beoordelingen en kwaliteit",
        "We verwerken beoordelingen voor het verzamelen van ervaringen met uitgevoerde trainingen, het informeren van gebruikers en het bewaken van de kwaliteit van het platform. Daarbij houden we rekening met de toepasselijke rechtsgrond en de belangen van de betrokken gebruikers.",
      ],
      [
        "Veiligheid en moderatie",
        "Voor het voorkomen en onderzoeken van misbruik, het beschermen van gebruikers, het toepassen van chatblokkeringen en het beoordelen van gedragsmeldingen kunnen we gegevens verwerken op basis van ons gerechtvaardigde belang bij een veilig en betrouwbaar platform en, waar van toepassing, wettelijke verplichtingen.",
      ],
      [
        "Technische beveiliging en geschillen",
        "We gebruiken noodzakelijke gegevens voor beveiliging, het oplossen van technische fouten en het behandelen of onderbouwen van geschillen. Bij verwerking op basis van gerechtvaardigd belang wegen we onze belangen af tegen jouw rechten en beperken we de verwerking tot wat noodzakelijk is.",
      ],
      [
        "Wettelijke verplichtingen",
        "Waar de wet dit vereist, verwerken of bewaren we gegevens voor bijvoorbeeld financiële administratie, fiscale verplichtingen en de behandeling van verzoeken over privacyrechten.",
      ],
      [
        "Toestemming",
        "Als een verwerking toestemming vereist, vragen we die afzonderlijk voordat we ermee beginnen. Je kunt gegeven toestemming intrekken. Dat verandert niet de rechtmatigheid van verwerking die vóór het intrekken plaatsvond.",
      ],
    ],
  },
  {
    number: "04",
    title: "MET WIE DELEN WE GEGEVENS?",
    paragraphs: [
      "We delen gegevens met de betrokken trainer of speler voor zover dat nodig is voor de training, boeking, communicatie of afhandeling van een probleem. We publiceren geen volledige boekings- of contactdossiers.",

      "Een trainer kan voor de eigen verwerking van noodzakelijke klant- en administratiegegevens zelfstandig verantwoordelijk zijn. Verwijdering bij GowTrain verwijdert niet automatisch gegevens die een trainer rechtmatig in een eigen administratie bewaart.",

      "We gebruiken dienstverleners voor onze technische dienstverlening. De precieze rol van een dienstverlener hangt af van de betreffende verwerking. Niet iedere leverancier verwerkt alle gegevens uitsluitend namens GowTrain.",

      "We kunnen gegevens delen als een wettelijke verplichting dat vereist of als dit noodzakelijk en rechtmatig is voor het vaststellen, uitoefenen of verdedigen van rechtsvorderingen. GowTrain verkoopt je persoonsgegevens niet.",
    ],
    items: [
      [
        "Supabase",
        `Voor database, authenticatie, bestandsopslag en backendfuncties. De ingestelde projectregio voor onze database is ${organisation.supabaseRegion}.`,
      ],
      [
        "Vercel",
        "Voor hosting van de website, het uitvoeren van serverroutes en bijbehorende technische en beveiligingsprocessen.",
      ],
      [
        "Resend",
        "Voor de verzending van transactionele platformmails, boekingsinformatie en communicatie vanuit het contactformulier.",
      ],
      [
        "Stripe en Stripe Connect",
        "Voor betalingen, terugbetalingen, koppeling en verificatie van trainers en verwerking van trainervergoedingen. Stripe kan voor onderdelen van de dienstverlening zelfstandig verwerkingsverantwoordelijke zijn. Daarvoor geldt ook de privacyinformatie van Stripe.",
      ],
      [
        "Expo Push Service",
        "Voor het technisch doorgeven van pushnotificaties aan de notificatiediensten van het betreffende apparaatplatform. Hierbij kunnen toestelregistraties, notificatiegegevens en technische afleveringsinformatie worden verwerkt.",
      ],
      [
        "Google Firebase Cloud Messaging",
        "Voor de technische aflevering van pushnotificaties op Android-apparaten wanneer deze functie wordt gebruikt.",
      ],
      [
        "Apple Push Notification service",
        "Voor de technische aflevering van pushnotificaties op Apple-apparaten wanneer deze functie wordt gebruikt.",
      ],
      [
        "Ontvangende mailprovider",
        `Contactberichten en antwoorden worden ook verwerkt in onze supportmailbox. De betreffende provider is: ${organisation.mailboxProvider}.`,
      ],
    ],
  },
  {
    number: "05",
    title: "HOELANG BEWAREN WE GEGEVENS?",
    paragraphs: [
      "We bewaren gegevens niet langer dan noodzakelijk voor het betreffende doel of gedurende de toepasselijke wettelijke bewaartermijn. Niet alle gegevens hebben dezelfde bewaartermijn.",

      "Wanneer langere bewaring noodzakelijk is, beperken we die tot de relevante gegevens en het noodzakelijke doel. Een beëindigd account is geen reden om alle bijbehorende gegevens onbeperkt te bewaren.",
    ],
    items: [
      [
        "Account- en profielgegevens",
        "Tijdens het gebruik van je account en daarna voor zover noodzakelijk voor de afhandeling van een verwijderverzoek, openstaande verplichtingen of een andere geldige grondslag.",
      ],
      [
        "Trainerprofielen en profielfoto's",
        "Zolang nodig voor het aanbieden en beheren van het trainerprofiel. Bij beëindiging of verwijdering worden niet meer noodzakelijke profielgegevens en bijbehorende bestanden meegenomen in de gegevensopruiming.",
      ],
      [
        "Zoeklocatie",
        "De actuele locatie wordt gebruikt voor de gevraagde zoekfunctionaliteit. De mobiele locatiefunctie houdt zelf geen voortdurende locatiegeschiedenis bij. Gegevens over trainingslocaties en het werkgebied van trainers vallen onder afzonderlijke profiel- en boekingsgegevens.",
      ],
      [
        "Chatberichten en leesregistraties",
        "Zolang noodzakelijk voor communicatie over de training, het kunnen teruglezen van relevante afspraken en de behandeling van eventuele klachten, geschillen of veiligheidsmeldingen. Niet meer noodzakelijke gegevens vallen onder de toepasselijke opschoning en accountverwijdering.",
      ],
      [
        "Reviews en beoordelingen",
        "Zolang noodzakelijk voor het publiceren en beheren van relevante trainingservaringen, kwaliteitsbewaking en moderatie. Bij accountverwijdering beoordelen we de gekoppelde beoordeling en bijbehorende persoonsgegevens voor verwijdering of daadwerkelijke anonimisering.",
      ],
      [
        "Gebruikersblokkeringen",
        "Zolang een gebruikersblokkering van kracht is en de bijbehorende registratie noodzakelijk is om de blokkering toe te passen. Eventuele afzonderlijke veiligheidsmeldingen kunnen een eigen bewaardoel hebben.",
      ],
      [
        "Gedragsmeldingen en geschillen",
        "Gedurende de behandeling en daarna uitsluitend zolang noodzakelijk om maatregelen te onderbouwen, herhaald misbruik te voorkomen of rechtsvorderingen te behandelen. We beperken bewaring tot informatie die hiervoor relevant blijft.",
      ],
      [
        "Pushtokens en notificatiegegevens",
        "Toestelregistraties worden gebruikt zolang deze nodig zijn voor de betreffende notificatiefuncties. Technische afleveringsregistraties kunnen daarnaast tijdelijk noodzakelijk zijn voor verzending, foutafhandeling en controle. Bij afmelding en accountverwijdering moeten niet meer noodzakelijke registraties worden opgeruimd.",
      ],
      [
        "Gewone contactcorrespondentie",
        "We verwijderen gewone contactcorrespondentie binnen drie maanden nadat de vraag is afgehandeld. Als een bericht onderdeel is van een boekingsgeschil, financiële administratie of privacyverzoek, bewaren we alleen de daarvoor noodzakelijke gegevens volgens het bijbehorende doel en bewaarbeleid.",
      ],
      [
        "Technische registratie van contactinzendingen",
        "De afzonderlijke technische supportregistratie bevat geen berichtinhoud. Registraties ouder dan 48 uur worden bij een volgende aanvraag opgeruimd. Bij afwezigheid van nieuwe aanvragen kan deze metadata langer blijven staan. Deze opschoning verwijdert geen e-mails bij de maildienst of in de ontvangende mailbox.",
      ],
      [
        "Boekingen en financiële administratie",
        "Gegevens die behoren tot de Nederlandse fiscaal verplichte basisadministratie bewaren we in beginsel zeven jaar volgens de toepasselijke fiscale voorschriften. Voor specifieke administratie kunnen andere wettelijke termijnen gelden. Deze bewaarplicht geldt niet automatisch voor alle profielgegevens, chatberichten of foto's.",
      ],
      [
        "Openstaande verplichtingen",
        "Gegevens over nog uit te voeren trainingen, lespakketten, betalingen, terugbetalingen en trainervergoedingen kunnen noodzakelijk blijven tot deze verplichtingen verantwoord zijn afgehandeld. Daarna beoordelen we welke gegevens nog rechtmatig moeten of mogen worden bewaard.",
      ],
      [
        "Privacyverzoeken en uitvoerregistraties",
        "Voor zover noodzakelijk om het verzoek uit te voeren, resterende werkzaamheden op te volgen en de afhandeling gedurende de daarvoor relevante verantwoordingsperiode te kunnen aantonen.",
      ],
      [
        "Statusbewijzen",
        "Een nieuw statusbewijs voor accountverwijdering is in beginsel 90 dagen geldig vanaf uitgifte. Dit is een toegangstermijn voor het raadplegen van de status en niet automatisch de verwijderdatum van de bijbehorende verzoek- of auditgegevens.",
      ],
      [
        "Maildiensten en beveiligde back-ups",
        "Verwijdering uit een actieve applicatie verwijdert niet noodzakelijk onmiddellijk alle kopieën bij een maildienst, bij een ontvanger of in beveiligde back-ups. Hiervoor gelden de toepasselijke retentie- en hersteltermijnen van de betrokken systemen en de verplichtingen die op de betreffende verwerking van toepassing zijn.",
      ],
    ],
  },
  {
    number: "06",
    title: "JE ACCOUNT VERWIJDEREN.",
    paragraphs: [
      "Je kunt als speler of trainer via de accountinstellingen van de mobiele app een verzoek tot accountverwijdering starten. Je kunt ook rechtstreeks via de openbare contactpagina van GowTrain een verzoek indienen zonder in te loggen of de app opnieuw te installeren.",

      "We controleren je identiteit op een manier die past bij het verzoek en vragen niet meer informatie dan daarvoor nodig is. Een e-mailadres dat in een openbaar formulier is ingevuld, bewijst op zichzelf niet dat de afzender de accounthouder is.",

      "Een verwijderverzoek heeft betrekking op het account en de bijbehorende persoonsgegevens, waaronder relevante profielinformatie, profielfoto's, gebruikersinhoud, toestelregistraties en andere gekoppelde persoonlijke gegevens.",

      "Eenvoudige verzoeken kunnen automatisch worden verwerkt. Bij financiële historie, openstaande verplichtingen, klachten of externe gegevens kan aanvullende handmatige beoordeling noodzakelijk zijn.",

      "Een verwijderverzoek annuleert geen trainingen en start geen automatische terugbetalingen. Bestaande rechten en verplichtingen moeten afzonderlijk worden afgehandeld.",

      "We verwijderen niet meer noodzakelijke persoonsgegevens of maken deze daadwerkelijk anoniem, behoudens toepasselijke wettelijke uitzonderingen. Gegevens die vanwege een wettelijke bewaarplicht of andere geldige grondslag noodzakelijk blijven, worden niet voor ongerelateerde doelen gebruikt.",

      "De verwijdering van een account en de afronding van alle gekoppelde gegevensverwerking kunnen verschillende stappen zijn. Wanneer aanvullende verwerking noodzakelijk is, informeren we je over de voortgang en de verwachte afhandeling.",

      "We behandelen je verzoek zonder onnodige vertraging en informeren je in beginsel binnen één maand na ontvangst over de afhandeling. Een technische wachtrij of externe taak verlengt op zichzelf geen wettelijke reactietermijn.",

      "Na bevestigde afronding informeren we je over het resultaat. Alleen het verwijderen van de app van je telefoon verwijdert je account niet.",

      "Stuur via een contactformulier nooit wachtwoorden, verificatiecodes, statusbewijzen, volledige betaalgegevens of kopieën van identiteitsdocumenten.",
    ],
    items: [],
  },
  {
    number: "07",
    title: "BEVEILIGING EN MODERATIE.",
    paragraphs: [
      "We nemen technische en organisatorische maatregelen die passen bij de verwerking en de risico's. Daarbij gebruiken we onder meer beveiligde verbindingen, toegangscontroles, server-side bevoegdheidscontroles en maatregelen tegen misbruik.",

      "Voor bepaalde gebruikersinhoud, waaronder chatberichten en trainerprofielteksten, gebruiken we een automatische tekstcontrole. Deze controle kan het opslaan van mogelijk ongepaste inhoud tegenhouden.",

      "De automatische tekstcontrole is een aanvullende veiligheidsmaatregel en beoordeelt niet iedere mogelijke vorm van ongepast gedrag. Een toegestane tekst kan soms onbedoeld worden geweigerd. Via Contact kun je hierover een vraag stellen.",

      "Gebruikers kunnen ongepaste inhoud melden en andere deelnemers aan hun boekingschat blokkeren. Daarbij verwerken we uitsluitend de gegevens die voor het toepassen en onderzoeken van de betreffende melding of blokkering noodzakelijk zijn.",

      "Een gedragsmelding is geen automatische vaststelling van een overtreding. We kunnen meldingen onderzoeken en passende maatregelen nemen. Dit staat los van de reguliere financiële klachtenprocedure.",

      "Een blokkering voor chatcommunicatie annuleert geen boekingen en wijzigt niet automatisch betalingen of trainervergoedingen.",

      "Technische beveiliging biedt geen absolute garantie tegen incidenten. We beoordelen incidenten en nemen waar nodig passende maatregelen en wettelijk vereiste vervolgstappen.",
    ],
    items: [],
  },
  {
    number: "08",
    title: "JOUW PRIVACYRECHTEN.",
    paragraphs: [
      "Onder de Algemene verordening gegevensbescherming (AVG) kun je, afhankelijk van de omstandigheden, vragen om inzage, correctie, verwijdering, beperking van verwerking en overdracht van persoonsgegevens.",

      "Je kunt bezwaar maken tegen verwerking op basis van gerechtvaardigd belang. Wanneer we gegevens verwerken op basis van toestemming, kun je deze toestemming intrekken.",

      "Voor zover de wettelijke voorwaarden daarvoor gelden, heb je ook rechten met betrekking tot uitsluitend geautomatiseerde besluitvorming die rechtsgevolgen heeft of jou anderszins in aanmerkelijke mate treft.",

      "We reageren zonder onnodige vertraging en in beginsel binnen één maand na ontvangst van je verzoek. Als de wet vanwege de complexiteit of het aantal verzoeken een verlenging toestaat, informeren we je binnen die eerste maand over de verlenging en de reden. De verlenging kan maximaal twee extra maanden bedragen.",

      "Deze rechten zijn niet in iedere situatie onbeperkt. Wanneer we een verzoek niet of niet volledig kunnen uitvoeren, leggen we uit waarom en informeren we je over de mogelijkheden om daartegen op te komen.",

      "Je mag rechtstreeks een klacht indienen bij de Autoriteit Persoonsgegevens in Nederland, de Gegevensbeschermingsautoriteit in België of een andere bevoegde privacytoezichthouder. Je hoeft daarvoor niet eerst onze eigen klachtenprocedure te doorlopen.",
    ],
    items: [],
  },
  {
    number: "09",
    title: "COOKIES, APP-OPSLAG EN MACHTIGINGEN.",
    paragraphs: [
      "De website en mobiele app gebruiken lokale opslag en vergelijkbare technieken voor functies zoals inloggen, taal- en themavoorkeuren en het bewaren van een verwijderstatusbewijs. De gebruikte techniek kan verschillen per apparaat en platform.",

      "De mobiele app kan toestemming vragen voor locatiegebruik tijdens het gebruik van de app, het selecteren van een profielfoto en het ontvangen van pushnotificaties.",

      "Een geselecteerde trainerprofielfoto wordt verwerkt om deze aan het trainerprofiel te koppelen en te kunnen tonen. Een machtiging voor het selecteren van een foto is geen toestemming om andere foto's voor ongerelateerde doeleinden te gebruiken.",

      "Je kunt de beschikbare machtigingen beheren via de instellingen van Android of iOS. Het uitschakelen daarvan kan gevolgen hebben voor de betreffende functie.",

      "Het verwijderen van lokale apparaatopslag is niet hetzelfde als het verwijderen van je account of de gegevens die voor de dienstverlening op onze systemen worden verwerkt.",

      "Deze verklaring geeft geen toestemming voor tracking of marketing. Wanneer we niet-noodzakelijke technieken inzetten waarvoor toestemming vereist is, vragen we deze toestemming vooraf afzonderlijk.",
    ],
    items: [],
  },
];

export default function PrivacyPage() {
  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <section className="relative flex-1 overflow-hidden py-12 sm:py-16 lg:py-20">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 -top-16 select-none font-display text-[15rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[24rem] lg:text-[32rem]"
        >
          PRIVACY
        </div>

        <div className="relative mx-auto max-w-5xl px-5 sm:px-8">
          <div className="border-b-2 border-white/20 pb-8">
            <p className="font-display text-lg text-[#FF4B3E]">
              GOWTRAIN · PRIVACY
            </p>

            <h1 className="mt-3 font-display text-6xl leading-[0.83] sm:text-7xl lg:text-8xl">
              PRIVACY-
              <br />
              VERKLARING.
            </h1>

            <p className="mt-7 max-w-2xl text-lg leading-relaxed text-[#D7D9DA] sm:text-xl">
              Hier lees je welke persoonsgegevens we gebruiken
              voor de website en app van GowTrain, waarom we
              dat doen en welke rechten je hebt.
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
                Deze privacyverklaring is voorbereid voor
                de website en mobiele app van GowTrain.
                De bedrijfsgegevens, mailboxprovider,
                bewaartermijnen, daadwerkelijke gegevensstromen,
                internationale verwerking en juridische
                beoordeling moeten nog definitief worden
                bevestigd.
              </p>
            </aside>
          )}

          <div className="mt-10 border-2 border-white bg-white p-3 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E]">
            <div className="bg-[#14171A] p-5 text-white sm:p-8 lg:p-10">
              <div className="space-y-12">
                <section>
                  <p className="font-display text-lg text-[#FF4B3E]">
                    01 / VERANTWOORDELIJKE
                  </p>

                  <h2 className="mt-3 font-display text-4xl leading-tight text-[#D6FF3F] sm:text-5xl">
                    WIE ZIJN WIJ?
                  </h2>

                  <p className="mt-5 leading-relaxed text-[#D7D9DA]">
                    GowTrain is een platform waarop spelers padel-
                    en tennistrainers kunnen vinden en trainingen
                    kunnen boeken. Trainers beheren er hun profiel,
                    aanbod en boekingen.
                  </p>

                  <div className="mt-6 space-y-2 border-l-2 border-[#D6FF3F] pl-5 text-sm leading-relaxed text-[#B9BEC2]">
                    <p>
                      <strong className="text-white">
                        Verwerkingsverantwoordelijke:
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
                        KvK:
                      </strong>{" "}
                      {organisation.chamberOfCommerce}
                    </p>

                    <p>
                      <strong className="text-white">
                        Privacycontact:
                      </strong>{" "}
                      <span className="break-all">
                        {organisation.privacyEmail}
                      </span>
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
                      . Dit is ook zonder login bereikbaar.
                    </p>
                  </div>
                </section>

                {sections.map((section) => (
                  <section key={section.number}>
                    <p className="font-display text-lg text-[#FF4B3E]">
                      {section.number} / PRIVACY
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
                    </div>

                    {section.items.length > 0 && (
                      <dl className="mt-6 space-y-5">
                        {section.items.map(([title, description]) => (
                          <div
                            key={title}
                            className="border-l-2 border-white/30 pl-5"
                          >
                            <dt className="font-semibold text-white">
                              {title}
                            </dt>
                            <dd className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                              {description}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {section.number === "06" && (
                      <div className="mt-6">
                        <Link
                          href="/support#account-verwijderen"
                          className="inline-flex min-h-11 items-center gap-3 bg-[#D6FF3F] px-5 py-3 font-display text-base text-[#14171A] transition hover:bg-white"
                        >
                          ACCOUNTVERWIJDERING AANVRAGEN
                          <span aria-hidden="true">→</span>
                        </Link>
                      </div>
                    )}

                    {section.number === "08" && (
                      <div className="mt-6 space-y-3 text-sm">
                        <p>
                          <Link
                            href="/support"
                            className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                          >
                            Dien een privacyverzoek in via Contact
                          </Link>
                        </p>

                        <p>
                          <a
                            href="https://www.autoriteitpersoonsgegevens.nl"
                            className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                          >
                            Naar de Autoriteit Persoonsgegevens
                          </a>
                        </p>
                      </div>
                    )}

                    {section.number === "08" && (
                      <p className="mt-3 text-sm">
                        <a
                          href="https://www.gegevensbeschermingsautoriteit.be"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                        >
                          Naar de Belgische Gegevensbeschermingsautoriteit
                        </a>
                      </p>
                    )}

                    {section.number === "09" && (
                      <p className="mt-5 text-sm">
                        <Link
                          href="/cookies"
                          className="text-[#D6FF3F] underline underline-offset-4 hover:text-white"
                        >
                          Lees het cookiebeleid
                        </Link>
                      </p>
                    )}
                  </section>
                ))}

                <section>
                  <p className="font-display text-lg text-[#FF4B3E]">
                    10 / INTERNATIONALE VERWERKING
                  </p>

                  <h2 className="mt-3 font-display text-3xl leading-tight text-[#D6FF3F] sm:text-4xl">
                    LOCATIES EN WAARBORGEN.
                  </h2>

                  <p className="mt-5 leading-relaxed text-[#D7D9DA]">
                    De door ons ingestelde Supabase-projectregio
                    voor de database bevindt zich in{" "}
                    <strong className="text-white">
                      {organisation.supabaseRegion}
                    </strong>.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    De locaties waar andere gegevens worden
                    verwerkt hangen af van de gebruikte diensten,
                    regio-instellingen en betrokken
                    subverwerkers. Een Europese opslagregio
                    sluit toegang of verdere verwerking buiten
                    de Europese Economische Ruimte niet
                    automatisch uit.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    Voor doorgifte van persoonsgegevens buiten
                    de Europese Economische Ruimte is een
                    geldige doorgiftegrond vereist. Afhankelijk
                    van de situatie kan dit bijvoorbeeld een
                    toepasselijk adequaatheidsbesluit of het
                    gebruik van standaardcontractbepalingen
                    met noodzakelijke aanvullende waarborgen
                    zijn.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    Je kunt via ons privacycontact informatie
                    vragen over de toepasselijke waarborgen
                    en hoe je daarvan een kopie kunt verkrijgen.
                  </p>

                  {isDraft && (
                    <p className="mt-4 border-l-2 border-[#FF4B3E] pl-4 text-sm leading-relaxed text-[#B9BEC2]">
                      De actuele verwerkingslocaties, relevante
                      internationale doorgiften en toepasselijke
                      waarborgen van onze dienstverleners moeten
                      nog definitief worden gecontroleerd.
                    </p>
                  )}
                </section>

                <section>
                  <p className="font-display text-lg text-[#FF4B3E]">
                    11 / MINDERJARIGE DEELNEMERS
                  </p>

                  <h2 className="mt-3 font-display text-3xl leading-tight text-[#D6FF3F] sm:text-4xl">
                    OUDERS EN VERTEGENWOORDIGERS.
                  </h2>

                  <p className="mt-5 leading-relaxed text-[#D7D9DA]">
                    Het zelfstandig aanmaken van een
                    GowTrain-account en het zelfstandig
                    boeken of aanbieden van trainingen is
                    uitsluitend bedoeld voor personen van
                    18 jaar en ouder.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    Een ouder of wettelijke vertegenwoordiger
                    kan via het eigen account een training
                    boeken voor een minderjarige deelnemer,
                    voor zover de training daarvoor geschikt is.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    Wanneer daarbij informatie over een
                    minderjarige wordt verstrekt, vragen we
                    alleen gegevens te delen die noodzakelijk
                    zijn voor de betreffende training. Deel
                    geen onnodige identificatiegegevens,
                    medische informatie of andere gevoelige
                    gegevens via de chat of het contactformulier.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#D7D9DA]">
                    Vermoed je dat een minderjarige zelfstandig
                    een account heeft aangemaakt of dat
                    persoonsgegevens van een minderjarige
                    onjuist worden verwerkt? Neem dan contact
                    met ons op zodat we dit kunnen onderzoeken.
                  </p>
                </section>

                <section className="border-t-2 border-white/20 pt-8">
                  <h2 className="font-display text-3xl text-[#D6FF3F]">
CONTACT EN WIJZIGINGEN.
                  </h2>

                  <p className="mt-4 leading-relaxed text-[#B9BEC2]">
                    Heb je een vraag over deze verklaring of de
                    verwerking van je gegevens? Gebruik het
                    contactformulier op de website of Contact
                    in de app.
                  </p>

                  <p className="mt-4 leading-relaxed text-[#B9BEC2]">
                    We kunnen deze verklaring aanpassen wanneer
                    onze dienstverlening of de toepasselijke
                    regels veranderen. De actuele versie en
                    wijzigingsdatum staan op deze pagina.
                    Waar nodig informeren we je afzonderlijk
                    over belangrijke wijzigingen.
                  </p>
                </section>
              </div>
            </div>
          </div>

          <div className="mt-10 flex flex-col justify-between gap-5 border-t-2 border-white/20 pt-8 sm:flex-row sm:items-center">
            <p className="font-display text-2xl">
              EEN VRAAG OVER JE GEGEVENS?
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