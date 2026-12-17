import { useQuery } from "@tanstack/react-query";
import { Panel } from "./Common";
import { parseWHO, whoIndex, whoURL } from "@/services/who";

export function WhoNews() {
  const feed = useQuery({
    queryKey:["who-don"], staleTime:3600000, refetchInterval:3600000, retry:1,
    queryFn:async ({signal})=>{
      const res=await fetch(import.meta.env.DEV ? "/who-reports" : whoURL,
        {signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),credentials:"omit",referrerPolicy:"no-referrer"});
      if (!res.ok) throw Error("WHO unavailable");
      return parseWHO(await res.json());
    }
  });
  return <Panel title="WHO Disease Outbreak News" action={<a href={whoIndex} target="_blank" rel="noreferrer">View all ↗</a>}>
    <small>Global reports from WHO · Separate from district alerts and risk scores</small>
    {feed.isPending && <p role="status">Checking WHO reports…</p>}
    {feed.isError && <p role="status">{feed.data ? "Refresh failed. Showing cached reports." : "Reports unavailable."} <button onClick={()=>feed.refetch()}>Retry</button></p>}
    {feed.data?.length===0 && <p>No reports returned.</p>}
    {feed.data?.map(item=><div key={item.href} style={{padding:"10px 0",borderBottom:"1px solid #87939f33"}}>
      <time dateTime={item.date} style={{display:"inline-block",minWidth:110,fontSize:13}}>{item.date}</time>
      <a style={{textDecoration:"underline"}} href={item.href} target="_blank" rel="noreferrer">{item.title} ↗</a>
    </div>)}
    {feed.data && <small>Last checked {new Date(feed.dataUpdatedAt).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})} IST</small>}
  </Panel>;
}
