-- 解約（学校停止）から15日後の学校データ自動削除
-- アプリ起動時（src/school.ts ensureSchools）にも自動で同じ列追加が行われるため、
-- このファイルの手動実行は必須ではない。
-- 停止時に suspended_at を記録し、15日経過で src/school-deletion.ts が
-- 対象校のデータだけを削除する。15日以内に再開すれば suspended_at が消え取り消される。

ALTER TABLE schools ADD COLUMN suspended_at DATETIME;

-- この機能より前から停止中だった学校は、最終更新日時を停止日時として扱う
UPDATE schools SET suspended_at = updated_at
WHERE status = 'suspended' AND suspended_at IS NULL;
