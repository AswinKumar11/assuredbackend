-- One live check-in and one live check-out per booking. REJECTED rows are
-- evidence of blocked or failed attempts and may repeat; the partial index
-- keeps the "duplicate submissions collapse" guarantee for everything else.

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_one_live_per_kind"
  ON "attendance" ("bookingId", "kind")
  WHERE "verdict" <> 'REJECTED';
