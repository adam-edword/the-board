import { NextResponse, type NextRequest } from "next/server";
import { runAiPlayer } from "@/lib/ai-player";
import { runSlatePicker } from "@/lib/slate-picker";
import { runRecapPoster } from "@/lib/recap-poster";
import { runPickReminder } from "@/lib/pick-reminder";
import { runOutbox } from "@/lib/outbox";
import { checkHealth, errorText } from "@/lib/alerts";
import { runChampionRaces } from "@/lib/champions";

// trigger for a scheduled task: curl -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/ai-player
// posts finished weeks' recaps, queued messages and pick reminders, then runs
// the commissioner and claude's picks, then checks the board's health (alerts).
// board page loads kick the jobs off too, this just makes them reliable.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const run = async (name: string, job: () => Promise<Record<string, unknown>>) => {
    try {
      return await job();
    } catch (e) {
      console.error(`${name} failed`, e);
      return { error: errorText(e) };
    }
  };
  const results = {
    recap: await run("recap post", runRecapPoster),
    outbox: await run("outbox", runOutbox),
    reminder: await run("pick reminder", runPickReminder),
    slate: await run("slate picker", runSlatePicker),
    player: await run("ai player", runAiPlayer),
    champions: await run("champion picks", runChampionRaces),
  };
  await checkHealth(results).catch((e) => console.error("health check failed", e));
  return NextResponse.json(results);
}
