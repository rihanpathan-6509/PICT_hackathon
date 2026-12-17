export const whoURL = "https://www.who.int/api/news/diseaseoutbreaknews?$orderby=PublicationDateAndTime%20desc&$top=10&$select=Id,Title,OverrideTitle,UseOverrideTitle,PublicationDateAndTime,UrlName";
export const whoIndex = "https://www.who.int/emergencies/disease-outbreak-news";
type Item = { title: string; date: string; href: string };
export function parseWHO(payload: unknown, now = Date.now()): Item[] {
  const rows = (payload as {value?:unknown})?.value;
  if (!Array.isArray(rows)) throw Error("Missing WHO report list");
  const items = new Map<string,Item>();
  for (const r of rows) {
    const title = (r?.UseOverrideTitle && r.OverrideTitle) || r?.Title;
    const slug = r?.UrlName;
    const time = Date.parse(r?.PublicationDateAndTime);
    if (typeof title !== "string" || !title.trim() || typeof slug !== "string" ||
        !/^[a-z0-9][a-z0-9_.-]*$/i.test(slug) || !Number.isFinite(time) || time>now) continue;
    const date = new Date(time).toISOString().slice(0,10);
    if (!items.has(slug) || items.get(slug)!.date < date)
      items.set(slug,{title:title.trim(),date,href:whoIndex+"/item/"+slug});
  }
  if (!items.size && rows.length) throw Error("Invalid WHO reports");
  return [...items.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
}
