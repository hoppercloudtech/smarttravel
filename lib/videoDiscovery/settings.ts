import type { VideoDiscoverySettings, VideoPlatform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ALL_PLATFORMS } from "@/lib/videoDiscovery/types";
import { DEFAULT_WEIGHTS, type FeedWeights } from "@/lib/videoFeed/ranking";

export type Settings = Omit<VideoDiscoverySettings, "feedWeights" | "enabledPlatforms"> & {
  enabledPlatforms: VideoPlatform[];
  feedWeights: FeedWeights;
};

export async function getSettings(): Promise<Settings> {
  const row = await prisma.videoDiscoverySettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default" } });
  const stored = (row.feedWeights ?? {}) as Partial<FeedWeights>;
  return {
    ...row,
    enabledPlatforms: row.enabledPlatforms.filter((p): p is VideoPlatform => (ALL_PLATFORMS as string[]).includes(p)),
    feedWeights: { ...DEFAULT_WEIGHTS, ...stored },
  };
}