-- DropIndex
DROP INDEX "attendance_bookingId_kind_key";

-- CreateIndex
CREATE INDEX "attendance_bookingId_kind_idx" ON "attendance"("bookingId", "kind");

-- One live (non-rejected) row per booking and kind. See prisma/manual/002_attendance_one_live_per_kind.sql
CREATE UNIQUE INDEX "attendance_one_live_per_kind"
  ON "attendance" ("bookingId", "kind")
  WHERE "verdict" <> 'REJECTED';
