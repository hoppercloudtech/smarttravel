// Required by the ODbL for OpenStreetMap-derived data. Add <OsmAttribution /> inside components/site/footer.tsx.
export function OsmAttribution({ className }: { className?: string }) {
  return (
    <p className={className}>
      Place data ©{" "}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="underline hover:text-gold-soft">
        OpenStreetMap contributors
      </a>
      . Photos from Wikimedia Commons are credited on each image.
    </p>
  );
}