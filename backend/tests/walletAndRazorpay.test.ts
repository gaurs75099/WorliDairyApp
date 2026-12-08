import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/prisma';
import {
  creditWallet,
  debitWallet,
  getWalletSummary,
  InsufficientBalanceError,
} from '../src/services/walletService';
import {
  computeRazorpaySignature,
  createRazorpayRechargeOrder,
  RazorpayVerificationError,
  verifyAndCreditRazorpayPayment,
} from '../src/services/razorpayService';
import { resetTestDb } from './testHelpers';

describe('Wallet Idempotency & Razorpay Verification', () => {
  let customerId = '';

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetTestDb();
    const user = await prisma.user.create({
      data: {
        phone: '9000000001',
        name: 'Wallet Test Customer',
        role: 'CONSUMER',
        walletBalancePaise: 10000, // ₹100
      },
    });
    customerId = user.id;
  });

  it('prevents double-credit and double-debit when the same idempotencyKey is replayed', async () => {
    const credit1 = await creditWallet({
      userId: customerId,
      amountPaise: 5000,
      type: 'CREDIT',
      description: 'Test credit',
      idempotencyKey: 'credit-key-1',
    });
    expect(credit1.alreadyProcessed).toBe(false);
    expect(credit1.user.walletBalancePaise).toBe(15000);

    const credit2 = await creditWallet({
      userId: customerId,
      amountPaise: 5000,
      type: 'CREDIT',
      description: 'Test credit',
      idempotencyKey: 'credit-key-1',
    });
    expect(credit2.alreadyProcessed).toBe(true);
    expect(credit2.user.walletBalancePaise).toBe(15000);

    const debit1 = await debitWallet({
      userId: customerId,
      amountPaise: 6000,
      type: 'DEBIT',
      description: 'Test delivery debit',
      idempotencyKey: 'debit-key-1',
    });
    expect(debit1.alreadyProcessed).toBe(false);
    expect(debit1.user.walletBalancePaise).toBe(9000);

    const debit2 = await debitWallet({
      userId: customerId,
      amountPaise: 6000,
      type: 'DEBIT',
      description: 'Test delivery debit',
      idempotencyKey: 'debit-key-1',
    });
    expect(debit2.alreadyProcessed).toBe(true);
    expect(debit2.user.walletBalancePaise).toBe(9000);
  });

  it('rejects debit when balance is insufficient and triggers low-balance warning under 2 days', async () => {
    await expect(
      debitWallet({
        userId: customerId,
        amountPaise: 25000,
        type: 'DEBIT',
        description: 'Too expensive',
        idempotencyKey: 'debit-fail-1',
      })
    ).rejects.toThrowError(InsufficientBalanceError);

    const milk = await prisma.product.create({
      data: { name: 'Cow Milk', unit: '500ml', pricePaise: 6000, category: 'MILK' },
    });
    await prisma.subscription.create({
      data: {
        userId: customerId,
        productId: milk.id,
        quantity: 1,
        frequency: 'DAILY',
        startDate: '2026-12-01',
        status: 'ACTIVE',
      },
    });

    // Balance is ₹100, daily spend is ₹60, 2-day threshold requires ₹120
    const summary = await getWalletSummary(customerId);
    expect(summary.lowBalanceWarning).toBe(true);
    expect(summary.daysRemaining).toBe(1);
  });

  it('verifies Razorpay HMAC signature on server and ignores duplicate payment verify callbacks', async () => {
    await prisma.offer.create({
      data: {
        code: 'BONUS100',
        title: '₹100 Bonus on ₹2000',
        description: 'Bonus',
        type: 'RECHARGE_BONUS',
        valuePaise: 10000,
        minAmountPaise: 200000,
        durationDays: 30,
        eligibility: 'ALL',
        startDate: '2026-01-01',
        endDate: '2027-12-31',
        usageLimitPerCustomer: 1,
        isActive: true,
      },
    });

    const order = await createRazorpayRechargeOrder({
      userId: customerId,
      amountPaise: 200000, // ₹2,000
      offerCode: 'BONUS100',
    });
    expect(order.bonusPaise).toBe(10000);

    const testSecret = 'rzp_test_secret_123';
    const paymentId = 'pay_test_999';
    const validSig = computeRazorpaySignature(order.orderId, paymentId, testSecret);

    // Invalid signature must fail
    await expect(
      verifyAndCreditRazorpayPayment({
        razorpayOrderId: order.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: 'tampered_signature',
        overrideSecretForTest: testSecret,
      })
    ).rejects.toThrowError(RazorpayVerificationError);

    // Valid signature credits ₹2,000 + ₹100 bonus = ₹2,100 (+ initial ₹100 = ₹2,200)
    const verified1 = await verifyAndCreditRazorpayPayment({
      razorpayOrderId: order.orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: validSig,
      overrideSecretForTest: testSecret,
    });
    expect(verified1.alreadyProcessed).toBe(false);
    expect(verified1.walletBalancePaise).toBe(220000);

    // Replay of the exact same callback must NOT credit twice
    const verified2 = await verifyAndCreditRazorpayPayment({
      razorpayOrderId: order.orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: validSig,
      overrideSecretForTest: testSecret,
    });
    expect(verified2.alreadyProcessed).toBe(true);
    expect(verified2.walletBalancePaise).toBe(220000);
  });
});
