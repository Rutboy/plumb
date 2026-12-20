import { describe, expect, it } from "vitest";
import { kanbanEdgeVelocity } from "./kanban-touch-sensor";

describe("kanban edge scrolling", () => {
  it("stops away from edges and ramps toward either edge with a bounded speed", () => {
    expect(kanbanEdgeVelocity(150, 0, 300)).toBe(0);
    expect(kanbanEdgeVelocity(52, 0, 300)).toBe(0);
    expect(kanbanEdgeVelocity(26, 0, 300)).toBe(-420);
    expect(kanbanEdgeVelocity(274, 0, 300)).toBe(420);
    expect(kanbanEdgeVelocity(-10, 0, 300)).toBe(-840);
    expect(kanbanEdgeVelocity(310, 0, 300)).toBe(840);
  });

  it("handles clipped and narrow scroll regions without overlapping zones", () => {
    expect(kanbanEdgeVelocity(100, 100, 100)).toBe(0);
    expect(kanbanEdgeVelocity(100, 200, 100)).toBe(0);
    expect(kanbanEdgeVelocity(120, 100, 140)).toBe(0);
    expect(kanbanEdgeVelocity(110, 100, 140)).toBe(-420);
    expect(kanbanEdgeVelocity(130, 100, 140)).toBe(420);
  });
});
