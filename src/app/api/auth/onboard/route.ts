import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendMetaEvent } from "@/lib/meta/capi";
import { recordMarketingConsent } from "@/lib/marketing-consent";

// Error responses are plain-text stable codes (unauthorized | role | server) mapped to `auth.onboarding.errors` in src/i18n;
// 409 "already" means the account had chosen its role before (the page then simply carries on).
function generateStudentCode() {
  return Math.floor(10000000 + Math.random() * 90000000).toString(); // 8 digit random string
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return new NextResponse("unauthorized", { status: 401 });
    }

    const body = await request.json();
    const { role } = body;
    // Optional advertising consents from the onboarding form; anything but true counts as not ticked.
    // Absent (a page loaded before the consent boxes existed) means "not asked", never "declined".
    const marketingUse = typeof body?.marketingUse === "boolean" ? body.marketingUse : undefined;
    const marketingEmail = typeof body?.marketingEmail === "boolean" ? body.marketingEmail : undefined;
    const locale = body?.locale === "ko" ? "ko" : body?.locale === "en" ? "en" : null;

    if (role !== "STUDENT" && role !== "PARENT") {
      return new NextResponse("role", { status: 400 });
    }

    // Only an account that has not chosen yet is set up here: a new Google sign-up is a STUDENT without a student code.
    // A returning member, a parent or an administrator is never changed, counted as a new sign-up or asked again.
    const current = await prisma.user.findUnique({ where: { email: session.user.email }, select: { role: true, studentCode: true } });
    if (!current) return new NextResponse("unauthorized", { status: 401 });
    if (current.role !== "STUDENT" || current.studentCode) return new NextResponse("already", { status: 409 });

    let studentCode = null;
    if (role === "STUDENT") {
      let isUnique = false;
      while (!isUnique) {
        studentCode = generateStudentCode();
        const checkExistingCode = await prisma.user.findUnique({
          where: { studentCode },
        });
        if (!checkExistingCode) {
          isUnique = true;
        }
      }
    }

    // Conditional on the same state, so two submits racing each other change the account once.
    const { count } = await prisma.user.updateMany({
      where: { email: session.user.email, role: "STUDENT", studentCode: null },
      data: {
        role,
        studentCode,
      },
    });
    if (count !== 1) return new NextResponse("already", { status: 409 });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: session.user.email } });

    // Ticked → agreed; unticked → "declined" only if nothing was recorded before. Never fails onboarding.
    await recordMarketingConsent({ email: user.email, userId: user.id, choices: { MARKETING_USE: marketingUse, EMAIL: marketingEmail }, source: "ONBOARDING", locale });

    // Google sign-ups complete registration here; the browser fires the same event id.
    const [firstName, ...rest] = (user.name || "").split(/\s+/);
    const { data: tracking } = await sendMetaEvent({ name: "CompleteRegistration", eventId: user.id, person: { email: user.email, firstName, lastName: rest.join(" "), externalId: user.id }, data: { content_name: role.toLowerCase(), status: true } });
    return NextResponse.json({ success: true, role, studentCode, tracking, eventId: user.id });
  } catch (error: any) {
    console.error("ONBOARDING_ERROR", error);
    return new NextResponse("server", { status: 500 });
  }
}
