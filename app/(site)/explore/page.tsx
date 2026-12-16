import type { Metadata } from "next";
import { getFeed, getVideoById } from "@/lib/videoFeed/feed";
import { viewerKeyFromCookies } from "@/lib/viewer";
import { DiscoverFeed } from "@/components/site/discover/discover-feed";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Discover — travel videos by destination | HorizonSpot",
  description: "Swipe through travel videos of hotels, restaurants and attractions across East Africa, then explore the places on HorizonSpot.",
  alternates: { canonical: "/explore" },
};

export default async function ExplorePage({ searchParams }: { searchParams: { v?: string } }) {
  const viewerKey = viewerKeyFromCookies();
  const wanted = searchParams.v && /^[\w-]{10,40}$/.test(searchParams.v) ? searchParams.v : null;
  const [feed, first] = await Promise.all([
    getFeed({ viewerKey, limit: 6, exclude: wanted ? [wanted] : [] }).catch(() => ({ items: [], hasMore: false, recycled: false })),
    wanted ? getVideoById(wanted, viewerKey).catch(() => null) : Promise.resolve(null),
  ]);
  const items = first ? [first, ...feed.items.filter((i) => i.id !== first.id)] : feed.items;
  return <DiscoverFeed initialItems={items} initialHasMore={feed.hasMore} />;
}