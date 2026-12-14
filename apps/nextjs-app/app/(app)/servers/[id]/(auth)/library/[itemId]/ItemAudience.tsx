import { CheckCircle2, UsersRound } from "lucide-react";
import Link from "next/link";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ItemAudienceMember } from "@/lib/db/item-audience";
import { cn } from "@/lib/utils";
import { getTasteSimilarityBadge } from "./taste-similarity";

export function ItemAudience({
  audience,
  serverId,
}: {
  audience: ItemAudienceMember[];
  serverId: number;
}) {
  if (audience.length === 0) {
    return null;
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <UsersRound className="h-4 w-4" />
          Who would watch this
        </CardTitle>
        <CardDescription>
          Users whose taste profile is closest to this title.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <ol className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {audience.map((member, index) => (
            <li key={member.userId}>
              <Link
                href={`/servers/${serverId}/users/${member.userId}`}
                className="flex items-center gap-3 rounded-md border px-3 py-2 transition-colors hover:bg-muted/50"
              >
                <span className="w-5 text-right text-xs text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                <Avatar className="h-8 w-8">
                  <AvatarFallback className="text-xs bg-primary/10 text-primary">
                    {member.userName.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {member.userName}
                </span>
                {member.hasWatched && (
                  <Badge variant="secondary" className="gap-1 text-xs">
                    <CheckCircle2 className="h-3 w-3" />
                    Watched
                  </Badge>
                )}
                <span
                  className={cn(
                    "w-10 text-right text-sm font-semibold tabular-nums",
                    getTasteSimilarityBadge(member.similarity)?.className,
                  )}
                >
                  {Math.round(member.similarity * 100)}%
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
