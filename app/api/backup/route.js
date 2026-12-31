import { NextResponse } from "next/server";
import { createBackup } from "@/lib/backupService";
import fs from "fs/promises";

export async function POST() {
  try {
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
