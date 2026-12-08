-- CreateTable
CREATE TABLE "bench_seats" (
    "id" SERIAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "bench_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bench_bookings" (
    "id" SERIAL NOT NULL,
    "seat_id" INTEGER NOT NULL,
    "strategy" TEXT NOT NULL,
    "user_ref" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bench_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bench_bookings_strategy_seat_id_idx" ON "bench_bookings"("strategy", "seat_id");
