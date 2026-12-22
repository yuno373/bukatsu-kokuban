-- 相談所の匿名オプション用フラグ（1=匿名。先生側には生徒名を出さない）
ALTER TABLE consultations ADD COLUMN is_anonymous INTEGER DEFAULT 0;
