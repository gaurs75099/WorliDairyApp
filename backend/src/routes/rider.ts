import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { addDaysIST, getISTDateString, getISTTimeHHMM, isAfterRiderLockout } from '../utils/istTime';
import { getAppSettings } from '../services/settingsService';
import { ensureDeliveriesGeneratedForDate } from '../services/scheduleService';
import {
  DeliveryValidationError,
  enforceLockoutForDate,
  LockoutError,
  markDeliveryAction,
} from '../services/deliveryService';

export const riderRouter = Router();

riderRouter.use('/rider', authenticate, requireRole('RIDER'));

// Get today's (or tomorrow preview's) route, load summary, and lockout status
riderRouter.get('/rider/route', async (req, res) => {
  const riderId = req.authUser!.id;
  const todayIST = getISTDateString();
  const tomorrowIST = addDaysIST(todayIST, 1);
  const requestedDate = typeof req.query.date === 'string' ? req.query.date : todayIST;
  const targetDate = requestedDate === tomorrowIST ? tomorrowIST : todayIST;
  const isPreview = targetDate > todayIST;
  const settings = await getAppSettings();

  await ensureDeliveriesGeneratedForDate(targetDate, new Date(), { riderId, onlyMissing: true });
  const lockoutState = isPreview
    ? { lockedCount: 0, lockedOut: false, lockoutTime: settings.riderLockoutTime }
    : await enforceLockoutForDate(targetDate);

  const stops = await prisma.delivery.findMany({
    where: {
      deliveryDate: targetDate,
      riderId,
      status: { not: 'SKIPPED' },
    },
    include: {
      customer: {
        select: {
          id: true,
          name: true,
          phone: true,
          address: true,
          latitude: true,
          longitude: true,
          deliveryInstructions: true,
          emptyBottlesDue: true,
        },
      },
      items: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              unit: true,
              usesGlassBottle: true,
            },
          },
        },
      },
    },
    orderBy: [{ routeOrder: 'asc' }, { createdAt: 'asc' }],
  });

  // Load summary across non-skipped stops
  const loadMap = new Map<
    string,
    { productId: string; productName: string; productUnit: string; totalQuantity: number }
  >();

  for (const stop of stops) {
    for (const item of stop.items) {
      const existing = loadMap.get(item.productId);
      if (existing) {
        existing.totalQuantity += item.quantity;
      } else {
        loadMap.set(item.productId, {
          productId: item.productId,
          productName: item.productName,
          productUnit: item.productUnit,
          totalQuantity: item.quantity,
        });
      }
    }
  }

  const deliveredCount = stops.filter((s) => s.status === 'DELIVERED').length;
  const pendingCount = stops.filter((s) => s.status === 'PENDING').length;
  const notDeliveredCount = stops.filter((s) => s.status === 'NOT_DELIVERED').length;

  const sanitizedStops = stops.map((s) => ({
    ...s,
    proofPhotoUrl: s.proofPhotoUrl ? 'attached' : null,
  }));

  res.json({
    todayIST,
    tomorrowIST,
    dateIST: targetDate,
    isPreview,
    currentTimeIST: getISTTimeHHMM(),
    lockoutTime: settings.riderLockoutTime,
    isLockedOut: isPreview
      ? false
      : isAfterRiderLockout(settings.riderLockoutTime) || lockoutState.lockedOut,
    summary: {
      totalStops: stops.length,
      deliveredCount,
      pendingCount,
      notDeliveredCount,
    },
    loadSummary: Array.from(loadMap.values()),
    stops: sanitizedStops,
  });
});

const deliveryActionSchema = z.object({
  action: z.enum(['DELIVERED', 'NOT_DELIVERED']),
  reason: z.string().optional(),
  proofPhotoUrl: z.string().optional(),
  proofLat: z.number().optional(),
  proofLng: z.number().optional(),
  bottlesCollected: z.number().int().min(0).max(50).optional(),
  idempotencyKey: z.string().min(6),
  clientTimestamp: z.string().optional(),
});

// Mark a single stop Delivered or Not delivered
riderRouter.post('/rider/deliveries/:id/action', async (req, res) => {
  const parsed = deliveryActionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid delivery action payload', details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await markDeliveryAction({
      deliveryId: req.params.id,
      riderId: req.authUser!.id,
      ...parsed.data,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof LockoutError) {
      res.status(403).json({ error: err.message, lockedOut: true });
      return;
    }
    if (err instanceof DeliveryValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
});

// Batch sync queued offline rider actions
riderRouter.post('/rider/sync', async (req, res) => {
  const parsed = z
    .object({
      actions: z
        .array(
          deliveryActionSchema.extend({
            deliveryId: z.string().min(1),
          })
        )
        .max(200),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid sync payload', details: parsed.error.flatten() });
    return;
  }

  const results = [];
  for (const item of parsed.data.actions) {
    try {
      const r = await markDeliveryAction({
        ...item,
        riderId: req.authUser!.id,
      });
      results.push({
        idempotencyKey: item.idempotencyKey,
        deliveryId: item.deliveryId,
        status: r.syncResult,
        duplicate: r.duplicate,
        message: r.message,
      });
    } catch (err) {
      if (err instanceof LockoutError) {
        results.push({
          idempotencyKey: item.idempotencyKey,
          deliveryId: item.deliveryId,
          status: 'REJECTED_LOCKOUT',
          duplicate: false,
          message: err.message,
        });
      } else if (err instanceof DeliveryValidationError) {
        results.push({
          idempotencyKey: item.idempotencyKey,
          deliveryId: item.deliveryId,
          status: 'REJECTED_ERROR',
          duplicate: false,
          message: err.message,
        });
      } else {
        throw err;
      }
    }
  }

  res.json({ syncedAt: new Date().toISOString(), results });
});

// Let rider reorder stops on today's route
riderRouter.patch('/rider/route/reorder', async (req, res) => {
  const parsed = z
    .object({
      orderedDeliveryIds: z.array(z.string().min(1)).min(1),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'orderedDeliveryIds array is required' });
    return;
  }

  const riderId = req.authUser!.id;
  await prisma.$transaction(
    parsed.data.orderedDeliveryIds.map((deliveryId, index) =>
      prisma.delivery.updateMany({
        where: { id: deliveryId, riderId },
        data: { routeOrder: index + 1 },
      })
    )
  );

  res.json({ success: true });
});
