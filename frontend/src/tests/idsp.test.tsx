// @vitest-environment jsdom
import {it,expect,vi} from "vitest";
import {render,screen,fireEvent} from "@testing-library/react";
import {QueryClientProvider,QueryClient} from "@tanstack/react-query";
import {Idsp} from "../components/Idsp";
import {bulletins} from "../services/idsp";
import archive from "../services/idspArchive.json";
it("retains unique records",()=>{
 expect(new Set(archive.map(r=>r.id)).size).toBe(293);
 expect(new Set(archive.map(r=>r.district)).size).toBe(31);
});
it("accepts official PDFs only and sorts by reporting week",()=>{
 const links=bulletins('<tr><td>2025</td><td><a href="/a.pdf">1<sup>st</sup></a><a href="https://other.org/a.pdf">52nd</a><a href="/b.pdf">41st</a></td></tr>');
 expect(links.map(x=>x.week)).toEqual([41,1]);
 expect(links[0].url).toBe("https://idsp.mohfw.gov.in/b.pdf");
});
it("keeps archive filters available offline",()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>{throw Error()}));
 try{
 render(<QueryClientProvider client={new QueryClient()}><Idsp/></QueryClientProvider>);
 expect(screen.getByText(/293 outbreak records/)).toBeTruthy();
 fireEvent.change(screen.getByLabelText("Archive year"),{target:{value:"2025"}});
 expect(screen.getByText(/13 outbreak records/)).toBeTruthy();
 fireEvent.change(screen.getByLabelText("Archive district"),{target:{value:"Thane"}});
 expect(screen.getByText(new RegExp("^"+archive.filter(r=>r.year===2025&&r.district==="Thane").length+" outbreak records"))).toBeTruthy();
 }finally{vi.unstubAllGlobals()}
});
