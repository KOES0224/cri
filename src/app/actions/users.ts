"use server";

import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { cancelReleasedEvents, releaseInterviewsOf } from "@/lib/interviews";
import { revalidatePath } from "next/cache";
import { forgetMarketingConsent } from "@/lib/marketing-consent";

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
    // The account's applications go with it (cascade); their interview times are freed and calendar events deleted.
    const { released, email } = await prisma.$transaction(async (tx) => {
      const applications = await tx.application.findMany({ where: { userId }, select: { id: true } });
      const events = await releaseInterviewsOf(tx, applications.map((app) => app.id));
      const deleted = await tx.user.delete({ where: { id: userId }, select: { email: true } });
      return { released: events, email: deleted.email };
    });
    await cancelReleasedEvents(released);
    // The address's advertising consent and its log go with the account (rows linked to it cascade already).
    await forgetMarketingConsent(email);
    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/interviews");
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
    const { password, sessionVersion, ...safeUser } = user;
    return { ...safeUser, notifications: Array.from(new Map([...safeUser.notifications, ...safeUser.leads.flatMap(lead => lead.notifications)].map(item => [item.id,item])).values()).sort((a,b) => a.dueDate.getTime() - b.dueDate.getTime()) };
  } catch (error) {
    console.error("Failed to fetch user details:", error);
    return null;
  }
}

