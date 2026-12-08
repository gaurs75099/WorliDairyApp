import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getISTDateString } from '../utils/istTime';

export interface EvaluatedRechargeOffer {
  offerId: string;
  code: string;
  title: string;
  type: string;
  bonusPaise: number;
  description: string;
}

export interface MilkOfferCalculationInput {
  productId: string;
  category: string;
  unitPricePaise: number;
  quantity: number;
  sourceType: string;
}

export interface EvaluatedMilkOffer {
  offerId: string;
  code: string;
  title: string;
  discountPaise: number;
}

function isOfferWithinDates(offer: { isActive: boolean; startDate: string; endDate: string }, todayIST: string) {
  return offer.isActive && todayIST >= offer.startDate && todayIST <= offer.endDate;
}

export async function isNewSubscriber(userId: string): Promise<boolean> {
  const paidDeliveredCount = await prisma.delivery.count({
    where: {
      customerId: userId,
      status: 'DELIVERED',
      charged: true,
    },
  });
  return paidDeliveredCount === 0;
}

/**
 * Computes eligible recharge bonus offer on the server.
 * Never trusts discount/bonus values sent by client apps.
 */
export async function calculateRechargeOffer(
  userId: string,
  amountPaise: number,
  offerCode?: string,
  now: Date = new Date()
): Promise<EvaluatedRechargeOffer | null> {
  const todayIST = getISTDateString(now);

  const candidateOffers = await prisma.offer.findMany({
    where: {
      isActive: true,
      type: { in: ['RECHARGE_BONUS', 'PREPAID_FREE_DAYS'] },
      ...(offerCode ? { code: offerCode.trim().toUpperCase() } : {}),
    },
    orderBy: { valuePaise: 'desc' },
  });

  const userIsNew = await isNewSubscriber(userId);

  for (const offer of candidateOffers) {
    if (!isOfferWithinDates(offer, todayIST)) continue;
    if (amountPaise < offer.minAmountPaise) continue;
    if (offer.eligibility === 'NEW_SUBSCRIBER' && !userIsNew) continue;

    const usedCount = await prisma.offerRedemption.count({
      where: { offerId: offer.id, userId },
    });
    if (usedCount >= offer.usageLimitPerCustomer) continue;

    return {
      offerId: offer.id,
      code: offer.code,
      title: offer.title,
      type: offer.type,
      bonusPaise: offer.valuePaise,
      description: offer.description,
    };
  }

  return null;
}

/**
 * Computes first-N-days ₹1 milk discount for eligible new subscribers.
 * Caps total redemptions across days using offer.usageLimitPerCustomer (default 7 for daily offer).
 */
export async function calculateMilkSubscriptionOffer(
  userId: string,
  items: MilkOfferCalculationInput[],
  deliveryDateIST: string,
  now: Date = new Date()
): Promise<EvaluatedMilkOffer | null> {
  const todayIST = getISTDateString(now);
  const checkDate = deliveryDateIST >= todayIST ? deliveryDateIST : todayIST;

  const milkOffers = await prisma.offer.findMany({
    where: {
      isActive: true,
      type: 'NEW_SUBSCRIBER_MILK_1_RUPEE',
    },
    orderBy: { createdAt: 'asc' },
  });

  const milkSubItems = items.filter(
    (item) => item.sourceType === 'SUBSCRIPTION' && item.category === 'MILK' && item.quantity > 0
  );
  if (milkSubItems.length === 0) return null;

  for (const offer of milkOffers) {
    if (!isOfferWithinDates(offer, checkDate)) continue;

    const usedCount = await prisma.offerRedemption.count({
      where: { offerId: offer.id, userId },
    });
    const maxRedemptions = Math.min(offer.usageLimitPerCustomer, offer.durationDays);
    if (usedCount >= maxRedemptions) continue;

    // Check if user already had deliveries before this offer or beyond durationDays
    const priorNonOfferDeliveries = await prisma.delivery.count({
      where: {
        customerId: userId,
        status: 'DELIVERED',
        charged: true,
        appliedOfferId: null,
      },
    });
    if (offer.eligibility === 'NEW_SUBSCRIBER' && priorNonOfferDeliveries > 0) continue;

    // Apply ₹1 (valuePaise, e.g. 100 paise) to 1 unit of milk per day
    const targetItem = milkSubItems[0];
    const promoPrice = Math.max(0, offer.valuePaise);
    if (targetItem.unitPricePaise <= promoPrice) continue;

    const discountPaise = targetItem.unitPricePaise - promoPrice;
    return {
      offerId: offer.id,
      code: offer.code,
      title: offer.title,
      discountPaise,
    };
  }

  return null;
}

export async function recordOfferRedemptionTx(
  tx: Prisma.TransactionClient,
  input: {
    offerId: string;
    userId: string;
    discountPaise: number;
    referenceId: string;
    idempotencyKey: string;
  }
) {
  const existing = await tx.offerRedemption.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return existing;

  const offer = await tx.offer.findUniqueOrThrow({ where: { id: input.offerId } });
  const usedCount = await tx.offerRedemption.count({
    where: { offerId: input.offerId, userId: input.userId },
  });
  if (usedCount >= offer.usageLimitPerCustomer) {
    throw new Error(`Offer ${offer.code} usage limit exceeded for customer`);
  }

  return tx.offerRedemption.create({
    data: {
      offerId: input.offerId,
      userId: input.userId,
      discountPaise: input.discountPaise,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
    },
  });
}

export async function getApplicableOffersForConsumer(userId: string, now: Date = new Date()) {
  const todayIST = getISTDateString(now);
  const offers = await prisma.offer.findMany({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
  });

  const userIsNew = await isNewSubscriber(userId);
  const redemptions = await prisma.offerRedemption.groupBy({
    by: ['offerId'],
    where: { userId },
    _count: { _all: true },
  });
  const countMap = new Map(redemptions.map((r) => [r.offerId, r._count._all]));

  return offers
    .filter((o) => isOfferWithinDates(o, todayIST))
    .map((o) => {
      const usedCount = countMap.get(o.id) ?? 0;
      const eligibleByNew = o.eligibility !== 'NEW_SUBSCRIBER' || userIsNew;
      const eligibleByLimit = usedCount < o.usageLimitPerCustomer;
      return {
        ...o,
        usedCount,
        remainingUses: Math.max(0, o.usageLimitPerCustomer - usedCount),
        isEligible: eligibleByNew && eligibleByLimit,
      };
    });
}
