/**
 * Where the site's email comes from and where replies go. Read from the environment, nothing else, so it can be
 * shown on the admin "Email sender" page (/dashboard/settings/email) and checked in tests.
 *
 * - One sender for every email the site sends: `AUTH_EMAIL_FROM`, either a bare address (`admissions@cri.kr`) or a
 *   name with the address (`CRI Admissions <admissions@cri.kr>`). Resend keeps no list of sender addresses: it only
 *   needs the part after @ to be a domain verified in the Resend account (Resend → Domains).
 * - Replies to mails for families, and every notice for admissions, go to `ADMISSIONS_NOTIFY_EMAIL`
 *   (support@cri.kr when it is not set).
 * Changing either in Vercel takes effect with the next deployment. See docs/admissions-automation.md.
 *
 * Everything here is pure (no database, no network), so the same reading of a sender is used by the page, by the
 * test-email action (src/app/actions/mailSettings.ts) and by the field in the browser.
 */

export const DEFAULT_ADMISSIONS_INBOX = "support@cri.kr";

export type SenderParts = { name: string | null; address: string; domain: string };

/** Longest sender line accepted (a name plus an address); an address alone may be 254 characters, as in notify.ts. */
const SENDER_MAX = 320;
const ADDRESS_MAX = 254;

const LOCAL_PART = /^[^\s@<>"',;]+$/;
/** Host names only: labels of letters, digits and hyphens, at least two of them, the last one starting with a letter. */
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Line breaks, tabs and other control characters, and the invisible characters that come along when a value is
 * copied from a web page or a chat (zero-width space, direction marks, byte-order mark). A sender is one visible line.
 */
function hasHiddenCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 || (code >= 127 && code < 160)) return true;
    if (code === 0x2028 || code === 0x2029 || code === 0xfeff) return true;
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return true;
  }
  return false;
}

function parseAddress(value: string): { address: string; domain: string } | null {
  if (!value || value.length > ADDRESS_MAX) return null;
  const at = value.lastIndexOf("@");
  if (at <= 0) return null;
  const local = value.slice(0, at), domain = value.slice(at + 1).toLowerCase();
  if (!LOCAL_PART.test(local) || !DOMAIN.test(domain)) return null;
  return { address: `${local}@${domain}`.toLowerCase(), domain };
}

/**
 * `Name <address@domain>` or `address@domain` as its parts; null when the value is neither.
 *
 * Deliberately narrow, because the same check decides what the admin test may hand to the mail service as a sender:
 * exactly one address, on one line, the angle brackets directly around it. A name may be in double quotes. A name
 * that itself holds `<`, `>`, `"`, `@` or a backslash is refused, and so is a comma or semicolon in a name without
 * quotes: mail programs read those as a second address, or show a warning when a display name looks like an address.
 */
export function parseSender(value: string | null | undefined): SenderParts | null {
  const text = (value ?? "").trim();
  if (!text || text.length > SENDER_MAX || hasHiddenCharacter(text)) return null;
  const named = text.match(/^(.*)<([^<>\s]+)>$/);
  const parsed = parseAddress(named ? named[2] : text);
  if (!parsed) return null;
  if (!named) return { name: null, ...parsed };
  const raw = named[1].trim();
  const quoted = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"');
  const name = (quoted ? raw.slice(1, -1) : raw).trim();
  if (/[<>"@\\]/.test(name) || (!quoted && /[,;]/.test(name))) return null;
  return { name: name || null, ...parsed };
}

function validInbox(value: string): boolean {
  // The same test notify.ts applies before it uses an address as a recipient or as Reply-To.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= ADDRESS_MAX;
}

export type MailSettings = {
  /** Both the Resend key and the sender are set: the site tries to send. */
  configured: boolean;
  apiKeySet: boolean;
  /** The sender exactly as set, without spaces around it (null when it is not set). */
  from: string | null;
  /** The stored value has a space or line break before or after it (the site trims it before use; it should still be corrected in Vercel). */
  fromPadded: boolean;
  /** Its parts, or null when it is not set or not in one of the two accepted formats. */
  sender: SenderParts | null;
  /** Reply-To of mails for families and the inbox for admissions notices. */
  inbox: string;
  inboxIsDefault: boolean;
  /** False when ADMISSIONS_NOTIFY_EMAIL is not an email address: notices then reach nobody and mails carry no Reply-To. */
  inboxValid: boolean;
};

export function mailSettings(env: Record<string, string | undefined> = process.env): MailSettings {
  const rawFrom = env.AUTH_EMAIL_FROM ?? "";
  const from = rawFrom.trim() || null;
  const inbox = env.ADMISSIONS_NOTIFY_EMAIL?.trim() || "";
  const apiKeySet = Boolean(env.RESEND_API_KEY?.trim());
  return {
    configured: Boolean(apiKeySet && from),
    apiKeySet,
    from,
    fromPadded: Boolean(from) && rawFrom !== from,
    sender: parseSender(from),
    inbox: inbox || DEFAULT_ADMISSIONS_INBOX,
    inboxIsDefault: !inbox,
    inboxValid: validInbox(inbox || DEFAULT_ADMISSIONS_INBOX),
  };
}

export type SettingsNote = { level: "problem" | "warning"; text: string };

/**
 * What an administrator should know about the sender as it is set, most serious first. Empty when it is a name with
 * an address in a format the page can read. A "problem" stops or endangers every email; a "warning" is about how the
 * sender looks to families.
 */
export function senderNotes(settings: MailSettings): SettingsNote[] {
  if (!settings.from) return [{ level: "problem", text: "AUTH_EMAIL_FROM is not set, so the site sends no email at all: no invitations, letters, reminders or password resets." }];
  const notes: SettingsNote[] = [];
  if (!settings.sender) {
    notes.push({ level: "problem", text: "This value is not a sender this page can read. It must be one line with one address, written as address@domain or as Name <address@domain>. The mail service may refuse it: send a test below." });
  }
  if (settings.fromPadded) {
    notes.push({ level: "warning", text: "The value in Vercel has a space or a line break before or after it. The site removes it before sending, so emails are not affected; correct it in Vercel anyway, so the value there is exactly the sender shown here." });
  }
  if (settings.sender && !settings.sender.name) {
    const local = settings.sender.address.split("@")[0];
    notes.push({ level: "warning", text: `This is a bare address without a display name, so families see only "${local}" as the sender in their inbox. Write it with a name in front, for example CRI Admissions <${settings.sender.address}>.` });
  }
  return notes;
}

/** The fixed subject of the admin test email. */
export const TEST_EMAIL_SUBJECT = "[CRI] Test email from the site";

const DIVIDER = ["", "──────────", ""];

/**
 * The fixed body of the admin test email, Korean then English like the mails for families.
 *
 * Nothing typed in the browser is printed here. With the site's own sender the body names it (`siteSender`, from the
 * environment). With a sender typed under "Try another sender" (`tried`) the body only says so and points to the
 * From line of the email itself, which is where the mail service puts that sender.
 * `replyTo`: the reply inbox the email carries, or null when the configured inbox is not a usable address (the email
 * then has no Reply-To and a reply goes to the sender).
 */
export function testEmailText(input: { siteSender: string | null; tried: boolean; replyTo: string | null }): string {
  const ko = [
    "CRI 사이트 관리자 화면(Settings → Email sender)에서 보낸 테스트 메일입니다.",
    "",
    ...(input.tried
      ? [
        "보낸 사람: 관리자 화면의 “Try another sender” 칸에 입력한 주소입니다. 이 메일의 보낸 사람 칸에 보이는 주소가 그 주소입니다.",
        "이 메일 한 통만 시험 삼아 그 주소를 보낸 사람으로 하여 보냈습니다. 사이트가 실제로 쓰는 보낸 사람은 바뀌지 않았습니다.",
      ]
      : [
        `보낸 사람: ${input.siteSender ?? "(설정되지 않음)"}`,
        "사이트가 지금 모든 메일에 쓰고 있는 보낸 사람입니다.",
      ]),
    "",
    input.replyTo
      ? `이 메일에 답장하면 ${input.replyTo} 메일함으로 갑니다. 한 번 답장해서 그 메일함에 도착하는지 확인해 주세요.`
      : "답장 받을 주소(ADMISSIONS_NOTIFY_EMAIL)가 올바른 이메일 주소가 아니어서, 이 메일에 답장하면 보낸 사람 주소로 갑니다.",
    "이 메일이 받은편지함이 아니라 스팸함에 들어왔다면, 학생과 학부모에게 가는 메일도 그럴 수 있습니다.",
  ];
  const en = [
    "This is a test email sent from the CRI site's admin screen (Settings → Email sender).",
    "",
    ...(input.tried
      ? [
        "Sender: the address typed under “Try another sender” on the admin screen. It is the address shown in the From line of this email.",
        "Only this one email was sent from it, as a trial. The sender the site really uses has not changed.",
      ]
      : [
        `Sender: ${input.siteSender ?? "(not set)"}`,
        "This is the sender the site uses for every email right now.",
      ]),
    "",
    input.replyTo
      ? `A reply to this email goes to ${input.replyTo}. Reply once to check that it arrives in that inbox.`
      : "The reply address (ADMISSIONS_NOTIFY_EMAIL) is not a valid email address, so a reply to this email goes to the sender's address.",
    "If this email landed in the spam folder instead of the inbox, emails to families may do the same.",
  ];
  return [...ko, ...DIVIDER, ...en].join("\n");
}
