import "server-only";

import Stripe from "stripe";

import {
  createClient,
} from "@supabase/supabase-js";

import {
  inspectSandboxSourceTransfers,
  type SandboxSourceTransferInspection,
} from "@/lib/inspect-sandbox-source-transfers";

import {
  verifySandboxPackageTransferSource,
  type ExpectedSandboxPackageTransferSource,
  type VerifiedSandboxPackageTransferSource,
} from "@/lib/verify-sandbox-package-transfer-source";

import {
  validateSandboxPackageRefundBalance,
  type ExpectedSandboxPackageRefundBalance,
  type SandboxPackageRefundEvidence,
} from "@/lib/verify-sandbox-package-refunds";

/*
 * GOWTRAIN
 *
 * LIVE-009 / LIVE-068 / LIVE-072 / LIVE-082 / LIVE-089
 *
 * Server-side inspectie van pakkettransferbronnen.
 *
 * Geen publieke route.
 * Geen vrije browserinput.
 * Geen registratie, claim, prepare of Stripe-write.
 */

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(
      "TRANSFER_SOURCE_CONFIGURATION_MISSING",
    );
  }

  return value;
}

function isObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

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

function isTimestamp(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function requiredInteger(
  value: unknown,
  minimum = 0,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > 2147483647
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DATABASE_AMOUNT_INVALID",
    );
  }

  return value;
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

/*
 * Geen type assertions gebruiken om onbetrouwbare
 * databasewaarden als financieel bewijs te behandelen.
 */
function readRefundEvidence(
  value: unknown,
): SandboxPackageRefundEvidence[] {
  if (!Array.isArray(value)) {
    throw new Error(
      "TRANSFER_SOURCE_REFUND_EVIDENCE_MISSING",
    );
  }

  return value.map(
    (raw: unknown): SandboxPackageRefundEvidence => {
      if (
        !isObject(raw) ||
        !isUuid(raw.request_id) ||
        typeof raw.refund_id !== "string" ||
        raw.refund_id.length > 255 ||
        !/^(re|pyr)_[A-Za-z0-9]+$/.test(
          raw.refund_id,
        ) ||
        raw.currency !== "eur" ||
        raw.status !== "succeeded"
      ) {
        throw new Error(
          "TRANSFER_SOURCE_REFUND_EVIDENCE_INVALID",
        );
      }

      return {
        request_id: raw.request_id,
        refund_id: raw.refund_id,

        amount_cents: requiredInteger(
          raw.amount_cents,
          1,
        ),

        currency: "eur",

        status: "succeeded",
      };
    },
  );
}

/*
 * De interne balans komt uitsluitend via de
 * gecontroleerde bestaande broncontext-RPC.
 *
 * Geen rechtstreekse toegang vanuit de mobiele app.
 */
function readFinancialBalance(
  value: unknown,
  input: {
    purchaseId: string;
    checkoutAttemptId: string;
    paymentIntentId: string;
    paymentChannel: "checkout" | "paymentsheet";
    checkoutMode:
      | "hosted"
      | "embedded"
      | "paymentsheet";
    lessonCount: number;
    participantCount: number;
    totalAmountCents: number;
  },
): ExpectedSandboxPackageRefundBalance {
  if (
    !isObject(value) ||
    value.purchase_id !== input.purchaseId ||
    value.checkout_attempt_id !==
      input.checkoutAttemptId ||
    value.payment_channel !==
      input.paymentChannel ||
    value.checkout_mode !== input.checkoutMode ||
    value.lesson_count !== input.lessonCount ||
    value.participant_count !==
      input.participantCount ||
    value.original_total_cents !==
      input.totalAmountCents ||
    value.database_balance_verified !== true ||
    value.stripe_verification_required !== true ||
    value.transfer_authorized !== false
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DATABASE_BALANCE_INVALID",
    );
  }

  const balance:
    ExpectedSandboxPackageRefundBalance = {
      purchaseId: input.purchaseId,

      paymentIntentId:
        input.paymentIntentId,

      originalTotalCents:
        requiredInteger(
          value.original_total_cents,
          1,
        ),

      originalCommissionCents:
        requiredInteger(
          value.original_commission_cents,
        ),

      originalTrainerCents:
        requiredInteger(
          value.original_trainer_cents,
        ),

      lessonCount:
        requiredInteger(
          value.lesson_count,
          1,
        ),

      refundedLessonCount:
        requiredInteger(
          value.refunded_lesson_count,
        ),

      refundRequestCount:
        requiredInteger(
          value.refund_request_count,
        ),

      refundedTotalCents:
        requiredInteger(
          value.refunded_total_cents,
        ),

      refundedCommissionCents:
        requiredInteger(
          value.refunded_commission_cents,
        ),

      refundedTrainerCents:
        requiredInteger(
          value.refunded_trainer_cents,
        ),

      remainingTotalCents:
        requiredInteger(
          value.remaining_total_cents,
        ),

      remainingCommissionCents:
        requiredInteger(
          value.remaining_commission_cents,
        ),

      remainingTrainerCents:
        requiredInteger(
          value.remaining_trainer_cents,
        ),

      registeredTransferCents:
        requiredInteger(
          value.registered_transfer_cents,
        ),

      appliedTransferCents:
        requiredInteger(
          value.applied_transfer_cents,
        ),

      unallocatedTransferBudgetCents:
        requiredInteger(
          value.unallocated_transfer_budget_cents,
        ),

      refundEvidence:
        readRefundEvidence(
          value.refund_evidence,
        ),

      databaseBalanceVerified: true,

      stripeVerificationRequired: true,

      transferAuthorized: false,
    };

  /*
   * Financiele samenhang onafhankelijk controleren.
   */
  validateSandboxPackageRefundBalance(
    balance,
  );

  return balance;
}

/*
 * Databasecontext omzetten naar een gecontroleerde,
 * kanaalafhankelijke Stripe-verificatieopdracht.
 */
function readExpectedSource(
  context: unknown,
  purchaseId: string,
): ExpectedSandboxPackageTransferSource {
  if (
    !isObject(context) ||
    context.purchase_id !== purchaseId ||
    context.allocation_verified !== true ||
    context.stripe_livemode !== false ||
    context.funds_flow !== "separate_transfers_v1" ||
    context.currency !== "eur" ||
    !isUuid(context.checkout_attempt_id) ||
    !isUuid(context.package_id) ||
    !isUuid(context.player_id) ||
    !isUuid(context.trainer_id) ||
    typeof context.payment_intent_id !== "string" ||
    context.payment_intent_id.length > 255 ||
    !/^pi_[A-Za-z0-9]+$/.test(
      context.payment_intent_id,
    )
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DATABASE_CONTEXT_INVALID",
    );
  }

  const totalAmountCents = requiredInteger(
    context.total_amount_cents,
    1,
  );

  const lessonCount = requiredInteger(
    context.lesson_count,
    1,
  );

  const participantCount = requiredInteger(
    context.participant_count,
    1,
  );

  if (participantCount > 4) {
    throw new Error(
      "TRANSFER_SOURCE_PARTICIPANTS_INVALID",
    );
  }

  const common = {
    purchaseId,

    checkoutAttemptId:
      context.checkout_attempt_id,

    packageId:
      context.package_id,

    playerId:
      context.player_id,

    trainerId:
      context.trainer_id,

    paymentIntentId:
      context.payment_intent_id,

    totalAmountCents,

    participantCount,

    lessonCount,

    currency: "eur" as const,
  };

  if (context.payment_channel === "checkout") {
    if (
      (
        context.checkout_mode !== "hosted" &&
        context.checkout_mode !== "embedded"
      ) ||
      typeof context.checkout_session_id !==
        "string" ||
      context.checkout_session_id.length > 255 ||
      !/^cs_test_[A-Za-z0-9]+$/.test(
        context.checkout_session_id,
      ) ||
      (
        context.stored_charge_id !== null &&
        !isChargeId(context.stored_charge_id)
      )
    ) {
      throw new Error(
        "TRANSFER_SOURCE_CHECKOUT_DATABASE_INVALID",
      );
    }

    const checkoutMode = context.checkout_mode;

    const financialBalance = readFinancialBalance(
      context.financial_balance,
      {
        ...common,

        paymentChannel: "checkout",

        checkoutMode,
      },
    );

    return {
      ...common,

      paymentChannel: "checkout",

      checkoutMode,

      checkoutSessionId:
        context.checkout_session_id,

      storedChargeId:
        context.stored_charge_id,

      financialBalance,
    };
  }

  if (context.payment_channel === "paymentsheet") {
    if (
      context.checkout_mode !== "paymentsheet" ||
      context.checkout_session_id !== null ||
      !isChargeId(context.stored_charge_id) ||
      ![5, 8, 10, 12].includes(lessonCount)
    ) {
      throw new Error(
        "TRANSFER_SOURCE_NATIVE_DATABASE_INVALID",
      );
    }

    const financialBalance = readFinancialBalance(
      context.financial_balance,
      {
        ...common,

        paymentChannel: "paymentsheet",

        checkoutMode: "paymentsheet",
      },
    );

    return {
      ...common,

      paymentChannel: "paymentsheet",

      checkoutMode: "paymentsheet",

      checkoutSessionId: null,

      storedChargeId:
        context.stored_charge_id,

      financialBalance,
    };
  }

  throw new Error(
    "TRANSFER_SOURCE_PAYMENT_CHANNEL_UNSUPPORTED",
  );
}

export async function inspectSandboxPackageTransferSource(
  purchaseId: string,
): Promise<
  VerifiedSandboxPackageTransferSource & {
    transferInspection: SandboxSourceTransferInspection;
  }
> {
  if (!isUuid(purchaseId)) {
    throw new Error(
      "TRANSFER_SOURCE_PURCHASE_ID_INVALID",
    );
  }

  purchaseId = purchaseId.toLowerCase();

  const stripeKey = requiredEnv(
    "STRIPE_SECRET_KEY",
  );

  if (
    !stripeKey.startsWith("sk_test_") &&
    !stripeKey.startsWith("rk_test_")
  ) {
    throw new Error(
      "TRANSFER_SOURCE_TEST_KEY_REQUIRED",
    );
  }

  const stripe = new Stripe(stripeKey, {
    timeout: 10_000,
    maxNetworkRetries: 0,
  });

  const supabaseAdmin = createClient(
    requiredEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requiredEnv("SUPABASE_SERVICE_ROLE_KEY"),
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    },
  );

  /*
   * Alleen deze bestaande, gecontroleerde RPC gebruiken.
   */
  const { data, error } = await supabaseAdmin.rpc(
    "read_sandbox_package_transfer_source_context",
    {
      p_purchase_id: purchaseId,
    },
  );

  if (error) {
    console.error(
      "Pakketbroncontext niet bevestigd:",
      {
        databaseCode: error.code,
      },
    );

    throw new Error(
      "TRANSFER_SOURCE_DATABASE_CONTEXT_NOT_CONFIRMED",
    );
  }

  const expected = readExpectedSource(
    data,
    purchaseId,
  );

  /*
   * De bestemming uitsluitend uit de vastgelegde
   * trainerkoppeling lezen.
   */
  const {
    data: trainer,
    error: trainerError,
  } = await supabaseAdmin
    .from("trainers")
    .select(`
      id,
      user_id,
      stripe_account_id,
      stripe_account_api,
      stripe_account_livemode,
      stripe_account_closed,
      stripe_transfers_status
    `)
    .eq("id", expected.trainerId)
    .maybeSingle();

  if (trainerError) {
    throw new Error(
      "TRANSFER_SOURCE_DESTINATION_LOOKUP_FAILED",
    );
  }

  if (
    !trainer ||
    trainer.id !== expected.trainerId ||
    !isUuid(trainer.user_id) ||
    typeof trainer.stripe_account_id !== "string" ||
    trainer.stripe_account_id.length > 255 ||
    !/^acct_[A-Za-z0-9]+$/.test(
      trainer.stripe_account_id,
    ) ||
    trainer.stripe_account_api !== "accounts_v2" ||
    trainer.stripe_account_livemode !== false ||
    trainer.stripe_account_closed !== false ||
    trainer.stripe_transfers_status !== "active"
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DESTINATION_CONTEXT_INVALID",
    );
  }

  const destinationAccountId =
    trainer.stripe_account_id;

  /*
   * Bestaande gekoppelde Connect-aanmaakpoging
   * controleren.
   */
  const {
    data: connectAttempt,
    error: connectAttemptError,
  } = await supabaseAdmin
    .from("trainer_connect_attempts")
    .select(
      "id, trainer_user_id, stripe_livemode, linked_at",
    )
    .eq("trainer_id", expected.trainerId)
    .eq("stripe_account_id", destinationAccountId)
    .eq("account_api", "accounts_v2")
    .eq("status", "linked")
    .maybeSingle();

  if (connectAttemptError) {
    throw new Error(
      "TRANSFER_SOURCE_CONNECT_ATTEMPT_LOOKUP_FAILED",
    );
  }

  if (
    !connectAttempt ||
    !isUuid(connectAttempt.id) ||
    connectAttempt.trainer_user_id !==
      trainer.user_id ||
    connectAttempt.stripe_livemode !== false ||
    !isTimestamp(connectAttempt.linked_at)
  ) {
    throw new Error(
      "TRANSFER_SOURCE_CONNECT_LINK_INVALID",
    );
  }

  /*
   * Checkout indien van toepassing, PaymentIntent,
   * Charge, alle refunds en disputes controleren.
   */
  const source =
    await verifySandboxPackageTransferSource(
      stripe,
      expected,
    );

  /*
   * De volledige relevante Stripe-transferhistorie
   * blijft verplicht.
   */
  const transferInspection =
    await inspectSandboxSourceTransfers(
      stripe,
      {
        sourceChargeId: source.chargeId,

        destinationAccountId,
      },
    );

  if (
    transferInspection.sourceChargeId !==
      source.chargeId ||
    transferInspection.destinationAccountId !==
      destinationAccountId
  ) {
    throw new Error(
      "TRANSFER_SOURCE_INSPECTION_CONTEXT_MISMATCH",
    );
  }

  /*
   * Bestemming opnieuw controleren na de Stripe-reads.
   *
   * Dit vervangt geen transactionele hercontrole
   * bij prepare.
   */
  const {
    data: currentTrainer,
    error: currentTrainerError,
  } = await supabaseAdmin
    .from("trainers")
    .select("id")
    .eq("id", expected.trainerId)
    .eq("user_id", trainer.user_id)
    .eq("stripe_account_id", destinationAccountId)
    .eq("stripe_account_api", "accounts_v2")
    .eq("stripe_account_livemode", false)
    .eq("stripe_account_closed", false)
    .eq("stripe_transfers_status", "active")
    .maybeSingle();

  if (
    currentTrainerError ||
    !currentTrainer ||
    currentTrainer.id !== expected.trainerId
  ) {
    throw new Error(
      "TRANSFER_SOURCE_DESTINATION_RECHECK_FAILED",
    );
  }

  /*
   * Geen uitspraak over de uitvoeringsgeschiktheid
   * van een specifieke training.
   *
   * De volledige databasehistorie, claimcontext,
   * actuele Connect-status en prepare blijven nodig.
   */
  return {
    ...source,

    transferInspection,
  };
}
