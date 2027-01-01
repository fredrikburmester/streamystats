"use client";

import {
  AlertCircle,
  CheckCircle2,
  HelpCircle,
  Info,
  Loader2,
  Upload,
} from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ImportState } from "@/lib/importPlaybackReporting";
import { findLastPlay, type PlaybackRow } from "@/lib/playbackReportingParsers";
import { TIMEZONE_OPTIONS } from "@/lib/timezone-data";
import { fetch } from "@/lib/utils";

async function upload(
  _previous: ImportState,
  formData: FormData,
): Promise<ImportState> {
  try {
    const response = await fetch(
      `/api/import/playback-reporting?serverId=${formData.get("serverId")}`,
      { method: "POST", body: formData },
    );
    const result: ImportState & { error?: string } = await response.json();
    return result.type
      ? result
      : { type: "error", message: result.error ?? "Import failed" };
  } catch (error) {
    return {
      type: "error",
      message: error instanceof Error ? error.message : "Upload failed",
    };
  }
}

function getTimeZoneOptions(): { value: string; label: string }[] {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return TIMEZONE_OPTIONS.some((option) => option.value === own)
    ? [...TIMEZONE_OPTIONS]
    : [{ value: own, label: own }, ...TIMEZONE_OPTIONS];
}

// Form submit button with loading state
function SubmitButton({
  isReady,
  disabled,
}: {
  isReady: boolean;
  disabled?: boolean;
}) {
  const { pending } = useFormStatus();

  return (
    <Button
      type="submit"
      disabled={pending || !isReady || disabled}
      className="w-full"
    >
      {pending ? (
        <>
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Uploading...
        </>
      ) : (
        <>
          <Upload className="mr-2 h-4 w-4" />
          Upload and Import
        </>
      )}
    </Button>
  );
}

interface PlaybackReportingImportProps {
  serverId: number;
  lastSyncCompleted: Date | null;
}

export default function PlaybackReportingImport({
  serverId,
  lastSyncCompleted,
}: PlaybackReportingImportProps) {
  const hasCompletedInitialSync = lastSyncCompleted !== null;
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [lastPlay, setLastPlay] = useState<PlaybackRow | null>(null);
  // Not filled in from the display timezone: Jellyfin in Docker often runs on
  // UTC, wherever its users are, and a wrong zone shifts every play.
  const [timeZone, setTimeZone] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [state, formAction] = useActionState(upload, {
    type: null,
    message: "",
  } as ImportState);

  // The file can be large and is in order of time, so its end is enough
  useEffect(() => {
    let current = true;
    setLastPlay(null);
    selectedFile
      ?.slice(-20_000)
      .text()
      .then((text) => {
        if (current) setLastPlay(findLastPlay(text));
      })
      // Only a hint is missing then; the import reports a file it can't read
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [selectedFile]);

  // Handle file selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      if (
        file.type === "application/json" ||
        file.name.endsWith(".json") ||
        file.type === "text/tab-separated-values" ||
        file.name.endsWith(".tsv") ||
        file.name.endsWith(".txt")
      ) {
        setSelectedFile(file);
      } else {
        setSelectedFile(null);
        // Reset the file input
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    } else {
      setSelectedFile(null);
    }
  };

  // Reset the form after a successful upload
  useEffect(() => {
    if (state.type === "success" && fileInputRef.current) {
      setSelectedFile(null);
      fileInputRef.current.value = "";
    }
  }, [state]);

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle className="text-xl">
          Import from Playback Reporting
        </CardTitle>
        <CardDescription>
          Import your playback history from a Playback Reporting export file
          (JSON or TSV format). Sessions will be imported even if some user or
          item data is missing.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-6">
          {/* Hidden input for server ID */}
          <input type="hidden" name="serverId" value={serverId} />
          <input type="hidden" name="timeZone" value={timeZone} />

          <div className="space-y-2">
            <label
              htmlFor="playback-reporting-file"
              className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
            >
              Playback Reporting Export File
            </label>
            <Input
              ref={fileInputRef}
              id="playback-reporting-file"
              name="file"
              type="file"
              accept=".json,application/json,.tsv,text/tab-separated-values,.txt"
              onChange={handleFileChange}
              className="cursor-pointer"
              disabled={!hasCompletedInitialSync}
            />
            {selectedFile && (
              <p className="text-sm text-muted-foreground">
                Selected: {selectedFile.name} (
                {(selectedFile.size / 1024 / 1024).toFixed(2)} MB)
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label
              htmlFor="playback-reporting-time-zone"
              className="text-sm font-medium leading-none"
            >
              Time zone Jellyfin runs in
            </label>
            <Select
              value={timeZone}
              onValueChange={(value) => {
                // React resets the form after each upload, which arrives as ""
                if (value) setTimeZone(value);
              }}
            >
              <SelectTrigger id="playback-reporting-time-zone">
                <SelectValue placeholder="Select time zone" />
              </SelectTrigger>
              <SelectContent>
                {getTimeZoneOptions().map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {lastPlay && (
              <p className="text-sm">
                Last play in the file: {lastPlay.itemName},{" "}
                {lastPlay.timestampRaw.slice(0, 16)}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              The export has times without a time zone. If the time of the last
              play is right for where you are, select your own time zone. If it
              is off by a few hours, Jellyfin probably runs on UTC, as it often
              does in Docker.
            </p>
          </div>

          {state?.type && (
            <Alert
              variant={state.type === "error" ? "destructive" : "default"}
              className={
                state.type === "success"
                  ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-800"
                  : ""
              }
            >
              {state.type === "success" && (
                <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
              )}
              {state.type === "error" && <AlertCircle className="h-4 w-4" />}
              {state.type === "info" && <Info className="h-4 w-4" />}
              <AlertTitle
                className={
                  state.type === "success"
                    ? "text-green-700 dark:text-green-300"
                    : undefined
                }
              >
                {state.type === "success" && "Success"}
                {state.type === "error" && "Error"}
                {state.type === "info" && "Information"}
              </AlertTitle>
              <AlertDescription
                className={
                  state.type === "success"
                    ? "text-green-600 dark:text-green-400"
                    : undefined
                }
              >
                {state.message}
                {state.type === "success" &&
                  state.importedCount !== undefined &&
                  state.totalCount !== undefined && (
                    <div className="mt-2 text-sm space-y-2">
                      {!!state.existingCount && (
                        <p>
                          {state.existingCount} were imported before and stay as
                          they are, times included.
                        </p>
                      )}
                      {!!(state.skippedCount || state.errorCount) && (
                        <p className="text-orange-600 dark:text-orange-400">
                          {state.skippedCount || 0} skipped,{" "}
                          {state.errorCount || 0} failed.
                        </p>
                      )}
                      {state.errors && state.errors.length > 0 && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                            Show details ({state.errors.length} issues
                            {state.errors.length === 50
                              ? ", showing first 50"
                              : ""}
                            )
                          </summary>
                          <ul className="mt-2 max-h-48 overflow-y-auto text-xs space-y-1 bg-muted/50 p-2 rounded">
                            {state.errors.map((err, i) => (
                              <li key={i} className="text-muted-foreground">
                                <span className="font-medium text-foreground">
                                  {err.reason}
                                </span>
                                {err.itemName && (
                                  <span className="ml-1">- {err.itemName}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  )}
              </AlertDescription>
            </Alert>
          )}

          <SubmitButton
            isReady={!!selectedFile && !!timeZone}
            disabled={!hasCompletedInitialSync}
          />
        </form>

        <Dialog>
          <DialogTrigger asChild>
            <Button
              variant="outline"
              className="w-full mt-6 h-auto min-h-10 whitespace-normal"
            >
              <HelpCircle className="mr-2 h-4 w-4" />
              How to export data from Playback Reporting
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                How to export data from Playback Reporting
              </DialogTitle>
              <DialogDescription>
                Follow these steps to export your playback history from Playback
                Reporting
              </DialogDescription>
            </DialogHeader>
            <div className="text-sm text-muted-foreground space-y-2">
              <ol className="list-decimal pl-5 space-y-1.5">
                <li>Open your Jellyfin admin dashboard</li>
                <li>Go to the Playback Reporting plugin settings</li>
                <li>Click on Save Backup Data under the Backup section</li>
                <li>Download the exported file</li>
                <li>Upload it here</li>
              </ol>
            </div>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
