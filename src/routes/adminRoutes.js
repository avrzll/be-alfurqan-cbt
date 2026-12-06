import express from 'express';
import { loadFullBootstrapPayload } from '../db/hydrate.js';
import { seedDatabase } from '../db/initDb.js';
import { nowSqlTimestamp, pool } from '../db/pool.js';

const router = express.Router();

function generateToken(length = 6) {
	const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
	const digits = '23456789';
	const all = letters + digits;
	const chars = [
		letters[Math.floor(Math.random() * letters.length)],
		digits[Math.floor(Math.random() * digits.length)]
	];
	while (chars.length < length) {
		chars.push(all[Math.floor(Math.random() * all.length)]);
	}
	for (let i = chars.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[chars[i], chars[j]] = [chars[j], chars[i]];
	}
	return chars.join('');
}

async function createSingleTeacher(conn, payload) {
	const niy = String(payload.niy ?? '').trim();
	const fullName = String(payload.full_name ?? '').trim();
	const username = String(payload.username ?? '')
		.trim()
		.toLowerCase();
	const password = String(payload.password ?? '').trim();
	const teacherType = payload.teacher_type;
	const homeroomClassId =
		teacherType === 'homeroom_teacher' && payload.homeroom_class_id
			? Number(payload.homeroom_class_id)
			: null;
	const subjectIds = [...new Set((payload.subject_ids ?? []).map(Number).filter(Boolean))];

	if (!niy || !fullName || !username || !password) {
		return { ok: false, message: 'NIY, nama lengkap, username, dan password wajib diisi.' };
	}
	const [[dupNiy]] = await conn.query('SELECT niy FROM teachers WHERE niy = ?', [niy]);
	if (dupNiy) return { ok: false, message: `NIY ${niy} sudah terdaftar di sistem.` };

	const [[dupUser]] = await conn.query('SELECT id FROM users WHERE LOWER(username) = ?', [username]);
	if (dupUser) return { ok: false, message: `Username "${username}" sudah digunakan akun lain.` };

	if (teacherType === 'homeroom_teacher') {
		if (!homeroomClassId) {
			return { ok: false, message: 'Pilih kelas perwalian untuk Guru Wali.' };
		}
		const [[conflict]] = await conn.query(
			"SELECT full_name FROM teachers WHERE teacher_type = 'homeroom_teacher' AND homeroom_class_id = ?",
			[homeroomClassId]
		);
		if (conflict) {
			return { ok: false, message: `Kelas tersebut sudah memiliki Guru Wali (${conflict.full_name}).` };
		}
	} else if (subjectIds.length === 0) {
		return { ok: false, message: 'Pilih minimal satu mata pelajaran untuk Guru Mapel.' };
	}

	const [userRes] = await conn.query(
		"INSERT INTO users (username, password, role, created_at) VALUES (?, ?, 'teacher', ?)",
		[username, password, nowSqlTimestamp()]
	);
	await conn.query(
		'INSERT INTO teachers (niy, user_id, full_name, teacher_type, homeroom_class_id) VALUES (?, ?, ?, ?, ?)',
		[niy, userRes.insertId, fullName, teacherType, homeroomClassId]
	);
	for (const sId of subjectIds) {
		await conn.query('INSERT INTO teacher_subjects (teacher_niy, subject_id) VALUES (?, ?)', [
			niy,
			sId
		]);
	}

	return { ok: true, message: `Guru "${fullName}" berhasil ditambahkan.` };
}

async function createSingleStudent(conn, payload) {
	const nisn = String(payload.nisn ?? '').trim();
	const nis = String(payload.nis ?? '').trim();
	const fullName = String(payload.full_name ?? '').trim();
	const username = String(payload.username ?? '')
		.trim()
		.toLowerCase();
	const password = String(payload.password ?? '').trim();
	const classId = Number(payload.class_id);

	if (!nisn || !nis || !fullName || !username || !password || !classId) {
		return { ok: false, message: 'NISN, NIS, nama lengkap, kelas, username, dan password wajib diisi.' };
	}
	const [[dupNisn]] = await conn.query('SELECT nisn FROM students WHERE nisn = ?', [nisn]);
	if (dupNisn) return { ok: false, message: `NISN ${nisn} sudah terdaftar.` };

	const [[dupNis]] = await conn.query('SELECT nisn FROM students WHERE nis = ?', [nis]);
	if (dupNis) return { ok: false, message: `NIS ${nis} sudah terdaftar.` };

	const [[dupUser]] = await conn.query('SELECT id FROM users WHERE LOWER(username) = ?', [username]);
	if (dupUser) return { ok: false, message: `Username "${username}" sudah digunakan.` };

	const [userRes] = await conn.query(
		"INSERT INTO users (username, password, role, created_at) VALUES (?, ?, 'student', ?)",
		[username, password, nowSqlTimestamp()]
	);
	await conn.query(
		'INSERT INTO students (nisn, user_id, nis, full_name, class_id) VALUES (?, ?, ?, ?, ?)',
		[nisn, userRes.insertId, nis, fullName, classId]
	);

	return { ok: true, message: `Siswa "${fullName}" berhasil ditambahkan.` };
}

// ---- Teachers ----
router.post('/teachers', async (req, res) => {
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const result = await createSingleTeacher(conn, req.body);
		if (!result.ok) {
			await conn.rollback();
			return res.status(400).json(result);
		}
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ...result, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/teachers/import', async (req, res) => {
	const payloads = Array.isArray(req.body?.payloads) ? req.body.payloads : [];
	let importedCount = 0;
	const errors = [];

	const conn = await pool.getConnection();
	try {
		for (const p of payloads) {
			await conn.beginTransaction();
			try {
				const r = await createSingleTeacher(conn, p);
				if (r.ok) {
					await conn.commit();
					importedCount += 1;
				} else {
					await conn.rollback();
					errors.push(`${p.full_name || p.niy}: ${r.message}`);
				}
			} catch (e) {
				await conn.rollback();
				errors.push(`${p.full_name || p.niy}: ${e.message}`);
			}
		}
		const failedCount = payloads.length - importedCount;
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: importedCount > 0,
			message:
				importedCount > 0
					? `${importedCount} data guru berhasil diimpor${failedCount > 0 ? ` (${failedCount} gagal)` : ''}.`
					: 'Tidak ada data guru yang berhasil diimpor.',
			data: { importedCount, failedCount, errors },
			snapshot
		});
	} finally {
		conn.release();
	}
});

router.put('/teachers/:niy', async (req, res) => {
	const originalNiy = req.params.niy;
	const payload = req.body ?? {};
	const fullName = String(payload.full_name ?? '').trim();
	const username = String(payload.username ?? '')
		.trim()
		.toLowerCase();
	const password = String(payload.password ?? '').trim();
	const teacherType = payload.teacher_type;
	const homeroomClassId =
		teacherType === 'homeroom_teacher' && payload.homeroom_class_id
			? Number(payload.homeroom_class_id)
			: null;
	const subjectIds = [...new Set((payload.subject_ids ?? []).map(Number).filter(Boolean))];

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM teachers WHERE niy = ?', [originalNiy]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Data guru tidak ditemukan.' });
		}
		if (!fullName || !username) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Nama lengkap dan username wajib diisi.' });
		}
		const [[dupUser]] = await conn.query(
			'SELECT id FROM users WHERE id <> ? AND LOWER(username) = ?',
			[existing.user_id, username]
		);
		if (dupUser) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: `Username "${username}" sudah digunakan akun lain.` });
		}
		if (teacherType === 'homeroom_teacher') {
			if (!homeroomClassId) {
				await conn.rollback();
				return res.status(400).json({ ok: false, message: 'Pilih kelas perwalian untuk Guru Wali.' });
			}
			const [[conflict]] = await conn.query(
				"SELECT full_name FROM teachers WHERE niy <> ? AND teacher_type = 'homeroom_teacher' AND homeroom_class_id = ?",
				[originalNiy, homeroomClassId]
			);
			if (conflict) {
				await conn.rollback();
				return res.status(400).json({
					ok: false,
					message: `Kelas tersebut sudah diampu oleh ${conflict.full_name}.`
				});
			}
		} else if (subjectIds.length === 0) {
			await conn.rollback();
			return res.status(400).json({
				ok: false,
				message: 'Pilih minimal satu mata pelajaran untuk Guru Mapel.'
			});
		}

		if (password) {
			await conn.query('UPDATE users SET username = ?, password = ? WHERE id = ?', [
				username,
				password,
				existing.user_id
			]);
		} else {
			await conn.query('UPDATE users SET username = ? WHERE id = ?', [username, existing.user_id]);
		}

		await conn.query(
			'UPDATE teachers SET full_name = ?, teacher_type = ?, homeroom_class_id = ? WHERE niy = ?',
			[fullName, teacherType, homeroomClassId, originalNiy]
		);
		await conn.query('DELETE FROM teacher_subjects WHERE teacher_niy = ?', [originalNiy]);
		for (const sId of subjectIds) {
			await conn.query('INSERT INTO teacher_subjects (teacher_niy, subject_id) VALUES (?, ?)', [
				originalNiy,
				sId
			]);
		}

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Data guru "${fullName}" berhasil diperbarui.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.delete('/teachers/:niy', async (req, res) => {
	const niy = req.params.niy;
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM teachers WHERE niy = ?', [niy]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Data guru tidak ditemukan.' });
		}
		const [[examCountRow]] = await conn.query(
			'SELECT COUNT(*) AS cnt FROM exams WHERE created_by_niy = ?',
			[niy]
		);
		if (Number(examCountRow.cnt) > 0) {
			await conn.rollback();
			return res.status(400).json({
				ok: false,
				message: `Tidak dapat menghapus guru karena masih menjadi pembuat pada ${examCountRow.cnt} paket ujian (ON DELETE RESTRICT).`
			});
		}
		await conn.query('DELETE FROM users WHERE id = ?', [existing.user_id]);
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Akun guru "${existing.full_name}" berhasil dihapus.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

// ---- Students ----
router.post('/students', async (req, res) => {
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const result = await createSingleStudent(conn, req.body);
		if (!result.ok) {
			await conn.rollback();
			return res.status(400).json(result);
		}
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ...result, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/students/import', async (req, res) => {
	const payloads = Array.isArray(req.body?.payloads) ? req.body.payloads : [];
	let importedCount = 0;
	const errors = [];

	const conn = await pool.getConnection();
	try {
		for (const p of payloads) {
			await conn.beginTransaction();
			try {
				const r = await createSingleStudent(conn, p);
				if (r.ok) {
					await conn.commit();
					importedCount += 1;
				} else {
					await conn.rollback();
					errors.push(`${p.full_name || p.nisn}: ${r.message}`);
				}
			} catch (e) {
				await conn.rollback();
				errors.push(`${p.full_name || p.nisn}: ${e.message}`);
			}
		}
		const failedCount = payloads.length - importedCount;
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: importedCount > 0,
			message:
				importedCount > 0
					? `${importedCount} data siswa berhasil diimpor${failedCount > 0 ? ` (${failedCount} gagal)` : ''}.`
					: 'Tidak ada data siswa yang berhasil diimpor.',
			data: { importedCount, failedCount, errors },
			snapshot
		});
	} finally {
		conn.release();
	}
});

router.put('/students/:nisn', async (req, res) => {
	const originalNisn = req.params.nisn;
	const payload = req.body ?? {};
	const nis = String(payload.nis ?? '').trim();
	const fullName = String(payload.full_name ?? '').trim();
	const username = String(payload.username ?? '')
		.trim()
		.toLowerCase();
	const password = String(payload.password ?? '').trim();
	const classId = Number(payload.class_id);

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM students WHERE nisn = ?', [originalNisn]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Data siswa tidak ditemukan.' });
		}
		if (!nis || !fullName || !username || !classId) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'NIS, nama lengkap, kelas, dan username wajib diisi.' });
		}
		const [[dupNis]] = await conn.query(
			'SELECT nisn FROM students WHERE nisn <> ? AND nis = ?',
			[originalNisn, nis]
		);
		if (dupNis) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: `NIS ${nis} sudah digunakan siswa lain.` });
		}
		const [[dupUser]] = await conn.query(
			'SELECT id FROM users WHERE id <> ? AND LOWER(username) = ?',
			[existing.user_id, username]
		);
		if (dupUser) {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: `Username "${username}" sudah digunakan akun lain.` });
		}

		if (password) {
			await conn.query('UPDATE users SET username = ?, password = ? WHERE id = ?', [
				username,
				password,
				existing.user_id
			]);
		} else {
			await conn.query('UPDATE users SET username = ? WHERE id = ?', [username, existing.user_id]);
		}
		await conn.query(
			'UPDATE students SET nis = ?, full_name = ?, class_id = ? WHERE nisn = ?',
			[nis, fullName, classId, originalNisn]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Data siswa "${fullName}" berhasil diperbarui.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.delete('/students/:nisn', async (req, res) => {
	const nisn = req.params.nisn;
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM students WHERE nisn = ?', [nisn]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Data siswa tidak ditemukan.' });
		}
		await conn.query('DELETE FROM users WHERE id = ?', [existing.user_id]);
		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Siswa "${existing.full_name}" berhasil dihapus.`, snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

// ---- Classes ----
router.post('/classes', async (req, res) => {
	const name = String(req.body?.class_name ?? '').trim();
	if (!name) return res.status(400).json({ ok: false, message: 'Nama kelas tidak boleh kosong.' });
	try {
		const [[dup]] = await pool.query('SELECT id FROM classes WHERE LOWER(class_name) = ?', [
			name.toLowerCase()
		]);
		if (dup) return res.status(400).json({ ok: false, message: `Kelas "${name}" sudah tersedia.` });
		await pool.query('INSERT INTO classes (class_name) VALUES (?)', [name]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Kelas "${name}" berhasil ditambahkan.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.put('/classes/:id', async (req, res) => {
	const id = Number(req.params.id);
	const name = String(req.body?.class_name ?? '').trim();
	if (!name) return res.status(400).json({ ok: false, message: 'Nama kelas tidak boleh kosong.' });
	try {
		const [[existing]] = await pool.query('SELECT * FROM classes WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Kelas tidak ditemukan.' });
		const [[dup]] = await pool.query(
			'SELECT id FROM classes WHERE id <> ? AND LOWER(class_name) = ?',
			[id, name.toLowerCase()]
		);
		if (dup) return res.status(400).json({ ok: false, message: `Nama kelas "${name}" sudah digunakan.` });
		await pool.query('UPDATE classes SET class_name = ? WHERE id = ?', [name, id]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Kelas berhasil diubah menjadi "${name}".`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.delete('/classes/:id', async (req, res) => {
	const id = Number(req.params.id);
	try {
		const [[existing]] = await pool.query('SELECT * FROM classes WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Kelas tidak ditemukan.' });
		const [[stCnt]] = await pool.query('SELECT COUNT(*) AS cnt FROM students WHERE class_id = ?', [id]);
		if (Number(stCnt.cnt) > 0) {
			return res.status(400).json({
				ok: false,
				message: `Kelas "${existing.class_name}" tidak dapat dihapus karena masih memiliki ${stCnt.cnt} siswa aktif.`
			});
		}
		const [[exCnt]] = await pool.query('SELECT COUNT(*) AS cnt FROM exams WHERE class_id = ?', [id]);
		if (Number(exCnt.cnt) > 0) {
			return res.status(400).json({
				ok: false,
				message: `Kelas "${existing.class_name}" masih terikat pada ${exCnt.cnt} paket ujian.`
			});
		}
		await pool.query('DELETE FROM classes WHERE id = ?', [id]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Kelas "${existing.class_name}" berhasil dihapus.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

// ---- Subjects ----
router.post('/subjects', async (req, res) => {
	const name = String(req.body?.subject_name ?? '').trim();
	const isCompulsory = Boolean(req.body?.is_compulsory);
	if (!name) return res.status(400).json({ ok: false, message: 'Nama mata pelajaran tidak boleh kosong.' });
	try {
		const [[dup]] = await pool.query('SELECT id FROM subjects WHERE LOWER(subject_name) = ?', [
			name.toLowerCase()
		]);
		if (dup) return res.status(400).json({ ok: false, message: `Mata pelajaran "${name}" sudah terdaftar.` });
		await pool.query('INSERT INTO subjects (subject_name, is_compulsory) VALUES (?, ?)', [
			name,
			isCompulsory ? 1 : 0
		]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Mata pelajaran "${name}" berhasil ditambahkan.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.put('/subjects/:id', async (req, res) => {
	const id = Number(req.params.id);
	const name = String(req.body?.subject_name ?? '').trim();
	const isCompulsory = Boolean(req.body?.is_compulsory);
	if (!name) return res.status(400).json({ ok: false, message: 'Nama mata pelajaran tidak boleh kosong.' });
	try {
		const [[existing]] = await pool.query('SELECT * FROM subjects WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Mata pelajaran tidak ditemukan.' });
		const [[dup]] = await pool.query(
			'SELECT id FROM subjects WHERE id <> ? AND LOWER(subject_name) = ?',
			[id, name.toLowerCase()]
		);
		if (dup) return res.status(400).json({ ok: false, message: `Mata pelajaran "${name}" sudah digunakan.` });
		await pool.query('UPDATE subjects SET subject_name = ?, is_compulsory = ? WHERE id = ?', [
			name,
			isCompulsory ? 1 : 0,
			id
		]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Mata pelajaran "${name}" berhasil diperbarui.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.patch('/subjects/:id/compulsory', async (req, res) => {
	const id = Number(req.params.id);
	try {
		const [[existing]] = await pool.query('SELECT * FROM subjects WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Mata pelajaran tidak ditemukan.' });
		const nextVal = !Boolean(existing.is_compulsory);
		await pool.query('UPDATE subjects SET is_compulsory = ? WHERE id = ?', [nextVal ? 1 : 0, id]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: `"${existing.subject_name}" kini berstatus ${nextVal ? 'Mapel Wajib' : 'Mapel Peminatan/Umum'}.`,
			snapshot
		});
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.delete('/subjects/:id', async (req, res) => {
	const id = Number(req.params.id);
	try {
		const [[existing]] = await pool.query('SELECT * FROM subjects WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Mata pelajaran tidak ditemukan.' });
		const [[exCnt]] = await pool.query('SELECT COUNT(*) AS cnt FROM exams WHERE subject_id = ?', [id]);
		if (Number(exCnt.cnt) > 0) {
			return res.status(400).json({
				ok: false,
				message: `Mapel "${existing.subject_name}" tidak dapat dihapus karena masih digunakan oleh ${exCnt.cnt} paket ujian.`
			});
		}
		await pool.query('DELETE FROM teacher_subjects WHERE subject_id = ?', [id]);
		await pool.query('DELETE FROM subjects WHERE id = ?', [id]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: `Mata pelajaran "${existing.subject_name}" berhasil dihapus.`, snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

// ---- Attempts & Grades ----
router.post('/attempts', async (req, res) => {
	const payload = req.body ?? {};
	const examId = Number(payload.exam_id);
	const studentNisn = String(payload.student_nisn ?? '').trim();
	if (!examId || !studentNisn) {
		return res.status(400).json({ ok: false, message: 'Pilih paket ujian dan siswa terlebih dahulu.' });
	}
	try {
		const [[dup]] = await pool.query(
			'SELECT id FROM exam_attempts WHERE exam_id = ? AND student_nisn = ?',
			[examId, studentNisn]
		);
		if (dup) {
			return res.status(400).json({
				ok: false,
				message: 'Siswa tersebut sudah memiliki sesi attempt pada paket ujian ini.'
			});
		}
		const clampedScore = Math.max(0, Math.min(100, Number(payload.total_score) || 0));
		const status = payload.status === 'in_progress' ? 'in_progress' : 'submitted';
		const startedAt = payload.started_at || nowSqlTimestamp();
		const submittedAt = status === 'submitted' ? payload.submitted_at || nowSqlTimestamp() : null;

		await pool.query(
			'INSERT INTO exam_attempts (exam_id, student_nisn, started_at, submitted_at, total_score, status, first_attempt_score) VALUES (?, ?, ?, ?, ?, ?, ?)',
			[examId, studentNisn, startedAt, submittedAt, clampedScore, status, clampedScore]
		);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Data hasil ujian siswa berhasil ditambahkan.', snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.put('/attempts/:id', async (req, res) => {
	const id = Number(req.params.id);
	const updates = req.body ?? {};
	try {
		const [[existing]] = await pool.query('SELECT * FROM exam_attempts WHERE id = ?', [id]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Data attempt ujian tidak ditemukan.' });

		const nextStatus = updates.status ?? existing.status;
		const nextScore =
			updates.total_score !== undefined
				? Math.max(0, Math.min(100, Number(updates.total_score)))
				: Number(existing.total_score);
		const nextSubmittedAt =
			nextStatus === 'submitted'
				? updates.submitted_at !== undefined
					? updates.submitted_at
					: existing.submitted_at || nowSqlTimestamp()
				: null;

		await pool.query(
			'UPDATE exam_attempts SET status = ?, total_score = ?, started_at = ?, submitted_at = ? WHERE id = ?',
			[
				nextStatus,
				Number(nextScore.toFixed(2)),
				updates.started_at ?? existing.started_at,
				nextSubmittedAt,
				id
			]
		);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Nilai & status ujian berhasil diperbarui.', snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.put('/attempts/:id/questions/:questionId/score', async (req, res) => {
	const attemptId = Number(req.params.id);
	const questionId = Number(req.params.questionId);
	const newScore = Number(req.body?.newScore ?? 0);

	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[attempt]] = await conn.query('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
		const [[question]] = await conn.query('SELECT * FROM questions WHERE id = ?', [questionId]);
		if (!attempt || !question) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Sesi ujian atau butir soal tidak ditemukan.' });
		}

		const clamped = Math.max(0, Math.min(Number(question.points), newScore));
		const [matchingAnswers] = await conn.query(
			'SELECT id FROM student_answers WHERE attempt_id = ? AND question_id = ? ORDER BY id ASC',
			[attemptId, questionId]
		);

		if (matchingAnswers.length > 0) {
			for (let i = 0; i < matchingAnswers.length; i++) {
				await conn.query('UPDATE student_answers SET score_earned = ? WHERE id = ?', [
					i === 0 ? Number(clamped.toFixed(2)) : 0,
					matchingAnswers[i].id
				]);
			}
		} else {
			await conn.query(
				'INSERT INTO student_answers (attempt_id, question_id, score_earned) VALUES (?, ?, ?)',
				[attemptId, questionId, Number(clamped.toFixed(2))]
			);
		}

		const [[sumRow]] = await conn.query(
			'SELECT COALESCE(SUM(score_earned), 0) AS total FROM student_answers WHERE attempt_id = ?',
			[attemptId]
		);
		const rawScore = Math.max(0, Number(Number(sumRow.total).toFixed(2)));
		let finalTotal = rawScore;

		if (attempt.remedial_taken) {
			const firstScore = Number(attempt.first_attempt_score ?? 0);
			finalTotal = Math.max(firstScore, rawScore);
			await conn.query(
				'UPDATE exam_attempts SET remedial_score = ?, total_score = ? WHERE id = ?',
				[rawScore, finalTotal, attemptId]
			);
		} else {
			await conn.query(
				'UPDATE exam_attempts SET first_attempt_score = ?, total_score = ? WHERE id = ?',
				[rawScore, finalTotal, attemptId]
			);
		}

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: `Skor butir soal diperbarui menjadi ${clamped} poin. Total nilai: ${finalTotal}.`,
			snapshot
		});
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.delete('/attempts/:id', async (req, res) => {
	const attemptId = Number(req.params.id);
	try {
		const [[existing]] = await pool.query('SELECT id FROM exam_attempts WHERE id = ?', [attemptId]);
		if (!existing) return res.status(404).json({ ok: false, message: 'Sesi ujian tidak ditemukan.' });
		await pool.query('DELETE FROM exam_attempts WHERE id = ?', [attemptId]);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Sesi & hasil ujian siswa berhasil direset/dihapus.', snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

// ---- Sessions & Live Proctoring ----
router.post('/sessions/:examId/token', async (req, res) => {
	const examId = Number(req.params.examId);
	const customToken = req.body?.customToken ? String(req.body.customToken).trim().toUpperCase() : '';
	const activate = req.body?.activate;
	const tokenCode = customToken || generateToken(6);

	if (!/^[A-Z0-9]{6}$/.test(tokenCode)) {
		return res.status(400).json({
			ok: false,
			message: 'Token harus terdiri dari tepat 6 karakter huruf (A-Z) dan/atau angka (0-9).'
		});
	}

	try {
		const [[exam]] = await pool.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!exam) return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });

		const [[conflict]] = await pool.query(
			'SELECT exam_id FROM exam_session_tokens WHERE exam_id <> ? AND is_active = 1 AND token = ?',
			[examId, tokenCode]
		);
		if (conflict) {
			return res.status(400).json({
				ok: false,
				message: `Token "${tokenCode}" sedang aktif digunakan oleh paket ujian lain.`
			});
		}

		const [[existing]] = await pool.query('SELECT * FROM exam_session_tokens WHERE exam_id = ?', [
			examId
		]);
		const nextActive = activate !== undefined ? Boolean(activate) : Boolean(existing?.is_active);
		const activatedAt = nextActive ? existing?.activated_at || nowSqlTimestamp() : null;

		await pool.query(
			`INSERT INTO exam_session_tokens (exam_id, token, is_active, activated_at)
			 VALUES (?, ?, ?, ?)
			 ON DUPLICATE KEY UPDATE token = VALUES(token), is_active = VALUES(is_active), activated_at = VALUES(activated_at)`,
			[examId, tokenCode, nextActive ? 1 : 0, activatedAt]
		);

		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: `Token 6 digit "${tokenCode}" siap digunakan untuk ${exam.title}.`,
			snapshot
		});
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.patch('/sessions/:examId/toggle', async (req, res) => {
	const examId = Number(req.params.examId);
	const forceActive = req.body?.forceActive;

	try {
		const [[exam]] = await pool.query('SELECT * FROM exams WHERE id = ?', [examId]);
		if (!exam) return res.status(404).json({ ok: false, message: 'Paket ujian tidak ditemukan.' });

		const [[existing]] = await pool.query('SELECT * FROM exam_session_tokens WHERE exam_id = ?', [
			examId
		]);
		const tokenCode =
			existing && /^[A-Z0-9]{6}$/.test(existing.token) ? existing.token : generateToken(6);
		const nextActive = forceActive !== undefined ? Boolean(forceActive) : !Boolean(existing?.is_active);
		const activatedAt = nextActive ? nowSqlTimestamp() : null;

		await pool.query(
			`INSERT INTO exam_session_tokens (exam_id, token, is_active, activated_at)
			 VALUES (?, ?, ?, ?)
			 ON DUPLICATE KEY UPDATE token = VALUES(token), is_active = VALUES(is_active), activated_at = VALUES(activated_at)`,
			[examId, tokenCode, nextActive ? 1 : 0, activatedAt]
		);

		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({
			ok: true,
			message: nextActive
				? `Sesi tes "${exam.title}" dimulai. Token aktif: ${tokenCode}`
				: `Akses token untuk "${exam.title}" telah dinonaktifkan.`,
			snapshot
		});
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.post('/sessions/attempts/:attemptId/force-finish', async (req, res) => {
	const attemptId = Number(req.params.attemptId);
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Sesi ujian siswa tidak ditemukan.' });
		}
		if (existing.status === 'submitted') {
			await conn.rollback();
			return res.status(400).json({ ok: false, message: 'Sesi ujian siswa ini sudah selesai.' });
		}

		const [[sumRow]] = await conn.query(
			'SELECT COALESCE(SUM(score_earned), 0) AS total FROM student_answers WHERE attempt_id = ?',
			[attemptId]
		);
		const rawScore = Math.max(0, Number(Number(sumRow.total).toFixed(2)));
		const nowTs = nowSqlTimestamp();

		if (existing.remedial_taken) {
			const firstScore = Number(existing.first_attempt_score ?? 0);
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
		return res.json({ ok: true, message: 'Ujian siswa diselesaikan paksa.', snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.post('/sessions/attempts/:attemptId/reset', async (req, res) => {
	const attemptId = Number(req.params.attemptId);
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [[existing]] = await conn.query('SELECT * FROM exam_attempts WHERE id = ?', [attemptId]);
		if (!existing) {
			await conn.rollback();
			return res.status(404).json({ ok: false, message: 'Sesi ujian siswa tidak ditemukan.' });
		}
		const [[exam]] = await conn.query('SELECT duration_minutes FROM exams WHERE id = ?', [
			existing.exam_id
		]);
		const fullSeconds = Number(exam?.duration_minutes ?? 60) * 60;

		await conn.query('DELETE FROM student_answers WHERE attempt_id = ?', [attemptId]);
		await conn.query(
			`UPDATE exam_attempts
			 SET status = 'in_progress', started_at = ?, submitted_at = NULL, total_score = 0,
			     is_remedial_active = 0, remedial_taken = 0, first_attempt_score = NULL,
			     remedial_score = NULL, remedial_started_at = NULL, remedial_submitted_at = NULL
			 WHERE id = ?`,
			[nowSqlTimestamp(), attemptId]
		);
		await conn.query(
			'INSERT INTO attempt_timers (attempt_id, remaining_seconds) VALUES (?, ?) ON DUPLICATE KEY UPDATE remaining_seconds = VALUES(remaining_seconds)',
			[attemptId, fullSeconds]
		);

		await conn.commit();
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Progres ujian siswa berhasil direset ke awal.', snapshot });
	} catch (err) {
		await conn.rollback();
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

router.put('/sessions/timers', async (req, res) => {
	const timers = req.body?.timers;
	if (!timers || typeof timers !== 'object') {
		return res.status(400).json({ ok: false, message: 'Payload timer tidak valid.' });
	}
	try {
		for (const [idStr, sec] of Object.entries(timers)) {
			const id = Number(idStr);
			const remaining = Math.max(0, Math.floor(Number(sec) || 0));
			if (Number.isInteger(id) && id > 0) {
				await pool.query(
					`INSERT INTO attempt_timers (attempt_id, remaining_seconds)
					 VALUES (?, ?)
					 ON DUPLICATE KEY UPDATE remaining_seconds = VALUES(remaining_seconds)`,
					[id, remaining]
				);
			}
		}
		return res.json({ ok: true });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	}
});

router.post('/admin/reset-mock', async (_req, res) => {
	const conn = await pool.getConnection();
	try {
		await seedDatabase(conn, true);
		const snapshot = await loadFullBootstrapPayload(pool);
		return res.json({ ok: true, message: 'Database berhasil direset ke kondisi awal.', snapshot });
	} catch (err) {
		return res.status(500).json({ ok: false, message: err.message });
	} finally {
		conn.release();
	}
});

export default router;
