import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { signToken } from '../src/middleware/auth';
import { addDaysIST, getISTDateString } from '../src/utils/istTime';
import { ensureDeliveriesGeneratedForDate } from '../src/services/scheduleService';
import { LockoutError, markDeliveryAction } from '../src/services/deliveryService';
import { resetTestDb } from './testHelpers';

describe('Single Source of Truth, Offline Sync & Server Lockout Integration', () => {
  const app = createApp();
  let consumerToken = '';
  let riderToken = '';
  let adminToken = '';
  let consumerId = '';
  let riderId = '';
  let milkId = '';
  let curdId = '';
  let subId = '';

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetTestDb();

    const admin = await prisma.user.create({
      data: {
        phone: '9876543299',
        email: 'admin@worlidairy.in',
        name: 'Admin',
        role: 'ADMIN',
      },
    });
    const rider = await prisma.user.create({
      data: {
        phone: '9876543220',
        name: 'Rider 1',
        role: 'RIDER',
      },
    });
    const consumer = await prisma.user.create({
      data: {
        phone: '9876543210',
        name: 'Ananya',
        role: 'CONSUMER',
        address: 'Indiranagar, Bengaluru',
        walletBalancePaise: 50000, // ₹500
        assignedRiderId: rider.id,
        routeOrder: 1,
      },
    });

    const milk = await prisma.product.create({
      data: {
        name: 'Fresh Cow Milk',
        unit: '500 ml',
        pricePaise: 6000,
        category: 'MILK',
        usesGlassBottle: true,
      },
    });
    const curd = await prisma.product.create({
      data: {
        name: 'Farm Fresh Curd',
        unit: '400 g',
        pricePaise: 5500,
        category: 'CURD',
      },
    });

    const todayIST = getISTDateString();
    const sub = await prisma.subscription.create({
      data: {
        userId: consumer.id,
        productId: milk.id,
        quantity: 2,
        frequency: 'DAILY',
        startDate: addDaysIST(todayIST, -5),
        status: 'ACTIVE',
      },
    });

    consumerId = consumer.id;
    riderId = rider.id;
    milkId = milk.id;
    curdId = curd.id;
    subId = sub.id;

    consumerToken = signToken({ userId: consumer.id, role: 'CONSUMER', phone: consumer.phone });
    riderToken = signToken({ userId: rider.id, role: 'RIDER', phone: rider.phone });
    adminToken = signToken({ userId: admin.id, role: 'ADMIN', phone: admin.phone });
  });

  it('propagates consumer skip & add-on to admin demand sheet and rider route (single source of truth)', async () => {
    const todayIST = getISTDateString();
    const tomorrowIST = addDaysIST(todayIST, 1);

    // Ensure cutoff is late enough (23:59) so this test is deterministic at any hour of the day
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '23:59' },
    });

    // 1. Before skip: tomorrow's demand AND rider tomorrow route have 2x Fresh Cow Milk
    const [demandBefore, riderBefore] = await Promise.all([
      request(app)
        .get(`/api/admin/demand?date=${tomorrowIST}`)
        .set('Authorization', `Bearer ${adminToken}`),
      request(app)
        .get(`/api/rider/route?date=${tomorrowIST}`)
        .set('Authorization', `Bearer ${riderToken}`),
    ]);
    expect(demandBefore.status).toBe(200);
    expect(demandBefore.body.items[0].totalQty).toBe(2);
    expect(riderBefore.status).toBe(200);
    expect(riderBefore.body.isPreview).toBe(true);
    expect(riderBefore.body.stops).toHaveLength(1);
    expect(riderBefore.body.loadSummary[0].totalQuantity).toBe(2);

    // 2. Consumer skips tomorrow
    const skipRes = await request(app)
      .post(`/api/consumer/subscriptions/${subId}/skip`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ deliveryDate: tomorrowIST, action: 'SKIP' });
    expect(skipRes.status).toBe(200);
    expect(skipRes.body.delivery.status).toBe('SKIPPED');

    // 3. Admin demand sheet AND Rider tomorrow route now both have 0 stops / 0 milk!
    const [demandAfterSkip, riderAfterSkip] = await Promise.all([
      request(app)
        .get(`/api/admin/demand?date=${tomorrowIST}`)
        .set('Authorization', `Bearer ${adminToken}`),
      request(app)
        .get(`/api/rider/route?date=${tomorrowIST}`)
        .set('Authorization', `Bearer ${riderToken}`),
    ]);
    expect(demandAfterSkip.status).toBe(200);
    expect(demandAfterSkip.body.items).toHaveLength(0);
    expect(demandAfterSkip.body.activeStopsCount).toBe(0);
    expect(riderAfterSkip.status).toBe(200);
    expect(riderAfterSkip.body.stops).toHaveLength(0);
    expect(riderAfterSkip.body.loadSummary).toHaveLength(0);

    // 4. Consumer adds 1 extra curd for tomorrow -> reappears on demand sheet
    const addonRes = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ productId: curdId, quantity: 1, deliveryDate: tomorrowIST });
    expect(addonRes.status).toBe(201);

    const demandWithAddon = await request(app)
      .get(`/api/admin/demand?date=${tomorrowIST}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(demandWithAddon.status).toBe(200);
    expect(demandWithAddon.body.items).toHaveLength(1);
    expect(demandWithAddon.body.items[0].productName).toBe('Farm Fresh Curd');
    expect(demandWithAddon.body.items[0].totalQty).toBe(1);
  });

  it('preserves tomorrow locked quantity when consumer changes quantity after cutoff', async () => {
    const todayIST = getISTDateString();
    const tomorrowIST = addDaysIST(todayIST, 1);
    const dayAfterIST = addDaysIST(todayIST, 2);

    // Ensure tomorrow starts at 2 packs, then simulate post-cutoff (cutoff 00:00)
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59' },
    });
    await ensureDeliveriesGeneratedForDate(tomorrowIST);

    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '00:00' },
    });

    const patchRes = await request(app)
      .patch(`/api/consumer/subscriptions/${subId}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ quantity: 4 });
    expect(patchRes.status).toBe(200);

    const demandTomorrow = await request(app)
      .get(`/api/admin/demand?date=${tomorrowIST}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const demandDayAfter = await request(app)
      .get(`/api/admin/demand?date=${dayAfterIST}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(demandTomorrow.body.items[0].totalQty).toBe(2);
    expect(demandDayAfter.body.items[0].totalQty).toBe(4);
  });

  it('prevents double-charging when rider syncs the same offline delivery action twice', async () => {
    const todayIST = getISTDateString();
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '23:59' },
    });

    await ensureDeliveriesGeneratedForDate(todayIST);
    const routeRes = await request(app)
      .get('/api/rider/route')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(routeRes.status).toBe(200);
    expect(routeRes.body.stops).toHaveLength(1);
    const deliveryId = routeRes.body.stops[0].id;

    // Sync offline action twice (same key + second attempt with different key)
    const syncPayload = {
      actions: [
        {
          deliveryId,
          action: 'DELIVERED',
          proofLat: 12.9716,
          proofLng: 77.6412,
          idempotencyKey: 'offline-sync-key-101',
          clientTimestamp: new Date().toISOString(),
        },
      ],
    };

    const sync1 = await request(app)
      .post('/api/rider/sync')
      .set('Authorization', `Bearer ${riderToken}`)
      .send(syncPayload);
    expect(sync1.status).toBe(200);
    expect(sync1.body.results[0].status).toBe('ACCEPTED');

    const sync2 = await request(app)
      .post('/api/rider/sync')
      .set('Authorization', `Bearer ${riderToken}`)
      .send(syncPayload);
    expect(sync2.status).toBe(200);
    expect(sync2.body.results[0].duplicate).toBe(true);

    // Even a new idempotency key on the already-delivered stop must not charge again
    const sync3 = await request(app)
      .post('/api/rider/sync')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        actions: [
          {
            ...syncPayload.actions[0],
            idempotencyKey: 'offline-sync-key-102',
          },
        ],
      });
    expect(sync3.status).toBe(200);
    expect(sync3.body.results[0].duplicate).toBe(true);

    // Customer started with ₹500 (50000), 2x ₹60 = ₹120 (12000) deducted ONLY ONCE -> ₹380 (38000)
    const updatedCustomer = await prisma.user.findUniqueOrThrow({ where: { id: consumerId } });
    expect(updatedCustomer.walletBalancePaise).toBe(38000);
  });

  it('rejects offline delivery synced after 7:00 AM IST lockout even if clientTimestamp says 6:55 AM', async () => {
    const dateIST = '2026-12-08';
    const beforeLockoutNow = new Date('2026-12-08T01:25:00.000Z'); // 06:55 IST
    const afterLockoutNow = new Date('2026-12-08T01:50:00.000Z'); // 07:20 IST

    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '20:00', riderLockoutTime: '07:00' },
    });

    // Materialize delivery for 2026-12-08
    const delivery = await prisma.delivery.create({
      data: {
        deliveryDate: dateIST,
        customerId: consumerId,
        riderId,
        routeOrder: 1,
        status: 'PENDING',
        totalAmountPaise: 12000,
      },
    });
    await prisma.deliveryItem.create({
      data: {
        deliveryId: delivery.id,
        productId: milkId,
        productName: 'Fresh Cow Milk',
        productUnit: '500 ml',
        quantity: 2,
        unitPricePaise: 6000,
        lineTotalPaise: 12000,
        sourceType: 'SUBSCRIPTION',
      },
    });

    // Attempt sync at 07:20 IST with spoofed/offline clientTimestamp 06:55 IST -> rejected on server
    await expect(
      markDeliveryAction({
        deliveryId: delivery.id,
        riderId,
        action: 'DELIVERED',
        proofLat: 12.9716,
        proofLng: 77.6412,
        idempotencyKey: 'late-offline-sync-1',
        clientTimestamp: beforeLockoutNow.toISOString(),
        now: afterLockoutNow,
      })
    ).rejects.toThrowError(LockoutError);

    // Stop must become NOT_DELIVERED with "missed delivery window" and customer NOT charged
    const updatedDelivery = await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(updatedDelivery.status).toBe('NOT_DELIVERED');
    expect(updatedDelivery.notDeliveredReason).toBe('missed delivery window');
    expect(updatedDelivery.charged).toBe(false);

    const customer = await prisma.user.findUniqueOrThrow({ where: { id: consumerId } });
    expect(customer.walletBalancePaise).toBe(50000);
  });

  it('allows admin to extend riderLockoutTime and reopen missed-window stops for daytime testing', async () => {
    const todayIST = getISTDateString();
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '00:00' },
    });

    await ensureDeliveriesGeneratedForDate(todayIST);
    const lockedRoute = await request(app)
      .get('/api/rider/route')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(lockedRoute.status).toBe(200);
    expect(lockedRoute.body.isLockedOut).toBe(true);
    expect(lockedRoute.body.stops[0].status).toBe('NOT_DELIVERED');
    expect(lockedRoute.body.stops[0].notDeliveredReason).toBe('missed delivery window');

    // Admin extends lockout to 23:59 and reopens missed stops
    const reopenRes = await request(app)
      .patch('/api/admin/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ riderLockoutTime: '23:59', reopenMissedToday: true });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.reopenedCount).toBe(1);

    const openRoute = await request(app)
      .get('/api/rider/route')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(openRoute.body.isLockedOut).toBe(false);
    expect(openRoute.body.stops[0].status).toBe('PENDING');

    const markRes = await request(app)
      .post(`/api/rider/deliveries/${openRoute.body.stops[0].id}/action`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        action: 'DELIVERED',
        proofLat: 12.9716,
        proofLng: 77.6412,
        idempotencyKey: 'reopen-mark-1',
      });
    expect(markRes.status).toBe(200);
    expect(markRes.body.delivery.status).toBe('DELIVERED');

    const customerAfter = await prisma.user.findUniqueOrThrow({ where: { id: consumerId } });
    expect(customerAfter.walletBalancePaise).toBe(38000);
  });

  it('rejects out-of-stock bookings and enforces stockQty and maxOrderQty limits across subscriptions and add-ons', async () => {
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '07:00' },
    });
    const tomorrowIST = getISTDateString(new Date(Date.now() + 86_400_000));

    // Create an out-of-stock product and a low-stock product via admin API
    const oosRes = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Spiced Chaas Test',
        unit: '500 ml',
        pricePaise: 3500,
        category: 'BUTTERMILK',
        stockQty: 0,
        maxOrderQty: 6,
      });
    expect(oosRes.status).toBe(201);
    const oosProductId = oosRes.body.product.id as string;

    const lowRes = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bilona Ghee Test',
        unit: '500 ml',
        pricePaise: 65000,
        category: 'GHEE',
        stockQty: 3,
        maxOrderQty: 5,
      });
    expect(lowRes.status).toBe(201);
    const lowProductId = lowRes.body.product.id as string;

    // 1. Cannot subscribe or book one-time add-on for out-of-stock product
    const oosSub = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: oosProductId,
        quantity: 1,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(oosSub.status).toBe(400);
    expect(oosSub.body.error).toMatch(/out of stock/i);

    const oosAddon = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: oosProductId,
        quantity: 1,
        deliveryDate: tomorrowIST,
      });
    expect(oosAddon.status).toBe(400);
    expect(oosAddon.body.error).toMatch(/out of stock/i);

    // 2. Cannot subscribe with quantity > available stockQty (3)
    const overSub = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: lowProductId,
        quantity: 4,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(overSub.status).toBe(400);
    expect(overSub.body.error).toMatch(/Only 3 unit\(s\)/i);

    // 3. Valid subscription with qty 2 succeeds, then updating qty to 4 fails
    const validSub = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: lowProductId,
        quantity: 2,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(validSub.status).toBe(201);

    const overPatch = await request(app)
      .patch(`/api/consumer/subscriptions/${validSub.body.subscription.id}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ quantity: 4 });
    expect(overPatch.status).toBe(400);
    expect(overPatch.body.error).toMatch(/Only 3 unit\(s\)/i);

    // 4. Add-ons check cumulative quantity on the same delivery date (2 succeeds, +2 rejects because 2+2 > 3)
    const addon1 = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: lowProductId,
        quantity: 2,
        deliveryDate: tomorrowIST,
      });
    expect(addon1.status).toBe(201);

    const addon2 = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: lowProductId,
        quantity: 2,
        deliveryDate: tomorrowIST,
      });
    expect(addon2.status).toBe(400);
    expect(addon2.body.error).toMatch(/already booked 2 unit\(s\)/i);
  });

  it('prevents duplicate non-cancelled subscriptions for the same product and allows re-subscribing after cancel', async () => {
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '07:00' },
    });
    const tomorrowIST = getISTDateString(new Date(Date.now() + 86_400_000));

    const prodRes = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'A2 Cultured Ghee Unique Test',
        unit: '250 ml',
        pricePaise: 32000,
        category: 'GHEE',
        stockQty: 20,
        maxOrderQty: 5,
      });
    expect(prodRes.status).toBe(201);
    const prodId = prodRes.body.product.id as string;

    // 1. First subscription succeeds
    const first = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: prodId,
        quantity: 1,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(first.status).toBe(201);
    const firstId = first.body.subscription.id as string;

    // 2. Second active subscription for same product is rejected with 409
    const duplicate = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: prodId,
        quantity: 2,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatch(/already have an active subscription/i);

    // 3. Cancel the first subscription, then re-subscribing succeeds
    const cancelRes = await request(app)
      .patch(`/api/consumer/subscriptions/${firstId}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ status: 'CANCELLED' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.subscription.status).toBe('CANCELLED');

    const resub = await request(app)
      .post('/api/consumer/subscriptions')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: prodId,
        quantity: 2,
        frequency: 'DAILY',
        startDate: tomorrowIST,
      });
    expect(resub.status).toBe(201);
  });

  it('supports one-time add-on removal, rejects invalid weekday updates, and preserves post-cutoff locked tomorrow delivery on cancel', async () => {
    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '23:59', riderLockoutTime: '07:00' },
    });
    const tomorrowIST = getISTDateString(new Date(Date.now() + 86_400_000));
    const dayAfterIST = getISTDateString(new Date(Date.now() + 2 * 86_400_000));

    // 1. Book add-on for day-after-tomorrow -> remove it -> double-delete returns 400
    const addonRes = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: curdId,
        quantity: 1,
        deliveryDate: dayAfterIST,
      });
    expect(addonRes.status).toBe(201);
    const addonId = addonRes.body.addon.id as string;

    const del1 = await request(app)
      .delete(`/api/consumer/addons/${addonId}`)
      .set('Authorization', `Bearer ${consumerToken}`);
    expect(del1.status).toBe(200);
    expect(del1.body.message).toMatch(/Removed/i);

    const del2 = await request(app)
      .delete(`/api/consumer/addons/${addonId}`)
      .set('Authorization', `Bearer ${consumerToken}`);
    expect(del2.status).toBe(400);
    expect(del2.body.error).toMatch(/already been removed/i);

    // 2. Book add-on for tomorrow before cutoff, then close cutoff (00:00) -> delete must fail
    const tmwAddon = await request(app)
      .post('/api/consumer/addons')
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({
        productId: curdId,
        quantity: 1,
        deliveryDate: tomorrowIST,
      });
    expect(tmwAddon.status).toBe(201);

    await prisma.appSettings.update({
      where: { id: 1 },
      data: { orderCutoffTime: '00:00' },
    });

    const lateDel = await request(app)
      .delete(`/api/consumer/addons/${tmwAddon.body.addon.id}`)
      .set('Authorization', `Bearer ${consumerToken}`);
    expect(lateDel.status).toBe(400);
    expect(lateDel.body.error).toMatch(/cutoff/i);

    // 3. Rejects updating a subscription to WEEKDAYS with empty weekdays[]
    const badFreq = await request(app)
      .patch(`/api/consumer/subscriptions/${subId}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ frequency: 'WEEKDAYS', weekdays: [] });
    expect(badFreq.status).toBe(400);
    expect(badFreq.body.error).toMatch(/weekday/i);

    // 4. Cancelling subscription after cutoff preserves tomorrow's locked delivery even across GET /consumer/home,
    // and further updates to cancelled subscription return 400.
    const homeBeforeCancel = await request(app)
      .get('/api/consumer/home')
      .set('Authorization', `Bearer ${consumerToken}`);
    expect(homeBeforeCancel.status).toBe(200);
    expect(homeBeforeCancel.body.tomorrowDelivery?.items?.length).toBeGreaterThan(0);
    expect(Array.isArray(homeBeforeCancel.body.addons)).toBe(true);

    const cancelAfterCutoff = await request(app)
      .patch(`/api/consumer/subscriptions/${subId}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ status: 'CANCELLED' });
    expect(cancelAfterCutoff.status).toBe(200);

    const homeAfterCancel = await request(app)
      .get('/api/consumer/home')
      .set('Authorization', `Bearer ${consumerToken}`);
    expect(homeAfterCancel.status).toBe(200);
    expect(homeAfterCancel.body.tomorrowDelivery?.items?.length).toBeGreaterThan(0);

    const updateCancelled = await request(app)
      .patch(`/api/consumer/subscriptions/${subId}`)
      .set('Authorization', `Bearer ${consumerToken}`)
      .send({ quantity: 2 });
    expect(updateCancelled.status).toBe(400);
    expect(updateCancelled.body.error).toMatch(/cancelled/i);
  });
});
