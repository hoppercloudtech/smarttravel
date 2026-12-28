import type { CoverageNode } from "@/lib/countrywide/stats";

function Node({ n, depth }: { n: CoverageNode; depth: number }) {
  const pct = n.total ? Math.round((n.done / n.total) * 100) : 0;
  const label = (
    <span className="flex flex-wrap items-center gap-3 text-sm">
      <span className="font-medium">{n.name}</span>
      <span className="text-xs text-muted">{n.done}/{n.total} areas ({pct}%)</span>
      {n.failed > 0 && <span className="text-xs text-clay">{n.failed} failed</span>}
      {n.done < n.total && n.failed === 0 && <span className="text-xs text-gold-soft">{n.total - n.done} not processed yet</span>}
    </span>
  );
  if (n.children.length === 0) return <div className="py-1" style={{ marginLeft: depth * 16 }}>{label}</div>;
  return (
    <details className="py-1" style={{ marginLeft: depth * 16 }}>
      <summary className="cursor-pointer">{label}</summary>
      {n.children.map((c) => <Node key={c.name} n={c} depth={1} />)}
    </details>
  );
}

export function CoverageTree({ nodes }: { nodes: CoverageNode[] }) {
  if (nodes.length === 0) return <p className="text-sm text-muted">No geographic areas yet.</p>;
  return <div>{nodes.map((n) => <Node key={n.name} n={n} depth={0} />)}</div>;
}