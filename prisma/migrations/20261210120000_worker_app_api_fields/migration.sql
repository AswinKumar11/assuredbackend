-- CreateEnum
CREATE TYPE "WomenFlag" AS ENUM ('WOMEN_ONLY', 'WOMEN_PREFERRED');

-- AlterTable
ALTER TABLE "companies" ADD COLUMN     "areaLabel" TEXT,
ADD COLUMN     "areaLabelTa" TEXT,
ADD COLUMN     "verifiedVenue" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "requirements" ADD COLUMN     "womenFlag" "WomenFlag",
ADD COLUMN     "requirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "requirementsTa" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "transportTerms" TEXT,
ADD COLUMN     "transportTermsTa" TEXT;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "declineReasonCode" TEXT,
ADD COLUMN     "noShowReasonCode" TEXT;

-- AlterTable
ALTER TABLE "attendance" ADD COLUMN     "locationProvider" TEXT,
ADD COLUMN     "locationFixAt" TIMESTAMP(3),
ADD COLUMN     "blockedOnDevice" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "roles" (
    "code" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "labelTa" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("code")
);
