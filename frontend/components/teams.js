// Franchise identification colours and scoreboard abbreviations.
// Used only to tell teams apart in this research dashboard.
export const TEAMS = {
  'MI Emirates': { abbr: 'MIE', color: '#1F5FD1' },
  'Abu Dhabi Knight Riders': { abbr: 'ADKR', color: '#6C3FB0' },
  'Dubai Capitals': { abbr: 'DC', color: '#D93A3F' },
  'Desert Vipers': { abbr: 'DV', color: '#C21E68' },
  'Gulf Giants': { abbr: 'GG', color: '#E8771F' },
  'Sharjah Warriorz': { abbr: 'SW', color: '#1797B8' },
};

export function team(name) {
  if (TEAMS[name]) return { name, ...TEAMS[name] };
  if (!name || name === 'TBC') return { name: 'TBC', abbr: 'TBC', color: '#4A5590' };
  const abbr = name.split(/\s+/).map(w => w[0]).join('').slice(0, 4).toUpperCase();
  return { name, abbr, color: '#4A5590' };
}

export function TeamChip({ name, abbr: useAbbr }) {
  const t = team(name);
  return (
    <span className={`chip ${useAbbr ? 'abbr' : ''}`} title={t.name}>
      <i style={{ background: t.color }} />{useAbbr ? t.abbr : t.name}
    </span>
  );
}
