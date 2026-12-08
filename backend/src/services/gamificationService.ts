import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { addDaysIST } from '../utils/istTime';
import { creditWalletTx } from './walletService';

export const MILESTONE_CONFIG = [
  {
    days: 7,
    badgeName: '7-Day Fresh Start',
    rewardType: 'WALLET_CREDIT' as const,
    rewardValuePaise: 2500, // ₹25 wallet credit
    rewardDescription: '₹25 wallet bonus credit for 7 consecutive deliveries',
  },
  {
    days: 30,
    badgeName: '30-Day Dairy Loyalist',
    rewardType: 'FREE_ADDON' as const,
    rewardValuePaise: 5500, // Free Curd (₹55 value)
    rewardDescription: 'Free Farm Fresh Curd (400g) scheduled as a reward add-on',
  },
  {
    days: 90,
    badgeName: '90-Day Golden Patron',
    rewardType: 'WALLET_CREDIT' as const,
    rewardValuePaise: 15000, // ₹150 wallet credit
    rewardDescription: '₹150 wallet bonus credit for 90 consecutive deliveries',
  },
];

/**
 * Updates delivery streak and awards milestone badges/rewards atomically inside a transaction.
 * Vacation pauses preserve the streak without resetting it to 0 because SKIPPED days never call breakStreak.
 */
export async function processDeliveryStreakAndMilestonesTx(
  tx: Prisma.TransactionClient,
  userId: string,
  deliveryDateIST: string
) {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });

  // Avoid incrementing twice on the same deliveryDate
  if (user.lastStreakDate === deliveryDateIST) {
    return {
      currentStreak: user.currentStreak,
      longestStreak: user.longestStreak,
      newlyAwardedMilestones: [],
    };
  }

  const nextStreak = user.currentStreak + 1;
  const longestStreak = Math.max(user.longestStreak, nextStreak);

  await tx.user.update({
    where: { id: userId },
    data: {
      currentStreak: nextStreak,
      longestStreak,
      lastStreakDate: deliveryDateIST,
    },
  });

  const newlyAwardedMilestones = [];

  for (const milestone of MILESTONE_CONFIG) {
    if (nextStreak < milestone.days) continue;

    const existing = await tx.milestoneAward.findUnique({
      where: {
        userId_milestoneDays: {
          userId,
          milestoneDays: milestone.days,
        },
      },
    });
    if (existing) continue;

    const award = await tx.milestoneAward.create({
      data: {
        userId,
        milestoneDays: milestone.days,
        badgeName: milestone.badgeName,
        rewardType: milestone.rewardType,
        rewardValuePaise: milestone.rewardValuePaise,
        rewardDescription: milestone.rewardDescription,
      },
    });

    if (milestone.rewardType === 'WALLET_CREDIT') {
      await creditWalletTx(tx, {
        userId,
        amountPaise: milestone.rewardValuePaise,
        type: 'MILESTONE_REWARD',
        description: `Milestone Reward: ${milestone.badgeName} (${milestone.days}-day streak)`,
        referenceType: 'MILESTONE',
        referenceId: award.id,
        idempotencyKey: `milestone-reward:${userId}:${milestone.days}`,
      });
    } else if (milestone.rewardType === 'FREE_ADDON') {
      // Schedule a free curd add-on for day+2 (safe after any cutoff)
      const curdProduct = await tx.product.findFirst({
        where: { category: 'CURD', isActive: true },
        orderBy: { pricePaise: 'asc' },
      });
      if (curdProduct) {
        const rewardDate = addDaysIST(deliveryDateIST, 2);
        await tx.oneTimeAddon.create({
          data: {
            userId,
            productId: curdProduct.id,
            deliveryDate: rewardDate,
            quantity: 1,
            isFreeReward: true,
            status: 'ACTIVE',
          },
        });
      }
    }

    newlyAwardedMilestones.push(award);
  }

  return {
    currentStreak: nextStreak,
    longestStreak,
    newlyAwardedMilestones,
  };
}

export async function breakStreakTx(tx: Prisma.TransactionClient, userId: string) {
  return tx.user.update({
    where: { id: userId },
    data: { currentStreak: 0 },
  });
}

export async function getGamificationSummary(userId: string) {
  const [user, awards] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    prisma.milestoneAward.findMany({
      where: { userId },
      orderBy: { milestoneDays: 'asc' },
    }),
  ]);

  const awardedDays = new Set(awards.map((a) => a.milestoneDays));
  const nextMilestone = MILESTONE_CONFIG.find((m) => !awardedDays.has(m.days)) ?? null;

  return {
    currentStreak: user.currentStreak,
    longestStreak: user.longestStreak,
    lastStreakDate: user.lastStreakDate,
    awards,
    milestones: MILESTONE_CONFIG.map((m) => ({
      ...m,
      achieved: awardedDays.has(m.days),
      progressDays: Math.min(user.currentStreak, m.days),
    })),
    nextMilestone,
  };
}
