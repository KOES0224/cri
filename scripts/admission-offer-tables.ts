/**
 * After the acceptance-letter feature is merged: the two new tables (AdmissionOffer, AcceptanceLetter) are empty, and
 * every Vercel build runs `prisma db push` on the live database, so a build of any branch cut before the feature would
 * drop them silently while they stay empty (docs/admissions-automation.md, "Deploying"). One row in either table makes
 * such a build fail instead of dropping anything.
 *
 *   npx tsx scripts/admission-offer-tables.ts           check the tables and list what --apply would write, no change
 *   npx tsx scripts/admission-offer-tables.ts --apply   write one offer row ("no scholarship", no letter) for every
 *                                                       application that is already at Passed interview or Enrolled
 *
 * Those rows only say what is true of them: accepted before acceptance letters existed, no scholarship on record, no
 * letter emailed. Their list rows then read "Accepted without a letter". Nothing is emailed and no step changes.
 * Run it AFTER the merge to main, never before: a row written while main still lacks the tables makes main's own builds
 * fail. Uses DATABASE_URL from .env, i.e. the live database. Re-running is safe: existing rows are left alone.
 */
import { prisma } from "../src/lib/prisma";
import { stepWhere } from "../src/lib/application-pipeline";

const apply = process.argv.includes("--apply");

async function main() {
  const target = new URL(process.env.DATABASE_URL ?? "postgresql://unknown/unknown");
  console.log(`Database: ${target.hostname}${target.pathname}`);
  let offers: number, letters: number;
  try {
    [offers, letters] = await Promise.all([prisma.admissionOffer.count(), prisma.acceptanceLetter.count()]);
  } catch (error) {
    if (error instanceof TypeError) {
      // prisma.admissionOffer is undefined: this checkout's generated client is older than the schema.
      console.error("The Prisma client on this machine does not know the two tables yet. Run `npx prisma generate`, then run this again. Nothing is wrong with the database.");
    } else {
      console.error(`The tables cannot be read: ${error instanceof Error ? error.message.split("\n").pop() : error}`);
      console.error("They are created by the first build that includes the feature. If they were dropped, redeploy main and run this again.");
    }
    process.exitCode = 1;
    return;
  }
  console.log(`AdmissionOffer rows: ${offers} · AcceptanceLetter rows: ${letters}`);
  const accepted = await prisma.application.findMany({ where: { OR: [stepWhere("OFFERED"), stepWhere("ENROLLED")] }, orderBy: { createdAt: "asc" }, select: { id: true, user: { select: { email: true } }, program: { select: { title: true } } } });
  const have = new Set((await prisma.admissionOffer.findMany({ where: { applicationId: { in: accepted.map((app) => app.id) } }, select: { applicationId: true } })).map((row) => row.applicationId));
  const missing = accepted.filter((app) => !have.has(app.id));
  console.log(`${accepted.length} applications at Passed interview or Enrolled; ${missing.length} without an offer row.`);
  if (!missing.length) {
    console.log(offers + letters > 0 ? "Nothing to write: the tables already hold rows, so older branches' builds fail instead of dropping them." : "Nothing to write, and the tables are still empty: the first acceptance through the dashboard's window writes the first row.");
    return;
  }
  for (const app of missing.slice(0, 20)) console.log(`  ${app.id}  ${app.user.email}  ${app.program.title}`);
  if (missing.length > 20) console.log(`  … and ${missing.length - 20} more`);
  if (!apply) { console.log("Run with --apply to write these rows (no scholarship, no letter; nothing is emailed)."); return; }
  const written = await prisma.admissionOffer.createMany({ data: missing.map((app) => ({ applicationId: app.id, setBy: "Backfill script" })), skipDuplicates: true });
  console.log(`${written.count} offer rows written. Older branches now need main merged in before their next build.`);
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
