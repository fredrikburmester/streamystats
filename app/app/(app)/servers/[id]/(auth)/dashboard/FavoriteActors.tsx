import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Server } from "@/lib/db";
import Image from "next/image";

type Actor = {
  name: string;
  role: string;
  count: number;
  items: string[];
  jellyfin_id: string;
  image_tag?: string;
};

interface Props {
  data: Actor[];
  server: Server;
}

export const FavoriteActors = ({ data, server }: Props) => {
  if (!data || data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Your Favorite Actors</CardTitle>
          <CardDescription>
            Watch more movies to see your favorite actors
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const getActorImageUrl = (jellyfin_id: string, image_tag?: string) => {
    if (!image_tag) return null;

    return `${server.url}/Items/${jellyfin_id}/Images/Primary?tag=${image_tag}`;
  };

  return (
    <Card className="flex-1">
      <CardHeader className="p-4 sm:p-6">
        <CardTitle className="text-lg sm:text-xl">
          Your Favorite Actors
        </CardTitle>
        <CardDescription className="text-xs sm:text-sm">
          Based on your movie watch history
        </CardDescription>
      </CardHeader>
      <CardContent className="p-3 sm:p-6 pt-0">
        <div className="flex flex-col gap-4">
          {data.map((actor, index) => (
            <div key={actor.jellyfin_id} className="flex items-center gap-3">
              <div className="font-bold text-xl sm:text-2xl text-muted-foreground">
                #{index + 1}
              </div>
              <div className="relative h-12 w-12 rounded-full overflow-hidden bg-muted">
                {actor.image_tag ? (
                  <Image
                    src={
                      getActorImageUrl(actor.jellyfin_id, actor.image_tag) || ""
                    }
                    alt={actor.name}
                    fill
                    className="object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xl">
                    {actor.name.charAt(0)}
                  </div>
                )}
              </div>
              <div className="flex-1">
                <div className="font-medium">{actor.name}</div>
                <div className="text-xs text-muted-foreground">
                  Appeared in {actor.count}{" "}
                  {actor.count === 1 ? "movie" : "movies"} you watched
                </div>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

export default FavoriteActors;
