/**
 * The turning leaf: a frozen copy of the page being left, laid over the page
 * being opened and swung away on its spine. Plain DOM (no React state), so a
 * turn never re-renders anything and only transform/opacity animate.
 */

export type Direction = "forward" | "back";

export interface LeafClasses {
  sheet: string;
  gloss: string;
  shade: string;
}

const running = new WeakMap<HTMLElement, Animation[]>();
const arrivals = new Set<number>();

/** Cancels a turn in progress and empties the leaf. */
export function clearLeaf(leaf: HTMLElement | null): void {
  if (!leaf) return;
  running.get(leaf)?.forEach((animation) => animation.cancel());
  running.delete(leaf);
  leaf.replaceChildren();
}

function retag(node: Element, tag: string): void {
  const replacement = document.createElement(tag);
  for (const attribute of Array.from(node.attributes)) replacement.setAttribute(attribute.name, attribute.value);
  replacement.append(...Array.from(node.childNodes));
  node.replaceWith(replacement);
}

/**
 * Copies what the reader is looking at right now into the leaf, pixel for
 * pixel (same position in the viewport), before React swaps the page.
 */
export function freezeLeaf(paper: HTMLElement, leaf: HTMLElement, direction: Direction, classes: LeafClasses): void {
  clearLeaf(leaf);
  const rect = paper.getBoundingClientRect();
  const copy = paper.cloneNode(true) as HTMLElement;

  // Only the visible page; no duplicate ids, <main> or <h1> (the leaf is also
  // aria-hidden and inert, so nothing in it can be reached or announced).
  copy.querySelectorAll("[hidden]").forEach((node) => node.remove());
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  copy.querySelectorAll("main, h1").forEach((node) => retag(node, "div"));

  copy.style.position = "absolute";
  copy.style.left = `${rect.left}px`;
  copy.style.top = `${rect.top}px`;
  copy.style.width = `${rect.width}px`;
  copy.style.margin = "0";

  const sheet = document.createElement("div");
  sheet.className = classes.sheet;
  sheet.dataset.leaf = "sheet";
  sheet.dataset.dir = direction;

  const gloss = document.createElement("div");
  gloss.className = classes.gloss;
  gloss.dataset.leaf = "gloss";
  gloss.dataset.dir = direction;

  const shade = document.createElement("div");
  shade.className = classes.shade;
  shade.dataset.leaf = "shade";
  shade.dataset.dir = direction;

  sheet.append(copy, gloss);
  leaf.append(shade, sheet);
}

/** Swings the frozen sheet away on its spine; calls `onDone` when it has gone. */
export function playLeaf(leaf: HTMLElement, direction: Direction, onDone: () => void): void {
  const sheet = leaf.querySelector<HTMLElement>("[data-leaf='sheet']");
  const gloss = leaf.querySelector<HTMLElement>("[data-leaf='gloss']");
  const shade = leaf.querySelector<HTMLElement>("[data-leaf='shade']");
  if (!sheet || !gloss || !shade) {
    clearLeaf(leaf);
    return;
  }

  const forward = direction === "forward";
  const depth = Math.max(1100, Math.round(window.innerWidth * 2.6));
  const end = forward ? -96 : 96;
  sheet.style.transformOrigin = forward ? "0% 50%" : "100% 50%";

  const timing: KeyframeAnimationOptions = {
    duration: 720,
    easing: "cubic-bezier(0.5, 0.02, 0.32, 1)",
    fill: "forwards",
  };

  const animations = [
    sheet.animate(
      [
        { transform: `perspective(${depth}px) rotateY(0deg)` },
        { transform: `perspective(${depth}px) rotateY(${end * 0.32}deg)`, offset: 0.4 },
        { transform: `perspective(${depth}px) rotateY(${end}deg)` },
      ],
      timing,
    ),
    gloss.animate([{ opacity: 0 }, { opacity: 0.55, offset: 0.4 }, { opacity: 1 }], timing),
    shade.animate([{ opacity: 1 }, { opacity: 0.7, offset: 0.4 }, { opacity: 0 }], timing),
  ];
  running.set(leaf, animations);
  animations[0].onfinish = () => {
    if (running.get(leaf) === animations) onDone();
  };
}

/** Briefly flags the element a jump landed on, so the eye finds it. */
export function flagArrival(element: HTMLElement): void {
  element.setAttribute("data-arrived", "");
  const timer = window.setTimeout(() => {
    element.removeAttribute("data-arrived");
    arrivals.delete(timer);
  }, 2200);
  arrivals.add(timer);
}

export function cancelArrivals(): void {
  arrivals.forEach((timer) => window.clearTimeout(timer));
  arrivals.clear();
}
