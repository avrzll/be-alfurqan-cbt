-- ============================================================================
-- AL-FURQAN CBT — MySQL Database Schema (`cbt_alfurqan`)
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `cbt_alfurqan`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `cbt_alfurqan`;

-- 1. Tabel Autentikasi Pengguna
CREATE TABLE IF NOT EXISTS `users` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `username` VARCHAR(100) NOT NULL,
  `password` VARCHAR(255) NOT NULL,
  `role` ENUM('admin', 'teacher', 'student') NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Tabel Kelas
CREATE TABLE IF NOT EXISTS `classes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `class_name` VARCHAR(80) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_classes_name` (`class_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Tabel Mata Pelajaran
CREATE TABLE IF NOT EXISTS `subjects` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `subject_name` VARCHAR(150) NOT NULL,
  `is_compulsory` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_subjects_name` (`subject_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Tabel Guru
CREATE TABLE IF NOT EXISTS `teachers` (
  `niy` VARCHAR(32) NOT NULL,
  `user_id` INT NOT NULL,
  `full_name` VARCHAR(160) NOT NULL,
  `teacher_type` ENUM('homeroom_teacher', 'subject_teacher') NOT NULL,
  `homeroom_class_id` INT NULL,
  PRIMARY KEY (`niy`),
  UNIQUE KEY `uq_teachers_user_id` (`user_id`),
  CONSTRAINT `fk_teachers_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_teachers_homeroom_class` FOREIGN KEY (`homeroom_class_id`) REFERENCES `classes` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Tabel Relasi Guru & Mata Pelajaran
CREATE TABLE IF NOT EXISTS `teacher_subjects` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `teacher_niy` VARCHAR(32) NOT NULL,
  `subject_id` INT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_teacher_subject` (`teacher_niy`, `subject_id`),
  CONSTRAINT `fk_ts_teacher` FOREIGN KEY (`teacher_niy`) REFERENCES `teachers` (`niy`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_ts_subject` FOREIGN KEY (`subject_id`) REFERENCES `subjects` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Tabel Siswa
CREATE TABLE IF NOT EXISTS `students` (
  `nisn` VARCHAR(32) NOT NULL,
  `user_id` INT NOT NULL,
  `nis` VARCHAR(32) NOT NULL,
  `full_name` VARCHAR(160) NOT NULL,
  `class_id` INT NOT NULL,
  PRIMARY KEY (`nisn`),
  UNIQUE KEY `uq_students_user_id` (`user_id`),
  UNIQUE KEY `uq_students_nis` (`nis`),
  CONSTRAINT `fk_students_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_students_class` FOREIGN KEY (`class_id`) REFERENCES `classes` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Tabel Paket Ujian
CREATE TABLE IF NOT EXISTS `exams` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `subject_id` INT NOT NULL,
  `class_id` INT NOT NULL,
  `created_by_niy` VARCHAR(32) NOT NULL,
  `title` VARCHAR(220) NOT NULL,
  `duration_minutes` INT NOT NULL DEFAULT 60,
  `start_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `end_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `remedial_enabled` TINYINT(1) NOT NULL DEFAULT 0,
  `remedial_kkm` INT NOT NULL DEFAULT 75,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_exams_subject` FOREIGN KEY (`subject_id`) REFERENCES `subjects` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_exams_class` FOREIGN KEY (`class_id`) REFERENCES `classes` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_exams_teacher` FOREIGN KEY (`created_by_niy`) REFERENCES `teachers` (`niy`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Tabel Butir Soal (termasuk media gambar/video/audio & opsi essay/foto Arab)
CREATE TABLE IF NOT EXISTS `questions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `exam_id` INT NOT NULL,
  `question_type` ENUM('multiple_choice', 'multiple_response', 'matching', 'essay') NOT NULL,
  `question_text` TEXT NOT NULL,
  `points` DECIMAL(6,2) NOT NULL DEFAULT 20.00,
  `media_json` LONGTEXT NULL,
  `essay_rubric` TEXT NULL,
  `allow_photo_answer` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_questions_exam` FOREIGN KEY (`exam_id`) REFERENCES `exams` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Tabel Opsi Jawaban (PG & PG Kompleks, teks maupun gambar)
CREATE TABLE IF NOT EXISTS `question_options` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `question_id` INT NOT NULL,
  `option_text` TEXT NOT NULL,
  `option_image_json` LONGTEXT NULL,
  `is_correct` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_qopts_question` FOREIGN KEY (`question_id`) REFERENCES `questions` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Tabel Pasangan Menjodohkan (kiri/kanan teks maupun gambar)
CREATE TABLE IF NOT EXISTS `question_matching_pairs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `question_id` INT NOT NULL,
  `left_statement` TEXT NOT NULL,
  `left_image_json` LONGTEXT NULL,
  `right_statement` TEXT NOT NULL,
  `right_image_json` LONGTEXT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_qpairs_question` FOREIGN KEY (`question_id`) REFERENCES `questions` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Tabel Sesi Pengerjaan & Nilai Akhir Ujian (termasuk tracking Remedial)
CREATE TABLE IF NOT EXISTS `exam_attempts` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `exam_id` INT NOT NULL,
  `student_nisn` VARCHAR(32) NOT NULL,
  `started_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `submitted_at` DATETIME NULL,
  `total_score` DECIMAL(6,2) NOT NULL DEFAULT 0.00,
  `status` ENUM('in_progress', 'submitted') NOT NULL DEFAULT 'in_progress',
  `is_remedial_active` TINYINT(1) NOT NULL DEFAULT 0,
  `remedial_taken` TINYINT(1) NOT NULL DEFAULT 0,
  `first_attempt_score` DECIMAL(6,2) NULL,
  `remedial_score` DECIMAL(6,2) NULL,
  `remedial_started_at` DATETIME NULL,
  `remedial_submitted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_attempt_exam_student` (`exam_id`, `student_nisn`),
  CONSTRAINT `fk_attempts_exam` FOREIGN KEY (`exam_id`) REFERENCES `exams` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_attempts_student` FOREIGN KEY (`student_nisn`) REFERENCES `students` (`nisn`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Tabel Detail Jawaban Siswa (PG, PGK, Menjodohkan, Uraian Teks & Foto Arab)
CREATE TABLE IF NOT EXISTS `student_answers` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `attempt_id` INT NOT NULL,
  `question_id` INT NOT NULL,
  `selected_option_id` INT NULL,
  `matching_pair_id` INT NULL,
  `selected_right_pair_id` INT NULL,
  `essay_text` LONGTEXT NULL,
  `answer_photo_json` LONGTEXT NULL,
  `score_earned` DECIMAL(6,2) NOT NULL DEFAULT 0.00,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_answers_attempt` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_answers_question` FOREIGN KEY (`question_id`) REFERENCES `questions` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Tabel Token Sesi Ujian (6 digit alfanumerik)
CREATE TABLE IF NOT EXISTS `exam_session_tokens` (
  `exam_id` INT NOT NULL,
  `token` VARCHAR(6) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 0,
  `activated_at` DATETIME NULL,
  PRIMARY KEY (`exam_id`),
  CONSTRAINT `fk_tokens_exam` FOREIGN KEY (`exam_id`) REFERENCES `exams` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Tabel Sisa Waktu Timer Pengerjaan
CREATE TABLE IF NOT EXISTS `attempt_timers` (
  `attempt_id` INT NOT NULL,
  `remaining_seconds` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`attempt_id`),
  CONSTRAINT `fk_timers_attempt` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
