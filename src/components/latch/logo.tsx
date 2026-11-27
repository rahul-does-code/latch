import { cn } from "@/lib/cn";

export function LatchMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={cn(className)} aria-hidden="true">
      <rect width="512" height="512" rx="104" fill="#0d0d0b" />
      <rect x="69" y="211" width="241" height="92" rx="46" fill="#e8b44a" />
      <rect x="352" y="131" width="80" height="256" rx="24" fill="#f3ece0" />
    </svg>
  );
}
