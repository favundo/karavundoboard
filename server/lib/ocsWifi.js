/**
 * Portables et cartes wifi d'après OCS — partie testable sans réseau
 * (src/test/ocsWifi.test.ts). Utilisé par scripts/export-ocs-wifi.js.
 *
 * PORTABLE : d'abord le type de châssis que l'agent lit dans le SMBIOS
 * (bios.TYPE : « Notebook », « Laptop », « Portable »…), puis, s'il est vide
 * ou générique, le modèle (« Latitude 5440 »). Un tout-en-un ou une tour n'en
 * fait pas partie.
 *
 * CARTE WIFI : section `networks`. Selon l'agent, le sans-fil se lit dans
 * TYPE (« Wifi »), TYPEMIB (« ieee80211 ») ou seulement dans la description
 * (« Intel(R) Wi-Fi 6E AX211 160MHz »). Les adaptateurs virtuels que Windows
 * crée par-dessus la vraie carte (« Wi-Fi Direct Virtual Adapter ») sont
 * écartés : ce ne sont pas des cartes.
 */

const LAPTOP_CHASSIS = /notebook|laptop|portable|convertible|detachable|tablet|hand ?held/i;
const LAPTOP_MODEL = /latitude|thinkpad|elitebook|probook|zbook|surface|macbook|\bxps 1\d|vostro 1[45]|inspiron 1[45]/i;

const WIFI = /wi-?fi|wireless|wlan|802\.11|ieee80211|centrino|killer/i;
const NOT_A_CARD = /virtual|wi-?fi direct|hosted network|miniport|bluetooth|vpn|tap-/i;

const clean = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};
const first = (section) => (Array.isArray(section) ? section[0] : section) ?? {};

/** @returns {{ laptop: boolean, chassis: string|null, manufacturer: string|null, model: string|null }} */
function classifyMachine(entry) {
  const bios = first(entry?.bios);
  const chassis = clean(bios.TYPE);
  const manufacturer = clean(bios.SMANUFACTURER);
  const model = clean(bios.SMODEL);
  const laptop = (chassis && LAPTOP_CHASSIS.test(chassis)) || (model && LAPTOP_MODEL.test(model)) || false;
  return { laptop: !!laptop, chassis, manufacturer, model };
}

/** @returns {Array<{ description: string, mac: string|null, status: string|null }>} */
function wifiCards(networks) {
  const cards = [];
  const seen = new Set();
  for (const n of Array.isArray(networks) ? networks : []) {
    const description = clean(n?.DESCRIPTION);
    const signature = [n?.TYPE, n?.TYPEMIB, description].filter(Boolean).join(' ');
    if (!WIFI.test(signature)) continue;
    if (description && NOT_A_CARD.test(description)) continue;
    const mac = clean(n?.MACADDR)?.toUpperCase() ?? null;
    // Une carte remonte une fois par interface/adresse IP : on la compte une fois.
    const key = `${description ?? ''}|${mac ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ description: description ?? '(sans description)', mac, status: clean(n?.STATUS) });
  }
  return cards;
}

module.exports = { classifyMachine, wifiCards };
