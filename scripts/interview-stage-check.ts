/**
 * Before the interview scheduling links go live: applications that were moved to the interview stage in the old
 * spreadsheet (stage INTERVIEW) now read "Passed screening", and the applicant's dashboard says the next step is an
 * interview. For the ones whose interview already took place, that is wrong. This lists every application at Passed
 * screening that never had a scheduling link or booking.
 *
 *   npx tsx scripts/interview-stage-check.ts           list them, no change
 *   npx tsx scripts/interview-stage-check.ts --apply   move those whose hand-set interview day has passed (Korea time)
 *                                                      to Interview done, through the normal workflow (audit entry,
 *                                                      applicant timeline); the others are only listed
 *
 * Rows without an interview date are left to admissions: send a link from Applications, or set the step by hand.
 * Uses DATABASE_URL from .env, i.e. the live database. Re-running is safe: a moved application is no longer listed.
 */
import { changeApplicationStep } from "../src/lib/application-workflow";
import { prisma } from "../src/lib/prisma";
import { screenedWithoutLinks } from "../src/lib/interviews";
import { kstDateKey } from "../src/lib/interview-slots";

const apply = process.argv.includes("--apply");
const actor = { id: "script", name: "Interview stage check" };

async function main() {
  const target = new URL(process.env.DATABASE_URL ?? "postgresql://unknown/unknown");
  console.log(`Database: ${target.hostname}${target.pathname}`);
  const rows = await screenedWithoutLinks();
  if (!rows.length) { console.log("No application at Passed screening is without a link or booking."); return; }
  let moved = 0, failed = 0;
  for (const row of rows) {
    const date = row.interviewDate ? kstDateKey(row.interviewDate) : "-";
    const verdict = row.dayOver ? (apply ? "→ Interview done" : "would move to Interview done") : row.interviewDate ? "interview day not over: listed only" : "no interview date: listed only";
    console.log(`${row.id}  ${row.user.email}  ${row.program.title}  interview ${date}  applied ${kstDateKey(row.createdAt)}  ${verdict}`);
    if (!apply || !row.dayOver) continue;
    try {
      await changeApplicationStep(row.id, "INTERVIEWED", actor, row.updatedAt);
      moved++;
    } catch (error) {
      failed++;
      console.error(`  not moved: ${error instanceof Error ? error.message : error}`);
    }
  }
  const ready = rows.filter((row) => row.dayOver).length;
  console.log(`${rows.length} listed; ${ready} with a past interview day${apply ? `: ${moved} moved, ${failed} failed` : " (run with --apply to move them)"}.`);
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
