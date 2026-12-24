// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Watch } from "./PersonalDashboard";
import { defaults } from "./preferences";
import type { SourceHealth } from "./types";
test("notifications require opt-in and re-arm on a confirmed recovery only", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const delivered = vi.fn();
  vi.stubGlobal(
    "Notification",
    class {
      static permission = "granted";
      constructor() {
        delivered();
      }
    },
  );
  const element = document.createElement("div");
  const root = createRoot(element);
  const sources = [
    {
      source_id: "ercot_pricing",
      state: "healthy",
      collection_state: "healthy",
      consecutive_failures: 0,
      freshness_state: "fresh",
    },
  ] as SourceHealth[];
  const render = (value: number, notify = true, ready = true) =>
    act(() =>
      root.render(
        <Watch
          sources={sources}
          now={2000}
          ready={ready}
          notices={[]}
          rules={{ ...defaults.rules, price: 50, notify }}
          readings={new Map([["price", { ts: 2000, value }]])}
        />,
      ),
    );
  try {
    render(55, false);
    expect(delivered).not.toHaveBeenCalled();
    expect(element.textContent).toContain("55.00");
    render(55);
    render(56);
    render(40, true, false);
    expect(element.textContent).toContain("Waiting");
    render(57);
    expect(delivered).toHaveBeenCalledTimes(1);
    render(40);
    render(50);
    expect(delivered).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
