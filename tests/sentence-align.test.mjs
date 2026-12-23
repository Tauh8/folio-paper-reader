import test from "node:test";
import assert from "node:assert/strict";
import {
  splitEnglishSentences,
  splitTranslatedSentences,
  findMatchingBlock,
  alignRangeToTranslation,
  alignPdfSelectionToBlocks,
  alignMarkdownOffsetToBlock,
  alignMarkdownSelectionToBlock,
} from "../app/desk/sentenceAlign.ts";

test("splitEnglishSentences preserves abbreviations and decimal numbers", () => {
  const text =
    "Fig. 1 shows our robot achieving 64.2% accuracy vs. 50.2% in Smith et al. [7]. Next, Eq. 2 defines the loss.";
  const sents = splitEnglishSentences(text);
  assert.equal(sents.length, 2);
  assert.match(sents[0].text, /^Fig\. 1 shows .*\[7\]\.$/);
  assert.equal(sents[1].text, "Next, Eq. 2 defines the loss.");
});

test("splitTranslatedSentences handles CJK punctuation and citations", () => {
  const text =
    "现有无线导航方法在仿真中训练策略，并在未见过的建筑中到达信号源 [24, 19, 17]。然而，这类策略是根据一种机器人所获得的观测进行学习的。此外，在视觉导航中，仿真训练的策略在仿真器之外会失去大部分成功率 [7]。";
  const sents = splitTranslatedSentences(text);
  assert.equal(sents.length, 3);
  assert.match(sents[0].text, /\[24, 19, 17\]。$/);
  assert.match(sents[2].text, /\[7\]。$/);
});

test("alignPdfSelectionToBlocks matches hyphenated PDF text and centers exact translated sentence", () => {
  const blocks = [
    {
      id: "p1-b0",
      kind: "paragraph",
      page: 1,
      y: 0.25,
      text: "Existing wireless navigation methods train a policy in simulation and reach the source of a signal in unseen buildings [24, 19, 17]. Such a policy, however, is learned from the observations of one kind of robot, so a different body or sensor requires retraining. Moreover, in visual navigation, policies trained in simulation have lost most of their success outside the simulator [7].",
      translation:
        "现有无线导航方法在仿真中训练策略，并在未见过的建筑中到达信号源 [24, 19, 17]。然而，这类策略是根据一种机器人所获得的观测进行学习的，因此若使用不同的机身或传感器，就需要重新训练。此外，在视觉导航中，仿真训练的策略在仿真器之外会失去大部分成功率 [7]。",
    },
    {
      id: "p1-b1",
      kind: "paragraph",
      page: 1,
      y: 0.55,
      text: "Combining the two lines of work would bring the benefits of both.",
      translation: "将这两条研究路线结合起来，可以兼得两者的优势。",
    },
  ];

  // Note soft hyphenation "build- ings" copied directly from two-column PDF
  const pdfSelection =
    "Existing wireless navigation methods train a policy in simulation and reach the source of a signal in unseen build- ings [24, 19, 17].";
  const aligned = alignPdfSelectionToBlocks(blocks, 1, pdfSelection, 0.28);
  assert.ok(aligned);
  assert.equal(aligned.blockId, "p1-b0");
  assert.match(aligned.origText, /^Existing wireless navigation methods/);
  assert.equal(
    aligned.transText,
    "现有无线导航方法在仿真中训练策略，并在未见过的建筑中到达信号源 [24, 19, 17]。",
  );
  assert.ok(aligned.transRange);
  assert.equal(
    blocks[0].translation.slice(aligned.transRange[0], aligned.transRange[1]),
    aligned.transText,
  );
});

test("alignRangeToTranslation uses citation anchors even when sentence counts differ", () => {
  const src =
    "First we introduce the task setup. Prior methods fail in novel rooms [7]. Finally we evaluate on TurtleBot 4 with 64.2% success.";
  // Suppose the translator merged the first sentence into two Chinese clauses
  const tr =
    "首先，我们介绍任务设定。该设定要求无先验地图。先前方法在未见过的房间中会失效 [7]。最后，我们在 TurtleBot 4 上取得了 64.2% 的成功率。";

  const match = findMatchingBlock(
    [
      {
        id: "b1",
        kind: "paragraph",
        page: 2,
        y: 0.4,
        text: src,
        translation: tr,
      },
    ],
    2,
    "Prior methods fail in novel rooms [7].",
  );
  assert.ok(match);
  const res = alignRangeToTranslation(src, tr, match.origRange);
  assert.ok(res.transRange);
  assert.equal(
    tr.slice(res.transRange[0], res.transRange[1]),
    "先前方法在未见过的房间中会失效 [7]。",
  );
});

test("alignMarkdownOffsetToBlock maps clicked Chinese sentence back to exact English sentence", () => {
  const block = {
    id: "p2-b3",
    kind: "paragraph",
    page: 2,
    y: 0.42,
    text: "Our zero-shot method requires no retraining. On 1009 tasks in simulated homes, adding Wi-Fi raises the success rate from 16.4% to 55.7%. Real robot experiments confirm these findings.",
    translation:
      "我们的零样本方法无需重新训练。在仿真家庭的 1009 项任务中，加入 Wi-Fi 将成功率从 16.4% 提升至 55.7%。真实机器人实验进一步验证了这些结论。",
  };

  const offset = block.translation.indexOf("16.4%");
  const aligned = alignMarkdownOffsetToBlock(block, offset, true);
  assert.ok(aligned);
  assert.equal(aligned.source, "markdown");
  assert.match(aligned.origText, /16\.4% to 55\.7%/);
  assert.match(aligned.transText, /16\.4% 提升至 55\.7%/);
});

test("alignMarkdownSelectionToBlock maps selected Chinese phrase or multi-sentence span back to English", () => {
  const block = {
    id: "p2-b3",
    kind: "paragraph",
    page: 2,
    y: 0.42,
    text: "Our zero-shot method requires no retraining. On 1009 tasks in simulated homes, adding Wi-Fi raises the success rate from 16.4% to 55.7%. Real robot experiments confirm these findings.",
    translation:
      "我们的零样本方法无需重新训练。在仿真家庭的 1009 项任务中，加入 Wi-Fi 将成功率从 16.4% 提升至 55.7%。真实机器人实验进一步验证了这些结论。",
  };

  // Single-sentence partial highlight ("加入 Wi-Fi 将成功率")
  const s1 = block.translation.indexOf("加入 Wi-Fi");
  const e1 = s1 + "加入 Wi-Fi 将成功率".length;
  const single = alignMarkdownSelectionToBlock(block, [s1, e1], true);
  assert.ok(single);
  assert.equal(single.source, "markdown");
  assert.match(single.origText, /16\.4% to 55\.7%/);
  assert.match(single.transText, /16\.4% 提升至 55\.7%/);

  // Two-sentence highlight spanning sentences 1 and 2
  const s2 = block.translation.indexOf("无需重新训练");
  const e2 = block.translation.indexOf("55.7%") + 5;
  const multi = alignMarkdownSelectionToBlock(block, [s2, e2], true);
  assert.ok(multi);
  assert.match(multi.origText, /^Our zero-shot method/);
  assert.match(multi.origText, /55\.7%\.$/);
  assert.doesNotMatch(multi.origText, /Real robot/);
});
