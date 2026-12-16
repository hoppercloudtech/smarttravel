import type { PlatformName } from "@/lib/videoFeed/embed";

export type FeedVideo = {
  id: string;
  platform: PlatformName;
  format: "SHORT" | "LONG";
  title: string;
  sourceUrl: string;
  embedUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  attribution: string | null; // creator handle shown as credit only
  place: {
    id: string;
    name: string;
    slug: string;
    categoryLabel: string;
    city: string | null;
    country: string;
    imageUrl: string | null;
    href: string; // existing place route: /{category}/{slug}
  };
  liked: boolean;
  saved: boolean;
};