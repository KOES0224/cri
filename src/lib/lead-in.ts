/**
 * The lead-in of a members-only article: what a signed-out reader sees before the sign-up box. Server code only (the
 * Markdown parser is not meant for the browser bundle).
 *
 * The body is parsed with the parser stack react-markdown uses (unified + remark-parse + remark-gfm), so the cut
 * falls on a block boundary that readers also see. The lead keeps up to two opening blocks that are not text (a
 * heading, a picture, a quote), then the first text paragraph, plus the next paragraph when the first is short. It
 * stops at the next heading. Whatever comes after is the hidden part.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent } from "mdast";

/** A first paragraph shorter than this (in characters of text) takes the next paragraph along. */
export const SHORT_PARAGRAPH_CHARS = 200;
const MAX_OPENING_BLOCKS = 2;

export type LeadIn = {
  /** Markdown shown to everyone, cut at a block boundary. */
  lead: string;
  /** Markdown after the lead; blank when there is nothing to hold back. */
  rest: string;
  /** Text of the h2/h3 headings inside `rest` (a teaser list in the sign-up box). */
  hiddenHeadings: string[];
};

const parser = unified().use(remarkParse).use(remarkGfm);

type MdNode = { type: string; value?: string; depth?: number; children?: MdNode[] };

function textOf(node: MdNode): string {
  if ((node.type === "text" || node.type === "inlineCode") && typeof node.value === "string") return node.value;
  if (node.type === "break") return " ";
  return (node.children ?? []).map(textOf).join("");
}

function meaningful(children: MdNode[] = []) {
  return children.filter((child) => !(child.type === "text" && !(child.value ?? "").trim()));
}

/** A paragraph holding nothing but one picture (optionally linked): MarkdownRenderer shows it as a figure. */
function isPicture(node: MdNode): boolean {
  if (node.type !== "paragraph") return false;
  const kids = meaningful(node.children);
  if (kids.length !== 1) return false;
  const only = kids[0];
  if (only.type === "image" || only.type === "imageReference") return true;
  if (only.type !== "link" && only.type !== "linkReference") return false;
  const inner = meaningful(only.children);
  return inner.length === 1 && (inner[0].type === "image" || inner[0].type === "imageReference");
}

const isTextParagraph = (node: MdNode | undefined): boolean => Boolean(node && node.type === "paragraph" && !isPicture(node) && textOf(node).trim());
const isOpeningBlock = (node: MdNode): boolean => node.type === "heading" || node.type === "blockquote" || isPicture(node);
const clean = (text: string) => text.replace(/\s+/g, " ").trim();

const memo = new Map<string, LeadIn>();
const MEMO_SIZE = 64;

export function leadIn(markdown: string | null | undefined): LeadIn {
  const md = (markdown ?? "").replace(/\r\n?/g, "\n");
  const known = memo.get(md);
  if (known) return known;
  const result = cut(md);
  if (memo.size >= MEMO_SIZE) memo.delete(memo.keys().next().value as string);
  memo.set(md, result);
  return result;
}

function cut(md: string): LeadIn {
  const blocks = ((parser.parse(md) as Root).children as RootContent[]).filter((node) => node.position?.end.offset !== undefined);
  let last = -1;
  let i = 0;
  while (i < blocks.length && i < MAX_OPENING_BLOCKS && isOpeningBlock(blocks[i] as MdNode)) last = i++;
  if (isTextParagraph(blocks[i] as MdNode)) {
    last = i;
    if (textOf(blocks[i] as MdNode).trim().length < SHORT_PARAGRAPH_CHARS && isTextParagraph(blocks[i + 1] as MdNode)) last = i + 1;
  }
  const end = last >= 0 ? blocks[last].position!.end.offset! : 0;
  const lead = md.slice(0, end).trimEnd();
  // Drop the blank lines between the two parts, never the indentation of the first hidden line (it can be code).
  const rest = md.slice(end).replace(/^(?:[ \t]*\n)+/, "");
  const hiddenHeadings = blocks
    .slice(last + 1)
    .filter((node) => node.type === "heading" && (node.depth === 2 || node.depth === 3))
    .map((node) => clean(textOf(node as MdNode)))
    .filter(Boolean);
  return { lead, rest: rest.trim() ? rest : "", hiddenHeadings };
}

/**
 * What one request may see of an article. A signed-out reader of a gated article gets the "locked" view, which has no
 * field for the hidden part, so a page cannot render or pass it on by mistake. `canRead` (session, verified Google
 * crawler) is asked only when something is actually held back.
 */
export type ArticleView =
  | { mode: "open"; body: string }
  | { mode: "member"; lead: string; rest: string }
  | { mode: "locked"; lead: string; hiddenHeadings: string[] };

export async function articleView(body: string | null | undefined, gated: boolean, canRead: () => Promise<boolean>): Promise<ArticleView> {
  const text = body ?? "";
  if (!gated) return { mode: "open", body: text };
  const { lead, rest, hiddenHeadings } = leadIn(text);
  if (!rest) return { mode: "open", body: text };
  if (await canRead()) return { mode: "member", lead, rest };
  return { mode: "locked", lead, hiddenHeadings };
}

/** Text for meta descriptions and JSON-LD: a gated article's description never runs past its lead-in. */
export function teaserSource(body: string | null | undefined, gated: boolean): string {
  return gated ? leadIn(body).lead : body ?? "";
}
