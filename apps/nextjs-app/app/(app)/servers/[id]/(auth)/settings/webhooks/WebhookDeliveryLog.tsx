"use client";

import type { WebhookDelivery } from "@streamystats/database";
import { Loader, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getWebhookDeliveriesAction } from "./actions";

interface WebhookDeliveryLogProps {
  serverId: number;
  webhookId: number;
}

export function WebhookDeliveryLog({
  serverId,
  webhookId,
}: WebhookDeliveryLogProps) {
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [isPending, startTransition] = useTransition();

  const fetchDeliveries = useCallback(() => {
    startTransition(async () => {
      const result = await getWebhookDeliveriesAction(serverId, webhookId);
      if (result.success && result.data) {
        setDeliveries(result.data);
      }
      setLoaded(true);
    });
  }, [serverId, webhookId]);

  useEffect(() => {
    fetchDeliveries();
  }, [fetchDeliveries]);

  const formatTimestamp = (date: Date) => {
    return new Date(date).toLocaleString();
  };

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">Delivery Log</h4>
        <Button
          variant="ghost"
          size="sm"
          onClick={fetchDeliveries}
          disabled={isPending}
        >
          <RefreshCw
            className={`h-3 w-3 mr-1 ${isPending ? "animate-spin" : ""}`}
          />
          Refresh
        </Button>
      </div>

      {deliveries.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4 text-center">
          No deliveries yet.
        </p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Timestamp</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Error</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.map((delivery) => (
                <TableRow key={delivery.id}>
                  <TableCell className="text-xs">
                    {formatTimestamp(delivery.createdAt)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={delivery.success ? "default" : "destructive"}
                    >
                      {delivery.success ? "Success" : "Failed"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs font-mono">
                    {delivery.statusCode ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                    {delivery.error ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
