import { isEditionN, windowsLabel } from "@/lib/windowsVersion";

/**
 * Version Windows d'un poste, avec l'édition N signalée à part — commune aux
 * tableaux de tous les inventaires. Le libellé brut reste lisible au survol.
 */
const WindowsBadge = ({ value }: { value: string | null | undefined }) => {
  const label = windowsLabel(value);
  if (!label) return <span className="text-muted-foreground">—</span>;

  const editionN = isEditionN(label);
  const base = editionN ? label.replace(/\sN$/, "") : label;
  const tone = base.includes("11")
    ? "bg-primary/10 text-primary"
    : base.includes("10")
    ? "bg-secondary text-secondary-foreground"
    : "bg-muted text-muted-foreground";

  return (
    <span className="inline-flex items-center gap-1" title={value ?? undefined}>
      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${tone}`}>{base}</span>
      {editionN && (
        <span
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400"
          title="Édition N : sans lecteur multimédia"
        >
          N
        </span>
      )}
    </span>
  );
};

export default WindowsBadge;
