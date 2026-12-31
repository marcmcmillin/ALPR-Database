import { NextResponse } from "next/server";
import fileStorage from "@/lib/fileStorage";
import path from "path";
import { verifyImageToken } from "@/lib/imageLinks";

export async function GET(request, { params }) {
  try {
    const parameters = await params;
    const [folder, ...rest] = await parameters.path;
    const filename = rest.join("/");
    const relativePath = path.join(folder, filename);

    const { searchParams } = new URL(request.url);
    const token = searchParams.get("token");
    const exp = searchParams.get("exp");
    if (token || exp) {
      const valid = await verifyImageToken(relativePath, token, exp);
      if (!valid) {
        return new NextResponse(null, { status: 403 });
      }
    }

    const imageData = await fileStorage.getImage(relativePath);

    if (!imageData) {
      return new NextResponse(null, { status: 404 });
    }

    const headers = new Headers();
    headers.set("Content-Type", "image/jpeg");
    headers.set("Cache-Control", "public, max-age=60");

    return new NextResponse(imageData, {
      status: 200,
      headers,
    });
  } catch (error) {
    console.error("Error serving image:", error);
    return new NextResponse(null, { status: 500 });
  }
}
