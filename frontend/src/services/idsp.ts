export const indexURL="https://idsp.mohfw.gov.in/index4.php?lang=1&level=0&lid=3689&linkid=406";
export type Bulletin={year:number;week:number;url:string};
export function bulletins(html:string){
  const found=new Map<string,Bulletin>();
  for(const row of html.split(/<tr\b/i).slice(1)){
    const cells=row.split(/<\/tr>/i)[0];
    const year=Number(cells.replace(/<[^>]+>/g," ").match(/\b20\d{2}\b/)?.[0]);
    if(!year || year>new Date().getFullYear())continue;
    for(const m of cells.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
      const label=m[2].replace(/<[^>]*>/g,"").replace(/&nbsp;/g," ").trim();
      const week=Number(label.match(/^(?:week\s*)?(\d{1,2})(?:st|nd|rd|th)?\b/i)?.[1]);
      if(!week || week>53)continue;
      try{
        const url=new URL(m[1].replace(/&amp;/g,"&"),indexURL);
        if(url.hostname!=="idsp.mohfw.gov.in" || !/^https?:$/.test(url.protocol) || url.port || url.username || url.password || !url.pathname.toLowerCase().endsWith(".pdf"))continue;
        url.protocol="https:";
        found.set(year+"-"+week,{year,week,url:url.href});
      }catch{continue}
    }
  }
  return [...found.values()].sort((a,b)=>b.year-a.year || b.week-a.week);
}
