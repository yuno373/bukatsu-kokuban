-- 監査ログに実行者名・対象者名を保存（削除・改名後も誰か分かるように）
-- アプリ側でも自動で列追加するため、手動実行は必須ではない
ALTER TABLE audit_logs ADD COLUMN actor_name TEXT;
ALTER TABLE audit_logs ADD COLUMN target_name TEXT;
