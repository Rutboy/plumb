import { describe, expect, it } from "vitest";

import { getTopBarDropdownPosition } from "./dropdown-position";

describe("getTopBarDropdownPosition", () => {
  it("clamps a selector opened at the viewport edge", () => {
    expect(
      getTopBarDropdownPosition(
        { left: 340, top: 8, bottom: 52 },
        { offsetLeft: 0, offsetTop: 0, width: 360, height: 800 },
      ),
    ).toEqual({ left: 168, top: 56, width: 184, maxHeight: 240 });
  });

  it("uses visual viewport offsets and the remaining keyboard-safe height", () => {
    expect(
      getTopBarDropdownPosition(
        { left: 18, top: 120, bottom: 164 },
        { offsetLeft: 12, offsetTop: 96, width: 340, height: 260 },
      ),
    ).toEqual({ left: 20, top: 168, width: 184, maxHeight: 180 });
  });

  it("keeps a usable surface inside a very short visual viewport", () => {
    expect(
      getTopBarDropdownPosition(
        { left: 24, top: 204, bottom: 248 },
        { offsetLeft: 0, offsetTop: 120, width: 390, height: 160 },
      ),
    ).toEqual({ left: 24, top: 128, width: 184, maxHeight: 72 });
  });

  it("flips above a toolbar below a long title rather than clipping choices at the IME", () => {
    expect(
      getTopBarDropdownPosition(
        { left: 16, top: 370, bottom: 414 },
        { offsetLeft: 0, offsetTop: 0, width: 412, height: 470 },
      ),
    ).toEqual({ left: 16, top: 126, width: 184, maxHeight: 240 });
  });

  it("uses the visible surface when neither side fits a complete padded touch row", () => {
    expect(
      getTopBarDropdownPosition(
        { left: 16, top: 30, bottom: 74 },
        { offsetLeft: 0, offsetTop: 0, width: 360, height: 120 },
      ),
    ).toEqual({ left: 16, top: 8, width: 184, maxHeight: 104 });
  });
});
