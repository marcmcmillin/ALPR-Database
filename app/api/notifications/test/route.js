import {
  sendPushoverNotification,
  sendGotifyNotification,
  sendNtfyNotification,
} from "@/lib/notifications";
import { NextResponse } from "next/server";

const SENDERS = {
  pushover: sendPushoverNotification,
  gotify: sendGotifyNotification,
  ntfy: sendNtfyNotification,
};

export async function POST(request) {
  try {
    const formData = await request.formData();
    const plateNumber = formData.get("plateNumber");
    const channel = formData.get("channel") || "pushover";

    if (!plateNumber) {
      return NextResponse.json(
        { success: false, error: "Plate number is required" },
        { status: 400 }
      );
    }

    const sendNotification = SENDERS[channel];
    if (!sendNotification) {
      return NextResponse.json(
        { success: false, error: `Unknown notification channel: ${channel}` },
        { status: 400 }
      );
    }

    const testMessage = `🔔 TEST NOTIFICATION:\nPlate number ${plateNumber} detected\n\nThis is a test notification sent from the ALPR Database settings panel.`;

    const result = await sendNotification(plateNumber, testMessage);

    if (result.success) {
      return NextResponse.json({
        success: true,
        message: `Test notification sent successfully via ${channel}`,
        data: result.data,
      });
    } else {
      return NextResponse.json(
        {
          success: false,
          error: result.error || "Failed to send test notification",
          details: result.data,
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error("Test notification error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to send test notification",
        details: error.message,
      },
      { status: 500 }
    );
  }
}
