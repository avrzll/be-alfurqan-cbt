import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { DB_CONFIG } from './pool.js';
import { createInitialSeedData } from './initialSeedData.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.resolve(__dirname, '../../sql/schema.sql');

export async function initializeDatabaseSchema() {
	const schemaSql = fs.readFileSync(schemaPath, 'utf8');
	const rootConn = await mysql.createConnection({
		host: DB_CONFIG.host,
		port: DB_CONFIG.port,
		user: DB_CONFIG.user,
		password: DB_CONFIG.password,
		multipleStatements: true
	});
	try {
		await rootConn.query(schemaSql);
	} finally {
		await rootConn.end();
	}
}

export async function seedDatabase(conn, forceReset = false) {
	const [[countRow]] = await conn.query('SELECT COUNT(*) AS cnt FROM users');
	if (!forceReset && Number(countRow.cnt) > 0) {
		return { seeded: false, reason: 'already_populated' };
	}

	const data = createInitialSeedData();
	await conn.beginTransaction();
	try {
		if (forceReset) {
			await conn.query('SET FOREIGN_KEY_CHECKS = 0');
			const tables = [
				'attempt_timers',
				'exam_session_tokens',
				'student_answers',
				'exam_attempts',
				'question_matching_pairs',
				'question_options',
				'questions',
				'exams',
				'students',
				'teacher_subjects',
				'teachers',
				'subjects',
				'classes',
				'users'
			];
			for (const t of tables) {
				await conn.query(`TRUNCATE TABLE \`${t}\``);
			}
			await conn.query('SET FOREIGN_KEY_CHECKS = 1');
		}

		for (const u of data.users) {
			await conn.query(
				'INSERT INTO users (id, username, password, role, created_at) VALUES (?, ?, ?, ?, ?)',
				[u.id, u.username, u.password, u.role, u.created_at]
			);
		}
		for (const c of data.classes) {
			await conn.query('INSERT INTO classes (id, class_name) VALUES (?, ?)', [c.id, c.class_name]);
		}
		for (const s of data.subjects) {
			await conn.query(
				'INSERT INTO subjects (id, subject_name, is_compulsory) VALUES (?, ?, ?)',
				[s.id, s.subject_name, s.is_compulsory ? 1 : 0]
			);
		}
		for (const t of data.teachers) {
			await conn.query(
				'INSERT INTO teachers (niy, user_id, full_name, teacher_type, homeroom_class_id) VALUES (?, ?, ?, ?, ?)',
				[t.niy, t.user_id, t.full_name, t.teacher_type, t.homeroom_class_id]
			);
		}
		for (const ts of data.teacher_subjects) {
			await conn.query(
				'INSERT INTO teacher_subjects (id, teacher_niy, subject_id) VALUES (?, ?, ?)',
				[ts.id, ts.teacher_niy, ts.subject_id]
			);
		}
		for (const st of data.students) {
			await conn.query(
				'INSERT INTO students (nisn, user_id, nis, full_name, class_id) VALUES (?, ?, ?, ?, ?)',
				[st.nisn, st.user_id, st.nis, st.full_name, st.class_id]
			);
		}
		for (const e of data.exams) {
			await conn.query(
				'INSERT INTO exams (id, subject_id, class_id, created_by_niy, title, duration_minutes, start_time, end_time, remedial_enabled, remedial_kkm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
				[
					e.id,
					e.subject_id,
					e.class_id,
					e.created_by_niy,
					e.title,
					e.duration_minutes,
					e.start_time,
					e.end_time,
					e.remedial_enabled ? 1 : 0,
					e.remedial_kkm ?? 75
				]
			);
		}
		for (const q of data.questions) {
			await conn.query(
				'INSERT INTO questions (id, exam_id, question_type, question_text, points, media_json, essay_rubric, allow_photo_answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				[
					q.id,
					q.exam_id,
					q.question_type,
					q.question_text,
					q.points,
					q.media ? JSON.stringify(q.media) : null,
					q.essay_rubric ?? null,
					q.allow_photo_answer ? 1 : 0
				]
			);
		}
		for (const o of data.question_options) {
			await conn.query(
				'INSERT INTO question_options (id, question_id, option_text, option_image_json, is_correct) VALUES (?, ?, ?, ?, ?)',
				[o.id, o.question_id, o.option_text, o.option_image ? JSON.stringify(o.option_image) : null, o.is_correct ? 1 : 0]
			);
		}
		for (const p of data.question_matching_pairs) {
			await conn.query(
				'INSERT INTO question_matching_pairs (id, question_id, left_statement, left_image_json, right_statement, right_image_json) VALUES (?, ?, ?, ?, ?, ?)',
				[
					p.id,
					p.question_id,
					p.left_statement,
					p.left_image ? JSON.stringify(p.left_image) : null,
					p.right_statement,
					p.right_image ? JSON.stringify(p.right_image) : null
				]
			);
		}
		for (const a of data.exam_attempts) {
			await conn.query(
				'INSERT INTO exam_attempts (id, exam_id, student_nisn, started_at, submitted_at, total_score, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
				[a.id, a.exam_id, a.student_nisn, a.started_at, a.submitted_at, a.total_score, a.status]
			);
		}
		for (const ans of data.student_answers) {
			await conn.query(
				'INSERT INTO student_answers (id, attempt_id, question_id, selected_option_id, matching_pair_id, selected_right_pair_id, essay_text, answer_photo_json, score_earned) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
				[
					ans.id,
					ans.attempt_id,
					ans.question_id,
					ans.selected_option_id,
					ans.matching_pair_id,
					ans.selected_right_pair_id,
					ans.essay_text ?? null,
					ans.answer_photo ? JSON.stringify(ans.answer_photo) : null,
					ans.score_earned
				]
			);
		}
		for (const tok of data.exam_session_tokens) {
			await conn.query(
				'INSERT INTO exam_session_tokens (exam_id, token, is_active, activated_at) VALUES (?, ?, ?, ?)',
				[tok.exam_id, tok.token, tok.is_active ? 1 : 0, tok.activated_at]
			);
		}
		for (const [attemptId, sec] of Object.entries(data.attempt_timers)) {
			await conn.query(
				'INSERT INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, ?)',
				[Number(attemptId), Number(sec)]
			);
		}

		await conn.commit();
		return { seeded: true };
	} catch (err) {
		await conn.rollback();
		throw err;
	}
}

export async function ensureDbReady(pool) {
	await initializeDatabaseSchema();
	const conn = await pool.getConnection();
	try {
		return await seedDatabase(conn, false);
	} finally {
		conn.release();
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	import('./pool.js').then(async ({ pool }) => {
		try {
			const res = await ensureDbReady(pool);
			console.log('Database initialized:', res);
			await pool.end();
			process.exit(0);
		} catch (err) {
			console.error('Failed to initialize database:', err);
			process.exit(1);
		}
	});
}
