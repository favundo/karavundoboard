import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle, CheckCircle2, Info, Loader2, MessageSquareText, Network, XCircle,
} from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  applyLdapProfile, fetchLdapModels, fetchLdapPlan, type LdapApplyResult, type LdapPlan,
} from '@/lib/ldapProfileApi';
import type { Arrivee } from '@/hooks/useArrivees';

// Fenêtre « Compléter le compte LDAP » de l'onglet Arrivées : on choisit un
// compte modèle (tenu dans ldapadm), on saisit le pseudo, on relit l'aperçu,
// on applique. Le serveur recalcule le plan avant d'écrire. Le compte n'est ni
// activé ni doté d'un mot de passe : c'est au technicien ensuite, dans ldapadm.

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const mono = 'font-mono text-[11px]';

function PlanTable({ plan }: { plan: LdapPlan }) {
  const groups = (['unix', 'mailgroups', 'roles'] as const).map(k => plan.groups[k]);
  const row = 'grid grid-cols-[130px_minmax(0,1fr)_minmax(0,1.4fr)] border-b border-border/50 last:border-b-0';
  const cell = 'px-2.5 py-1.5';
  return (
    <div className="border border-border text-xs">
      <div className={`${row} bg-muted/50 font-semibold`}>
        <div className={cell}>Champ</div><div className={cell}>Actuel</div><div className={cell}>Changement</div>
      </div>
      {plan.attributes.map(a => (
        <div key={a.attr} className={row}>
          <div className={`${cell} font-medium`}>{a.label}</div>
          <div className={`${cell} ${mono} text-muted-foreground break-all`}>
            {a.before.length ? a.before.map(v => <div key={v}>{v}</div>) : '—'}
          </div>
          <div className={`${cell} ${mono} break-all font-medium text-emerald-700 dark:text-emerald-400`}>
            {a.remove?.map(v => <div key={`-${v}`} className="text-red-700 line-through dark:text-red-400">− {v}</div>)}
            {a.add.map(v => <div key={v}>+ {v}</div>)}
          </div>
        </div>
      ))}
      {groups.map(g => (
        <div key={g.label} className={row}>
          <div className={`${cell} font-medium`}>{g.label}</div>
          <div className={`${cell} text-muted-foreground`}>{g.keep.length ? g.keep.join(', ') : '—'}</div>
          <div className={`${cell} font-medium text-emerald-700 dark:text-emerald-400`}>
            {g.add.length ? `+ ${g.add.map(x => x.cn).join(', ')}` : <span className="font-normal text-muted-foreground">rien à ajouter</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function LdapProfileDialog({
  arrivee, open, onOpenChange, ldapDone, onToggleDone, onApplied,
}: {
  arrivee: Arrivee;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  ldapDone: boolean;
  onToggleDone: (v: boolean) => void;
  onApplied: () => void;
}) {
  const uid = arrivee.login ?? '';
  const [model, setModel] = useState('');
  const [pseudo, setPseudo] = useState('');
  // '' = laisser le serveur deviner d'après la fonction RH
  const [poste, setPoste] = useState('');
  const [applying, setApplying] = useState(false);
  const [results, setResults] = useState<LdapApplyResult[] | null>(null);
  const debouncedPseudo = useDebounced(pseudo.trim(), 400);

  const models = useQuery({
    queryKey: ['ldap-models'],
    queryFn: fetchLdapModels,
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });

  const plan = useQuery({
    queryKey: ['ldap-plan', uid, model, debouncedPseudo, poste],
    queryFn: () => fetchLdapPlan(uid, model, debouncedPseudo, poste),
    enabled: open && !!uid && !!model && !results,
    retry: false,
  });

  useEffect(() => {
    if (!open) { setResults(null); setApplying(false); }
  }, [open]);

  const p = plan.data?.plan;
  const effectivePoste = poste || p?.poste || 'vendeur';
  const selectedModel = models.data?.models.find(m => m.uid === model);
  const canWrite = models.data?.canWrite ?? false;
  const stale = pseudo.trim() !== debouncedPseudo || plan.isFetching;
  const canApply = !!p && !stale && p.errors.length === 0 && p.count > 0 && canWrite && !applying;

  const handleApply = async () => {
    setApplying(true);
    try {
      const out = await applyLdapProfile(uid, model, debouncedPseudo, effectivePoste);
      setResults(out.results);
      const ko = out.results.filter(r => !r.ok).length;
      if (ko) toast.warning(`Profil appliqué avec ${ko} échec${ko > 1 ? 's' : ''} — voir le détail`);
      else toast.success(`Profil appliqué à ${uid}`);
      if (!ko) onApplied();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Échec de l'application");
    } finally {
      setApplying(false);
    }
  };

  const fullName = [arrivee.prenom, arrivee.nom].filter(Boolean).join(' ');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network size={16} /> Compléter le compte LDAP
          </DialogTitle>
          <DialogDescription>
            {fullName || '—'} · <span className="font-mono">{uid || 'login inconnu'}</span> · ticket #{arrivee.id}
            {plan.data?.account && <> · statut <span className="font-mono">{plan.data.account.accountStatus ?? '—'}</span></>}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {arrivee.remarque && (
            <div className="flex items-start gap-2 border-l-2 border-amber-400 bg-amber-50/60 px-2.5 py-1.5 text-xs dark:bg-amber-950/20">
              <MessageSquareText size={13} className="mt-0.5 shrink-0 text-amber-600" />
              <div><span className="mr-1.5 font-semibold text-amber-700 dark:text-amber-500">Remarque RH</span>
                <span className="whitespace-pre-line">{arrivee.remarque}</span></div>
            </div>
          )}

          {!uid ? (
            <p className="text-sm text-destructive">Le ticket ne donne pas de login : impossible de retrouver le compte.</p>
          ) : results ? (
            <div className="space-y-1.5">
              <div className="text-sm font-semibold">Résultat</div>
              <ul className="border border-border text-xs">
                {results.map(r => (
                  <li key={r.what} className="flex items-start gap-2 border-b border-border/50 px-2.5 py-1.5 last:border-b-0">
                    {r.ok ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-600" />
                          : <XCircle size={13} className="mt-0.5 shrink-0 text-destructive" />}
                    <span className="font-medium">{r.what}</span>
                    {(r.detail || r.error) && <span className="text-muted-foreground">— {r.error ?? r.detail}</span>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Reste à faire dans ldapadm : activer le compte et fixer le mot de passe.
              </p>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ldap-model">Profil (compte modèle)</Label>
                  <select
                    id="ldap-model"
                    value={model}
                    onChange={e => setModel(e.target.value)}
                    disabled={models.isLoading || !models.data?.models.length}
                    className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="">{models.isLoading ? 'Chargement…' : '— choisir —'}</option>
                    {models.data?.models.map(m => (
                      <option key={m.uid} value={m.uid}>
                        {m.label}{m.description ? ` — ${m.description}` : ''}
                      </option>
                    ))}
                  </select>
                  {selectedModel && !selectedModel.hasEmailRule && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">Pas de règle e-mail : alias et renvoi resteront à faire.</p>
                  )}
                  {models.isError && <p className="text-xs text-destructive">{(models.error as Error).message}</p>}
                  {models.data && !models.data.models.length && (
                    <p className="text-xs text-muted-foreground">
                      Aucun compte modèle dans le LDAP (filtre <span className="font-mono">{models.data.filter}</span>).
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ldap-poste">Poste</Label>
                  <select
                    id="ldap-poste"
                    value={effectivePoste}
                    onChange={e => setPoste(e.target.value)}
                    className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    {(models.data?.postes ?? [{ id: 'vendeur', label: 'Vendeur' }]).map(x => (
                      <option key={x.id} value={x.id}>{x.label}</option>
                    ))}
                  </select>
                  {!poste && arrivee.fonction && (
                    <p className="text-[11px] text-muted-foreground">d'après la fonction RH : « {arrivee.fonction} »</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ldap-pseudo">Pseudo</Label>
                  <input
                    id="ldap-pseudo"
                    value={pseudo}
                    onChange={e => setPseudo(e.target.value)}
                    placeholder={plan.data?.account?.pseudo ? `${plan.data.account.pseudo} (actuel)` : (arrivee.prenom?.toLowerCase() ?? 'pseudo')}
                    autoComplete="off"
                    className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </div>
              </div>

              {model && (
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      Aperçu des changements
                      {stale && <Loader2 size={13} className="animate-spin text-muted-foreground" />}
                    </div>
                    <div className="text-[11px] text-muted-foreground">Rien n'est retiré : ce que la RH a mis est gardé</div>
                  </div>
                  {plan.isError && <p className="text-xs text-destructive">{(plan.error as Error).message}</p>}
                  {p && (
                    <>
                      {p.errors.map(e => (
                        <div key={e} className="flex items-start gap-2 border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
                          <XCircle size={13} className="mt-0.5 shrink-0" />{e}
                        </div>
                      ))}
                      {p.warnings.map(w => (
                        <div key={w} className="flex items-start gap-2 border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-400">
                          <AlertTriangle size={13} className="mt-0.5 shrink-0" />{w}
                        </div>
                      ))}
                      {p.homonyms?.length > 0 && (
                        <div className="flex items-start gap-2 border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                          <Info size={13} className="mt-0.5 shrink-0" />
                          <div>
                            Pseudo « {p.pseudo} » déjà porté par{' '}
                            {p.homonyms.map((h, i) => (
                              <span key={h.uid}>
                                {i > 0 && (i === p.homonyms.length - 1 ? ' et ' : ', ')}
                                <span className="font-medium text-foreground">{h.name}</span> ({h.uid}
                                {h.etablissement ? ` · ${h.etablissement}` : ' · sans établissement'}
                                {!h.active && ' · inactif'})
                              </span>
                            ))}
                            . Possible si les établissements diffèrent (AB Croisière / agences) ; seuls les alias doivent être uniques.
                          </div>
                        </div>
                      )}
                      {p.count === 0 && !p.errors.length
                        ? <p className="text-xs text-muted-foreground">Le compte a déjà tout ce que donne ce profil.</p>
                        : <PlanTable plan={p} />}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
            <input type="checkbox" checked={ldapDone} onChange={e => onToggleDone(e.target.checked)} />
            Tâche LDAP faite
          </label>
          <div className="flex items-center gap-2">
            {!canWrite && models.data && !results && (
              <span className="text-[11px] text-muted-foreground">écriture LDAP non configurée sur le serveur</span>
            )}
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {results ? 'Fermer' : 'Annuler'}
            </Button>
            {!results && (
              <Button size="sm" onClick={handleApply} disabled={!canApply}>
                {applying && <Loader2 size={13} className="mr-1.5 animate-spin" />}
                {p && p.count > 0 ? `Appliquer ${p.count} modification${p.count > 1 ? 's' : ''}` : 'Appliquer'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
