import { prisma } from '../lib/prisma';
import { daysBetweenIST, getWeekdayIST } from '../utils/istTime';
import { calculateMilkSubscriptionOffer } from './offerService';

export interface SubscriptionLike {
  status: string;
  startDate: string;
  frequency: string;
  weekdays: string | null;
  pauseStartDate: string | null;
  pauseEndDate: string | null;
}

export function doesSubscriptionApplyOnDate(sub: SubscriptionLike, dateStr: string): boolean {
  if (sub.status !== 'ACTIVE') return false;
  if (dateStr < sub.startDate) return false;

  // Vacation pause range (inclusive)
  if (sub.pauseStartDate && sub.pauseEndDate) {
    if (dateStr >= sub.pauseStartDate && dateStr <= sub.pauseEndDate) {
      return false;
    }
  } else if (sub.pauseStartDate && !sub.pauseEndDate) {
    if (dateStr >= sub.pauseStartDate) return false;
  }

  if (sub.frequency === 'DAILY') {
    return true;
  }

  if (sub.frequency === 'ALTERNATE_DAYS') {
    const diff = daysBetweenIST(sub.startDate, dateStr);
    return diff >= 0 && diff % 2 === 0;
  }

  if (sub.frequency === 'WEEKDAYS') {
    if (!sub.weekdays) return false;
    try {
      const days: number[] = JSON.parse(sub.weekdays);
      const weekday = getWeekdayIST(dateStr);
      return Array.isArray(days) && days.includes(weekday);
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Single Source of Truth sync:
 * Recomputes a customer's Delivery & DeliveryItems for dateStr from active subscriptions,
 * SubscriptionOverrides, and OneTimeAddons.
 * - If 0 items remain (e.g. skipped tomorrow or paused), marks Delivery status = "SKIPPED"
 *   and deletes its DeliveryItems so it drops off the rider's route & admin's demand sheet.
 * - Never overwrites finalized DELIVERED or NOT_DELIVERED deliveries.
 */
export async function syncCustomerDeliveryForDate(
  customerId: string,
  dateStr: string,
  now: Date = new Date()
) {
  const existing = await prisma.delivery.findUnique({
    where: { deliveryDate_customerId: { deliveryDate: dateStr, customerId } },
  });

  if (existing && (existing.status === 'DELIVERED' || existing.status === 'NOT_DELIVERED')) {
    return existing;
  }

  const [customer, subscriptions, addons] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: customerId } }),
    prisma.subscription.findMany({
      where: { userId: customerId, status: 'ACTIVE' },
      include: {
        product: true,
        overrides: { where: { deliveryDate: dateStr } },
      },
    }),
    prisma.oneTimeAddon.findMany({
      where: { userId: customerId, deliveryDate: dateStr, status: 'ACTIVE' },
      include: { product: true },
    }),
  ]);

  const itemsToCreate: Array<{
    productId: string;
    productName: string;
    productUnit: string;
    category: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
    sourceType: 'SUBSCRIPTION' | 'ADDON' | 'REWARD';
    subscriptionId: string | null;
  }> = [];

  for (const sub of subscriptions) {
    if (!sub.product.isActive) continue;
    if (!doesSubscriptionApplyOnDate(sub, dateStr)) continue;

    const override = sub.overrides[0];
    if (override?.action === 'SKIP') continue;

    const qty =
      override?.action === 'QUANTITY_CHANGE' && override.quantity !== null
        ? override.quantity
        : sub.quantity;

    if (qty <= 0) continue;

    itemsToCreate.push({
      productId: sub.productId,
      productName: sub.product.name,
      productUnit: sub.product.unit,
      category: sub.product.category,
      quantity: qty,
      unitPricePaise: sub.product.pricePaise,
      lineTotalPaise: sub.product.pricePaise * qty,
      sourceType: 'SUBSCRIPTION',
      subscriptionId: sub.id,
    });
  }

  for (const addon of addons) {
    if (!addon.product.isActive || addon.quantity <= 0) continue;
    const unitPrice = addon.isFreeReward ? 0 : addon.product.pricePaise;
    itemsToCreate.push({
      productId: addon.productId,
      productName: addon.product.name,
      productUnit: addon.product.unit,
      category: addon.product.category,
      quantity: addon.quantity,
      unitPricePaise: unitPrice,
      lineTotalPaise: unitPrice * addon.quantity,
      sourceType: addon.isFreeReward ? 'REWARD' : 'ADDON',
      subscriptionId: null,
    });
  }

  if (itemsToCreate.length === 0) {
    if (!existing) {
      // Check if customer had a subscription that was skipped/paused for this date so calendar reflects SKIPPED
      const hasAnyActiveSub = subscriptions.length > 0;
      if (!hasAnyActiveSub) return null;
      return prisma.delivery.create({
        data: {
          deliveryDate: dateStr,
          customerId,
          riderId: customer.assignedRiderId,
          routeOrder: customer.routeOrder,
          status: 'SKIPPED',
          totalAmountPaise: 0,
          discountPaise: 0,
          appliedOfferId: null,
        },
        include: { items: true },
      });
    }

    return prisma.$transaction(async (tx) => {
      await tx.deliveryItem.deleteMany({ where: { deliveryId: existing.id } });
      return tx.delivery.update({
        where: { id: existing.id },
        data: {
          status: 'SKIPPED',
          totalAmountPaise: 0,
          discountPaise: 0,
          appliedOfferId: null,
          riderId: customer.assignedRiderId,
          routeOrder: customer.routeOrder,
        },
        include: { items: true },
      });
    });
  }

  const grossTotal = itemsToCreate.reduce((sum, item) => sum + item.lineTotalPaise, 0);
  const milkOffer = await calculateMilkSubscriptionOffer(
    customerId,
    itemsToCreate.map((item) => ({
      productId: item.productId,
      category: item.category,
      unitPricePaise: item.unitPricePaise,
      quantity: item.quantity,
      sourceType: item.sourceType,
    })),
    dateStr,
    now
  );

  const discountPaise = milkOffer ? Math.min(grossTotal, milkOffer.discountPaise) : 0;
  const netTotal = Math.max(0, grossTotal - discountPaise);

  return prisma.$transaction(async (tx) => {
    const delivery = await tx.delivery.upsert({
      where: { deliveryDate_customerId: { deliveryDate: dateStr, customerId } },
      create: {
        deliveryDate: dateStr,
        customerId,
        riderId: customer.assignedRiderId,
        routeOrder: customer.routeOrder,
        status: 'PENDING',
        totalAmountPaise: netTotal,
        discountPaise,
        appliedOfferId: milkOffer?.offerId ?? null,
      },
      update: {
        riderId: customer.assignedRiderId,
        routeOrder: customer.routeOrder,
        status: 'PENDING',
        totalAmountPaise: netTotal,
        discountPaise,
        appliedOfferId: milkOffer?.offerId ?? null,
      },
    });

    await tx.deliveryItem.deleteMany({ where: { deliveryId: delivery.id } });
    await tx.deliveryItem.createMany({
      data: itemsToCreate.map((item) => ({
        deliveryId: delivery.id,
        productId: item.productId,
        productName: item.productName,
        productUnit: item.productUnit,
        quantity: item.quantity,
        unitPricePaise: item.unitPricePaise,
        lineTotalPaise: item.lineTotalPaise,
        sourceType: item.sourceType,
        subscriptionId: item.subscriptionId,
      })),
    });

    return tx.delivery.findUniqueOrThrow({
      where: { id: delivery.id },
      include: { items: true },
    });
  });
}

/**
 * Materializes PENDING/SKIPPED deliveries for all customers who have active subscriptions or addons on dateStr.
 */
export async function ensureDeliveriesGeneratedForDate(
  dateStr: string,
  now: Date = new Date(),
  options?: { riderId?: string; onlyMissing?: boolean }
) {
  const [subUsers, addonUsers] = await Promise.all([
    prisma.subscription.findMany({
      where: { status: 'ACTIVE' },
      select: { userId: true },
      distinct: ['userId'],
    }),
    prisma.oneTimeAddon.findMany({
      where: { deliveryDate: dateStr, status: 'ACTIVE' },
      select: { userId: true },
      distinct: ['userId'],
    }),
  ]);

  let customerIds = Array.from(
    new Set([...subUsers.map((u) => u.userId), ...addonUsers.map((u) => u.userId)])
  );

  if (customerIds.length === 0) {
    return [];
  }

  if (options?.riderId) {
    const riderCustomers = await prisma.user.findMany({
      where: { id: { in: customerIds }, assignedRiderId: options.riderId },
      select: { id: true },
    });
    customerIds = riderCustomers.map((u) => u.id);
    if (customerIds.length === 0) {
      return [];
    }
  }

  const existingDeliveries = await prisma.delivery.findMany({
    where: { deliveryDate: dateStr, customerId: { in: customerIds } },
  });
  const existingByCustomerId = new Map(existingDeliveries.map((d) => [d.customerId, d]));

  const results = [];
  for (const customerId of customerIds) {
    const existing = existingByCustomerId.get(customerId);
    if (existing && (existing.status === 'DELIVERED' || existing.status === 'NOT_DELIVERED')) {
      results.push(existing);
      continue;
    }
    if (options?.onlyMissing && existing) {
      results.push(existing);
      continue;
    }
    const synced = await syncCustomerDeliveryForDate(customerId, dateStr, now);
    if (synced) results.push(synced);
  }
  return results;
}
