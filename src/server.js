import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

function resolveFrontendDir() {
	const candidates = [
		process.env.FRONTEND_DIR ? path.resolve(process.env.FRONTEND_DIR) : null,
		path.resolve(__dirname, '../public'),
		path.resolve(__dirname, '../../fe-alfurqan-cbt/build')
	].filter(Boolean);

	for (const dir of candidates) {
		if (fs.existsSync(path.join(dir, 'index.html'))) {
			return dir;
		}
	}
	return null;
}

function getLanUrls(port) {
	const urls = [];
	const nets = os.networkInterfaces();
	for (const entries of Object.values(nets)) {
		for (const item of entries ?? []) {
			if (item.family === 'IPv4' && !item.internal) {
				urls.push(`http://${item.address}:${port}`);
			}
		}
	}
	return urls;
}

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

const frontendDir = resolveFrontendDir();
if (frontendDir) {
	app.use(
		express.static(frontendDir, {
			extensions: ['html'],
			index: 'index.html',
			redirect: false
		})
	);
	app.get('*', (req, res, next) => {
		if (req.path.startsWith('/api')) return next();

		const cleanPath = req.path.replace(/\/+$/, '') || '/';
		if (req.path !== '/' && req.path.endsWith('/')) {
			const htmlCandidate = path.join(frontendDir, `${cleanPath}.html`);
			if (fs.existsSync(htmlCandidate)) {
				const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
				return res.redirect(302, `${cleanPath}${qs}`);
			}
		}

		if (cleanPath.startsWith('/_app/') || /\.[a-z0-9]{1,8}$/i.test(cleanPath)) {
			return res.status(404).end();
		}

		const htmlCandidate = path.join(frontendDir, `${cleanPath}.html`);
		if (fs.existsSync(htmlCandidate)) {
			return res.sendFile(htmlCandidate);
		}
		return res.sendFile(path.join(frontendDir, 'index.html'));
	});
}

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
		console.log(`[SERVER] AL-FURQAN CBT aktif di http://localhost:${PORT}`);
		if (frontendDir) {
			console.log(`[WEB] Frontend statis dilayani dari: ${frontendDir}`);
		}
		const lanUrls = getLanUrls(PORT);
		for (const url of lanUrls) {
			console.log(`[LAN] Akses dari perangkat lain: ${url}`);
		}
	});
}

startServer().catch((err) => {
	console.error('[FATAL] Failed to start Express backend:', err);
	process.exit(1);
});
