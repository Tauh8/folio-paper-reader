import assert from "node:assert/strict";

// Measure the rendered text itself: an ellipsized cell still has the full textContent.
function textFits(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const box = element.getBoundingClientRect();
  const lines = [...range.getClientRects()];
  return (
    lines.length > 1 &&
    lines.every(
      (line) =>
        line.left >= box.left - 1 &&
        line.right <= box.right + 1 &&
        line.top >= box.top - 1 &&
        line.bottom <= box.bottom + 1,
    )
  );
}

export async function checkLibraryTitles(page) {
  await page.goto("/");
  const row = page
    .locator(".paper-row")
    .filter({ hasText: "MultilingualRetrieval" });
  const original = row.locator(".native-paper-title > span:last-child");
  const translation = row.locator(".translated-title");
  await page.click('button[aria-label="详细表格"]');
  const folder = page.getByLabel("按文件夹筛选");
  await folder.selectOption({
    label: await row.locator(".table-folder").getAttribute("title"),
  });
  const previous = page.viewportSize();
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await original.evaluate(textFits), "original title at " + width);
    assert.ok(
      await translation.evaluate(textFits),
      "translated title at " + width,
    );
    const source = await original.boundingBox();
    const translated = await translation.boundingBox();
    assert.ok(
      width <= 1000
        ? translated.y >= source.y + source.height - 1
        : translated.x >= source.x + source.width,
      "bilingual title placement at " + width,
    );
    for (const selector of [".table-scroller", ".library-scroll"]) {
      assert.ok(
        await page
          .locator(selector)
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        selector + " overflows at " + width,
      );
    }
  }
  await row.getByRole("checkbox").check();
  await page.getByRole("button", { name: "移动选中 1 篇" }).waitFor();
  await row.getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "原文标题" }).click();
  await page.click('button[aria-label="书架视图"]');
  const cardTitle = page
    .locator(".card-info h3")
    .filter({ hasText: "MultilingualRetrieval" });
  assert.ok(await cardTitle.evaluate(textFits), "shelf title at 320");
  await page.click('button[aria-label="详细表格"]');
  await page.setViewportSize(previous);
  await folder.selectOption("");
  const sample = page.getByRole("button", {
    name: "Reading across columns",
    exact: true,
  });
  await sample.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL("**/#read/xlj-1");
  console.log(
    "Bilingual library titles, responsive rows, shelf and keyboard opening passed.",
  );
}
