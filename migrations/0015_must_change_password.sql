-- 初期パスワード強制変更フラグ。未セットアップの既存ユーザーにだけ立てる。
ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0;
UPDATE users SET must_change_password = 1 WHERE first_login = 1;
