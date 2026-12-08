import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getAppSettings } from './settingsService';

export class InsufficientBalanceError extends Error {
  public readonly statusCode = 400;
  public readonly balancePaise: number;
  public readonly requiredPaise: number;

  constructor(balancePaise: number, requiredPaise: number) {
    super(`Insufficient wallet balance: available ₹${(balancePaise / 100).toFixed(2)}, required ₹${(requiredPaise / 100).toFixed(2)}`);
    this.name = 'InsufficientBalanceError';
    this.balancePaise = balancePaise;
    this.requiredPaise = requiredPaise;
  }
}

export interface WalletMutationInput {
  userId: string;
  amountPaise: number;
  type: 'CREDIT' | 'DEBIT' | 'OFFER_BONUS' | 'MILESTONE_REWARD' | 'REFUND' | 'ADMIN_ADJUSTMENT';
  description: string;
  reason?: string;
  referenceType?: string;
  referenceId?: string;
  idempotencyKey: string;
}

type TxClient = Prisma.TransactionClient;

export async function creditWalletTx(tx: TxClient, input: WalletMutationInput) {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new Error('Credit amountPaise must be a positive integer');
  }

  const existing = await tx.walletTransaction.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    const user = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
    return { transaction: existing, user, alreadyProcessed: true };
  }

  const updatedUser = await tx.user.update({
    where: { id: input.userId },
    data: {
      walletBalancePaise: { increment: input.amountPaise },
    },
  });

  const transaction = await tx.walletTransaction.create({
    data: {
      userId: input.userId,
      type: input.type,
      amountPaise: input.amountPaise,
      balanceAfterPaise: updatedUser.walletBalancePaise,
      description: input.description,
      reason: input.reason,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
    },
  });

  return { transaction, user: updatedUser, alreadyProcessed: false };
}

export async function debitWalletTx(tx: TxClient, input: WalletMutationInput) {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new Error('Debit amountPaise must be a positive integer');
  }

  const existing = await tx.walletTransaction.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    const user = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
    return { transaction: existing, user, alreadyProcessed: true };
  }

  const currentUser = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
  if (currentUser.walletBalancePaise < input.amountPaise) {
    throw new InsufficientBalanceError(currentUser.walletBalancePaise, input.amountPaise);
  }

  const updatedUser = await tx.user.update({
    where: { id: input.userId },
    data: {
      walletBalancePaise: { decrement: input.amountPaise },
    },
  });

  const transaction = await tx.walletTransaction.create({
    data: {
      userId: input.userId,
      type: input.type,
      amountPaise: -input.amountPaise,
      balanceAfterPaise: updatedUser.walletBalancePaise,
      description: input.description,
      reason: input.reason,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      idempotencyKey: input.idempotencyKey,
    },
  });

  return { transaction, user: updatedUser, alreadyProcessed: false };
}

export async function creditWallet(input: WalletMutationInput) {
  return prisma.$transaction((tx) => creditWalletTx(tx, input));
}

export async function debitWallet(input: WalletMutationInput) {
  return prisma.$transaction((tx) => debitWalletTx(tx, input));
}

export async function computeDailySubscriptionSpendPaise(userId: string): Promise<number> {
  const subs = await prisma.subscription.findMany({
    where: { userId, status: 'ACTIVE' },
    include: { product: true },
  });

  let dailyAvgPaise = 0;
  for (const sub of subs) {
    const perDelivery = sub.product.pricePaise * sub.quantity;
    if (sub.frequency === 'DAILY') {
      dailyAvgPaise += perDelivery;
    } else if (sub.frequency === 'ALTERNATE_DAYS') {
      dailyAvgPaise += Math.ceil(perDelivery / 2);
    } else if (sub.frequency === 'WEEKDAYS') {
      let days = 5;
      try {
        const parsed = sub.weekdays ? JSON.parse(sub.weekdays) : [];
        if (Array.isArray(parsed) && parsed.length > 0) {
          days = parsed.length;
        }
      } catch {
        days = 5;
      }
      dailyAvgPaise += Math.ceil((perDelivery * days) / 7);
    }
  }
  return dailyAvgPaise;
}

export async function getWalletSummary(userId: string) {
  const [user, settings, dailySpendPaise, transactions] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    getAppSettings(),
    computeDailySubscriptionSpendPaise(userId),
    prisma.walletTransaction.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
  ]);

  const thresholdDays = settings.lowBalanceDaysThreshold;
  const requiredForThresholdPaise = dailySpendPaise * thresholdDays;
  const lowBalanceWarning =
    dailySpendPaise > 0 && user.walletBalancePaise < requiredForThresholdPaise;
  const daysRemaining =
    dailySpendPaise > 0 ? Math.floor(user.walletBalancePaise / dailySpendPaise) : null;

  return {
    balancePaise: user.walletBalancePaise,
    dailySpendPaise,
    thresholdDays,
    requiredForThresholdPaise,
    daysRemaining,
    lowBalanceWarning,
    warningMessage: lowBalanceWarning
      ? `Low wallet balance: covers ${daysRemaining ?? 0} day(s) of your subscription (less than ${thresholdDays} days). Recharge soon to avoid skipped deliveries.`
      : null,
    transactions,
  };
}
