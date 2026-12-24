import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

const paths = {
  link: "M10 13a5 5 0 0 0 7 .6l4-4a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7-.6l-4 4a5 5 0 0 0 7 7l2-2",
  image:
    "M4 3h16q1 0 1 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 1-2 M3 17l5-5 4 4 5-6 4 5 M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  share: "M12 15V2m-4 4 4-4 4 4M7 10H4v11h16V10h-3",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  close: "M6 6l12 12M6 18 18 6",
  code: "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
};

function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="19"
      height="19"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3.2 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function windowLabel(start: number, end: number) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
  });
  const duration = end - start;
  const unit =
    duration % 86400 === 0 && duration > 86400
      ? 86400
      : duration % 3600 === 0
        ? 3600
        : duration % 60 === 0
          ? 60
          : 1;
  const count = duration / unit;
  const label = unit === 86400 ? "day" : unit === 3600 ? "hour" : unit === 60 ? "minute" : "second";
  return (
    format.formatRange(start * 1000, end * 1000) +
    " · " +
    String(count) +
    " " +
    label +
    (count === 1 ? "" : "s")
  );
}

export function ChartShare({
  path,
  title,
  start,
  end,
  trigger,
  close,
  mobile,
}: {
  path: string;
  title: string;
  start: number;
  end: number;
  trigger: RefObject<HTMLElement | null>;
  close: () => void;
  mobile: boolean;
}) {
  const url = new URL(path, window.location.origin).href;
  const png = url + ".png";
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState("");
  const [failed, setFailed] = useState(false);
  const [image, setImage] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const button = trigger.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.showModal();
    function fit() {
      if (mobile || !button) return;
      const rect = button.getBoundingClientRect();
      const top =
        rect.bottom + 8 + panel.offsetHeight <= innerHeight - 12
          ? rect.bottom + 8
          : rect.top - panel.offsetHeight - 8;
      panel.style.left =
        Math.max(
          12,
          Math.min(rect.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 12),
        ) + "px";
      panel.style.top = Math.max(12, Math.min(top, innerHeight - panel.offsetHeight - 12)) + "px";
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(panel);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
      panel.close();
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      document.body.style.overflow = overflow;
      button?.focus({ preventScroll: true });
    };
  }, [trigger, mobile]);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 2400);
    return () => window.clearTimeout(timer);
  }, [status]);
  useEffect(() => {
    const controller = new AbortController();
    let src = "";
    void fetch(png, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok || response.headers.get("Content-Type") !== "image/png")
          throw new Error("Preview unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setPreview(src);
        setFile(new File([blob], "ercot-chart.png", { type: "image/png" }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [png]);
  const payload = image && file ? { title, files: [file] } : { title, url };
  const canShare =
    typeof navigator.share === "function" && (!image || !!navigator.canShare?.(payload));
  const canCopy = !image || (typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write);
  const type = image ? "image" : "link";
  function dismissMore() {
    if (expanded) more.current?.focus({ preventScroll: true });
    setExpanded(false);
  }
  async function run(action: () => Promise<void>, message = "", text = "") {
    dismissMore();
    setFallback("");
    setStatus("");
    try {
      await action();
      setStatus(message);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setFallback(text);
      setStatus(text ? "Select and copy below" : "Use Save PNG instead");
    }
  }
  function copy(text: string, message: string) {
    void run(() => navigator.clipboard.writeText(text), message, text);
  }
  const nativeButton = canShare && (
    <button
      aria-label={"Share " + type}
      onClick={() => void run(() => navigator.share(payload), "", image ? "" : url)}
    >
      <Icon name="share" />
      {mobile ? "Share" : "Share " + type}
    </button>
  );
  const copyButton = canCopy && (
    <button
      aria-label={"Copy " + type}
      onClick={() => {
        if (image && file)
          void run(
            () => navigator.clipboard.write([new ClipboardItem({ "image/png": file })]),
            "Image copied",
          );
        else copy(url, "Link copied");
      }}
    >
      <Icon name="copy" />
      {mobile ? "Copy" : "Copy " + type}
    </button>
  );
  const save = file && (
    <a download={file.name} href={preview} onClick={dismissMore}>
      <Icon name="save" />
      Save PNG
    </a>
  );
  const nativeFirst = mobile && canShare;
  return createPortal(
    <dialog
      ref={dialog}
      className={"share-chart" + (mobile ? " share-sheet" : "")}
      aria-label="Share chart"
      onCancel={(e) => {
        e.preventDefault();
        if (expanded) dismissMore();
        else close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          if (expanded) dismissMore();
          else close();
        }
      }}
      onClick={(e) => {
        if (expanded && e.target instanceof Element && !e.target.closest(".share-more,button,a"))
          setExpanded(false);
        if (e.target === e.currentTarget) {
          const box = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < box.left ||
            e.clientX > box.right ||
            e.clientY < box.top ||
            e.clientY > box.bottom
          )
            close();
        }
      }}
    >
      <header>
        <div>
          <h2>{mobile ? title : "Share chart"}</h2>
          <p>Public · {windowLabel(start, end)}</p>
        </div>
        <button aria-label="Close share chart" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="share-preview">
        {preview && !failed ? (
          <img
            src={preview}
            alt={title}
            onError={() => {
              setFailed(true);
              setImage(false);
              setFile(undefined);
            }}
          />
        ) : null}
        <div role="status" className={status ? "share-feedback" : undefined}>
          {status || (failed ? "Preview unavailable" : preview ? "" : "Loading preview…")}
        </div>
      </div>
      <div className="share-format" role="group" aria-label="Share format">
        {(["link", "image"] as const).map((format) => (
          <button
            key={format}
            aria-pressed={type === format}
            disabled={format === "image" && !file}
            onClick={() => {
              setExpanded(false);
              setStatus("");
              setFallback("");
              setImage(format === "image");
            }}
          >
            <Icon name={format} />
            {format === "link" ? "Link" : "Image"}
          </button>
        ))}
      </div>
      <div className="share-actions">
        {nativeFirst && nativeButton}
        {copyButton}
        {(!nativeFirst || !canCopy) && save}
        <button
          aria-label="More options"
          ref={more}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name="more" />
        </button>
      </div>
      {expanded && (
        <div className="share-more" role="group" aria-label="More options">
          {nativeFirst && canCopy && save}
          {!mobile && nativeButton}
          <button onClick={() => copy(png, "Image URL copied")}>
            <Icon name="link" />
            Copy image URL
          </button>
          <button
            onClick={() => copy("[![" + title + "](" + png + ")](" + url + ")", "Markdown copied")}
          >
            <Icon name="code" />
            Copy Markdown
          </button>
        </div>
      )}
      {(fallback || failed) && (
        <input
          readOnly
          aria-label={fallback ? "Copy manually" : "Public chart link"}
          value={fallback || url}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </dialog>,
    document.body,
  );
}
