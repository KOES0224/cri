"use client";

import { useState } from "react";
import { Trash2, UserCog, Download } from "lucide-react";
import { updateUserRole, deleteUser, updateUserAgency } from "@/app/actions/users";
import { exportAgreedMembersCsv } from "@/app/actions/marketing-consent";
import AudienceSync from "../contacts/AudienceSync";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { tone, ui } from "./admin-ui";

type User = {
  id: string;
  name: string | null;
  email: string;
  role: string;
  studentCode: string | null;
  isAgency: boolean;
  agencyName: string | null;
  createdAt: Date;
};

/** Advertising-email consent of one member (src/lib/marketing-consent.ts adConsentSummary). */
export type EmailAdsBadge = { state: "AGREED" | "PARTIAL" | "DECLINED" | "WITHDRAWN" | "NOT_ASKED"; at: string | null };
type Recent = { id: string; name: string; recipient: string; audienceId: string | null; total: number; added: number; failed: number; status: string; createdAt: string };

const dateKst = (iso: string) => new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "Asia/Seoul" }).format(new Date(iso));

function EmailAds({ value }: { value?: EmailAdsBadge }) {
  if (!value || value.state === "NOT_ASKED") return <span className={`${ui.badge} ${tone.slate}`}>Not asked</span>;
  if (value.state === "AGREED") return <span className={`${ui.badge} ${tone.emerald}`} title="Agreed to marketing use and advertising email">Agreed{value.at ? ` · ${dateKst(value.at)}` : ""}</span>;
  if (value.state === "WITHDRAWN") return <span className={`${ui.badge} ${tone.rose}`}>Withdrawn{value.at ? ` · ${dateKst(value.at)}` : ""}</span>;
  if (value.state === "PARTIAL") return <span className={`${ui.badge} ${tone.amber}`} title="Only one of the two consents: no advertising email">Partly agreed</span>;
  return <span className={`${ui.badge} ${tone.slate}`}>Declined</span>;
}

export default function AdminUsersList({ initialUsers, activeRole, total, emailAds, agreedOnly, agreedMembers, recentAudiences, toolbar, footer }: {
  initialUsers: User[];
  activeRole: "Admin" | "Student" | "Parent" | "Agency";
  total: number;
  emailAds: Record<string, EmailAdsBadge>;
  agreedOnly: boolean;
  agreedMembers: number;
  recentAudiences: Recent[];
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const activeTab = activeRole;
  const setActiveTab = (role: string) => router.push(`/dashboard/users?role=${role}${agreedOnly ? "&ads=agreed" : ""}`);

  // Agency Modal State
  const [agencyModalUser, setAgencyModalUser] = useState<User | null>(null);
  const [agencyNameInput, setAgencyNameInput] = useState("");

  const handleRoleChange = async (userId: string, newRole: string) => {
    setLoading(userId);
    const result = await updateUserRole(userId, newRole);
    if (result.success) {
      router.refresh();
    } else {
      alert(result.error);
    }
    setLoading(null);
  };

  const handleDelete = async (userId: string) => {
    if (confirm("Are you sure you want to permanently delete this user? This action cannot be undone and will delete all their applications and messages. Their customer record, if they have one, is marked as opted out of email.")) {
      setLoading(userId);
      const result = await deleteUser(userId);
      if (result.success) {
        router.refresh();
      } else {
        alert(result.error);
      }
      setLoading(null);
    }
  };

  const saveAgencyStatus = async (isAgency: boolean) => {
    if (!agencyModalUser) return;
    setLoading(agencyModalUser.id);
    const result = await updateUserAgency(agencyModalUser.id, isAgency, isAgency ? agencyNameInput : null);
    if (result.success) {
      setAgencyModalUser(null);
      setAgencyNameInput("");

      // If we remove someone from being an agency while on the Agency tab, stay on the tab, let UI reactive update
      router.refresh();
    } else {
      alert(result.error);
    }
    setLoading(null);
  };

  async function downloadAgreed() {
    setExporting(true);
    try {
      const { filename, csv } = await exportAgreedMembersCsv();
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url; link.download = filename; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      alert(error instanceof Error ? error.message : "Could not export.");
    } finally { setExporting(false); }
  }

  const filteredUsers = initialUsers;

  return (
    <div className={`${ui.card} overflow-hidden`}>
      <div className={ui.cardHeader}>
        <div className="min-w-0">
          <h2 className={`${ui.cardTitle} flex items-center`}>
            <UserCog className="h-5 w-5 mr-2 text-blue-600" />
            Accounts ({total})
          </h2>
          <p className={ui.cardLead}>{agreedOnly ? "Only members who agreed to advertising email." : "Search, change roles, mark agencies and open profiles."}</p>
        </div>
        <div className={ui.tabs} role="tablist" aria-label="Account type">
          {["Admin", "Student", "Parent", "Agency"].map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              className={`${ui.tab} ${activeTab === tab ? ui.tabOn : ui.tabOff}`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {toolbar}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3 text-sm">
        <p className="text-slate-600"><span className="font-semibold text-slate-900">{agreedMembers}</span> member{agreedMembers === 1 ? "" : "s"} agreed to advertising email</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={downloadAgreed} disabled={exporting || agreedMembers === 0} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">
            <Download className="h-3.5 w-3.5" /> {exporting ? "Exporting…" : "Export agreed (CSV)"}
          </button>
          <AudienceSync mode="members" total={agreedMembers} defaultName={`CRI members · email ads · ${new Date().toISOString().slice(0, 10)}`} recent={recentAudiences} />
        </div>
      </div>

      <div className={ui.tableWrap}>
        <table className={`${ui.table} min-w-[52rem]`}>
          <thead className={ui.thead}>
            <tr>
              <th className={ui.th}>Name</th>
              <th className={ui.th}>Email</th>
              <th className={ui.th}>Role</th>
              {activeTab === "Agency" && <th className={ui.th}>Agency profile</th>}
              <th className={`${ui.th} hidden md:table-cell`}>{activeTab === "Student" ? "Student code" : "Action / status"}</th>
              <th className={ui.th}>Email ads</th>
              <th className={`${ui.th} hidden lg:table-cell`}>Joined</th>
              <th className={`${ui.th} text-right`}>Settings</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredUsers.length === 0 ? (
              <tr>
                <td colSpan={8} className={ui.empty}>
                  {agreedOnly ? `No ${activeTab.toLowerCase()} accounts have agreed to advertising email.` : `No ${activeTab.toLowerCase()} accounts found.`}
                </td>
              </tr>
            ) : (
              filteredUsers.map((user) => (
                <tr key={user.id} className={`hover:bg-slate-50 transition-colors ${loading === user.id ? 'opacity-50' : ''}`}>
                  <td className={`${ui.td} font-medium text-slate-900`}>
                    <div className="flex items-center">
                      <div className="h-8 w-8 shrink-0 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center font-bold mr-3 text-xs">
                        {user.name ? user.name.charAt(0).toUpperCase() : user.email.charAt(0).toUpperCase()}
                      </div>
                      <span className="min-w-0 break-words">{user.name || "Anonymous"}</span>
                    </div>
                  </td>
                  <td className={`${ui.td} text-slate-500 break-all`}>{user.email}</td>
                  <td className={ui.td}>
                    <select
                      aria-label={`Role for ${user.name || user.email}`}
                      value={user.role}
                      onChange={(e) => handleRoleChange(user.id, e.target.value)}
                      disabled={loading === user.id}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-full border border-transparent hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${
                        user.role === 'ADMIN' ? 'bg-purple-100 text-purple-800' :
                        user.role === 'PARENT' ? 'bg-green-100 text-green-800' :
                        'bg-blue-100 text-blue-800'
                      }`}
                    >
                      <option value="STUDENT">Student</option>
                      <option value="PARENT">Parent</option>
                      <option value="ADMIN">Admin</option>
                    </select>
                  </td>

                  {activeTab === "Agency" && (
                     <td className={`${ui.td} font-bold text-blue-600`}>
                       {user.agencyName || "Unknown Agency"}
                     </td>
                  )}

                  <td className={`${ui.td} hidden md:table-cell`}>
                    {user.role === "STUDENT" ? (
                      user.studentCode ? (
                        <span className="font-mono text-slate-600 bg-slate-100 px-2 py-1 rounded">{user.studentCode}</span>
                      ) : (
                        <span className="text-slate-400 italic">N/A</span>
                      )
                    ) : user.role === "PARENT" ? (
                      <button
                        type="button"
                        onClick={() => {
                          setAgencyModalUser(user);
                          setAgencyNameInput(user.agencyName || "");
                        }}
                        className={ui.btnSmall}
                      >
                         {user.isAgency ? "Edit profile" : "Mark as agency"}
                      </button>
                    ) : (
                      <span className="text-slate-400 italic">N/A</span>
                    )}
                  </td>
                  <td className={ui.td}><EmailAds value={emailAds[user.id]} /></td>
                  <td className={`${ui.td} ${ui.nowrap} text-slate-500 hidden lg:table-cell`}>
                    {new Date(user.createdAt).toLocaleDateString()}
                  </td>
                  <td className={`${ui.td} ${ui.nowrap} text-right`}>
                    <div className="inline-flex items-center justify-end gap-1">
                      <Link
                        href={`/dashboard/users/${user.id}`}
                        className="inline-flex items-center rounded-lg p-2 text-blue-600 transition-colors hover:bg-blue-50 hover:text-blue-800"
                        title="Open profile"
                      >
                        <UserCog className="w-5 h-5 mr-1" />
                        <span className="text-xs font-bold">Profile</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleDelete(user.id)}
                        disabled={loading === user.id}
                        className="inline-flex rounded-lg p-2 text-red-500 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                        title="Delete user"
                        aria-label={`Delete ${user.name || user.email}`}
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {footer}

      {/* Agency Edit Modal */}
      {agencyModalUser && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 p-6 max-w-md w-full">
            <h3 className="text-xl font-bold text-slate-900 mb-2 border-b border-slate-100 pb-4">
              {agencyModalUser.isAgency ? "Edit agency profile" : "Convert to agency"}
            </h3>
            <p className="text-slate-500 text-sm mb-6 mt-4 leading-relaxed">
              You are modifying <span className="font-bold text-slate-700">{agencyModalUser.email}</span>. By marking this parent account as an agency, they will simply be organized under the Agency tab.
            </p>

            <label htmlFor="agency-name" className={ui.label}>Internal agency name</label>
            <input
              id="agency-name"
              type="text"
              value={agencyNameInput}
              onChange={(e) => setAgencyNameInput(e.target.value)}
              placeholder="e.g. Apex Admissions"
              className={`${ui.input} mb-6`}
            />

            <div className="flex flex-wrap gap-3 justify-end items-center">
              <button type="button" onClick={() => setAgencyModalUser(null)} className={ui.btnSecondary}>
                Cancel
              </button>
              {agencyModalUser.isAgency && (
                <button type="button" onClick={() => saveAgencyStatus(false)} className={ui.btnDanger}>
                  Remove agency
                </button>
              )}
              <button type="button" onClick={() => saveAgencyStatus(true)} disabled={!agencyNameInput.trim()} className={ui.btnPrimary}>
                Save profile
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
