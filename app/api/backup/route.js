import { NextResponse } from "next/server";
import { verifySession } from "@/lib/auth";
import { createBackup } from "@/lib/backupService";
import fs from "fs";
import fsPromises from "fs/promises";
import { Readable } from "stream";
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
    const stat = await fsPromises.stat(archivePath);

    return new NextResponse(Readable.toWeb(fs.createReadStream(archivePath)), {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(stat.size),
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
