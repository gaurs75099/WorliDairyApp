import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/prisma';
import {
  calculateMilkSubscriptionOffer,
  calculateRechargeOffer,
  recordOfferRedemptionTx,
} from '../src/services/offerService';
import { processDeliveryStreakAndMilestonesTx } from '../src/services/gamificationService';
import { resetTestDb } from './testHelpers';

describe('Offers & Gamification Rules', () => {
  let userId = '';
  let milkId = '';

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetTestDb();
    const user = await prisma.user.create({
      data: {
        phone: '9000000002',
        name: 'Offer Test Consumer',
        role: 'CONSUMER',
        walletBalancePaise: 50000,
        currentStreak: 6,
        longestStreak: 6,
        lastStreakDate: '2026-12-07',
      },
    });
    userId = user.id;

    const milk = await prisma.product.create({
      data: { name: 'Cow Milk', unit: '500ml', pricePaise: 6000, category: 'MILK' },
    });
    milkId = milk.id;

    await prisma.product.create({
      data: { name: 'Farm Fresh Curd', unit: '400g', pricePaise: 5500, category: 'CURD' },
    });
  });

  it('applies ₹1 milk offer for new subscribers and enforces usage limit', async () => {
    const offer = await prisma.offer.create({
      data: {
        code: 'MILK1',
        title: 'First 7 Days Milk at ₹1',
        description: 'New subscriber milk offer',
        type: 'NEW_SUBSCRIBER_MILK_1_RUPEE',
        valuePaise: 100, // ₹1
        minAmountPaise: 0,
        durationDays: 2,
        eligibility: 'NEW_SUBSCRIBER',
        startDate: '2026-01-01',
        endDate: '2027-12-31',
        usageLimitPerCustomer: 2,
        isActive: true,
      },
    });

    const eval1 = await calculateMilkSubscriptionOffer(
      userId,
      [{ productId: milkId, category: 'MILK', unitPricePaise: 6000, quantity: 1, sourceType: 'SUBSCRIPTION' }],
      '2026-12-08'
    );
    expect(eval1?.discountPaise).toBe(5900); // ₹60 - ₹1 = ₹59 discount

    // Record 2 redemptions (hitting usageLimitPerCustomer = 2)
    await prisma.$transaction(async (tx) => {
      await recordOfferRedemptionTx(tx, {
        offerId: offer.id,
        userId,
        discountPaise: 5900,
        referenceId: 'del-1',
        idempotencyKey: 'red-1',
      });
      await recordOfferRedemptionTx(tx, {
        offerId: offer.id,
        userId,
        discountPaise: 5900,
        referenceId: 'del-2',
        idempotencyKey: 'red-2',
      });
    });

    // 3rd attempt returns null (cannot exceed usage limit)
    const eval3 = await calculateMilkSubscriptionOffer(
      userId,
      [{ productId: milkId, category: 'MILK', unitPricePaise: 6000, quantity: 1, sourceType: 'SUBSCRIPTION' }],
      '2026-12-10'
    );
    expect(eval3).toBeNull();
  });

  it('calculates recharge bonus on server and enforces usage limit', async () => {
    const offer = await prisma.offer.create({
      data: {
        code: 'BONUS100',
        title: '₹100 Bonus',
        description: 'On ₹2000 recharge',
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

    // Below minimum recharge
    expect(await calculateRechargeOffer(userId, 100000, 'BONUS100')).toBeNull();

    // Eligible
    const eligible = await calculateRechargeOffer(userId, 200000, 'BONUS100');
    expect(eligible?.bonusPaise).toBe(10000);

    // Exhaust usage limit
    await prisma.$transaction((tx) =>
      recordOfferRedemptionTx(tx, {
        offerId: offer.id,
        userId,
        discountPaise: 10000,
        referenceId: 'ord-1',
        idempotencyKey: 'ord-1-red',
      })
    );

    expect(await calculateRechargeOffer(userId, 200000, 'BONUS100')).toBeNull();
  });

  it('awards 7-day milestone reward exactly once and never twice even on replay', async () => {
    // Current streak is 6 -> day 2026-12-08 reaches 7 days and awards ₹25 wallet credit
    const res1 = await prisma.$transaction((tx) =>
      processDeliveryStreakAndMilestonesTx(tx, userId, '2026-12-08')
    );
    expect(res1.currentStreak).toBe(7);
    expect(res1.newlyAwardedMilestones).toHaveLength(1);
    expect(res1.newlyAwardedMilestones[0].milestoneDays).toBe(7);

    const userAfter7 = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(userAfter7.walletBalancePaise).toBe(52500); // 50000 + 2500

    // Replaying same date or hitting day 8 must NOT award 7-day milestone again
    const res2 = await prisma.$transaction((tx) =>
      processDeliveryStreakAndMilestonesTx(tx, userId, '2026-12-09')
    );
    expect(res2.currentStreak).toBe(8);
    expect(res2.newlyAwardedMilestones).toHaveLength(0);

    const awards = await prisma.milestoneAward.findMany({ where: { userId } });
    expect(awards).toHaveLength(1);
  });
});
