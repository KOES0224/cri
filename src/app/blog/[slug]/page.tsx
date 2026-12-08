import { notFound } from "next/navigation";
import Image from "next/image";
import Link from "@/i18n/link";
import type { Metadata } from "next";
import { ArrowLeft, ArrowRight, Clock, ExternalLink } from "lucide-react";
import { format } from "date-fns";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import EditorialCover from "@/components/EditorialCover";
import MembersOnlyGate from "@/components/MembersOnlyGate";
import { getPost, getPublishedPostCards } from "@/lib/public-data";
import { pageMetadata, summarize } from "@/lib/seo";
import { JsonLd, articleJsonLd, breadcrumbJsonLd } from "@/lib/structured-data";
import { getDictionary, getLocale } from "@/i18n";
import { localizedPath } from "@/i18n/routing";
import { isMembersOnlyPost } from "@/lib/members-only";
import { articleView, teaserSource } from "@/lib/lead-in";
import { getViewer } from "@/lib/viewer";
import { isVerifiedGoogleCrawler } from "@/lib/googlebot";
import { GATE_ANCHOR } from "@/lib/auth-input";

type Props = { params: Promise<{ slug: string }> };

// Members-only posts differ per visitor (signed in or not), so this page is rendered for every request. Never add
// revalidate, generateStaticParams or "use cache" here: one cached copy would then be served to everyone.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await getPost((await params).slug);
  if (!post) return {};
  // A members-only post's description comes from its excerpt or its lead-in, never from the hidden part.
  const description = summarize(post.excerpt || teaserSource(post.content, isMembersOnlyPost(post)));
  const meta = await pageMetadata({
    title: `${post.title} | CRI`,
    description,
    path: `/blog/${post.slug || post.id}`,
    image: post.imageUrl,
    type: "article",
  });
  return {
    ...meta,
    alternates: { ...meta.alternates, types: { "application/rss+xml": [{ url: "/feed.xml", title: "CRI Institute Blog" }] } },
    openGraph: {
      ...meta.openGraph,
      type: "article",
      ...(post.publishedAt ? { publishedTime: post.publishedAt.toISOString() } : {}),
      modifiedTime: post.updatedAt.toISOString(),
      section: post.category,
    },
    // Drafts are reachable by URL for preview but must not be indexed.
    ...(post.publishedAt ? {} : { robots: { index: false, follow: true } }),
  };
}

const RELATED_COUNT = 3;

function wordCount(markdown: string) {
  return markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "").split(/\s+/).filter(Boolean).length;
}

function readingMinutes(markdown: string) {
  return Math.max(1, Math.round(wordCount(markdown) / 230));
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await getPost(slug);
  if (!post) return notFound();

  const locale = await getLocale();
  const t = getDictionary(locale).blog;
  const label = (category: string) => t.categories[category] ?? category;
  const date = format(new Date(post.publishedAt ?? post.createdAt), t.dateFormat);
  const path = `/blog/${post.slug || post.id}`;
  const gated = isMembersOnlyPost(post);
  // Signed-out readers of a members-only post get the "locked" view: the lead-in only. The hidden part is never
  // rendered, put in metadata or JSON-LD, or passed to a client component for them. Members and verified Google
  // crawlers get the whole post, the hidden part inside .members-only (paywall markup below).
  const view = await articleView(post.content, gated, async () => Boolean(await getViewer()) || (await isVerifiedGoogleCrawler()));
  const locked = view.mode === "locked";
  const naverSource = post.externalLink?.includes("blog.naver.com");
  // Same category first, topped up with the newest other articles so every page links onward.
  const others = (await getPublishedPostCards()).filter((p) => p.id !== post.id);
  const sameCategory = others.filter((p) => p.category === post.category);
  const related = [...sameCategory, ...others.filter((p) => p.category !== post.category)].slice(0, RELATED_COUNT);
  const relatedHeading = sameCategory.length >= RELATED_COUNT ? t.moreIn(label(post.category)) : t.keepReading;
  const minutes = readingMinutes(post.content);

  return (
    <div className="bg-[#FAFAFA] min-h-screen pt-32 pb-32">
      <JsonLd
        data={[
          articleJsonLd({
            path,
            headline: post.title,
            description: summarize(post.excerpt || teaserSource(post.content, gated)),
            image: post.imageUrl,
            published: post.publishedAt ?? post.createdAt,
            modified: post.updatedAt,
            basedOn: naverSource && !locked ? post.externalLink : null,
            section: post.category,
            // Length only; it reads as a teaser.
            wordCount: wordCount(post.content),
            membersOnly: view.mode !== "open",
          }),
          breadcrumbJsonLd(locale, [["CRI", "/"], [t.title, "/blog"], [post.title, path]]),
        ]}
      />
      <div className="max-w-4xl mx-auto px-6">
        <Link href="/blog" className="inline-flex items-center text-gray-500 hover:text-gray-900 transition-colors mb-8 font-medium">
          <ArrowLeft className="w-4 h-4 mr-2" /> {t.back}
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500 mb-6">
          <span className="font-bold text-blue-600 bg-blue-50 px-3 py-1 rounded-full">{label(post.category)}</span>
          <span>{date}</span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1"><Clock className="w-4 h-4" /> {t.minutesRead(minutes)}</span>
        </div>

        <h1 className="text-4xl md:text-5xl font-black text-gray-900 tracking-tight mb-6 leading-[1.1]">{post.title}</h1>
        {post.excerpt && <p className="text-xl text-gray-600 leading-relaxed mb-10 max-w-3xl">{post.excerpt}</p>}
        {locale === "ko" && naverSource && post.externalLink && !locked && (
          <p className="-mt-4 mb-8 text-sm text-gray-600">
            {t.koreanOriginalNote}{" "}
            <a href={post.externalLink} target="_blank" rel="noopener noreferrer" className="font-bold text-blue-600 hover:underline">{t.koreanOriginal} →</a>
          </p>
        )}

        <div className="relative w-full aspect-[16/9] mb-10 rounded-3xl overflow-hidden shadow-sm border border-gray-100 bg-gray-100">
          {post.imageUrl ? (
            <Image src={post.imageUrl} alt={post.title} fill priority sizes="(max-width: 896px) 100vw, 896px" className="object-cover" referrerPolicy="no-referrer" />
          ) : (
            <EditorialCover category={post.category} label={label(post.category)} size="hero" />
          )}
        </div>

        <article aria-label="Article" className="bg-white rounded-3xl border border-gray-100 shadow-sm px-6 py-10 sm:px-10 md:px-16 md:py-14">
          {view.mode === "open" && <MarkdownRenderer content={view.body} className="mx-auto max-w-[44rem]" />}
          {view.mode === "member" && (
            <>
              <MarkdownRenderer content={view.lead} className="mx-auto max-w-[44rem]" />
              <div id={GATE_ANCHOR} className="members-only scroll-mt-32 mt-6">
                <MarkdownRenderer content={view.rest} className="mx-auto max-w-[44rem]" />
              </div>
            </>
          )}
          {view.mode === "locked" && (
            <>
              {view.lead && <MarkdownRenderer content={view.lead} className="mx-auto max-w-[44rem]" />}
              <MembersOnlyGate kind="post" slug={post.slug || post.id} returnTo={`${localizedPath(path, locale)}#${GATE_ANCHOR}`} minutes={minutes} headings={view.hiddenHeadings} locale={locale} />
            </>
          )}

          {post.externalLink && !locked && (
            <div className="mx-auto max-w-[44rem] mt-12 pt-6 border-t border-gray-100 text-sm text-gray-500">
              <a href={post.externalLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 hover:text-gray-900 underline-offset-4 hover:underline">
                {naverSource ? t.koreanOriginal : t.relatedPublication} <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          )}
        </article>

        <div className="mt-10 rounded-3xl bg-gray-900 text-white p-8 md:p-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <p className="text-2xl font-bold">{t.ctaTitle}</p>
            <p className="text-gray-300 mt-2">{t.ctaBody}</p>
          </div>
          <div className="flex flex-wrap gap-3 shrink-0">
            <Link href="/research" className="bg-white text-gray-900 px-6 py-3 rounded-xl font-bold hover:bg-blue-50 transition-colors click-press">{t.seePrograms}</Link>
            <Link href="/contact" className="border border-white/30 px-6 py-3 rounded-xl font-bold hover:bg-white/10 transition-colors click-press">{t.askAdmissions}</Link>
          </div>
        </div>

        {related.length > 0 && (
          <section className="mt-20" aria-labelledby="related-heading">
            <h2 id="related-heading" className="text-2xl font-black tracking-tight text-gray-900 mb-6">{relatedHeading}</h2>
            <div className="grid sm:grid-cols-3 gap-6">
              {related.map((item) => (
                <Link key={item.id} href={`/blog/${item.slug || item.id}`} className="group bg-white rounded-2xl overflow-hidden border border-gray-100 shadow-sm hover:shadow-lg transition-all flex flex-col">
                  <div className="relative h-36 bg-gray-100 overflow-hidden">
                    {item.imageUrl ? (
                      <Image src={item.imageUrl} alt="" fill sizes="(max-width: 640px) 100vw, 300px" className="object-cover group-hover:scale-105 transition-transform duration-500" />
                    ) : (
                      <EditorialCover category={item.category} label={label(item.category)} />
                    )}
                  </div>
                  <div className="p-5 flex-1 flex flex-col">
                    <p className="font-bold text-gray-900 leading-snug mb-3">{item.title}</p>
                    <span className="mt-auto inline-flex items-center text-sm font-bold text-blue-600">
                      {t.read} <ArrowRight className="w-4 h-4 ml-1 group-hover:translate-x-1 transition-transform" />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
