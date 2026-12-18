// @vitest-environment jsdom
import {it,expect,vi} from "vitest";
import {readFileSync} from "node:fs";
import {render,fireEvent,screen} from "@testing-library/react";
import {MemoryRouter} from "react-router-dom";
import {Space,useView,type Context} from "@/store/view";
import {Alerts} from "@/pages/Command";
import type {Alert} from "@/model";

it.skipIf(!process.env.EPIWATCH_ALERT_FIXTURE)("renders live Pulse tiers and opens the correct district on every click",()=>{
  const snapshot=JSON.parse(readFileSync(process.env.EPIWATCH_ALERT_FIXTURE!,"utf8"));
  const requestDistrictDetail=vi.fn();
  const rows=snapshot.rows.map((r:{id:string})=>({...r,name:r.id}));
  const value={s:{...snapshot,issues:[]},rows,requestDistrictDetail} as unknown as Context;
  render(<MemoryRouter><Space.Provider value={value}><Alerts pulseOnly /></Space.Provider></MemoryRouter>);
  expect(screen.getAllByText("High priority")).toHaveLength(2);
  expect(screen.getAllByText("Watchlist")).toHaveLength(4);
  for(const a of snapshot.alerts as Alert[]){
    const button=screen.getByText(a.district_id).closest("button")!;
    fireEvent.click(button);
    expect(useView.getState().alert).toBe(a.alert_id);
    expect(requestDistrictDetail).toHaveBeenLastCalledWith(a.district_id);
  }
});
