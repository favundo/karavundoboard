// Classement des tickets d'une file ponctuelle (RDM) par type de problème,
// d'après le sujet et le corps du ticket. Mots-clés seulement : pas de modèle,
// rien d'opaque — chaque catégorie rendue est accompagnée des mots qui l'ont
// désignée, pour qu'un mauvais classement se voie au lieu de se deviner.
// Testé dans src/test/rtCategorize.test.ts.

// Ordre = priorité en cas d'égalité de score. Les motifs s'appliquent sur un
// texte sans accents, en minuscules, avec des frontières de mot : « ip » ne
// doit pas répondre dans « équipe ».
const CATEGORIES = [
  { id: 'wifi', label: 'Wi-Fi',
    words: ['wifi', 'wi fi', 'wlan', 'karacorp', 'ssid', 'borne', 'bornes', 'hotspot', 'sans fil'] },
  { id: 'reseau', label: 'Réseau / Internet',
    words: ['reseau', 'internet', 'rj45', 'ethernet', 'cable reseau', 'prise reseau', 'prise murale', 'switch',
      'vpn', 'ip', 'dhcp', 'dns', 'proxy', 'pas de connexion', 'deconnecte', 'deconnexion', 'lenteur', 'lent',
      'lecteur reseau', 'partage', 'intranet'] },
  { id: 'telephonie', label: 'Téléphonie',
    words: ['telephone', 'telephones', 'telephonie', 'poste fixe', 'poste telephonique', 'softphone', 'axialys',
      'appel', 'appels', 'combine', 'tonalite', 'messagerie vocale', 'ligne telephonique'] },
  { id: 'impression', label: 'Impression / scan',
    words: ['imprimante', 'imprimantes', 'impression', 'imprimer', 'copieur', 'photocopieur', 'scan', 'scanner',
      'scanne', 'toner', 'badge impression', 'follow me', 'papercut'] },
  { id: 'ecran', label: 'Écran / dock',
    words: ['ecran', 'ecrans', 'moniteur', 'dock', 'docking', 'station d accueil', 'hdmi', 'displayport',
      'display port', 'vga', 'double ecran', 'second ecran', 'affichage'] },
  { id: 'materiel', label: 'Poste & périphériques',
    words: ['pc', 'ordinateur', 'portable', 'laptop', 'clavier', 'souris', 'casque', 'webcam', 'camera',
      'chargeur', 'alimentation', 'usb', 'ne demarre pas', 'allume pas', 'materiel', 'cable', 'cables',
      'multiprise', 'micro'] },
  { id: 'salle', label: 'Salle de réunion / visio',
    words: ['salle', 'salles', 'reunion', 'visio', 'visioconference', 'teams room', 'projecteur', 'videoprojecteur',
      'tv', 'television', 'barco', 'clickshare'] },
  { id: 'acces', label: 'Accès / comptes',
    words: ['mot de passe', 'mdp', 'session', 'login', 'identifiant', 'identifiants', 'droits', 'acces refuse',
      'verrouille', 'outlook', 'logiciel'] },
];

const OTHER = { id: 'autre', label: 'Autre / non classé' };

// Le sujet est écrit pour décrire le problème ; le corps traîne signatures et
// formules. Un mot du sujet vaut donc trois mots du corps.
const SUBJECT_WEIGHT = 3;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Minuscules, sans accents, ponctuation → espaces : « Wi-Fi » = « wi fi ». */
function normalize(s) {
  return ` ${String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
}

// Un motif par mot-clé, compilé une fois. Les frontières sont les espaces que
// normalize() garantit autour de chaque mot ; en assertions, pour que deux
// occurrences voisines ne se disputent pas l'espace qui les sépare.
const MATCHERS = CATEGORIES.map(c => ({
  ...c,
  res: c.words.map(w => ({ word: w, re: new RegExp(`(?<= )${escapeRe(normalize(w).trim())}(?= )`, 'g') })),
}));

const countHits = (text, re) => (text.match(re) || []).length;

/**
 * Corps utile d'un mail entrant : sans citations, sans lignes de signature
 * (« Tél : 01… » ferait passer n'importe quoi en téléphonie), sans [IMAGE].
 */
function cleanBody(body) {
  return String(body || '')
    .split('\n')
    .map(l => l.trim())
    // Une ligne « -- » ouvre la signature : tout ce qui suit est ignoré.
    .reduce((acc, l) => { if (acc.done || /^--\s*$/.test(l)) return { ...acc, done: true }; acc.lines.push(l); return acc; },
      { lines: [], done: false }).lines
    .filter(l => l
      && !l.startsWith('>')
      && !/^\[image\]$/i.test(l)
      && !/^(t[ée]l|tel\.|mobile|portable|fax|standard|ligne directe|www\.|https?:)/i.test(l)
      && !/^(de|from|envoy[ée]|sent|à|to|cc|objet|subject)\s*:/i.test(l)
      // « Le lun. 23 nov. à 10:04, X a écrit : » — le reste est une citation.
      && !/a [ée]crit\s*:?$/i.test(l))
    .join('\n');
}

/**
 * @returns {{ id: string, label: string, keywords: string[] }}
 */
function categorize(subject, body) {
  const s = normalize(subject);
  const b = normalize(cleanBody(body));
  let best = null;
  for (const c of MATCHERS) {
    let score = 0;
    const keywords = [];
    for (const { word, re } of c.res) {
      const n = countHits(s, re) * SUBJECT_WEIGHT + countHits(b, re);
      if (n) { score += n; keywords.push(word); }
    }
    // Strictement supérieur : à égalité, la catégorie listée la première garde
    // la main (le Wi-Fi avant le réseau, qui l'englobe).
    if (score > 0 && (!best || score > best.score)) best = { id: c.id, label: c.label, keywords, score };
  }
  return best ? { id: best.id, label: best.label, keywords: best.keywords } : { ...OTHER, keywords: [] };
}

/**
 * Contenu de la transaction « Create » d'un historique RT (format=l) : le texte
 * saisi ou envoyé par le demandeur. Les courriels sortants de RT (accusé de
 * réception) sont ignorés — ils recopient le sujet et du texte type.
 */
function extractCreateContent(historyText) {
  const blocks = String(historyText || '').split(/\n--\n/);
  const create = blocks.find(b => /^Type:\s*Create\s*$/m.test(b));
  if (!create) return '';
  const m = /^Content:(.*?)^Creator:/ms.exec(create);
  if (!m) return '';
  // Les lignes de continuation sont indentées de l'alignement du champ.
  return m[1].split('\n').map(l => l.replace(/^\s{0,9}/, '')).join('\n').trim();
}

const CATEGORY_ORDER = [...CATEGORIES.map(c => c.id), OTHER.id];
const CATEGORY_LABELS = Object.fromEntries([...CATEGORIES, OTHER].map(c => [c.id, c.label]));

module.exports = { categorize, cleanBody, extractCreateContent, normalize, CATEGORY_ORDER, CATEGORY_LABELS };
