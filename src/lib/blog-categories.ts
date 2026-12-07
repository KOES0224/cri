/**
 * Blog categories shown as filters on /blog. The admin form offers exactly these. The string is stored on every post,
 * so never rename one here: change its display labels in src/i18n (blog.categories) instead.
 */
export const BLOG_CATEGORIES = [
  "Programs & Faculty",
  "Admissions Insights",
  "Research & Writing",
  // Long do-it-yourself research-idea articles (논문 아이디어); members-only, see src/lib/members-only.ts.
  "Research Ideas",
  "Competitions & Activities",
  "Majors & Careers",
  "Inside CRI",
  "Science & Discovery",
] as const;

export type BlogCategory = (typeof BLOG_CATEGORIES)[number];

/** "Research Ideas" → "research-ideas": the value of /blog?category=…, so a category can be linked (e.g. from Instagram). */
export function blogCategorySlug(category: string): string {
  return category.toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** The stored category a ?category= value names, among the given categories; null when it names none. */
export function blogCategoryFromSlug(slug: string | null | undefined, categories: readonly string[]): string | null {
  const wanted = (slug ?? "").trim().toLowerCase();
  if (!wanted) return null;
  return categories.find((category) => blogCategorySlug(category) === wanted) ?? null;
}
