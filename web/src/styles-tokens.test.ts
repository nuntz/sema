import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { phoneGridMaxWidth } from "./layout/justified";
import {
  compactHeaderMaxWidth,
  peekPhoneQuery,
  phoneViewportMaxWidth,
  shortPeekMaxHeight,
  smallPhoneMaxWidth,
  wideReaderMinWidth,
} from "./viewport";

const srcDir = join(import.meta.dirname);
const styles = readFileSync(join(srcDir, "styles.css"), "utf8");

// The body of the rule whose selector text is exactly `selector`, by brace matching.
function block(selector: string): string {
  const start = styles.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const open = styles.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < styles.length; index += 1) {
    if (styles[index] === "{") depth += 1;
    if (styles[index] === "}") depth -= 1;
    if (depth === 0) return styles.slice(open + 1, index);
  }
  throw new Error(`${selector} block is not closed`);
}

function declarations(body: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(name, value.replace(/\s+/g, " ").trim());
  }
  return tokens;
}

// Each viewport-width @media block, by brace matching, with comments removed.
function widthQueries(): { query: string; body: string }[] {
  const css = styles.replace(/\/\*[\s\S]*?\*\//g, "");
  const queries: { query: string; body: string }[] = [];
  for (const match of css.matchAll(
    /@media([^{]*\((?:max|min)-width[^{]*)\{/g,
  )) {
    const open = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let index = open;
    for (; depth > 0; index += 1) {
      if (css[index] === "{") depth += 1;
      if (css[index] === "}") depth -= 1;
    }
    queries.push({ query: match[1].trim(), body: css.slice(open, index - 1) });
  }
  return queries;
}

// The flat rules of a block body as [selector, declarations].
function rules(body: string): [string, string][] {
  return [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector, declarations]) => [selector.trim(), declarations],
  );
}

function typeScale(declarations: string): Record<string, string> {
  return Object.fromEntries(
    [...declarations.matchAll(/(--type-[\w-]+)\s*:\s*([^;]+);/g)].map(
      ([, name, value]) => [name, value.trim()],
    ),
  );
}

// Each width bound in `text`, as "max-width: 723px".
function widthBounds(text: string): string[] {
  return [...text.matchAll(/\(((?:max|min)-width):\s*(\d+)px\)/g)].map(
    ([, bound, px]) => `${bound}: ${px}px`,
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
  });
}

function goFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return goFiles(path);
    return /\.go$/.test(entry.name) && !/_test\.go$/.test(entry.name)
      ? [path]
      : [];
  });
}

describe("styles.css tokens", () => {
  it("declares the same light tokens for the light choice and the light system theme", () => {
    const chosen = declarations(block(':root[data-theme="light"]'));
    const system = declarations(block(':root:not([data-theme="dark"])'));
    expect(Object.fromEntries(system)).toEqual(Object.fromEntries(chosen));
  });

  it("uses every token it defines", () => {
    const defined = new Set(
      [...styles.matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:/gm)].map(
        ([, name]) => name,
      ),
    );
    const sources = sourceFiles(srcDir)
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    const used = new Set(
      [...sources.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name),
    );
    expect([...defined].filter((name) => !used.has(name)).sort()).toEqual([]);
  });

  // A rule whose class no source writes matches nothing. #107 removed the
  // split chip's class while #102's small-phone rules still targeted it; the
  // two merged without a conflict and the rules went quiet (f37c040).
  it("styles only classes that some source writes", () => {
    const css = styles.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{/g)]
      .map(([, selector]) => selector)
      .join("\n");
    const styled = new Set(
      [...selectors.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(([, name]) => name),
    );
    // The app's TypeScript and page, plus the Go extractor that writes the
    // stored reader bodies' classes. Tests and the static header fixture
    // don't count: a class only they write is gone from the app.
    const goDir = join(srcDir, "../../internal");
    const sources = [
      ...sourceFiles(srcDir).filter(
        (path) =>
          /\.tsx?$/.test(path) &&
          !/\.test\.tsx?$/.test(path) &&
          !path.includes("/e2e/"),
      ),
      join(srcDir, "../index.html"),
      ...goFiles(goDir),
    ]
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    // A class built from a template, as `icon-${size()}`, counts by prefix.
    const prefixes = [...sources.matchAll(/([a-z][\w-]*-)\$\{/g)].map(
      ([, prefix]) => prefix,
    );
    const unwritten = [...styled].filter(
      (name) =>
        !sources.includes(name) &&
        !prefixes.some((prefix) => name.startsWith(prefix)),
    );
    expect(unwritten.sort()).toEqual([]);
  });

  // DESIGN.md's Three Faces Rule: no weight outside 300–600. The cell titles'
  // 700s were always overridden, so they said on paper what no cell rendered
  // (#98).
  it("sets no font weight outside 300–600", () => {
    const css = styles.replace(/\/\*[\s\S]*?\*\//g, "");
    const weights = [
      ...css.matchAll(/font-weight\s*:\s*([^;}]+)/g),
      ...css.matchAll(/(?:^|[{;\s])font\s*:\s*(\d{3}|bold(?:er)?)\b/gm),
    ]
      .map(([, value]) => value.trim())
      .filter((value) => {
        const weight =
          value === "bold" || value === "bolder" ? 700 : Number(value);
        return Number.isFinite(weight) && (weight < 300 || weight > 600);
      });
    expect(weights).toEqual([]);
  });
});

// A phone grid is set by the grid's own width (#85), so grid cell CSS keys on
// .mobile-refined-grid. A viewport query styling a cell switches at another
// edge than the layout does, as #84 and #85 did.
describe("styles.css grid edge", () => {
  const gridCell =
    /\.(?:grid-row|grid-cell|cell-[\w-]+|reddit-cell|story-[\w-]+|signal-mobile-chip|kept-marker|refined-grid|mobile-refined-grid|end-of-feed|scope-cell)\b/;
  // Search results and Similar share cell classes and follow the
  // viewport; the finish card's narrow layout is a known viewport rule.
  const viewportScoped = /\.(?:search-results|similar-overlay)\b/;
  const allowed = new Set([
    "(max-width: 520px) .end-of-feed.finish-card > div",
    "(max-width: 520px) .end-of-feed.finish-card button",
  ]);

  it("keys grid cell rules on the phone grid class, not a viewport width", () => {
    const viewportCellRules = widthQueries().flatMap(({ query, body }) =>
      rules(body).flatMap(([selector]) =>
        selector
          .split(",")
          .map((part) => part.trim())
          .filter((part) => gridCell.test(part) && !viewportScoped.test(part))
          .map((part) => `${query} ${part}`),
      ),
    );
    expect(viewportCellRules.filter((rule) => !allowed.has(rule))).toEqual([]);
  });

  it("gives a phone grid the phone type scale of narrow viewports", () => {
    const viewportScale = widthQueries()
      .filter(
        ({ query }) => query === `(max-width: ${phoneViewportMaxWidth - 1}px)`,
      )
      .flatMap(({ body }) => rules(body))
      .filter(([selector]) => selector === ":root")
      .map(([, declarations]) => typeScale(declarations));
    expect(viewportScale).toHaveLength(1);
    expect(typeScale(block(".mobile-refined-grid"))).toEqual(viewportScale[0]);
  });
});

// The viewport's phone edge is one constant, so tests can take their widths
// from it. A query a pixel off it switches part of the page at another width,
// as the tag chips' and Feed triage's `max-width: 620px` did (#87).
describe("styles.css viewport phone edge", () => {
  // One phone edge for the chrome and the grid (#86): a viewport narrower
  // than the grid's edge gets the phone chrome, so a phone grid never sits
  // under desktop chrome on a device without a classic scrollbar.
  it("puts the viewport phone edge at the grid's phone edge", () => {
    expect(phoneViewportMaxWidth).toBe(phoneGridMaxWidth);
  });

  // Both bounds of each edge viewport.ts names: the phone edge, and the
  // steps inside a range (the small-phone header, the header's compaction,
  // the wide reader). The finish card's stacked layout is a CSS-only step.
  const bounds = new Set([
    ...[
      phoneViewportMaxWidth,
      smallPhoneMaxWidth,
      compactHeaderMaxWidth,
      wideReaderMinWidth,
    ].flatMap((width) => [
      `max-width: ${width - 1}px`,
      `min-width: ${width}px`,
    ]),
    "max-width: 520px",
  ]);

  it("switches at the viewport phone edge or a named step", () => {
    const stray = widthQueries().flatMap(({ query }) =>
      widthBounds(query)
        .filter((width) => !bounds.has(width))
        .map(() => query),
    );
    expect([...new Set(stray)]).toEqual([]);
  });

  // TypeScript's media queries and sizes= hints build their widths from
  // viewport.ts, so a literal width here is a stray edge, as SimilarPanel's
  // and ConfirmRemove's 700px were (#86).
  it("builds TypeScript's media queries from viewport.ts", () => {
    const literal = sourceFiles(srcDir)
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .flatMap((path) =>
        widthBounds(readFileSync(path, "utf8")).map(
          (width) => `${path.slice(srcDir.length + 1)} (${width})`,
        ),
      );
    expect(literal).toEqual([]);
  });
});

// The image Peek's phone layout has an edge of its own: a phone viewport, or a
// touch screen at most 500px high (#223). Lightbox reads it in script and the
// stylesheet states it again, as the phone's rules and as the desktop's, so
// each is evaluated on both sides of every bound rather than read as text.
describe("styles.css image Peek phone edge", () => {
  type Screen = { width: number; height: number; coarse: boolean };

  // Whether `screen` matches a media query list, in the installed app.
  function matches(list: string, screen: Screen): boolean {
    return list.split(",").some((query) =>
      query
        .trim()
        .split(" and ")
        .every((condition) => {
          const [, bound, side, px] =
            /^\((max|min)-(width|height):\s*(\d+)px\)$/.exec(condition) ?? [];
          if (bound) {
            const size = side === "width" ? screen.width : screen.height;
            return bound === "max" ? size <= Number(px) : size >= Number(px);
          }
          if (condition === "(pointer: coarse)") return screen.coarse;
          if (condition === "(not (pointer: coarse))") return !screen.coarse;
          if (condition === "(display-mode: standalone)") return true;
          throw new Error(`Unknown media condition ${condition}`);
        }),
    );
  }

  // Either side of each edge, and well past both.
  const widths = [320, phoneViewportMaxWidth - 1, phoneViewportMaxWidth, 1280];
  const heights = [390, shortPeekMaxHeight - 1, shortPeekMaxHeight, 844];
  const screens = widths.flatMap((width) =>
    heights.flatMap((height) =>
      [true, false].map((coarse): Screen => ({ width, height, coarse })),
    ),
  );
  const shown = (query: string) =>
    screens.filter((screen) => matches(query, screen));
  const phone = screens.filter(
    ({ width, height, coarse }) =>
      width < phoneViewportMaxWidth || (coarse && height < shortPeekMaxHeight),
  );
  const desktop = screens.filter((screen) => !phone.includes(screen));

  it("gives Lightbox the phone layout on a phone or a short touch screen", () => {
    expect(shown(peekPhoneQuery)).toEqual(phone);
  });

  it("switches every image Peek rule at that edge", () => {
    // The reader's own images, which open its Peek, follow the page's edge.
    const peekPart = /\.lb-(?!lead-host|inline|openable|hover-pill)/;
    const peek = widthQueries().filter(({ body }) =>
      rules(body).some(([selector]) => peekPart.test(selector)),
    );
    const layouts = peek.map(({ query }) => {
      const at = JSON.stringify(shown(query));
      if (at === JSON.stringify(phone)) return "phone";
      return at === JSON.stringify(desktop) ? "desktop" : query;
    });
    expect([...new Set(layouts)].sort()).toEqual(["desktop", "phone"]);
  });
});

// DESIGN.md, Buttons: a primary button has a hover step, a pressed step and the
// ring around its lime fill. Each selector that takes the primary fill joins
// the shared state rules, or a copied base rule leaves it without them (#173).
describe("styles.css primary buttons", () => {
  const rules = [
    ...styles
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/([^{}]+)\{([^{}]*)\}/g),
  ].map(([, selector, body]) => ({
    selectors: selector.split(",").map((part) => part.trim()),
    body,
  }));
  // Selectors of rules whose body uses `token`, less `state` and any :not().
  const using = (token: string, state = "") =>
    rules
      .filter((rule) => rule.body.includes(token))
      .flatMap((rule) => rule.selectors)
      .filter((selector) => selector.endsWith(state))
      .map((selector) =>
        selector
          .slice(0, selector.length - state.length)
          .replace(/:not\([^)]*\)/g, ""),
      );
  const filled = using("background: var(--primary-button-bg)");

  it("finds the primary fill", () => {
    expect(filled).toContain(".signin-retry");
  });

  it.each([
    [":hover", "var(--primary-button-hover)"],
    [":active", "var(--primary-button-active)"],
    [":focus-visible", "var(--primary-button-ring)"],
  ])("gives every primary fill its %s state", (state, token) => {
    const stated = new Set(using(token, state));
    expect(filled.filter((selector) => !stated.has(selector))).toEqual([]);
  });
});
