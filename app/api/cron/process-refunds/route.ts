import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { syncStripeRefund } from "@/lib/sync-stripe-refund";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} ontbreekt.`);
  }

  return value;
}

const stripeKey = requiredEnv("STRIPE_SECRET_KEY");
const cronSecret = requiredEnv("CRON_SECRET");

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
  }
);

type RefundRequest = {
  id: string;
  source_booking_id: string | null;
  source_package_purchase_id: string | null;
  amount_cents: number;
  currency: string;
  stripe_payment_intent_id: string;
  stripe_livemode: boolean;
  stripe_refund_id: string | null;
  stripe_idempotency_key: string;
  stripe_request_payload: unknown;
  first_stripe_request_at: string | null;
  lock_token: string;
  locked_until: string;
};

type PreparedRequest = {
  request_id: string;
  idempotency_key: string;
  stripe_payload: {
    payment_intent: string;
    amount: number;
    reason: "requested_by_customer";
    metadata: Record<string, string>;
  };
};

function json(
  body: Record<string, unknown>,
  status = 200
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function getStripeLivemode(): boolean {
  if (
    stripeKey.startsWith("sk_test_") ||
    stripeKey.startsWith("rk_test_")
  ) {
    return false;
  }

  if (
    stripeKey.startsWith("sk_live_") ||
    stripeKey.startsWith("rk_live_")
  ) {
    return true;
  }

  throw new Error("Onbekend Stripe-keyformaat.");
}

function getPaymentIntentId(
  refund: Stripe.Refund
): string | null {
  return typeof refund.payment_intent === "string"
    ? refund.payment_intent
    : refund.payment_intent?.id ?? null;
}

/*
 * Een fout niet blind opnieuw aanbieden als nieuwe refund.
 *
 * Vooral na een Stripe-timeout kan de refund al bestaan.
 * We behouden de opdracht voor gecontroleerd herstel.
 */
async function markForReview(
  request: RefundRequest,
  message: string
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("refund_requests")
    .update({
      status: "review_required",
      last_error: message.slice(0, 2000),
      locked_until: null,
      lock_token: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", request.id)
    .eq("status", "processing")
    .eq("lock_token", request.lock_token)
    .gt("locked_until", new Date().toISOString())
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Refundcontrole markeren mislukt:", {
      requestId: request.id,
      message: error.message,
    });

    return false;
  }

  return Boolean(data);
}

/*
 * Alle refunds van de oorspronkelijke betaling ophalen.
 *
 * Een onvolledige lijst mag niet worden gebruikt om te
 * concluderen dat er geen eerdere refund bestaat.
 */
async function listPaymentRefunds(
  paymentIntentId: string
): Promise<Stripe.Refund[]> {
  const refunds: Stripe.Refund[] = [];
  let startingAfter: string | undefined;

  for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
    const page = await stripe.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
      ...(startingAfter
        ? { starting_after: startingAfter }
        : {}),
    });

    refunds.push(...page.data);

    if (!page.has_more) {
      return refunds;
    }

    const lastRefund = page.data[page.data.length - 1];

    if (!lastRefund) {
      throw new Error(
        "De Stripe-refundlijst is onvolledig."
      );
    }

    startingAfter = lastRefund.id;
  }

  throw new Error(
    "Te veel refundresultaten om automatisch volledig te controleren."
  );
}

/*
 * Controleer de koppeling met de oorspronkelijke aankoop
 * en de bronmetadata op de Payment Intent.
 */
async function validatePackageRefundSource(
  request: RefundRequest,
  paymentIntent: Stripe.PaymentIntent,
  charge: Stripe.Charge,
): Promise<{
  expectedAmount: number;
  expectedCurrency: string;
}> {
  if (
    !request.source_package_purchase_id ||
    request.source_booking_id !== null
  ) {
    throw new Error("REFUND_PACKAGE_SOURCE_INVALID");
  }

  const { data: purchase, error: purchaseError } =
    await supabaseAdmin
      .from("package_purchases")
      .select(`
        id,
        package_id,
        player_id,
        trainer_id,
        participant_count,
        lesson_count,
        total_price_cents,
        currency,
        commission_rate_bps,
        commission_amount_cents,
        trainer_net_amount_cents,
        payment_channel,
        checkout_attempt_id,
        stripe_checkout_session_id,
        stripe_payment_intent_id,
        stripe_charge_id,
        stripe_livemode,
        funds_flow,
        paid_at
      `)
      .eq("id", request.source_package_purchase_id)
      .maybeSingle();

  if (purchaseError || !purchase) {
    throw new Error("REFUND_PACKAGE_PURCHASE_NOT_CONFIRMED");
  }

  if (
    purchase.id !== request.source_package_purchase_id ||
    purchase.stripe_payment_intent_id !== paymentIntent.id ||
    purchase.stripe_livemode !== false ||
    request.stripe_livemode !== false ||
    purchase.funds_flow !== "separate_transfers_v1" ||
    purchase.currency !== "eur" ||
    !Number.isSafeInteger(purchase.total_price_cents) ||
    purchase.total_price_cents <= 0 ||
    !Number.isSafeInteger(purchase.participant_count) ||
    purchase.participant_count < 1 ||
    purchase.participant_count > 4 ||
    !Number.isSafeInteger(purchase.lesson_count) ||
    purchase.lesson_count <= 0 ||
    typeof purchase.paid_at !== "string" ||
    !Number.isFinite(Date.parse(purchase.paid_at))
  ) {
    throw new Error("REFUND_PACKAGE_PURCHASE_CONTEXT_INVALID");
  }

  /*
   * De oorspronkelijke financiële verdeling blijft leidend.
   * Geen herberekening met het huidige trainerpercentage.
   */
  if (
    !Number.isSafeInteger(purchase.commission_rate_bps) ||
    purchase.commission_rate_bps < 0 ||
    purchase.commission_rate_bps > 3000 ||
    !Number.isSafeInteger(purchase.commission_amount_cents) ||
    purchase.commission_amount_cents < 0 ||
    !Number.isSafeInteger(purchase.trainer_net_amount_cents) ||
    purchase.trainer_net_amount_cents < 0 ||
    purchase.commission_amount_cents +
      purchase.trainer_net_amount_cents !==
      purchase.total_price_cents
  ) {
    throw new Error("REFUND_PACKAGE_ALLOCATION_INVALID");
  }

  if (
    purchase.stripe_charge_id !== null &&
    purchase.stripe_charge_id !== charge.id
  ) {
    throw new Error("REFUND_PACKAGE_CHARGE_CONFLICT");
  }

  if (
    purchase.payment_channel !== "checkout" &&
    purchase.payment_channel !== "paymentsheet"
  ) {
    throw new Error("REFUND_PACKAGE_CHANNEL_UNSUPPORTED");
  }

  const native = purchase.payment_channel === "paymentsheet";

  /*
   * LIVE-021 / LIVE-089
   * Native pakketten gebruiken geen Checkout Session.
   * Websitepakketten vereisen juist een echte Session.
   */
  if (native) {
    if (
      purchase.stripe_checkout_session_id !== null ||
      typeof purchase.checkout_attempt_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        purchase.checkout_attempt_id,
      ) ||
      typeof purchase.stripe_charge_id !== "string" ||
      !/^(ch|py)_[A-Za-z0-9]+$/.test(
        purchase.stripe_charge_id,
      ) ||
      purchase.stripe_charge_id !== charge.id ||
      ![5, 8, 10, 12].includes(purchase.lesson_count)
    ) {
      throw new Error("REFUND_PACKAGE_NATIVE_CONTEXT_INVALID");
    }
  } else {
    if (
      typeof purchase.stripe_checkout_session_id !== "string" ||
      !/^cs_test_[A-Za-z0-9]+$/.test(
        purchase.stripe_checkout_session_id,
      ) ||
      purchase.stripe_checkout_session_id.length > 255
    ) {
      throw new Error("REFUND_PACKAGE_CHECKOUT_CONTEXT_INVALID");
    }
  }

  /*
   * De oorspronkelijke betaalpoging ophalen.
   *
   * Historische websiteaankopen hebben nog geen
   * checkout_attempt_id en worden via hun Session gekoppeld.
   */
  let attemptQuery = supabaseAdmin
    .from("checkout_attempts")
    .select(`
      id,
      booking_id,
      package_id,
      player_id,
      trainer_id,
      checkout_mode,
      status,
      amount_cents,
      currency,
      commission_rate_bps,
      commission_amount_cents,
      trainer_net_amount_cents,
      stripe_livemode,
      funds_flow,
      stripe_checkout_session_id,
      stripe_payment_intent_id,
      stripe_session_expires_at,
      first_stripe_request_at,
      checkout_parameters,
      purchase_snapshot,
      paid_at,
      closed_at
    `);

  if (native) {
    attemptQuery = attemptQuery.eq(
      "id",
      purchase.checkout_attempt_id,
    );
  } else {
    attemptQuery = attemptQuery.eq(
      "stripe_checkout_session_id",
      purchase.stripe_checkout_session_id,
    );
  }

  const {
    data: attempt,
    error: attemptError,
  } = await attemptQuery.maybeSingle();

  if (
    attemptError ||
    !attempt ||
    attempt.booking_id !== null ||
    attempt.package_id !== purchase.package_id ||
    attempt.player_id !== purchase.player_id ||
    attempt.trainer_id !== purchase.trainer_id ||
    attempt.status !== "paid" ||
    attempt.stripe_livemode !== false ||
    attempt.funds_flow !== "separate_transfers_v1" ||
    attempt.stripe_payment_intent_id !== paymentIntent.id ||
    attempt.amount_cents !== purchase.total_price_cents ||
    attempt.currency !== purchase.currency ||
    attempt.commission_rate_bps !==
      purchase.commission_rate_bps ||
    attempt.commission_amount_cents !==
      purchase.commission_amount_cents ||
    attempt.trainer_net_amount_cents !==
      purchase.trainer_net_amount_cents ||
    typeof attempt.paid_at !== "string" ||
    !Number.isFinite(Date.parse(attempt.paid_at)) ||
    attempt.closed_at !== null ||
    typeof attempt.first_stripe_request_at !== "string" ||
    !Number.isFinite(
      Date.parse(attempt.first_stripe_request_at),
    ) ||
    (
      purchase.checkout_attempt_id !== null &&
      purchase.checkout_attempt_id !== attempt.id
    )
  ) {
    throw new Error("REFUND_PACKAGE_ATTEMPT_MISMATCH");
  }

  const metadata = paymentIntent.metadata ?? {};

  if (native) {
    /*
     * GT-011
     * Exacte native pakketmetadata controleren.
     */
    if (
      attempt.checkout_mode !== "paymentsheet" ||
      attempt.stripe_checkout_session_id !== null ||
      attempt.stripe_session_expires_at !== null ||
      attempt.id !== purchase.checkout_attempt_id
    ) {
      throw new Error(
        "REFUND_PACKAGE_NATIVE_ATTEMPT_INVALID",
      );
    }

    const expectedMetadata: Record<string, string> = {
      gowtrain_package_payment_attempt_id: attempt.id,
      gowtrain_package_id: purchase.package_id,
      gowtrain_trainer_id: purchase.trainer_id,
      gowtrain_player_id: purchase.player_id,
      gowtrain_payment_channel: "paymentsheet",
      gowtrain_booking_type: "package",
      gowtrain_funds_flow: "separate_transfers_v1",
      gowtrain_participant_count: String(
        purchase.participant_count,
      ),
      gowtrain_lesson_count: String(
        purchase.lesson_count,
      ),
    };

    if (
      Object.keys(metadata).length !==
        Object.keys(expectedMetadata).length ||
      Object.entries(expectedMetadata).some(
        ([key, value]) => metadata[key] !== value,
      )
    ) {
      throw new Error(
        "REFUND_PACKAGE_NATIVE_METADATA_MISMATCH",
      );
    }

    const snapshot: unknown = attempt.purchase_snapshot;

    const parameters: unknown = attempt.checkout_parameters;

    if (
      !isRefundObject(snapshot) ||
      snapshot.snapshot_version !== 2 ||
      snapshot.package_id !== purchase.package_id ||
      snapshot.participant_count !==
        purchase.participant_count ||
      snapshot.lesson_count !== purchase.lesson_count ||
      typeof snapshot.max_participants !== "number" ||
      !Number.isSafeInteger(snapshot.max_participants) ||
      snapshot.max_participants < purchase.participant_count ||
      snapshot.max_participants > 4 ||
      !Array.isArray(snapshot.slots) ||
      snapshot.slots.length !== purchase.lesson_count
    ) {
      throw new Error(
        "REFUND_PACKAGE_NATIVE_SNAPSHOT_INVALID",
      );
    }

    if (
      !isRefundObject(parameters) ||
      parameters.amount !== purchase.total_price_cents ||
      parameters.currency !== purchase.currency ||
      parameters.capture_method !== "automatic" ||
      parameters.confirmation_method !== "automatic" ||
      parameters.transfer_data != null ||
      parameters.application_fee_amount != null ||
      parameters.on_behalf_of != null ||
      !isRefundObject(parameters.metadata)
    ) {
      throw new Error(
        "REFUND_PACKAGE_NATIVE_PARAMETERS_INVALID",
      );
    }

    const storedMetadata = parameters.metadata;

    if (
      Object.keys(storedMetadata).length !==
        Object.keys(expectedMetadata).length ||
      Object.entries(expectedMetadata).some(
        ([key, value]) => storedMetadata[key] !== value,
      )
    ) {
      throw new Error(
        "REFUND_PACKAGE_NATIVE_STORED_METADATA_MISMATCH",
      );
    }
  } else {
    /*
     * Bestaande Hosted en Embedded websitebetalingen.
     * Geen native metadata als websitebetaling accepteren.
     */
    if (
      !["hosted", "embedded"].includes(
        attempt.checkout_mode,
      ) ||
      attempt.stripe_checkout_session_id !==
        purchase.stripe_checkout_session_id ||
      metadata.gowtrain_checkout_attempt_id !== attempt.id ||
      metadata.package_id !== purchase.package_id ||
      metadata.player_id !== purchase.player_id ||
      metadata.trainer_id !== purchase.trainer_id ||
      metadata.booking_type !== "package" ||
      metadata.gowtrain_funds_flow !==
        "separate_transfers_v1" ||
      "gowtrain_package_payment_attempt_id" in metadata ||
      "gowtrain_single_payment_attempt_id" in metadata
    ) {
      throw new Error(
        "REFUND_PACKAGE_CHECKOUT_METADATA_MISMATCH",
      );
    }

    const session = await stripe.checkout.sessions.retrieve(
      purchase.stripe_checkout_session_id,
    );

    const sessionIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? null;

    if (
      session.id !== purchase.stripe_checkout_session_id ||
      session.livemode !== false ||
      session.mode !== "payment" ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      sessionIntentId !== paymentIntent.id ||
      session.amount_total !== purchase.total_price_cents ||
      session.currency !== purchase.currency ||
      session.client_reference_id !== attempt.id ||
      session.metadata?.gowtrain_checkout_attempt_id !==
        attempt.id ||
      session.metadata?.package_id !== purchase.package_id ||
      session.metadata?.player_id !== purchase.player_id ||
      session.metadata?.trainer_id !== purchase.trainer_id ||
      session.metadata?.booking_type !== "package" ||
      session.metadata?.gowtrain_funds_flow !==
        "separate_transfers_v1"
    ) {
      throw new Error(
        "REFUND_PACKAGE_CHECKOUT_SESSION_MISMATCH",
      );
    }
  }

  return {
    expectedAmount: purchase.total_price_cents,
    expectedCurrency: purchase.currency,
  };
}

function isRefundObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

/*
 * LIVE-018 / LIVE-072 / LIVE-077 / LIVE-089
 *
 * Controle van de oorspronkelijke Stripe-betaling
 * voordat een refund mag worden voorbereid.
 *
 * Ondersteunt:
 * - losse trainingen;
 * - terugkerende trainingen;
 * - Hosted pakketbetalingen;
 * - Embedded pakketbetalingen;
 * - native PaymentSheet-pakketbetalingen.
 *
 * Geen refund of transfer aanmaken in deze functie.
 */
async function validateOriginalPayment(
  request: RefundRequest,
  paymentIntent: Stripe.PaymentIntent,
): Promise<void> {
  let expectedAmount: number;
  let expectedCurrency: string;

  if (
    request.stripe_livemode !== false ||
    paymentIntent.livemode !== false ||
    paymentIntent.id !== request.stripe_payment_intent_id ||
    paymentIntent.status !== "succeeded" ||
    paymentIntent.amount_capturable !== 0 ||
    (
      paymentIntent.capture_method !== "automatic" &&
      paymentIntent.capture_method !== "automatic_async"
    ) ||
    paymentIntent.transfer_data != null ||
    paymentIntent.application_fee_amount != null ||
    paymentIntent.on_behalf_of != null
  ) {
    throw new Error("REFUND_PAYMENT_CONTEXT_INVALID");
  }

  /*
   * De aanroepende worker haalt latest_charge
   * als uitgebreide Stripe Charge op.
   */
  const charge =
    paymentIntent.latest_charge &&
    typeof paymentIntent.latest_charge !== "string"
      ? paymentIntent.latest_charge
      : null;

  if (!charge) {
    throw new Error("REFUND_PAYMENT_CHARGE_MISSING");
  }

  const chargeIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id ?? null;

  if (
    !/^(ch|py)_[A-Za-z0-9]+$/.test(charge.id) ||
    chargeIntentId !== paymentIntent.id ||
    charge.livemode !== false ||
    charge.status !== "succeeded" ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.disputed !== false ||
    charge.amount !== paymentIntent.amount ||
    charge.amount_captured !== paymentIntent.amount_received ||
    charge.currency !== paymentIntent.currency ||
    charge.transfer_data != null ||
    charge.transfer != null ||
    charge.application_fee != null ||
    charge.application_fee_amount != null ||
    charge.on_behalf_of != null ||
    !Number.isSafeInteger(charge.amount_refunded) ||
    charge.amount_refunded < 0 ||
    charge.amount_refunded > charge.amount_captured
  ) {
    throw new Error("REFUND_PAYMENT_CHARGE_INVALID");
  }

  /*
   * Exact één financiële bron verplicht.
   */
  if (
    (request.source_package_purchase_id === null) ===
    (request.source_booking_id === null)
  ) {
    throw new Error("REFUND_PAYMENT_SOURCE_AMBIGUOUS");
  }

  if (request.source_package_purchase_id) {
    const source = await validatePackageRefundSource(
      request,
      paymentIntent,
      charge,
    );

    expectedAmount = source.expectedAmount;
    expectedCurrency = source.expectedCurrency;
  } else if (request.source_booking_id) {
    /*
     * Losse training of terugkerende training.
     * Een pakketles nooit als losse betaling behandelen.
     */
    const { data: booking, error } = await supabaseAdmin
      .from("bookings")
      .select(`
        id,
        trainer_id,
        package_purchase_id,
        total_price_cents,
        currency,
        stripe_payment_intent_id,
        stripe_charge_id,
        paid_at
      `)
      .eq("id", request.source_booking_id)
      .maybeSingle();

    if (error || !booking) {
      throw new Error("REFUND_SINGLE_BOOKING_MISSING");
    }

    if (
      booking.id !== request.source_booking_id ||
      booking.package_purchase_id !== null ||
      !booking.paid_at ||
      !Number.isFinite(Date.parse(booking.paid_at)) ||
      booking.stripe_payment_intent_id !== paymentIntent.id ||
      paymentIntent.metadata.gowtrain_booking_id !==
        booking.id ||
      paymentIntent.metadata.gowtrain_trainer_id !==
        booking.trainer_id ||
      paymentIntent.metadata.gowtrain_funds_flow !==
        "separate_transfers_v1" ||
      "gowtrain_package_payment_attempt_id" in
        paymentIntent.metadata ||
      "gowtrain_package_id" in paymentIntent.metadata ||
      "package_id" in paymentIntent.metadata ||
      (
        booking.stripe_charge_id !== null &&
        booking.stripe_charge_id !== charge.id
      )
    ) {
      throw new Error("REFUND_SINGLE_BOOKING_MISMATCH");
    }

    expectedAmount = booking.total_price_cents;
    expectedCurrency = booking.currency;
  } else {
    throw new Error("REFUND_PAYMENT_SOURCE_MISSING");
  }

  /*
   * Controleer het volledige oorspronkelijke bedrag.
   *
   * Een gedeeltelijke pakketrefund wordt in de
   * bestaande refundadministratie per les bepaald.
   */
  if (
    !Number.isSafeInteger(expectedAmount) ||
    expectedAmount <= 0 ||
    expectedCurrency !== "eur" ||
    paymentIntent.currency !== expectedCurrency ||
    request.currency !== expectedCurrency ||
    paymentIntent.amount !== expectedAmount ||
    paymentIntent.amount_received !== expectedAmount ||
    charge.amount_captured !== expectedAmount ||
    !Number.isSafeInteger(request.amount_cents) ||
    request.amount_cents <= 0 ||
    request.amount_cents > expectedAmount
  ) {
    throw new Error("REFUND_PAYMENT_AMOUNT_INVALID");
  }

  /*
   * Controle op het resterende terugbetaalbare bedrag
   * blijft daarnaast verplicht via validateExistingRefunds.
   */
  if (
    charge.amount_refunded + request.amount_cents >
    charge.amount_captured
  ) {
    throw new Error("REFUND_PAYMENT_REMAINING_AMOUNT_INVALID");
  }
}

/*
 * Eerdere refunds controleren voordat een nieuwe
 * refundopdracht naar Stripe wordt verzonden.
 */
async function validateExistingRefunds(
  request: RefundRequest,
  refunds: Stripe.Refund[]
): Promise<number> {
  const currentRequestRefunds = refunds.filter(
    (refund) =>
      refund.metadata?.gowtrain_refund_request_id === request.id
  );

  if (currentRequestRefunds.length > 0) {
    throw new Error(
      "Stripe bevat al een refund voor deze opdracht. Eerst herstellen; geen nieuwe refund aangevraagd."
    );
  }

  if (refunds.length === 0) {
    return 0;
  }

  const { data: knownRequests, error } = await supabaseAdmin
    .from("refund_requests")
    .select(
      `
        id,
        stripe_refund_id,
        stripe_payment_intent_id,
        amount_cents,
        currency,
        source_booking_id,
        source_package_purchase_id
      `
    )
    .eq(
      "stripe_payment_intent_id",
      request.stripe_payment_intent_id
    );

  if (error) {
    throw new Error(
      "Eerdere refundopdrachten konden niet worden gecontroleerd."
    );
  }

  const requestsByRefundId = new Map(
    (knownRequests ?? [])
      .filter((item) => item.stripe_refund_id)
      .map((item) => [item.stripe_refund_id, item])
  );

  let committedAmount = 0;

  for (const refund of refunds) {
    const knownRequest = requestsByRefundId.get(refund.id);

    if (
      !knownRequest ||
      refund.metadata?.gowtrain_refund_request_id !==
        knownRequest.id ||
      getPaymentIntentId(refund) !== request.stripe_payment_intent_id ||
      refund.amount !== knownRequest.amount_cents ||
      refund.currency !== knownRequest.currency ||
      knownRequest.source_booking_id !== request.source_booking_id ||
      knownRequest.source_package_purchase_id !==
        request.source_package_purchase_id
    ) {
      throw new Error(
        "Er bestaat een onbekende of afwijkende eerdere Stripe-refund. Eerst controleren."
      );
    }

    if (
      refund.status === "succeeded" ||
      refund.status === "pending" ||
      refund.status === "requires_action"
    ) {
      committedAmount += refund.amount;
    } else if (
      refund.status !== "failed" &&
      refund.status !== "canceled"
    ) {
      throw new Error(
        "Een eerdere refund heeft een onbekende status."
      );
    }
  }

  return committedAmount;
}

async function processRefund(
  request: RefundRequest
): Promise<NextResponse> {
  let stripeRefundId: string | null = null;

  try {
    if (
      !request.lock_token ||
      request.stripe_livemode !== false ||
      !Number.isSafeInteger(request.amount_cents) ||
      request.amount_cents <= 0 ||
      request.currency !== "eur"
    ) {
      throw new Error("De geclaimde refundopdracht is ongeldig.");
    }

    /*
     * 1. Controleer de oorspronkelijke betaling bij Stripe.
     */
    const paymentIntent = await stripe.paymentIntents.retrieve(
      request.stripe_payment_intent_id,
      {
        expand: ["latest_charge"],
      }
    );

    await validateOriginalPayment(request, paymentIntent);

    /*
     * 2. Controleer eerdere refunds.
     */
    const existingRefunds = await listPaymentRefunds(
      paymentIntent.id
    );

    const committedRefundAmount = await validateExistingRefunds(
      request,
      existingRefunds
    );

    if (
      committedRefundAmount + request.amount_cents >
      paymentIntent.amount_received
    ) {
      throw new Error(
        "De refund overschrijdt het resterende terugbetaalbare bedrag."
      );
    }

    /*
     * Deze voorcontrole is geen vergrendeling bij Stripe.
     * Stripe controleert bij refunds.create zelf opnieuw
     * of het bedrag daadwerkelijk terugbetaald kan worden.
     */

    /*
     * 3. Controleer database-items en leg de exacte aanvraag vast.
     */
    const { data: preparedData, error: prepareError } =
      await supabaseAdmin.rpc(
        "prepare_refund_stripe_request",
        {
          p_refund_request_id: request.id,
          p_lock_token: request.lock_token,
        }
      );

    if (prepareError) {
      throw new Error(
        `Refund voorbereiden mislukt: ${prepareError.message}`
      );
    }

    if (!preparedData) {
      return json(
        {
          success: false,
          requestId: request.id,
          error:
            "De claim is niet meer geldig of de aanvraag was al gestart. Geen nieuwe Stripe-aanroep uitgevoerd.",
        },
        409
      );
    }

    const prepared = preparedData as PreparedRequest;

    if (
      prepared.request_id !== request.id ||
      prepared.idempotency_key !== request.stripe_idempotency_key ||
      prepared.stripe_payload.payment_intent !==
        request.stripe_payment_intent_id ||
      prepared.stripe_payload.amount !== request.amount_cents ||
      prepared.stripe_payload.metadata
        ?.gowtrain_refund_request_id !== request.id
    ) {
      throw new Error(
        "De voorbereide Stripe-aanvraag wijkt af van de refundopdracht."
      );
    }

    if (
      Date.parse(request.locked_until) - Date.now() < 30_000
    ) {
      throw new Error(
        "Onvoldoende claimtijd over om de Stripe-refund veilig te starten."
      );
    }

    /*
     * 4. Vraag het expliciete bedrag terug.
     *
     * Gebruik uitsluitend de opgeslagen payload en sleutel.
     * Een timeout betekent niet automatisch dat niets is gebeurd.
     */
    const refund = await stripe.refunds.create(
      prepared.stripe_payload,
      {
        idempotencyKey: prepared.idempotency_key,
      }
    );

    stripeRefundId = refund.id;

    /*
     * 5. Synchroniseer via dezelfde helper als de webhook.
     *
     * De helper:
     * - haalt de bestaande refund opnieuw op bij Stripe;
     * - controleert de koppeling en het bedrag;
     * - slaat de actuele refundstatus op;
     * - rondt bij succeeded de boekingen administratief af.
     *
     * De helper vraagt GEEN nieuwe refund aan.
     */
    const result = await syncStripeRefund(
      refund.id,
      request.id
    );

    if (!result.handled) {
      throw new Error(
        "De Stripe-refund kon niet aan de nieuwe refundadministratie worden gekoppeld."
      );
    }

    console.log("Refundworker heeft Stripe-resultaat verwerkt:", {
      requestId: result.requestId,
      refundId: result.refundId,
      status: result.status,
      applied: result.applied,
    });

    return json({
      success: true,
      processed: 1,
      requestId: result.requestId,
      refundId: result.refundId,
      refundStatus: result.status,
      applied: result.applied,
      amountCents: request.amount_cents,
      currency: request.currency,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : "Onbekende fout tijdens refundverwerking.";

    const reviewMessage = stripeRefundId
      ? `Stripe-refund ${stripeRefundId} is aangemaakt. Controleer de status en administratieve afronding. ${message}`
      : message;

    console.error("Refundverwerking vereist controle:", {
      requestId: request.id,
      stripeRefundId,
      message,
    });

    /*
     * markForReview wijzigt alleen een opdracht die nog
     * processing is en waarvoor deze worker een geldige claim heeft.
     *
     * Als de webhook of helper al succeeded heeft opgeslagen,
     * wordt die status hiermee niet teruggezet.
     */
    const reviewSaved = await markForReview(
      request,
      reviewMessage
    );

    return json(
      {
        success: false,
        requestId: request.id,
        reviewSaved,
        refundId: stripeRefundId,
        error:
          "De refundverwerking vereist controle. Er wordt niet automatisch een tweede refund aangevraagd.",
      },
      503
    );
  }
}

export async function POST(
  request: NextRequest
): Promise<NextResponse> {
  if (
    request.headers.get("authorization") !==
    `Bearer ${cronSecret}`
  ) {
    return json(
      { error: "Niet geautoriseerd." },
      401
    );
  }

  try {
    /*
     * Tijdelijke veiligheidsgrens tijdens de bouw.
     * Liveverwerking pas inschakelen na alle refundtests.
     */
    if (getStripeLivemode()) {
      return json(
        {
          error:
            "Deze refundworker is voorlopig alleen beschikbaar voor sandboxbetalingen.",
        },
        403
      );
    }

    const { data, error } = await supabaseAdmin.rpc(
      "claim_refund_requests",
      {
        p_stripe_livemode: false,
        p_limit: 1,
        p_lease_seconds: 300,
      }
    );

    if (error) {
      console.error("Refundopdracht claimen mislukt:", {
        code: error.code,
        message: error.message,
      });

      return json(
        {
          error:
            "Refundopdrachten konden niet worden opgehaald.",
        },
        503
      );
    }

    const claimed = (
      Array.isArray(data) ? data : []
    ) as RefundRequest[];

    const refundRequest = claimed[0];

    if (!refundRequest) {
      return json({
        success: true,
        processed: 0,
      });
    }

    return await processRefund(refundRequest);
  } catch (error: unknown) {
    console.error("Refundworker mislukt:", {
      message:
        error instanceof Error
          ? error.message
          : "Onbekende fout.",
    });

    return json(
      {
        error:
          "De refundworker kon niet worden afgerond.",
      },
      503
    );
  }
}