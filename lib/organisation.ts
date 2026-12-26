/*
 * GOWTRAIN - LIVE-125-B
 *
 * Centrale openbare organisatiegegevens.
 *
 * Uitsluitend gegevens opnemen die daadwerkelijk
 * voor openbare publicatie zijn bedoeld.
 *
 * Geen wachtwoorden, API-sleutels, bankgegevens
 * of andere geheime configuratie opnemen.
 */

export const organisation = {
  platformName: "GowTrain",

  appName: "GowTrain!",

  tradeName: "GowTrain",

  legalForm: "Eenmanszaak",

  legalName: "[OFFICIËLE NAAM NOG INVULLEN]",

  address: "[VESTIGINGS- EN CONTACTADRES NOG INVULLEN]",

  chamberOfCommerce: "[KVK-NUMMER NOG INVULLEN]",

  vatId: "[BTW-IDENTIFICATIENUMMER NOG INVULLEN]",

  phone: "[ZAKELIJK TELEFOONNUMMER NOG INVULLEN]",

  generalEmail: "[ALGEMEEN E-MAILADRES NOG INSTELLEN]",

  supportEmail: "[SUPPORTADRES NOG INSTELLEN]",

  privacyEmail: "[PRIVACYADRES NOG INSTELLEN]",

  mailboxProvider: "[MAILBOXPROVIDER NOG INSTELLEN]",

  website: "https://www.gowtrain.com",

  supportUrl: "https://www.gowtrain.com/support",

  privacyUrl: "https://www.gowtrain.com/privacy",

  termsUrl: "https://www.gowtrain.com/voorwaarden",

  deletionUrl:
    "https://www.gowtrain.com/support#account-verwijderen",

  supabaseRegion: "Ierland (Europese Unie)",

  initialMarkets: ["Nederland", "België"],
} as const;

/*
 * Deze controle bevestigt alleen of de noodzakelijke
 * invulvelden zijn ingevuld.
 *
 * Geen inhoudelijke of juridische goedkeuring.
 */

function hasPublicValue(value: string): boolean {
  return (
    value.trim().length > 0 &&
    !value.includes("[") &&
    !value.includes("]")
  );
}

export const organisationDetailsComplete = [
  organisation.legalName,
  organisation.tradeName,
  organisation.address,
  organisation.chamberOfCommerce,
  organisation.vatId,
  organisation.phone,
  organisation.generalEmail,
  organisation.supportEmail,
  organisation.privacyEmail,
  organisation.mailboxProvider,
].every(hasPublicValue);

/*
 * Alleen handmatig vrijgeven na de afzonderlijke
 * inhoudelijke, operationele en juridische controles.
 */

export const legalPublication = {
  termsApproved: false,
  privacyApproved: false,
  cookiesApproved: false,
} as const;
