import { prisma } from '../src/lib/prisma';

export async function resetTestDb() {
  await prisma.offlineSyncLog.deleteMany();
  await prisma.complaint.deleteMany();
  await prisma.milestoneAward.deleteMany();
  await prisma.offerRedemption.deleteMany();
  await prisma.razorpayOrder.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.deliveryItem.deleteMany();
  await prisma.delivery.deleteMany();
  await prisma.oneTimeAddon.deleteMany();
  await prisma.subscriptionOverride.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.offer.deleteMany();
  await prisma.product.deleteMany();
  await prisma.user.deleteMany();

  await prisma.appSettings.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      orderCutoffTime: '20:00',
      riderLockoutTime: '07:00',
      lowBalanceDaysThreshold: 2,
    },
    update: {
      orderCutoffTime: '20:00',
      riderLockoutTime: '07:00',
      lowBalanceDaysThreshold: 2,
    },
  });
}
