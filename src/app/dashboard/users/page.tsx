import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import AdminLayout from "../_components/AdminLayout";
import AdminUsersList, { type EmailAdsBadge } from "../_components/AdminUsersList";
import ListPagination from "../_components/ListPagination";
import { ui } from "../_components/admin-ui";
import { adConsentSummary, advertisableEmails, consentRowsByEmail } from "@/lib/marketing-consent";

const ROLES = ["Student", "Parent", "Agency", "Admin"] as const;
type RoleTab = (typeof ROLES)[number];

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ q?: string; role?: string; page?: string; ads?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0,100) : "";
  const role: RoleTab = (ROLES as readonly string[]).includes(params.role || "") ? params.role as RoleTab : "Student";
  // "Agreed to email ads": members whose address may receive advertising email (both consents).
  const agreedOnly = params.ads === "agreed";
  const page = Math.max(1, Math.min(10000, Number.parseInt(params.page || "1",10) || 1));
  const [agreed, recentAudiences] = await Promise.all([
    advertisableEmails(),
    prisma.contactAudienceSync.findMany({ where: { recipient: "MEMBERS" }, take: 5, orderBy: { createdAt: "desc" } }),
  ]);
  const where: Prisma.UserWhereInput = {
    role: role === "Admin" ? "ADMIN" : role === "Student" ? "STUDENT" : "PARENT",
    ...(["Parent", "Agency"].includes(role) ? { isAgency: role === "Agency" } : {}),
    ...(q ? { OR: ["name", "email", "studentCode", "agencyName"].map(field => ({ [field]: { contains: q, mode: "insensitive" } })) } : {}),
    ...(agreedOnly ? { email: { in: [...agreed], mode: "insensitive" as const } } : {}),
  };
  const [users,total,agreedMembers] = await Promise.all([
    prisma.user.findMany({ where, take:25, skip:(page-1)*25, orderBy:[{createdAt:"desc"},{id:"desc"}], select:{id:true,name:true,email:true,role:true,studentCode:true,isAgency:true,agencyName:true,createdAt:true} }),
    prisma.user.count({where}),
    agreed.size ? prisma.user.count({ where: { email: { in: [...agreed], mode: "insensitive" }, paymentReviewer: false } }) : Promise.resolve(0),
  ]);
  const consent = await consentRowsByEmail(users.map(u => u.email));
  const emailAds: Record<string, EmailAdsBadge> = Object.fromEntries(users.map(u => {
    const summary = adConsentSummary(consent.get(u.email.trim().toLowerCase()) ?? []);
    return [u.id, { state: summary.state, at: summary.at?.toISOString() ?? null }];
  }));
  const query = { q, role, ...(agreedOnly ? { ads: "agreed" } : {}) };
  const toolbar = (
    <form action="/dashboard/users" className={ui.toolbar}>
      <input type="hidden" name="role" value={role} />
      <div className={ui.searchField}><label htmlFor="people-search" className={ui.label}>Search</label><input key={q} id="people-search" name="q" defaultValue={q} maxLength={100} placeholder="Name, email, student code or agency" className={ui.input} /></div>
      <div className={ui.field}><label htmlFor="people-ads" className={ui.label}>Email ads</label><select id="people-ads" name="ads" defaultValue={agreedOnly ? "agreed" : ""} className={ui.select}><option value="">Everyone</option><option value="agreed">Agreed to email ads</option></select></div>
      <button className={ui.btnPrimary}>Search</button>
      {(q || agreedOnly) && <a href={`/dashboard/users?role=${role}`} className="px-2 py-2 text-sm text-slate-500 hover:text-slate-900">Clear</a>}
    </form>
  );
  return <AdminLayout>
    <header className={ui.pageHeader}><div><h1 className={ui.pageTitle}>People</h1><p className={ui.pageLead}>Manage student, parent, agency and administrator accounts. The Email ads column shows who agreed to advertising email; only they may be sent ads.</p></div></header>
    <AdminUsersList
      initialUsers={users}
      activeRole={role}
      total={total}
      emailAds={emailAds}
      agreedOnly={agreedOnly}
      agreedMembers={agreedMembers}
      recentAudiences={recentAudiences.map(s => ({ id: s.id, name: s.name, recipient: s.recipient, audienceId: s.audienceId, total: s.total, added: s.added, failed: s.failed, status: s.status, createdAt: s.createdAt.toISOString() }))}
      toolbar={toolbar}
      footer={<ListPagination page={page} pageSize={25} total={total} pathname="/dashboard/users" query={query} />}
    />
  </AdminLayout>;
}
