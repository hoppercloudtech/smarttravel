// One-off, idempotent: mirrors existing PlaceVideo rows into the new library. Never deletes or edits legacy rows.
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { prisma } from "@/lib/prisma";
import { syncLegacyBatch } from "@/lib/videoDiscovery/library";

async function main() {
  console.log("Starting backfill...");
  const legacy = await prisma.placeVideo.count();
  console.log(`Legacy YouTube rows to mirror: ${legacy}`);

  let after: string | null = null;
  let total = 0;
  let created = 0;
  for (; ;) {
    const b = await syncLegacyBatch(after, 25);
    total += b.count;
    created += b.created;
    after = b.lastId;
    console.log(`processed ${total}/${legacy} legacy rows, ${created} new library videos`);
    if (b.count < 25) break;
  }
  console.log("Done.");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Backfill failed:", e);
  process.exit(1);
});