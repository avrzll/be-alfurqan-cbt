import { pool } from './pool.js';
import { initializeDatabaseSchema, seedDatabase } from './initDb.js';

try {
	await initializeDatabaseSchema();
	const conn = await pool.getConnection();
	try {
		const res = await seedDatabase(conn, true);
		console.log('Database reset & seeded successfully:', res);
	} finally {
		conn.release();
	}
	await pool.end();
	process.exit(0);
} catch (err) {
	console.error('Seed failed:', err);
	process.exit(1);
}
