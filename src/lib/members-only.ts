/**
 * Which articles are for signed-in members only. Signed-out visitors read the lead-in (about the first paragraph,
 * cut on the server by src/lib/lead-in.ts) and then a sign-up box; members read everything. Pure and safe in client
 * components (list badges use it). Each switch below is one line.
 */

/** Blog categories (stored strings, src/lib/blog-categories.ts) whose posts are members-only. */
export const MEMBERS_ONLY_CATEGORIES: readonly string[] = ["Research Ideas"];

/** Every student success story is members-only while this is true. */
export const MEMBERS_ONLY_STORIES = true;

export function isMembersOnlyPost(post: { category?: string | null } | null | undefined): boolean {
  return Boolean(post?.category && MEMBERS_ONLY_CATEGORIES.includes(post.category));
}

export function isMembersOnlyStory(story?: { description?: string | null } | null): boolean {
  // A story without a body has nothing to hold back.
  return MEMBERS_ONLY_STORIES && (story === undefined || story === null || Boolean(story.description?.trim()));
}
