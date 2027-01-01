import type { Element, ElementContent, Root } from "hast";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { defaultRehypePlugins, type StreamdownProps } from "streamdown";

// Keep Streamdown's filters, allowing item links to reach the chat card renderer.
const chatSanitizePlugin: NonNullable<
  StreamdownProps["rehypePlugins"]
>[number] = [
  rehypeSanitize,
  {
    ...defaultSchema,
    protocols: {
      ...defaultSchema.protocols,
      href: [...(defaultSchema.protocols?.href ?? []), "item"],
    },
  },
];

function isBlank(node: ElementContent): boolean {
  return node.type === "text" && !node.value.trim();
}

function isItemLink(node: Element): boolean {
  return (
    node.tagName === "a" &&
    String(node.properties.href ?? "").startsWith("item://")
  );
}

/** The item link a list row opens with, also inside a paragraph or bold text. */
function findLeadingItemLink(parent: Element): Element | undefined {
  const first = parent.children.find((child) => !isBlank(child));
  if (first?.type !== "element") return undefined;
  if (isItemLink(first)) return first;
  return ["p", "strong", "em"].includes(first.tagName)
    ? findLeadingItemLink(first)
    : undefined;
}

function markItemCards(parent: Root | Element): void {
  for (const child of parent.children) {
    if (child.type !== "element") continue;
    const content = child.children.filter((node) => !isBlank(node));
    const isAlone = child.tagName === "p" && content.length === 1;
    if (child.tagName === "li" || isAlone) {
      const link = findLeadingItemLink(child);
      if (link) link.properties.dataCard = "true";
    }
    markItemCards(child);
  }
}

// A card in the middle of a sentence would split it, so only links that open a list
// row or stand alone become cards.
function chatCardPlugin() {
  return (tree: Root) => markItemCards(tree);
}

export const chatRehypePlugins = [
  ...Object.values({
    ...defaultRehypePlugins,
    sanitize: chatSanitizePlugin,
  }),
  chatCardPlugin,
];
