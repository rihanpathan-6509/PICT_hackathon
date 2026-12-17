// @vitest-environment jsdom
import {it,expect,vi} from "vitest";
import {render,screen} from "@testing-library/react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {parseWHO} from "../services/who";
import {WhoNews} from "../components/WhoNews";
const value=[
 {Title:"Indonesia",UrlName:"2008_01_21-en",PublicationDateAndTime:"2008-01-21T00:00:00Z"},
 {Title:"China",UrlName:"2013_04_14-en",PublicationDateAndTime:"2013-04-14T00:00:00Z"},
 {Title:"MERS",UseOverrideTitle:true,OverrideTitle:"Saudi Arabia",UrlName:"middle-east-respiratory-syndrome-coronavirus---saudi-arabia",PublicationDate:"2024-02-23T17:30:36Z",PublicationDateAndTime:"2015-01-05T11:00:00Z"}
];
it("uses report dates and removes duplicate items",()=>{
 const list=parseWHO({value:[...value,...value]});
 expect(list.map(i=>i.date)).toEqual(["2015-01-05","2013-04-14","2008-01-21"]);
 expect(list[0].title).toBe("Saudi Arabia");
});
it("rejects malformed data and external URL slugs",()=>{
 expect(()=>parseWHO({})).toThrow();
 expect(()=>parseWHO({value:[{...value[0],UrlName:"//other.example"}]})).toThrow();
});
it("renders WHO links from the feed",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({value})})));
 try {
  render(<QueryClientProvider client={new QueryClient()}><WhoNews/></QueryClientProvider>);
  const a=await screen.findByRole("link",{name:/Saudi Arabia/});
  expect(a.getAttribute("href")).toBe("https://www.who.int/emergencies/disease-outbreak-news/item/"+value[2].UrlName);
 } finally {vi.unstubAllGlobals()}
});
