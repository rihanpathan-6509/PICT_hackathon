import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { mkdir } from "node:fs/promises";
const errors = [];
const output = "../screens";
process.env.VITE_DATA_MODE = "mock";
await mkdir(output, { recursive: true });
const server = await createServer({
  server: { host: "127.0.0.1", port: 5190 },
});
await server.listen();
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("page", e.message);
  });
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type()))
      console.log(msg.type(), msg.text().slice(0, 140));
  });
  await page.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1")
      ? route.continue()
      : route.abort(),
  );
  const url = server.resolvedUrls.local[0];
  await page.goto(url);
  await page.waitForTimeout(2800);
  console.log((await page.locator("body").innerText()).slice(0, 260));
  {
    const { verify } = await import("./verify.mjs");
    await verify(page, output);
    if (errors.length) throw Error(errors.join(", "));
  }
} finally {
  await browser.close();
  await server.close();
}
