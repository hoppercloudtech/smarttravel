import type { DiscoveryProvider } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export function utcDay(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export async function recordUsage(provider: DiscoveryProvider, o: { units?: number; failures?: number; calls?: number }) {
  const day = utcDay();
  const units = o.units ?? 0, failures = o.failures ?? 0, calls = o.calls ?? 1;
  try {
    await prisma.providerUsageDay.upsert({
      where: { provider_day: { provider, day } },
      update: { units: { increment: units }, failures: { increment: failures }, calls: { increment: calls } },
      create: { provider, day, units, failures, calls },
    });
  } catch (e) {
    console.error("[VideoDiscovery] usage record failed:", e instanceof Error ? e.message : "unknown");
  }
}

export async function usageToday(provider: DiscoveryProvider): Promise<number> {
  const row = await prisma.providerUsageDay.findUnique({ where: { provider_day: { provider, day: utcDay() } } });
  return row?.units ?? 0;
}