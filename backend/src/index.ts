import 'dotenv/config';
import { createApp } from './app';
import { getAppSettings } from './services/settingsService';
import { ensureDeliveriesGeneratedForDate } from './services/scheduleService';
import { addDaysIST, getISTDateString } from './utils/istTime';

const PORT = Number(process.env.PORT || 4000);

async function bootstrap() {
  await getAppSettings();
  const todayIST = getISTDateString();
  await ensureDeliveriesGeneratedForDate(todayIST);
  await ensureDeliveriesGeneratedForDate(addDaysIST(todayIST, 1));

  const app = createApp();
  app.listen(PORT, () => {
    console.log(`WorliDairyApp backend listening on http://localhost:${PORT} (IST: ${todayIST})`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start WorliDairyApp backend:', err);
  process.exit(1);
});
