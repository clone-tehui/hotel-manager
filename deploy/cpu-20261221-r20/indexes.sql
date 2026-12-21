SET lock_timeout='1500ms';
SET statement_timeout='45s';
CREATE INDEX CONCURRENTLY pms_arrival20 ON reservations ("roomId","actualCheckIn" DESC) WHERE "deletedAt" IS NULL AND "actualCheckIn" IS NOT NULL;
CREATE INDEX CONCURRENTLY pms_departure20 ON reservations ("roomId","actualCheckOut" DESC) WHERE "deletedAt" IS NULL AND "actualCheckOut" IS NOT NULL;
CREATE INDEX CONCURRENTLY pms_moves20 ON reservation_logs ("reservationId","createdAt") WHERE action='ROOM_CHANGED';
