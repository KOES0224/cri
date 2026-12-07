import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendMetaEvent } from "@/lib/meta/capi";
import { recordMarketingConsent } from "@/lib/marketing-consent";

// Error responses are plain-text stable codes (unauthorized | role | server) mapped to `auth.onboarding.errors` in src/i18n.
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
    const marketingUse = body?.marketingUse === true;
    const marketingEmail = body?.marketingEmail === true;
    const locale = body?.locale === "ko" ? "ko" : body?.locale === "en" ? "en" : null;

    if (role !== "STUDENT" && role !== "PARENT") {
      return new NextResponse("role", { status: 400 });
    }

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

    const user = await prisma.user.update({
      where: { email: session.user.email },
      data: {
        role,
        studentCode,
      },
    });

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
