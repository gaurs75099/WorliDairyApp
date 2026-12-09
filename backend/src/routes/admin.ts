import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { addDaysIST, getISTDateString, getOrderCutoffStatus, isAfterRiderLockout } from '../utils/istTime';
import { getAppSettings, updateAppSettings } from '../services/settingsService';
import { ensureDeliveriesGeneratedForDate } from '../services/scheduleService';
import { enforceLockoutForDate } from '../services/deliveryService';
import { creditWallet, debitWallet, InsufficientBalanceError } from '../services/walletService';
import { getRazorpayPublicStatus, testRazorpayConnection } from '../services/razorpayService';

export const adminRouter = Router();

adminRouter.use('/admin', authenticate, requireRole('ADMIN'));

// Dashboard: Today's route status, revenue, not-delivered rate, cutoff & lockout status
adminRouter.get('/admin/dashboard', async (_req, res) => {
  const settings = await getAppSettings();
  const todayIST = getISTDateString();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);

  await ensureDeliveriesGeneratedForDate(todayIST);
  const lockoutState = await enforceLockoutForDate(todayIST);

  const [riders, todayDeliveries, openComplaints, customerCount] = await Promise.all([
    prisma.user.findMany({
      where: { role: 'RIDER', isActive: true },
      select: { id: true, name: true, phone: true },
      orderBy: { name: 'asc' },
    }),
    prisma.delivery.findMany({
      where: { deliveryDate: todayIST, status: { not: 'SKIPPED' } },
      select: {
        id: true,
        riderId: true,
        status: true,
        totalAmountPaise: true,
        charged: true,
        notDeliveredReason: true,
      },
    }),
    prisma.complaint.count({ where: { status: 'OPEN' } }),
    prisma.user.count({ where: { role: 'CONSUMER', isActive: true } }),
  ]);

  const routeStatuses = riders.map((rider) => {
    const stops = todayDeliveries.filter((d) => d.riderId === rider.id);
    const delivered = stops.filter((s) => s.status === 'DELIVERED').length;
    const pending = stops.filter((s) => s.status === 'PENDING').length;
    const notDelivered = stops.filter((s) => s.status === 'NOT_DELIVERED').length;
    return {
      riderId: rider.id,
      riderName: rider.name,
      riderPhone: rider.phone,
      totalStops: stops.length,
      delivered,
      pending,
      notDelivered,
    };
  });

  const totalStops = todayDeliveries.length;
  const deliveredTotal = todayDeliveries.filter((d) => d.status === 'DELIVERED').length;
  const pendingTotal = todayDeliveries.filter((d) => d.status === 'PENDING').length;
  const notDeliveredTotal = todayDeliveries.filter((d) => d.status === 'NOT_DELIVERED').length;
  const todayRevenuePaise = todayDeliveries
    .filter((d) => d.status === 'DELIVERED' && d.charged)
    .reduce((sum, d) => sum + d.totalAmountPaise, 0);
  const notDeliveredRatePct =
    totalStops > 0 ? Number(((notDeliveredTotal / totalStops) * 100).toFixed(1)) : 0;

  res.json({
    todayIST,
    cutoffStatus,
    lockoutState,
    settings,
    kpis: {
      totalStops,
      deliveredTotal,
      pendingTotal,
      notDeliveredTotal,
      todayRevenuePaise,
      notDeliveredRatePct,
      openComplaints,
      customerCount,
    },
    routeStatuses,
  });
});

// Products CRUD
adminRouter.get('/admin/products', async (_req, res) => {
  const products = await prisma.product.findMany({
    orderBy: [{ isActive: 'desc' }, { category: 'asc' }, { name: 'asc' }],
  });
  res.json({ products });
});

adminRouter.post('/admin/products', async (req, res) => {
  const parsed = z
    .object({
      name: z.string().min(2),
      unit: z.string().min(1),
      pricePaise: z.number().int().min(100),
      category: z.enum(['MILK', 'CURD', 'PANEER', 'GHEE', 'BUTTER', 'BUTTERMILK']),
      description: z.string().optional(),
      usesGlassBottle: z.boolean().optional(),
      stockQty: z.number().int().min(0).max(10000).optional(),
      maxOrderQty: z.number().int().min(1).max(100).optional(),
      isActive: z.boolean().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid product payload', details: parsed.error.flatten() });
    return;
  }

  const product = await prisma.product.create({
    data: {
      name: parsed.data.name.trim(),
      unit: parsed.data.unit.trim(),
      pricePaise: parsed.data.pricePaise,
      category: parsed.data.category,
      description: parsed.data.description?.trim() ?? null,
      usesGlassBottle: parsed.data.usesGlassBottle ?? false,
      stockQty: parsed.data.stockQty ?? 50,
      maxOrderQty: parsed.data.maxOrderQty ?? 10,
      isActive: parsed.data.isActive ?? true,
    },
  });
  res.status(201).json({ product });
});

adminRouter.patch('/admin/products/:id', async (req, res) => {
  const parsed = z
    .object({
      name: z.string().min(2).optional(),
      unit: z.string().min(1).optional(),
      pricePaise: z.number().int().min(100).optional(),
      category: z.enum(['MILK', 'CURD', 'PANEER', 'GHEE', 'BUTTER', 'BUTTERMILK']).optional(),
      description: z.string().nullable().optional(),
      usesGlassBottle: z.boolean().optional(),
      stockQty: z.number().int().min(0).max(10000).optional(),
      maxOrderQty: z.number().int().min(1).max(100).optional(),
      isActive: z.boolean().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid product update', details: parsed.error.flatten() });
    return;
  }

  const product = await prisma.product.update({
    where: { id: req.params.id },
    data: parsed.data,
  });
  res.json({ product });
});

// Customers & Manual Wallet Credit/Debit
adminRouter.get('/admin/customers', async (_req, res) => {
  const customers = await prisma.user.findMany({
    where: { role: 'CONSUMER' },
    include: {
      assignedRider: { select: { id: true, name: true } },
      subscriptions: {
        where: { status: { not: 'CANCELLED' } },
        include: { product: { select: { id: true, name: true, unit: true, pricePaise: true } } },
      },
    },
    orderBy: { name: 'asc' },
  });
  res.json({ customers });
});

adminRouter.post('/admin/customers/:id/wallet-adjust', async (req, res) => {
  const parsed = z
    .object({
      direction: z.enum(['CREDIT', 'DEBIT']),
      amountPaise: z.number().int().min(100),
      reason: z.string().min(3).max(300),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Valid direction, amountPaise (>=100), and reason are required' });
    return;
  }

  const idempotencyKey = `admin-adjust:${req.params.id}:${Date.now()}:${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  try {
    if (parsed.data.direction === 'CREDIT') {
      const result = await creditWallet({
        userId: req.params.id,
        amountPaise: parsed.data.amountPaise,
        type: 'ADMIN_ADJUSTMENT',
        description: `Admin credit: ${parsed.data.reason.trim()}`,
        reason: parsed.data.reason.trim(),
        referenceType: 'ADMIN',
        referenceId: req.authUser!.id,
        idempotencyKey,
      });
      res.json({ user: result.user, transaction: result.transaction });
    } else {
      const result = await debitWallet({
        userId: req.params.id,
        amountPaise: parsed.data.amountPaise,
        type: 'ADMIN_ADJUSTMENT',
        description: `Admin debit: ${parsed.data.reason.trim()}`,
        reason: parsed.data.reason.trim(),
        referenceType: 'ADMIN',
        referenceId: req.authUser!.id,
        idempotencyKey,
      });
      res.json({ user: result.user, transaction: result.transaction });
    }
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
});

async function buildDemandSheet(targetDate: string) {
  const settings = await getAppSettings();
  const cutoffStatus = getOrderCutoffStatus(settings.orderCutoffTime);
  await ensureDeliveriesGeneratedForDate(targetDate);

  const deliveries = await prisma.delivery.findMany({
    where: {
      deliveryDate: targetDate,
      status: { not: 'SKIPPED' },
    },
    include: {
      items: true,
    },
  });

  const productMap = new Map<
    string,
    {
      productId: string;
      productName: string;
      productUnit: string;
      subscriptionQty: number;
      addonQty: number;
      totalQty: number;
      estimatedRevenuePaise: number;
    }
  >();

  for (const delivery of deliveries) {
    for (const item of delivery.items) {
      const entry = productMap.get(item.productId) ?? {
        productId: item.productId,
        productName: item.productName,
        productUnit: item.productUnit,
        subscriptionQty: 0,
        addonQty: 0,
        totalQty: 0,
        estimatedRevenuePaise: 0,
      };
      if (item.sourceType === 'SUBSCRIPTION') {
        entry.subscriptionQty += item.quantity;
      } else {
        entry.addonQty += item.quantity;
      }
      entry.totalQty += item.quantity;
      entry.estimatedRevenuePaise += item.lineTotalPaise;
      productMap.set(item.productId, entry);
    }
  }

  const isLocked =
    targetDate < cutoffStatus.tomorrowIST ||
    (targetDate === cutoffStatus.tomorrowIST && cutoffStatus.isAfterCutoff);

  return {
    deliveryDate: targetDate,
    isLocked,
    cutoffTime: settings.orderCutoffTime,
    activeStopsCount: deliveries.length,
    items: Array.from(productMap.values()).sort((a, b) => b.totalQty - a.totalQty),
  };
}

// Tomorrow's Demand Sheet (locked after cutoff)
adminRouter.get('/admin/demand', async (req, res) => {
  const todayIST = getISTDateString();
  const targetDate =
    typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : addDaysIST(todayIST, 1);

  const demand = await buildDemandSheet(targetDate);
  res.json(demand);
});

// CSV Export of Demand Sheet
adminRouter.get('/admin/demand/export.csv', async (req, res) => {
  const todayIST = getISTDateString();
  const targetDate =
    typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : addDaysIST(todayIST, 1);

  const demand = await buildDemandSheet(targetDate);
  const header = 'Date,Product,Unit,Subscription Qty,Add-on Qty,Total Qty,Estimated Value (INR)\n';
  const rows = demand.items
    .map(
      (i) =>
        `${demand.deliveryDate},"${i.productName.replace(/"/g, '""')}","${i.productUnit}",${i.subscriptionQty},${i.addonQty},${i.totalQty},${(i.estimatedRevenuePaise / 100).toFixed(2)}`
    )
    .join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="worli-dairy-demand-${demand.deliveryDate}.csv"`
  );
  res.send(header + rows);
});

// Riders & Route Assignment
adminRouter.get('/admin/riders', async (_req, res) => {
  const riders = await prisma.user.findMany({
    where: { role: 'RIDER' },
    include: {
      assignedCustomers: {
        where: { role: 'CONSUMER' },
        select: { id: true, name: true, phone: true, address: true, routeOrder: true },
        orderBy: [{ routeOrder: 'asc' }, { name: 'asc' }],
      },
    },
    orderBy: { name: 'asc' },
  });
  res.json({ riders });
});

adminRouter.post('/admin/riders', async (req, res) => {
  const parsed = z
    .object({
      name: z.string().min(2),
      phone: z.string().min(10),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Valid name and 10-digit phone are required' });
    return;
  }

  const digits = parsed.data.phone.replace(/\D/g, '').slice(-10);
  const existing = await prisma.user.findUnique({ where: { phone: digits } });
  if (existing) {
    res.status(409).json({ error: 'A user with this phone number already exists' });
    return;
  }

  const rider = await prisma.user.create({
    data: {
      name: parsed.data.name.trim(),
      phone: digits,
      role: 'RIDER',
      isActive: true,
    },
  });
  res.status(201).json({ rider });
});

adminRouter.post('/admin/riders/:riderId/assign-customers', async (req, res) => {
  const parsed = z
    .object({
      customerIds: z.array(z.string().min(1)).min(1),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'customerIds array is required' });
    return;
  }

  const rider = await prisma.user.findFirst({
    where: { id: req.params.riderId, role: 'RIDER' },
  });
  if (!rider) {
    res.status(404).json({ error: 'Rider not found' });
    return;
  }

  const todayIST = getISTDateString();
  const tomorrowIST = addDaysIST(todayIST, 1);

  await prisma.$transaction(async (tx) => {
    for (let idx = 0; idx < parsed.data.customerIds.length; idx++) {
      const customerId = parsed.data.customerIds[idx];
      await tx.user.update({
        where: { id: customerId },
        data: { assignedRiderId: rider.id, routeOrder: idx + 1 },
      });
      await tx.delivery.updateMany({
        where: {
          customerId,
          deliveryDate: { in: [todayIST, tomorrowIST] },
          status: 'PENDING',
        },
        data: { riderId: rider.id, routeOrder: idx + 1 },
      });
    }
  });

  res.json({ success: true, riderId: rider.id, assignedCount: parsed.data.customerIds.length });
});

// Offers Management
adminRouter.get('/admin/offers', async (_req, res) => {
  const offers = await prisma.offer.findMany({
    include: {
      redemptions: {
        select: { userId: true, discountPaise: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const enriched = offers.map((offer) => {
    const uniqueCustomers = new Set(offer.redemptions.map((r) => r.userId)).size;
    const totalDiscountGivenPaise = offer.redemptions.reduce(
      (sum, r) => sum + r.discountPaise,
      0
    );
    return {
      ...offer,
      redemptionCount: offer.redemptions.length,
      uniqueCustomersUsed: uniqueCustomers,
      totalDiscountGivenPaise,
      redemptions: undefined,
    };
  });

  res.json({ offers: enriched });
});

adminRouter.post('/admin/offers', async (req, res) => {
  const parsed = z
    .object({
      code: z.string().min(2).max(30),
      title: z.string().min(2),
      description: z.string().min(2),
      type: z.enum(['NEW_SUBSCRIBER_MILK_1_RUPEE', 'RECHARGE_BONUS', 'PREPAID_FREE_DAYS']),
      valuePaise: z.number().int().min(0),
      minAmountPaise: z.number().int().min(0).default(0),
      durationDays: z.number().int().min(1).max(365).default(7),
      eligibility: z.enum(['NEW_SUBSCRIBER', 'ALL']).default('ALL'),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      usageLimitPerCustomer: z.number().int().min(1).max(100).default(1),
      isActive: z.boolean().default(true),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid offer payload', details: parsed.error.flatten() });
    return;
  }

  const offer = await prisma.offer.create({
    data: {
      ...parsed.data,
      code: parsed.data.code.trim().toUpperCase(),
    },
  });
  res.status(201).json({ offer });
});

adminRouter.patch('/admin/offers/:id', async (req, res) => {
  const parsed = z
    .object({
      title: z.string().min(2).optional(),
      description: z.string().min(2).optional(),
      valuePaise: z.number().int().min(0).optional(),
      minAmountPaise: z.number().int().min(0).optional(),
      durationDays: z.number().int().min(1).max(365).optional(),
      eligibility: z.enum(['NEW_SUBSCRIBER', 'ALL']).optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      usageLimitPerCustomer: z.number().int().min(1).max(100).optional(),
      isActive: z.boolean().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid offer update', details: parsed.error.flatten() });
    return;
  }

  const offer = await prisma.offer.update({
    where: { id: req.params.id },
    data: parsed.data,
  });
  res.json({ offer });
});

// Complaints Queue
adminRouter.get('/admin/complaints', async (_req, res) => {
  const complaints = await prisma.complaint.findMany({
    include: {
      user: { select: { id: true, name: true, phone: true, address: true } },
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
  });
  res.json({ complaints });
});

adminRouter.patch('/admin/complaints/:id/resolve', async (req, res) => {
  const parsed = z
    .object({
      status: z.enum(['RESOLVED', 'REJECTED']).default('RESOLVED'),
      refundAmountPaise: z.number().int().min(0).default(0),
      adminNote: z.string().max(500).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid complaint resolution payload' });
    return;
  }

  const existing = await prisma.complaint.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: 'Complaint not found' });
    return;
  }
  if (existing.status !== 'OPEN') {
    res.status(400).json({ error: 'Complaint is already closed' });
    return;
  }

  if (parsed.data.status === 'RESOLVED' && parsed.data.refundAmountPaise > 0) {
    await creditWallet({
      userId: existing.userId,
      amountPaise: parsed.data.refundAmountPaise,
      type: 'REFUND',
      description: `Complaint refund (${existing.category}): ${parsed.data.adminNote?.trim() || 'Resolved by Admin'}`,
      referenceType: 'COMPLAINT',
      referenceId: existing.id,
      idempotencyKey: `complaint-refund:${existing.id}`,
    });
  }

  const updated = await prisma.complaint.update({
    where: { id: existing.id },
    data: {
      status: parsed.data.status,
      refundAmountPaise: parsed.data.status === 'RESOLVED' ? parsed.data.refundAmountPaise : 0,
      adminNote: parsed.data.adminNote?.trim() ?? null,
      resolvedAt: new Date(),
    },
    include: {
      user: { select: { id: true, name: true, phone: true } },
    },
  });

  res.json({ complaint: updated });
});

// App Settings (Order cutoff & Rider lockout)
adminRouter.get('/admin/settings', async (_req, res) => {
  const settings = await getAppSettings();
  res.json({ settings });
});

adminRouter.patch('/admin/settings', async (req, res) => {
  const parsed = z
    .object({
      orderCutoffTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
      riderLockoutTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
      lowBalanceDaysThreshold: z.number().int().min(1).max(30).optional(),
      reopenMissedToday: z.boolean().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings payload (times must be HH:MM)', details: parsed.error.flatten() });
    return;
  }

  const { reopenMissedToday, ...settingsInput } = parsed.data;
  const settings = await updateAppSettings(settingsInput);

  let reopenedCount = 0;
  if (reopenMissedToday && !isAfterRiderLockout(settings.riderLockoutTime)) {
    const todayIST = getISTDateString();
    const reopened = await prisma.delivery.updateMany({
      where: {
        deliveryDate: todayIST,
        status: 'NOT_DELIVERED',
        notDeliveredReason: 'missed delivery window',
        charged: false,
      },
      data: {
        status: 'PENDING',
        notDeliveredReason: null,
      },
    });
    reopenedCount = reopened.count;
  }

  res.json({ settings, reopenedCount });
});

// Reopen today's missed-window stops when riderLockoutTime has been extended for testing
adminRouter.post('/admin/deliveries/reopen-missed', async (_req, res) => {
  const settings = await getAppSettings();
  const todayIST = getISTDateString();

  if (isAfterRiderLockout(settings.riderLockoutTime)) {
    res.status(400).json({
      error: `Current IST time is still past riderLockoutTime (${settings.riderLockoutTime}). Extend riderLockoutTime first.`,
    });
    return;
  }

  const reopened = await prisma.delivery.updateMany({
    where: {
      deliveryDate: todayIST,
      status: 'NOT_DELIVERED',
      notDeliveredReason: 'missed delivery window',
      charged: false,
    },
    data: {
      status: 'PENDING',
      notDeliveredReason: null,
    },
  });

  res.json({ success: true, reopenedCount: reopened.count, dateIST: todayIST });
});

function persistRazorpayEnvKeys(keyId: string, keySecret: string) {
  const envPath = path.resolve(process.cwd(), '.env');
  let lines: string[] = [];
  if (fs.existsSync(envPath)) {
    lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  }
  const updates: Record<string, string> = {
    RAZORPAY_KEY_ID: `"${keyId}"`,
    RAZORPAY_KEY_SECRET: `"${keySecret}"`,
  };
  for (const [varName, formattedVal] of Object.entries(updates)) {
    const idx = lines.findIndex((l) => l.startsWith(`${varName}=`));
    if (idx >= 0) {
      lines[idx] = `${varName}=${formattedVal}`;
    } else {
      lines.push(`${varName}=${formattedVal}`);
    }
  }
  fs.writeFileSync(envPath, lines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n') + '\n', 'utf8');
}

// Razorpay Gateway status, live connection test & key update
adminRouter.get('/admin/razorpay/status', (_req, res) => {
  res.json(getRazorpayPublicStatus());
});

adminRouter.post('/admin/razorpay/test', async (_req, res) => {
  const status = getRazorpayPublicStatus();
  const probe = await testRazorpayConnection();
  res.json({ ...status, ...probe });
});

adminRouter.post('/admin/razorpay/keys', async (req, res) => {
  const parsed = z
    .object({
      keyId: z
        .string()
        .trim()
        .refine((v) => v.startsWith('rzp_test_') || v.startsWith('rzp_live_'), {
          message: 'Key ID must start with rzp_test_ or rzp_live_',
        }),
      keySecret: z.string().trim().min(8, 'Key Secret must be at least 8 characters'),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Invalid Razorpay keys',
    });
    return;
  }

  const { keyId, keySecret } = parsed.data;
  process.env.RAZORPAY_KEY_ID = keyId;
  process.env.RAZORPAY_KEY_SECRET = keySecret;
  persistRazorpayEnvKeys(keyId, keySecret);

  const probe = await testRazorpayConnection({ keyId, keySecret });
  res.json({
    saved: true,
    ...getRazorpayPublicStatus(),
    ...probe,
  });
});
