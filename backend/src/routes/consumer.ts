import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { getAppSettings } from '../services/settingsService';
import {
  addDaysIST,
  assertDateEditable,
  CutoffError,
  getISTDateString,
  getOrderCutoffStatus,
} from '../utils/istTime';
import {
  doesSubscriptionApplyOnDate,
  syncCustomerDeliveryForDate,
} from '../services/scheduleService';
import { getWalletSummary } from '../services/walletService';
import { getGamificationSummary } from '../services/gamificationService';
import { getApplicableOffersForConsumer } from '../services/offerService';
import {
  createRazorpayRechargeOrder,
  RazorpayVerificationError,
  settleRazorpayOrderIdempotently,
  verifyAndCreditRazorpayPayment,
  verifyWebhookSignature,
} from '../services/razorpayService';

export const consumerRouter = Router();

function validateProductStock(
  product: { name: string; stockQty: number; maxOrderQty: number },
  requestedQty: number
): string | null {
  if (product.stockQty <= 0) {
    return `${product.name} is currently out of stock and cannot be booked.`;
  }
  const maxAllowed = Math.min(product.stockQty, product.maxOrderQty);
  if (requestedQty > maxAllowed) {
    if (product.stockQty <= product.maxOrderQty) {
      return `Only ${product.stockQty} unit(s) of ${product.name} left in stock. Please reduce quantity to ${product.stockQty} or less.`;
    }
    return `Maximum ${product.maxOrderQty} unit(s) of ${product.name} allowed per order.`;
  }
  return null;
}

// Public product catalogue (active products)
consumerRouter.get('/products', async (_req, res) => {
  const products = await prisma.product.findMany({
    where: { isActive: true },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  });
  res.json({ products });
});

// Applicable offers for logged-in consumer
consumerRouter.get('/offers/applicable', authenticate, async (req, res) => {
  const offers = await getApplicableOffersForConsumer(req.authUser!.id);
  res.json({ offers });
});

// Consumer Home Dashboard
consumerRouter.get('/consumer/home', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const userId = req.authUser!.id;
  const settings = await getAppSettings();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);
  const tomorrowIST = cutoffStatus.tomorrowIST;

  // Ensure tomorrow's delivery projection is initialized, without overwriting locked post-cutoff state
  const existingTomorrow = await prisma.delivery.findUnique({
    where: { deliveryDate_customerId: { deliveryDate: tomorrowIST, customerId: userId } },
    select: { id: true },
  });
  if (!cutoffStatus.isAfterCutoff || !existingTomorrow) {
    await syncCustomerDeliveryForDate(userId, tomorrowIST);
  }

  const [
    user,
    wallet,
    gamification,
    subscriptions,
    addons,
    todayDelivery,
    tomorrowDelivery,
    applicableOffers,
  ] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        phone: true,
        address: true,
        deliveryInstructions: true,
        emptyBottlesDue: true,
      },
    }),
    getWalletSummary(userId),
    getGamificationSummary(userId),
    prisma.subscription.findMany({
      where: { userId, status: { not: 'CANCELLED' } },
      include: {
        product: true,
        overrides: { where: { deliveryDate: cutoffStatus.earliestEditableDate } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.oneTimeAddon.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        deliveryDate: { gte: cutoffStatus.todayIST },
      },
      include: { product: true },
      orderBy: [{ deliveryDate: 'asc' }, { createdAt: 'desc' }],
    }),
    prisma.delivery.findUnique({
      where: { deliveryDate_customerId: { deliveryDate: cutoffStatus.todayIST, customerId: userId } },
      include: { items: true },
    }),
    prisma.delivery.findUnique({
      where: { deliveryDate_customerId: { deliveryDate: tomorrowIST, customerId: userId } },
      include: { items: true },
    }),
    getApplicableOffersForConsumer(userId),
  ]);

  res.json({
    user,
    cutoffStatus,
    settings,
    wallet: {
      balancePaise: wallet.balancePaise,
      dailySpendPaise: wallet.dailySpendPaise,
      daysRemaining: wallet.daysRemaining,
      lowBalanceWarning: wallet.lowBalanceWarning,
      warningMessage: wallet.warningMessage,
    },
    gamification,
    subscriptions,
    addons,
    todayDelivery,
    tomorrowDelivery,
    applicableOffers,
  });
});

// List subscriptions
consumerRouter.get('/consumer/subscriptions', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const subscriptions = await prisma.subscription.findMany({
    where: { userId: req.authUser!.id, status: { not: 'CANCELLED' } },
    include: { product: true, overrides: true },
    orderBy: { createdAt: 'desc' },
  });
  const settings = await getAppSettings();
  res.json({
    subscriptions,
    cutoffStatus: getOrderCutoffStatus(settings.orderCutoffTime),
  });
});

// Create a subscription
consumerRouter.post('/consumer/subscriptions', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const parsed = z
    .object({
      productId: z.string().min(1),
      quantity: z.number().int().min(1).max(100),
      frequency: z.enum(['DAILY', 'ALTERNATE_DAYS', 'WEEKDAYS']),
      weekdays: z.array(z.number().int().min(0).max(6)).optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({
      error: firstIssue
        ? `Invalid ${firstIssue.path.join('.') || 'input'}: ${firstIssue.message}`
        : 'Invalid subscription payload',
      details: parsed.error.flatten(),
    });
    return;
  }

  if (parsed.data.frequency === 'WEEKDAYS' && (!parsed.data.weekdays || parsed.data.weekdays.length === 0)) {
    res.status(400).json({ error: 'Please select at least one weekday for WEEKDAYS frequency' });
    return;
  }

  const product = await prisma.product.findUnique({ where: { id: parsed.data.productId } });
  if (!product || !product.isActive) {
    res.status(404).json({ error: 'Product not found or inactive' });
    return;
  }

  const stockError = validateProductStock(product, parsed.data.quantity);
  if (stockError) {
    res.status(400).json({ error: stockError, stockQty: product.stockQty, maxOrderQty: product.maxOrderQty });
    return;
  }

  const existingSub = await prisma.subscription.findFirst({
    where: {
      userId: req.authUser!.id,
      productId: parsed.data.productId,
      status: { not: 'CANCELLED' },
    },
  });
  if (existingSub) {
    res.status(409).json({
      error: `You already have an active subscription for ${product.name} (${existingSub.quantity}× ${existingSub.frequency.toLowerCase().replace('_', ' ')}). Update quantity or manage it from Schedule instead.`,
      existingSubscriptionId: existingSub.id,
    });
    return;
  }

  const settings = await getAppSettings();
  try {
    assertDateEditable(parsed.data.startDate, settings.orderCutoffTime);
  } catch (err) {
    if (err instanceof CutoffError) {
      res.status(400).json({
        error: err.message,
        earliestEditableDate: err.earliestEditableDate,
      });
      return;
    }
    throw err;
  }

  const sub = await prisma.subscription.create({
    data: {
      userId: req.authUser!.id,
      productId: parsed.data.productId,
      quantity: parsed.data.quantity,
      frequency: parsed.data.frequency,
      weekdays: parsed.data.frequency === 'WEEKDAYS' ? JSON.stringify(parsed.data.weekdays) : null,
      startDate: parsed.data.startDate,
      status: 'ACTIVE',
    },
    include: { product: true },
  });

  // Sync tomorrow and day-after-tomorrow immediately
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);
  await syncCustomerDeliveryForDate(req.authUser!.id, cutoffStatus.tomorrowIST);
  await syncCustomerDeliveryForDate(req.authUser!.id, cutoffStatus.dayAfterTomorrowIST);

  res.status(201).json({
    subscription: sub,
    cutoffStatus,
    message: `Subscribed to ${sub.quantity}× ${sub.product.name} (${sub.frequency.toLowerCase().replace('_', ' ')}) starting ${sub.startDate}.`,
  });
});

// Update subscription: pause vacation range, resume, or change quantity
consumerRouter.patch('/consumer/subscriptions/:id', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const parsed = z
    .object({
      quantity: z.number().int().min(1).max(100).optional(),
      frequency: z.enum(['DAILY', 'ALTERNATE_DAYS', 'WEEKDAYS']).optional(),
      weekdays: z.array(z.number().int().min(0).max(6)).optional(),
      pauseStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      pauseEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      status: z.enum(['ACTIVE', 'PAUSED', 'CANCELLED']).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid update payload', details: parsed.error.flatten() });
    return;
  }

  const existing = await prisma.subscription.findUnique({
    where: { id: String(req.params.id) },
    include: { product: true },
  });
  if (!existing || existing.userId !== req.authUser!.id) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  if (existing.status === 'CANCELLED') {
    res.status(400).json({
      error: 'Cannot modify a cancelled subscription. Please subscribe again from the Catalogue.',
    });
    return;
  }

  const nextFreq = parsed.data.frequency ?? existing.frequency;
  if (nextFreq === 'WEEKDAYS' && parsed.data.weekdays !== undefined && parsed.data.weekdays.length === 0) {
    res.status(400).json({ error: 'Please select at least one weekday for WEEKDAYS frequency' });
    return;
  }
  if (parsed.data.frequency === 'WEEKDAYS' && (!parsed.data.weekdays || parsed.data.weekdays.length === 0)) {
    const existingDays: number[] = existing.weekdays ? JSON.parse(existing.weekdays) : [];
    if (existingDays.length === 0) {
      res.status(400).json({ error: 'Please select at least one weekday for WEEKDAYS frequency' });
      return;
    }
  }

  if (parsed.data.quantity !== undefined || (parsed.data.status === 'ACTIVE' && existing.status !== 'ACTIVE')) {
    const qtyToValidate = parsed.data.quantity ?? existing.quantity;
    const stockError = validateProductStock(existing.product, qtyToValidate);
    if (stockError) {
      res.status(400).json({
        error: stockError,
        stockQty: existing.product.stockQty,
        maxOrderQty: existing.product.maxOrderQty,
      });
      return;
    }
  }

  const settings = await getAppSettings();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);

  // If setting a pause range, validate start <= end and clamp/check cutoff
  if (parsed.data.pauseStartDate && parsed.data.pauseEndDate) {
    if (parsed.data.pauseStartDate > parsed.data.pauseEndDate) {
      res.status(400).json({ error: 'Vacation pause start date must be before or equal to end date' });
      return;
    }
    try {
      assertDateEditable(parsed.data.pauseStartDate, settings.orderCutoffTime);
    } catch (err) {
      if (err instanceof CutoffError) {
        res.status(400).json({
          error: err.message,
          earliestEditableDate: err.earliestEditableDate,
        });
        return;
      }
      throw err;
    }
  }

  // Preserve tomorrow's locked quantity if quantity is updated after the nightly cutoff
  if (
    cutoffStatus.isAfterCutoff &&
    parsed.data.quantity !== undefined &&
    parsed.data.quantity !== existing.quantity
  ) {
    const existingTomorrowOverride = await prisma.subscriptionOverride.findUnique({
      where: {
        subscriptionId_deliveryDate: {
          subscriptionId: existing.id,
          deliveryDate: cutoffStatus.tomorrowIST,
        },
      },
    });
    if (!existingTomorrowOverride) {
      await prisma.subscriptionOverride.create({
        data: {
          subscriptionId: existing.id,
          deliveryDate: cutoffStatus.tomorrowIST,
          action: 'QUANTITY_CHANGE',
          quantity: existing.quantity,
        },
      });
    }
  }

  const updated = await prisma.subscription.update({
    where: { id: existing.id },
    data: {
      ...(parsed.data.quantity !== undefined ? { quantity: parsed.data.quantity } : {}),
      ...(parsed.data.frequency !== undefined ? { frequency: parsed.data.frequency } : {}),
      ...(parsed.data.frequency !== undefined && parsed.data.frequency !== 'WEEKDAYS'
        ? { weekdays: null }
        : parsed.data.weekdays !== undefined
        ? { weekdays: JSON.stringify(parsed.data.weekdays) }
        : {}),
      ...(parsed.data.pauseStartDate !== undefined ? { pauseStartDate: parsed.data.pauseStartDate } : {}),
      ...(parsed.data.pauseEndDate !== undefined ? { pauseEndDate: parsed.data.pauseEndDate } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
    },
    include: { product: true },
  });

  // Sync only editable dates (tomorrow if before cutoff, day-after-tomorrow always)
  if (!cutoffStatus.isAfterCutoff) {
    await syncCustomerDeliveryForDate(req.authUser!.id, cutoffStatus.tomorrowIST);
  }
  await syncCustomerDeliveryForDate(req.authUser!.id, cutoffStatus.dayAfterTomorrowIST);

  const effectiveDate = cutoffStatus.isAfterCutoff
    ? cutoffStatus.dayAfterTomorrowIST
    : cutoffStatus.tomorrowIST;
  const notice =
    parsed.data.status === 'CANCELLED'
      ? `Subscription cancelled. Removed from upcoming deliveries starting ${effectiveDate}.`
      : cutoffStatus.isAfterCutoff
      ? `Changed after ${settings.orderCutoffTime} IST cutoff: applies from ${cutoffStatus.dayAfterTomorrowIST}.`
      : `Updated successfully: applies from ${cutoffStatus.tomorrowIST}.`;

  res.json({
    subscription: updated,
    cutoffStatus,
    notice,
  });
});

// Skip a specific delivery date (e.g., "Skip tomorrow")
consumerRouter.post('/consumer/subscriptions/:id/skip', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const settings = await getAppSettings();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);

  const parsed = z
    .object({
      deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      action: z.enum(['SKIP', 'UNSKIP', 'QUANTITY_CHANGE']).default('SKIP'),
      quantity: z.number().int().min(1).max(100).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid skip request', details: parsed.error.flatten() });
    return;
  }

  const sub = await prisma.subscription.findUnique({
    where: { id: String(req.params.id) },
    include: { product: true },
  });
  if (!sub || sub.userId !== req.authUser!.id) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  if (parsed.data.action === 'QUANTITY_CHANGE') {
    const stockError = validateProductStock(sub.product, parsed.data.quantity ?? 1);
    if (stockError) {
      res.status(400).json({
        error: stockError,
        stockQty: sub.product.stockQty,
        maxOrderQty: sub.product.maxOrderQty,
      });
      return;
    }
  }

  const targetDate = parsed.data.deliveryDate ?? cutoffStatus.tomorrowIST;

  try {
    assertDateEditable(targetDate, settings.orderCutoffTime);
  } catch (err) {
    if (err instanceof CutoffError) {
      res.status(400).json({
        error: err.message,
        cutoffPassed: true,
        earliestEditableDate: err.earliestEditableDate,
        cutoffStatus,
      });
      return;
    }
    throw err;
  }

  if (parsed.data.action === 'UNSKIP') {
    await prisma.subscriptionOverride.deleteMany({
      where: { subscriptionId: sub.id, deliveryDate: targetDate },
    });
  } else {
    await prisma.subscriptionOverride.upsert({
      where: {
        subscriptionId_deliveryDate: {
          subscriptionId: sub.id,
          deliveryDate: targetDate,
        },
      },
      create: {
        subscriptionId: sub.id,
        deliveryDate: targetDate,
        action: parsed.data.action,
        quantity: parsed.data.action === 'QUANTITY_CHANGE' ? parsed.data.quantity ?? 1 : null,
      },
      update: {
        action: parsed.data.action,
        quantity: parsed.data.action === 'QUANTITY_CHANGE' ? parsed.data.quantity ?? 1 : null,
      },
    });
  }

  const syncedDelivery = await syncCustomerDeliveryForDate(req.authUser!.id, targetDate);

  res.json({
    success: true,
    deliveryDate: targetDate,
    delivery: syncedDelivery,
    cutoffStatus,
    message:
      parsed.data.action === 'UNSKIP'
        ? `Resumed delivery for ${targetDate}. Added back to rider route & dairy demand sheet.`
        : `Skipped delivery for ${targetDate}. Removed from rider route & dairy demand sheet.`,
  });
});

// One-time add-ons
consumerRouter.get('/consumer/addons', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const addons = await prisma.oneTimeAddon.findMany({
    where: { userId: req.authUser!.id, status: 'ACTIVE' },
    include: { product: true },
    orderBy: { deliveryDate: 'asc' },
  });
  res.json({ addons });
});

consumerRouter.post('/consumer/addons', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const settings = await getAppSettings();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);

  const parsed = z
    .object({
      productId: z.string().min(1),
      quantity: z.number().int().min(1).max(100).default(1),
      deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid add-on payload', details: parsed.error.flatten() });
    return;
  }

  const targetDate = parsed.data.deliveryDate ?? cutoffStatus.earliestEditableDate;

  try {
    assertDateEditable(targetDate, settings.orderCutoffTime);
  } catch (err) {
    if (err instanceof CutoffError) {
      res.status(400).json({
        error: err.message,
        earliestEditableDate: err.earliestEditableDate,
        cutoffStatus,
      });
      return;
    }
    throw err;
  }

  const product = await prisma.product.findUnique({ where: { id: parsed.data.productId } });
  if (!product || !product.isActive) {
    res.status(404).json({ error: 'Product not found or inactive' });
    return;
  }

  const existingAddons = await prisma.oneTimeAddon.aggregate({
    where: {
      userId: req.authUser!.id,
      productId: product.id,
      deliveryDate: targetDate,
      status: 'ACTIVE',
    },
    _sum: { quantity: true },
  });
  const existingQty = existingAddons._sum.quantity ?? 0;
  const totalRequestedQty = existingQty + parsed.data.quantity;

  const stockError = validateProductStock(product, totalRequestedQty);
  if (stockError) {
    const detailedError =
      existingQty > 0 && product.stockQty > 0
        ? `You already booked ${existingQty} unit(s) for ${targetDate}. ${stockError}`
        : stockError;
    res.status(400).json({ error: detailedError, stockQty: product.stockQty, maxOrderQty: product.maxOrderQty });
    return;
  }

  const addon = await prisma.oneTimeAddon.create({
    data: {
      userId: req.authUser!.id,
      productId: product.id,
      deliveryDate: targetDate,
      quantity: parsed.data.quantity,
      status: 'ACTIVE',
    },
    include: { product: true },
  });

  const delivery = await syncCustomerDeliveryForDate(req.authUser!.id, targetDate);

  res.status(201).json({ addon, delivery, cutoffStatus });
});

consumerRouter.delete('/consumer/addons/:id', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const addon = await prisma.oneTimeAddon.findUnique({
    where: { id: String(req.params.id) },
    include: { product: true },
  });
  if (!addon || addon.userId !== req.authUser!.id) {
    res.status(404).json({ error: 'Add-on not found' });
    return;
  }
  if (addon.status === 'CANCELLED') {
    res.status(400).json({ error: 'This add-on has already been removed.' });
    return;
  }

  const settings = await getAppSettings();
  try {
    assertDateEditable(addon.deliveryDate, settings.orderCutoffTime);
  } catch (err) {
    if (err instanceof CutoffError) {
      res.status(400).json({ error: err.message, earliestEditableDate: err.earliestEditableDate });
      return;
    }
    throw err;
  }

  await prisma.oneTimeAddon.update({
    where: { id: addon.id },
    data: { status: 'CANCELLED' },
  });

  const delivery = await syncCustomerDeliveryForDate(req.authUser!.id, addon.deliveryDate);
  res.json({
    success: true,
    delivery,
    message: `Removed ${addon.quantity}× ${addon.product.name} add-on for ${addon.deliveryDate}.`,
  });
});

// Delivery calendar (past materialized + upcoming projection)
consumerRouter.get('/consumer/calendar', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const userId = req.authUser!.id;
  const todayIST = getISTDateString();
  const startDate =
    typeof req.query.startDate === 'string' ? req.query.startDate : addDaysIST(todayIST, -14);
  const endDate =
    typeof req.query.endDate === 'string' ? req.query.endDate : addDaysIST(todayIST, 14);

  const [deliveries, subscriptions, addons] = await Promise.all([
    prisma.delivery.findMany({
      where: {
        customerId: userId,
        deliveryDate: { gte: startDate, lte: endDate },
      },
      include: { items: true },
      orderBy: { deliveryDate: 'asc' },
    }),
    prisma.subscription.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { product: true, overrides: true },
    }),
    prisma.oneTimeAddon.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        deliveryDate: { gte: startDate, lte: endDate },
      },
      include: { product: true },
    }),
  ]);

  const deliveryMap = new Map(deliveries.map((d) => [d.deliveryDate, d]));
  const days = [];
  let cursor = startDate;

  while (cursor <= endDate && days.length <= 62) {
    const existing = deliveryMap.get(cursor);
    if (existing) {
      days.push({
        date: cursor,
        status: existing.status,
        notDeliveredReason: existing.notDeliveredReason,
        totalAmountPaise: existing.totalAmountPaise,
        discountPaise: existing.discountPaise,
        items: existing.items.map((i) => ({
          productName: i.productName,
          productUnit: i.productUnit,
          quantity: i.quantity,
          sourceType: i.sourceType,
        })),
      });
    } else if (cursor > todayIST) {
      // Project future subscription days
      const projectedItems: Array<{
        productName: string;
        productUnit: string;
        quantity: number;
        sourceType: string;
      }> = [];
      let hadPausedOrSkipped = false;

      for (const sub of subscriptions) {
        const override = sub.overrides.find((o) => o.deliveryDate === cursor);
        if (override?.action === 'SKIP') {
          hadPausedOrSkipped = true;
          continue;
        }
        if (sub.pauseStartDate && sub.pauseEndDate && cursor >= sub.pauseStartDate && cursor <= sub.pauseEndDate) {
          hadPausedOrSkipped = true;
          continue;
        }
        if (!doesSubscriptionApplyOnDate(sub, cursor)) continue;
        const qty =
          override?.action === 'QUANTITY_CHANGE' && override.quantity !== null
            ? override.quantity
            : sub.quantity;
        projectedItems.push({
          productName: sub.product.name,
          productUnit: sub.product.unit,
          quantity: qty,
          sourceType: 'SUBSCRIPTION',
        });
      }

      for (const addon of addons.filter((a) => a.deliveryDate === cursor)) {
        projectedItems.push({
          productName: addon.product.name,
          productUnit: addon.product.unit,
          quantity: addon.quantity,
          sourceType: addon.isFreeReward ? 'REWARD' : 'ADDON',
        });
      }

      if (projectedItems.length > 0 || hadPausedOrSkipped) {
        days.push({
          date: cursor,
          status: projectedItems.length > 0 ? 'SCHEDULED' : 'SKIPPED',
          notDeliveredReason: null,
          totalAmountPaise: 0,
          discountPaise: 0,
          items: projectedItems,
        });
      }
    }

    cursor = addDaysIST(cursor, 1);
  }

  res.json({ startDate, endDate, todayIST, days });
});

// Update delivery instructions & address
consumerRouter.patch('/consumer/instructions', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const parsed = z
    .object({
      deliveryInstructions: z.string().max(300),
      address: z.string().min(3).max(300).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid instructions payload' });
    return;
  }

  const user = await prisma.user.update({
    where: { id: req.authUser!.id },
    data: {
      deliveryInstructions: parsed.data.deliveryInstructions.trim(),
      ...(parsed.data.address ? { address: parsed.data.address.trim() } : {}),
    },
    select: {
      id: true,
      deliveryInstructions: true,
      address: true,
    },
  });

  res.json({ user });
});

// Monthly statement
consumerRouter.get('/consumer/statement', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const userId = req.authUser!.id;
  const todayIST = getISTDateString();
  const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
    ? req.query.month
    : todayIST.slice(0, 7);

  const monthStart = `${month}-01`;
  const monthEnd = `${month}-31`;

  const [deliveries, transactions] = await Promise.all([
    prisma.delivery.findMany({
      where: {
        customerId: userId,
        deliveryDate: { gte: monthStart, lte: monthEnd },
      },
      include: { items: true },
      orderBy: { deliveryDate: 'desc' },
    }),
    prisma.walletTransaction.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);

  const monthTxns = transactions.filter((t) => getISTDateString(t.createdAt).startsWith(month));

  const deliveredCount = deliveries.filter((d) => d.status === 'DELIVERED').length;
  const skippedCount = deliveries.filter((d) => d.status === 'SKIPPED').length;
  const notDeliveredCount = deliveries.filter((d) => d.status === 'NOT_DELIVERED').length;
  const totalSpentPaise = deliveries
    .filter((d) => d.status === 'DELIVERED' && d.charged)
    .reduce((sum, d) => sum + d.totalAmountPaise, 0);
  const totalDiscountPaise = deliveries
    .filter((d) => d.status === 'DELIVERED')
    .reduce((sum, d) => sum + d.discountPaise, 0);
  const totalRechargedPaise = monthTxns
    .filter((t) => t.type === 'CREDIT')
    .reduce((sum, t) => sum + t.amountPaise, 0);
  const totalBonusPaise = monthTxns
    .filter((t) => t.type === 'OFFER_BONUS' || t.type === 'MILESTONE_REWARD')
    .reduce((sum, t) => sum + t.amountPaise, 0);

  res.json({
    month,
    summary: {
      deliveredCount,
      skippedCount,
      notDeliveredCount,
      totalSpentPaise,
      totalDiscountPaise,
      totalRechargedPaise,
      totalBonusPaise,
    },
    deliveries,
    transactions: monthTxns,
  });
});

// Complaints
consumerRouter.get('/consumer/complaints', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const complaints = await prisma.complaint.findMany({
    where: { userId: req.authUser!.id },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ complaints });
});

consumerRouter.post('/consumer/complaints', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const parsed = z
    .object({
      category: z.enum(['SPOILT', 'LEAKED', 'MISSED_DELIVERY', 'OTHER']),
      description: z.string().min(5).max(1000),
      deliveryId: z.string().optional(),
      photoUrl: z.string().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid complaint payload', details: parsed.error.flatten() });
    return;
  }

  const complaint = await prisma.complaint.create({
    data: {
      userId: req.authUser!.id,
      category: parsed.data.category,
      description: parsed.data.description.trim(),
      deliveryId: parsed.data.deliveryId ?? null,
      photoUrl: parsed.data.photoUrl ?? null,
    },
  });

  res.status(201).json({
    complaint,
    message: 'Complaint submitted! Our ops team will inspect and issue a wallet refund if applicable.',
  });
});

// Wallet & Razorpay
consumerRouter.get('/wallet', authenticate, requireRole('CONSUMER'), async (req, res) => {
  const wallet = await getWalletSummary(req.authUser!.id);
  const offers = await getApplicableOffersForConsumer(req.authUser!.id);
  res.json({ wallet, offers });
});

consumerRouter.post(
  '/wallet/razorpay/create-order',
  authenticate,
  requireRole('CONSUMER'),
  async (req, res, next) => {
    const parsed = z
      .object({
        amountPaise: z.number().int().min(100).max(5000000),
        offerCode: z.string().optional(),
        payerName: z.string().trim().min(2).max(100).optional(),
        payerEmail: z.string().trim().email().max(120).optional(),
        payerPhone: z.string().trim().regex(/^\d{10,15}$/).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Valid amountPaise and billing details are required', details: parsed.error.flatten() });
      return;
    }

    try {
      const order = await createRazorpayRechargeOrder({
        userId: req.authUser!.id,
        amountPaise: parsed.data.amountPaise,
        offerCode: parsed.data.offerCode,
        payerName: parsed.data.payerName,
        payerEmail: parsed.data.payerEmail,
        payerPhone: parsed.data.payerPhone,
      });
      res.status(201).json(order);
    } catch (err) {
      if (err instanceof RazorpayVerificationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  }
);

consumerRouter.post(
  '/wallet/razorpay/verify',
  authenticate,
  requireRole('CONSUMER'),
  async (req, res, next) => {
    const parsed = z
      .object({
        razorpayOrderId: z.string().min(1),
        razorpayPaymentId: z.string().min(1),
        razorpaySignature: z.string().optional().default(''),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Missing Razorpay verification fields' });
      return;
    }

    try {
      const result = await verifyAndCreditRazorpayPayment({
        ...parsed.data,
        expectedUserId: req.authUser!.id,
      });
      res.json({
        ...result,
        message: result.alreadyProcessed
          ? 'Payment was already verified earlier — wallet balance is up to date.'
          : `Wallet recharged! Updated balance: ₹${(result.walletBalancePaise / 100).toFixed(2)}.`,
      });
    } catch (err) {
      if (err instanceof RazorpayVerificationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  }
);

// Razorpay server-to-server webhook
consumerRouter.post('/webhooks/razorpay', async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body);

  if (typeof signature !== 'string' || !verifyWebhookSignature(rawBody, signature)) {
    res.status(400).json({ error: 'Invalid webhook signature' });
    return;
  }

  const event = req.body?.event;
  if (event === 'payment.captured' || event === 'order.paid') {
    const paymentEntity = req.body?.payload?.payment?.entity;
    const orderId = paymentEntity?.order_id;
    const paymentId = paymentEntity?.id;
    if (orderId && paymentId) {
      await settleRazorpayOrderIdempotently(orderId, paymentId);
    }
  }

  res.json({ received: true });
});
