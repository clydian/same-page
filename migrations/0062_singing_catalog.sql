-- NULL means derive from the original library association. JSON null is an explicit move out.
ALTER TABLE sight_singing_questions ADD COLUMN piece TEXT;
-- Per edition so replacing a score cannot reopen restricted lanes on an older edition.
ALTER TABLE sight_singing_question_versions ADD COLUMN singing_parts TEXT;
