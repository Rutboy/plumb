import { it, expect } from "vitest";
import { safeSummaryInsertion } from "./summary-markdown";
const asset = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const link = "[Recording](/api/audio/" + asset + ' "kakdela-audio:' + id + '")';
const result = "**Summary**\n\nOne paragraph.\n\n- Decision";
it("splices only after the current occurrence while retaining unrelated bytes", () => {
  const before = "Moved text 📝 \r\n\r\n" + link + "\n\n* [ ] Scheduled\n\n[[Same]]\n";
  const after = safeSummaryInsertion(before, asset, id, result);
  expect(after).toBe(before.replace(link, link + "\n\n" + result));
  expect(safeSummaryInsertion(after!, asset, id, result)).toBeNull();
});
it.each(["", "> " + link, "* " + link, link + "\n\n" + link, link.replace(asset, id), "~~~\n" + link + "\n~~~"])(
  "recovers instead of guessing for %s",
  (body) => {
    expect(safeSummaryInsertion(body, asset, id, result)).toBeNull();
  },
);
it.each(["* [x] Task", "[[Target]]", "<img src=x>", "[See](/api/audio/" + asset + ")", "[ref]: https://example.com"])(
  "blocks protected or ambient content %s",
  (body) => {
    expect(safeSummaryInsertion(link, asset, id, body)).toBeNull();
  },
);

it("does not merge a generated list with a scheduled checklist", () => {
  expect(safeSummaryInsertion(link + "\n\n* [ ] Scheduled", asset, id, "**Summary**\n\n* Decision")).toBeNull();
});
