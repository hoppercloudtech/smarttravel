import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { CATEGORY_CONFIG } from "@/lib/categories";
import { Table, Thead, Th, Td } from "@/components/ui/table";
import { StatusBadge } from "@/components/admin/country-wide/status-badge";

export const dynamic = "force-dynamic";

export default async function TaskPage({ params }: { params: { runId: string; taskId: string } }) {
  const task = await prisma.countryGeoTask.findFirst({ where: { id: params.taskId, runId: params.runId } });
  if (!task) notFound();
  const [children, cands] = await Promise.all([
    prisma.countryGeoTask.findMany({ where: { parentId: task.id } }),
    prisma.countryPlaceCandidate.findMany({ where: { taskId: task.id }, take: 100, orderBy: { name: "asc" } }),
  ]);

  const facts: [string, string | number][] = [
    ["Depth", task.depth],
    ["Attempts", task.attempts],
    ["Elements found", task.elementCount ?? "—"],
    ["Staged", task.candidateCount ?? "—"],
    ["Duplicates dropped", task.duplicateCount ?? "—"],
    ["Outside border", task.outsideCount ?? "—"],
    ["Error", task.errorCode ?? "—"],
    ["Next attempt", task.status === "PENDING" ? task.nextAttemptAt.toLocaleString() : "—"],
  ];

  return (
    <div className="space-y-6">
      <Link href={`/admin/country-wide/${params.runId}`} className="text-xs text-gold-soft hover:underline">← Back to run</Link>
      <div className="flex items-center gap-3">
        <h1 className="font-display text-2xl">Area {task.south.toFixed(2)}, {task.west.toFixed(2)} → {task.north.toFixed(2)}, {task.east.toFixed(2)}</h1>
        <StatusBadge status={task.status} />
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-display text-lg">{v}</dd></div>
        ))}
      </dl>
      {children.length > 0 && <p className="text-sm text-muted">Split into {children.length} smaller tiles.</p>}
      <Table>
        <Thead><tr><Th>Place</Th><Th>Category</Th><Th>Outcome</Th></tr></Thead>
        <tbody>
          {cands.map((c) => (
            <tr key={c.id}><Td className="font-medium">{c.name}</Td><Td className="text-muted">{CATEGORY_CONFIG[c.category].label}</Td><Td>{c.outcome}</Td></tr>
          ))}
        </tbody>
      </Table>
      {cands.length === 0 && <p className="text-sm text-muted">No places staged from this area.</p>}
    </div>
  );
}