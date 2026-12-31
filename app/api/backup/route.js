import { NextResponse } from "next/server";
import { verifySession } from "@/lib/auth";
import { createBackup } from "@/lib/backupService";
import fs from "fs/promises";
import { cookies } from "next/headers";

export async function POST() {
  try {
    // Backups contain the full DB dump and camera images, so this endpoint
    // requires a real session even though middleware.js's IP whitelist
    // bypass would otherwise allow it through.
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get("session");
    const sessionId = sessionCookie?.value;

    if (!sessionId) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      );
    }

    const isValidSession = await verifySession(sessionId);
    if (!isValidSession) {
      return NextResponse.json({ error: "Invalid session" }, { status: 401 });
    }

    const { filename, path: archivePath } = await createBackup();
    const data = await fs.readFile(archivePath);

    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Backup error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "Backup failed" },
      { status: 500 }
    );
  }
}
