// Vue d'ensemble d'une file RT ponctuelle (aujourd'hui `RDM`, les suites du
// déménagement du 23/11/2026). Pur calcul sur les lignes TSV de RT, sans réseau :
// c'est le morceau testé (src/test/rtQueueOverview.test.ts).
//
// La file est petite et récente : on rapatrie TOUS ses tickets, quel que soit
// leur état, et tout se calcule ici. Pas d'année, pas de fenêtre.

const OPEN_STATUSES = new Set(['new', 'open', 'stalled']);
const UNASSIGNED = 'Nobody';

// "2026-11-23 08:51" (heure locale RT). "Not set" / vide → null.
function parseRTDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

// Jour local, sans passer par toISOString qui basculerait en UTC.
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

/** Ligne TSV RT → ticket normalisé. */
function normalizeTicket(row, now) {
  const created = parseRTDate(row.Created);
  const resolved = parseRTDate(row.Resolved);
  const status = (row.Status || '').toLowerCase();
  const isOpen = OPEN_STATUSES.has(status);
  return {
    id: row.id,
    subject: row.Subject || '(sans objet)',
    status,
    owner: row.Owner || UNASSIGNED,
    requestor: row.Requestors || '',
    priority: parseInt(row.Priority, 10) || 0,
    created: row.Created || null,
    resolved: status === 'resolved' && resolved ? row.Resolved : null,
    lastUpdated: row.LastUpdated || null,
    // Délai brut, heures calendaires : la file vit quelques semaines, pas de
    // calendrier ouvré à plaquer dessus.
    resolutionHours: status === 'resolved' && created && resolved
      ? Math.max(0, (resolved - created) / 3600000) : null,
    ageHours: isOpen && created ? Math.max(0, (now - created) / 3600000) : null,
    isOpen,
    _createdDay: created ? dayKey(created) : null,
    _resolvedDay: status === 'resolved' && resolved ? dayKey(resolved) : null,
  };
}

/**
 * @param {Array<Record<string,string>>} rows  sortie de parseRTTsv
 * @param {Date} now
 * @param {(t: {id: string, subject: string}) => {id: string, label: string, keywords: string[]}} [classify]
 *        type de problème d'un ticket (lib/rtCategorize) ; absent → pas de ventilation
 */
function buildQueueOverview(rows, now = new Date(), classify = null) {
  const tickets = rows.map(r => {
    const t = normalizeTicket(r, now);
    if (!classify) return t;
    const c = classify(t);
    return { ...t, category: c.id, categoryLabel: c.label, keywords: c.keywords };
  });
  const today = dayKey(now);

  const open = tickets.filter(t => t.isOpen);
  const resolved = tickets.filter(t => t.status === 'resolved');
  // Un rejet est du bruit (spam, doublon), pas du travail : compté à part et
  // exclu des délais — même règle que l'absorption des stats support.
  const rejected = tickets.filter(t => t.status === 'rejected');
  const resHours = resolved.map(t => t.resolutionHours).filter(h => h !== null);

  const totals = {
    total: tickets.length,
    open: open.length,
    unassigned: open.filter(t => t.owner === UNASSIGNED).length,
    stalled: open.filter(t => t.status === 'stalled').length,
    resolved: resolved.length,
    rejected: rejected.length,
    createdToday: tickets.filter(t => t._createdDay === today).length,
    resolvedToday: tickets.filter(t => t._resolvedDay === today).length,
    medianResolutionHours: round1(median(resHours)),
    oldestOpenHours: open.length ? round1(Math.max(...open.map(t => t.ageHours ?? 0))) : null,
  };

  // Flux par jour, du premier ticket à aujourd'hui sans trou : un jour sans
  // ticket est une information (la file se calme), pas une absence de donnée.
  const days = [];
  const createdDays = tickets.map(t => t._createdDay).filter(Boolean).sort();
  if (createdDays.length) {
    const byCreated = new Map();
    const byResolved = new Map();
    const byRejected = new Map();
    for (const t of tickets) {
      if (t._createdDay) byCreated.set(t._createdDay, (byCreated.get(t._createdDay) || 0) + 1);
      if (t._resolvedDay) byResolved.set(t._resolvedDay, (byResolved.get(t._resolvedDay) || 0) + 1);
      // Un rejet sort du stock le jour de sa dernière mise à jour.
      if (t.status === 'rejected') {
        const d = parseRTDate(t.lastUpdated) || parseRTDate(t.created);
        if (d) byRejected.set(dayKey(d), (byRejected.get(dayKey(d)) || 0) + 1);
      }
    }
    const [y, m, d] = createdDays[0].split('-').map(Number);
    let backlog = 0;
    // Garde-fou : une file « provisoire » qui durerait un an reste lisible.
    for (let cur = new Date(y, m - 1, d); dayKey(cur) <= today && days.length < 400; cur.setDate(cur.getDate() + 1)) {
      const k = dayKey(cur);
      const c = byCreated.get(k) || 0;
      const r = byResolved.get(k) || 0;
      backlog += c - r - (byRejected.get(k) || 0);
      days.push({ date: k, created: c, resolved: r, backlog: Math.max(0, backlog) });
    }
  }

  // Par technicien : le propriétaire RT. Un ticket résolu sans propriétaire
  // reste sous « Nobody » — on ne devine pas qui l'a traité.
  const techMap = new Map();
  for (const t of tickets) {
    if (t.status === 'rejected') continue;
    const e = techMap.get(t.owner) || { owner: t.owner, open: 0, resolved: 0, resolvedToday: 0, _hours: [] };
    if (t.isOpen) e.open += 1;
    if (t.status === 'resolved') {
      e.resolved += 1;
      if (t._resolvedDay === today) e.resolvedToday += 1;
      if (t.resolutionHours !== null) e._hours.push(t.resolutionHours);
    }
    techMap.set(t.owner, e);
  }
  const byTech = [...techMap.values()]
    .map(({ _hours, ...e }) => ({ ...e, total: e.open + e.resolved, medianResolutionHours: round1(median(_hours)) }))
    // Les non-assignés en dernier : ce n'est pas une personne.
    .sort((a, b) => (a.owner === UNASSIGNED) - (b.owner === UNASSIGNED) || b.total - a.total || a.owner.localeCompare(b.owner));

  // Par type de problème. Rejets exclus, comme partout : un spam classé
  // « Autre » gonflerait la part qu'on cherche justement à réduire.
  let byCategory = null;
  if (classify) {
    const catMap = new Map();
    for (const t of tickets) {
      if (t.status === 'rejected') continue;
      const e = catMap.get(t.category) || { id: t.category, label: t.categoryLabel, total: 0, open: 0, resolved: 0, createdToday: 0, _hours: [] };
      e.total += 1;
      if (t.isOpen) e.open += 1;
      if (t.status === 'resolved') { e.resolved += 1; if (t.resolutionHours !== null) e._hours.push(t.resolutionHours); }
      if (t._createdDay === today) e.createdToday += 1;
      catMap.set(t.category, e);
    }
    byCategory = [...catMap.values()]
      .map(({ _hours, ...e }) => ({ ...e, medianResolutionHours: round1(median(_hours)) }))
      .sort((a, b) => (a.id === 'autre') - (b.id === 'autre') || b.total - a.total || a.label.localeCompare(b.label));
  }

  // Ouverts d'abord (les plus anciens en tête : ce sont eux qui attendent),
  // puis le reste du plus récent au plus ancien.
  const list = tickets
    .map(({ _createdDay, _resolvedDay, ...t }) => ({ ...t, ageHours: round1(t.ageHours), resolutionHours: round1(t.resolutionHours) }))
    .sort((a, b) =>
      (b.isOpen - a.isOpen)
      || (a.isOpen ? (b.ageHours ?? 0) - (a.ageHours ?? 0) : String(b.created).localeCompare(String(a.created))));

  return { totals, days, byTech, byCategory, tickets: list };
}

module.exports = { buildQueueOverview, parseRTDate, UNASSIGNED };
