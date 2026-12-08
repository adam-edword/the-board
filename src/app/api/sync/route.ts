import { NextResponse, type NextRequest } from "next/server";
import { syncScores } from "@/lib/sync";
import { checkHealth, errorText } from "@/lib/alerts";

// scheduled task trigger: curl -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/sync
// scores also sync whenever someone opens the board, this keeps them going
// when nobody does, and raises an alert when espn stops answering.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let sync: Record<string, unknown>;
  try {
    sync = await syncScores({ force: true });
  } catch (e) {
    sync = { updated: 0, of: 1, error: errorText(e) };
  }
  await checkHealth({ sync }).catch((e) => console.error("health check failed", e));
  return NextResponse.json(sync);
}
