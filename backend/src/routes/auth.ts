import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authenticate, signToken } from '../middleware/auth';

export const authRouter = Router();

const MOCK_OTP = () => process.env.MOCK_OTP || '123456';

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

authRouter.post('/request-otp', async (req, res) => {
  const parsed = z.object({ phone: z.string().min(10) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid 10-digit phone number is required' });
    return;
  }

  const phone = normalizePhone(parsed.data.phone);
  if (phone.length < 10) {
    res.status(400).json({ error: 'Phone number must have at least 10 digits' });
    return;
  }

  const user = await prisma.user.findUnique({ where: { phone } });
  res.json({
    success: true,
    phone,
    isExistingUser: Boolean(user),
    role: user?.role ?? 'CONSUMER',
    message: `Mock OTP sent to ${phone}. Use ${MOCK_OTP()} to verify.`,
  });
});

authRouter.post('/verify-otp', async (req, res) => {
  const parsed = z
    .object({
      phone: z.string().min(10),
      otp: z.string().min(4),
      name: z.string().min(1).optional(),
      address: z.string().optional(),
      role: z.enum(['CONSUMER', 'RIDER', 'ADMIN']).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Phone and OTP are required', details: parsed.error.flatten() });
    return;
  }

  if (parsed.data.otp !== MOCK_OTP()) {
    res.status(401).json({ error: `Invalid OTP. Use mock OTP ${MOCK_OTP()}.` });
    return;
  }

  const phone = normalizePhone(parsed.data.phone);
  let user = await prisma.user.findUnique({ where: { phone } });

  if (!user) {
    // Auto-create new consumer account if signing in for the first time
    const defaultRider = await prisma.user.findFirst({
      where: { role: 'RIDER', isActive: true },
      orderBy: { createdAt: 'asc' },
    });

    user = await prisma.user.create({
      data: {
        phone,
        name: parsed.data.name?.trim() || `Customer ${phone.slice(-4)}`,
        role: 'CONSUMER',
        address: parsed.data.address?.trim() || 'Indiranagar, Bengaluru',
        assignedRiderId: defaultRider?.id ?? null,
      },
    });
  }

  if (!user.isActive) {
    res.status(403).json({ error: 'Account is deactivated' });
    return;
  }

  const token = signToken({
    userId: user.id,
    role: user.role as 'CONSUMER' | 'RIDER' | 'ADMIN',
    phone: user.phone,
  });

  res.json({
    token,
    user: {
      id: user.id,
      phone: user.phone,
      email: user.email,
      name: user.name,
      role: user.role,
      address: user.address,
      deliveryInstructions: user.deliveryInstructions,
      walletBalancePaise: user.walletBalancePaise,
      currentStreak: user.currentStreak,
      emptyBottlesDue: user.emptyBottlesDue,
    },
  });
});

authRouter.post('/admin-login', async (req, res) => {
  const parsed = z
    .object({
      email: z.string().email(),
      password: z.string().min(1),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required' });
    return;
  }

  const expectedEmail = (process.env.ADMIN_EMAIL || 'admin@worlidairy.in').toLowerCase();
  const expectedPassword = process.env.ADMIN_PASSWORD || 'admin123';

  if (
    parsed.data.email.trim().toLowerCase() !== expectedEmail ||
    parsed.data.password !== expectedPassword
  ) {
    res.status(401).json({ error: 'Invalid admin credentials' });
    return;
  }

  const admin = await prisma.user.findFirst({
    where: { role: 'ADMIN', isActive: true },
  });

  if (!admin) {
    res.status(404).json({ error: 'Admin user not seeded in database' });
    return;
  }

  const token = signToken({
    userId: admin.id,
    role: 'ADMIN',
    phone: admin.phone,
  });

  res.json({
    token,
    user: {
      id: admin.id,
      phone: admin.phone,
      email: admin.email,
      name: admin.name,
      role: admin.role,
    },
  });
});

authRouter.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: req.authUser!.id },
    select: {
      id: true,
      phone: true,
      email: true,
      name: true,
      role: true,
      address: true,
      latitude: true,
      longitude: true,
      deliveryInstructions: true,
      walletBalancePaise: true,
      currentStreak: true,
      longestStreak: true,
      emptyBottlesDue: true,
    },
  });
  res.json({ user });
});
