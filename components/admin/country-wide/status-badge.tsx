import { Badge } from "@/components/ui/badge";

const TONE: Record<string, "gold" | "teal" | "muted" | "clay"> = {
  PENDING: "muted", PROCESSING: "gold", COMPLETED: "teal", PARTIALLY_COMPLETED: "clay", FAILED: "clay",
  PAUSED: "muted", DONE: "teal", SPLIT: "muted",
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={TONE[status] ?? "muted"}>{status.replace(/_/g, " ")}</Badge>;
}