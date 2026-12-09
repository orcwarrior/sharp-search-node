/**
 * markdown.ts — port of fetch.py's render/cells/place_streamed/text_of/page_text/links.
 *
 * The tree comes from htmlparser2's `parseDocument` (domhandler), NOT cheerio's `load`. cheerio's
 * `load` runs a full HTML5 tree constructor that moves post-</html> content into <body> and wraps
 * <template> content in an extra "root" node — both break the React-streaming and "template with
 * only text" rules. `parseDocument` reproduces lxml's flat model: content after </html> stays a
 * top-level sibling, and <template> children are direct (verified in probes/probe-node6.mjs).
 *
 * lxml -> domhandler translation used throughout:
 *   node.text            -> leading text nodes (before the first element/comment child)
 *   child.tail           -> the text nodes that follow a non-text child
 *   `for child in node`  -> non-text children (elements AND comments; lxml counts comments as children)
 *   len(node)            -> count of non-text children
 *   itersiblings()       -> non-text children after this one (text nodes are not siblings in lxml)
 *   text_content()       -> concatenated Text data (comments contribute nothing)
 */
import { parseDocument } from "htmlparser2";
import { decodeBody } from "./charset.js";

interface DomNode {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
  parent?: DomNode;
}

const DROPPED = new Set([
  "script", "style", "noscript", "svg", "canvas", "iframe", "object", "head", "nav", "footer", "aside",
  "button", "select", "textarea",
]);
const DROPPED_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCKS = new Set([
  "address", "article", "blockquote", "details", "div", "dl", "dd", "dt", "fieldset", "figcaption", "figure",
  "form", "header", "hr", "main", "ol", "p", "section", "summary", "table", "td", "th", "ul",
]);
const CELL = 1000;
const MAX_ADDRESS = 500;
const STREAMED = /\$(RC|RS)\("([^"]+)","([^"]+)"\)/g;
const STREAM_DEPTH: Record<string, number> = { $: 1, "$?": 1, "$!": 1, "/$": -1 };

// --- tree helpers -----------------------------------------------------------------------------
const childrenOf = (n: DomNode): DomNode[] => n.children ?? [];
const isElement = (n: DomNode): boolean => n.type === "tag" || n.type === "script" || n.type === "style";
const isComment = (n: DomNode): boolean => n.type === "comment";
const nonTextChildren = (n: DomNode): DomNode[] => childrenOf(n).filter((c) => c.type !== "text");

/** lxml `node.text`: text before the first element/comment child. */
function leadingText(n: DomNode): string {
  let text = "";
  for (const c of childrenOf(n)) {
    if (c.type === "text") text += c.data ?? "";
    else break;
  }
  return text;
}

/** lxml `text_content()`: all Text data in the subtree; comments contribute nothing. */
function textContent(n: DomNode): string {
  let text = "";
  for (const c of childrenOf(n)) {
    if (c.type === "text") text += c.data ?? "";
    else if (isElement(c)) text += textContent(c);
  }
  return text;
}

function findAll(root: DomNode, name: string): DomNode[] {
  const out: DomNode[] = [];
  const walk = (n: DomNode): void => {
    if (isElement(n) && n.name === name) out.push(n);
    for (const c of childrenOf(n)) walk(c);
  };
  walk(root);
  return out;
}

/** Every element in the subtree (root included), matching lxml `iter()` for our purposes. */
function iterElements(root: DomNode): DomNode[] {
  const out: DomNode[] = [];
  const walk = (n: DomNode): void => {
    if (isElement(n)) out.push(n);
    for (const c of childrenOf(n)) walk(c);
  };
  walk(root);
  return out;
}

function removeFromParent(n: DomNode): void {
  const p = n.parent;
  if (!p?.children) return;
  const i = p.children.indexOf(n);
  if (i >= 0) p.children.splice(i, 1);
}

function addPrevious(anchor: DomNode, n: DomNode): void {
  const p = anchor.parent;
  if (!p?.children) return;
  removeFromParent(n);
  const i = p.children.indexOf(anchor);
  p.children.splice(i, 0, n);
  n.parent = p;
}

/** Non-text children that follow `n` (lxml `itersiblings()`). */
function siblingsAfter(n: DomNode): DomNode[] {
  const p = n.parent;
  if (!p?.children) return [];
  const i = p.children.indexOf(n);
  return p.children.slice(i + 1).filter((c) => c.type !== "text");
}

function previousNonTextSibling(n: DomNode): DomNode | null {
  const p = n.parent;
  if (!p?.children) return null;
  const i = p.children.indexOf(n);
  for (let j = i - 1; j >= 0; j--) if (p.children[j].type !== "text") return p.children[j];
  return null;
}

/** Append text to the tail run that follows `prev` (creating a text node if there is none). */
function appendToTail(prev: DomNode, text: string): void {
  const p = prev.parent;
  if (!p?.children) return;
  const i = p.children.indexOf(prev);
  let j = i + 1;
  let last: DomNode | null = null;
  while (j < p.children.length && p.children[j].type === "text") {
    last = p.children[j];
    j++;
  }
  if (last) last.data = (last.data ?? "") + text;
  else p.children.splice(i + 1, 0, { type: "text", data: text, parent: p });
}

/** Append text to the leading-text run of `parent` (lxml `parent.text += ...`). */
function appendToLeading(parent: DomNode, text: string): void {
  const children = parent.children ?? [];
  let idx = 0;
  while (idx < children.length && children[idx].type === "text") idx++;
  if (idx > 0) {
    const last = children[idx - 1];
    last.data = (last.data ?? "") + text;
  } else {
    children.splice(0, 0, { type: "text", data: text, parent });
  }
}

// --- the port ---------------------------------------------------------------------------------

function inline(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ");
}

function hasElementAncestor(n: DomNode, name: string): boolean {
  for (let p = n.parent; p; p = p.parent) {
    if (isElement(p) && p.name === name) return true;
  }
  return false;
}

function shown(n: DomNode): boolean {
  if (!isElement(n)) return false;
  if (DROPPED.has(n.name!)) return false;
  // lxml pulls a stray <title> (not inside <head> or <body>) into an implicit <head>, which render
  // drops; parseDocument leaves it where it was, so hide it here (verified in probes/probe-lxml2.mjs).
  if (n.name === "title" && !hasElementAncestor(n, "head") && !hasElementAncestor(n, "body")) return false;
  const role = n.attribs?.role;
  if (role !== undefined && DROPPED_ROLES.has(role)) return false;
  if (n.attribs?.hidden !== undefined) return false;
  if (n.attribs?.["aria-hidden"] === "true") return false;
  return true;
}

export function resolveUrl(base: string, address: string): string | null {
  try {
    return new URL(address, base).href;
  } catch {
    return null;
  }
}

function withoutFragment(url: string): string {
  const i = url.indexOf("#");
  return i === -1 ? url : url.slice(0, i);
}

function cells(row: DomNode, base: string): string[] | null {
  const found = nonTextChildren(row).filter(shown);
  if (found.length === 0 || leadingText(row).trim() !== "" || nonTextChildren(row).some((c) => tailOf(row, c).trim() !== "")) {
    return null;
  }
  for (const cell of found) {
    if (cell.name !== "td" && cell.name !== "th") return null;
    if (findAll(cell, "tr").length + findAll(cell, "pre").length + findAll(cell, "table").length > 0) return null;
    if (inline(textContent(cell)).length > CELL) return null;
  }
  return found.map((cell) => inline(textOf([cell], base)));
}

/** The tail text that follows child `c` within `row` (text nodes until the next non-text child). */
function tailOf(row: DomNode, c: DomNode): string {
  const children = childrenOf(row);
  const i = children.indexOf(c);
  let text = "";
  for (let j = i + 1; j < children.length && children[j].type === "text"; j++) text += children[j].data ?? "";
  return text;
}

function render(n: DomNode, base: string, out: string[]): void {
  if (!shown(n)) return;
  const tag = n.name!;
  // A <template> with only text holds data (e.g. a site's JSON settings); drop it.
  if (tag === "template" && nonTextChildren(n).length === 0) return;
  if (tag === "pre") {
    out.push("\n\n```\n" + textContent(n).replace(/^\n+|\n+$/g, "") + "\n```\n\n");
    return;
  }
  if (tag === "tr") {
    const row = cells(n, base);
    if (row !== null) {
      if (row.some(Boolean)) out.push("\n| " + row.join(" | "));
      return;
    }
  }
  if (tag === "br") out.push("\n");
  else if (BLOCKS.has(tag)) out.push("\n\n");
  else if (HEADINGS.has(tag)) out.push("\n\n" + "#".repeat(Number(tag[1])) + " ");
  else if (tag === "li") out.push("\n- ");

  const start = out.length;
  let idx = 0;
  let leading = "";
  const children = childrenOf(n);
  while (idx < children.length && children[idx].type === "text") {
    leading += children[idx].data ?? "";
    idx++;
  }
  out.push(inline(leading));
  while (idx < children.length) {
    const child = children[idx];
    if (child.type === "text") {
      idx++;
      continue;
    }
    render(child, base, out);
    idx++;
    let tail = "";
    while (idx < children.length && children[idx].type === "text") {
      tail += children[idx].data ?? "";
      idx++;
    }
    out.push(inline(tail));
  }

  if (tag === "a") {
    const href = resolveUrl(base, n.attribs?.href ?? "");
    const label = out.slice(start).join("").trim();
    if (
      label && href && (href.startsWith("http://") || href.startsWith("https://")) &&
      withoutFragment(href) !== withoutFragment(base) && href.length <= MAX_ADDRESS
    ) {
      out.length = start;
      out.push(`[${label}](${href})`);
    }
  }

  if (BLOCKS.has(tag) || HEADINGS.has(tag)) out.push("\n\n");
}

function textOf(nodes: DomNode[], base: string): string {
  const out: string[] = [];
  for (const n of nodes) render(n, base, out);
  const lines: string[] = [];
  let code = false;
  for (const raw of out.join("").split("\n")) {
    let line = raw;
    if (line.trim() === "```") {
      line = "```";
      code = !code;
    }
    lines.push(code ? line.replace(/\s+$/, "") : line.trim());
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function placeStreamed(roots: DomNode[]): void {
  const nodes: DomNode[] = [];
  for (const root of roots) nodes.push(...iterElements(root));
  const found = new Map<string, DomNode>();
  for (const n of nodes) {
    const id = n.attribs?.id;
    if (isElement(n) && id) found.set(id, n);
  }
  for (const script of nodes.filter((n) => n.name === "script")) {
    for (const match of textContent(script).matchAll(STREAMED)) {
      const [, call, first, second] = match;
      const [moved, there] =
        call === "RS" ? [found.get(first), found.get(second)] : [found.get(second), found.get(first)];
      if (!moved || !there || !moved.parent || !there.parent) continue;
      if (call === "RS") {
        moveIntoPlace(moved, there);
        removeFromParent(there);
        continue;
      }
      // RC: the loading fallback runs up to the matching <!--/$--> comment.
      const loading: DomNode[] = [there];
      let depth = 0;
      let end: DomNode | null = null;
      for (const sib of siblingsAfter(there)) {
        if (isComment(sib)) {
          if (sib.data === "/$" && depth === 0) {
            end = sib;
            break;
          }
          depth += STREAM_DEPTH[sib.data ?? ""] ?? 0;
        }
        loading.push(sib);
      }
      if (end) {
        for (const n of loading) removeFromParent(n);
        moveIntoPlace(moved, end);
      }
    }
  }
}

function moveIntoPlace(source: DomNode, anchor: DomNode): void {
  const srcText = leadingText(source);
  if (srcText) {
    const prev = previousNonTextSibling(anchor);
    if (prev) appendToTail(prev, srcText);
    else if (anchor.parent) appendToLeading(anchor.parent, srcText);
  }
  for (const child of [...nonTextChildren(source)]) addPrevious(anchor, child);
  removeFromParent(source);
}

export function pageText(body: Buffer, base: string, charset: string | null): [string, string] {
  const html = decodeBody(body, charset ?? "iso-8859-1");
  const document = parseDocument(html) as unknown as DomNode;
  const roots = childrenOf(document);
  const titleNode = findAll(document, "title")[0];
  const title = titleNode ? textContent(titleNode) : "";
  placeStreamed(roots);
  let text = textOf(roots, base);
  const mains = findAll(document, "main");
  const chosen = mains.length > 0 ? mains : findAll(document, "article");
  if (chosen.length === 1) {
    const main = textOf(chosen, base);
    if (main.length * 2 > text.length) text = main;
  }
  return [inline(title).trim(), text];
}

export function links(body: Buffer): number {
  const document = parseDocument(decodeBody(body, "utf-8")) as unknown as DomNode;
  let count = 0;
  for (const a of findAll(document, "a")) {
    const address = (a.attribs?.href ?? "").trim().toLowerCase();
    if (address && !address.startsWith("#") && !address.startsWith("javascript:") && !address.startsWith("mailto:") && !address.startsWith("tel:")) {
      count++;
    }
  }
  return count;
}
