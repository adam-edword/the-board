import { notFound, redirect } from "next/navigation";
import { getMe, getSeasons } from "@/lib/data";
import { getSeasonResults } from "@/lib/season-results";
import { SeasonScreen } from "./season-screen";

// the end-of-season screen: the podium, both champions with their trophies,
// your own season, and the awards. admins can look early with ?preview=1.

export default async function SeasonPage(props: PageProps<"/season/[year]">) {
  const me = await getMe();
  if (!me) redirect("/login");
  if (!me.approved) redirect("/");
  const { year } = await props.params;
  const { preview } = await props.searchParams;
  const season = Number(year);
  const seasons = await getSeasons();
  if (!Number.isInteger(season) || !seasons.includes(season)) notFound();

  const results = await getSeasonResults(season, me.id, seasons[0]);
  if (!results) notFound();
  const previewing = !results.final && me.is_admin && preview === "1";
  if (!results.final && !previewing) redirect("/standings");

  return <SeasonScreen results={results} season={season} previewing={previewing} />;
}
