// Demandes de logiciels d'une arrivée — voir /api/arrivees/:id/logiciels dans
// server/index.js et server/lib/logicielsRequests.js.

/** Le bouton de la carte d'arrivée d'où part la demande. */
export type LogicielGroup = 'logiciels' | 'telephone';

export interface LogicielItem {
  id: string;
  label: string;
  /** Proposé mais pas encore actif (action à préciser). */
  pending: boolean;
  queue: string | null;
  /** Champs requis absents, ex. ['pseudo'] tant que le LDAP n'est pas complété. */
  missing: string[];
  /** Champs facultatifs absents : la demande part sans eux. */
  missingOptional: string[];
  /** Champs à choisir par le technicien dans une liste fermée. */
  choices: Record<string, string[]>;
  /** Demande déjà faite : ticket lié à l'arrivée. */
  existing: { id: string; status: string; created: string } | null;
  /** Demande faite par mail et non par ticket RT. */
  mail: {
    to: string;
    toName: string;
    subject: string;
    text: string;
    /** Ce que le mail affirme et qu'il faut vérifier avant l'envoi. */
    precondition: string | null;
    sentAt: string | null;
    /** Migration pas encore appliquée : envoi bloqué. */
    unavailable: boolean;
  } | null;
}

export interface LogicielsState {
  person: { uid: string | null; nom: string | null; prenom: string | null; service: string | null; pseudo: string | null };
  /** Technicien qui suit l'arrivée : demandeur des tickets. null = pas encore choisi. */
  technician: { uid: string; label: string; email: string } | null;
  items: LogicielItem[];
}

export interface LogicielResult {
  id: string;
  ok: boolean;
  ticket?: string;
  detail?: string;
  warning?: string;
  error?: string;
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok && res.status !== 207) throw new Error(body?.error ?? fallback);
  return body as T;
}

export async function fetchLogiciels(arriveeId: string, group: LogicielGroup): Promise<LogicielsState> {
  return json(await fetch(`/api/arrivees/${encodeURIComponent(arriveeId)}/logiciels?group=${group}`), 'Impossible de lire les demandes');
}

export async function requestLogiciels(
  arriveeId: string, items: string[], choices: Record<string, Record<string, string>>,
) {
  const res = await fetch(`/api/arrivees/${encodeURIComponent(arriveeId)}/logiciels`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, choices }),
  });
  return json<{ results: LogicielResult[] }>(res, 'Échec de la création des demandes');
}
