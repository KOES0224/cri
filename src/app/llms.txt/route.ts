import { ABOUT_FACTS } from "@/app/about/content";
import { getDictionary } from "@/i18n/config";
import { SITE_URL, summarize } from "@/lib/seo";
import { programPath } from "@/lib/program-slug";
import { APPLICATION_CHARGE_LABEL, APPLICATION_FEE_ENABLED } from "@/lib/application-fee";
import { getPublishedPostCards, getPublishedPrograms, getSuccessStoryCards } from "@/lib/public-data";
import { admissionLabel, admissionState, programDate, programFacts } from "@/lib/program-policy";
import { isMembersOnlyPost, isMembersOnlyStory } from "@/lib/members-only";

// A plain-Markdown map of the site for AI assistants and answer engines (https://llmstxt.org).
export const revalidate = 3600;

const url = (path: string) => `${SITE_URL}${path}`;
const line = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
/** Articles whose full text needs a free CRI account (src/lib/members-only.ts); the link shows the opening only. */
const MEMBERS_ONLY = " (members only)";

async function safely<T>(label: string, read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error) {
    console.error(`[llms.txt] ${label} skipped:`, error);
    return [];
  }
}

export async function GET() {
  const t = getDictionary("en");
  const meta = t.system.meta;
  const [programs, posts, stories] = await Promise.all([
    safely("programs", getPublishedPrograms),
    safely("posts", getPublishedPostCards),
    safely("stories", getSuccessStoryCards),
  ]);

  const current = programs.filter((p) => p.category !== "Internship" && admissionState(p) !== "ENDED");
  const programLines = current.map((p) => {
    const facts = programFacts(p);
    const dates = p.startDate ? `${programDate(p.startDate)}${p.endDate ? ` – ${programDate(p.endDate)}` : ""}` : null;
    const tuition = p.tuition != null ? `$${p.tuition.toLocaleString("en-US")} USD` : null;
    const details = [facts.name, facts.format, dates, tuition, admissionLabel(p)].filter(Boolean).join(" · ");
    return `- [${line(p.title)}](${url(programPath(p))}): ${details}. ${summarize(p.description, 220)}`;
  });

  const body = [
    "# CRI",
    "",
    `> ${line(t.system.site.description)}`,
    "",
    `CRI is a research education institution. It began in California in ${ABOUT_FACTS.foundingYear}, founded as ${ABOUT_FACTS.foundingName}, and today operates from Korea, working with students and faculty around the world (hence criglobal.org). Students in Grades 9–12, and some university students, research a question of their own with a university professor and a teaching assistant, and write their own paper. Faculty come from top-30 universities in the US and UK, and more than 90% are full professors.`,
    "",
    `CRI cares most about the middle of a research project: reading, choosing a method, getting stuck and revising, rather than the paper alone or admissions results. Its stated goal is not admission to a particular university but helping each student develop what they love through honest, rigorous work. More: [About CRI](${url("/about")}).`,
    "",
    "The site is in English, with Korean pages under https://criglobal.org/ko. Blog articles are in English. Items marked (members only) show their opening to everyone; the full text needs a free CRI account.",
    "",
    "## Programs",
    "",
    `- [Research programs overview](${url("/research")}): ${meta.research.description}`,
    `- [Seoul & Global Research Program (summer, in person)](${url("/research/summer-camp")}): ${meta.summer.description}`,
    `- [Winter Online Research Program](${url("/research/winter")}): ${meta.winter.description}`,
    `- [1-on-1 Advanced Research Program](${url("/research/1-on-1")}): ${meta.oneOnOne.description}`,
    ...(programLines.length ? ["", "### Program listings", "", ...programLines] : []),
    "",
    "## Admissions",
    "",
    `- [Application guide and fees](${url("/admissions")}): ${meta.admissions.description}`,
    `- [Refund policy](${url("/refunds")})`,
    ...(APPLICATION_FEE_ENABLED ? [`- Application fee: ${APPLICATION_CHARGE_LABEL} per application, paid online by card in US dollars at submission. It covers admissions review and is separate from tuition, which is due only after admission.`] : []),
    `- [Contact admissions](${url("/contact")}): ${meta.contact.description}`,
    "",
    "## Student outcomes",
    "",
    ...stories.map((s) => `- [${line(s.projectTitle)}](${url(`/success/${s.slug}`)}): ${line(s.university)}${isMembersOnlyStory() ? MEMBERS_ONLY : ""}`),
    "",
    "## Guides and articles",
    "",
    ...posts.map((p) => `- [${line(p.title)}](${url(`/blog/${p.slug ?? p.id}`)})${p.excerpt ? `: ${summarize(p.excerpt, 200)}` : ""}${isMembersOnlyPost(p) ? MEMBERS_ONLY : ""}`),
    "",
    "## Contact",
    "",
    "- Email: support@cri.kr",
    "- Phone: +82 2-6203-8999",
    "- Korean-language articles: https://blog.naver.com/cri_official",
    "",
  ].join("\n");

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
