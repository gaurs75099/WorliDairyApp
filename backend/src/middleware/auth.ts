import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma';

export interface AuthPayload {
  userId: string;
  role: 'CONSUMER' | 'RIDER' | 'ADMIN';
  phone: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: {
        id: string;
        role: 'CONSUMER' | 'RIDER' | 'ADMIN';
        phone: string;
        name: string;
      };
    }
  }
}

function getJwtSecret(): string {
  return process.env.JWT_SECRET || 'worli-dairy-dev-jwt-secret-2026';
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '14d' });
}

export function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, getJwtSecret()) as AuthPayload;
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = verifyToken(token);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, role: true, phone: true, name: true, isActive: true },
    });
    if (!user || !user.isActive) {
      res.status(401).json({ error: 'User account not found or inactive' });
      return;
    }

    req.authUser = {
      id: user.id,
      role: user.role as 'CONSUMER' | 'RIDER' | 'ADMIN',
      phone: user.phone,
      name: user.name,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...roles: Array<'CONSUMER' | 'RIDER' | 'ADMIN'>) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: `Forbidden: requires role ${roles.join(' or ')}` });
      return;
    }
    next();
  };
}
