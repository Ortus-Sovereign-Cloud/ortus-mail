// The few formats Compose writes (bold, italic, a bulleted list, links):
// any HTML, from a draft or the editor, is rebuilt from scratch with only
// those, and the plain-text part is made from the same tree.

/** Elements dropped with everything in them. */
const DROPPED = new Set(["SCRIPT", "STYLE", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "HEAD", "TITLE", "META", "LINK", "SVG", "MATH", "NOSCRIPT", "TEXTAREA", "SELECT", "BUTTON"]);

/** A link's address when it is one mail may carry (web or mail), else null. */
export function safeHref(href: string | null): string | null {
  const value = (href ?? "").trim();
  return /^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(value) ? value : null;
}

/** What the person typed as a link, made into an address (or null). */
export function linkFrom(typed: string): string | null {
  const value = typed.trim();
  if (!value) return null;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return safeHref(`mailto:${value}`);
  return safeHref(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
}

/** Only bold, italic, lists, list items, links, line breaks and lines of `source`, as new nodes. */
export function clean(source: Node): DocumentFragment {
  const out = document.createDocumentFragment();
  const walk = (node: Node, parent: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        parent.appendChild(document.createTextNode(child.textContent ?? ""));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const element = child as Element;
      const tag = element.tagName.toUpperCase();
      if (DROPPED.has(tag)) continue;
      let made: Element | null = null;
      if (tag === "B" || tag === "STRONG") made = document.createElement("b");
      else if (tag === "I" || tag === "EM") made = document.createElement("i");
      else if (tag === "UL" || tag === "OL") made = document.createElement("ul");
      else if (tag === "LI") made = document.createElement("li");
      else if (tag === "P" || tag === "DIV") made = document.createElement("div");
      else if (tag === "BR") {
        parent.appendChild(document.createElement("br"));
        continue;
      } else if (tag === "A") {
        const href = safeHref(element.getAttribute("href"));
        if (href) {
          made = document.createElement("a");
          made.setAttribute("href", href);
        }
      }
      if (made) {
        walk(element, made);
        parent.appendChild(made);
      } else {
        // Anything else keeps only what is inside it.
        walk(element, parent);
      }
    }
  };
  walk(source, out);
  return out;
}

/** Nodes for `html` from elsewhere (a draft): parsed inert, then cleaned. */
export function fromHtml(html: string): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return clean(parsed.body);
}

/** Nodes for plain text: a line each. */
export function fromText(text: string): DocumentFragment {
  const out = document.createDocumentFragment();
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const div = document.createElement("div");
    if (line) div.textContent = line;
    else div.appendChild(document.createElement("br"));
    out.appendChild(div);
  }
  return out;
}

/** Whether there is any format in it (else plain text says it all). */
export function formatted(root: Node): boolean {
  return root instanceof Element || root instanceof DocumentFragment ? Boolean(root.querySelector("b, strong, i, em, ul, ol, a[href]")) : false;
}

/** The cleaned HTML of `root`'s contents. */
export function toHtml(root: Node): string {
  const box = document.createElement("div");
  box.appendChild(clean(root));
  return box.innerHTML;
}

/** The plain text of `root`'s contents: lines, "- " for list items, links with their address. */
export function toText(root: Node): string {
  let out = "";
  const newline = (): void => {
    if (out && !out.endsWith("\n")) out += "\n";
  };
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += (child.textContent ?? "").replace(/ /g, " ");
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const element = child as Element;
      const tag = element.tagName.toUpperCase();
      if (DROPPED.has(tag)) continue;
      if (tag === "BR") {
        out += "\n";
      } else if (tag === "LI") {
        newline();
        out += "- ";
        walk(element);
        newline();
      } else if (tag === "DIV" || tag === "P" || tag === "UL" || tag === "OL") {
        newline();
        walk(element);
        newline();
      } else if (tag === "A") {
        const before = out.length;
        walk(element);
        const shown = out.slice(before).trim();
        const href = safeHref(element.getAttribute("href"));
        const address = href?.replace(/^mailto:/i, "");
        if (address && shown !== address && shown !== href) out += ` (${address})`;
      } else {
        walk(element);
      }
    }
  };
  walk(root);
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+$/, "");
}
