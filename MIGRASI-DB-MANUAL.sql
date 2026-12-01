-- OPSIONAL. Server versi baru sudah menambahkan kolom ini otomatis saat pendaftaran pertama.
-- Jika ingin menjalankan manual: Cloudflare Dashboard > Storage & Databases > D1 > (database KAU) > Console.
-- Jalankan satu per satu; abaikan error "duplicate column name" (artinya kolom sudah ada).
ALTER TABLE users ADD COLUMN headmaster_name TEXT;
ALTER TABLE users ADD COLUMN headmaster_nip TEXT;
ALTER TABLE users ADD COLUMN teacher_role TEXT;
ALTER TABLE users ADD COLUMN subject TEXT;
ALTER TABLE users ADD COLUMN class_name TEXT;
