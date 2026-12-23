// One same-origin, bounded report per visible session. No selectors, URLs,
// timestamps, user identifiers or persistent client state are sent.
type Values = Partial<
  Record<"chart" | "range" | "shift_milli" | "interaction" | "largest_paint", number>
>;
let values: Values | undefined;
let rangeStarted = 0;
let duration = 0;
export function observeDashboard() {
  if (
    typeof PerformanceObserver === "undefined" ||
    navigator.doNotTrack === "1" ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl ||
    document.hidden
  )
    return;
  values = {};
  const observers: PerformanceObserver[] = [];
  for (const type of ["layout-shift", "largest-contentful-paint", "event"]) {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue;
    const observer = new PerformanceObserver((list) => {
      if (!values) return;
      for (const row of list.getEntries()) {
        const e = row as PerformanceEntry & {
          value: number;
          hadRecentInput: boolean;
          interactionId: number;
        };
        if (type === "layout-shift" && !e.hadRecentInput)
          values.shift_milli = (values.shift_milli ?? 0) + e.value * 1000;
        if (type === "largest-contentful-paint") values.largest_paint = e.startTime;
        if (type === "event" && e.interactionId)
          values.interaction = Math.max(values.interaction ?? 0, e.duration);
      }
    });
    observer.observe({ type, buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    observers.push(observer);
  }
  function report() {
    if (!values || !document.hidden) return;
    for (const observer of observers) observer.disconnect();
    const data = values;
    values = undefined;
    if (navigator.webdriver || !data.chart || !navigator.sendBeacon) return;
    const payload = {
      device: innerWidth <= 760 ? "mobile" : "desktop",
      window: duration <= 86400 ? "day" : duration <= 604800 ? "week" : "long",
      values: Object.fromEntries(
        Object.entries(data).map(([key, n]) => [key, Math.min(120000, Math.round(n))]),
      ),
    };
    navigator.sendBeacon(
      "/api/v1/performance",
      new Blob([JSON.stringify(payload)], { type: "application/json" }),
    );
  }
  document.addEventListener("visibilitychange", report);
}
export function startRangeMeasurement() {
  rangeStarted = performance.now();
}
export function supplyReady(seconds: number) {
  if (!performance.getEntriesByName("ercot-supply-ready").length)
    performance.mark("ercot-supply-ready");
  if (!values) return;
  if (!values.chart) {
    values.chart = performance.now();
    duration = seconds;
  }
  if (rangeStarted) {
    values.range = performance.now() - rangeStarted;
    rangeStarted = 0;
  }
}
