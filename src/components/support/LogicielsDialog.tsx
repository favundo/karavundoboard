import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, AppWindow, CheckCircle2, ExternalLink, Loader2, Phone, XCircle } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { fetchLogiciels, requestLogiciels, type LogicielGroup, type LogicielItem, type LogicielResult } from '@/lib/logicielsApi';
import type { Arrivee } from '@/hooks/useArrivees';

// Fenêtre « Logiciels » ou « Téléphone » (prop group) de l'onglet Arrivées : on coche les logiciels, un
// ticket RT part par logiciel dans la file de l'équipe qui le gère, lié au
// ticket d'arrivée — ou un mail pour ceux qui n'ont pas de file (catalogue
// produit), montré avant l'envoi. Une demande déjà faite est montrée avec son ticket, et ne
// peut pas être refaite. Login, nom et prénom sont relus côté serveur dans le
// ticket RH, le pseudo dans le LDAP. Le demandeur est le technicien choisi sur
// la carte de l'arrivée, pas celui qui clique.

const RT_BASE = 'http://rt.in.karavel.com';
const FIELD_LABELS: Record<string, string> = { uid: 'login', pseudo: 'pseudo', nom: 'nom', prenom: 'prénom', service: 'service' };

// Le log téléphonique est obligatoire pour toute arrivée : coché d'avance.
const GROUPS: Record<LogicielGroup, { title: string; task: string; icon: typeof Phone; preselected: string[] }> = {
  logiciels: { title: 'Demandes de logiciels', task: 'Logiciels', icon: AppWindow, preselected: [] },
  telephone: { title: 'Demande de log téléphonique', task: 'Téléphone', icon: Phone, preselected: ['telephone'] },
};

const isBlocked = (i: LogicielItem) =>
  i.pending || !!i.existing || !!i.mail?.sentAt || !!i.mail?.unavailable || i.missing.length > 0;

function TicketLink({ id }: { id: string }) {
  return (
    <a href={`${RT_BASE}/Ticket/Display.html?id=${id}`} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-0.5 font-mono text-primary hover:underline">
      #{id} <ExternalLink size={10} />
    </a>
  );
}

export default function LogicielsDialog({
  group, arrivee, open, onOpenChange, done, onToggleDone, onRequested,
}: {
  group: LogicielGroup;
  arrivee: Arrivee;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  done: boolean;
  onToggleDone: (v: boolean) => void;
  onRequested: () => void;
}) {
  const qc = useQueryClient();
  const { title, task, icon: Icon } = GROUPS[group];
  const [selected, setSelected] = useState<Set<string>>(new Set(GROUPS[group].preselected));
  // Par demande puis par champ : { telephone: { service: 'Agence' } }
  const [choices, setChoices] = useState<Record<string, Record<string, string>>>({});
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<LogicielResult[] | null>(null);

  const state = useQuery({
    queryKey: ['arrivee-logiciels', arrivee.id, group],
    queryFn: () => fetchLogiciels(arrivee.id, group),
    enabled: open,
    staleTime: 0,
  });

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const items = state.data?.items ?? [];
  const toSend = items.filter(i => !isBlocked(i) && selected.has(i.id)).map(i => i.id);
  const choiceMissing = items.some(i => toSend.includes(i.id)
    && Object.keys(i.choices).some(f => !choices[i.id]?.[f]));

  const handleSend = async () => {
    setSending(true);
    try {
      const out = await requestLogiciels(arrivee.id, toSend, choices);
      setResults(out.results);
      const ko = out.results.filter(r => !r.ok).length;
      if (ko) toast.error(`${ko} demande${ko > 1 ? 's' : ''} en échec`);
      else { toast.success('Demandes envoyées'); onRequested(); }
      qc.invalidateQueries({ queryKey: ['arrivee-logiciels', arrivee.id] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const fullName = [arrivee.prenom, arrivee.nom].filter(Boolean).join(' ');
  const labelOf = (id: string) => items.find(i => i.id === id)?.label ?? id;
  const person = state.data?.person;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon size={16} /> {title}
          </DialogTitle>
          <DialogDescription>
            {fullName || '—'} · <span className="font-mono">{arrivee.login || 'login inconnu'}</span> · ticket #{arrivee.id}
            {person && <> · pseudo <span className="font-mono">{person.pseudo ?? '—'}</span></>}
          </DialogDescription>
        </DialogHeader>

        {state.isLoading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> Lecture de RT et du LDAP…
          </div>
        ) : state.error ? (
          <p className="text-sm text-destructive">{(state.error as Error).message}</p>
        ) : results ? (
          <ul className="border border-border text-xs">
            {results.map(r => (
              <li key={r.id} className="flex items-start gap-2 border-b border-border/50 px-2.5 py-1.5 last:border-b-0">
                {r.ok ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-600" />
                      : <XCircle size={13} className="mt-0.5 shrink-0 text-destructive" />}
                <div className="min-w-0">
                  <span className="font-medium">{labelOf(r.id)}</span>
                  {r.ticket && <> — <TicketLink id={r.ticket} /></>}
                  {r.detail && <span className="text-muted-foreground"> ({r.detail})</span>}
                  {r.error && <span className="text-destructive"> — {r.error}</span>}
                  {r.warning && <div className="text-amber-700 dark:text-amber-500">{r.warning}</div>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <>
          {state.data?.technician ? (
            <p className="text-xs text-muted-foreground">
              Demandeur : <span className="font-medium text-foreground">{state.data.technician.label}</span>{' '}
              <span className="font-mono">({state.data.technician.email})</span>, technicien de l'arrivée — les réponses lui arriveront.
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-500">
              <AlertTriangle size={12} /> Choisis d'abord le technicien de l'arrivée sur la carte : il sera le demandeur.
            </p>
          )}
          <ul className="border border-border text-sm">
            {items.map(i => {
              const blocked = isBlocked(i);
              return (
                <li key={i.id} className="border-b border-border/50 px-3 py-2 last:border-b-0">
                  <label className={`flex items-start gap-2 ${blocked ? 'cursor-default' : 'cursor-pointer'}`}>
                    <input type="checkbox" className="mt-1" disabled={blocked}
                      checked={!!i.existing || !!i.mail?.sentAt || (!blocked && selected.has(i.id))} onChange={() => toggle(i.id)} />
                    <div className="min-w-0">
                      <div className={i.pending ? 'text-muted-foreground' : 'font-medium'}>{i.label}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {i.pending ? 'à préciser — pas encore disponible'
                          : i.existing ? <>déjà demandé : <TicketLink id={i.existing.id} /> · {i.existing.status}</>
                          : i.mail?.sentAt ? <>mail envoyé à {i.mail.toName} le {new Date(i.mail.sentAt).toLocaleDateString('fr-FR')}</>
                          : i.mail?.unavailable ? 'indisponible — migration de base à appliquer'
                          : i.mail ? <>mail à {i.mail.toName}</>
                          : <>ticket dans la file {i.queue}</>}
                      </div>
                      {i.mail && !blocked && selected.has(i.id) && (
                        <div className="mt-1.5 space-y-1.5 text-[11px]">
                          {i.mail.precondition && (
                            <div className="flex items-start gap-1 text-amber-700 dark:text-amber-500">
                              <AlertTriangle size={11} className="mt-0.5 shrink-0" /> {i.mail.precondition}
                            </div>
                          )}
                          <div className="border border-border bg-muted/40 px-2 py-1.5">
                            <div className="font-medium">{i.mail.subject}</div>
                            <div className="mt-1 whitespace-pre-wrap text-muted-foreground">{i.mail.text}</div>
                          </div>
                        </div>
                      )}
                      {!i.pending && !i.existing && !i.mail?.sentAt && i.missing.length > 0 && (
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-500">
                          <AlertTriangle size={11} />
                          Manque {i.missing.map(f => FIELD_LABELS[f] ?? f).join(', ')}
                          {i.missing.includes('pseudo') && ' : complète d’abord le compte LDAP'}
                        </div>
                      )}
                      {!blocked && i.missingOptional.length > 0 && (
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          Partira sans {i.missingOptional.map(f => FIELD_LABELS[f] ?? f).join(', ')} (pas encore renseigné)
                        </div>
                      )}
                    </div>
                  </label>
                  {!blocked && selected.has(i.id) && Object.entries(i.choices).map(([field, options]) => (
                    <div key={field} className="ml-5 mt-2 text-xs">
                      <label className="flex items-center gap-2">
                        <span className="font-medium first-letter:uppercase">{FIELD_LABELS[field] ?? field} *</span>
                        <select
                          required
                          value={choices[i.id]?.[field] ?? ''}
                          onChange={e => { const v = e.target.value; setChoices(p => ({ ...p, [i.id]: { ...p[i.id], [field]: v } })); }}
                          className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 focus:outline-none focus:ring-2 focus:ring-primary/30"
                        >
                          <option value="" disabled>À choisir…</option>
                          {options.map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </label>
                      {field === 'service' && person?.service && (
                        <div className="mt-1 text-[11px] text-muted-foreground">Indiqué par la RH : {person.service}</div>
                      )}
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
          </>
        )}

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
            <input type="checkbox" checked={done} onChange={e => onToggleDone(e.target.checked)} />
            Tâche {task} faite
          </label>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {results ? 'Fermer' : 'Annuler'}
            </Button>
            {!results && (
              <Button size="sm" onClick={handleSend} disabled={!toSend.length || choiceMissing || sending || !state.data?.technician}>
                {sending && <Loader2 size={13} className="mr-1.5 animate-spin" />}
                {toSend.length > 1 ? `Envoyer ${toSend.length} demandes` : 'Envoyer la demande'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
