"use client";

import { useEffect, useRef, useState } from "react";
import { formatKST } from "@/lib/formatKST";
import { CheckCircle2, MessageSquare, Tag, Send, Bell, CalendarRange, User as UserIcon, Inbox } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { updateLeadStatus, addLeadNote, scheduleNotification, scheduleGoogleMeeting, deleteNotification } from "@/app/actions/crm";

// Tags that say where a timeline entry or a reminder is kept when it is not on this inquiry.
const PERSON_TAG = "bg-blue-50 text-blue-700 border-blue-100";
const INQUIRY_TAG = "bg-amber-50 text-amber-800 border-amber-100";
const TAG = "rounded-full border px-2 py-0.5 text-[11px] font-bold";

export default function LeadTimelineClient({ lead }: { lead: any }) {
  const router = useRouter();
  // After a note is posted the timeline moves to it: entries run oldest first, so the new one is at the bottom.
  const timelineRef = useRef<HTMLDivElement>(null);
  const scrollAfterPost = useRef(false);
  const historyCount = lead.history?.length ?? 0;
  useEffect(() => {
    if (!scrollAfterPost.current) return;
    scrollAfterPost.current = false;
    timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight, behavior: "smooth" });
  }, [historyCount]);
  const [status, setStatus] = useState(lead.status);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  
  // Tabs State
  const [activeTab, setActiveTab] = useState<"note" | "alarm" | "meeting">("note");
  
  // Note State
  const [noteContent, setNoteContent] = useState("");
  const [submittingNote, setSubmittingNote] = useState(false);
  
  // Alarm State
  const [alarmMessage, setAlarmMessage] = useState("");
  const [alarmDate, setAlarmDate] = useState("");
  const [submittingAlarm, setSubmittingAlarm] = useState(false);

  // Meeting State
  const [meetingTitle, setMeetingTitle] = useState(`Meeting with ${lead.name}`);
  const [meetingDate, setMeetingDate] = useState("");
  const [meetingTime, setMeetingTime] = useState("");
  const [meetingDuration, setMeetingDuration] = useState("30");
  const [submittingMeeting, setSubmittingMeeting] = useState(false);

  const handleStatusChange = async (newStatus: string) => {
    if (newStatus === status) return;
    setUpdatingStatus(true);
    try {
      const res = await updateLeadStatus(lead.id, newStatus);
      if (!res.success) throw new Error(res.error);
      setStatus(newStatus);
    } catch {
      alert("The stage could not be changed. Please reload the page and try again.");
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleAddNote = async () => {
    if (!noteContent.trim()) return;
    setSubmittingNote(true);
    // Set before the call: the refreshed timeline can arrive while the action is still being awaited.
    scrollAfterPost.current = true;
    try {
      const res = await addLeadNote(lead.id, noteContent);
      if (!res.success) throw new Error(res.error);
      setNoteContent("");
      router.refresh();
    } catch {
      // The action throws when the session has ended or the inquiry is gone; the typed note stays in the box.
      scrollAfterPost.current = false;
      alert("The note could not be saved. Copy your text, then reload the page and try again.");
    } finally {
      setSubmittingNote(false);
    }
  };
  
  const handleSetAlarm = async () => {
    if (!alarmMessage.trim() || !alarmDate) return;
    setSubmittingAlarm(true);
    
    // Convert YYYY-MM-DD to a standard local Date
    const parsedDate = new Date(alarmDate);
    const localDate = new Date(parsedDate.getTime() + parsedDate.getTimezoneOffset() * 60000);
    
    try {
      const res = await scheduleNotification(lead.id, alarmMessage, localDate);
      if (!res.success) throw new Error(res.error);
      setAlarmMessage("");
      setAlarmDate("");
      setActiveTab("note"); // Swap back to note tab
      router.refresh();
    } catch {
      alert("The reminder could not be saved. Please reload the page and try again.");
    } finally {
      setSubmittingAlarm(false);
    }
  };

  // A reminder shown here can be kept on the person record or on another inquiry of the same person.
  const handleDeleteAlarm = async (id: string, keptOn: string | null) => {
    if (confirm(keptOn ? `This reminder is kept on ${keptOn}. Delete it there?` : "Delete this reminder?")) {
      try {
        const res = await deleteNotification(id);
        if (!res.success) throw new Error(res.error);
        router.refresh();
      } catch {
        alert("The reminder could not be deleted. Please reload the page and try again.");
      }
    }
  };

  const handleScheduleMeeting = async () => {
    if (!meetingTitle.trim() || !meetingDate || !meetingTime) return;
    setSubmittingMeeting(true);

    // Combine date and time
    const startDateTime = new Date(`${meetingDate}T${meetingTime}`);
    const duration = parseInt(meetingDuration, 10);

    try {
      const res = await scheduleGoogleMeeting(lead.id, meetingTitle, startDateTime, duration, true);
      if (res.success) {
        alert("Meeting scheduled successfully!");
        setActiveTab("note");
      } else {
        alert(`Error creating meeting: ${res.error}`);
      }
    } catch {
      alert("The meeting could not be created. Please reload the page and try again.");
    } finally {
      setSubmittingMeeting(false);
    }
  };

  const STATUS_OPTIONS = ["NEW", "CONTACTED", "MET", "WAITLISTED", "ENROLLED", "REJECTED"];

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden flex flex-col max-h-[min(50rem,calc(100dvh-8rem))] min-h-[28rem]">
      
      {/* Activity Header & Status Bar */}
      <div className="p-6 border-b border-gray-100 bg-gray-50/50">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 className="text-xl font-bold text-gray-900 flex items-center gap-2">
            CRM Timeline
          </h2>
          
          <div className="flex items-center gap-3 bg-white p-2 rounded-xl border border-gray-200 shadow-sm">
            <span className="text-sm font-bold text-gray-500 ml-2">Pipeline Stage:</span>
            <select
              value={status}
              onChange={(e) => handleStatusChange(e.target.value)}
              disabled={updatingStatus}
              className={`text-sm font-bold rounded-lg px-3 py-1.5 border-0 ring-1 ring-inset ring-gray-200 focus:ring-2 focus:ring-blue-600 outline-none cursor-pointer
                ${status === "NEW" ? "bg-blue-50 text-blue-700" : ""}
                ${status === "CONTACTED" ? "bg-purple-50 text-purple-700" : ""}
                ${status === "ENROLLED" ? "bg-green-50 text-green-700" : ""}
                ${status === "MET" ? "bg-amber-50 text-amber-700" : ""}
                ${status === "REJECTED" ? "bg-red-50 text-red-700" : ""}
              `}
            >
              {STATUS_OPTIONS.map(opt => (
                <option key={opt} value={opt} className="bg-white text-gray-900">{opt}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Timeline Scrollable Area */}
      <div ref={timelineRef} className="flex-1 overflow-y-auto p-6 bg-gray-50/30">
        <div className="relative border-l-2 border-dashed border-gray-200 ml-4 space-y-8 pb-4">
          
          {/* Active Alarms Feed */}
          {(() => {
            // Start of today in Korea, so the server (UTC) and the browser list the same reminders.
            const DAY = 86400000, KST = 9 * 3600000;
            const startOfToday = new Date(Math.floor((Date.now() + KST) / DAY) * DAY - KST);
            const activeAlarms = lead.notifications?.filter((n: any) => !n.isRead && new Date(n.dueDate) >= startOfToday) || [];
            
            if (activeAlarms.length === 0) return null;
            
            return (
             <div className="mb-6 space-y-3">
               {activeAlarms.map((alarm: any) => {
                 const otherInquiry = alarm.leadId && alarm.leadId !== lead.id;
                 const onPersonRecord = !alarm.leadId && alarm.userId;
                 return (
                 <div key={alarm.id} className="relative pl-8 animate-in fly-in">
                   <span className="absolute -left-[17px] bg-rose-50 p-1.5 rounded-full border border-rose-200 z-10 shadow-sm">
                     <Bell className="w-4 h-4 text-rose-600 animate-pulse" />
                   </span>
                   <div className="flex flex-col bg-rose-50 border border-rose-200 p-4 rounded-xl shadow-sm">
                     <div className="flex flex-wrap items-center justify-between gap-2">
                       <span className="text-sm font-bold text-rose-900 flex items-center">
                         <Bell className="w-3.5 h-3.5 mr-1.5 opacity-70" />
                         Scheduled Alarm: {formatKST(new Date(alarm.dueDate), 'PPP')}
                       </span>
                       <div className="flex flex-wrap items-center justify-end gap-2">
                         {otherInquiry && <Link href={`/dashboard/leads/${alarm.leadId}`} className={`${TAG} ${INQUIRY_TAG} max-w-[16rem] truncate hover:underline`}>Other inquiry{alarm.otherLeadName ? `: ${alarm.otherLeadName}` : ""} →</Link>}
                         {onPersonRecord && <span className={`${TAG} ${PERSON_TAG}`}>Person record</span>}
                         <span className="text-xs font-bold text-rose-600 bg-white border border-rose-100 px-2.5 py-1 rounded-full shadow-sm">
                           Pending
                         </span>
                         <button onClick={() => handleDeleteAlarm(alarm.id, otherInquiry ? `another inquiry${alarm.otherLeadName ? ` (${alarm.otherLeadName})` : ""}` : onPersonRecord ? "the person record" : null)} className="text-gray-400 hover:text-red-600 transition-colors bg-white p-1 rounded-md border border-rose-100 shadow-sm" title="Delete reminder">
                           ✕
                         </button>
                       </div>
                     </div>
                     <span className="text-rose-800 text-sm mt-3 font-medium bg-white/50 p-3 rounded-lg border border-rose-100/50">{alarm.message}</span>
                     <span className="text-xs text-rose-500 mt-3 font-semibold">Scheduled by {alarm.adminName}</span>
                   </div>
                 </div>
                 );
               })}
             </div>
            );
          })()}
          
          {/* Feed, oldest first going down: this inquiry's entries, the person record's notes and the same person's other inquiries. */}
          {lead.history?.map((activity: any) => {
            // The arrival of this inquiry, in its place among older and newer entries.
            if (activity.action === "RECEIVED") return (
              <div key={activity.id} className="relative pl-8">
                <span className="absolute -left-[17px] bg-white p-1 rounded-full border-2 border-gray-200 shadow-sm">
                  <CheckCircle2 className="w-4 h-4 text-gray-400" />
                </span>
                <div className="flex flex-col">
                  <span className="text-sm font-bold text-gray-900">This inquiry was added</span>
                  <span className="text-xs font-semibold text-gray-400 mt-1">{formatKST(new Date(activity.createdAt), 'PPpp')}</span>
                </div>
              </div>
            );
            const fromPerson = activity.origin === "person";
            const fromInquiry = activity.origin === "otherLead";
            const isInquiry = activity.action === "INQUIRY";
            // The short purple pill is for an inquiry's stage changes; the person record's are long application logs.
            const isStatus = activity.action === "STATUS_CHANGE" && !fromPerson;
            const when = activity.otherLeadWhen === "earlier" ? "Earlier inquiry" : "Later inquiry";
            return (
            <div key={activity.id} className={`relative pl-8 animate-in fade-in slide-in-from-bottom-2 ${fromPerson || fromInquiry ? "opacity-90" : ""}`}>
              <span className={`absolute -left-[17px] bg-white p-1.5 rounded-full border-2 shadow-sm ${isStatus ? 'border-purple-200' : fromPerson ? 'border-blue-300' : fromInquiry ? 'border-amber-200' : 'border-blue-200'}`}>
                {isStatus ? (
                  <Tag className="w-4 h-4 text-purple-500" />
                ) : isInquiry ? (
                  <Inbox className="w-4 h-4 text-amber-600" />
                ) : fromPerson ? (
                  <UserIcon className="w-4 h-4 text-blue-600" />
                ) : (
                  <MessageSquare className="w-4 h-4 text-blue-500" />
                )}
              </span>
              <div className="flex min-w-0 flex-col">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-gray-900">{isInquiry ? `Inquiry from ${activity.adminName}` : activity.adminName}</span>
                  <span className="text-xs font-semibold text-gray-400">• {formatKST(new Date(activity.createdAt), 'PPpp')}</span>
                  {fromPerson && <span className={`${TAG} ${PERSON_TAG}`}>Person record</span>}
                  {fromInquiry && <Link href={`/dashboard/leads/${activity.otherLeadId}`} className={`${TAG} ${INQUIRY_TAG} max-w-[18rem] truncate hover:underline`}>{isInquiry ? when : `${when}: ${activity.otherLeadName}`} →</Link>}
                </div>
                
                {isStatus ? (
                  <div className="mt-2 flex items-center text-sm font-bold text-purple-800 bg-purple-50 px-3 py-2 rounded-lg border border-purple-100 self-start shadow-sm">
                    {activity.content}
                  </div>
                ) : (
                  <div className={`mt-2 text-sm text-gray-700 p-4 rounded-xl shadow-sm border leading-relaxed font-medium whitespace-pre-wrap break-words ${isInquiry ? 'bg-amber-50/60 border-amber-100' : 'bg-white border-gray-200'}`}>
                    {activity.content || "(no message)"}
                  </div>
                )}
              </div>
            </div>
            );
          })}

        </div>
      </div>

      <div className="border-t border-gray-200 bg-gray-50/50">
          <div className="flex border-b border-gray-200 px-4 pt-2 gap-2">
           <button 
             onClick={() => setActiveTab("note")}
             className={`px-5 py-3 text-sm font-bold flex items-center transition-all rounded-t-xl ${activeTab === 'note' ? 'bg-white text-blue-600 border border-gray-200 border-b-white' : 'text-gray-500 hover:bg-gray-100 border border-transparent'}`}
             style={{ marginBottom: activeTab === 'note' ? '-1px' : '0' }}
           >
             <MessageSquare className="w-4 h-4 mr-2" /> Call Log / Note
           </button>
           <button 
             onClick={() => setActiveTab("alarm")}
             className={`px-5 py-3 text-sm font-bold flex items-center transition-all rounded-t-xl ${activeTab === 'alarm' ? 'bg-white text-rose-600 border border-gray-200 border-b-white shadow-sm' : 'text-gray-500 hover:bg-gray-100 border border-transparent'}`}
             style={{ marginBottom: activeTab === 'alarm' ? '-1px' : '0' }}
           >
             <Bell className="w-4 h-4 mr-2" /> Notify Me
           </button>
           <button 
             onClick={() => setActiveTab("meeting")}
             className={`px-5 py-3 text-sm font-bold flex items-center transition-all rounded-t-xl ${activeTab === 'meeting' ? 'bg-white text-emerald-600 border border-gray-200 border-b-white shadow-sm' : 'text-gray-500 hover:bg-gray-100 border border-transparent'}`}
             style={{ marginBottom: activeTab === 'meeting' ? '-1px' : '0' }}
           >
             <CalendarRange className="w-4 h-4 mr-2" /> Schedule Meeting
           </button>
        </div>
        
        <div className="p-4 bg-white relative z-10 transition-all">
          {activeTab === "note" ? (
             <div className="flex items-start gap-3">
               <div className="flex-1">
                 <textarea
                   rows={2}
                   value={noteContent}
                   onChange={(e) => setNoteContent(e.target.value)}
                   placeholder="Record a call summary, draft an email reply, or leave an internal note..."
                   className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm font-medium resize-none whitespace-pre-wrap transition-shadow"
                 />
               </div>
               <button
                 onClick={handleAddNote}
                 disabled={submittingNote || !noteContent.trim()}
                 className="px-6 py-4 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-all disabled:opacity-50 flex items-center shadow-lg shadow-blue-600/20"
               >
                 <Send className="w-4 h-4 mr-2" />
                 Post
               </button>
             </div>
          ) : activeTab === "alarm" ? (
             <div className="flex flex-col gap-3">
                <div className="flex flex-col md:flex-row items-center gap-3">
                   <div className="w-full md:flex-1">
                     <input
                       type="text"
                       value={alarmMessage}
                       onChange={(e) => setAlarmMessage(e.target.value)}
                       placeholder="e.g. Call back regarding summer early decision program..."
                       className="w-full px-4 py-3 bg-rose-50/30 border border-gray-200 rounded-xl focus:ring-2 focus:ring-rose-500 outline-none text-sm font-medium transition-shadow"
                     />
                   </div>
                   <input
                     type="date"
                     value={alarmDate}
                     min={new Date().toISOString().split('T')[0]}
                     onChange={(e) => setAlarmDate(e.target.value)}
                     className="w-full md:w-auto px-4 py-3 bg-white border border-gray-200 rounded-xl focus:ring-2 focus:ring-rose-500 outline-none text-sm font-bold text-gray-700 transition-shadow"
                   />
                </div>
                <div className="flex justify-between items-center mt-2">
                   <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                     This will post a log indicating the scheduled alarm
                   </span>
                   <button
                     onClick={handleSetAlarm}
                     disabled={submittingAlarm || !alarmMessage.trim() || !alarmDate}
                     className="px-6 py-2.5 bg-rose-600 text-white rounded-xl font-bold hover:bg-rose-700 transition-all disabled:opacity-50 flex items-center shadow-lg shadow-rose-600/20"
                   >
                     {submittingAlarm ? 'Scheduling...' : <><Bell className="w-4 h-4 mr-2 border border-rose-400/50 rounded bg-rose-500" /> Add reminder</>}
                   </button>
                </div>
             </div>
          ) : (
             <div className="flex flex-col gap-3">
                <div className="flex flex-col md:flex-row items-center gap-3">
                   <div className="w-full md:flex-1">
                     <input
                       type="text"
                       value={meetingTitle}
                       onChange={(e) => setMeetingTitle(e.target.value)}
                       placeholder="Meeting Title"
                       className="w-full px-4 py-3 bg-emerald-50/30 border border-gray-200 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-medium transition-shadow"
                     />
                   </div>
                   <input
                     type="date"
                     value={meetingDate}
                     min={new Date().toISOString().split('T')[0]}
                     onChange={(e) => setMeetingDate(e.target.value)}
                     className="w-full md:w-auto px-4 py-3 bg-white border border-gray-200 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-bold text-gray-700 transition-shadow"
                   />
                   <input
                     type="time"
                     value={meetingTime}
                     onChange={(e) => setMeetingTime(e.target.value)}
                     className="w-full md:w-auto px-4 py-3 bg-white border border-gray-200 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-bold text-gray-700 transition-shadow"
                   />
                   <select 
                      value={meetingDuration}
                      onChange={(e) => setMeetingDuration(e.target.value)}
                      className="w-full md:w-auto px-4 py-3 bg-white border border-gray-200 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-bold text-gray-700 transition-shadow"
                   >
                      <option value="15">15 min</option>
                      <option value="30">30 min</option>
                      <option value="45">45 min</option>
                      <option value="60">60 min</option>
                   </select>
                </div>
                <div className="flex justify-between items-center mt-2">
                   <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                     This will add an event to Google Calendar automatically
                   </span>
                   <button
                     onClick={handleScheduleMeeting}
                     disabled={submittingMeeting || !meetingTitle.trim() || !meetingDate || !meetingTime}
                     className="px-6 py-2.5 bg-emerald-600 text-white rounded-xl font-bold hover:bg-emerald-700 transition-all disabled:opacity-50 flex items-center shadow-lg shadow-emerald-600/20"
                   >
                     {submittingMeeting ? 'Creating...' : <><CalendarRange className="w-4 h-4 mr-2" /> Schedule Meeting</>}
                   </button>
                </div>
             </div>
          )}
        </div>
      </div>

    </div>
  );
}
