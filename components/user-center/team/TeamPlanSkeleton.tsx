/** Upstream `Wa`: the plan slab placeholder while `mySub` is loading. */
export default function TeamPlanSkeleton() {
  return (
    <div className="pg-slab overflow-hidden rounded-2xl">
      <div className="animate-pulse border-b border-foreground/8 p-6">
        <div className="h-6 w-48 rounded-md bg-foreground/8" />
        <div className="mt-3 h-4 w-64 max-w-full rounded-md bg-foreground/5" />
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_item, index) => (
          <div key={index} className="animate-pulse border-r border-foreground/8 p-5 last:border-r-0">
            <div className="h-3 w-16 rounded-tight bg-foreground/5" />
            <div className="mt-3 h-7 w-24 rounded-tight bg-foreground/8" />
          </div>
        ))}
      </div>
    </div>
  );
}
