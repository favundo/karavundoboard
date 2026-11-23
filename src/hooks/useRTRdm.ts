import { useQuery } from '@tanstack/react-query';

export interface RdmTicket {
  id: string;
  subject: string;
  status: string;
  owner: string;
  requestor: string;
  priority: number;
  created: string | null;
  resolved: string | null;
  lastUpdated: string | null;
  resolutionHours: number | null;
  ageHours: number | null;
  isOpen: boolean;
  /** Type de problème déduit du sujet et du corps (server/lib/rtCategorize). */
  category: string;
  categoryLabel: string;
  /** Mots qui ont désigné la catégorie — pour juger le classement. */
  keywords: string[];
}

export interface RdmCategory {
  id: string;
  label: string;
  total: number;
  open: number;
  resolved: number;
  createdToday: number;
  medianResolutionHours: number | null;
}

export interface RdmOverview {
  queue: string;
  generatedAt: string;
  cached: boolean;
  totals: {
    total: number;
    open: number;
    unassigned: number;
    stalled: number;
    resolved: number;
    rejected: number;
    createdToday: number;
    resolvedToday: number;
    medianResolutionHours: number | null;
    oldestOpenHours: number | null;
  };
  days: { date: string; created: number; resolved: number; backlog: number }[];
  byTech: {
    owner: string;
    open: number;
    resolved: number;
    resolvedToday: number;
    total: number;
    medianResolutionHours: number | null;
  }[];
  byCategory: RdmCategory[];
  tickets: RdmTicket[];
}

/**
 * File RT provisoire du déménagement. Rafraîchie chaque minute : la page sert
 * à suivre la journée en cours, pas à relire un historique.
 */
export function useRTRdm() {
  return useQuery<RdmOverview>({
    queryKey: ['rt-rdm'],
    queryFn: async () => {
      const res = await fetch('/api/rt/rdm');
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
      return res.json();
    },
    refetchInterval: 60 * 1000,
    staleTime: 30 * 1000,
    retry: 1,
  });
}
