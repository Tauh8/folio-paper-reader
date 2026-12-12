import assert from "node:assert/strict";

export async function checkColumnHeading(page) {
  await page.goto("/#read/xlj-2");
  await page.reload();
  await page.locator(".paper-selection [data-line]").first().waitFor();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  const layer = page.locator('.page[data-page-number="2"] .paper-selection');
  const number = layer.getByText("2", { exact: true });
  const heading = layer.getByText("Related Work", { exact: true });
  assert.equal(await number.getAttribute("data-col"), "2");
  assert.equal(
    await number.getAttribute("data-line"),
    await heading.getAttribute("data-line"),
  );

  async function drag(first, last, reverse = false) {
    await first.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const start = await first.boundingBox(),
      end = await last.boundingBox();
    const a = [start.x + 0.25, start.y + start.height * 0.55];
    const b = [end.x + end.width - 0.25, end.y + end.height * 0.55];
    await page.mouse.move(...(reverse ? b : a));
    await page.mouse.down();
    await page.mouse.move(...(reverse ? a : b), { steps: 10 });
    await page.mouse.up();
    return (await page.locator(".original-excerpt").textContent())
      .replace(/\s+/g, " ")
      .trim();
  }
  const start = layer.getByText("Start here with 2 controls.", { exact: true });
  const end = layer.getByText("Finish with the results.", { exact: true });
  const expected =
    "Start here with 2 controls. Check the observations. Finish with the results.";
  const request = page.waitForRequest((req) =>
    req.url().endsWith("/api/reader/translate"),
  );
  assert.equal(await drag(start, end), expected);
  assert.equal((await request).postDataJSON().text, expected);
  const bands = page.locator(
    '.page[data-page-number="2"] .selection-bands rect',
  );
  assert.ok(
    await bands.evaluateAll(
      (rects) =>
        rects.length === 3 &&
        rects.every(
          (r) =>
            +r.getAttribute("x") + +r.getAttribute("width") <
            0.51 * r.ownerSVGElement.viewBox.baseVal.width,
        ),
    ),
  );
  assert.equal(await drag(number, heading), "2 Related Work");
  assert.equal(await drag(start, end, true), expected);
  const cross = await drag(
    layer.getByText("Last line on the left.", { exact: true }),
    heading,
  );
  assert.match(
    cross,
    /^Last line on the left\..*The right column continues here\..*2 Related Work$/,
  );
}
