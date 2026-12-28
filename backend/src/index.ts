import { validateHeatingMode } from './lib/heatingPolicy';
import { configureHttp, browserOrigin } from './lib/httpPolicy';
import { shopRouter, legacyGuard } from './routes/shop';
import { initializeShop, syncShop } from './lib/shop';
import { restoreKiosk } from './lib/donetickKiosk';
import { startTaskStatistics } from './lib/taskStatistics';
import { startRollover } from './jobs/donetickRollover';
import dotenv from 'dotenv';
dotenv.config();

import { controlRouter } from './routes/heatingControl';
import { heatingRouter, allowHA } from './routes/heating';
import express from 'express';
import cors from 'cors';
import { pool } from './db/pool';
import { assertRuntime } from './db/roles';
import { usersRouter } from './routes/users';
import { donetickRouter } from './routes/donetick';
import { tasksRouter } from './routes/tasks';
import { timetableRouter } from './routes/timetable';
import { pointsRouter, userPointsRouter } from './routes/points';
import { rewardsRouter } from './routes/rewards';
import { configRouter } from './routes/config';
import { birthdaysRouter } from './routes/birthdays';
import { authRouter } from './routes/auth';
import { weatherRouter } from './widgets/weather';
import { startSchoolDays } from './lib/schoolDays';
import { caldavRouter, startSchoolCalendar } from './widgets/caldav';
import { norishRouter } from './widgets/norish';
import { immichRouter } from './widgets/immich';
import { wasteRouter, fetchAndStoreWasteEvents } from './widgets/waste';
import { birthdaysWidgetRouter } from './widgets/contacts';
import { homeassistantRouter } from './widgets/homeassistant';
import { appliancesRouter } from './widgets/appliances';
import { startDailyTaskCron, ensureTodayTasksGenerated } from './jobs/generateDailyTasks';
import { startWasteCron } from './jobs/refreshWaste';
import { fetchAndStoreContactBirthdays } from './widgets/contacts';
import { startContactsCron } from './jobs/refreshContacts';
import { sseHandler } from './sse';

const app = express();
const PORT = process.env.PORT ?? 3001;

const production = process.env.NODE_ENV === 'production';
configureHttp(app, undefined, production);
if (production && (!process.env.JWT_SECRET?.trim() || !process.env.DATABASE_URL))
  throw Error('Missing production configuration');
if (production) validateHeatingMode(process.env);
if (process.env.NODE_ENV === 'production' && !process.env.TRUSTED_PROXY_IP)
  throw new Error('Production requires the direct Traefik peer IP');

app.use(cors({ origin: browserOrigin() }));
app.use('/api/smarthome/v1/heating', heatingRouter());
app.use('/api', controlRouter());
app.use(express.json({ limit: '10mb', inflate: false }));

// SSE — vor compression und anderen Middlewares registrieren
app.get('/api/events', sseHandler);

app.use('/api/donetick/shop', shopRouter);
app.use('/api', legacyGuard);
app.use('/api/users', usersRouter);
app.use('/api/users/:id/points', userPointsRouter);
app.use('/api/donetick', donetickRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/timetable', timetableRouter);
app.use('/api/points', pointsRouter);
app.use('/api/rewards', rewardsRouter);
app.use('/api/config', configRouter);
app.use('/api/birthdays', birthdaysRouter);
app.use('/api/auth', authRouter);
app.use('/api/widgets/weather', weatherRouter);
app.use('/api/widgets/calendar', caldavRouter);
app.use('/api/widgets/meals', norishRouter);
app.use('/api/widgets/immich', immichRouter);
app.use('/api/widgets/waste', wasteRouter);
app.use('/api/widgets/birthdays', birthdaysWidgetRouter);
app.use('/api/widgets/homeassistant', allowHA, homeassistantRouter);
app.use('/api/widgets/appliances', appliancesRouter);

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1 FROM public.users LIMIT 0');
  } catch {
    return res.sendStatus(503);
  }
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

async function start(): Promise<void> {
  try {
    await assertRuntime(pool);
    await startSchoolDays();
    startSchoolCalendar();
    await initializeShop();
    void syncShop();
    setInterval(() => void syncShop(), 60000).unref();

    // Catch-up generation on startup — covers the case where the 00:05 cron
    // was missed (container down, deployment, DB hiccup). Idempotent and
    // memoised, so safe even if today's instances already exist.
    try {
      await ensureTodayTasksGenerated();
    } catch (err) {
      console.error('Initial task generation failed (non-fatal):', err);
    }

    // Initialer Waste-Fetch beim Start — füllt external_events beim ersten Deploy.
    // Danach übernimmt der Cronjob. Non-fatal: Server startet auch ohne Netzwerk.
    fetchAndStoreWasteEvents().catch(err =>
      console.error('[waste] Initial fetch failed (non-fatal):', err),
    );

    // Initialer Kontakte-Sync beim Start — füllt birthdays beim ersten Deploy.
    // Danach übernimmt der Cronjob. Non-fatal: Server startet auch ohne CardDAV.
    fetchAndStoreContactBirthdays().catch(err =>
      console.error('[contacts] Initial fetch failed (non-fatal):', err),
    );

    startDailyTaskCron();
    if (process.env.DONETICK_ENABLED==='true'){
      await restoreKiosk().catch(()=>console.warn('Donetick kiosk unavailable'));
      await startRollover().catch(()=>console.warn('Donetick rollover unavailable'));
      startTaskStatistics();
    }
    startWasteCron();
    startContactsCron();

    const server = app.listen(PORT, () => {
      console.log(`Family Organizer backend running on port ${PORT}`);
    });
    server.headersTimeout = 15000;
    server.requestTimeout = 60000;
  } catch (err) {
    console.error('Startup failed. Check role, migrations and configuration.', (err as {code?:string})?.code);
    process.exit(1);
  }
}

start();