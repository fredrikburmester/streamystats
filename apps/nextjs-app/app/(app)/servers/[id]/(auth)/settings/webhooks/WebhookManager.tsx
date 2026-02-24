"use client";

import type { Webhook } from "@streamystats/database";
import {
  ExternalLink,
  Loader,
  MoreHorizontal,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  deleteWebhookAction,
  testWebhookAction,
  updateWebhookAction,
} from "./actions";
import { WebhookDeliveryLog } from "./WebhookDeliveryLog";
import { WebhookFormDialog } from "./WebhookFormDialog";

interface WebhookManagerProps {
  serverId: number;
  initialWebhooks: Webhook[];
}

export function WebhookManager({
  serverId,
  initialWebhooks,
}: WebhookManagerProps) {
  const [webhooks, setWebhooks] = useState<Webhook[]>(initialWebhooks);
  const [editingWebhook, setEditingWebhook] = useState<Webhook | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deliveryWebhookId, setDeliveryWebhookId] = useState<number | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();

  const handleToggleEnabled = (webhook: Webhook) => {
    const newEnabled = !webhook.enabled;
    setWebhooks((prev) =>
      prev.map((w) =>
        w.id === webhook.id ? { ...w, enabled: newEnabled } : w,
      ),
    );

    startTransition(async () => {
      const result = await updateWebhookAction(serverId, webhook.id, {
        enabled: newEnabled,
      });
      if (result.success && result.data) {
        const updated = result.data;
        setWebhooks((prev) =>
          prev.map((w) => (w.id === webhook.id ? updated : w)),
        );
        toast.success(newEnabled ? "Webhook enabled" : "Webhook disabled");
      } else {
        setWebhooks((prev) =>
          prev.map((w) =>
            w.id === webhook.id ? { ...w, enabled: !newEnabled } : w,
          ),
        );
        toast.error(result.message);
      }
    });
  };

  const handleDelete = (webhook: Webhook) => {
    startTransition(async () => {
      const result = await deleteWebhookAction(serverId, webhook.id);
      if (result.success) {
        setWebhooks((prev) => prev.filter((w) => w.id !== webhook.id));
        toast.success("Webhook deleted");
      } else {
        toast.error(result.message);
      }
    });
  };

  const handleTest = (webhook: Webhook) => {
    startTransition(async () => {
      const result = await testWebhookAction(serverId, webhook.id);
      if (result.success) {
        toast.success(result.message);
      } else {
        toast.error(result.message);
      }
    });
  };

  const handleCreated = (webhook: Webhook) => {
    setWebhooks((prev) => [webhook, ...prev]);
  };

  const handleUpdated = (webhook: Webhook) => {
    setWebhooks((prev) => prev.map((w) => (w.id === webhook.id ? webhook : w)));
  };

  const truncateUrl = (url: string, maxLength = 50) => {
    if (url.length <= maxLength) return url;
    return `${url.slice(0, maxLength)}...`;
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          onClick={() => {
            setEditingWebhook(null);
            setDialogOpen(true);
          }}
        >
          <Plus className="h-4 w-4 mr-2" />
          Add Webhook
        </Button>
      </div>

      {webhooks.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <p className="text-muted-foreground mb-4">No webhooks configured</p>
            <Button
              variant="outline"
              onClick={() => {
                setEditingWebhook(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="h-4 w-4 mr-2" />
              Create your first webhook
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {webhooks.map((webhook) => (
            <Card key={webhook.id}>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <Switch
                      checked={webhook.enabled}
                      onCheckedChange={() => handleToggleEnabled(webhook)}
                      disabled={isPending}
                    />
                    <div className="min-w-0">
                      <CardTitle className="text-base">
                        {webhook.name}
                      </CardTitle>
                      <CardDescription className="flex items-center gap-1.5 mt-1">
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {truncateUrl(webhook.url)}
                        </span>
                      </CardDescription>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{webhook.triggerType}</Badge>
                    {webhook.triggerConditions &&
                      typeof webhook.triggerConditions === "object" &&
                      "percentThreshold" in webhook.triggerConditions && (
                        <Badge variant="outline">
                          {String(
                            (
                              webhook.triggerConditions as Record<
                                string,
                                unknown
                              >
                            ).percentThreshold,
                          )}
                          %
                        </Badge>
                      )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => {
                            setEditingWebhook(webhook);
                            setDialogOpen(true);
                          }}
                        >
                          <Pencil className="h-4 w-4 mr-2" />
                          Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleTest(webhook)}
                          disabled={isPending}
                        >
                          {isPending ? (
                            <Loader className="h-4 w-4 mr-2 animate-spin" />
                          ) : (
                            <Send className="h-4 w-4 mr-2" />
                          )}
                          Send Test
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            setDeliveryWebhookId(
                              deliveryWebhookId === webhook.id
                                ? null
                                : webhook.id,
                            )
                          }
                        >
                          <ExternalLink className="h-4 w-4 mr-2" />
                          {deliveryWebhookId === webhook.id
                            ? "Hide Deliveries"
                            : "View Deliveries"}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => handleDelete(webhook)}
                          disabled={isPending}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="h-4 w-4 mr-2" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </CardHeader>
              {deliveryWebhookId === webhook.id && (
                <CardContent className="pt-0">
                  <WebhookDeliveryLog
                    serverId={serverId}
                    webhookId={webhook.id}
                  />
                </CardContent>
              )}
            </Card>
          ))}
        </div>
      )}

      <WebhookFormDialog
        serverId={serverId}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        webhook={editingWebhook}
        onCreated={handleCreated}
        onUpdated={handleUpdated}
      />
    </div>
  );
}
