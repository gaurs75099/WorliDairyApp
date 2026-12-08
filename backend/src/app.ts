import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { authRouter } from './routes/auth';
import { consumerRouter } from './routes/consumer';
import { riderRouter } from './routes/rider';
import { adminRouter } from './routes/admin';
import { getISTDateString, getISTTimeHHMM } from './utils/istTime';

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'worli-dairy-backend',
      istDate: getISTDateString(),
      istTime: getISTTimeHHMM(),
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api', consumerRouter);
  app.use('/api', riderRouter);
  app.use('/api', adminRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    const statusCode =
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      typeof (err as { statusCode?: number }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 500) {
      console.error('[API Error]', err);
    }
    res.status(statusCode).json({ error: message });
  });

  return app;
}
