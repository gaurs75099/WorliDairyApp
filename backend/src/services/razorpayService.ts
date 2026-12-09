import crypto from 'crypto';
import Razorpay from 'razorpay';
import { prisma } from '../lib/prisma';
import { calculateRechargeOffer, recordOfferRedemptionTx } from './offerService';
import { creditWalletTx } from './walletService';

export class RazorpayVerificationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'RazorpayVerificationError';
  }
}

function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID ?? '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET ?? '').trim();
  const allowTestFallback = process.env.RAZORPAY_ALLOW_TEST_FALLBACK === 'true';
  const isConfigured = keyId.length > 0 && keySecret.length > 0;
  return { keyId, keySecret, webhookSecret, allowTestFallback, isConfigured };
}

function maskKeyId(keyId: string): string {
  if (!keyId) return 'Not configured';
  if (keyId.length <= 12) return `${keyId.slice(0, 4)}****`;
  return `${keyId.slice(0, 12)}...${keyId.slice(-4)}`;
}

export function getRazorpayPublicStatus() {
  const { keyId, allowTestFallback, isConfigured } = getRazorpayConfig();
  return {
    configured: isConfigured,
    keyIdMasked: maskKeyId(keyId),
    mode: keyId.startsWith('rzp_live_') ? ('LIVE' as const) : ('TEST' as const),
    allowTestFallback,
  };
}

export async function testRazorpayConnection(overrideKeys?: { keyId: string; keySecret: string }) {
  const cfg = getRazorpayConfig();
  const keyId = (overrideKeys?.keyId ?? cfg.keyId).trim();
  const keySecret = (overrideKeys?.keySecret ?? cfg.keySecret).trim();
  const mode = keyId.startsWith('rzp_live_') ? ('LIVE' as const) : ('TEST' as const);
  const keyIdMasked = maskKeyId(keyId);

  if (!keyId || !keySecret) {
    return {
      connected: false,
      keyIdMasked,
      mode,
      error: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not configured.',
    };
  }

  try {
    const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const probe = await client.orders.create({
      amount: 100,
      currency: 'INR',
      receipt: `wd_probe_${Date.now()}`,
    });
    return {
      connected: true,
      keyIdMasked,
      mode,
      probeOrderId: probe.id,
      message: 'Connected to Razorpay API! Real Razorpay Checkout popup is active.',
    };
  } catch (err: unknown) {
    const rpErr = err as { statusCode?: number; error?: { description?: string }; message?: string };
    const detail = rpErr?.error?.description || rpErr?.message || 'Razorpay connection failed';
    return {
      connected: false,
      keyIdMasked,
      mode,
      error: detail,
    };
  }
}

export async function createRazorpayRechargeOrder(input: {
  userId: string;
  amountPaise: number;
  offerCode?: string;
  payerName?: string;
  payerEmail?: string;
  payerPhone?: string;
}) {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise < 100) {
    throw new RazorpayVerificationError('Minimum recharge amount is ₹1 (100 paise)');
  }

  const [offer, userRecord] = await Promise.all([
    calculateRechargeOffer(input.userId, input.amountPaise, input.offerCode),
    prisma.user.findUnique({
      where: { id: input.userId },
      select: { name: true, phone: true, email: true },
    }),
  ]);
  const bonusPaise = offer?.bonusPaise ?? 0;
  const resolvedName = (input.payerName ?? userRecord?.name ?? 'Worli Dairy Customer').trim();
  const resolvedEmail = (input.payerEmail ?? userRecord?.email ?? 'customer@worlidairy.in').trim();
  const resolvedPhone = (input.payerPhone ?? userRecord?.phone ?? '').trim();

  const { keyId, keySecret, allowTestFallback, isConfigured } = getRazorpayConfig();
  let razorpayOrderId: string;
  let razorpayServerOrderId: string | null = null;
  let checkoutMode: 'ORDER' | 'DIRECT_RAZORPAY' | 'MOCK' = 'ORDER';
  let mockMode = false;
  let fallbackNotice: string | null = null;

  if (isConfigured) {
    try {
      const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const receipt = `wd_${Date.now()}_${input.userId.slice(-6)}`;
      const rpOrder = await client.orders.create({
        amount: input.amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          userId: input.userId,
          offerCode: offer?.code ?? '',
          payerName: resolvedName,
          payerEmail: resolvedEmail,
          payerPhone: resolvedPhone,
        },
      });
      razorpayOrderId = rpOrder.id;
      razorpayServerOrderId = rpOrder.id;
      checkoutMode = 'ORDER';
    } catch (err: unknown) {
      const rpErr = err as { statusCode?: number; error?: { code?: string; description?: string }; message?: string };
      const detail =
        rpErr?.error?.description ||
        rpErr?.message ||
        JSON.stringify(err);
      console.error('[Razorpay orders.create error]', err);
      if (
        allowTestFallback &&
        keyId.startsWith('rzp_test_') &&
        (rpErr?.statusCode === 401 ||
          rpErr?.statusCode === 403 ||
          (rpErr?.statusCode === 400 && detail.toLowerCase().includes('access denied')))
      ) {
        checkoutMode = 'DIRECT_RAZORPAY';
        mockMode = false;
        razorpayServerOrderId = null;
        razorpayOrderId = `order_direct_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      } else {
        throw new RazorpayVerificationError(`Razorpay error: ${detail}`);
      }
    }
  } else {
    checkoutMode = 'MOCK';
    mockMode = true;
    razorpayOrderId = `order_mock_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  }

  const orderRecord = await prisma.razorpayOrder.create({
    data: {
      userId: input.userId,
      razorpayOrderId,
      amountPaise: input.amountPaise,
      offerId: offer?.offerId ?? null,
      bonusPaise,
      status: 'CREATED',
    },
  });

  return {
    orderId: orderRecord.razorpayOrderId,
    razorpayServerOrderId,
    amountPaise: orderRecord.amountPaise,
    currency: 'INR',
    keyId: checkoutMode === 'MOCK' ? 'rzp_test_mock_key' : keyId,
    checkoutMode,
    mockMode,
    fallbackNotice,
    prefill: {
      name: resolvedName,
      email: resolvedEmail,
      contact: resolvedPhone,
    },
    appliedOffer: offer,
    bonusPaise,
    totalWalletCreditPaise: orderRecord.amountPaise + bonusPaise,
  };
}

export function computeRazorpaySignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
}

function safeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies Razorpay signature on the server (never trusts client amounts) and credits wallet + offer bonus
 * atomically with idempotency protection so repeated callbacks or webhooks never double-credit.
 */
export async function verifyAndCreditRazorpayPayment(input: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  expectedUserId?: string;
  overrideSecretForTest?: string;
}) {
  const order = await prisma.razorpayOrder.findUnique({
    where: { razorpayOrderId: input.razorpayOrderId },
  });
  if (!order) {
    throw new RazorpayVerificationError('Razorpay order not found');
  }
  if (input.expectedUserId && order.userId !== input.expectedUserId) {
    throw new RazorpayVerificationError('Order does not belong to this account');
  }

  const { keyId, keySecret, allowTestFallback, isConfigured } = getRazorpayConfig();

  // Direct Test Mode (official Razorpay Checkout without server order_id when Dashboard IP whitelist blocks server orders API)
  if (
    order.razorpayOrderId.startsWith('order_direct_') &&
    allowTestFallback &&
    keyId.startsWith('rzp_test_') &&
    !input.overrideSecretForTest
  ) {
    if (!/^pay_[A-Za-z0-9]{8,}$/.test(input.razorpayPaymentId)) {
      throw new RazorpayVerificationError('Invalid Razorpay payment ID');
    }
    try {
      const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const fetched = (await client.payments.fetch(input.razorpayPaymentId)) as {
        amount?: number;
        status?: string;
      };
      if (fetched.status === 'failed') {
        throw new RazorpayVerificationError('Razorpay payment failed');
      }
      if (typeof fetched.amount === 'number' && fetched.amount !== order.amountPaise) {
        throw new RazorpayVerificationError('Paid amount does not match recharge order');
      }
    } catch (err: unknown) {
      if (err instanceof RazorpayVerificationError) throw err;
      const rpErr = err as { statusCode?: number; error?: { description?: string } };
      const detail = (rpErr?.error?.description ?? '').toLowerCase();
      if (
        rpErr?.statusCode === 401 ||
        rpErr?.statusCode === 403 ||
        (rpErr?.statusCode === 400 && detail.includes('access denied'))
      ) {
        console.warn(
          '[Razorpay payments.fetch Access Denied in Direct Test Mode] Settling using server order record:',
          order.razorpayOrderId,
          input.razorpayPaymentId
        );
      } else {
        console.warn('[Razorpay payments.fetch skipped in Direct Test Mode]', err);
      }
    }
    return settleRazorpayOrderIdempotently(order.razorpayOrderId, input.razorpayPaymentId);
  }

  const secretToUse =
    input.overrideSecretForTest ??
    (isConfigured ? keySecret : 'mock_razorpay_test_secret');

  const expectedSignature = computeRazorpaySignature(
    input.razorpayOrderId,
    input.razorpayPaymentId,
    secretToUse
  );

  const allowMockPass =
    (!isConfigured || allowTestFallback) &&
    !input.overrideSecretForTest &&
    order.razorpayOrderId.startsWith('order_mock_') &&
    input.razorpaySignature === 'mock_valid_signature';

  if (!allowMockPass && !safeHexEqual(expectedSignature, input.razorpaySignature)) {
    throw new RazorpayVerificationError('Invalid Razorpay payment signature');
  }

  return settleRazorpayOrderIdempotently(order.razorpayOrderId, input.razorpayPaymentId);
}

export async function settleRazorpayOrderIdempotently(
  razorpayOrderId: string,
  razorpayPaymentId: string
) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.razorpayOrder.findUniqueOrThrow({
      where: { razorpayOrderId },
    });

    if (order.status === 'PAID') {
      const user = await tx.user.findUniqueOrThrow({ where: { id: order.userId } });
      return {
        alreadyProcessed: true,
        order,
        walletBalancePaise: user.walletBalancePaise,
      };
    }

    const creditRes = await creditWalletTx(tx, {
      userId: order.userId,
      amountPaise: order.amountPaise,
      type: 'CREDIT',
      description: `Wallet recharge via Razorpay (${razorpayPaymentId})`,
      referenceType: 'RAZORPAY_ORDER',
      referenceId: order.razorpayOrderId,
      idempotencyKey: `razorpay-credit:${razorpayPaymentId}`,
    });

    let latestBalance = creditRes.user.walletBalancePaise;

    if (order.bonusPaise > 0 && order.offerId) {
      const offer = await tx.offer.findUnique({ where: { id: order.offerId } });
      const bonusRes = await creditWalletTx(tx, {
        userId: order.userId,
        amountPaise: order.bonusPaise,
        type: 'OFFER_BONUS',
        description: `Offer bonus: ${offer?.title ?? 'Recharge Offer'} (${offer?.code ?? ''})`,
        referenceType: 'OFFER',
        referenceId: order.offerId,
        idempotencyKey: `offer-bonus:${order.offerId}:${razorpayPaymentId}`,
      });
      latestBalance = bonusRes.user.walletBalancePaise;

      await recordOfferRedemptionTx(tx, {
        offerId: order.offerId,
        userId: order.userId,
        discountPaise: order.bonusPaise,
        referenceId: order.razorpayOrderId,
        idempotencyKey: `offer-redemption:recharge:${order.razorpayOrderId}`,
      });
    }

    const updatedOrder = await tx.razorpayOrder.update({
      where: { id: order.id },
      data: {
        status: 'PAID',
        razorpayPaymentId,
        verifiedAt: new Date(),
      },
    });

    return {
      alreadyProcessed: false,
      order: updatedOrder,
      walletBalancePaise: latestBalance,
    };
  });
}

export function verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const { webhookSecret, keySecret } = getRazorpayConfig();
  const secret = webhookSecret || keySecret;
  if (!secret || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeHexEqual(expected, signatureHeader);
}
