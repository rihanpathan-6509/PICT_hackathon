// Browser contract exercise with intercepted responses only. No external writes.
import { mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import assert from "node:assert/strict";
process.env.VITE_DATA_MODE = "backend";
await mkdir("../screens", { recursive: true });
const server = await createServer({
  server: { host: "127.0.0.1", port: 5192 },
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.EPIWATCH_CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  let user = false,
    pin = "s1",
    current = 17,
    failed = true,
    refresh = 0,
    once = true,
    version = 1,
    csrf = "first";
  const violations = [],
    keys = new Set();
  const verify = (ok, message) => {
    if (!ok) violations.push(message);
  };
  page.on("dialog", (d) => d.accept());
  page.on("pageerror", (e) => violations.push(e.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname.slice(5);
    const meta = {
      request_id: "req",
      simulation_run_id: "local",
      inference_run_id: pin,
      as_of_timestamp: "2023-09-" + current + "T10:30:00Z",
      data_mode: "mock",
      quality_flags: [],
      status: "ok",
    };
    const reply = (data) => route.fulfill({ json: { data, meta } });
    const error = (status) =>
      route.fulfill({
        status,
        json: { error: { message: "Test failure" }, meta },
      });
    const identity = () => ({
      email: "test@example.org",
      user_id: "test",
      role: "state_admin",
      csrf_token: csrf,
      district_ids: [],
      facility_ids: [],
    });
    if (request.method() === "POST" && path !== "auth/login") {
      verify(request.headers()["x-csrf-token"] === csrf, "csrf");
      if (!path.startsWith("auth/")) {
        const key = request.headers()["idempotency-key"];
        verify(key && !keys.has(key), "idempotency");
        keys.add(key);
      }
    }
    if (path === "auth/me") return user ? reply(identity()) : error(401);
    if (path === "auth/login") {
      user = true;
      return reply(identity());
    }
    if (path === "auth/refresh") {
      refresh++;
      csrf = "rotated";
      return reply(identity());
    }
    if (path === "auth/logout") {
      user = false;
      return reply({ status: "ok" });
    }
    if (path === "simulation-runs")
      return reply([
        {
          simulation_run_id: "local",
          start_date: "2023-09-17",
          end_date: "2023-09-20",
          current_as_of_timestamp: meta.as_of_timestamp,
          current_inference_run_id: pin,
          state_version: version,
          data_mode: "mock",
        },
      ]);
    if (path === "replay/day") {
      verify(
        request.postDataJSON().expected_state_version === version,
        "stale replay version",
      );
      return reply({
        job_id: "job-" + failed,
        inference_run_id: "s2",
        status: "queued",
      });
    }
    if (path.startsWith("jobs/")) {
      if (failed) {
        failed = false;
        return reply({ status: "failed", error_summary: "Test replay failed" });
      }
      pin = "s2";
      current++;
      version++;
      return reply({ status: "succeeded", inference_run_id: pin });
    }
    verify(
      url.searchParams.get("inference_run_id") === pin &&
        url.searchParams.get("simulation_run_id") === "local",
      "bad snapshot " + path,
    );
    if (path === "overview")
      return reply({
        districts: [
          {
            district_id: "TEST",
            name: "Pune",
            reported_cases: current,
            risk_index: null,
            reliability: null,
            investigation_priority: null,
          },
        ],
      });
    if (path === "alerts" && once) {
      once = false;
      return error(401);
    }
    if (path === "forecast/TEST") return error(503);
    if (path === "surveillance/TEST")
      return reply([
        {
          date: meta.as_of_timestamp.slice(0, 10),
          reported_cases: current,
          reporting_completeness: 1,
        },
      ]);
    if (path === "reporting/TEST")
      return reply({
        timeliness: 1,
        expected_reports: 2,
        received_reports: 2,
        blind_spot: false,
      });
    if (path === "risk/TEST")
      return reply({ evidence: [], model_version: null });
    if (path === "resources/TEST")
      return reply({
        observed: { occupied_beds: 0, staffed_beds: 10 },
        forecasts: [],
      });
    if (path === "data-quality")
      return reply({
        sources: [],
        model_statuses: { horizon: "unavailable" },
        quality_flags: [],
      });
    if (path === "dashboard") return error(404);
    if (["clusters", "alerts", "investigations", "facilities"].includes(path))
      return reply([]);
    violations.push("undocumented request " + path);
    return error(404);
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByLabel("Officer email").fill("test@example.org");
  await page.getByLabel("Password", {exact:true}).fill("browser-fixture-only");
  await page.screenshot({ path: "../screens/Login.png" });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByText(/Partial snapshot/).waitFor();
  assert.equal(
    await page.locator(".metric strong").first().textContent(),
    "17",
  );
  assert.equal(await page.locator(".metric strong").nth(5).textContent(), "—");
  assert.equal(refresh, 1);
  const next = page.getByRole("button", { name: "Next day" });
  await next.click();
  await page.getByText(/Test replay failed/).waitFor();
  assert.equal(
    await page.locator("input[type=date]").inputValue(),
    "2023-09-17",
  );
  await next.click();
  await page.waitForFunction(
    () => document.querySelector("input[type=date]").value === "2023-09-18",
  );
  assert.equal(
    await page.locator(".metric strong").first().textContent(),
    "18",
  );
  assert.equal(keys.size, 2);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Password", {exact:true}).waitFor();
  assert.deepEqual(violations, []);
  assert.equal(user, false);
  console.log(
    "Intercepted API checks passed: auth, refresh, CSRF, pins, unavailable forecast, failed and successful replay, distinct idempotency keys, sign-out",
  );
} finally {
  await browser.close();
  await server.close();
}
