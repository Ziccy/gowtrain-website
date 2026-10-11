/*
 * Alleen expliciet bekende foutdetails doorgeven.
 * Geen willekeurige database-details of persoonsgegevens
 * opnemen in het API-antwoord.
 */

const RESERVATION_REASON_STATES = {
  GOWTRAIN_CONNECT_TRAINER_USER_REQUIRED: "P0001",
  GOWTRAIN_CONNECT_TRAINER_MISSING: "P0001",
  GOWTRAIN_CONNECT_ONBOARDING_FORBIDDEN: "42501",
  GOWTRAIN_CONNECT_EXISTING_LINK_INVALID: "P0001",
  GOWTRAIN_CONNECT_ATTEMPT_CONTEXT_MISMATCH: "P0001",
  GOWTRAIN_CONNECT_LEGACY_ATTEMPT_EXISTS: "P0001",
  GOWTRAIN_CONNECT_TRAINER_LINK_MISSING: "P0001",
  GOWTRAIN_CONNECT_EMAIL_MISSING: "P0001",
  GOWTRAIN_CONNECT_COUNTRY_INVALID: "P0001",
  GOWTRAIN_CONNECT_NAME_MISSING: "P0001",

  // Bestaande gedeelde accountverwijderingscontrole.
  GOWTRAIN_ACCOUNT_CHECK_INVALID: "22023",
  GOWTRAIN_ACCOUNT_ID_MISSING: "22023",
  GOWTRAIN_ACCOUNT_CHECK_UNAVAILABLE: "55000",
  GOWTRAIN_ACCOUNT_DELETION_IN_PROGRESS: "55000",
} as const;

export function connectReservationReasonCode(error: {
  code: string;
  details?: unknown;
}): string | undefined {
  if (
    typeof error.details !== "string" ||
    !Object.prototype.hasOwnProperty.call(
      RESERVATION_REASON_STATES,
      error.details
    )
  ) {
    return undefined;
  }

  const reason =
    error.details as keyof typeof RESERVATION_REASON_STATES;

  return error.code === RESERVATION_REASON_STATES[reason]
    ? reason
    : undefined;
}