import { prisma } from '../lib/prisma';
import { parseTimeHHMM } from '../utils/istTime';

export async function getAppSettings() {
  let settings = await prisma.appSettings.findUnique({ where: { id: 1 } });
  if (!settings) {
    settings = await prisma.appSettings.create({
      data: {
        id: 1,
        orderCutoffTime: '20:00',
        riderLockoutTime: '07:00',
        lowBalanceDaysThreshold: 2,
      },
    });
  }
  return settings;
}

export async function updateAppSettings(input: {
  orderCutoffTime?: string;
  riderLockoutTime?: string;
  lowBalanceDaysThreshold?: number;
}) {
  if (input.orderCutoffTime !== undefined) {
    parseTimeHHMM(input.orderCutoffTime);
  }
  if (input.riderLockoutTime !== undefined) {
    parseTimeHHMM(input.riderLockoutTime);
  }
  if (
    input.lowBalanceDaysThreshold !== undefined &&
    (!Number.isInteger(input.lowBalanceDaysThreshold) || input.lowBalanceDaysThreshold < 1)
  ) {
    throw new Error('lowBalanceDaysThreshold must be a positive integer');
  }

  await getAppSettings();
  return prisma.appSettings.update({
    where: { id: 1 },
    data: {
      ...(input.orderCutoffTime !== undefined ? { orderCutoffTime: input.orderCutoffTime } : {}),
      ...(input.riderLockoutTime !== undefined ? { riderLockoutTime: input.riderLockoutTime } : {}),
      ...(input.lowBalanceDaysThreshold !== undefined
        ? { lowBalanceDaysThreshold: input.lowBalanceDaysThreshold }
        : {}),
    },
  });
}
