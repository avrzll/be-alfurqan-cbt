function parseJsonSafe(raw) {
	if (!raw) return null;
	if (typeof raw === 'object') return raw;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

export async function loadFullBootstrapPayload(connOrPool) {
	const [
		[users],
		[classes],
		[subjects],
		[teachers],
		[teacher_subjects],
		[students],
		[exams],
		[questions],
		[question_options],
		[question_matching_pairs],
		[exam_attempts],
		[student_answers],
		[tokenRows],
		[timerRows]
	] = await Promise.all([
		connOrPool.query('SELECT id, username, password, role, created_at FROM users ORDER BY id ASC'),
		connOrPool.query('SELECT id, class_name FROM classes ORDER BY id ASC'),
		connOrPool.query('SELECT id, subject_name, is_compulsory FROM subjects ORDER BY id ASC'),
		connOrPool.query(
			'SELECT niy, user_id, full_name, teacher_type, homeroom_class_id FROM teachers ORDER BY niy ASC'
		),
		connOrPool.query('SELECT id, teacher_niy, subject_id FROM teacher_subjects ORDER BY id ASC'),
		connOrPool.query(
			'SELECT nisn, user_id, nis, full_name, class_id FROM students ORDER BY nisn ASC'
		),
		connOrPool.query(
			'SELECT id, subject_id, class_id, created_by_niy, title, duration_minutes, start_time, end_time, remedial_enabled, remedial_kkm FROM exams ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT id, exam_id, question_type, question_text, points, media_json, essay_rubric, allow_photo_answer FROM questions ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT id, question_id, option_text, option_image_json, is_correct FROM question_options ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT id, question_id, left_statement, left_image_json, right_statement, right_image_json FROM question_matching_pairs ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT id, exam_id, student_nisn, started_at, submitted_at, total_score, status, is_remedial_active, remedial_taken, first_attempt_score, remedial_score, remedial_started_at, remedial_submitted_at FROM exam_attempts ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT id, attempt_id, question_id, selected_option_id, matching_pair_id, selected_right_pair_id, essay_text, answer_photo_json, score_earned FROM student_answers ORDER BY id ASC'
		),
		connOrPool.query(
			'SELECT exam_id, token, is_active, activated_at FROM exam_session_tokens ORDER BY exam_id ASC'
		),
		connOrPool.query('SELECT attempt_id, remaining_seconds FROM attempt_timers ORDER BY attempt_id ASC')
	]);

	const db = {
		users: users.map((u) => ({
			id: Number(u.id),
			username: u.username,
			password: u.password,
			role: u.role,
			created_at: String(u.created_at)
		})),
		classes: classes.map((c) => ({
			id: Number(c.id),
			class_name: c.class_name
		})),
		subjects: subjects.map((s) => ({
			id: Number(s.id),
			subject_name: s.subject_name,
			is_compulsory: Boolean(s.is_compulsory)
		})),
		teachers: teachers.map((t) => ({
			niy: t.niy,
			user_id: Number(t.user_id),
			full_name: t.full_name,
			teacher_type: t.teacher_type,
			homeroom_class_id: t.homeroom_class_id !== null ? Number(t.homeroom_class_id) : null
		})),
		teacher_subjects: teacher_subjects.map((ts) => ({
			id: Number(ts.id),
			teacher_niy: ts.teacher_niy,
			subject_id: Number(ts.subject_id)
		})),
		students: students.map((st) => ({
			nisn: st.nisn,
			user_id: Number(st.user_id),
			nis: st.nis,
			full_name: st.full_name,
			class_id: Number(st.class_id)
		})),
		exams: exams.map((e) => ({
			id: Number(e.id),
			subject_id: Number(e.subject_id),
			class_id: Number(e.class_id),
			created_by_niy: e.created_by_niy,
			title: e.title,
			duration_minutes: Number(e.duration_minutes),
			start_time: String(e.start_time),
			end_time: String(e.end_time),
			remedial_enabled: Boolean(e.remedial_enabled),
			remedial_kkm: Number(e.remedial_kkm ?? 75)
		})),
		questions: questions.map((q) => ({
			id: Number(q.id),
			exam_id: Number(q.exam_id),
			question_type: q.question_type,
			question_text: q.question_text,
			points: Number(q.points),
			media: parseJsonSafe(q.media_json),
			essay_rubric: q.essay_rubric ?? undefined,
			allow_photo_answer: Boolean(q.allow_photo_answer)
		})),
		question_options: question_options.map((o) => ({
			id: Number(o.id),
			question_id: Number(o.question_id),
			option_text: o.option_text,
			option_image: parseJsonSafe(o.option_image_json),
			is_correct: Boolean(o.is_correct)
		})),
		question_matching_pairs: question_matching_pairs.map((p) => ({
			id: Number(p.id),
			question_id: Number(p.question_id),
			left_statement: p.left_statement,
			left_image: parseJsonSafe(p.left_image_json),
			right_statement: p.right_statement,
			right_image: parseJsonSafe(p.right_image_json)
		})),
		exam_attempts: exam_attempts.map((a) => ({
			id: Number(a.id),
			exam_id: Number(a.exam_id),
			student_nisn: a.student_nisn,
			started_at: String(a.started_at),
			submitted_at: a.submitted_at ? String(a.submitted_at) : null,
			total_score: Number(a.total_score),
			status: a.status,
			is_remedial_active: Boolean(a.is_remedial_active),
			remedial_taken: Boolean(a.remedial_taken),
			first_attempt_score:
				a.first_attempt_score !== null && a.first_attempt_score !== undefined
					? Number(a.first_attempt_score)
					: null,
			remedial_score:
				a.remedial_score !== null && a.remedial_score !== undefined
					? Number(a.remedial_score)
					: null,
			remedial_started_at: a.remedial_started_at ? String(a.remedial_started_at) : null,
			remedial_submitted_at: a.remedial_submitted_at ? String(a.remedial_submitted_at) : null
		})),
		student_answers: student_answers.map((ans) => ({
			id: Number(ans.id),
			attempt_id: Number(ans.attempt_id),
			question_id: Number(ans.question_id),
			selected_option_id:
				ans.selected_option_id !== null ? Number(ans.selected_option_id) : null,
			matching_pair_id:
				ans.matching_pair_id !== null ? Number(ans.matching_pair_id) : null,
			selected_right_pair_id:
				ans.selected_right_pair_id !== null ? Number(ans.selected_right_pair_id) : null,
			essay_text: ans.essay_text ?? null,
			answer_photo: parseJsonSafe(ans.answer_photo_json),
			score_earned: Number(ans.score_earned)
		}))
	};

	const examTokens = tokenRows.map((t) => ({
		exam_id: Number(t.exam_id),
		token: t.token,
		is_active: Boolean(t.is_active),
		activated_at: t.activated_at ? String(t.activated_at) : null
	}));

	const attemptTimers = {};
	for (const row of timerRows) {
		attemptTimers[Number(row.attempt_id)] = Number(row.remaining_seconds);
	}

	return { db, examTokens, attemptTimers };
}
