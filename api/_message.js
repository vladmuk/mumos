// The text of a reminder notification.
const SIDE = { L: 'left side', R: 'right side', B: 'both sides' };

function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60000)), h = Math.floor(m / 60);
  return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`;
}
const list = a => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0]);

export function message(rows, now = Date.now()) {
  const names = rows.map(r => r.name);
  const allOver = rows.every(r => r.kind === 'over');
  const title = allOver
    ? `${list(names)} ${names.length > 1 ? 'are' : 'is'} overdue`
    : `Time to feed ${list(names)}`;
  const lines = rows.map(r => {
    const what = r.last_kind === 'bottle'
      ? (r.last_milk === 'formula' ? 'bottle, formula' : 'bottle, breast milk')
      : (SIDE[r.last_side] || 'breast');
    const next = r.last_kind === 'breast' && (r.last_side === 'L' || r.last_side === 'R')
      ? ` · ${r.last_side === 'L' ? 'right' : 'left'} side next` : '';
    const text = `last fed ${ago(now - Number(r.last_start))} ago (${what})${next}`;
    return rows.length > 1 ? `${r.name}: ${text}` : text[0].toUpperCase() + text.slice(1);
  });
  return { title, body: lines.join('\n'), tag: 'feed-due', url: '/', babies: rows.map(r => r.baby), key: rows[0].family_key };
}
