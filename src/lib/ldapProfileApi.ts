// Profils LDAP (comptes modèles) — voir /api/ldap/* dans server/index.js et
// server/lib/ldapProfile.js pour le calcul.

export interface LdapModel {
  uid: string;
  label: string;
  description: string | null;
  /** false : pas de règle e-mail pour ce modèle, alias et renvoi ne seront pas touchés. */
  hasEmailRule: boolean;
  counts: { unix: number; mailgroups: number; roles: number };
}

export interface LdapModelsResponse {
  models: LdapModel[];
  postes: { id: string; label: string }[];
  filter: string;
  canWrite: boolean;
}

export interface LdapPlanAttribute {
  attr: string;
  label: string;
  op: 'add' | 'replace';
  before: string[];
  add: string[];
  /** Valeurs retirées : seulement les alias de l'ancien pseudo, quand on le change. */
  remove: string[];
}

export interface LdapPlanGroup {
  label: string;
  memberAttr: string;
  keep: string[];
  add: { dn: string; cn: string }[];
}

export interface LdapPlan {
  model: string;
  /** vendeur | responsable — deviné d'après la fonction RH si non choisi. */
  poste: string;
  pseudo: string | null;
  attributes: LdapPlanAttribute[];
  groups: Record<'unix' | 'mailgroups' | 'roles', LdapPlanGroup>;
  count: number;
  errors: string[];
  warnings: string[];
  /** Autres comptes au même pseudo — information, jamais bloquant. */
  homonyms: { uid: string; name: string; etablissement: string | null; active: boolean }[];
}

export interface LdapAccountSummary {
  uid: string;
  dn: string;
  name: string;
  accountStatus: string | null;
  /** nickName actuel de la fiche : vide dans le champ = on le garde. */
  pseudo: string | null;
  service: string | null;
  title: string | null;
}

export interface LdapApplyResult {
  what: string;
  ok: boolean;
  detail?: string;
  error?: string;
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok && res.status !== 207) throw new Error(body?.error ?? fallback);
  return body as T;
}

export async function fetchLdapModels(): Promise<LdapModelsResponse> {
  return json(await fetch('/api/ldap/models'), 'Impossible de lire les comptes modèles');
}

export async function fetchLdapPlan(uid: string, model: string, pseudo: string, poste: string) {
  const q = new URLSearchParams({ uid, model, pseudo, poste });
  return json<{ account: LdapAccountSummary; plan: LdapPlan }>(
    await fetch(`/api/ldap/plan?${q}`), "Impossible de calculer l'aperçu",
  );
}

export async function applyLdapProfile(uid: string, model: string, pseudo: string, poste: string) {
  const res = await fetch('/api/ldap/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid, model, pseudo, poste }),
  });
  return json<{ account: LdapAccountSummary; plan: LdapPlan; results: LdapApplyResult[] }>(
    res, "Échec de l'application du profil",
  );
}
