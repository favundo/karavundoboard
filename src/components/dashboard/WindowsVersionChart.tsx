import { useMemo } from "react";
import { windowsChartLabel } from "@/lib/windowsVersion";
import { PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { useInventory } from "@/hooks/useInventory";
import { InventorySyncButton, LastSyncLabel } from "@/components/dashboard/InventorySyncButton";
import { type InventoryItem } from "@/data/inventoryData";

// Libellé commun à tous les inventaires : les imports Excel ne sont pas
// normalisés en base, et l'édition N fait sa propre part.
const normalizeVersion = windowsChartLabel;

const COLORS = [
  "hsl(var(--primary))",
  "hsl(var(--chart-2))",
  "hsl(var(--chart-3))",
  "hsl(var(--chart-4))",
  "hsl(var(--chart-5))",
  "hsl(var(--muted-foreground))",
  "hsl(var(--border))",
];

const CustomTooltip = ({ active, payload, total }: { active?: boolean; payload?: any[]; total: number }) => {
  if (!active || !payload?.length) return null;
  const { name, value } = payload[0];
  const pct = total > 0 ? ((value / total) * 100).toFixed(1) : "0.0";
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-lg text-xs">
      <p className="font-semibold text-foreground">{name}</p>
      <p className="text-muted-foreground">{value} équipement{value > 1 ? "s" : ""}</p>
      <p className="text-primary font-medium">{pct}%</p>
    </div>
  );
};

interface WindowsVersionChartProps {
  items?: InventoryItem[];
  isLoading?: boolean;
}

const WindowsVersionChart = ({ items: itemsProp, isLoading: loadingProp }: WindowsVersionChartProps = {}) => {
  const q = useInventory();
  const inventory = itemsProp ?? q.data;
  const isLoading = loadingProp ?? q.isLoading;

  const chartData = useMemo(() => {
    if (!inventory) return [];
    const counts: Record<string, number> = {};
    for (const item of inventory) {
      const label = normalizeVersion(item.windows_version ?? "");
      counts[label] = (counts[label] ?? 0) + 1;
    }
    return Object.entries(counts)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }, [inventory]);

  const total = chartData.reduce((s, d) => s + d.value, 0);

  // Province réutilise ce camembert en lui passant `items` : il montre alors
  // province_inventory, que la synchro ESET/OCS ne couvre pas encore. Le bouton
  // et la date de fraîcheur ne s'affichent donc que sur le parc du siège, dont
  // ce composant est la source par défaut.
  const isSiege = itemsProp === undefined;

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="mb-4 flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Versions Windows
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {total} équipements{isSiege && <> · <LastSyncLabel /></>}
          </p>
        </div>
        {isSiege && <InventorySyncButton />}
      </div>

      {isLoading ? (
        <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
          Chargement…
        </div>
      ) : chartData.length === 0 || (chartData.length === 1 && chartData[0].name === "Inconnu") ? (
        <div className="flex h-48 items-center justify-center text-center text-xs text-muted-foreground px-4">
          Aucune donnée Windows — re-importez votre fichier Excel pour remplir ce champ.
        </div>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={220}>
            <PieChart>
              <Pie
                data={chartData}
                cx="50%"
                cy="50%"
                innerRadius={55}
                outerRadius={90}
                paddingAngle={2}
                dataKey="value"
              >
                {chartData.map((entry, index) => (
                  <Cell
                    key={entry.name}
                    fill={COLORS[index % COLORS.length]}
                  />
                ))}
              </Pie>
              <Tooltip content={<CustomTooltip total={total} />} />
            </PieChart>
          </ResponsiveContainer>

          {/* Legend */}
          <div className="mt-3 space-y-1.5">
            {chartData.map((entry, index) => {
              const color = COLORS[index % COLORS.length];
              const pct = ((entry.value / total) * 100).toFixed(1);
              return (
                <div key={entry.name} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ background: color }}
                    />
                    <span className="text-foreground">{entry.name}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <span className="font-medium text-foreground">{pct}%</span>
                    <span>({entry.value})</span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

export default WindowsVersionChart;
