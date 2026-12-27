// Pure helpers for drawing lineups and stat bars. No DOM, no network.

// Where each starter goes on an upright pitch, in percent of its width (x) and height (y).
// end 'top': the side defends the top goal and faces the viewer, so its own left is the viewer's right.
// end 'bottom': the side defends the bottom goal and attacks upwards, so its own left is the viewer's left.
// side.rows is goalkeeper first, then defence to attack, each row from the side's own left to its own right.
export function pitchDots(side, end) {
  const rows = side?.rows ?? [];
  const last = Math.max(rows.length - 1, 1);
  const dots = [];
  rows.forEach((row, r) => {
    const fromGoal = 5.5 + (rows.length === 1 ? 0 : r / last) * 39.5; // goalkeeper 5.5%, attack 45%
    row.forEach((player, i) => {
      const across = ((i + 0.5) / row.length) * 100;
      dots.push({
        player,
        x: end === 'top' ? 100 - across : across,
        y: end === 'top' ? fromGoal : 100 - fromGoal,
        width: Math.min(100 / row.length, 30), // room for the name under the dot
      });
    });
  });
  return dots;
}

// Black or white, whichever reads better on a kit colour like '#87cced'. Pure black: a softer dark
// ink drops mid reds and greens below 4.5:1.
export function inkOn(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return '#ffffff';
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.179 ? '#000000' : '#ffffff';
}

// Bar lengths for one stat row, each 0 to 100 (percent of that team's half of the track).
// Counts are shown as shares of the two teams' total. Possession is already a share.
// Other percentages (pass accuracy) are independent, so each fills by its own value.
export function statBars(stat) {
  const clamp = (n) => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);
  if (stat.percent) return { home: clamp(stat.home), away: clamp(stat.away) };
  const total = stat.home + stat.away;
  if (!(total > 0)) return { home: 0, away: 0 };
  return { home: clamp((stat.home / total) * 100), away: clamp((stat.away / total) * 100) };
}

// What happened to a player, as short words for lists and screen readers.
export function playerNotes(p) {
  const notes = [];
  if (p.on !== null) notes.push(p.on ? `on ${p.on}` : 'came on');
  if (p.off !== null) notes.push(p.off ? `off ${p.off}` : 'went off');
  if (p.goals) notes.push(p.goals === 1 ? 'goal' : `${p.goals} goals`);
  if (p.ownGoals) notes.push(p.ownGoals === 1 ? 'own goal' : `${p.ownGoals} own goals`);
  if (p.assists) notes.push(p.assists === 1 ? 'assist' : `${p.assists} assists`);
  if (p.yellow && p.red) notes.push('second yellow, sent off');
  else if (p.red) notes.push('sent off');
  else if (p.yellow) notes.push('yellow card');
  return notes;
}
