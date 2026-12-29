export async function migrate(pool){
  const c=await pool.connect();
  try{
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(314159265)");
    await c.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_role_v2_check') THEN
          ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
          UPDATE users SET role='ADMIN' WHERE role='OPERACIONES';
          ALTER TABLE users ADD CONSTRAINT users_role_v2_check CHECK(role IN ('ADMIN','CLIENTE'));
        END IF;
      END $$;
      ALTER TABLE reservations ADD COLUMN IF NOT EXISTS project TEXT NOT NULL DEFAULT '';
      ALTER TABLE reservations ADD COLUMN IF NOT EXISTS origin_destination TEXT NOT NULL DEFAULT '';
      ALTER TABLE reservations ADD COLUMN IF NOT EXISTS trailer_plate TEXT NOT NULL DEFAULT '';
      ALTER TABLE reservations ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='reservations'::regclass AND conname='reservations_status_v2_check') THEN
          ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_status_check;
          ALTER TABLE reservations ADD CONSTRAINT reservations_status_v2_check CHECK(status IN ('PENDIENTE','ACEPTADA','RECHAZADA','REAGENDADA','CANCELADA','CERRADA'));
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS reservation_documents(
        id SERIAL PRIMARY KEY,reservation_id INT NOT NULL REFERENCES reservations(id),
        author_id INT NOT NULL REFERENCES users(id),file_name TEXT NOT NULL,mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=15728640),
        content BYTEA NOT NULL,sha256 TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS idx_documents_reservation ON reservation_documents(reservation_id);
      CREATE TABLE IF NOT EXISTS reservation_inspections(
        id SERIAL PRIMARY KEY,reservation_id INT NOT NULL REFERENCES reservations(id),
        author_id INT NOT NULL REFERENCES users(id),code TEXT NOT NULL,description TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK(quantity>0),condition TEXT NOT NULL CHECK(condition IN ('PERFECTO','DANO_REPARABLE','DANO_IRREPARABLE','FALTANTE','EXCEDENTE')),
        note TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS idx_inspections_reservation ON reservation_inspections(reservation_id);
      CREATE TABLE IF NOT EXISTS reservation_notification_reads(
        user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,event_id INT NOT NULL REFERENCES reservation_events(id) ON DELETE CASCADE,
        read_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(user_id,event_id));
      CREATE TABLE IF NOT EXISTS reservation_mail_queue(
        id SERIAL PRIMARY KEY,event_id INT UNIQUE NOT NULL REFERENCES reservation_events(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,
        attempts INT NOT NULL DEFAULT 0,next_attempt TIMESTAMPTZ NOT NULL DEFAULT now(),sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    `);
    await c.query("COMMIT");
  }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
}
