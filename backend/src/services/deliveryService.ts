import { prisma } from '../lib/prisma';
import { getISTDateString, isAfterRiderLockout } from '../utils/istTime';
import { getAppSettings } from './settingsService';
import { debitWalletTx, InsufficientBalanceError } from './walletService';
import { recordOfferRedemptionTx } from './offerService';
import { breakStreakTx, processDeliveryStreakAndMilestonesTx } from './gamificationService';

export class LockoutError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'LockoutError';
  }
}

export class DeliveryValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'DeliveryValidationError';
  }
}

export const VALID_NOT_DELIVERED_REASONS = [
  'customer unavailable',
  'gate locked',
  'address not found',
] as const;

/**
 * Transitions all PENDING deliveries for dateStr to NOT_DELIVERED ("missed delivery window")
 * with charged = false once the IST rider lockout time has passed (or for past dates).
 */
export async function enforceLockoutForDate(dateStr: string, now: Date = new Date()) {
  const settings = await getAppSettings();
  const todayIST = getISTDateString(now);

  const shouldLock =
    dateStr < todayIST ||
    (dateStr === todayIST && isAfterRiderLockout(settings.riderLockoutTime, now));

  if (!shouldLock) {
    return { lockedCount: 0, lockedOut: false, lockoutTime: settings.riderLockoutTime };
  }

  const updated = await prisma.delivery.updateMany({
    where: {
      deliveryDate: dateStr,
      status: 'PENDING',
    },
    data: {
      status: 'NOT_DELIVERED',
      notDeliveredReason: 'missed delivery window',
      charged: false,
    },
  });

  return {
    lockedCount: updated.count,
    lockedOut: true,
    lockoutTime: settings.riderLockoutTime,
  };
}

export interface DeliveryActionInput {
  deliveryId: string;
  riderId: string;
  action: 'DELIVERED' | 'NOT_DELIVERED';
  reason?: string;
  proofPhotoUrl?: string;
  proofLat?: number;
  proofLng?: number;
  bottlesCollected?: number;
  idempotencyKey: string;
  clientTimestamp?: string;
  now?: Date;
}

/**
 * Processes a rider delivery action (online or queued offline sync) with:
 * 1. Idempotency deduplication (OfflineSyncLog + WalletTransaction key) -> never double-charges.
 * 2. Server-side IST lockout enforcement -> rejects DELIVERED after 7:00 AM IST regardless of client clock.
 * 3. Atomic wallet deduction, offer redemption, glass bottle tracking, and streak/milestone updates.
 */
export async function markDeliveryAction(input: DeliveryActionInput) {
  const now = input.now ?? new Date();
  const parsedClientTs = input.clientTimestamp ? new Date(input.clientTimestamp) : null;
  const validClientTs =
    parsedClientTs && !Number.isNaN(parsedClientTs.getTime()) ? parsedClientTs : null;

  // 1. Idempotency check on OfflineSyncLog
  const existingSync = await prisma.offlineSyncLog.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existingSync) {
    const delivery = await prisma.delivery.findUnique({
      where: { id: input.deliveryId },
      include: { items: true },
    });
    return {
      duplicate: true,
      syncResult: existingSync.result,
      message: existingSync.message ?? 'Action already synced (idempotent duplicate ignored)',
      delivery,
    };
  }

  const delivery = await prisma.delivery.findUnique({
    where: { id: input.deliveryId },
    include: {
      items: { include: { product: true } },
      customer: true,
    },
  });

  if (!delivery) {
    throw new DeliveryValidationError('Delivery stop not found');
  }
  if (delivery.riderId && delivery.riderId !== input.riderId) {
    throw new DeliveryValidationError('Delivery stop is not assigned to this rider');
  }

  const settings = await getAppSettings();
  const todayIST = getISTDateString(now);

  // 2. Server-side lockout check (never trust clientTimestamp blindly)
  const isDateLocked =
    delivery.deliveryDate < todayIST ||
    (delivery.deliveryDate === todayIST && isAfterRiderLockout(settings.riderLockoutTime, now));

  if (isDateLocked) {
    await enforceLockoutForDate(delivery.deliveryDate, now);
    await prisma.offlineSyncLog.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        riderId: input.riderId,
        deliveryId: delivery.id,
        action: input.action,
        clientTimestamp: validClientTs,
        result: 'REJECTED_LOCKOUT',
        message: `Server IST time passed ${settings.riderLockoutTime} lockout; stop closed as missed delivery window.`,
      },
    });
    throw new LockoutError(
      `Shift locked after ${settings.riderLockoutTime} IST. Remaining open stops were closed as 'missed delivery window' with ₹0 charged.`
    );
  }

  // If already finalized (e.g. a different idempotencyKey tried to mark the same stop again)
  if (delivery.status === 'DELIVERED' || delivery.status === 'NOT_DELIVERED') {
    await prisma.offlineSyncLog.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        riderId: input.riderId,
        deliveryId: delivery.id,
        action: input.action,
        clientTimestamp: validClientTs,
        result: 'DUPLICATE',
        message: `Delivery was already finalized as ${delivery.status}`,
      },
    });
    return {
      duplicate: true,
      syncResult: 'DUPLICATE',
      message: `Already recorded as ${delivery.status} for ${delivery.customer.name} — duplicate action ignored (no extra charge).`,
      delivery,
    };
  }

  if (delivery.status === 'SKIPPED') {
    throw new DeliveryValidationError('Cannot mark a skipped delivery');
  }

  if (input.action === 'NOT_DELIVERED') {
    const normalizedReason = (input.reason ?? '').trim().toLowerCase();
    if (!VALID_NOT_DELIVERED_REASONS.includes(normalizedReason as (typeof VALID_NOT_DELIVERED_REASONS)[number])) {
      throw new DeliveryValidationError(
        `Reason must be one of: ${VALID_NOT_DELIVERED_REASONS.join(', ')}`
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const d = await tx.delivery.update({
        where: { id: delivery.id },
        data: {
          status: 'NOT_DELIVERED',
          notDeliveredReason: normalizedReason,
          charged: false,
          clientActionTimestamp: validClientTs,
          lastIdempotencyKey: input.idempotencyKey,
        },
        include: { items: true },
      });

      await tx.offlineSyncLog.create({
        data: {
          idempotencyKey: input.idempotencyKey,
          riderId: input.riderId,
          deliveryId: delivery.id,
          action: input.action,
          clientTimestamp: validClientTs,
          result: 'ACCEPTED',
          message: `Marked Not delivered (${normalizedReason})`,
        },
      });

      return d;
    });

    return {
      duplicate: false,
      syncResult: 'ACCEPTED',
      message: `Marked Not Delivered for ${delivery.customer.name} (${normalizedReason}). ₹0 charged; unsold packs logged for hub return.`,
      delivery: updated,
    };
  }

  // action === 'DELIVERED': require proof of delivery (photo OR GPS coordinates)
  const hasPhoto = Boolean(input.proofPhotoUrl && input.proofPhotoUrl.trim().length > 0);
  const hasGps = typeof input.proofLat === 'number' && typeof input.proofLng === 'number';
  if (!hasPhoto && !hasGps) {
    throw new DeliveryValidationError(
      'Proof of delivery is required: attach a photo or capture timestamp with GPS location.'
    );
  }

  // Atomic transaction: charge wallet (idempotent on deliveryId), mark DELIVERED, record offer, update bottles & streak
  try {
    const result = await prisma.$transaction(async (tx) => {
      if (delivery.totalAmountPaise > 0) {
        const savingNote =
          delivery.discountPaise > 0
            ? ` (Offer saved ₹${(delivery.discountPaise / 100).toFixed(2)})`
            : '';
        await debitWalletTx(tx, {
          userId: delivery.customerId,
          amountPaise: delivery.totalAmountPaise,
          type: 'DEBIT',
          description: `Morning delivery (${delivery.deliveryDate}): ${delivery.items
            .map((i) => `${i.quantity}x ${i.productName}`)
            .join(', ')}${savingNote}`,
          referenceType: 'DELIVERY',
          referenceId: delivery.id,
          idempotencyKey: `delivery-charge:${delivery.id}`,
        });
      }

      if (delivery.appliedOfferId && delivery.discountPaise > 0) {
        await recordOfferRedemptionTx(tx, {
          offerId: delivery.appliedOfferId,
          userId: delivery.customerId,
          discountPaise: delivery.discountPaise,
          referenceId: delivery.id,
          idempotencyKey: `offer-redemption:delivery:${delivery.id}`,
        });
      }

      // Track glass bottles delivered minus collected
      const glassBottlesDelivered = delivery.items.reduce((sum, item) => {
        return sum + (item.product.usesGlassBottle ? item.quantity : 0);
      }, 0);
      const collected = Math.max(0, Math.floor(input.bottlesCollected ?? 0));
      const bottleDelta = glassBottlesDelivered - collected;
      const nextBottlesDue = Math.max(0, delivery.customer.emptyBottlesDue + bottleDelta);

      if (bottleDelta !== 0) {
        await tx.user.update({
          where: { id: delivery.customerId },
          data: { emptyBottlesDue: nextBottlesDue },
        });
      }

      const updatedDelivery = await tx.delivery.update({
        where: { id: delivery.id },
        data: {
          status: 'DELIVERED',
          charged: delivery.totalAmountPaise > 0,
          proofPhotoUrl: input.proofPhotoUrl ?? null,
          proofLat: input.proofLat ?? null,
          proofLng: input.proofLng ?? null,
          deliveredAt: now,
          clientActionTimestamp: validClientTs,
          lastIdempotencyKey: input.idempotencyKey,
          bottlesCollected: collected,
        },
        include: { items: true },
      });

      const streakInfo = await processDeliveryStreakAndMilestonesTx(
        tx,
        delivery.customerId,
        delivery.deliveryDate
      );

      await tx.offlineSyncLog.create({
        data: {
          idempotencyKey: input.idempotencyKey,
          riderId: input.riderId,
          deliveryId: delivery.id,
          action: input.action,
          clientTimestamp: validClientTs,
          result: 'ACCEPTED',
          message: 'Delivered and wallet charged',
        },
      });

      return { updatedDelivery, streakInfo };
    });

    const unlockedBadge = result.streakInfo.newlyAwardedMilestones[0]?.badgeName;
    const chargedRupees = (delivery.totalAmountPaise / 100).toFixed(2);
    const milestoneNote = unlockedBadge ? ` Unlocked "${unlockedBadge}"!` : '';

    return {
      duplicate: false,
      syncResult: 'ACCEPTED',
      message: `Delivered to ${delivery.customer.name}! ₹${chargedRupees} deducted from wallet. Streak: ${result.streakInfo.currentStreak} day(s).${milestoneNote}`,
      delivery: result.updatedDelivery,
      streak: result.streakInfo,
    };
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      const availRupees = (err.balancePaise / 100).toFixed(2);
      const reqRupees = (err.requiredPaise / 100).toFixed(2);
      const friendlyMsg = `Cannot deliver to ${delivery.customer.name} — wallet has ₹${availRupees}, needs ₹${reqRupees}. Marked Not Delivered (insufficient balance) so customer can recharge.`;

      const updated = await prisma.$transaction(async (tx) => {
        const d = await tx.delivery.update({
          where: { id: delivery.id },
          data: {
            status: 'NOT_DELIVERED',
            notDeliveredReason: 'insufficient balance',
            charged: false,
            clientActionTimestamp: validClientTs,
            lastIdempotencyKey: input.idempotencyKey,
          },
          include: { items: true },
        });
        await breakStreakTx(tx, delivery.customerId);
        await tx.offlineSyncLog.create({
          data: {
            idempotencyKey: input.idempotencyKey,
            riderId: input.riderId,
            deliveryId: delivery.id,
            action: input.action,
            clientTimestamp: validClientTs,
            result: 'REJECTED_ERROR',
            message: friendlyMsg,
          },
        });
        return d;
      });
      return {
        duplicate: false,
        syncResult: 'REJECTED_ERROR',
        message: friendlyMsg,
        delivery: updated,
      };
    }
    throw err;
  }
}
