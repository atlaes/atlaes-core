/**
 * Prepares the complete guide's checked-in HTML for the page, on the
 * server. The text is never changed; this adds the template's classes, the
 * old anchors, the table scrollers and the claim-start marks, fills the
 * timing paragraph and cuts the text at the calculator's slot.
 */

export interface PreparedGuide {
  /** Everything above the calculator. */
  before: string;
  /** Everything below it. */
  after: string;
  /** The H2s, for "On this page". */
  toc: { id: string; label: string }[];
}

export interface GuideOptions {
  timingHtml: string;
  /** Old anchor → heading id. */
  aliases: Record<string, string>;
}

const SLOT =
  /<div data-gpr-widget="refund-calculator" data-placement="cornerstone"><\/div>/g;
const TIMING = /(<p data-gpr-stat="timing">)[\s\S]*?(<\/p>)/g;
/** "In this guide" is navigation itself, so "On this page" leaves it out. */
const SHORTCUTS_ID = 'mvk0a34483';

/** The template's classes (ArticleBlocks.tsx) per plain tag. */
const CLASSES: Record<string, string> = {
  p: 'mk-p',
  h2: 'mk-h2 mk-art-h2',
  h3: 'mk-h3',
  ul: 'mk-ul',
  ol: 'mk-ol',
  a: 'mk-link',
  table: 'mk-table',
};

function once(html: string, re: RegExp, what: string): void {
  const n = (html.match(re) || []).length;
  if (n !== 1) throw new Error(`Guide: expected one ${what}, found ${n}`);
}

/** Text of an HTML snippet, for labels React escapes itself. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** The old anchors sit inside the heading that covers the topic now. */
function addAliases(html: string, aliases: Record<string, string>): string {
  return Object.keys(aliases).reduce((out, old) => {
    const open = new RegExp(`<h[23] id="${aliases[old]}">`);
    if (!open.test(out)) {
      throw new Error(`Guide: no heading ${aliases[old]} for #${old}`);
    }
    return out.replace(
      open,
      (tag) => `${tag}<span id="${old}" class="mk-guide-alias"></span>`
    );
  }, html);
}

/** Tables scroll inside a region the keyboard reaches, named by their H3. */
function wrapTables(html: string): string {
  return html.replace(
    /(<h3 id="([^"]+)">(?:(?!<h[23])[\s\S])*?)(<table>[\s\S]*?<\/table>)/g,
    (_m, head: string, id: string, table: string) =>
      `${head}<div class="mk-table-wrap" role="region" tabindex="0" aria-labelledby="${id}">${table}</div>`
  );
}

function addClasses(html: string): string {
  return html.replace(
    /<(p|h2|h3|ul|ol|a|table)(?=[ >])/g,
    (_m, tag: string) => `<${tag} class="${CLASSES[tag]}"`
  );
}

/**
 * Links into the claim flow carry the marks the lead sources read. The
 * placement names the H2 section, so the links differ from each other and
 * from the calculator (`cornerstone`).
 */
function markClaimStarts(html: string): string {
  let section = '';
  return html.replace(
    /<h2[^>]* id="([^"]+)"|href="\/get-your-refund"/g,
    (found, id?: string) => {
      if (id) {
        section = id;
        return found;
      }
      return `${found} data-claim-start="button" data-placement="cornerstone-${section}"`;
    }
  );
}

export function prepareGuide(
  source: string,
  { timingHtml, aliases }: GuideOptions
): PreparedGuide {
  once(source, SLOT, 'calculator slot');
  once(source, TIMING, 'timing paragraph');

  const toc: PreparedGuide['toc'] = [];
  source.replace(
    /<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g,
    (m, id: string, label: string) => {
      if (id !== SHORTCUTS_ID) toc.push({ id, label: plainText(label) });
      return m;
    }
  );

  let html = source.replace(
    TIMING,
    (_m, open: string, close: string) => open + timingHtml + close
  );
  html = wrapTables(html);
  html = addAliases(html, aliases);
  html = addClasses(html);
  html = markClaimStarts(html);
  const [before, after] = html.split(SLOT);
  return { before, after, toc };
}
