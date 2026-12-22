-- Googleフォーム／Microsoft Forms参考の拡張
ALTER TABLE surveys ADD COLUMN theme_color TEXT DEFAULT 'green';
ALTER TABLE surveys ADD COLUMN allow_edit INTEGER DEFAULT 0;
ALTER TABLE surveys ADD COLUMN is_anonymous INTEGER DEFAULT 0;
ALTER TABLE surveys ADD COLUMN thanks_message TEXT;
ALTER TABLE survey_questions ADD COLUMN is_required INTEGER;
ALTER TABLE survey_questions ADD COLUMN help_text TEXT;
ALTER TABLE survey_questions ADD COLUMN section_title TEXT;
ALTER TABLE survey_questions ADD COLUMN show_if TEXT;
ALTER TABLE survey_questions ADD COLUMN scale_labels TEXT;
UPDATE survey_questions SET is_required = CASE WHEN question_type = 'text' THEN 0 ELSE 1 END WHERE is_required IS NULL;
