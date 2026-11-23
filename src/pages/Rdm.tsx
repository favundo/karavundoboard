import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, CheckCircle2, Clock, ExternalLink, Inbox, Loader2, PackageOpen,
  Hourglass, RefreshCw, Search, Truck,
} from 'lucide-react';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useRTRdm, type RdmCategory, type RdmOverview, type RdmTicket } from '@/hooks/useRTRdm';
import { useTheme } from '@/contexts/ThemeContext';
import { VIZ, type VizPalette } from '@/lib/vizColors';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { LogoutButton } from '@/components/LogoutButton';
import { StatTile } from '@/components/support/stats/StatTile';
import { formatHours, ownerColor, ownerLabel } from '@/components/support/stats/format';

const RT_BASE = 'http://rt.in.karavel.com';

const STATUS: Record<string, { label: string; cls: string }> = {
  new:      { label: 'Nouveau',  cls: 'bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-300' },
  open:     { label: 'En cours', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300' },
  stalled:  { label: 'En attente', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300' },
  resolved: { label: 'Résolu',   cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300' },
  rejected: { label: 'Rejeté',   cls: 'bg-muted text-muted-foreground' },
};

type Filter = 'open' | 'resolved' | 'all';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'open', label: 'En cours' },
  { id: 'resolved', label: 'Résolus' },
  { id: 'all', label: 'Tous' },
];

/** « 2026-11-23 08:51 » → « lun. 23/11 08:51 » ; la date seule si demandé. */
const fmtDate = (s: string | null, withTime = true) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(s || '');
  if (!m) return '—';
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  const day = d.toLocaleDateString('fr-FR', { weekday: 'short' });
  return `${day} ${m[3]}/${m[2]}${withTime && m[4] ? ` ${m[4]}:${m[5]}` : ''}`;
};

/** Le demandeur est une adresse : son uid suffit et tient dans la colonne. */
const requestorLabel = (r: string) => r.split(',')[0].trim().replace(/@.*$/, '') || '—';

const ageTone = (h: number | null) =>
  h === null ? 'text-muted-foreground'
    : h >= 72 ? 'text-red-600 dark:text-red-400 font-semibold'
    : h >= 24 ? 'text-amber-600 dark:text-amber-400'
    : 'text-muted-foreground';

const Panel = ({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) => (
  <section className="rounded-xl border border-border bg-card p-5">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{title}</h2>
      {right}
    </div>
    {children}
  </section>
);

// ─── Flux par jour ───────────────────────────────────────────────────────────

const DayChart = ({ days, palette }: { days: RdmOverview['days']; palette: VizPalette }) => {
  const data = days.map((d) => ({ ...d, label: fmtDate(d.date, false) }));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: palette.created }} /> Créés
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: palette.resolved }} /> Résolus
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded-full bg-foreground/70" /> Restant à traiter (fin de journée)
        </span>
      </div>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
            <CartesianGrid vertical={false} stroke={palette.grid} />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: palette.axis }} tickLine={false} axisLine={false} />
            <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: palette.axis }} tickLine={false} axisLine={false} />
            <Tooltip
              cursor={{ fill: palette.grid, opacity: 0.4 }}
              contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8, fontSize: 12 }}
              labelStyle={{ fontWeight: 600, color: 'hsl(var(--foreground))' }}
            />
            <Bar dataKey="created" name="Créés" fill={palette.created} radius={[3, 3, 0, 0]} maxBarSize={28} />
            <Bar dataKey="resolved" name="Résolus" fill={palette.resolved} radius={[3, 3, 0, 0]} maxBarSize={28} />
            <Line dataKey="backlog" name="Restant" type="monotone" stroke="hsl(var(--foreground))" strokeOpacity={0.7} strokeWidth={2} dot={{ r: 3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
};

// ─── Par technicien ──────────────────────────────────────────────────────────

const TechTable = ({ rows }: { rows: RdmOverview['byTech'] }) => {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
            <th className="pb-2 pr-3 font-semibold">Technicien</th>
            <th className="pb-2 pr-3 font-semibold text-right">En cours</th>
            <th className="pb-2 pr-3 font-semibold text-right">Résolus</th>
            <th className="pb-2 pr-3 font-semibold text-right">Dont auj.</th>
            <th className="pb-2 pr-3 font-semibold text-right">Délai médian</th>
            <th className="hidden pb-2 font-semibold sm:table-cell w-1/3">Charge</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.owner} className="border-t border-border/50">
              <td className="py-2 pr-3">
                <span className="inline-flex items-center gap-2 font-medium">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: ownerColor(r.owner) }} />
                  {ownerLabel(r.owner)}
                </span>
              </td>
              <td className="py-2 pr-3 text-right tabular-nums">{r.open || '—'}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{r.resolved || '—'}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{r.resolvedToday || '—'}</td>
              <td className="py-2 pr-3 text-right tabular-nums">{formatHours(r.medianResolutionHours)}</td>
              <td className="hidden py-2 sm:table-cell">
                <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" title={`${r.resolved} résolus, ${r.open} en cours`}>
                  <div className="bg-emerald-500" style={{ width: `${(r.resolved / max) * 100}%` }} />
                  <div className="bg-blue-500" style={{ width: `${(r.open / max) * 100}%` }} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-muted-foreground">
        D'après le propriétaire RT du ticket. <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 align-middle" /> résolus
        {' · '}<span className="inline-block h-2 w-2 rounded-full bg-blue-500 align-middle" /> en cours. Rejetés exclus.
      </p>
    </div>
  );
};

// ─── Par type de problème ────────────────────────────────────────────────────

/**
 * Une seule teinte : les barres comparent des volumes, la couleur n'a rien
 * d'autre à dire. Cliquer une ligne filtre la liste des tickets.
 */
const CategoryPanel = ({ rows, selected, onSelect, palette }: {
  rows: RdmCategory[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  palette: VizPalette;
}) => {
  const total = rows.reduce((s, r) => s + r.total, 0);
  const max = Math.max(1, ...rows.map((r) => r.total));
  if (!total) return <p className="py-6 text-center text-sm text-muted-foreground">Aucun ticket à classer.</p>;
  return (
    <div>
      <div className="space-y-1">
        <div className="hidden grid-cols-[minmax(9rem,14rem)_1fr_5rem_5rem_6rem] gap-3 px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground sm:grid">
          <span>Type</span><span>Tickets</span><span className="text-right">En cours</span>
          <span className="text-right">Auj.</span><span className="text-right">Délai médian</span>
        </div>
        {rows.map((r) => {
          const active = selected === r.id;
          return (
            <button
              key={r.id}
              onClick={() => onSelect(active ? null : r.id)}
              aria-pressed={active}
              className={`grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-left text-sm transition-colors sm:grid-cols-[minmax(9rem,14rem)_1fr_5rem_5rem_6rem] ${active ? 'bg-primary/10 ring-1 ring-primary/40' : 'hover:bg-muted/50'}`}
            >
              <span className={`font-medium ${r.id === 'autre' ? 'text-muted-foreground' : 'text-foreground'}`}>{r.label}</span>
              <span className="col-span-2 row-start-2 flex items-center gap-2 sm:col-span-1 sm:row-start-auto">
                <span className="h-3 flex-1 overflow-hidden rounded-sm bg-muted">
                  <span className="block h-full rounded-sm" style={{ width: `${(r.total / max) * 100}%`, backgroundColor: palette.resolved }} />
                </span>
                <span className="w-16 shrink-0 text-right tabular-nums">
                  <span className="font-semibold">{r.total}</span>
                  <span className="text-xs text-muted-foreground"> · {Math.round((r.total / total) * 100)} %</span>
                </span>
              </span>
              <span className="row-start-1 text-right text-xs tabular-nums text-muted-foreground sm:row-start-auto sm:text-sm sm:text-foreground">
                <span className="sm:hidden">{r.open} en cours</span>
                <span className="hidden sm:inline">{r.open || '—'}</span>
              </span>
              <span className="hidden text-right tabular-nums sm:inline">{r.createdToday || '—'}</span>
              <span className="hidden text-right tabular-nums sm:inline">{formatHours(r.medianResolutionHours)}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Déduit des mots-clés du sujet et du premier message — survolez le type d'un ticket pour voir les mots retenus.
        Cliquez une ligne pour filtrer la liste. Rejetés exclus.
      </p>
    </div>
  );
};

// ─── Liste des tickets ───────────────────────────────────────────────────────

const TicketTable = ({ tickets }: { tickets: RdmTicket[] }) => (
  <div className="overflow-x-auto rounded-lg border border-border">
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="bg-muted/50 text-left">
          {['N°', 'Objet', 'Type', 'Demandeur', 'Technicien', 'État', 'Créé', 'Âge / délai'].map((h) => (
            <th key={h} className="whitespace-nowrap border-b border-border px-3 py-2 font-semibold">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {tickets.map((t, i) => {
          const st = STATUS[t.status] ?? { label: t.status, cls: 'bg-muted text-foreground' };
          return (
            <tr key={t.id} className={`hover:bg-muted/20 ${i % 2 ? 'bg-muted/10' : ''}`}>
              <td className="border-b border-border/40 px-3 py-2">
                <a
                  href={`${RT_BASE}/Ticket/Display.html?id=${t.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono font-semibold text-primary underline-offset-2 hover:underline"
                >
                  {t.id}
                  <ExternalLink size={11} />
                </a>
              </td>
              <td className="border-b border-border/40 px-3 py-2">{t.subject}</td>
              <td className="whitespace-nowrap border-b border-border/40 px-3 py-2">
                <span
                  title={t.keywords.length ? `Mots retenus : ${t.keywords.join(', ')}` : 'Aucun mot-clé reconnu'}
                  className={`cursor-help rounded bg-muted px-2 py-0.5 text-xs ${t.category === 'autre' ? 'text-muted-foreground' : 'text-foreground'}`}
                >
                  {t.categoryLabel}
                </span>
              </td>
              <td className="whitespace-nowrap border-b border-border/40 px-3 py-2 text-muted-foreground">{requestorLabel(t.requestor)}</td>
              <td className="whitespace-nowrap border-b border-border/40 px-3 py-2">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ownerColor(t.owner) }} />
                  {ownerLabel(t.owner)}
                </span>
              </td>
              <td className="border-b border-border/40 px-3 py-2">
                <span className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
              </td>
              <td className="whitespace-nowrap border-b border-border/40 px-3 py-2 tabular-nums text-muted-foreground">{fmtDate(t.created)}</td>
              <td className={`whitespace-nowrap border-b border-border/40 px-3 py-2 tabular-nums ${t.isOpen ? ageTone(t.ageHours) : 'text-muted-foreground'}`}>
                {t.isOpen
                  ? `ouvert depuis ${formatHours(t.ageHours)}`
                  : t.resolutionHours !== null ? `résolu en ${formatHours(t.resolutionHours)}` : '—'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

// ─── Page ────────────────────────────────────────────────────────────────────

const Rdm = () => {
  const { data, isLoading, error, dataUpdatedAt } = useRTRdm();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const { theme } = useTheme();
  const palette = VIZ[theme === 'dark' ? 'dark' : 'light'];

  // Contourne le cache serveur d'une minute.
  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/rt/rdm?refresh=1');
      if (res.ok) queryClient.setQueryData(['rt-rdm'], await res.json());
    } finally {
      setRefreshing(false);
    }
  };

  const tickets = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.tickets.filter((t) =>
      (filter === 'all' || (filter === 'open' ? t.isOpen : t.status === 'resolved'))
      && (!category || t.category === category)
      && (!q || [t.id, t.subject, t.requestor, t.owner, ownerLabel(t.owner)].some((v) => v.toLowerCase().includes(q))));
  }, [data, filter, search, category]);

  const t = data?.totals;

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b border-border bg-card/50 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/support" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Retour au support">
              <ArrowLeft size={18} />
            </Link>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Truck size={20} />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold tracking-tight text-foreground">Déménagement — suivi des incidents</h1>
              <p className="text-xs text-muted-foreground">File RT « {data?.queue ?? 'RDM'} » · mise à jour chaque minute</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={refresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">
                {dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : 'Actualiser'}
              </span>
            </button>
            <ThemeToggle />
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {isLoading && (
          <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground">
            <Loader2 className="animate-spin" size={18} /> Lecture de la file RT…
          </div>
        )}

        {error && !data && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-600 dark:text-red-400">
            Impossible de lire RT : {(error as Error).message}
          </div>
        )}

        {data && t && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
              <StatTile
                icon={Inbox}
                label="À traiter"
                value={String(t.open)}
                hint={t.open ? `dont ${t.unassigned} non assigné${t.unassigned > 1 ? 's' : ''}` : 'rien en attente'}
                tone={t.unassigned > 0 ? 'warning' : t.open === 0 ? 'good' : 'neutral'}
              />
              <StatTile icon={PackageOpen} label="Créés aujourd'hui" value={String(t.createdToday)} hint={`${t.total} depuis l'ouverture`} />
              <StatTile icon={CheckCircle2} label="Résolus aujourd'hui" value={String(t.resolvedToday)} hint={`${t.resolved} au total`} tone="good" />
              <StatTile icon={Clock} label="Délai médian" value={formatHours(t.medianResolutionHours)} hint="création → résolution" />
              <StatTile
                icon={Hourglass}
                label="Plus ancien ouvert"
                value={formatHours(t.oldestOpenHours)}
                hint={t.rejected ? `${t.rejected} rejeté${t.rejected > 1 ? 's' : ''} (hors stats)` : 'aucun rejet'}
                tone={(t.oldestOpenHours ?? 0) >= 24 ? 'warning' : 'neutral'}
              />
            </div>

            {t.total > 0 && (
              <div className="grid gap-6 lg:grid-cols-5">
                <div className="lg:col-span-3">
                  <Panel title="Entrées / sorties par jour">
                    <DayChart days={data.days} palette={palette} />
                  </Panel>
                </div>
                <div className="lg:col-span-2">
                  <Panel title="Par technicien">
                    <TechTable rows={data.byTech} />
                  </Panel>
                </div>
              </div>
            )}

            {t.total > 0 && (
              <Panel title="Types de problème">
                <CategoryPanel rows={data.byCategory} selected={category} onSelect={setCategory} palette={palette} />
              </Panel>
            )}

            <Panel
              title={`Tickets (${tickets.length})${category ? ` — ${data.byCategory.find((c) => c.id === category)?.label ?? ''}` : ''}`}
              right={
                <div className="flex flex-wrap items-center gap-2">
                  {category && (
                    <button
                      onClick={() => setCategory(null)}
                      className="rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                    >
                      Tous les types ✕
                    </button>
                  )}
                  <div className="flex rounded-md border border-border p-0.5">
                    {FILTERS.map((f) => (
                      <button
                        key={f.id}
                        onClick={() => setFilter(f.id)}
                        className={`rounded px-2.5 py-1 text-xs font-medium ${filter === f.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <label className="relative">
                    <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="N°, objet, demandeur…"
                      className="w-48 rounded-md border border-border bg-background py-1 pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-primary"
                    />
                  </label>
                </div>
              }
            >
              {tickets.length ? (
                <TicketTable tickets={tickets} />
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {filter === 'open' && !search && !category ? 'Aucun ticket en attente 🎉' : 'Aucun ticket ne correspond.'}
                </p>
              )}
            </Panel>
          </>
        )}
      </main>
    </div>
  );
};

export default Rdm;
