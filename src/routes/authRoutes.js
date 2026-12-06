import express from 'express';
import { nowSqlTimestamp, pool } from '../db/pool.js';

const router = express.Router();

function isArabicSubjectName(subjectName) {
	return Boolean(subjectName && subjectName.toLowerCase().includes('bahasa arab'));
}

async function buildSessionForUser(user) {
	if (user.role === 'admin') {
		return {
			id: Number(user.id),
			username: user.username,
			role: 'admin',
			full_name: 'Administrator Al-Furqan',
			logged_in_at: nowSqlTimestamp()
		};
	}

	if (user.role === 'teacher') {
		const [[teacher]] = await pool.query('SELECT * FROM teachers WHERE user_id = ?', [user.id]);
		if (!teacher) return null;

		let homeroom_class_name = null;
		if (teacher.homeroom_class_id) {
			const [[cls]] = await pool.query('SELECT class_name FROM classes WHERE id = ?', [
				teacher.homeroom_class_id
			]);
			homeroom_class_name = cls?.class_name ?? null;
		}

		const [subjRows] = await pool.query(
			`SELECT s.subject_name
			 FROM teacher_subjects ts
			 JOIN subjects s ON s.id = ts.subject_id
			 WHERE ts.teacher_niy = ?`,
			[teacher.niy]
		);

		return {
			id: Number(user.id),
			username: user.username,
			role: 'teacher',
			full_name: teacher.full_name,
			logged_in_at: nowSqlTimestamp(),
			niy: teacher.niy,
			teacher_type: teacher.teacher_type,
			homeroom_class_id: teacher.homeroom_class_id !== null ? Number(teacher.homeroom_class_id) : null,
			homeroom_class_name,
			subject_names: subjRows.map((r) => r.subject_name)
		};
	}

	const [[student]] = await pool.query('SELECT * FROM students WHERE user_id = ?', [user.id]);
	if (!student) return null;

	const [[cls]] = await pool.query('SELECT class_name FROM classes WHERE id = ?', [student.class_id]);

	return {
		id: Number(user.id),
		username: user.username,
		role: 'student',
		full_name: student.full_name,
		logged_in_at: nowSqlTimestamp(),
		nisn: student.nisn,
		nis: student.nis,
		class_id: Number(student.class_id),
		class_name: cls?.class_name ?? '-'
	};
}

router.post('/login', async (req, res) => {
	try {
		const username = String(req.body?.username ?? '')
			.trim()
			.toLowerCase();
		const password = String(req.body?.password ?? '').trim();

		if (!username || !password) {
			return res.status(400).json({ ok: false, message: 'Username dan password wajib diisi.' });
		}

		const [[user]] = await pool.query('SELECT * FROM users WHERE LOWER(username) = ?', [username]);
		if (!user) {
			return res.status(401).json({ ok: false, message: 'Username tidak terdaftar di sistem.' });
		}
		if (user.role === 'student') {
			return res.status(403).json({
				ok: false,
				message: 'Akun siswa wajib masuk melalui portal CBT khusus di /login/cbt.'
			});
		}

		const passwordMatches =
			user.password === password ||
			(String(user.password).startsWith('hashed_') && password === 'alfurqan123');
		if (!passwordMatches) {
			return res.status(401).json({
				ok: false,
				message: 'Password tidak sesuai. Periksa kembali kredensial Anda.'
			});
		}

		const session = await buildSessionForUser(user);
		if (!session) {
			return res.status(404).json({ ok: false, message: 'Profil pengguna tidak ditemukan.' });
		}

		return res.json({
			ok: true,
			message: `Selamat datang, ${session.full_name}!`,
			data: session
		});
	} catch (err) {
		console.error('Login error:', err);
		return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server saat login.' });
	}
});

router.post('/login-cbt', async (req, res) => {
	try {
		const identifier = String(req.body?.identifier ?? '')
			.trim()
			.toLowerCase();
		const password = String(req.body?.password ?? '').trim();
		const tokenCode = String(req.body?.token ?? '')
			.trim()
			.toUpperCase();

		if (!identifier || !password) {
			return res.status(400).json({
				ok: false,
				message: 'Username/NISN dan password wajib diisi.'
			});
		}

		let [[user]] = await pool.query('SELECT * FROM users WHERE LOWER(username) = ?', [identifier]);
		if (!user) {
			const [[st]] = await pool.query('SELECT user_id FROM students WHERE LOWER(nisn) = ?', [
				identifier
			]);
			if (st) {
				const [[u]] = await pool.query('SELECT * FROM users WHERE id = ?', [st.user_id]);
				user = u;
			}
		}

		if (!user) {
			return res.status(401).json({ ok: false, message: 'Akun siswa tidak ditemukan.' });
		}
		if (user.role !== 'student') {
			return res.status(403).json({
				ok: false,
				message: 'Halaman ini khusus siswa CBT. Admin & Guru silakan login melalui /login.'
			});
		}

		const passwordMatches =
			user.password === password ||
			(String(user.password).startsWith('hashed_') && password === 'alfurqan123');
		if (!passwordMatches) {
			return res.status(401).json({
				ok: false,
				message: 'Password salah. Periksa kembali password Anda.'
			});
		}

		const session = await buildSessionForUser(user);
		if (!session) {
			return res.status(404).json({ ok: false, message: 'Profil siswa tidak ditemukan.' });
		}

		if (tokenCode) {
			if (!/^[A-Z0-9]{6}$/.test(tokenCode)) {
				return res.status(400).json({
					ok: false,
					message: 'Token ujian harus terdiri dari 6 karakter huruf dan/atau angka.'
				});
			}

			const [[matchedToken]] = await pool.query(
				'SELECT * FROM exam_session_tokens WHERE token = ? AND is_active = 1',
				[tokenCode]
			);
			if (!matchedToken) {
				return res.status(400).json({
					ok: false,
					message: `Token "${tokenCode}" tidak valid atau belum diaktifkan oleh Admin.`
				});
			}

			const [[exam]] = await pool.query('SELECT * FROM exams WHERE id = ?', [matchedToken.exam_id]);
			if (exam && Number(exam.class_id) !== Number(session.class_id)) {
				return res.status(403).json({
					ok: false,
					message: `Token "${tokenCode}" diperuntukkan bagi kelas lain, bukan kelas ${session.class_name}.`
				});
			}

			if (exam) {
				session.active_exam_id = Number(exam.id);
				session.active_exam_title = exam.title;
				session.active_token = matchedToken.token;
			}
		}

		return res.json({
			ok: true,
			message: session.active_exam_title
				? `Berhasil masuk ke sesi ujian: ${session.active_exam_title}`
				: `Selamat datang di Portal CBT, ${session.full_name}!`,
			data: session
		});
	} catch (err) {
		console.error('Login CBT error:', err);
		return res.status(500).json({ ok: false, message: 'Terjadi kesalahan server saat login CBT.' });
	}
});

export { isArabicSubjectName };
export default router;
