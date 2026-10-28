/**
 * Canonical typography scale for the public site (DefaultLayout): the
 * homepage, about/features/pricing/book/contact/demo pages, and the
 * login/password/invitation screens.
 *
 * Before this existed, every page picked its own ad-hoc heading size/weight
 * (h2 ranged from text-2xl to text-6xl for the same "section heading" role
 * across pages) and only the homepage used the Fraunces display serif —
 * every other page rendered plain bold sans, so the brand felt inconsistent
 * from page to page. These constants are the single source of truth; don't
 * hand-roll a heading's classes, import one of these instead.
 *
 * Usage: `className={\`${SECTION_HEADING} ${TEXT}\`}`
 */

// ── Headings — font-serif (Fraunces) for the big display sizes, plain
// semibold sans for card-level headings (matches the homepage's existing,
// correct pattern of reserving the display serif for H1/H2 only). ─────────
export const EYEBROW =
  "text-[10px] sm:text-xs font-bold uppercase tracking-widest";
export const HERO_HEADING =
  "font-serif font-semibold text-4xl sm:text-5xl lg:text-6xl tracking-tight leading-[1.08]";
export const SECTION_HEADING =
  "font-serif font-semibold text-3xl sm:text-4xl lg:text-5xl tracking-tight leading-[1.1]";
export const CARD_HEADING = "font-semibold text-base tracking-tight";
export const SUBHEADING = "font-semibold text-base tracking-tight";
// A small serif sub-heading for numbered/step-style content (e.g. "How It
// Works" steps) — a deliberately different, smaller role than
// SECTION_HEADING, not a one-off.
export const SMALL_SERIF_HEADING = "font-serif font-semibold text-lg tracking-tight";
// The closing call-to-action at the bottom of a page is allowed to run
// larger than a mid-page SECTION_HEADING — it's the page's one deliberate
// "finale" moment, not an accidental size drift.
export const CTA_HEADING =
  "font-serif font-semibold text-3xl sm:text-4xl lg:text-6xl tracking-tight leading-[1.05]";

// ── Body copy ──────────────────────────────────────────────────────────────
export const BODY_LARGE = "text-base lg:text-lg leading-relaxed";
export const BODY = "text-sm sm:text-base leading-relaxed";
export const BODY_SMALL = "text-xs sm:text-sm leading-relaxed";

// ── Theme-aware color tokens (NOT hardcoded Tailwind colors like slate/teal
// — those don't respond to the clinic's theme switcher, see ThemeContext). ─
export const TEXT = "text-[rgb(var(--color-text))]";
export const TEXT_MUTED = "text-[rgb(var(--color-text-muted))]";
export const PRIMARY = "text-[rgb(var(--color-primary))]";
