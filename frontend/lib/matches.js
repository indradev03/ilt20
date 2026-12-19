// Match names. League games are numbered ("Match 29", "M29"); play-off
// games use the feed's stage name instead ("Final", "Eliminator",
// "Qualifier 1"). The feed sends the name as `match_number`, which is
// "29th Match" for league games.
const LEAGUE = /^\s*\d+\s*(st|nd|rd|th)?\s+match\s*$/i;

export function stageName(m) {
  const s = (m?.match_number || '').trim();
  return s && !LEAGUE.test(s) ? s : null;
}

// "Final" or "Match 29" (lower: "match 29", for use mid-sentence)
export function matchName(m, lower = false) {
  const s = stageName(m);
  if (s) return s;
  const no = m?.match_no ?? m?.no;
  return `${lower ? 'match' : 'Match'} ${no ?? ''}`.trim();
}

// "Final" or "M29" (chart axes, compact tags)
export function matchShort(m) {
  return stageName(m) || `M${m?.match_no ?? m?.no ?? ''}`;
}
