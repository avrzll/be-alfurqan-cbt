import express from 'express';
import { loadFullBootstrapPayload } from '../db/hydrate.js';
import { nowSqlTimestamp, pool } from '../db/pool.js';
import { isArabicSubjectName } from './authRoutes.js';

const router = express.Router();

const MEDIA_MAX_BYTES = {
	image: 2 * 1024 * 1024,
	audio: 3 * 1024 * 1024,
	video: 5 * 1024 * 1024
};

function validateChoiceImage(img) {
	if (!img) return null;
	if (img.type && img.type !== 'image') {
		return 'Lampiran pilihan jawaban hanya mendukung format gambar.';
	}
	if (!(Number(img.size_bytes) > 0) || Number(img.size_bytes) > MEDIA_MAX_BYTES.image) {
		return 'Ukuran gambar pilihan jawaban melebihi batas maksimal 2 MB.';
	}
	return null;
}

function validateQuestionMedia(media) {
	if (!media) return null;
	const max = MEDIA_MAX_BYTES[media.type];
	if (!max) return 'Jenis lampiran media soal tidak didukung.';
	if (!(Number(media.size_bytes) > 0) || Number(media.size_bytes) > max) {
		return `Ukuran lampiran ${media.type} melebihi batas maksimal.`;
	}
	return null;
}

async function checkTeacherExamPermission(conn, teacherNiy, subjectId, classId) {
	const [[teacher]] = await conn.query('SELECT * FROM teachers WHERE niy = ?', [teacherNiy]);
	if (!teacher) return { ok: false, reason: 'Profil guru tidak ditemukan.' };
	const [[subject]] = await conn.query('SELECT * FROM subjects WHERE id = ?', [subjectId]);
	if (!subject) return { ok: false, reason: 'Mata pelajaran tidak ditemukan.' };
	const [[cls]] = await conn.query('SELECT * FROM classes WHERE id = ?', [classId]);
	if (!cls) return { ok: false, reason: 'Kelas tujuan tidak ditemukan.' };

	const [[taught]] = await conn.query(
		'SELECT id FROM teacher_subjects WHERE teacher_niy = ? AND subject_id = ?',
		[teacherNiy, subjectId]
	);
	if (taught) return { ok: true };

	if (teacher.teacher_type === 'homeroom_teacher') {
		if (!subject.is_compulsory) {
			return {
				ok: false,
				reason: `Mapel "${subject.subject_name}" bukan Mapel Wajib dan tidak terdaftar di penugasan Guru Mapel Anda.`
			};
		}
		if (Number(teacher.homeroom_class_id) !== Number(classId)) {
			return {
				ok: false,
				reason: `Mapel Wajib "${subject.subject_name}" di luar penugasan Guru Mapel hanya dapat dibuat untuk kelas perwalian Anda.`
			};
		}
		return { ok: true };
	}

	return { ok: false, reason: `Anda tidak mengampu mata pelajaran "${subject.subject_name}".` };
}

function validateQuestionPayload(payload, subjectName) {
	if (!String(payload.question_text ?? '').trim()) {
		return 'Teks pertanyaan tidak boleh kosong.';
	}
	if (!(Number(payload.points) > 0)) {
		return 'Bobot poin soal harus lebih dari 0.';
	}
	if (payload.media) {
		const mErr = validateQuestionMedia(payload.media);
		if (mErr) return mErr;
	}
	if (payload.allow_photo_answer && payload.question_type !== 'essay') {
		return 'Opsi jawaban foto hanya tersedia pada soal tipe Uraian (Essay).';
	}
	if (payload.allow_photo_answer && !isArabicSubjectName(subjectName)) {
		return 'Opsi unggahan foto jawaban hanya tersedia khusus untuk mata pelajaran Bahasa Arab.';
	}

	if (payload.question_type === 'multiple_choice' || payload.question_type === 'multiple_response') {
		const opts = Array.isArray(payload.options) ? payload.options : [];
		for (const o of opts) {
			const cErr = validateChoiceImage(o.option_image);
			if (cErr) return cErr;
		}
		const clean = opts.filter(
			(o) => String(o.option_text ?? '').trim().length > 0 || Boolean(o.option_image?.data_url)
		);
		if (clean.length < 2) {
			return 'Minimal harus terdapat 2 opsi jawaban (teks atau gambar).';
		}
		const correctCount = clean.filter((o) => o.is_correct).length;
		if (payload.question_type === 'multiple_choice' && correctCount !== 1) {
			return 'Pilihan Ganda harus memiliki tepat 1 kunci jawaban benar.';
		}
		if (payload.question_type === 'multiple_response' && correctCount < 1) {
			return 'Pilih minimal 1 pernyataan benar pada Pilihan Ganda Kompleks.';
		}
	} else if (payload.question_type === 'matching') {
		const pairs = Array.isArray(payload.matching_pairs) ? payload.matching_pairs : [];
		for (const p of pairs) {
			const lErr = validateChoiceImage(p.left_image);
			if (lErr) return lErr;
			const rErr = validateChoiceImage(p.right_image);
			if (rErr) return rErr;
		}
		const clean = pairs.filter(
			(p) =>
				(String(p.left_statement ?? '').trim().length > 0 || Boolean(p.left_image?.data_url)) &&
				(String(p.right_statement ?? '').trim().length > 0 || Boolean(p.right_image?.data_url))
		);
		if (clean.length < 2) {
			return 'Soal Menjodohkan minimal memiliki 2 pasangan kiri & kanan (teks atau gambar).';
		}
	}
	return null;
}

async function insertSingleQuestion(conn, teacherNiy, payload) {
	const [[exam]] = await conn.query('SELECT * FROM exams WHERE id = ?', [payload.exam_id]);
	if (!exam) return { ok: false, message: 'Paket ujian tidak ditemukan.' };
	if (exam.created_by_niy !== teacherNiy) {
		return { ok: false, message: 'Anda tidak memiliki izin menambah soal ke ujian ini.' };
	}
	const [[subject]] = await conn.query('SELECT subject_name FROM subjects WHERE id = ?', [
		exam.subject_id
	]);
	const err = validateQuestionPayload(payload, subject?.subject_name);
	if (err) return { ok: false, message: err };

	const allowPhoto =
		payload.question_type === 'essay' &&
		isArabicSubjectName(subject?.subject_name) &&
		Boolean(payload.allow_photo_answer);

	const [qRes] = await conn.query(
		`INSERT INTO questions (exam_id, question_type, question_text, points, media_json, essay_rubric, allow_photo_answer)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		[
			Number(payload.exam_id),
			payload.question_type,
			String(payload.question_text).trim(),
			Number(Number(payload.points).toFixed(2)),
			payload.media ? JSON.stringify(payload.media) : null,
			payload.question_type === 'essay' ? String(payload.essay_rubric ?? '').trim() || null : null,
			allowPhoto ? 1 : 0
		]
	);

	const newQId = qRes.insertId;

	if (payload.question_type === 'matching') {
		for (const p of payload.matching_pairs ?? []) {
			const hasLeft = String(p.left_statement ?? '').trim().length > 0 || Boolean(p.left_image?.data_url);
			const hasRight =
				String(p.right_statement ?? '').trim().length > 0 || Boolean(p.right_image?.data_url);
			if (hasLeft && hasRight) {
				await conn.query(
					`INSERT INTO question_matching_pairs (question_id, left_statement, left_image_json, right_statement, right_image_json)
					 VALUES (?, ?, ?, ?, ?)`,
					[
						newQId,
						String(p.left_statement ?? '').trim(),
						p.left_image ? JSON.stringify(p.left_image) : null,
						String(p.right_statement ?? '').trim(),
						p.right_image ? JSON.stringify(p.right_image) : null
					]
				);
			}
		}
	} else if (
		payload.question_type === 'multiple_choice' ||
		payload.question_type === 'multiple_response'
	) {
		for (const o of payload.options ?? []) {
			if (String(o.option_text ?? '').trim().length > 0 || Boolean(o.option_image?.data_url)) {
				await conn.query(
					`INSERT INTO question_options (question_id, option_text, option_image_json, is_correct)
					 VALUES (?, ?, ?, ?)`,
					[
						newQId,
						String(o.option_text ?? '').trim(),
						o.option_image ? JSON.stringify(o.option_image) : null,
						o.is_correct ? 1 : 0
					]
				);
			}
		}
	}

	return { ok: true, message: 'Butir soal berhasil ditambahkan.' };
}

// ---- Exams CRUD ----
router.post('/exams', async (req, res) => {
	const { teacherNiy, payload } = req.body ?? {};
	const title = String(payload?.title ?? '').trim();
	const subjectId = Number(payload?.subject_id);
	const classId = Number(payload?.class_id);
	const duration = Number(payload?.duration_minutes);
	if (!teacherNiy || !title || !subjectId || !classId || !duration) {
		return res.status(400).json({
			ok: false,
			message: 'Judul ujian, mata pelajaran, kelas, dan durasi wajib diisi.'
		});
	}

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const perm = await checkTeacherExamPermission(conn, teacherNiy, subjectId, classId);
		if (!perm.ok) {
			await conn.rollback();
			return res.status(403).json({ ok: false, message: perm.reason });
		}
		const nowTs = nowSqlTimestamp();
		const remedialKkm = Math.max(1, Math.min(100, Math.round(Number(payload.remedial_kkm ?? 75))));

		await conn.query(
			`INSERT INTO exams (subject_id, class_id, created_by_niy, title, duration_minutes, start_time, end_time, remedial_enabled, remedial_kkm)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				subjectId,
				classId,
				teacherNiy,
				title,
				Math.max(5, Math.round(duration)),
				payload.start_time || nowTs,
				payload.end_time || nowTs,
				payload.remedial_enabled ? 1 : 0,
				remedialKkm
			]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Paket ujian "${title}" berhasil dibuat.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.put('/exams/:id', async (req, res) => {
	const examId = Number(req.params.id);
	const { teacherNiy, payload } = req.body ?? {};
	const title = String(payload?.title ?? '').trim();
	const subjectId = Number(payload?.subject_id);
	const classId = Number(payload?.class_id);
	const duration = Number(payload?.duration_minutes);

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });
		}
		if (existing.created_by_niy !== teacherNiy) {
			await conn.rollback();
			return res.status(403).json({
				ok: false,
				message: 'Anda hanya dapat mengubah paket ujian yang Anda buat sendiri.'
			});
		}
		if (!title || !subjectId || !classId || !duration) {
			await conn.rollback();
			return res.status(400).json({
				ok: false,
				message: 'Judul ujian, mata pelajaran, kelas, dan durasi wajib diisi.'
			});
		}
		const perm = await checkTeacherExamPermission(conn, teacherNiy, subjectId, classId);
		if (!perm.ok) {
			await conn.rollback();
			return res.status(403).json({ ok: false, message: perm.reason });
		}
		const remedialKkm = Math.max(
			1,
			Math.min(100, Math.round(Number(payload.remedial_kkm ?? existing.remedial_kkm ?? 75)))
		);
		const remedialEnabled =
			payload.remedial_enabled !== undefined
				? Boolean(payload.remedial_enabled)
				: Boolean(existing.remedial_enabled);

		await conn.query(
			`UPDATE exams
			 SET subject_id = ?, class_id = ?, title = ?, duration_minutes = ?, remedial_enabled = ?, remedial_kkm = ?
			 WHERE id = ?`,
			[
				subjectId,
				classId,
				title,
				Math.max(5, Math.round(duration)),
				remedialEnabled ? 1 : 0,
				remedialKkm,
				examId
			]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Paket ujian "${title}" berhasil diperbarui.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.patch('/exams/:id/remedial', async (req, res) => {
	const examId = Number(req.params.id);
	const { teacherNiy, enabled, kkm } = req.body ?? {};
	try {
		const [[existing]] = await pool.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });
		if (existing.created_by_niy !== teacherNiy) {
			return res.status(403).json({
				ok: false,
				message: 'Anda hanya dapat mengatur remedial pada paket ujian yang Anda buat sendiri.'
			});
		}
		const nextEnabled = enabled !== undefined ? Boolean(enabled) : !Boolean(existing.remedial_enabled);
		const nextKkm =
			kkm !== undefined
				? Math.max(1, Math.min(100, Math.round(Number(kkm))))
				: Number(existing.remedial_kkm ?? 75);

		await pool.query('UPDATE exams SET remedial_enabled = ?, remedial_kkm = ? WHERE id = ?', [
			nextEnabled ? 1 : 0,
			nextKkm,
			examId
		]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: nextEnabled
				? `Remedial diaktifkan untuk "${existing.title}" (KKM ${nextKkm}).`
				: `Remedial dinonaktifkan untuk "${existing.title}".`,
			snapshot
		});
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.delete('/exams/:id', async (req, res) => {
	const examId = Number(req.params.id);
	const teacherNiy = String(req.body?.teacherNiy ?? req.query?.teacherNiy ?? '');
	try {
		const [[existing]] = await pool.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });
		if (existing.created_by_niy !== teacherNiy) {
			return res.status(403).json({
				ok: false,
				message: 'Anda hanya dapat menghapus paket ujian milik Anda.'
			});
		}
		const [[cntRow]] = await pool.query(
			'SELECT COUNT(*) AS cnt FROM exam_attempts WHERE exam_id = ?',
			[examId]
		);
		if (Number(cntRow.cnt) > 0) {
			return res.status(400).json({
				ok: false,
				message: `Paket ujian "${existing.title}" tidak dapat dihapus karena sudah dikerjakan oleh ${cntRow.cnt} siswa.`
			});
		}
		await pool.query('DELETE FROM exams WHERE id = ?', [examId]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Paket ujian "${existing.title}" berhasil dihapus.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

// ---- Questions CRUD & Import ----
router.post('/questions', async (req, res) => {
	const { teacherNiy, payload } = req.body ?? {};
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const r = await insertSingleQuestion(conn, teacherNiy, payload);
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

router.post('/questions/import', async (req, res) => {
	const { teacherNiy, payloads } = req.body ?? {};
	const list = Array.isArray(payloads) ? payloads : [];
	let importedCount = 0;
	const errors = [];

	const conn = await pool.getConnection();
	try {
		for (const p of list) {
			await conn.beginTransaction();
			try {
				const r = await insertSingleQuestion(conn, teacherNiy, p);
				if (r.ok) {
					await conn.commit();
					importedCount += 1;
				} else {
					await conn.rollback();
					errors.push(`${String(p.question_text ?? '').slice(0, 32)}: ${r.message}`);
				}
			} catch (e) {
				await conn.rollback();
				errors.push(`${String(p.question_text ?? '').slice(0, 32)}: ${e.message}`);
			}
		}
		const failedCount = list.length - importedCount;
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: importedCount > 0,
			message:
				importedCount > 0
					? `${importedCount} butir soal berhasil diimpor${failedCount > 0 ? ` (${failedCount} gagal)` : ''}.`
					: 'Tidak ada butir soal yang berhasil diimpor.',
			data: { importedCount, failedCount, errors },
			snapshot
		});
	} finally {
		conn.release();
	}
});

router.put('/questions/:id', async (req, res) => {
	const questionId = Number(req.params.id);
	const { teacherNiy, payload } = req.body ?? {};

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existingQ]] = await conn.query('SELECT * FROM questions WHERE id = ?', [questionId]);
		if (!existingQ) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Butir soal tidak ditemukan.' });
		}
		const [[exam]] = await conn.query('SELECT * FROM exams WHERE id = ?', [existingQ.exam_id]);
		if (!exam || exam.created_by_niy !== teacherNiy) {
			await conn.rollback();
			return res.status(403).json({
				ok: false,
				message: 'Anda tidak memiliki izin mengubah butir soal ini.'
			});
		}
		const [[subject]] = await conn.query('SELECT subject_name FROM subjects WHERE id = ?', [
			exam.subject_id
		]);
		const err = validateQuestionPayload(payload, subject?.subject_name);
		if (err) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: err });
		}

		const allowPhoto =
			payload.question_type === 'essay' &&
			isArabicSubjectName(subject?.subject_name) &&
			Boolean(payload.allow_photo_answer);

		await conn.query(
			`UPDATE questions
			 SET question_type = ?, question_text = ?, points = ?, media_json = ?, essay_rubric = ?, allow_photo_answer = ?
			 WHERE id = ?`,
			[
				payload.question_type,
				String(payload.question_text).trim(),
				Number(Number(payload.points).toFixed(2)),
				payload.media ? JSON.stringify(payload.media) : null,
				payload.question_type === 'essay' ? String(payload.essay_rubric ?? '').trim() || null : null,
				allowPhoto ? 1 : 0,
				questionId
			]
		);

		await conn.query('DELETE FROM question_options WHERE question_id = ?', [questionId]);
		await conn.query('DELETE FROM question_matching_pairs WHERE question_id = ?', [questionId]);

		if (payload.question_type === 'matching') {
			for (const p of payload.matching_pairs ?? []) {
				const hasLeft =
					String(p.left_statement ?? '').trim().length > 0 || Boolean(p.left_image?.data_url);
				const hasRight =
					String(p.right_statement ?? '').trim().length > 0 || Boolean(p.right_image?.data_url);
				if (hasLeft && hasRight) {
					await conn.query(
						`INSERT INTO question_matching_pairs (question_id, left_statement, left_image_json, right_statement, right_image_json)
						 VALUES (?, ?, ?, ?, ?)`,
						[
							questionId,
							String(p.left_statement ?? '').trim(),
							p.left_image ? JSON.stringify(p.left_image) : null,
							String(p.right_statement ?? '').trim(),
							p.right_image ? JSON.stringify(p.right_image) : null
						]
					);
				}
			}
		} else if (
			payload.question_type === 'multiple_choice' ||
			payload.question_type === 'multiple_response'
		) {
			for (const o of payload.options ?? []) {
				if (String(o.option_text ?? '').trim().length > 0 || Boolean(o.option_image?.data_url)) {
					await conn.query(
						`INSERT INTO question_options (question_id, option_text, option_image_json, is_correct)
						 VALUES (?, ?, ?, ?)`,
						[
							questionId,
							String(o.option_text ?? '').trim(),
							o.option_image ? JSON.stringify(o.option_image) : null,
							o.is_correct ? 1 : 0
						]
					);
				}
			}
		}

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Butir soal berhasil diperbarui.', snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.delete('/questions/:id', async (req, res) => {
	const questionId = Number(req.params.id);
	const teacherNiy = String(req.body?.teacherNiy ?? req.query?.teacherNiy ?? '');
	try {
		const [[existingQ]] = await pool.query('SELECT * FROM questions WHERE id = ?', [questionId]);
		if (!existingQ) return res.status(404).json({ ok: false, message: 'Butir soal tidak ditemukan.' });
		const [[exam]] = await pool.query('SELECT created_by_niy FROM exams WHERE id = ?', [
			existingQ.exam_id
		]);
		if (!exam || exam.created_by_niy !== teacherNiy) {
			return res.status(403).json({
				ok: false,
				message: 'Anda tidak memiliki izin menghapus butir soal ini.'
			});
		}
		await pool.query('DELETE FROM questions WHERE id = ?', [questionId]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Butir soal berhasil dihapus.', snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

export default router;
