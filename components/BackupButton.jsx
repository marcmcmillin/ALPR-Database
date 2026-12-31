"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export default function BackupButton() {
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");

  const handleBackup = async () => {
    setIsRunning(true);
    setError("");
    try {
      const response = await fetch("/api/backup", { method: "POST" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Backup failed");
      }

      const disposition = response.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="(.+)"/);
      const filename = match ? match[1] : "alpr-backup.tar.gz";

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button type="button" onClick={handleBackup} disabled={isRunning}>
        {isRunning ? "Creating backup..." : "Backup Now"}
      </Button>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
