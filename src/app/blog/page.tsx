import BlogClientPage from "./BlogClientPage";
import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { getPublishedPostCards } from "@/lib/public-data";
import { BLOG_CATEGORIES, blogCategoryFromSlug } from "@/lib/blog-categories";
import { getDictionary, getLocale } from "@/i18n";

// Force dynamic rendering since we are fetching from DB
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ category?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLocale()).blog;
  const meta = await pageMetadata({ title: `${t.title} | CRI`, description: t.subtitle, path: "/blog", card: "blog" });
  return { ...meta, alternates: { ...meta.alternates, types: { "application/rss+xml": [{ url: "/feed.xml", title: "CRI Institute Blog" }] } } };
}

export default async function BlogPage({ searchParams }: Props) {
  const posts = await getPublishedPostCards();
  // /blog?category=research-ideas opens with that category selected (a linkable category, e.g. from Instagram).
  const raw = (await searchParams).category;
  const categories = [...new Set([...BLOG_CATEGORIES, ...posts.map((post) => post.category)])];
  const initialCategory = blogCategoryFromSlug(Array.isArray(raw) ? raw[0] : raw, categories) ?? undefined;
  return <BlogClientPage posts={posts} initialCategory={initialCategory} />;
}
