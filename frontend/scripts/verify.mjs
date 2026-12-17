import assert from "node:assert/strict";
export async function verify(page, out) {
  page.setDefaultTimeout(10000);
  const click = async (label) =>
    page.getByRole("button", { name: label, exact: true }).first().click();
  const sidebar = async (label) =>
    page.locator(".navigation").getByText(label, { exact: true }).click();
  const snapshot = async (name) => {
    await page.waitForTimeout(450);
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "html,body,main,.workspace,.workspace>section,.workspace>.split,.workspace>.pair,.workspace>.metrics",
        ),
      ]
        .filter((n) => n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.className || n.tagName),
    );
    console.log(name, "overflow", JSON.stringify(overflow));
    await page.screenshot({ path: out + "/" + name + ".png" });
    assert.deepEqual(overflow, []);
  };
  await page.locator(".place,.fallback").first().waitFor({ timeout: 25000 });
  console.log("MapLibre labels", await page.locator(".place").count());
  await snapshot("Command");
  for (const [name, heading] of [
    ["Pulse", "Outbreak detection"],
    ["Echo", "Reporting intelligence"],
    ["Nexus", "Spatial intelligence"],
    ["Horizon", "Disease and resource forecast"],
    ["Prism", "Risk assessment"],
    ["Shield", "Resource planning"],
    ["Bridge", "Investigations & response"],
    ["Data Trust", "Data trust & provenance"],
  ]) {
    await sidebar(name);
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    if (name === "Nexus")
      await page.locator(".place,.fallback").first().waitFor();
    if (name === "Horizon") await click("14 days");
    await snapshot(name.replace(" ", ""));
  }
  page.on("dialog", (d) => d.accept());
  await sidebar("Shield");
  await click("Compare scenario");
  await page.getByText("staff_gap", { exact: true }).waitFor();
  await click("Submit for review");
  await sidebar("Bridge");
  await page.getByLabel("Review reason").fill("Check staffing limits");
  await click("approve");
  await page.getByText(/DEMO-.*approved/).waitFor();
  await page.getByLabel("Review notes").fill("Check fixtures");
  await click("Assign investigation");
  await page.getByLabel("Review reason").fill("Follow up with district");
  await click("investigate");
  await page.getByText("Follow up with district").waitFor();
  await sidebar("Command Centre");
  await page.getByLabel("Map layer").selectOption("1");
  await click("Fullscreen map");
  await page.keyboard.press("Escape");
  await page.locator(".alerts button").first().click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await click("Play");
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-20",
  );
  await click("Pause");
  await click("Previous day");
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-19",
  );
  await click("Next day");
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-20",
  );
  await click("Previous day");
  await page
    .getByLabel("District", { exact: true })
    .selectOption({ label: "Jalna" });
  await page.getByText("0/1 reporting").waitFor();
  await page.getByLabel("District", { exact: true }).selectOption("");
  await page.getByLabel("Simulation run").selectOption("Recovery");
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-28",
  );
  await page.getByLabel("Simulation run").selectOption("Monsoon");
  await page.waitForFunction(
    () => document.querySelector("input[type=date]")?.value === "2023-09-19",
  );
  await page.getByLabel("Search district or page").fill("Pune");
  await page.locator(".results").getByText("Pune", { exact: true }).waitFor();
  await page.getByLabel("Search district or page").press("Enter");
  console.log(
    "search selected",
    await page.getByLabel("District", { exact: true }).inputValue(),
  );
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByLabel("District", { exact: true }).selectOption("");
  await click("Collapse navigation");
  await click("Toggle sidebar");
  await click("Theme");
  await snapshot("Dark");
  await click("Theme");
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [820, 1080],
    [390, 844],
    [360, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await snapshot("Width-" + width);
  }
  await click("Menu");
  await page.getByRole("dialog").getByText("Echo", { exact: true }).click();
  await page.getByRole("heading", { name: "Reporting intelligence" }).waitFor();
  await snapshot("Mobile-Echo");
  for (const [label, heading] of [
    ["Pulse", "Outbreak detection"],
    ["Nexus", "Spatial intelligence"],
    ["Horizon", "Disease and resource forecast"],
    ["Prism", "Risk assessment"],
    ["Shield", "Resource planning"],
    ["Bridge", "Investigations & response"],
    ["Data Trust", "Data trust & provenance"],
  ]) {
    await click("Menu");
    await page.getByRole("dialog").getByText(label, { exact: true }).click();
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    if (label === "Nexus")
      await page.locator(".place,.fallback").first().waitFor();
    await snapshot("Mobile-" + label.replace(" ", ""));
  }
  console.log("All interaction checks completed");
}
