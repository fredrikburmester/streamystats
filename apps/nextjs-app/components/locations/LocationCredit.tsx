import { cn } from "@/lib/utils";

// DB-IP's licence (CC BY 4.0) asks for this link on pages that show its data.
export function LocationCredit({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      <a
        href="https://db-ip.com"
        target="_blank"
        rel="noopener noreferrer"
        className="hover:underline"
      >
        IP Geolocation by DB-IP
      </a>
    </p>
  );
}
