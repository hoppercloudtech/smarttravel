// One-off, idempotent: mirrors existing PlaceVideo rows into the new library. Never deletes or edits legacy rows.
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { syncLegacyBatch } from "@/lib/videoDiscovery/library";

async function main() {
  let after: string | null = null, total = 0, created = 0;
  for (;;) {
    const b = await syncLegacyBatch(after, 300);
    total += b.count; created += b.created; after = b.lastId;
    console.log(`processed ${total} legacy rows, ${created} new library videos`);
    if (b.count < 300) break;
  }
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });