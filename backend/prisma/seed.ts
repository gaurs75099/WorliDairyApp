import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { addDaysIST, getISTDateString } from '../src/utils/istTime';
import { ensureDeliveriesGeneratedForDate } from '../src/services/scheduleService';

async function seed() {
  console.log('Seeding WorliDairyApp database...');

  const todayIST = getISTDateString();
  const tomorrowIST = addDaysIST(todayIST, 1);

  // 1. Clear existing transactional/seed data in dependency order for clean idempotency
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

  // 2. AppSettings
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

  // 3. 8 Dairy Products
  const productData = [
    {
      name: 'Fresh Cow Milk',
      unit: '500 ml',
      pricePaise: 6000,
      category: 'MILK',
      description: 'Farm-fresh A1/A2 farm cow milk delivered chilled before 7 AM.',
      usesGlassBottle: true,
      stockQty: 80,
      maxOrderQty: 10,
    },
    {
      name: 'A2 Gir Cow Milk',
      unit: '500 ml',
      pricePaise: 8500,
      category: 'MILK',
      description: 'Single-origin Gir cow A2 milk in returnable glass bottle.',
      usesGlassBottle: true,
      stockQty: 50,
      maxOrderQty: 8,
    },
    {
      name: 'Creamy Buffalo Milk',
      unit: '500 ml',
      pricePaise: 6500,
      category: 'MILK',
      description: 'Rich, thick buffalo milk ideal for curd and filter coffee.',
      usesGlassBottle: true,
      stockQty: 45,
      maxOrderQty: 8,
    },
    {
      name: 'Farm Fresh Curd',
      unit: '400 g',
      pricePaise: 5500,
      category: 'CURD',
      description: 'Thick, probiotic clay-pot style curd set fresh overnight.',
      usesGlassBottle: false,
      stockQty: 30,
      maxOrderQty: 6,
    },
    {
      name: 'Malai Paneer',
      unit: '200 g',
      pricePaise: 9500,
      category: 'PANEER',
      description: 'Soft, preservative-free cottage cheese pressed every morning.',
      usesGlassBottle: false,
      stockQty: 25,
      maxOrderQty: 5,
    },
    {
      name: 'Bilona Cow Ghee',
      unit: '500 ml',
      pricePaise: 65000,
      category: 'GHEE',
      description: 'Slow-churned cultured cow ghee made via traditional bilona method.',
      usesGlassBottle: true,
      stockQty: 3,
      maxOrderQty: 2,
    },
    {
      name: 'Cultured White Butter',
      unit: '250 g',
      pricePaise: 16000,
      category: 'BUTTER',
      description: 'Unsalted fresh makkhan churned from cultured cream.',
      usesGlassBottle: false,
      stockQty: 4,
      maxOrderQty: 3,
    },
    {
      name: 'Spiced Buttermilk',
      unit: '500 ml',
      pricePaise: 3500,
      category: 'BUTTERMILK',
      description: 'Refreshing chaas tempered with roasted jeera and curry leaves.',
      usesGlassBottle: true,
      stockQty: 0,
      maxOrderQty: 6,
    },
  ];

  const products = [];
  for (const p of productData) {
    products.push(await prisma.product.create({ data: p }));
  }

  const cowMilk = products[0];
  const a2Milk = products[1];
  const buffaloMilk = products[2];
  const curd = products[3];
  const paneer = products[4];

  // 4. Admin & 2 Riders
  const admin = await prisma.user.create({
    data: {
      phone: '9876543299',
      email: 'admin@worlidairy.in',
      name: 'Dairy Ops Admin',
      role: 'ADMIN',
      address: 'Worli Dairy Hub, Indiranagar 100ft Rd, Bengaluru',
    },
  });

  const rider1 = await prisma.user.create({
    data: {
      phone: '9876543220',
      name: 'Ramesh Gowda',
      role: 'RIDER',
      address: 'Indiranagar & Koramangala Zone A Hub',
    },
  });

  const rider2 = await prisma.user.create({
    data: {
      phone: '9876543221',
      name: 'Suresh Naik',
      role: 'RIDER',
      address: 'HSR & Jayanagar Zone B Hub',
    },
  });

  // 5. 20 Customers (including exact demo accounts for submission table)
  const customerSpecs = [
    {
      phone: '9876543210',
      name: 'Ananya Sharma',
      address: 'Flat 302, Palm Grove Apt, 12th Main Indiranagar, Bengaluru',
      latitude: 12.9716,
      longitude: 77.6412,
      deliveryInstructions: 'Hang the bag on the gate; do not ring bell.',
      walletBalancePaise: 85000, // ₹850
      currentStreak: 6,
      longestStreak: 6,
      lastStreakDate: addDaysIST(todayIST, -1),
      emptyBottlesDue: 2,
      assignedRiderId: rider1.id,
      routeOrder: 1,
      subProduct: cowMilk.id,
      subQty: 2,
      subFreq: 'DAILY',
      hasHistory: true,
    },
    {
      phone: '9876543211',
      name: 'Vikram Menon',
      address: 'House 14, 4th Cross Defence Colony, Indiranagar, Bengaluru',
      latitude: 12.9762,
      longitude: 77.645,
      deliveryInstructions: 'Leave at the doorstep near shoe rack.',
      walletBalancePaise: 0,
      currentStreak: 0,
      longestStreak: 0,
      lastStreakDate: null,
      emptyBottlesDue: 0,
      assignedRiderId: rider1.id,
      routeOrder: 2,
      subProduct: null, // New account with no subscription
      subQty: 0,
      subFreq: 'DAILY',
      hasHistory: false,
    },
  ];

  const neighborhoods = [
    ['Karthik Rao', '80ft Road, Indiranagar, Bengaluru', 12.9784, 77.6408, 'Ring the bell once'],
    ['Meera Nair', '3rd Block, Koramangala, Bengaluru', 12.9279, 77.6271, 'Leave inside milk box'],
    ['Arjun Reddy', '6th Block, Koramangala, Bengaluru', 12.9388, 77.622, 'Hang bag on gate hook'],
    ['Priya Iyer', '1st Stage, Indiranagar, Bengaluru', 12.9815, 77.6382, 'Leave at the door'],
    ['Siddharth Joshi', 'Domlur Layout, Bengaluru', 12.9609, 77.6387, 'Call security if gate locked'],
    ['Divya Kulkarni', 'HAL 2nd Stage, Bengaluru', 12.9702, 77.6481, 'Leave on balcony bench'],
    ['Rohan Deshmukh', 'Ulsoor Lake View, Bengaluru', 12.9817, 77.6285, 'Ring bell and leave at door'],
    ['Sneha Hegde', 'EJIPURA Main Rd, Bengaluru', 12.9432, 77.6266, 'Hang on main grill'],
    ['Nikhil Bhat', 'HSR Sector 1, Bengaluru', 12.9121, 77.6446, 'Leave near elevator lobby'],
    ['Kavya Shetty', 'HSR Sector 2, Bengaluru', 12.9081, 77.6476, 'Do not ring bell'],
    ['Pranav Verma', 'HSR Sector 4, Bengaluru', 12.9148, 77.6389, 'Leave inside shoe cabinet'],
    ['Aditi Patil', 'Jayanagar 4th Block, Bengaluru', 12.925, 77.5938, 'Hang bag on gate'],
    ['Manish Gupta', 'Jayanagar 9th Block, Bengaluru', 12.9182, 77.5912, 'Ring the bell twice'],
    ['Nandini Rao', 'JP Nagar 2nd Phase, Bengaluru', 12.9102, 77.5858, 'Leave at main door'],
    ['Varun Krishnan', 'BTM 2nd Stage, Bengaluru', 12.9166, 77.6101, 'Leave with watchman'],
    ['Pooja Bansal', 'Bellandur Gate, Bengaluru', 12.927, 77.6748, 'Hang on door handle'],
    ['Harish Gowda', 'Madiwala Market Rd, Bengaluru', 12.9226, 77.6174, 'Leave at porch'],
    ['Deepa Krishnan', 'Wilson Garden, Bengaluru', 12.9481, 77.597, 'Ring bell once'],
  ] as const;

  neighborhoods.forEach(([name, address, lat, lng, instr], idx) => {
    const phone = String(9876543230 + idx);
    const riderId = idx < 8 ? rider1.id : rider2.id;
    const routeOrder = idx < 8 ? idx + 3 : idx - 7;
    const productChoices = [cowMilk.id, a2Milk.id, buffaloMilk.id, curd.id, paneer.id];
    const subProduct = productChoices[idx % productChoices.length];
    const isLowBalance = idx === 2 || idx === 10;
    const walletBalancePaise = isLowBalance ? 8000 : 45000 + (idx % 5) * 15000;
    const streak = isLowBalance ? 0 : 3 + (idx % 5);

    customerSpecs.push({
      phone,
      name,
      address,
      latitude: lat,
      longitude: lng,
      deliveryInstructions: instr,
      walletBalancePaise,
      currentStreak: streak,
      longestStreak: streak,
      lastStreakDate: streak > 0 ? addDaysIST(todayIST, -1) : null,
      emptyBottlesDue: idx % 3,
      assignedRiderId: riderId,
      routeOrder,
      subProduct,
      subQty: idx % 4 === 0 ? 2 : 1,
      subFreq: idx % 5 === 0 ? 'ALTERNATE_DAYS' : 'DAILY',
      hasHistory: true,
    });
  });

  const createdCustomers = [];
  for (const spec of customerSpecs) {
    const user = await prisma.user.create({
      data: {
        phone: spec.phone,
        name: spec.name,
        role: 'CONSUMER',
        address: spec.address,
        latitude: spec.latitude,
        longitude: spec.longitude,
        deliveryInstructions: spec.deliveryInstructions,
        walletBalancePaise: spec.walletBalancePaise,
        currentStreak: spec.currentStreak,
        longestStreak: spec.longestStreak,
        lastStreakDate: spec.lastStreakDate,
        emptyBottlesDue: spec.emptyBottlesDue,
        assignedRiderId: spec.assignedRiderId,
        routeOrder: spec.routeOrder,
      },
    });
    createdCustomers.push({ user, spec });

    if (spec.subProduct) {
      // Vacation pause example on customer idx 5 (tomorrow..+3 days)
      const isVacationCustomer = spec.phone === '9876543233';
      await prisma.subscription.create({
        data: {
          userId: user.id,
          productId: spec.subProduct,
          quantity: spec.subQty,
          frequency: spec.subFreq,
          startDate: addDaysIST(todayIST, -10),
          status: 'ACTIVE',
          pauseStartDate: isVacationCustomer ? addDaysIST(todayIST, 2) : null,
          pauseEndDate: isVacationCustomer ? addDaysIST(todayIST, 5) : null,
        },
      });
    }
  }

  // Add an active 1-time curd add-on for Ananya (9876543210) for tomorrow
  const ananya = createdCustomers[0].user;
  await prisma.oneTimeAddon.create({
    data: {
      userId: ananya.id,
      productId: curd.id,
      deliveryDate: tomorrowIST,
      quantity: 1,
      status: 'ACTIVE',
    },
  });

  // 6. Seed Offers
  const offerStart = addDaysIST(todayIST, -15);
  const offerEnd = addDaysIST(todayIST, 45);

  await prisma.offer.createMany({
    data: [
      {
        code: 'MILK1',
        title: 'First 7 Days Milk at ₹1',
        description: 'New subscribers get 1 pack of milk per day at ₹1 for the first 7 deliveries.',
        type: 'NEW_SUBSCRIBER_MILK_1_RUPEE',
        valuePaise: 100, // ₹1
        minAmountPaise: 0,
        durationDays: 7,
        eligibility: 'NEW_SUBSCRIBER',
        startDate: offerStart,
        endDate: offerEnd,
        usageLimitPerCustomer: 7,
        isActive: true,
      },
      {
        code: 'BONUS100',
        title: '₹100 Bonus on ₹2,000 Recharge',
        description: 'Get ₹100 instant bonus credit on any wallet recharge of ₹2,000 or more.',
        type: 'RECHARGE_BONUS',
        valuePaise: 10000,
        minAmountPaise: 200000,
        durationDays: 30,
        eligibility: 'ALL',
        startDate: offerStart,
        endDate: offerEnd,
        usageLimitPerCustomer: 3,
        isActive: true,
      },
      {
        code: 'PREPAID2',
        title: '2 Free Days on ₹1,800 Prepaid',
        description: 'Recharge ₹1,800+ and unlock ₹120 bonus credit (2 free days of Cow Milk).',
        type: 'PREPAID_FREE_DAYS',
        valuePaise: 12000,
        minAmountPaise: 180000,
        durationDays: 30,
        eligibility: 'ALL',
        startDate: offerStart,
        endDate: offerEnd,
        usageLimitPerCustomer: 2,
        isActive: true,
      },
    ],
  });

  // 7. 7 Days of Delivery History (today-7 .. today-1)
  const productById = new Map(products.map((p) => [p.id, p]));
  for (const { user, spec } of createdCustomers) {
    if (!spec.hasHistory || !spec.subProduct) continue;
    const prod = productById.get(spec.subProduct)!;
    const amount = prod.pricePaise * spec.subQty;

    // Initial recharge wallet transaction
    await prisma.walletTransaction.create({
      data: {
        userId: user.id,
        type: 'CREDIT',
        amountPaise: spec.walletBalancePaise + amount * 6,
        balanceAfterPaise: spec.walletBalancePaise + amount * 6,
        description: 'Initial wallet recharge via Razorpay UPI',
        referenceType: 'SEED',
        idempotencyKey: `seed-credit:${user.id}`,
        createdAt: new Date(Date.now() - 8 * 86_400_000),
      },
    });

    let runningBalance = spec.walletBalancePaise + amount * 6;

    for (let d = 7; d >= 1; d--) {
      const dateStr = addDaysIST(todayIST, -d);
      // Make day-7 skipped for Ananya so her streak is 6 days (days -6..-1) and calendar shows SKIPPED + DELIVERED
      const isAnanyaDay7 = user.phone === '9876543210' && d === 7;
      const isOtherMissed = user.phone !== '9876543210' && d === 4 && spec.routeOrder % 5 === 0;

      const status = isAnanyaDay7 ? 'SKIPPED' : isOtherMissed ? 'NOT_DELIVERED' : 'DELIVERED';
      const charged = status === 'DELIVERED';

      const delivery = await prisma.delivery.create({
        data: {
          deliveryDate: dateStr,
          customerId: user.id,
          riderId: spec.assignedRiderId,
          routeOrder: spec.routeOrder,
          status,
          notDeliveredReason: status === 'NOT_DELIVERED' ? 'gate locked' : null,
          totalAmountPaise: status === 'SKIPPED' ? 0 : amount,
          charged,
          proofLat: status === 'DELIVERED' ? spec.latitude : null,
          proofLng: status === 'DELIVERED' ? spec.longitude : null,
          deliveredAt: status === 'DELIVERED' ? new Date(Date.now() - d * 86_400_000) : null,
        },
      });

      if (status !== 'SKIPPED') {
        await prisma.deliveryItem.create({
          data: {
            deliveryId: delivery.id,
            productId: prod.id,
            productName: prod.name,
            productUnit: prod.unit,
            quantity: spec.subQty,
            unitPricePaise: prod.pricePaise,
            lineTotalPaise: amount,
            sourceType: 'SUBSCRIPTION',
          },
        });
      }

      if (charged) {
        runningBalance = Math.max(0, runningBalance - amount);
        await prisma.walletTransaction.create({
          data: {
            userId: user.id,
            type: 'DEBIT',
            amountPaise: -amount,
            balanceAfterPaise: runningBalance,
            description: `Morning delivery (${dateStr}): ${spec.subQty}x ${prod.name}`,
            referenceType: 'DELIVERY',
            referenceId: delivery.id,
            idempotencyKey: `seed-debit:${delivery.id}`,
            createdAt: new Date(Date.now() - d * 86_400_000),
          },
        });
      }
    }
  }

  // 8. Materialize Today's & Tomorrow's Routes and Demand Sheet
  await ensureDeliveriesGeneratedForDate(todayIST);
  await ensureDeliveriesGeneratedForDate(tomorrowIST);

  // 9. Sample Complaints for Admin Queue
  await prisma.complaint.createMany({
    data: [
      {
        userId: createdCustomers[2].user.id,
        category: 'LEAKED',
        description: 'Milk pouch had a tiny pinhole leak near the seal this morning.',
        status: 'OPEN',
      },
      {
        userId: createdCustomers[3].user.id,
        category: 'MISSED_DELIVERY',
        description: 'Gate was open after 6:15 AM, please check with rider.',
        status: 'OPEN',
      },
    ],
  });

  console.log('Seed completed successfully!');
  console.log(`- Admin: ${admin.email} / admin123 (phone ${admin.phone})`);
  console.log(`- Rider 1: ${rider1.phone} (${rider1.name})`);
  console.log(`- Rider 2: ${rider2.phone} (${rider2.name})`);
  console.log(`- Consumer (Active): 9876543210 (OTP 123456)`);
  console.log(`- Consumer (New): 9876543211 (OTP 123456)`);
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
