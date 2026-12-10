"use server";

import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { cancelReleasedEvents, releaseInterviewsOf } from "@/lib/interviews";
import { revalidatePath } from "next/cache";
import { forgetMarketingConsent } from "@/lib/marketing-consent";
import { emailsToMatch, sameEmail } from "@/lib/lead-history";

export async function getUsers() {
  await requireAdmin();
  try {
    return await prisma.user.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, email: true, role: true, studentCode: true, isAgency: true, agencyName: true, createdAt: true }
    });
  } catch (error) {
    console.error("Failed to fetch users:", error);
    throw new Error("Failed to fetch users.");
  }
}

export async function updateUserRole(userId: string, activeRole: string) {
  const admin = await requireAdmin();
  if (!["ADMIN", "STUDENT", "PARENT"].includes(activeRole)) return { success: false, error: "Invalid role." };
  if (admin.id === userId && activeRole !== "ADMIN") return { success: false, error: "Ask another administrator to change your role." };
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { role: activeRole },
    });
    revalidatePath("/dashboard/users");
    return { success: true };
  } catch (error) {
    console.error("Failed to update user role:", error);
    return { success: false, error: "Failed to update user role." };
  }
}

export async function updateUserAgency(userId: string, isAgency: boolean, agencyName: string | null) {
  await requireAdmin();
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { isAgency, agencyName },
    });
    revalidatePath("/dashboard/users");
    return { success: true };
  } catch (error) {
    console.error("Failed to update user agency details:", error);
    return { success: false, error: "Failed to update agency status." };
  }
}

export async function deleteUser(userId: string) {
  const admin = await requireAdmin();
  if (admin.id === userId) return { success: false, error: "You cannot delete your own administrator account." };
  try {
    // One transaction: the account's applications go with it (cascade), so their interview times are freed first;
    // the person's customer records keep an email opt-out and the address's consent state and log are deleted before
    // the account (its linked consent rows cascade with it), so a refusal is never lost.
    const released = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
      const applications = await tx.application.findMany({ where: { userId }, select: { id: true } });
      const events = await releaseInterviewsOf(tx, applications.map((app) => app.id));
      await forgetMarketingConsent({ email: user.email, userId: user.id }, tx);
      await tx.user.delete({ where: { id: userId } });
      return events;
    }, { timeout: 20_000 });
    // Calendar events are deleted after the commit (Google is outside the transaction).
    await cancelReleasedEvents(released);
    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/interviews");
    revalidatePath("/dashboard/contacts");
    return { success: true };
  } catch (error) {
    console.error("Failed to delete user:", error);
    return { success: false, error: "Failed to delete user." };
  }
}

export async function getUserDetails(id: string) {
  await requireAdmin();
  try {
    const user = await prisma.user.findUnique({
      where: { id },
      include: {
        applications: {
          include: {
            program: true,
            steps: { orderBy: { order: 'asc' } }
          },
          orderBy: { createdAt: 'desc' }
        },
        activities: {
          orderBy: { createdAt: 'desc' }
        },
        notifications: {
          orderBy: { dueDate: 'asc' }
        },
        enrollments: { include: { program: { select: { title: true } } } },
        parent: { select: { id: true, name: true, email: true, isAgency: true, agencyName: true } },
        children: { select: { id: true, name: true, email: true, studentCode: true }, orderBy: { name: 'asc' } },
        leads: {
          include: {
            notifications: { orderBy: { dueDate: "asc" } },
            activities: {
              orderBy: { createdAt: 'desc' }
            }
          }
        }
      }
    });
    if (!user) return null;
    // Inquiries sent from the same email without signing in belong to this person too. The database match is a
    // pattern ("_" matches any character), so each row is confirmed as the same address.
    const [email] = emailsToMatch(user.email);
    const emailLeads = email ? (await prisma.lead.findMany({
      where: { userId: null, email: { equals: email, mode: "insensitive" } },
      include: { notifications: { orderBy: { dueDate: "asc" } }, activities: { orderBy: { createdAt: "desc" } } },
    })).filter(lead => sameEmail(lead.email, email)) : [];
    const { password, sessionVersion, ...linkedUser } = user;
    const safeUser = { ...linkedUser, leads: [...linkedUser.leads, ...emailLeads] };
    return { ...safeUser, notifications: Array.from(new Map([...safeUser.notifications, ...safeUser.leads.flatMap(lead => lead.notifications)].map(item => [item.id,item])).values()).sort((a,b) => a.dueDate.getTime() - b.dueDate.getTime()) };
  } catch (error) {
    console.error("Failed to fetch user details:", error);
    return null;
  }
}

