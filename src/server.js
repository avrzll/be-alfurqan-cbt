import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import { loadFullBootstrapPayload } from './db/hydrate.js';
import { ensureDbReady } from './db/initDb.js';
import { pool } from './db/pool.js';
import adminRoutes from './routes/adminRoutes.js';
import authRoutes from './routes/authRoutes.js';
import studentRoutes from './routes/studentRoutes.js';
import teacherRoutes from './routes/teacherRoutes.js';

dotenv.config();

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');

app.use(
	cors({
		origin: true,
		credentials: true
	})
);
app.use(express.json({ limit: '25mb' }));

app.get('/api/health', async (_req, res) => {
	try {
		await pool.query('SELECT 1');
		res.json({ ok: true, database: 'connected' });
	} catch (err) {
		res.status(500).json({ ok: false, message: err.message });
	}
});

app.get('/api/bootstrap', async (_req, res) => {
	try {
		const payload = await loadFullBootstrapPayload(pool);
		res.json({ ok: true, ...payload });
	} catch (err) {
		console.error('Bootstrap error:', err);
		res.status(500).json({ ok: false, message: err.message });
	}
});

app.use('/api/auth', authRoutes);
app.use('/api', adminRoutes);
app.use('/api', teacherRoutes);
app.use('/api/student', studentRoutes);

app.use('/api', (_req, res) => {
	res.status(404).json({ ok: false, message: 'Endpoint API tidak ditemukan.' });
});

app.use((err, _req, res, _next) => {
	console.error('[API Error]', err);
	res.status(err?.status || 500).json({
		ok: false,
		message: err?.message || 'Terjadi kesalahan internal server.'
	});
});

async function startServer() {
	const initResult = await ensureDbReady(pool);
	console.log('[DB] MySQL ready:', initResult);

	app.listen(PORT, HOST, () => {
		console.log(`[API] Express server listening on http://${HOST}:${PORT}`);
	});
}

startServer().catch((err) => {
	console.error('[FATAL] Failed to start Express backend:', err);
	process.exit(1);
});
