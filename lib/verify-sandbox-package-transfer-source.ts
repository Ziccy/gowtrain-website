import "server-only";

import type Stripe from "stripe";

import {
  validateSandboxPackageRefundBalance,
  verifySandboxPackageRefunds,
  type ExpectedSandboxPackageRefundBalance,
  type VerifiedSandboxPackageRefundBalance,
} from "@/lib/verify-sandbox-package-refunds";

/*
 * GOWTRAIN
 *
 * LIVE-009 / LIVE-068 / LIVE-072 / LIVE-082 / LIVE-089
 *
 * Alleen-lezen Stripe-bronverificatie voor pakkettransfers.
 *
 * Ondersteunt:
 * - Hosted Checkout;
 * - Embedded Checkout;
 * - Native PaymentSheet;
 * - volledig verklaarde gedeeltelijke pakketrefunds.
 *
 * Geen zelfstandige transferautorisatie.
 */

type CommonPackageSource = {
  purchaseId: string;
  checkoutAttemptId: string;
  packageId: string;
  playerId: string;
  trainerId: string;

  paymentIntentId: string;

  participantCount: number;
  lessonCount: number;

  totalAmountCents: number;
  currency: "eur";

  financialBalance:
    ExpectedSandboxPackageRefundBalance;
};

export type ExpectedSandboxPackageTransferSource =
  | (CommonPackageSource & {
      paymentChannel: "checkout";
      checkoutMode: "hosted" | "embedded";
      checkoutSessionId: string;
      storedChargeId: string | null;
    })
  | (CommonPackageSource & {
      paymentChannel: "paymentsheet";
      checkoutMode: "paymentsheet";
      checkoutSessionId: null;
      storedChargeId: string;
    });

export type VerifiedSandboxPackageTransferSource = {
  purchaseId: string;
  checkoutAttemptId: string;

  paymentChannel: "checkout" | "paymentsheet";

  checkoutMode:
    | "hosted"
    | "embedded"
    | "paymentsheet";

  checkoutSessionId: string | null;

  paymentIntentId: string;
  chargeId: string;

  participantCount: number;
  lessonCount: number;

  amountCents: number;
  currency: "eur";

  livemode: false;
  fundsFlow: "separate_transfers_v1";

  refundVerification:
    VerifiedSandboxPackageRefundBalance;

  checkedAt: string;
};

function isUuid(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isChargeId(
  value: unknown,
): value is string {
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

function isCheckoutSessionId(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^cs_test_[A-Za-z0-9]+$/.test(value)
  );
}

function isPositiveInteger(
  value: unknown,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}

function objectId(
  value: string | { id: string } | null | undefined,
): string | null {
  return typeof value === "string"
    ? value
    : value?.id ?? null;
}

function validateExpected(
  expected: ExpectedSandboxPackageTransferSource,
): void {
  if (
    !expected ||
    ![
      expected.purchaseId,
      expected.checkoutAttemptId,
      expected.packageId,
      expected.playerId,
      expected.trainerId,
    ].every(isUuid) ||
    !isPaymentIntentId(expected.paymentIntentId) ||
    !isPositiveInteger(expected.totalAmountCents) ||
    !isPositiveInteger(expected.participantCount) ||
    expected.participantCount > 4 ||
    !isPositiveInteger(expected.lessonCount) ||
    expected.currency !== "eur"
  ) {
    throw new Error(
      "TRANSFER_SOURCE_EXPECTED_CONTEXT_INVALID",
    );
  }

  /*
   * De door Supabase bevestigde financiele balans
   * moet bij deze exacte aankoop horen.
   */
  validateSandboxPackageRefundBalance(
    expected.financialBalance,
  );

  const balance = expected.financialBalance;

  if (
    balance.purchaseId !== expected.purchaseId ||
    balance.paymentIntentId !==
      expected.paymentIntentId ||
    balance.originalTotalCents !==
      expected.totalAmountCents ||
    balance.lessonCount !== expected.lessonCount
  ) {
    throw new Error(
      "TRANSFER_SOURCE_FINANCIAL_CONTEXT_MISMATCH",
    );
  }

  /*
   * Een volledig terugbetaald pakket of een pakket
   * zonder resterend trainersdeel is geen transferbron.
   *
   * Een vrij budget van nul is op zichzelf geen reden
   * voor afwijzing: de huidige opdracht kan al in
   * registeredTransferCents zijn opgenomen.
   */
  if (
    balance.remainingTotalCents <= 0 ||
    balance.remainingTrainerCents <= 0 ||
    balance.refundedLessonCount >=
      expected.lessonCount
  ) {
    throw new Error(
      "TRANSFER_SOURCE_PACKAGE_FULLY_REFUNDED",
    );
  }

  if (expected.paymentChannel === "checkout") {
    if (
      !["hosted", "embedded"].includes(
        expected.checkoutMode,
      ) ||
      !isCheckoutSessionId(
        expected.checkoutSessionId,
      ) ||
      (
        expected.storedChargeId !== null &&
        !isChargeId(expected.storedChargeId)
      )
    ) {
      throw new Error(
        "TRANSFER_SOURCE_CHECKOUT_CONTEXT_INVALID",
      );
    }

    return;
  }

  if (
    expected.paymentChannel !== "paymentsheet" ||
    expected.checkoutMode !== "paymentsheet" ||
    expected.checkoutSessionId !== null ||
    !isChargeId(expected.storedChargeId) ||
    ![5, 8, 10, 12].includes(expected.lessonCount)
  ) {
    throw new Error(
      "TRANSFER_SOURCE_NATIVE_CONTEXT_INVALID",
    );
  }
}

/*
 * Websitepakketmetadata.
 *
 * Bestaande verplichte identiteitsvelden behouden.
 * Native of losse-lesmetadata niet accepteren.
 */
function validateCheckoutMetadata(
  metadata: Stripe.Metadata | null | undefined,
  expected: ExpectedSandboxPackageTransferSource,
  requireBookingType: boolean,
): void {
  if (
    !metadata ||
    metadata.gowtrain_checkout_attempt_id !==
      expected.checkoutAttemptId ||
    metadata.package_id !== expected.packageId ||
    metadata.player_id !== expected.playerId ||
    metadata.trainer_id !== expected.trainerId ||
    metadata.gowtrain_funds_flow !==
      "separate_transfers_v1" ||
    (
      requireBookingType &&
      metadata.booking_type !== "package"
    ) ||
    (
      "booking_type" in metadata &&
      metadata.booking_type !== "package"
    ) ||
    "gowtrain_package_payment_attempt_id" in
      metadata ||
    "gowtrain_single_payment_attempt_id" in
      metadata ||
    "gowtrain_booking_id" in metadata ||
    "gowtrain_package_id" in metadata ||
    "gowtrain_booking_type" in metadata
  ) {
    throw new Error(
      "TRANSFER_SOURCE_CHECKOUT_METADATA_MISMATCH",
    );
  }
}

/*
 * GT-011.
 * Exacte native pakketmetadata.
 */
function validateNativeMetadata(
  metadata: Stripe.Metadata | null | undefined,
  expected: ExpectedSandboxPackageTransferSource,
): void {
  const required: Record<string, string> = {
    gowtrain_package_payment_attempt_id:
      expected.checkoutAttemptId,

    gowtrain_package_id:
      expected.packageId,

    gowtrain_trainer_id:
      expected.trainerId,

    gowtrain_player_id:
      expected.playerId,

    gowtrain_payment_channel:
      "paymentsheet",

    gowtrain_booking_type:
      "package",

    gowtrain_funds_flow:
      "separate_transfers_v1",

    gowtrain_participant_count:
      String(expected.participantCount),

    gowtrain_lesson_count:
      String(expected.lessonCount),
  };

  if (
    !metadata ||
    Object.keys(metadata).length !==
      Object.keys(required).length ||
    Object.entries(required).some(
      ([key, value]) =>
        metadata[key] !== value,
    )
  ) {
    throw new Error(
      "TRANSFER_SOURCE_NATIVE_METADATA_MISMATCH",
    );
  }
}

/*
 * Controle van de oorspronkelijke Stripe-betaling.
 *
 * De aanroepende backend is verantwoordelijk voor:
 * - gecontroleerde databasecontext;
 * - Stripe-testclient;
 * - trainerbestemming;
 * - volledige transferhistorie;
 * - claim en prepare.
 *
 * Geen databasewrites of Stripe-writes.
 */
export async function verifySandboxPackageTransferSource(
  stripe: Stripe,
  expected: ExpectedSandboxPackageTransferSource,
): Promise<VerifiedSandboxPackageTransferSource> {
  validateExpected(expected);

  const checkedAt = new Date().toISOString();

  /*
   * Alleen websitepakketten hebben een Checkout Session.
   */
  if (expected.paymentChannel === "checkout") {
    const session =
      await stripe.checkout.sessions.retrieve(
        expected.checkoutSessionId,
      );

    if (
      session.object !== "checkout.session" ||
      session.id !== expected.checkoutSessionId ||
      session.livemode !== false ||
      session.mode !== "payment" ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      objectId(session.payment_intent) !==
        expected.paymentIntentId ||
      session.amount_total !==
        expected.totalAmountCents ||
      session.currency !== expected.currency ||
      session.client_reference_id !==
        expected.checkoutAttemptId
    ) {
      throw new Error(
        "TRANSFER_SOURCE_CHECKOUT_MISMATCH",
      );
    }

    /*
     * Stripe-versies kunnen verschillende benamingen
     * voor Hosted en Embedded Checkout gebruiken.
     * Geen ander type als deze betaalroute accepteren.
     */
    const uiMode: string | null =
      session.ui_mode ?? null;

    if (
      (
        expected.checkoutMode === "embedded" &&
        uiMode !== "embedded" &&
        uiMode !== "embedded_page"
      ) ||
      (
        expected.checkoutMode === "hosted" &&
        uiMode !== "hosted" &&
        uiMode !== "hosted_page"
      )
    ) {
      throw new Error(
        "TRANSFER_SOURCE_CHECKOUT_MODE_MISMATCH",
      );
    }

    validateCheckoutMetadata(
      session.metadata,
      expected,
      true,
    );
  }

  /*
   * PaymentIntent rechtstreeks ophalen.
   * Beide ondersteunde automatische capturemethoden.
   */
  const paymentIntent =
    await stripe.paymentIntents.retrieve(
      expected.paymentIntentId,
    );

  if (
    paymentIntent.object !== "payment_intent" ||
    paymentIntent.id !== expected.paymentIntentId ||
    paymentIntent.livemode !== false ||
    paymentIntent.status !== "succeeded" ||
    paymentIntent.currency !== expected.currency ||
    paymentIntent.amount !==
      expected.totalAmountCents ||
    paymentIntent.amount_received !==
      expected.totalAmountCents ||
    paymentIntent.amount_capturable !== 0 ||
    (
      paymentIntent.capture_method !==
        "automatic" &&
      paymentIntent.capture_method !==
        "automatic_async"
    )
  ) {
    throw new Error(
      "TRANSFER_SOURCE_PAYMENT_INTENT_MISMATCH",
    );
  }

  if (expected.paymentChannel === "paymentsheet") {
    validateNativeMetadata(
      paymentIntent.metadata,
      expected,
    );
  } else {
    validateCheckoutMetadata(
      paymentIntent.metadata,
      expected,
      false,
    );
  }

  /*
   * Uitsluitend separate transfers.
   */
  if (
    paymentIntent.transfer_data != null ||
    paymentIntent.application_fee_amount != null ||
    paymentIntent.on_behalf_of != null
  ) {
    throw new Error(
      "TRANSFER_SOURCE_PAYMENT_FUNDS_FLOW_MISMATCH",
    );
  }

  const chargeId = objectId(
    paymentIntent.latest_charge,
  );

  if (
    !isChargeId(chargeId) ||
    (
      expected.storedChargeId !== null &&
      expected.storedChargeId !== chargeId
    )
  ) {
    throw new Error(
      "TRANSFER_SOURCE_CHARGE_REFERENCE_MISMATCH",
    );
  }

  /*
   * Niet vertrouwen op een oude of gedeeltelijk
   * embedded Charge.
   */
  const charge =
    await stripe.charges.retrieve(chargeId);

  if (
    charge.object !== "charge" ||
    charge.id !== chargeId ||
    objectId(charge.payment_intent) !==
      expected.paymentIntentId ||
    charge.livemode !== false ||
    charge.status !== "succeeded" ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.currency !== expected.currency ||
    charge.amount !== expected.totalAmountCents ||
    charge.amount_captured !==
      expected.totalAmountCents
  ) {
    throw new Error(
      "TRANSFER_SOURCE_CHARGE_MISMATCH",
    );
  }

  if (
    charge.transfer_data != null ||
    charge.transfer != null ||
    charge.application_fee != null ||
    charge.application_fee_amount != null ||
    charge.on_behalf_of != null
  ) {
    throw new Error(
      "TRANSFER_SOURCE_CHARGE_FUNDS_FLOW_MISMATCH",
    );
  }

  if (charge.disputed !== false) {
    throw new Error(
      "TRANSFER_SOURCE_DISPUTE_REQUIRES_REVIEW",
    );
  }

  /*
   * LIVE-072 / LIVE-082
   *
   * Volledige vergelijking van alle Stripe-refunds
   * met de gecontroleerde databaseadministratie.
   *
   * Geen algemene afwijzing meer uitsluitend omdat
   * een andere pakketles is terugbetaald.
   */
  const refundVerification =
    await verifySandboxPackageRefunds(
      stripe,
      charge,
      expected.financialBalance,
    );

  if (
    refundVerification.refundsVerified !== true ||
    refundVerification.fullyRefunded !== false ||
    refundVerification.transferAuthorized !== false ||
    refundVerification.purchaseId !==
      expected.purchaseId ||
    refundVerification.paymentIntentId !==
      expected.paymentIntentId ||
    refundVerification.chargeId !== charge.id ||
    refundVerification.originalTotalCents !==
      expected.totalAmountCents ||
    refundVerification.remainingTotalCents <= 0 ||
    refundVerification.remainingTrainerCents <= 0 ||
    refundVerification.currency !== "eur" ||
    refundVerification.livemode !== false
  ) {
    throw new Error(
      "TRANSFER_SOURCE_REFUND_REQUIRES_REVIEW",
    );
  }

  /*
   * Een bestaande of historische dispute blijft
   * een expliciete blokkering.
   */
  const disputes = await stripe.disputes.list({
    charge: charge.id,
    limit: 1,
  });

  if (
    !Array.isArray(disputes.data) ||
    disputes.data.length !== 0 ||
    disputes.has_more !== false
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DISPUTE_REQUIRES_REVIEW",
    );
  }

  return {
    purchaseId: expected.purchaseId,

    checkoutAttemptId:
      expected.checkoutAttemptId,

    paymentChannel:
      expected.paymentChannel,

    checkoutMode:
      expected.checkoutMode,

    checkoutSessionId:
      expected.checkoutSessionId,

    paymentIntentId:
      paymentIntent.id,

    chargeId:
      charge.id,

    participantCount:
      expected.participantCount,

    lessonCount:
      expected.lessonCount,

    /*
     * Het oorspronkelijke betaalbedrag behouden.
     * Niet vervangen door het bedrag na refunds.
     */
    amountCents:
      charge.amount_captured,

    currency: "eur",

    livemode: false,

    fundsFlow: "separate_transfers_v1",

    refundVerification,

    checkedAt,
  };
}
