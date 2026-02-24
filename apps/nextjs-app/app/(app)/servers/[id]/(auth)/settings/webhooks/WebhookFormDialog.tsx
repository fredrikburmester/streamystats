"use client";

import type { Webhook } from "@streamystats/database";
import { Loader, Plus, X } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { createWebhookAction, updateWebhookAction } from "./actions";

interface WebhookFormDialogProps {
  serverId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  webhook: Webhook | null;
  onCreated: (webhook: Webhook) => void;
  onUpdated: (webhook: Webhook) => void;
}

interface HeaderEntry {
  key: string;
  value: string;
}

export function WebhookFormDialog({
  serverId,
  open,
  onOpenChange,
  webhook,
  onCreated,
  onUpdated,
}: WebhookFormDialogProps) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [triggerType, setTriggerType] = useState("playback_progress");
  const [percentThreshold, setPercentThreshold] = useState(50);
  const [headers, setHeaders] = useState<HeaderEntry[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [isPending, startTransition] = useTransition();

  const isEditing = webhook !== null;

  useEffect(() => {
    if (open) {
      if (webhook) {
        setName(webhook.name);
        setUrl(webhook.url);
        setTriggerType(webhook.triggerType);
        const conditions = webhook.triggerConditions as Record<
          string,
          unknown
        > | null;
        setPercentThreshold(
          typeof conditions?.percentThreshold === "number"
            ? conditions.percentThreshold
            : 50,
        );
        const h = webhook.headers as Record<string, string> | null;
        setHeaders(
          h ? Object.entries(h).map(([key, value]) => ({ key, value })) : [],
        );
        setEnabled(webhook.enabled);
      } else {
        setName("");
        setUrl("");
        setTriggerType("playback_progress");
        setPercentThreshold(50);
        setHeaders([]);
        setEnabled(true);
      }
    }
  }, [open, webhook]);

  const headersToRecord = (): Record<string, string> => {
    const record: Record<string, string> = {};
    for (const h of headers) {
      if (h.key.trim()) {
        record[h.key.trim()] = h.value;
      }
    }
    return record;
  };

  const handleSubmit = () => {
    startTransition(async () => {
      const data = {
        name,
        url,
        triggerType,
        triggerConditions: { percentThreshold },
        headers: headersToRecord(),
        enabled,
      };

      if (isEditing) {
        const result = await updateWebhookAction(serverId, webhook.id, data);
        if (result.success && result.data) {
          onUpdated(result.data);
          onOpenChange(false);
          toast.success("Webhook updated");
        } else {
          toast.error(result.message);
        }
      } else {
        const result = await createWebhookAction(serverId, data);
        if (result.success && result.data) {
          onCreated(result.data);
          onOpenChange(false);
          toast.success("Webhook created");
        } else {
          toast.error(result.message);
        }
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? "Edit Webhook" : "Create Webhook"}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? "Update the webhook configuration."
              : "Configure a new webhook to receive event notifications."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="webhook-name">Name</Label>
            <Input
              id="webhook-name"
              placeholder="My webhook"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="webhook-url">URL</Label>
            <Input
              id="webhook-url"
              placeholder="https://example.com/webhook"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="webhook-trigger">Trigger Type</Label>
            <Select value={triggerType} onValueChange={setTriggerType}>
              <SelectTrigger id="webhook-trigger">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="playback_progress">
                  Playback Progress
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {triggerType === "playback_progress" && (
            <div className="space-y-2">
              <Label htmlFor="webhook-threshold">Percent Threshold</Label>
              <Input
                id="webhook-threshold"
                type="number"
                min={1}
                max={100}
                value={percentThreshold}
                onChange={(e) =>
                  setPercentThreshold(Number.parseInt(e.target.value, 10) || 50)
                }
              />
              <p className="text-xs text-muted-foreground">
                Fire when playback reaches this percentage (1-100).
              </p>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Custom Headers</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setHeaders([...headers, { key: "", value: "" }])}
              >
                <Plus className="h-3 w-3 mr-1" />
                Add
              </Button>
            </div>
            {headers.map((header, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  placeholder="Header name"
                  value={header.key}
                  onChange={(e) => {
                    const updated = [...headers];
                    updated[index] = { ...header, key: e.target.value };
                    setHeaders(updated);
                  }}
                  className="flex-1"
                />
                <Input
                  placeholder="Value"
                  value={header.value}
                  onChange={(e) => {
                    const updated = [...headers];
                    updated[index] = { ...header, value: e.target.value };
                    setHeaders(updated);
                  }}
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  onClick={() =>
                    setHeaders(headers.filter((_, i) => i !== index))
                  }
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between">
            <Label htmlFor="webhook-enabled">Enabled</Label>
            <Switch
              id="webhook-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isPending || !name || !url}>
            {isPending ? (
              <Loader className="h-4 w-4 mr-2 animate-spin" />
            ) : null}
            {isEditing ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
