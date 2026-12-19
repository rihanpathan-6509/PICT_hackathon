// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Space, type Context } from "@/store/view";
import { Replay } from "@/layouts/Shell";

afterEach(cleanup);
function show(role:string,date="2024-10-21",interactive=true) {
  const choose=vi.fn();
  const run={simulation_run_id:"sim_001",interactive,start_date:"2024-10-21",end_date:"2024-10-22"};
  const value={choose,user:{role},runs:[run],mock:false,busy:false,
    s:{run:"sim_001",date,asOf:date+"T18:29:59Z",rows:[]}} as unknown as Context;
  render(<Space.Provider value={value}><Replay/></Space.Provider>);
  return {run,choose};
}
it("allows only a single forward reporting step",()=>{
  const {run,choose}=show("state_admin");
  expect(screen.queryByLabelText("Previous day")).toBeNull();
  expect(screen.queryByLabelText("Play")).toBeNull();
  fireEvent.click(screen.getByLabelText("Next day"));
  expect(choose).toHaveBeenCalledWith(run,"2024-10-22");
});
it("disables advancing after the reporting deadline",()=>{
  show("state_admin","2024-10-22");
  expect((screen.getByText("Replay complete") as HTMLButtonElement).disabled).toBe(true);
});
it("keeps analysts in read-only mode",()=>{
  show("analyst");
  expect(screen.queryByLabelText("Next day")).toBeNull();
  expect((screen.getByLabelText("Replay date") as HTMLInputElement).readOnly).toBe(true);
});
it("retains playback for noninteractive runs",()=>{
  show("state_admin","2024-10-21",false);
  expect(screen.getByLabelText("Play")).toBeTruthy();
});

it("reads published days and returns to the live date without advancing the replay", () => {
  const browseDate = vi.fn(), choose = vi.fn();
  const run = {simulation_run_id:"sim_001", interactive:true, start_date:"2024-10-21",
    end_date:"2024-10-28", current_as_of_timestamp:"2024-10-24T18:29:59Z"};
  const value = {choose, browseDate, viewingHistory:true, user:{role:"state_admin"},
    runs:[run], mock:false, busy:false, s:{run:"sim_001", date:"2024-10-23", asOf:"2024-10-23T18:29:59Z", rows:[]}} as unknown as Context;
  render(<Space.Provider value={value}><Replay/></Space.Provider>);
  fireEvent.click(screen.getByLabelText("Previous day"));
  expect(browseDate).toHaveBeenLastCalledWith("2024-10-22");
  fireEvent.change(screen.getByLabelText("Replay date"), {target:{value:"2024-10-21"}});
  expect(browseDate).toHaveBeenLastCalledWith("2024-10-21");
  fireEvent.click(screen.getByText("Return to latest"));
  expect(browseDate).toHaveBeenLastCalledWith("2024-10-24");
  expect(screen.queryByLabelText("Next day")).toBeNull();
  expect(choose).not.toHaveBeenCalled();
});
