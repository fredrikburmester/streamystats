"use client";

import { BellOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { updateHideUpdateNotificationsAction } from "../actions";

interface UpdateNotificationSettingProps {
  serverId: number;
  currentValue: boolean;
}

export function UpdateNotificationSetting({
  serverId,
  currentValue,
}: UpdateNotificationSettingProps) {
  const [hidden, setHidden] = useState(currentValue);
  const [loading, setLoading] = useState(false);

  const handleToggle = async (checked: boolean) => {
    setHidden(checked);
    setLoading(true);
    try {
      const result = await updateHideUpdateNotificationsAction(
        serverId,
        checked,
      );
      if (result.success) {
        toast.success(result.message);
      } else {
        setHidden(!checked);
        toast.error(result.message);
      }
    } catch {
      setHidden(!checked);
      toast.error("Failed to update notification setting");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellOff className="h-5 w-5" />
          Update Notifications
        </CardTitle>
        <CardDescription>
          Control whether update notifications are shown to admins for this
          server.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-3">
          <Switch
            id="hide-update-notifications"
            checked={hidden}
            onCheckedChange={handleToggle}
            disabled={loading}
          />
          <Label htmlFor="hide-update-notifications">
            Hide update notifications
          </Label>
        </div>
      </CardContent>
    </Card>
  );
}
