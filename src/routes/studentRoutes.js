import express from 'express';
import { loadFullBootstrapPayload } from '../db/hydrate.js';
import { nowSqlTimestamp, pool } from '../db/pool.js';
import { isArabicSubjectName } from './authRoutes.js';

const router = express.Router();
const ANSWER_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

async function recomputeAttemptRawScore(conn, attemptId, examId) {
	const [questions] = await conn.query('SELECT id, points FROM questions WHERE exam_id = ?', [
		examId
	]);
	const [answers] = await conn.query(
		'SELECT question_id, score_earned FROM student_answers WHERE attempt_id = ?',
		[attemptId]
	);

	let sum = 0;
	for (const q of questions) {
		const qSum = answers
			.filter((a) => Number(a.question_id) === Number(q.id))
			.reduce((acc, a) => acc + Number(a.score_earned), 0);
		sum += Math.max(0, Math.min(Number(q.points), qSum));
	}
	return Number(sum.toFixed(2));
}

async function startOrGetAttempt(conn, studentNisn, examId) {
	const [[student]] = await conn.query('SELECT * FROM students WHERE nisn = ?', [studentNisn]);
	if (!student) return { ok: false, message: 'Profil siswa tidak ditemukan.' };
	const [[exam]] = await conn.query('SELECT * FROM exams WHERE id = ?', [examId]);
	if (!exam) return { ok: false, message: 'Paket ujian tidak ditemukan.' };
	if (Number(exam.class_id) !== Number(student.class_id)) {
		return { ok: false, message: 'Paket ujian ini bukan untuk kelas Anda.' };
	}

	const [[existing]] = await conn.query(
		'SELECT * FROM exam_attempts WHERE exam_id = ? AND student_nisn = ?',
		[examId, studentNisn]
	);
	if (existing) {
		if (existing.status === 'in_progress') {
			await conn.query(
				'INSERT IGNORE INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, ?)',
				[existing.id, Number(exam.duration_minutes) * 60]
			);
		}
		return {
			ok: true,
			attemptId: Number(existing.id),
			message:
				existing.status === 'submitted'
					? 'Anda telah menyelesaikan ujian ini.'
					: `Melanjutkan sesi ujian "${exam.title}".`
		};
	}

	const [[activeTok]] = await conn.query(
		'SELECT * FROM exam_session_tokens WHERE exam_id = ? AND is_active = 1',
		[examId]
	);
	if (!activeTok) {
		return { ok: false, message: 'Sesi ujian belum diaktifkan oleh Admin/Pengawas.' };
	}

	const [ins] = await conn.query(
		"INSERT INTO exam_attempts (exam_id, student_nisn, started_at, total_score, status) VALUES (?, ?, ?, 0, 'in_progress')",
		[examId, studentNisn, nowSqlTimestamp()]
	);
	const attemptId = ins.insertId;
	await conn.query(
		'INSERT INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, ?) ON DUPLICATE KEY UPDATE remaining_seconds = VALUES(remaining_seconds)',
		[attemptId, Number(exam.duration_minutes) * 60]
	);

	return {
		ok: true,
		attemptId: Number(attemptId),
		message: `Ujian "${exam.title}" dimulai. Selamat mengerjakan!`
	};
}

router.post('/attempts/start', async (req, res) => {
	const { studentNisn, examId } = req.body ?? {};
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const r = await startOrGetAttempt(conn, String(studentNisn ?? ''), Number(examId));
		if (!r.ok) {
			await conn.rollback();
			return res.status(400).json(r);
		}
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ...r, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/attempts/verify-token', async (req, res) => {
	const studentNisn = String(req.body?.studentNisn ?? '').trim();
	const tokenCode = String(req.body?.tokenInput ?? '')
		.trim()
		.toUpperCase();
	if (!/^[A-Z0-9]{6}$/.test(tokenCode)) {
		return res.status(400).json({ ok: false, message: 'Token ujian harus tepat 6 karakter huruf/angka.' });
	}
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[matched]] = await conn.query(
			'SELECT * FROM exam_session_tokens WHERE token = ? AND is_active = 1',
			[tokenCode]
		);
		if (!matched) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: `Token "${tokenCode}" tidak valid atau belum aktif.` });
		}
		const r = await startOrGetAttempt(conn, studentNisn, Number(matched.exam_id));
		if (!r.ok) {
			await conn.rollback();
			return res.status(400).json(r);
		}
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ...r, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/attempts/start-remedial', async (req, res) => {
	const studentNisn = String(req.body?.studentNisn ?? '').trim();
	const examId = Number(req.body?.examId);
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[student]] = await conn.query('SELECT * FROM students WHERE nisn = ?', [studentNisn]);
		if (!student) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Profil siswa tidak ditemukan.' });
		}
		const [[exam]] = await conn.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!exam) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });
		}
		if (!exam.remedial_enabled) {
			await conn.rollback();
			return res.status(400).json({
				ok: false,
				message: 'Guru tidak mengaktifkan sesi remedial untuk paket ujian ini.'
			});
		}

		const [[existing]] = await conn.query(
			'SELECT * FROM exam_attempts WHERE exam_id = ? AND student_nisn = ?',
			[examId, studentNisn]
		);
		if (!existing) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Anda belum menyelesaikan ujian utama pada paket ini.' });
		}
		if (existing.is_remedial_active && existing.status === 'in_progress') {
			await conn.commit();
			const snapshot = await loadFullBootstrapPayload(pool);
			return res.json({ ok: true, attemptId: Number(existing.id), message: `Melanjutkan sesi remedial "${exam.title}".`, snapshot });
		}
		if (existing.status !== 'submitted') {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Selesaikan ujian utama terlebih dahulu sebelum remedial.' });
		}
		if (existing.remedial_taken) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Anda sudah pernah mengikuti sesi remedial untuk paket ujian ini.' });
		}

		const kkm = Number(exam.remedial_kkm ?? 75);
		const firstScore =
			existing.first_attempt_score !== null && existing.first_attempt_score !== undefined
				? Number(existing.first_attempt_score)
				: Number(existing.total_score);

		if (firstScore >= kkm) {
			await conn.rollback();
			return res.status(400).json({
				ok: false,
				message: 'Anda tidak perlu mengikuti remedial karena sudah memenuhi standar ketuntasan.'
			});
		}

		const nowTs = nowSqlTimestamp();
		await conn.query('DELETE FROM student_answers WHERE attempt_id = ?', [existing.id]);
		await conn.query(
			`UPDATE exam_attempts
			 SET status = 'in_progress', started_at = ?, submitted_at = NULL,
			     is_remedial_active = 1, remedial_taken = 1, first_attempt_score = ?,
			     remedial_score = 0, remedial_started_at = ?, remedial_submitted_at = NULL,
			     total_score = ?
			 WHERE id = ?`,
			[nowTs, firstScore, nowTs, firstScore, existing.id]
		);
		await conn.query(
			'INSERT INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, ?) ON DUPLICATE KEY UPDATE remaining_seconds = VALUES(remaining_seconds)',
			[existing.id, Number(exam.duration_minutes) * 60]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			attemptId: Number(existing.id),
			message: `Sesi remedial "${exam.title}" dimulai. Kerjakan dengan teliti!`,
			snapshot
		});
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.put('/attempts/:attemptId/answers/:questionId', async (req, res) => {
	const attemptId = Number(req.params.attemptId);
	const questionId = Number(req.params.questionId);
	const payload = req.body ?? {};

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[attempt]] = await conn.query('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
		if (!attempt) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Sesi ujian tidak ditemukan.' });
		}
		if (attempt.status !== 'in_progress') {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Ujian sudah dikumpulkan, jawaban tidak dapat diubah.' });
		}
		const [[question]] = await conn.query(
			'SELECT * FROM questions WHERE id = ? AND exam_id = ?',
			[questionId, attempt.exam_id]
		);
		if (!question) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Butir soal tidak ditemukan pada paket ujian ini.' });
		}

		const [[exam]] = await conn.query('SELECT subject_id FROM exams WHERE id = ?', [attempt.exam_id]);
		const [[subject]] = await conn.query('SELECT subject_name FROM subjects WHERE id = ?', [
			exam?.subject_id
		]);
		const isArabic = isArabicSubjectName(subject?.subject_name);

		if (question.question_type === 'essay' && payload.answer_photo) {
			if (!isArabic || !question.allow_photo_answer) {
				await conn.rollback();
				return res.status(403).json({
					ok: false,
					message: 'Unggahan foto jawaban hanya tersedia khusus untuk soal Bahasa Arab.'
				});
			}
			if (
				!(Number(payload.answer_photo.size_bytes) > 0) ||
				Number(payload.answer_photo.size_bytes) > ANSWER_PHOTO_MAX_BYTES
			) {
				await conn.rollback();
				return res.status(400).json({
					ok: false,
					message: 'Ukuran foto jawaban melebihi batas maksimal 2 MB.'
				});
			}
		}

		await conn.query('DELETE FROM student_answers WHERE attempt_id = ? AND question_id = ?', [
			attemptId,
			questionId
		]);

		if (question.question_type === 'multiple_choice') {
			const selectedId = payload.selected_option_id ?? null;
			if (selectedId !== null) {
				const [[opt]] = await conn.query(
					'SELECT * FROM question_options WHERE id = ? AND question_id = ?',
					[selectedId, questionId]
				);
				if (opt) {
					await conn.query(
						'INSERT INTO student_answers (attempt_id, question_id, selected_option_id, score_earned) VALUES (?, ?, ?, ?)',
						[attemptId, questionId, opt.id, opt.is_correct ? Number(question.points) : 0]
					);
				}
			}
		} else if (question.question_type === 'multiple_response') {
			const [qOpts] = await conn.query('SELECT * FROM question_options WHERE question_id = ?', [
				questionId
			]);
			const correctTotal = Math.max(1, qOpts.filter((o) => Boolean(o.is_correct)).length);
			const unit = Number((Number(question.points) / correctTotal).toFixed(2));
			const selectedIds = Array.from(new Set((payload.selected_option_ids ?? []).map(Number)));

			for (const optId of selectedIds) {
				const opt = qOpts.find((o) => Number(o.id) === optId);
				if (opt) {
					await conn.query(
						'INSERT INTO student_answers (attempt_id, question_id, selected_option_id, score_earned) VALUES (?, ?, ?, ?)',
						[
							attemptId,
							questionId,
							opt.id,
							opt.is_correct ? unit : -Number((unit / 2).toFixed(2))
						]
					);
				}
			}
		} else if (question.question_type === 'matching') {
			const [pairs] = await conn.query(
				'SELECT * FROM question_matching_pairs WHERE question_id = ?',
				[questionId]
			);
			const unit = Number((Number(question.points) / Math.max(1, pairs.length)).toFixed(2));
			const selections = payload.matching_selections ?? {};
			for (const pair of pairs) {
				const rightId = selections[pair.id] ?? null;
				if (rightId !== null) {
					await conn.query(
						'INSERT INTO student_answers (attempt_id, question_id, matching_pair_id, selected_right_pair_id, score_earned) VALUES (?, ?, ?, ?, ?)',
						[
							attemptId,
							questionId,
							pair.id,
							Number(rightId),
							Number(rightId) === Number(pair.id) ? unit : 0
						]
					);
				}
			}
		} else if (question.question_type === 'essay') {
			const textVal = String(payload.essay_text ?? '');
			const photoVal = payload.answer_photo ?? null;
			if (textVal.trim().length > 0 || photoVal) {
				await conn.query(
					'INSERT INTO student_answers (attempt_id, question_id, essay_text, answer_photo_json, score_earned) VALUES (?, ?, ?, ?, 0)',
					[attemptId, questionId, textVal, photoVal ? JSON.stringify(photoVal) : null]
				);
			}
		}

		const rawScore = await recomputeAttemptRawScore(conn, attemptId, attempt.exam_id);
		if (attempt.remedial_taken) {
			const firstScore = Number(attempt.first_attempt_score ?? 0);
			const best = Math.max(firstScore, rawScore);
			await conn.query(
				'UPDATE exam_attempts SET remedial_score = ?, total_score = ? WHERE id = ?',
				[rawScore, best, attemptId]
			);
		} else {
			await conn.query(
				'UPDATE exam_attempts SET first_attempt_score = ?, total_score = ? WHERE id = ?',
				[rawScore, rawScore, attemptId]
			);
		}

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Jawaban tersimpan.', snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/attempts/:attemptId/submit', async (req, res) => {
	const attemptId = Number(req.params.attemptId);
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[attempt]] = await conn.query('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
		if (!attempt) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Sesi ujian tidak ditemukan.' });
		}
		if (attempt.status === 'submitted') {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Ujian sudah pernah dikumpulkan sebelumnya.' });
		}

		const rawScore = await recomputeAttemptRawScore(conn, attemptId, attempt.exam_id);
		const nowTs = nowSqlTimestamp();

		if (attempt.remedial_taken) {
			const firstScore = Number(attempt.first_attempt_score ?? 0);
			const best = Math.max(firstScore, rawScore);
			await conn.query(
				"UPDATE exam_attempts SET status = 'submitted', submitted_at = ?, is_remedial_active = 0, remedial_submitted_at = ?, remedial_score = ?, total_score = ? WHERE id = ?",
				[nowTs, nowTs, rawScore, best, attemptId]
			);
		} else {
			await conn.query(
				"UPDATE exam_attempts SET status = 'submitted', submitted_at = ?, first_attempt_score = ?, total_score = ? WHERE id = ?",
				[nowTs, rawScore, rawScore, attemptId]
			);
		}

		await conn.query(
			'INSERT INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, 0) ON DUPLICATE KEY UPDATE remaining_seconds = 0',
			[attemptId]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: attempt.remedial_taken
				? 'Ujian remedial berhasil dikumpulkan. Nilai terbaik Anda tercatat oleh sistem.'
				: 'Ujian berhasil dikumpulkan. Jawaban Anda telah terekam dengan aman.',
			snapshot
		});
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

export default router;
