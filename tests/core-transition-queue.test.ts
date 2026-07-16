import { describe, expect, it } from "vitest";

import { SerializedTransitionQueue } from "../src/core/transition-queue";

describe("SerializedTransitionQueue", () => {
  it("does not begin the next transition until the current transition settles", async () => {
    const queue = new SerializedTransitionQueue();
    const order: string[] = [];

    let releaseFirst: () => void = () => undefined;
    const first = queue.run(async () => {
      order.push("first:start");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      order.push("first:end");
    });

    const second = queue.run(async () => {
      order.push("second:start");
    });

    await Promise.resolve();
    expect(order).toEqual(["first:start"]);

    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual([
      "first:start",
      "first:end",
      "second:start"
    ]);
  });

  it("continues after a rejected transition", async () => {
    const queue = new SerializedTransitionQueue();
    const failed = queue.run(async () => {
      throw new Error("expected failure");
    });
    const next = queue.run(async () => 42);

    await expect(failed).rejects.toThrow("expected failure");
    await expect(next).resolves.toBe(42);
  });
});
