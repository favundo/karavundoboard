/**
 * Normalisation des libellés rendus par ESET et OCS, et rapprochement avec les
 * lignes d'inventaire.
 *
 * Séparé de index.js parce que c'est la seule partie de la synchronisation qui
 * se teste sans réseau — et la plus facile à casser : trois outils nomment le
 * même Windows 11 de trois façons.
 */

/**
 * Libellé d'OS normalisé.
 *
 * ESET rend « Microsoft Windows 11 Pro », OCS « Microsoft Windows 11
 * Professionnel » ou « Windows 10 Entreprise » : trois orthographes pour deux
 * versions. Stocker le brut ferait exploser le camembert Versions Windows en
 * dizaines de parts d'un poste chacune, là où la question posée est « combien
 * de machines restent en 10 ».
 *
 * Un OS non reconnu est conservé tel quel plutôt qu'écarté : mieux vaut une
 * part exotique visible qu'une machine silencieusement rangée en « Inconnu ».
 */
function normalizeOs(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const server = /windows\s+server\s+(\d{4})(\s*r2)?/i.exec(s);
  if (server) return `Windows Server ${server[1]}${server[2] ? ' R2' : ''}`;
  const win = /windows\s+(11|10|8\.1|8|7|xp|vista)\b/i.exec(s);
  if (win) {
    const label = `Windows ${win[1].toUpperCase() === 'XP' ? 'XP' : win[1]}`;
    return isEditionN(s) ? `${label} N` : label;
  }
  if (/mac\s*os|macos|darwin/i.test(s)) return 'macOS';
  // Zorin et Rocky sont arrivés par le relevé du 16/09/2026 : un poste chacun,
  // que le libellé brut aurait affichés en parts séparées du camembert.
  if (/ubuntu|debian|centos|red\s*hat|fedora|rocky|alma|zorin|suse|mint|arch|linux/i.test(s)) return 'Linux';
  return s;
}

/**
 * Édition N (européenne, sans lecteur multimédia) : « Professionnel N »,
 * « Pro N », « Pro N for Workstations ». C'est la seule distinction d'édition
 * gardée par normalizeOs — elle se voit à l'usage (codecs, webcam dans Teams),
 * là où Pro / Entreprise / Famille ne changent rien au support.
 *
 * Un N majuscule isolé, sensible à la casse : aucun autre mot des libellés
 * ESET / OCS ne s'écrit ainsi (relevé OCS du 26/11/2026, 1248 postes).
 */
function isEditionN(raw) {
  return /(^|\s)N(\s|$)/.test(String(raw || ''));
}

/**
 * Version d'OS d'un device ESET, liste ou détail.
 *
 * ESET ne rend QUE l'OS : activeProducts et deployedComponents sont vides sur
 * tout le parc, et son API REST n'expose aucune autre ressource (404 sur une
 * douzaine de candidates, sondé le 16/09/2026). La colonne « Application de
 * sécurité » de l'export de console vient de son moteur de rapports, qui n'a
 * pas d'équivalent REST — c'est pourquoi `eset_app` reste à la saisie manuelle.
 */
function esetDeviceOs(device) {
  return normalizeOs(
    device?.operatingSystem?.displayName ?? device?.operatingSystem?.name ?? device?.osName
  );
}

/**
 * Clés de rapprochement d'une ligne d'inventaire vers un nom de machine.
 *
 * Le DNS est la clé normale. Pour les lignes qui n'en ont pas, on reconstruit
 * les deux formes que suit le parc — port<asset> pour les portables,
 * uc<asset> pour les fixes : c'est la convention de nommage, et elle rattrape
 * les quelques dizaines de lignes où le DNS n'a jamais été saisi.
 */
function inventoryMatchKeys(row) {
  const keys = [];
  const dns = String(row.dns || '').trim().toLowerCase();
  if (dns) keys.push(dns.split('.')[0]);
  const asset = String(row.asset || '').trim().toLowerCase();
  if (asset && /^\d+$/.test(asset)) keys.push(`port${asset}`, `uc${asset}`);
  // Un poste dont le DNS EST déjà port<asset> produirait deux fois la même clé,
  // et donc deux recherches OCS identiques pour le même repli.
  return [...new Set(keys)];
}

/**
 * Version d'OS d'une fiche OCS (section `hardware`).
 *
 * « Microsoft Windows Vista » en 6.2.x n'est pas un OS : c'est la version que
 * Windows rend à un programme qui ne sait pas lire la vraie (pas de manifeste
 * de compatibilité). Relevé le 12/11/2026 sur des postes Windows 11, parfois
 * comme seule fiche. On rend null, pour que la valeur en base soit gardée
 * plutôt que remplacée par un faux Vista.
 */
function ocsHardwareOs(hw) {
  if (!hw) return null;
  if (/vista/i.test(hw.OSNAME ?? '') && /^6\.2\./.test(String(hw.OSVERSION ?? ''))) return null;
  return normalizeOs(hw.OSNAME);
}

/**
 * Parmi des fiches OCS, celle qui porte exactement ce nom et a été inventoriée
 * le plus récemment.
 *
 * La recherche OCS est un LIKE (« port137 » rend aussi « port1370 »), et une
 * machine réinstallée garde son ancienne fiche au même nom, avec l'OS d'avant
 * (vu le 12/11/2026 : PORT13974, un « Vista » de septembre à côté de la vraie
 * fiche Windows 11). Prendre la première venue écrivait l'ancien OS.
 */
function latestOcsEntry(entries, shortName) {
  const target = String(shortName ?? '').toLowerCase();
  let best = null;
  for (const e of entries ?? []) {
    const hw = e?.hardware;
    if (String(hw?.NAME ?? '').toLowerCase() !== target) continue;
    if (!best || String(hw.LASTCOME ?? '') > String(best.hardware.LASTCOME ?? '')) best = e;
  }
  return best;
}

module.exports = {
  normalizeOs,
  isEditionN,
  esetDeviceOs,
  ocsHardwareOs,
  latestOcsEntry,
  inventoryMatchKeys,
};
