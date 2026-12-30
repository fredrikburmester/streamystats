import { RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface LoadMoreErrorProps {
  isRetrying: boolean;
  onRetry: () => void;
}

export function LoadMoreError({ isRetrying, onRetry }: LoadMoreErrorProps) {
  return (
    <div
      role="status"
      className="flex-shrink-0 w-[152px] sm:w-[184px] flex flex-col items-center justify-center gap-3"
    >
      <p className="text-sm text-muted-foreground">Couldn't load more</p>
      <Button
        variant="outline"
        size="sm"
        onClick={onRetry}
        disabled={isRetrying}
      >
        <RefreshCcw className={isRetrying ? "animate-spin" : undefined} />
        Try Again
      </Button>
    </div>
  );
}
