/**
 * Production initial baseline:
 * Provisions only the root administrator account so the school admin can log in
 * and populate real classes, subjects, teachers, students, and exam packages.
 */
export function createInitialSeedData() {
	return {
		users: [
			{
				id: 1,
				username: 'admin.alfurqan',
				password: 'hashed_admin_password',
				role: 'admin',
				created_at: '2026-07-01 07:30:00'
			}
		],
		classes: [],
		subjects: [],
		teachers: [],
		teacher_subjects: [],
		students: [],
		exams: [],
		questions: [],
		question_options: [],
		question_matching_pairs: [],
		exam_attempts: [],
		student_answers: [],
		exam_session_tokens: [],
		attempt_timers: {}
	};
}
