/**
 * Real browser-to-Express acceptance test. Run against a FRESH disposable
 * backend rehearsal database (run_demo and run_portal). This mutates demo data.
 * Never point this at production. Set EPIWATCH_DEMO_PASSWORD privately.
 */
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { randomUUID } from "node:crypto";

const origin = process.env.EPIWATCH_TEST_ORIGIN || "http://localhost:5173";
const password = process.env.EPIWATCH_DEMO_PASSWORD;
assert(password, "Set EPIWATCH_DEMO_PASSWORD to the private rehearsal password");
assert(["localhost", "127.0.0.1"].includes(new URL(origin).hostname),
  "Use a local disposable demo only");
const browser = await chromium.launch({
  executablePath: process.env.EPIWATCH_CHROMIUM_PATH || undefined,
  args: ["--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [], failedRequests = [];
page.on("pageerror", e => errors.push(e.message));
page.on("response", r => {
  if (r.url().includes("/api/") && r.status() >= 500)
    failedRequests.push([new URL(r.url()).pathname, r.status()]);
});
page.on("dialog", d => d.accept());
page.setDefaultTimeout(25000);
const go = path => page.goto(origin + path);
const nav = label => page.locator(".navigation").getByText(label, { exact: true }).click();
const text = value => page.getByText(value, { exact: true }).first();
const selectRun = async run => {
  await page.getByLabel("Simulation run").selectOption(run);
  await page.getByLabel("Simulation run").waitFor();
  await page.waitForFunction(r => document.querySelector('[aria-label="Simulation run"]')?.value === r, run);
};
async function login(role, customPassword = password) {
  await page.getByLabel("Officer email").fill(role.includes("@") ? role : role+"@demo.invalid");
  await page.getByLabel("Password", {exact:true}).fill(customPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function logout() {
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
}
async function get(path) {
  const res = await page.request.get(origin + "/api/" + path);
  assert.equal(res.status(), 200, path);
  return (await res.json()).data;
}
async function action(path, body, expected = 200) {
  const u = await get("auth/me");
  const res = await page.request.post(origin + "/api/" + path, {
    headers: { Origin: origin, "X-CSRF-Token": u.csrf_token, "Idempotency-Key": randomUUID() },
    data: body,
  });
  assert.equal(res.status(), expected, path);
  return (await res.json()).data;
}
async function countHistory(channel) {
  return (await get("reports/history?simulation_run_id=run_portal&channel="+channel)).length;
}
const pass = msg => console.log("PASS " + msg);
const reportHead = "report_id,revision,facility_id,period_start,period_end,submitted_at,is_nil,staffed_beds,occupied_beds,dengue_occupied_beds,stock_units,physical_beds,operational_beds,available_staff,diagnostic_kits";
try {
  await go("/");
  await login("hospital_reporter");
  await page.getByRole("heading", { name: "Hospital Reporting Portal" }).waitFor();
  await page.locator("tr", { hasText: "DEMO-F01_hospital_2023-09-18" }).getByRole("button", { name: "Submit" }).click();
  for (const [label,value] of [
    [/^Fever visits/i,"145"],[/^Suspected dengue visits/i,"46"],[/^All admissions/i,"15"],[/^Discharges/i,"9"],[/^Outpatient visits/i,"330"],[/^Emergency visits/i,"22"],[/^Dengue admissions/i,"8"],[/^Referrals/i,"2"]
  ]) await page.getByLabel(label).fill(value);
  await page.getByRole("button", { name: "Submit report" }).click();
  await page.getByText(/Accepted · DEMO-F01_hospital_2023-09-18/).waitFor();
  assert.equal(await countHistory("hospital"),1);
  // Only actual API responses are used for write counts, never a simulated handler.
  await page.getByRole("link", { name: "CSV Upload" }).click();
  await page.waitForURL("**/portal/csv");
  await page.reload();
  await page.getByLabel("CSV channel").selectOption("resources");
  await page.getByLabel("CSV filename").fill("resources.csv");
  await page.getByLabel("CSV content").fill(reportHead+"\nDEMO-F01_resources_2023-09-18,1,DEMO-F01,2023-09-18,2023-09-18,2023-09-18T16:00:00Z,false,90,95,12,120,120,100,18,60");
  await page.getByRole("button", { name: /Preview CSV/i }).click();
  await page.getByText(/OCCUPANCY_EXCEEDS_STAFFED/).waitFor();
  assert.equal(await countHistory("resources"),0);
  await page.getByRole("button", { name: /Confirm & submit/i }).click();
  await page.getByText(/Batch confirmed:/).waitFor();
  assert.equal(await countHistory("resources"),1);
  await page.setViewportSize({width:360,height:800});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > document.documentElement.clientWidth + 2),false);
  await page.setViewportSize({width:1440,height:900});
  pass("Hospital clinical report, CSV preview zero writes, confirmation and mobile layout");
  await logout();
  await page.goBack();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();

  await login("laboratory_reporter");
  await page.getByRole("heading", { name: "Laboratory Reporting Portal" }).waitFor();
  await page.locator("tr", {hasText:"DEMO-L01_lab_2023-09-18"}).getByRole("button",{name:"Submit"}).click();
  await page.getByLabel(/^Test order reference/i).fill("ORD-01");
  await page.getByLabel(/^Confirmation event reference/i).fill("EVT-01");
  await page.getByLabel(/^Test type/i).selectOption("mixed");
  for(const [label,value] of [[/^Tests ordered/i,"36"],[/^Tests completed/i,"32"],[/^Pending tests/i,"4"],[/^Valid tests/i,"30"],[/^Positive tests/i,"9"],[/^Negative tests/i,"21"],[/^Invalid tests/i,"1"],[/^Inconclusive tests/i,"1"]]) await page.getByLabel(label).fill(value);
  await page.getByText(/30% \(9 positive \/ 30 valid\)/).waitFor();
  await page.getByRole("button",{name:"Submit report"}).click();
  await page.getByText(/30% \(positive tests \/ valid tests/).waitFor();
  assert.equal(await countHistory("lab"),1);
  pass("Laboratory report and positivity calculation");
  await logout();

  await login("state_admin");
  await page.getByRole("heading",{name:"District intelligence"}).waitFor();
  await selectRun("run_demo");
  await page.getByRole("link",{name:"Notifications",exact:true}).click();
  await page.waitForURL("**/notifications");
  await page.locator(".alert-row").first().waitFor();
  await page.getByRole("link",{name:"Back to Command Centre"}).click();
  await page.waitForURL(origin+"/");
  pass("Live alert list and notification bell return navigation");
  await nav("Reporter Accounts");
  await page.getByRole("heading",{name:"Reporter Accounts & Assignments"}).waitFor();
  await page.getByLabel("Accounts run").selectOption("run_portal");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Accounts run"]')?.value==="run_portal");
  await nav("Command Centre");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Simulation run"]')?.value==="run_portal");
  await nav("Reporter Accounts");
  await page.getByLabel("New account role").selectOption("laboratory_reporter");
  await page.getByLabel(/DEMO-L01/).waitFor();
  await page.getByLabel("Accounts run").selectOption("run_demo");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Accounts run"]')?.value==="run_demo");
  await nav("Command Centre");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Simulation run"]')?.value==="run_demo");
  await nav("Reporter Accounts");
  const testEmail="integration_"+randomUUID().slice(0,8)+"@demo.invalid";
  const createPanel=page.locator("section").filter({has:page.getByRole("heading",{name:"Create reporter account",exact:true})});
  await createPanel.getByLabel("New account email").fill(testEmail);
  await createPanel.getByLabel("New account password").fill(password);
  await createPanel.getByLabel("New account role").selectOption("hospital_reporter");
  await createPanel.getByLabel(/DEMO-F01/).check();
  await createPanel.getByRole("button",{name:"Create reporter account"}).click();
  await page.getByText("Created "+testEmail,{exact:false}).waitFor();
  await page.locator("tr",{hasText:testEmail}).getByRole("button",{name:"Manage"}).click();
  const editPanel=page.locator("section").filter({has:page.getByRole("heading",{name:new RegExp("Update "+testEmail)})});
  await editPanel.getByLabel(/DEMO-F01/).uncheck();
  await editPanel.getByLabel(/DEMO-F02/).check();
  await editPanel.getByRole("button",{name:"Save account changes"}).click();
  await page.getByText("Saved "+testEmail,{exact:false}).waitFor();
  const accounts=await get("reporting/accounts?simulation_run_id=run_demo");
  assert.deepEqual(accounts.find(a=>a.email===testEmail).facility_ids,["DEMO-F02"]);
  pass("Reporter account creation and facility reassignment");
  await nav("Shield");
  await page.getByRole("heading",{name:"Resource planning"}).waitFor();
  await page.getByRole("button",{name:"Compare scenario"}).click();
  await page.getByRole("table",{name:"Scenario"}).waitFor();
  await page.getByRole("button",{name:"Submit for review"}).click();
  await page.getByText(/Allocation proposal/, {exact:false}).first().waitFor();
  await nav("Bridge");
  await page.getByLabel("Plan action reason").fill("Rehearsal: verify reserve and approve proposal only.");
  await page.getByRole("button",{name:"approve",exact:true}).click();
  await page.getByText(/approved \(v2\)/i).first().waitFor();
  pass("Staff what-if scenario, allocation proposal and approval without dispatch");
  await nav("Command Centre");
  await selectRun("run_portal");
  await page.getByRole("button",{name:"Next day"}).click();
  await page.waitForFunction(()=>document.querySelector("input[type=date]")?.value==="2023-09-18");
  await text("3/3").waitFor();
  await text("145").waitFor();
  const portal=(await get("simulation-runs")).find(r=>r.simulation_run_id==="run_portal");
  assert.equal(portal.state_version,2);
  pass("Admin replay published portal reporting data at the new pin");
  await logout();

  await login("district_officer");
  await page.getByRole("heading",{name:"District intelligence"}).waitFor();
  await selectRun("run_portal");
  await text("3/3").waitFor();
  await text("145").waitFor();
  await text("9/30").waitFor();
  await page.getByText(/30% positivity/).waitFor();
  await nav("Reporting Monitor");
  await page.getByRole("heading",{name:"Reporting Monitor"}).waitFor();
  await page.getByLabel("Monitor run").selectOption("run_demo");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Monitor run"]')?.value==="run_demo");
  await nav("Command Centre");
  assert.equal(await page.getByLabel("Simulation run").inputValue(),"run_demo");
  await nav("Reporting Monitor");
  await page.getByLabel("Monitor run").selectOption("run_portal");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Monitor run"]')?.value==="run_portal");
  await page.getByLabel("Investigation notes").fill("Review 145 fever visits and 9/30 positive tests; confirmed cases unknown.");
  await page.getByRole("button",{name:"Create standalone investigation"}).click();
  await page.getByText(/Created inv_/).waitFor();
  await page.getByRole("link",{name:/Open & review in Bridge/i}).click();
  await page.getByRole("heading",{name:"Investigations & response"}).waitFor();
  await page.getByLabel("Review reason").fill("Verify reporting completeness with both sites.");
  await page.getByRole("button",{name:"investigate",exact:true}).click();
  await text("Verify reporting completeness with both sites.").waitFor();
  assert.match(page.url(), /[?&]case=inv_/);
  await page.reload();
  await text("Verify reporting completeness with both sites.").waitFor();
  await nav("Command Centre");
  assert.equal(await page.getByLabel("Simulation run").inputValue(),"run_portal");
  pass("Officer reads published metrics and persists investigation status/review");
  await logout();

  await login("analyst");
  await page.getByRole("heading",{name:"District intelligence"}).waitFor();
  await selectRun("run_portal");
  await text("3/3").waitFor();
  assert.equal(await page.locator(".navigation").getByText("Bridge",{exact:true}).count(),0);
  assert.equal(await page.locator(".navigation").getByText("Shield",{exact:true}).count(),0);
  await go("/bridge");
  await page.getByRole("heading",{name:"Access denied"}).waitFor();
  await action("investigation/plan",{simulation_run_id:"run_portal",inference_run_id:portal.current_inference_run_id,district_id:"DEMO-D01",assigned_user_id:"demo_district_officer",alert_id:null,notes:"Unauthorized test"},403);
  await logout();
  pass("Analyst read-only restrictions and logout");
  assert.deepEqual(errors,[]);
  assert.deepEqual(failedRequests,[]);
  console.log("LIVE ACCEPTANCE PASSED");
} catch(e) {
  console.error("FAILED URL:", page.url());
  console.error("BODY:", (await page.locator("body").innerText().catch(()=> "")).slice(0,6000));
  console.error("Page errors:", errors, "API 5xx:", failedRequests);
  throw e;
} finally {
  await browser.close();
}
