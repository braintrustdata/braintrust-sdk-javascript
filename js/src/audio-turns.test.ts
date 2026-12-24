import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { inTurns } from "./audio-turns";

test("turns are shared with other packages, and survive a waiter that throws", async () => {
  const shared: { waiting: (() => void)[]; armed: number } = Reflect.get(
    globalThis,
    Symbol.for("braintrust.audio.turns"),
  );
  const order: string[] = [];
  const work = function* (name: string) {
    order.push(name);
    yield;
    order.push(name);
    return name;
  };
  const uncaught = vi.fn();
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.once("uncaughtException", uncaught);
  onTestFinished(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  });
  const first = inTurns(work("a"));
  shared.waiting.push(() => {
    order.push("other");
    throw new Error("bad waiter");
  });
  expect(await Promise.all([first, inTurns(work("b"))])).toEqual(["a", "b"]);
  expect(order).toEqual(["a", "other", "b", "a", "b"]);
  expect(uncaught).toHaveBeenCalledOnce();
  expect(shared.waiting).toEqual([]);
});
