import "server-only";

import type Stripe from "stripe";

/*
 * GOWTRAIN
 *
 * LIVE-009 / LIVE-068 / LIVE-072 / LIVE-082 / LIVE-089
 *
 * Controle van alle Stripe-refunds op één pakketbetaling.
 *
 * De verwachte financiële gegevens moeten afkomstig zijn
 * uit een vertrouwde, gecontroleerde databasecontext.
 *
 * Geen vrije browserinput accepteren.
 *
 * Deze helper:
 * - controleert de financiële refundadministratie;
 * - vergelijkt alle Stripe-refunds met de database;
 * - controleert de volledige terugbetaalde hoofdsom;
 * - controleert de resterende financiële ruimte.
 *
 * Deze helper:
 * - maakt geen refunds aan;
 * - maakt geen transfers aan;
 * - wijzigt geen databasegegevens;
 * - autoriseert geen transfer;
 * - vervangt geen dispute- of transferhistoriecontrole.
 */

export type SandboxPackageRefundEvidence = {
  request_id: string;
  refund_id: string;
  amount_cents: number;
  currency: "eur";
  status: "succeeded";
};

export type ExpectedSandboxPackageRefundBalance = {
  purchaseId: string;

  paymentIntentId: string;

  originalTotalCents: number;
  originalCommissionCents: number;
  originalTrainerCents: number;

  lessonCount: number;

  refundedLessonCount: number;
  refundRequestCount: number;

  refundedTotalCents: number;
  refundedCommissionCents: number;
  refundedTrainerCents: number;

  remainingTotalCents: number;
  remainingCommissionCents: number;
  remainingTrainerCents: number;

  registeredTransferCents: number;
  appliedTransferCents: number;
  unallocatedTransferBudgetCents: number;

  refundEvidence: SandboxPackageRefundEvidence[];

  databaseBalanceVerified: true;
  stripeVerificationRequired: true;
  transferAuthorized: false;
};

export type VerifiedSandboxPackageRefundBalance = {
  purchaseId: string;

  paymentIntentId: string;
  chargeId: string;

  originalTotalCents: number;
  refundedTotalCents: number;

  remainingTotalCents: number;
  remainingCommissionCents: number;
  remainingTrainerCents: number;

  registeredTransferCents: number;
  appliedTransferCents: number;
  unallocatedTransferBudgetCents: number;

  refundedLessonCount: number;
  verifiedRefundCount: number;

  refundEvidence: SandboxPackageRefundEvidence[];

  currency: "eur";
  livemode: false;

  refundsVerified: true;
  fullyRefunded: boolean;

  checkedAt: string;
  finishedAt: string;

  transferAuthorized: false;
};

function isObject(
  value: unknown,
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
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isDatabaseInteger(
  value: unknown,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 2147483647
  );
}

function isRefundId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^(re|pyr)_[A-Za-z0-9]+$/.test(value)
  );
}

function isChargeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^(ch|py)_[A-Za-z0-9]+$/.test(value)
  );
}

function isPaymentIntentId(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^pi_[A-Za-z0-9]+$/.test(value)
  );
}

function objectId(
  value: string | { id: string } | null | undefined,
): string | null {
  return typeof value === "string"
    ? value
    : value?.id ?? null;
}

/*
 * Valideer uitsluitend de financiële samenhang.
 *
 * De oorspronkelijke commissie wordt niet opnieuw
 * berekend over het resterende pakketbedrag.
 *
 * De vastgelegde verdeling per les blijft leidend.
 */
export function validateSandboxPackageRefundBalance(
  expected: ExpectedSandboxPackageRefundBalance,
): void {
  if (
    !isObject(expected) ||
    !isUuid(expected.purchaseId) ||
    !isPaymentIntentId(expected.paymentIntentId) ||
    expected.databaseBalanceVerified !== true ||
    expected.stripeVerificationRequired !== true ||
    expected.transferAuthorized !== false ||
    !Array.isArray(expected.refundEvidence)
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_EXPECTED_INVALID",
    );
  }

  const amounts = [
    expected.originalTotalCents,
    expected.originalCommissionCents,
    expected.originalTrainerCents,

    expected.lessonCount,
    expected.refundedLessonCount,
    expected.refundRequestCount,

    expected.refundedTotalCents,
    expected.refundedCommissionCents,
    expected.refundedTrainerCents,

    expected.remainingTotalCents,
    expected.remainingCommissionCents,
    expected.remainingTrainerCents,

    expected.registeredTransferCents,
    expected.appliedTransferCents,
    expected.unallocatedTransferBudgetCents,
  ];

  if (
    !amounts.every(isDatabaseInteger) ||
    expected.originalTotalCents <= 0 ||
    expected.lessonCount <= 0 ||
    expected.refundedLessonCount > expected.lessonCount
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_AMOUNT_INVALID",
    );
  }

  /*
   * Oorspronkelijke financiële verdeling.
   */
  if (
    expected.originalCommissionCents +
      expected.originalTrainerCents !==
      expected.originalTotalCents
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_ORIGINAL_MISMATCH",
    );
  }

  /*
   * Terugbetaalde financiële verdeling.
   */
  if (
    expected.refundedTotalCents >
      expected.originalTotalCents ||
    expected.refundedCommissionCents >
      expected.originalCommissionCents ||
    expected.refundedTrainerCents >
      expected.originalTrainerCents ||
    expected.refundedCommissionCents +
      expected.refundedTrainerCents !==
      expected.refundedTotalCents
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_ALLOCATION_MISMATCH",
    );
  }

  /*
   * Resterende financiële verdeling.
   */
  if (
    expected.remainingTotalCents !==
      expected.originalTotalCents -
        expected.refundedTotalCents ||
    expected.remainingCommissionCents !==
      expected.originalCommissionCents -
        expected.refundedCommissionCents ||
    expected.remainingTrainerCents !==
      expected.originalTrainerCents -
        expected.refundedTrainerCents ||
    expected.remainingCommissionCents +
      expected.remainingTrainerCents !==
      expected.remainingTotalCents
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_REMAINING_MISMATCH",
    );
  }

  /*
   * Alle geregistreerde transferopdrachten tellen mee.
   *
   * Ook een nog niet afgeronde opdracht mag geen
   * opnieuw besteedbaar budget creëren.
   */
  if (
    expected.registeredTransferCents >
      expected.remainingTrainerCents ||
    expected.appliedTransferCents >
      expected.registeredTransferCents ||
    expected.unallocatedTransferBudgetCents !==
      expected.remainingTrainerCents -
        expected.registeredTransferCents
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_TRANSFER_BUDGET_INVALID",
    );
  }

  /*
   * De huidige refundprocedure betaalt altijd volledige
   * afzonderlijke trainingen terug.
   *
   * Eén refundopdracht kan meerdere lessen bevatten.
   */
  if (
    expected.refundRequestCount !==
      expected.refundEvidence.length ||
    expected.refundRequestCount >
      expected.refundedLessonCount ||
    (expected.refundedLessonCount === 0) !==
      (expected.refundedTotalCents === 0) ||
    (expected.refundRequestCount === 0) !==
      (expected.refundedTotalCents === 0) ||
    (expected.refundedLessonCount ===
      expected.lessonCount) !==
      (expected.remainingTotalCents === 0)
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_COUNT_MISMATCH",
    );
  }

  const requestIds = new Set<string>();
  const refundIds = new Set<string>();

  let evidenceTotal = 0;

  for (const item of expected.refundEvidence) {
    if (
      !isObject(item) ||
      !isUuid(item.request_id) ||
      !isRefundId(item.refund_id) ||
      !isDatabaseInteger(item.amount_cents) ||
      item.amount_cents <= 0 ||
      item.amount_cents > expected.originalTotalCents ||
      item.currency !== "eur" ||
      item.status !== "succeeded"
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_REFUND_EVIDENCE_INVALID",
      );
    }

    const requestId = item.request_id.toLowerCase();

    if (
      requestIds.has(requestId) ||
      refundIds.has(item.refund_id)
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_REFUND_EVIDENCE_DUPLICATE",
      );
    }

    requestIds.add(requestId);
    refundIds.add(item.refund_id);

    evidenceTotal += item.amount_cents;

    if (
      !Number.isSafeInteger(evidenceTotal) ||
      evidenceTotal > expected.originalTotalCents
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_REFUND_EVIDENCE_OVERFLOW",
      );
    }
  }

  if (
    evidenceTotal !== expected.refundedTotalCents
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_EVIDENCE_TOTAL_MISMATCH",
    );
  }
}

/*
 * Controleer de werkelijk bij Stripe geregistreerde
 * refunds voor deze pakketbetaling.
 *
 * De charge moet rechtstreeks door de vertrouwde
 * server-side bronverificatie zijn opgehaald.
 *
 * Alleen een Stripe-testclient gebruiken.
 */
export async function verifySandboxPackageRefunds(
  stripe: Stripe,
  charge: Stripe.Charge,
  expected: ExpectedSandboxPackageRefundBalance,
): Promise<VerifiedSandboxPackageRefundBalance> {
  validateSandboxPackageRefundBalance(expected);

  const checkedAt = new Date().toISOString();

  /*
   * Neem een lokale kopie van het verwachte bewijs.
   */
  const evidence = expected.refundEvidence.map(
    (item) => ({ ...item }),
  );

  const balance = {
    ...expected,
    refundEvidence: evidence,
  };

  /*
   * Oorspronkelijke betaalbron controleren.
   */
  if (
    !charge ||
    charge.object !== "charge" ||
    !isChargeId(charge.id) ||
    objectId(charge.payment_intent) !==
      balance.paymentIntentId ||
    charge.livemode !== false ||
    charge.status !== "succeeded" ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.currency !== "eur" ||
    charge.amount !== balance.originalTotalCents ||
    charge.amount_captured !==
      balance.originalTotalCents ||
    !isDatabaseInteger(charge.amount_refunded) ||
    charge.amount_refunded >
      charge.amount_captured ||
    charge.disputed !== false ||
    charge.transfer_data != null ||
    charge.transfer != null ||
    charge.application_fee != null ||
    charge.application_fee_amount != null ||
    charge.on_behalf_of != null
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_CHARGE_INVALID",
    );
  }

  const fullyRefunded =
    balance.refundedTotalCents ===
    balance.originalTotalCents;

  /*
   * Stripe mag geen andere terugbetaalde hoofdsom
   * melden dan de gecontroleerde database.
   */
  if (
    charge.amount_refunded !==
      balance.refundedTotalCents ||
    charge.refunded !== fullyRefunded
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_REFUND_CHARGE_TOTAL_MISMATCH",
    );
  }

  const expectedByRefundId = new Map(
    evidence.map((item) => [
      item.refund_id,
      item,
    ]),
  );

  const seenRefundIds = new Set<string>();
  const seenRequestIds = new Set<string>();

  let stripeRefundTotal = 0;
  let startingAfter: string | undefined;

  /*
   * Niet alleen het eerste refundobject controleren.
   *
   * Ook een nog lopende refund kan bestaan terwijl
   * amount_refunded nog niet volledig is bijgewerkt.
   */
  for (;;) {
    const page = await stripe.refunds.list({
      charge: charge.id,
      limit: 100,
      ...(startingAfter
        ? { starting_after: startingAfter }
        : {}),
    });

    if (
      !page ||
      !Array.isArray(page.data) ||
      typeof page.has_more !== "boolean" ||
      page.data.length > 100 ||
      (page.has_more && page.data.length === 0)
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_REFUND_LIST_INVALID",
      );
    }

    for (const refund of page.data) {
      /*
       * Onbekende, mislukte, lopende of geannuleerde
       * refunds niet automatisch negeren.
       */
      if (
        !refund ||
        refund.object !== "refund" ||
        !isRefundId(refund.id) ||
        refund.status !== "succeeded" ||
        refund.currency !== "eur" ||
        !isDatabaseInteger(refund.amount) ||
        refund.amount <= 0 ||
        objectId(refund.charge) !== charge.id ||
        objectId(refund.payment_intent) !==
          balance.paymentIntentId
      ) {
        throw new Error(
          "TRANSFER_PACKAGE_STRIPE_REFUND_INVALID",
        );
      }

      if (seenRefundIds.has(refund.id)) {
        throw new Error(
          "TRANSFER_PACKAGE_STRIPE_REFUND_DUPLICATE",
        );
      }

      const registered = expectedByRefundId.get(
        refund.id,
      );

      /*
       * Geen Stripe-refund accepteren waarvoor de
       * gecontroleerde database geen bewijs heeft.
       */
      if (!registered) {
        throw new Error(
          "TRANSFER_PACKAGE_STRIPE_REFUND_UNKNOWN",
        );
      }

      const requestId =
        refund.metadata?.gowtrain_refund_request_id;

      if (
        !isUuid(requestId) ||
        requestId !== registered.request_id ||
        seenRequestIds.has(requestId.toLowerCase()) ||
        refund.amount !== registered.amount_cents ||
        refund.currency !== registered.currency ||
        refund.status !== registered.status
      ) {
        throw new Error(
          "TRANSFER_PACKAGE_STRIPE_REFUND_MISMATCH",
        );
      }

      seenRefundIds.add(refund.id);
      seenRequestIds.add(requestId.toLowerCase());

      stripeRefundTotal += refund.amount;

      if (
        !Number.isSafeInteger(stripeRefundTotal) ||
        stripeRefundTotal >
          balance.refundedTotalCents ||
        seenRefundIds.size >
          balance.refundRequestCount
      ) {
        throw new Error(
          "TRANSFER_PACKAGE_STRIPE_REFUND_EXCEEDED",
        );
      }
    }

    if (!page.has_more) {
      break;
    }

    /*
     * Meer Stripe-objecten dan databasebewijs
     * kunnen nooit automatisch worden toegestaan.
     */
    if (
      seenRefundIds.size >=
        balance.refundRequestCount
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_STRIPE_REFUND_EXTRA_RECORDS",
      );
    }

    const last =
      page.data[page.data.length - 1];

    if (
      !last ||
      !isRefundId(last.id) ||
      startingAfter === last.id
    ) {
      throw new Error(
        "TRANSFER_PACKAGE_REFUND_PAGINATION_INVALID",
      );
    }

    startingAfter = last.id;
  }

  /*
   * Vergelijking in beide richtingen:
   *
   * - Iedere Stripe-refund moet verklaard zijn.
   * - Iedere databaserefund moet bij Stripe bestaan.
   */
  if (
    seenRefundIds.size !==
      balance.refundRequestCount ||
    seenRequestIds.size !==
      balance.refundRequestCount ||
    stripeRefundTotal !==
      balance.refundedTotalCents ||
    stripeRefundTotal !== charge.amount_refunded ||
    evidence.some(
      (item) =>
        !seenRefundIds.has(item.refund_id) ||
        !seenRequestIds.has(
          item.request_id.toLowerCase(),
        ),
    )
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_STRIPE_REFUND_INCOMPLETE",
    );
  }

  /*
   * Aanvullende financiële bovengrens.
   */
  if (
    charge.amount_captured - stripeRefundTotal !==
      balance.remainingTotalCents ||
    balance.remainingTrainerCents >
      charge.amount_captured - stripeRefundTotal
  ) {
    throw new Error(
      "TRANSFER_PACKAGE_STRIPE_BALANCE_MISMATCH",
    );
  }

  return {
    purchaseId: balance.purchaseId,

    paymentIntentId: balance.paymentIntentId,
    chargeId: charge.id,

    originalTotalCents:
      balance.originalTotalCents,

    refundedTotalCents:
      balance.refundedTotalCents,

    remainingTotalCents:
      balance.remainingTotalCents,

    remainingCommissionCents:
      balance.remainingCommissionCents,

    remainingTrainerCents:
      balance.remainingTrainerCents,

    registeredTransferCents:
      balance.registeredTransferCents,

    appliedTransferCents:
      balance.appliedTransferCents,

    unallocatedTransferBudgetCents:
      balance.unallocatedTransferBudgetCents,

    refundedLessonCount:
      balance.refundedLessonCount,

    verifiedRefundCount:
      seenRefundIds.size,

    refundEvidence: evidence,

    currency: "eur",
    livemode: false,

    refundsVerified: true,
    fullyRefunded,

    checkedAt,
    finishedAt: new Date().toISOString(),

    /*
     * Een geslaagde refundcontrole betekent nooit
     * zelfstandig toestemming voor een transfer.
     */
    transferAuthorized: false,
  };
}
