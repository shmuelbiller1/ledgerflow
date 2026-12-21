/**
 * Colour literals in a live JSX element statement. Includes foreground black/white with optional
 * opacity (the old shade-only pattern missed `text-black`, `text-white/20`, `fill-black`), plus
 * hex, rgb/hsl functions and the numbered Tailwind palette shades.
 */
const HARDCODED_COLOR = /(?:#[\da-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\([^)]*\)|\b(?:text|fill|stroke)-(?:black|white)(?:\/\d+)?\b|\b(?:text|bg|border)-(?:red|blue|green|yellow|black|white|gray|slate|neutral|amber|orange|purple|pink|indigo|emerald|rose|zinc|cyan|teal|violet|fuchsia|lime|sky)-\d{2,3}\b)/g;

export function hardcodedColorCandidates(liveStatement) {
  return [...new Set(liveStatement.match(HARDCODED_COLOR) ?? [])];
}
