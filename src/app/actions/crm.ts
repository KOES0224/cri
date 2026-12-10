"use server";

import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { formatKST } from "@/lib/formatKST";
import { buildLeadHistory, emailsToMatch, isRelatedInquiry, sameEmail } from "@/lib/lead-history";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "ADMIN") {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function getLeads() {
  await requireAdmin();
  return prisma.lead.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      user: {
        select: {
          name: true,
          email: true,
          image: true,
        },
      },
      activities: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
}

export async function createLead(name: string, email?: string) {
  const session = await requireAdmin();
  if (!name.trim()) return { success: false, error: "Name is required" };
  name = name.trim();
  email = email?.trim().toLowerCase();
  if (email) {
    // The database match is a pattern ("_" matches any character), so the address is confirmed as text.
    const duplicate = (await prisma.lead.findMany({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, email: true }, orderBy: { createdAt: "asc" } })).find(lead => sameEmail(lead.email, email));
    if (duplicate) return { success: false, error: "An inquiry with this email already exists. Open it to review the history before adding another.", existingLeadId: duplicate.id };
  }

  try {
    let linkedUserId = null;
    if (email) {
      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser) linkedUserId = existingUser.id;
    }

    const lead = await prisma.lead.create({
      data: {
        name,
        email: email || null,
        userId: linkedUserId,
        createdBy: session.user.id,
        activities: {
          create: {
            action: "NOTE_ADDED",
            adminName: session.user.name || "Admin",
            content: linkedUserId 
               ? "Lead manually created in CRM. Automatically linked to existing portal account via email." 
               : "Lead manually created in CRM.",
          }
        }
      }
    });
    revalidatePath("/dashboard/leads");
    return { success: true, leadId: lead.id };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

const PERSON_SELECT = { id: true, name: true, email: true, image: true, studentCode: true } as const;

export async function getLeadDetails(id: string) {
  await requireAdmin();
  const lead = await prisma.lead.findUnique({
    where: { id },
    include: {
      user: {
        select: PERSON_SELECT,
      },
      activities: {
        orderBy: { createdAt: "asc" },
      },
      notifications: {
        orderBy: { dueDate: "asc" },
      }
    },
  });
  if (!lead) return null;

  // The same person can sign up, talk with us, drop off and write again a year later. Everything we know about them
  // is shown on this inquiry: the notes on their person record and their other inquiries. The person is the linked
  // account or, for an inquiry sent without signing in, the account with the same email. The database match is a
  // pattern (ILIKE), so every row it returns is confirmed with sameEmail / isRelatedInquiry (src/lib/lead-history.ts).
  const [email] = emailsToMatch(lead.email);
  const matchedUser = !lead.user && email
    ? (await prisma.user.findMany({ where: { email: { equals: email, mode: "insensitive" } }, select: PERSON_SELECT })).find(user => sameEmail(user.email, email)) ?? null
    : null;
  const person = lead.user ?? matchedUser;
  const emails = emailsToMatch(lead.email, person?.email);
  const [personRecord, sameEmailOrAccount] = await Promise.all([
    person
      ? prisma.user.findUnique({ where: { id: person.id }, select: { activities: true, notifications: true } })
      : null,
    person || emails.length
      ? prisma.lead.findMany({
          where: { id: { not: lead.id }, OR: [...(person ? [{ userId: person.id }] : []), ...emails.map(value => ({ email: { equals: value, mode: "insensitive" as const } }))] },
          include: { activities: true, notifications: true },
          orderBy: { createdAt: "asc" },
        })
      : [],
  ]);
  const otherLeads = sameEmailOrAccount.filter(other => isRelatedInquiry(other, person?.id ?? null, emails));

  const history = buildLeadHistory(lead, personRecord?.activities ?? [], otherLeads);

  // Reminders of the person record and of the other inquiries are listed too; those of another inquiry carry its name.
  const notifications = Array.from(new Map(
    [
      ...lead.notifications.map(reminder => ({ ...reminder, otherLeadName: null as string | null })),
      ...(personRecord?.notifications ?? []).map(reminder => ({ ...reminder, otherLeadName: null as string | null })),
      ...otherLeads.flatMap(other => other.notifications.map(reminder => ({ ...reminder, otherLeadName: other.name as string | null }))),
    ].map(reminder => [reminder.id, reminder]),
  ).values()).sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());

  return { ...lead, notifications, history, matchedUser, otherLeadCount: otherLeads.length };
}

export async function updateLeadDetails(id: string, data: any) {
  const session = await requireAdmin();
  try {
    const current = await prisma.lead.findUnique({ where: { id }, select: { userId: true } });
    let linkedUserId = undefined;
    if (!current?.userId && data.email) {
      const existingUser = await prisma.user.findUnique({ where: { email: data.email } });
      if (existingUser) linkedUserId = existingUser.id;
    }

    await prisma.lead.update({
      where: { id },
      data: {
        name: data.name,
        email: data.email,
        phone: data.phone,
        grade: data.grade,
        interest: data.interest,
        institution: data.institution,
        agencyName: data.agencyName,
        parentName: data.parentName,
        parentPhone: data.parentPhone,
        kakaoId: data.kakaoId,
        ...(linkedUserId ? { userId: linkedUserId } : {}),
      }
    });
    revalidatePath(`/dashboard/leads/${id}`);
    revalidatePath("/dashboard/leads");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateLeadStatus(id: string, status: string) {
  const session = await requireAdmin();

  if (!["NEW", "CONTACTED", "MET", "ENROLLED", "WAITLISTED", "REJECTED"].includes(status)) return { success: false, error: "Invalid inquiry status." };
  const currentLead = await prisma.lead.findUnique({ where: { id } });
  if (!currentLead) throw new Error("Lead not found");

  if (currentLead.status === status) return { success: true };

  await prisma.lead.update({
    where: { id },
    data: {
      status,
      activities: {
        create: {
          action: "STATUS_CHANGE",
          adminName: session.user.name || "Admin",
          content: `Status updated from ${currentLead.status} to ${status}`,
        },
      },
    },
  });

  revalidatePath(`/dashboard/leads/${id}`);
  revalidatePath("/dashboard/leads");
  return { success: true };
}

export async function addLeadNote(id: string, note: string) {
  const session = await requireAdmin();

  if (!note.trim()) return { success: false, error: "Note cannot be empty" };

  await prisma.lead.update({
    where: { id },
    data: {
      activities: {
        create: {
          action: "NOTE_ADDED",
          adminName: session.user.name || "Admin",
          content: note,
        },
      },
    },
  });

  revalidatePath(`/dashboard/leads/${id}`);
  revalidatePath("/dashboard/users/[id]", "page");
  return { success: true };
}

export async function scheduleNotification(leadId: string, message: string, dueDate: Date) {
  const session = await requireAdmin();
  
  try {
    await prisma.notification.create({
      data: {
        leadId,
        adminName: session.user.name || "Admin",
        message,
        dueDate,
      }
    });

    // Also drop a note in the timeline automatically
    await prisma.leadActivity.create({
      data: {
        leadId,
        action: "NOTE_ADDED",
        adminName: session.user.name || "Admin",
        content: `Scheduled an alarm: "${message}" for ${formatKST(dueDate, 'yyyy년 M월 d일')}`
      }
    });

    revalidatePath(`/dashboard/leads/${leadId}`);
    revalidatePath("/dashboard/users/[id]", "page");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function getActiveNotifications() {
  await requireAdmin();
  
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  // Fetch unread notifications due today or in the future
  return prisma.notification.findMany({
    where: {
       isRead: false,
       dueDate: {
         gte: startOfToday
       }
    },
    orderBy: { dueDate: "asc" },
    include: {
      lead: {
        select: { name: true, id: true, status: true }
      }
    }
  });
}

export async function markNotificationRead(id: string) {
  await requireAdmin();
  await prisma.notification.update({
    where: { id },
    data: { isRead: true }
  });
  revalidatePath("/dashboard");
}

export async function deleteNotification(id: string) {
  await requireAdmin();
  try {
    const notification = await prisma.notification.findUnique({ where: { id } });
    if (!notification) return { success: false, error: "Not found" };

    await prisma.notification.delete({
      where: { id }
    });

    // The same reminder is listed on the person record and on every inquiry of that person.
    revalidatePath("/dashboard/leads/[id]", "page");
    revalidatePath("/dashboard/users/[id]", "page");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function getRecentLeadActivities(limit: number = 15) {
  await requireAdmin();
  return prisma.leadActivity.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    include: {
      lead: {
        select: { id: true, name: true }
      }
    }
  });
}

// ----------------------------------------------------------------------
// USER LINKING & DELETION
// ----------------------------------------------------------------------

export async function manuallyLinkLeadToUser(leadId: string, emailOrCode: string) {
  const session = await requireAdmin();
  
  if (!emailOrCode.trim()) return { success: false, error: "Email or Student Code is required" };

  try {
    // The email match is a pattern in the database ("_" matches any character), so the result is confirmed as text.
    const typed = emailOrCode.trim();
    const found = await prisma.user.findMany({
      where: {
        OR: [
          { email: { equals: typed, mode: "insensitive" } },
          { studentCode: typed }
        ]
      }
    });
    const user = found.find(candidate => candidate.studentCode === typed) ?? found.find(candidate => sameEmail(candidate.email, typed));

    if (!user) return { success: false, error: "No user found matching that email or code." };

    await prisma.$transaction(async tx => {
      const lead = await tx.lead.findUnique({ where: { id: leadId } });
      if (!lead) throw new Error("Inquiry not found.");
      if (lead.userId === user.id) return;
      if (lead.userId) throw new Error("This inquiry is already linked to another account. Review that connection first.");
      const updated = await tx.lead.updateMany({ where: { id: leadId, userId: null }, data: { userId: user.id } });
      if (updated.count !== 1) throw new Error("This inquiry was linked by another administrator. Refresh to see the latest record.");
      await tx.leadActivity.create({ data: { leadId, action: "NOTE_ADDED", adminName: session.user.name || "Administrator", content: `Linked inquiry to ${user.name || user.email} (${user.id}) by ${session.user.id}.` } });
    });
    revalidatePath(`/dashboard/users/${user.id}`);
    revalidatePath(`/dashboard/leads/${leadId}`);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteLead(leadId: string) {
  await requireAdmin();
  try {
    await prisma.lead.delete({
      where: { id: leadId }
    });
    revalidatePath("/dashboard/leads");
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/** Deletes several inquiries at once (spam cleanup from the list page). Notes and reminders go with them. */
export async function deleteLeads(leadIds: string[]) {
  await requireAdmin();
  if (!Array.isArray(leadIds)) return { success: false, error: "No inquiries selected." };
  const ids = [...new Set(leadIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64))];
  if (ids.length === 0) return { success: false, error: "No inquiries selected." };
  if (ids.length > 100) return { success: false, error: "Delete at most 100 inquiries at a time." };
  try {
    const { count } = await prisma.lead.deleteMany({ where: { id: { in: ids } } });
    revalidatePath("/dashboard/leads");
    revalidatePath("/dashboard");
    return { success: true, count };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Could not delete inquiries." };
  }
}

// ----------------------------------------------------------------------
// MEETING & CALENDAR ACTIONS
// ----------------------------------------------------------------------

export async function scheduleGoogleMeeting(leadId: string, title: string, startDateTime: Date, durationMinutes: number, generateZoom: boolean = false) {
  const session = await requireAdmin();

  // 1) Verify Google Cloud Credentials
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    return { 
      success: false, 
      error: "Google Calendar is not fully configured. Please ensure GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET, and GOOGLE_CALENDAR_REFRESH_TOKEN are set." 
    };
  }

  try {
    // Dynamically import googleapis to keep the main bundle lighter if possible
    const { google } = require('googleapis');
    
    // 2) Configure OAuth2 Auth
    const auth = new google.auth.OAuth2(
      clientId,
      clientSecret
    );
    auth.setCredentials({ refresh_token: refreshToken });

    // Assuming we drop it into the primary calendar of the authenticated user
    const calendarId = "primary"; 
    const calendar = google.calendar({ version: 'v3', auth });
    
    const endDateTime = new Date(startDateTime.getTime() + durationMinutes * 60000);

    // 3) Create Calendar Event Request Body
    const eventBody: any = {
      summary: title,
      start: {
        dateTime: startDateTime.toISOString(),
      },
      end: {
        dateTime: endDateTime.toISOString(),
      },
    };

    // If Zoom natively (or Google Meet) is desired:
    // Adding Google Meet automatically requires conferenceData.
    // If the user's workspace defaults to Zoom when Meet is requested, this might trigger it.
    // However, Zoom API integration typically requires separate zoom credentials. For now, we request hangout/meet or leave to the calendar's default.
    eventBody.conferenceData = {
      createRequest: {
        requestId: `req-${Date.now()}`,
        conferenceSolutionKey: {
          type: "hangoutsMeet" // We request standard meeting generation, which can be Zoom if the Workspace add-on enforces it, otherwise Google Meet.
        }
      }
    };

    // 4) Execute Insert
    const response = await calendar.events.insert({
      calendarId: calendarId,
      requestBody: eventBody,
      conferenceDataVersion: 1, // Needed to tell API we want to generate a meet link
    });

    const eventLink = response.data.htmlLink;
    let conferenceLink = response.data.hangoutLink;
    
    // Check if Zoom URL is generated in location
    if (response.data.location && response.data.location.includes('zoom.us')) {
      conferenceLink = response.data.location;
    } else if (response.data.conferenceData && response.data.conferenceData.entryPoints) {
      const videoEntry = response.data.conferenceData.entryPoints.find((e: any) => e.entryPointType === 'video');
      if (videoEntry) {
        conferenceLink = videoEntry.uri;
      }
    }

    // 5) Log the success into CRM Timeline
    await prisma.leadActivity.create({
      data: {
        leadId,
        action: "NOTE_ADDED",
        adminName: session.user.name || "Admin",
        content: `Scheduled a Calendar Meeting: "${title}" for ${formatKST(startDateTime, 'yyyy년 M월 d일 (EEE) a h:mm')}.\nLink: ${conferenceLink || 'Check Calendar'}`
      }
    });

    // 6) Also log an active Alarm to the Dashboard
    await prisma.notification.create({
      data: {
        leadId,
        adminName: session.user.name || "Admin",
        message: `📅 Meeting Scheduled: ${title}`,
        dueDate: startDateTime,
      }
    });

    revalidatePath(`/dashboard/leads/${leadId}`);
    revalidatePath("/dashboard/users/[id]", "page");
    return { success: true, eventLink, conferenceLink };
  } catch (error: any) {
    console.error("Calendar API Error:", error);
    return { success: false, error: error.message };
  }
}

