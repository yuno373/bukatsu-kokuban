-- 一括生成で入学年度を保存し、現在の学年を自動計算できるようにする
ALTER TABLE users ADD COLUMN entrance_year INTEGER;
