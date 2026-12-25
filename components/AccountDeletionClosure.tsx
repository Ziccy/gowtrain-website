"use client";

import { useEffect, useRef, useState } from "react";

import { supabase } from "@/lib/supabase-browser";

/*
 * GOWTRAIN_CLOSURE_FINAL_V1
 *
 * LIVE-120 / LIVE-122
 *
 * Administratieve afronding van lokaal verwijderde
 * traineraccounts.
 *
 * Geen nieuwe Auth-verwijdering.
 * Geen nieuwe verwijderworker.
 * Geen externe API-aanroepen naar Resend.
 * Geen rechtstreekse tabelwijzigingen.
 *
 * De bestaande databasefunctie controleert:
 * - de ingelogde beheerder;
 * - de verantwoordelijke beheerder;
 * - de oorspronkelijke uitvoeringsstatus;
 * - de actuele opvolgversie;
 * - de volledige externe taakmomentopname;
 * - de lokale eindcontrole;
 * - de administratieve bewijsregistratie.
 *
 * De beheerder blijft verantwoordelijk voor de
 * daadwerkelijke controle van de externe onderbouwing.
 */

type Props = {
  requestId: string;
  expectedExternalCount: number;
  expectedFollowupVersion: number;
  onRefresh: () => void;
};

type TaskSnapshot = {
  task_id: string;
  status: "pending" | "needs_review";
  row_version: string;
};

type Preview = {
  requestId: string;
  taskCount: number;
  pendingCount: number;
  reviewCount: number;
  oldestTaskAt: string | null;
  newestTaskAt: string | null;
  followupVersion: number;
  tasks: TaskSnapshot[];
};

type ResolutionMethod =
  | "provider_erasure_confirmed"
  | "provider_retention_verified"
  | "no_external_tasks";

type Operation = "preview" | "confirm" | null;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EVIDENCE_PATTERN =
  /^[A-Z0-9][A-Z0-9_-]{5,79}$/;

const ERROR_MESSAGES: Record<string, string> = {
  W5_ADMIN_REQUIRED:
    "Je beheerrechten konden niet worden bevestigd.",

  W5_EXECUTION_BUSY:
    "Er is al een andere verwerking voor dit verzoek actief.",

  W5_SCHEDULE_BUSY:
    "Er is een andere databasebewerking actief. Probeer later opnieuw.",

  W5_INPUT_INVALID:
    "De aangeleverde gegevens zijn ongeldig.",

  W5_REQUEST_MISSING:
    "Het oorspronkelijke verwijderverzoek is niet gevonden.",

  W5_TRAINER_REQUIRED:
    "Deze afronding is uitsluitend beschikbaar voor trainerverzoeken.",

  W5_QUEUE_MISSING:
    "De bijbehorende wachtrijregistratie ontbreekt.",

  W5_EXECUTION_MISSING:
    "De oorspronkelijke uitvoerregistratie ontbreekt.",

  W5_LOCAL_PHASE_INCOMPLETE:
    "De lokale verwijderfase kon niet worden bevestigd.",

  W5_FOLLOWUP_REQUIRED:
    "Neem het verzoek eerst in behandeling via de bestaande opvolging.",

  W5_FOLLOWUP_CHANGED:
    "De opvolging is inmiddels gewijzigd. Vernieuw het overzicht.",

  W5_EXTERNAL_TASK_INVALID:
    "Een externe taak vereist aanvullende beoordeling.",

  W5_EXTERNAL_TASKS_CHANGED:
    "De externe taken zijn inmiddels gewijzigd. Controleer de actuele taakgegevens opnieuw.",

  W5_EXTERNAL_EVIDENCE_REQUIRED:
    "De afhandelingsmethode of bewijsreferentie is niet geldig.",

  W5_EXTERNAL_REVIEW_REQUIRED:
    "Kies eerst externe gegevensafhandeling als opvolgactie en sla de opvolging op.",

  W5_EMPTY_TASK_CONTEXT_INVALID:
    "De gekozen afhandeling past niet bij een verzoek zonder externe taken.",

  W5_LOCAL_RECHECK_FAILED:
    "De lokale eindcontrole kon niet worden bevestigd.",

  W5_RESOLUTION_CONFLICT:
    "Er bestaat al een afwijkende afhandelingsregistratie.",

  W5_COMPLETION_INCONSISTENT:
    "De opgeslagen eindstatus vereist aanvullende beoordeling.",

  W5_EXTERNAL_CLEANUP_MISMATCH:
    "De externe taakregistratie kon niet consistent worden afgerond.",

  W5_EXTERNAL_TASKS_REMAIN:
    "Er bestaan nog externe afhandeltaken.",

  W5_REFERENCE_ERASURE_FAILED:
    "Het wissen van technische accountreferenties is niet bevestigd.",

  W5_REQUEST_COMPLETION_FAILED:
    "De administratieve afronding van het verzoek is niet bevestigd.",

  W5_QUEUE_COMPLETION_FAILED:
    "De administratieve wachtrijafronding is niet bevestigd.",
};

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function isUuid(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function isValidDate(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function formatDate(
  value: string | null
): string {
  if (!isValidDate(value)) {
    return "Niet van toepassing";
  }

  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function databaseMessage(
  error: unknown
): string {
  if (
    isObject(error) &&
    typeof error.message === "string" &&
    Object.prototype.hasOwnProperty.call(
      ERROR_MESSAGES,
      error.message
    )
  ) {
    return ERROR_MESSAGES[error.message];
  }

  return (
    "De administratieve verwerking kon niet volledig " +
    "worden bevestigd."
  );
}

function validEvidenceReference(
  value: string
): boolean {
  return (
    value.length >= 6 &&
    value.length <= 80 &&
    value === value.trim() &&
    EVIDENCE_PATTERN.test(value)
  );
}

function methodLabel(
  method: ResolutionMethod | ""
): string {
  switch (method) {
    case "provider_erasure_confirmed":
      return "Verwijdering door dienstverlener bevestigd";

    case "provider_retention_verified":
      return "Toepasselijke retentie en verwijdering geverifieerd";

    case "no_external_tasks":
      return "Geen externe taken aanwezig";

    default:
      return "Niet geselecteerd";
  }
}

function parsePreview(
  raw: unknown,
  requestId: string,
  expectedCount: number,
  expectedVersion: number
): Preview {
  if (
    !isObject(raw) ||
    raw.request_id !== requestId ||
    raw.outcome !== "preview" ||
    raw.request_completed !== false ||
    raw.account_deleted !== true ||
    raw.execution_authorized !== false ||
    typeof raw.external_task_count !== "number" ||
    !Number.isSafeInteger(raw.external_task_count) ||
    raw.external_task_count < 0 ||
    raw.external_task_count !== expectedCount ||
    typeof raw.followup_version !== "number" ||
    !Number.isSafeInteger(raw.followup_version) ||
    raw.followup_version < 1 ||
    raw.followup_version !== expectedVersion ||
    !Array.isArray(raw.task_snapshot) ||
    raw.task_snapshot.length !== raw.external_task_count ||
    raw.external_followup_pending !==
      (raw.external_task_count > 0)
  ) {
    throw new Error("PREVIEW_MISMATCH");
  }

  const oldest = raw.oldest_task_at;
  const newest = raw.newest_task_at;

  if (raw.external_task_count > 0) {
    if (
      !isValidDate(oldest) ||
      !isValidDate(newest) ||
      Date.parse(oldest) > Date.parse(newest)
    ) {
      throw new Error("PREVIEW_DATES_INVALID");
    }
  } else if (
    oldest !== null ||
    newest !== null
  ) {
    throw new Error("PREVIEW_DATES_UNEXPECTED");
  }

  const seen = new Set<string>();

  const tasks: TaskSnapshot[] = [];

  let pendingCount = 0;
  let reviewCount = 0;

  for (const item of raw.task_snapshot) {
    if (
      !isObject(item) ||
      !isUuid(item.task_id) ||
      seen.has(item.task_id.toLowerCase()) ||
      (
        item.status !== "pending" &&
        item.status !== "needs_review"
      ) ||
      typeof item.row_version !== "string" ||
      !/^[0-9]{1,20}$/.test(item.row_version)
    ) {
      throw new Error("PREVIEW_TASK_INVALID");
    }

    seen.add(item.task_id.toLowerCase());

    tasks.push({
      task_id: item.task_id,
      status: item.status,
      row_version: item.row_version,
    });

    if (item.status === "pending") {
      pendingCount += 1;
    } else {
      reviewCount += 1;
    }
  }

  if (
    pendingCount + reviewCount !==
    raw.external_task_count
  ) {
    throw new Error("PREVIEW_COUNT_INVALID");
  }

  return {
    requestId,
    taskCount: raw.external_task_count,
    pendingCount,
    reviewCount,
    oldestTaskAt: isValidDate(oldest)
      ? oldest
      : null,
    newestTaskAt: isValidDate(newest)
      ? newest
      : null,
    followupVersion: raw.followup_version,
    tasks,
  };
}

function completionConfirmed(
  raw: unknown,
  requestId: string,
  expectedCount: number
): boolean {
  if (
    !isObject(raw) ||
    raw.request_id !== requestId ||
    raw.request_completed !== true ||
    raw.account_deleted !== true ||
    raw.technical_reference_erased !== true ||
    raw.external_followup_pending !== false ||
    !isValidDate(raw.completed_at)
  ) {
    return false;
  }

  if (raw.outcome === "already_completed") {
    return true;
  }

  return (
    raw.outcome === "completed" &&
    raw.queue_status === "completed" &&
    raw.resolved_external_tasks === expectedCount
  );
}

export default function AccountDeletionClosure({
  requestId,
  expectedExternalCount,
  expectedFollowupVersion,
  onRefresh,
}: Props) {
  const [preview, setPreview] =
    useState<Preview | null>(null);

  const [operation, setOperation] =
    useState<Operation>(null);

  const [method, setMethod] =
    useState<ResolutionMethod | "">("");

  const [evidence, setEvidence] = useState("");

  const [accepted, setAccepted] = useState(false);

  const [confirming, setConfirming] =
    useState(false);

  const [finalAccepted, setFinalAccepted] =
    useState(false);

  const [message, setMessage] = useState("");

  const [failed, setFailed] = useState(false);

  const [mustRefresh, setMustRefresh] =
    useState(false);

  const [completed, setCompleted] =
    useState(false);

  const mounted = useRef(false);

  const lock = useRef(false);

  const generation = useRef(0);

  const confirmationPanel =
    useRef<HTMLDivElement | null>(null);

  const busy = operation !== null;

  const currentPreview =
    preview &&
    preview.requestId === requestId &&
    preview.taskCount === expectedExternalCount &&
    preview.followupVersion === expectedFollowupVersion
      ? preview
      : null;

  const hasExternalTasks =
    currentPreview !== null &&
    currentPreview.taskCount > 0;

  const validEvidence =
    currentPreview !== null &&
    (
      currentPreview.taskCount === 0
        ? method === "no_external_tasks" &&
          evidence === ""
        : (
            method === "provider_erasure_confirmed" ||
            method === "provider_retention_verified"
          ) &&
          validEvidenceReference(evidence)
    );

  const canPrepare =
    !busy &&
    !mustRefresh &&
    !completed &&
    currentPreview !== null &&
    validEvidence &&
    accepted;

  const canConfirm =
    canPrepare &&
    confirming &&
    finalAccepted;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, []);

  useEffect(() => {
    if (confirming) {
      confirmationPanel.current?.focus();
    }
  }, [confirming]);

  function resetConfirmation() {
    setMethod("");
    setEvidence("");
    setAccepted(false);
    setConfirming(false);
    setFinalAccepted(false);
  }

  function changeMethod(value: string) {
    if (
      busy ||
      confirming ||
      mustRefresh ||
      !hasExternalTasks
    ) {
      return;
    }

    if (
      value !== "" &&
      value !== "provider_erasure_confirmed" &&
      value !== "provider_retention_verified"
    ) {
      return;
    }

    setMethod(value);
    setAccepted(false);
    setFinalAccepted(false);
  }

  function changeEvidence(value: string) {
    if (
      busy ||
      confirming ||
      mustRefresh ||
      !hasExternalTasks
    ) {
      return;
    }

    setEvidence(value.toUpperCase());
    setAccepted(false);
    setFinalAccepted(false);
  }

  function prepareConfirmation() {
    if (
      !canPrepare ||
      lock.current ||
      confirming
    ) {
      return;
    }

    setFinalAccepted(false);
    setConfirming(true);
    setMessage("");
    setFailed(false);
  }

  function cancelConfirmation() {
    if (busy || lock.current) {
      return;
    }

    setConfirming(false);
    setFinalAccepted(false);
    setAccepted(false);

    setMessage(
      "De definitieve afronding is geannuleerd. " +
      "Er zijn geen gegevens gewijzigd."
    );

    setFailed(false);
  }

  async function inspect(): Promise<void> {
    if (
      lock.current ||
      mustRefresh ||
      confirming ||
      completed ||
      !isUuid(requestId)
    ) {
      return;
    }

    lock.current = true;

    const run = ++generation.current;

    const isCurrent = () =>
      mounted.current &&
      generation.current === run;

    setOperation("preview");

    setPreview(null);
    setMessage("");
    setFailed(false);

    resetConfirmation();

    try {
      /*
       * Alleen voorvertoning.
       * Geen definitieve afronding.
       */

      const { data, error } = await supabase.rpc(
        "admin_finalize_trainer_deletion_v1",
        {
          p_request_id: requestId,
          p_expected_version: null,
          p_expected_tasks: null,
          p_resolution_method: null,
          p_evidence_reference: null,
          p_confirm: false,
        }
      );

      if (!isCurrent()) {
        return;
      }

      if (error) {
        setFailed(true);
        setMustRefresh(true);

        setMessage(
          databaseMessage(error) +
          " Vernieuw het verwijderoverzicht."
        );

        return;
      }

      if (
        isObject(data) &&
        data.outcome === "already_completed" &&
        completionConfirmed(
          data,
          requestId,
          expectedExternalCount
        )
      ) {
        setCompleted(true);
        setMustRefresh(true);

        setMessage(
          "Dit trainerverzoek is inmiddels volledig afgerond."
        );

        return;
      }

      const checked = parsePreview(
        data,
        requestId,
        expectedExternalCount,
        expectedFollowupVersion
      );

      setPreview(checked);

      setMethod(
        checked.taskCount === 0
          ? "no_external_tasks"
          : ""
      );

      setMessage(
        "De administratieve voorvertoning is opgehaald. " +
        "Er zijn geen gegevens gewijzigd."
      );
    } catch {
      if (isCurrent()) {
        setFailed(true);
        setMustRefresh(true);

        setMessage(
          "De actuele gegevens konden niet worden bevestigd. " +
          "Vernieuw het overzicht voordat je verdergaat."
        );
      }
    } finally {
      lock.current = false;

      if (isCurrent()) {
        setOperation(null);
      }
    }
  }

  async function finalize(): Promise<void> {
    if (
      lock.current ||
      !canConfirm ||
      !currentPreview ||
      !isUuid(requestId) ||
      currentPreview.requestId !== requestId ||
      currentPreview.followupVersion !==
        expectedFollowupVersion ||
      currentPreview.taskCount !==
        expectedExternalCount ||
      currentPreview.tasks.length !==
        currentPreview.taskCount
    ) {
      return;
    }

    const snapshot = currentPreview;

    const selectedMethod = method;

    const evidenceReference =
      snapshot.taskCount > 0
        ? evidence
        : null;

    if (!selectedMethod) {
      return;
    }

    if (snapshot.taskCount > 0) {
      if (
        (
          selectedMethod !==
            "provider_erasure_confirmed" &&
          selectedMethod !==
            "provider_retention_verified"
        ) ||
        evidenceReference === null ||
        !validEvidenceReference(evidenceReference)
      ) {
        return;
      }
    } else if (
      selectedMethod !== "no_external_tasks" ||
      evidenceReference !== null
    ) {
      return;
    }

    /*
     * Bescherming tegen dubbel klikken.
     * Na een mogelijk verzonden aanvraag niet
     * automatisch opnieuw indienen.
     */

    lock.current = true;

    const run = ++generation.current;

    const isCurrent = () =>
      mounted.current &&
      generation.current === run;

    setOperation("confirm");

    setMessage(
      "De definitieve administratieve afronding wordt gecontroleerd..."
    );

    setFailed(false);

    setMustRefresh(true);

    try {
      /*
       * Enige definitieve beheeractie.
       *
       * Geen zelf opgegeven beheerder-ID.
       * Geen rechtstreekse tabelwijziging.
       * Geen nieuwe Auth-verwijdering.
       *
       * De database controleert de actuele gegevens
       * opnieuw binnen dezelfde transactie.
       */

      const { data, error } = await supabase.rpc(
        "admin_finalize_trainer_deletion_v1",
        {
          p_request_id: requestId,

          p_expected_version:
            snapshot.followupVersion,

          p_expected_tasks:
            snapshot.tasks,

          p_resolution_method:
            selectedMethod,

          p_evidence_reference:
            evidenceReference,

          p_confirm: true,
        }
      );

      if (!isCurrent()) {
        return;
      }

      if (error) {
        setFailed(true);

        setMessage(
          databaseMessage(error) +
          " Controleer eerst de opgeslagen voortgang. " +
          "Dien de afronding niet opnieuw in zonder hercontrole."
        );

        return;
      }

      if (
        !completionConfirmed(
          data,
          requestId,
          snapshot.taskCount
        )
      ) {
        throw new Error(
          "COMPLETION_UNCONFIRMED"
        );
      }

      setCompleted(true);
      setPreview(null);

      resetConfirmation();

      setMessage(
        "Het trainerverzoek is administratief afgerond. " +
        "De technische accountreferenties zijn gewist."
      );

      /*
       * Alleen na een bevestigde afronding
       * het bestaande overzicht vernieuwen.
       */

      try {
        onRefresh();
      } catch {
        setMessage(
          "De afronding is bevestigd. " +
          "Vernieuw het verwijderoverzicht handmatig."
        );
      }
    } catch {
      if (isCurrent()) {
        setFailed(true);

        setMessage(
          "De afronding kon niet volledig worden bevestigd. " +
          "De wijziging kan al zijn opgeslagen. " +
          "Vernieuw eerst het overzicht en controleer de status. " +
          "Niet automatisch opnieuw indienen."
        );
      }
    } finally {
      lock.current = false;

      if (isCurrent()) {
        setOperation(null);
        setConfirming(false);
        setFinalAccepted(false);
        setAccepted(false);
        setPreview(null);
        setEvidence("");
        setMethod("");
      }
    }
  }

  return (
    <section
      aria-busy={busy}
      className="border border-[#D6FF3F]/40 p-4"
    >
      <h2 className="font-display text-lg text-[#D6FF3F]">
        DEFINITIEVE TRAINERAFRONDING
      </h2>

      <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
        De lokale accountverwijdering is geregistreerd.
        Controleer de resterende externe gegevensafhandeling
        voordat het volledige verzoek wordt afgesloten.
      </p>

      <p className="mt-2 text-xs leading-relaxed text-[#B9BEC2]">
        Deze handeling verwijdert geen nieuw account en
        start geen nieuwe verwijderworker.
      </p>

      {message ? (
        <p
          role={failed ? "alert" : "status"}
          className={
            "mt-4 text-sm leading-relaxed " +
            (
              failed
                ? "text-[#FF8A80]"
                : "text-[#D6FF3F]"
            )
          }
        >
          {message}
        </p>
      ) : null}

      {mustRefresh ? (
        <button
          type="button"
          disabled={busy}
          onClick={onRefresh}
          className="mt-4 min-h-11 border border-white/30 px-4 py-3 font-display text-sm text-white disabled:opacity-50"
        >
          VERNIEUW VERWIJDEROVERZICHT
        </button>
      ) : (
        <button
          type="button"
          disabled={
            busy ||
            confirming ||
            !isUuid(requestId)
          }
          onClick={() => void inspect()}
          className="mt-4 min-h-11 border border-[#D6FF3F]/60 px-4 py-3 font-display text-sm text-[#D6FF3F] disabled:opacity-50"
        >
          {operation === "preview"
            ? "CONTROLEREN..."
            : currentPreview
              ? "VOORVERTONING VERNIEUWEN"
              : "AFRONDING CONTROLEREN"}
        </button>
      )}

      {currentPreview &&
      !mustRefresh &&
      !completed ? (
        <div className="mt-5 space-y-5">
          <div className="border-t border-white/15 pt-4">
            <h3 className="font-display text-base text-white">
              EXTERNE GEGEVENSAFHANDELING
            </h3>

            <dl className="mt-3 space-y-3 text-sm">
              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  Dienstverlener
                </dt>

                <dd className="text-white">
                  {hasExternalTasks
                    ? "Resend"
                    : "Niet van toepassing"}
                </dd>
              </div>

              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  Type gegevens
                </dt>

                <dd className="text-white">
                  {hasExternalTasks
                    ? "Transactionele e-mails"
                    : "Geen externe taken"}
                </dd>
              </div>

              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  Totaal openstaande taken
                </dt>

                <dd className="font-semibold text-[#D6FF3F]">
                  {currentPreview.taskCount}
                </dd>
              </div>

              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  In afwachting
                </dt>

                <dd className="text-white">
                  {currentPreview.pendingCount}
                </dd>
              </div>

              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  Aanvullende beoordeling
                </dt>

                <dd className="text-white">
                  {currentPreview.reviewCount}
                </dd>
              </div>

              {hasExternalTasks ? (
                <>
                  <div className="flex flex-wrap justify-between gap-3">
                    <dt className="text-[#B9BEC2]">
                      Oudste registratie
                    </dt>

                    <dd className="text-white">
                      {formatDate(
                        currentPreview.oldestTaskAt
                      )}
                    </dd>
                  </div>

                  <div className="flex flex-wrap justify-between gap-3">
                    <dt className="text-[#B9BEC2]">
                      Nieuwste registratie
                    </dt>

                    <dd className="text-white">
                      {formatDate(
                        currentPreview.newestTaskAt
                      )}
                    </dd>
                  </div>
                </>
              ) : null}

              <div className="flex flex-wrap justify-between gap-3">
                <dt className="text-[#B9BEC2]">
                  Opvolgversie
                </dt>

                <dd className="text-white">
                  {currentPreview.followupVersion}
                </dd>
              </div>
            </dl>
          </div>

          {hasExternalTasks ? (
            <div className="border border-white/20 bg-white/5 p-4">
              <h3 className="font-display text-base text-[#D6FF3F]">
                CONTROLE EXTERNE GEGEVENS
              </h3>

              <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                De ouderdom van een externe taak is
                geen zelfstandig bewijs van verwijdering.
                Controleer de toepasselijke providerafspraken
                en de beschikbare onderbouwing.
              </p>

              <p className="mt-2 text-xs leading-relaxed text-[#B9BEC2]">
                Deze procedure verwijdert geen gegevens
                bij Resend. Rond het verzoek uitsluitend af
                wanneer de noodzakelijke externe afhandeling
                aantoonbaar is uitgevoerd.
              </p>

              {currentPreview.reviewCount > 0 ? (
                <p
                  role="alert"
                  className="mt-3 text-sm font-semibold text-[#FF8A80]"
                >
                  Er zijn externe taken die aanvullende
                  beoordeling vereisen. Controleer deze
                  voordat je verdergaat.
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-[#D6FF3F]">
              Er zijn geen externe taken geregistreerd
              voor dit verwijderverzoek.
            </p>
          )}

          <div className="border-t border-white/15 pt-4">
            <h3 className="font-display text-base text-white">
              ADMINISTRATIEVE CONTROLE
            </h3>

            <ul className="mt-3 list-inside list-disc space-y-2 text-sm text-[#B9BEC2]">
              <li>
                Lokale accountverwijdering is geregistreerd.
              </li>

              <li>
                De oorspronkelijke wachtrijopdracht is
                voor beoordeling afgesloten.
              </li>

              <li>
                De opvolging is aan jouw beheeraccount
                toegewezen.
              </li>

              <li>
                De lokale eindcontrole wordt bij de
                definitieve afronding opnieuw uitgevoerd.
              </li>
            </ul>
          </div>

          <div className="space-y-4 border-t border-white/15 pt-4">
            <h3 className="font-display text-lg text-[#D6FF3F]">
              AFHANDELING VASTLEGGEN
            </h3>

            {hasExternalTasks ? (
              <>
                <label className="block">
                  <span className="text-xs text-[#B9BEC2]">
                    AFHANDELINGSMETHODE
                  </span>

                  <select
                    value={method}
                    required
                    disabled={busy || confirming}
                    onChange={(event) =>
                      changeMethod(
                        event.target.value
                      )
                    }
                    className="mt-2 min-h-11 w-full border border-white/30 bg-[#14171A] px-3 py-3 text-sm text-white disabled:opacity-60"
                  >
                    <option value="">
                      Kies een afhandelingsmethode
                    </option>

                    <option value="provider_erasure_confirmed">
                      Verwijdering door dienstverlener bevestigd
                    </option>

                    <option value="provider_retention_verified">
                      Toepasselijke retentie en verwijdering geverifieerd
                    </option>
                  </select>
                </label>

                {method ===
                "provider_erasure_confirmed" ? (
                  <p className="border-l-2 border-[#D6FF3F] pl-3 text-xs leading-relaxed text-[#B9BEC2]">
                    Gebruik deze methode alleen wanneer
                    de dienstverlener de relevante
                    verwijdering heeft bevestigd.
                  </p>
                ) : null}

                {method ===
                "provider_retention_verified" ? (
                  <p className="border-l-2 border-[#D6FF3F] pl-3 text-xs leading-relaxed text-[#B9BEC2]">
                    Gebruik deze methode alleen wanneer
                    de toepasselijke bewaartermijn en
                    de daadwerkelijke gegevensverwijdering
                    voldoende zijn geverifieerd.
                    Alleen het verstrijken van tijd is
                    onvoldoende.
                  </p>
                ) : null}

                <label className="block">
                  <span className="text-xs text-[#B9BEC2]">
                    INTERNE BEWIJSREFERENTIE
                  </span>

                  <input
                    type="text"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={80}
                    value={evidence}
                    disabled={busy || confirming}
                    aria-invalid={
                      evidence.length > 0 &&
                      !validEvidenceReference(evidence)
                    }
                    onChange={(event) =>
                      changeEvidence(
                        event.target.value
                      )
                    }
                    placeholder="Interne dossier- of bewijsreferentie"
                    className="mt-2 min-h-11 w-full border border-white/30 bg-[#14171A] px-3 py-3 text-sm text-white placeholder:text-white/40 disabled:opacity-60"
                  />
                </label>

                <p className="text-xs leading-relaxed text-[#B9BEC2]">
                  Gebruik een bestaande interne
                  bewijsreferentie van 6 tot 80 tekens.
                  Alleen hoofdletters, cijfers,
                  koppeltekens en underscores.
                  Geen namen, e-mailadressen,
                  betaalreferenties of andere
                  persoonsgegevens invoeren.
                </p>

                {evidence.length > 0 &&
                !validEvidenceReference(evidence) ? (
                  <p
                    role="alert"
                    className="text-sm text-[#FF8A80]"
                  >
                    De bewijsreferentie heeft nog niet
                    het vereiste formaat.
                  </p>
                ) : null}

                <p className="text-xs leading-relaxed text-[#B9BEC2]">
                  Een geldige bewijsreferentie bevestigt
                  uitsluitend het invoerformaat.
                  De onderliggende documentatie moet
                  daadwerkelijk beschikbaar zijn.
                </p>
              </>
            ) : (
              <p className="text-sm leading-relaxed text-[#B9BEC2]">
                Voor dit verzoek zijn geen externe
                taken aanwezig. Er is daarom geen
                externe bewijsreferentie vereist.
              </p>
            )}

            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={accepted}
                disabled={
                  busy ||
                  confirming ||
                  !validEvidence
                }
                onChange={(event) => {
                  setAccepted(
                    event.target.checked
                  );

                  setFinalAccepted(false);
                }}
                className="mt-1 h-5 w-5 shrink-0 accent-[#D6FF3F]"
              />

              <span className="text-sm leading-relaxed text-white">
                {hasExternalTasks
                  ? "Ik bevestig dat de onderbouwing alle weergegeven externe taken dekt en dat de noodzakelijke externe afhandeling daadwerkelijk is gecontroleerd."
                  : "Ik bevestig dat de afwezigheid van externe taken is gecontroleerd en dat het verzoek administratief mag worden afgerond."}
              </span>
            </label>

            {!confirming ? (
              <button
                type="button"
                disabled={!canPrepare}
                onClick={prepareConfirmation}
                className="min-h-11 border border-[#FF4B3E]/60 px-4 py-3 font-display text-sm text-[#FF8A80] disabled:cursor-not-allowed disabled:opacity-40"
              >
                DEFINITIEVE AFRONDING VOORBEREIDEN
              </button>
            ) : (
              <div
                ref={confirmationPanel}
                tabIndex={-1}
                role="group"
                aria-label="Definitieve administratieve afronding"
                className="space-y-4 border border-[#FF4B3E]/70 bg-[#FF4B3E]/5 p-4"
              >
                <h3 className="font-display text-lg text-[#FF8A80]">
                  DEFINITIEF AFRONDEN?
                </h3>

                <p className="text-sm leading-relaxed text-white">
                  Controleer onderstaande gegevens
                  voordat je de definitieve afronding
                  bevestigt.
                </p>

                <dl className="space-y-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-3">
                    <dt className="text-[#B9BEC2]">
                      Externe taken
                    </dt>

                    <dd className="font-semibold text-white">
                      {currentPreview.taskCount}
                    </dd>
                  </div>

                  <div className="flex flex-wrap justify-between gap-3">
                    <dt className="text-[#B9BEC2]">
                      Methode
                    </dt>

                    <dd className="text-white">
                      {methodLabel(method)}
                    </dd>
                  </div>

                  {hasExternalTasks ? (
                    <div className="flex flex-wrap justify-between gap-3">
                      <dt className="text-[#B9BEC2]">
                        Bewijsreferentie
                      </dt>

                      <dd className="max-w-full break-all font-mono text-white">
                        {evidence}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <p className="text-sm font-semibold text-[#FF8A80]">
                  Deze administratieve afronding kan
                  niet via dit scherm ongedaan worden
                  gemaakt.
                </p>

                <ul className="list-inside list-disc space-y-2 text-sm text-white">
                  <li>
                    De administratieve onderbouwing
                    wordt vastgelegd.
                  </li>

                  <li>
                    Aanwezige externe werkreferenties
                    worden verwijderd.
                  </li>

                  <li>
                    Technische verwijzingen naar het
                    verwijderde account worden gewist.
                  </li>

                  <li>
                    Het verwijderverzoek en de wachtrij
                    worden definitief afgesloten.
                  </li>
                </ul>

                <p className="text-xs leading-relaxed text-[#FF8A80]">
                  Deze actie voert geen verwijdering
                  bij Resend uit en verwijdert geen
                  nieuw Auth-account.
                </p>

                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={finalAccepted}
                    disabled={busy}
                    onChange={(event) =>
                      setFinalAccepted(
                        event.target.checked
                      )
                    }
                    className="mt-1 h-5 w-5 shrink-0 accent-[#FF4B3E]"
                  />

                  <span className="text-sm leading-relaxed text-white">
                    Ik heb de gegevens gecontroleerd
                    en bevestig dat dit verwijderverzoek
                    definitief administratief mag worden
                    afgerond.
                  </span>
                </label>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={cancelConfirmation}
                    className="min-h-11 border border-white/30 px-4 py-3 font-display text-sm text-white disabled:opacity-50"
                  >
                    ANNULEREN
                  </button>

                  <button
                    type="button"
                    disabled={!canConfirm}
                    onClick={() => void finalize()}
                    className="min-h-11 bg-[#FF4B3E] px-4 py-3 font-display text-sm text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    JA, DEFINITIEF AFRONDEN
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {operation === "confirm" ? (
        <p
          role="status"
          className="mt-4 text-sm text-[#D6FF3F]"
        >
          AFRONDING WORDT VERWERKT...
        </p>
      ) : null}
    </section>
  );
}
