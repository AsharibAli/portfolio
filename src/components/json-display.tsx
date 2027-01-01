"use client";

import React, { useEffect, useMemo, useReducer } from "react";
import {
  AlertCircleIcon,
  BotIcon,
  BracesIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  FileTextIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { copyReducer, INITIAL_COPY_STATE } from "@/lib/clipboard-machine";
import { cn } from "@/lib/utils";

interface JsonDisplayProps {
  data: unknown;
  title?: string;
}

const COPY_RESET_MS = 2000;

/**
 * Rendered as real anchors rather than window.open handlers so the endpoints
 * stay crawlable, middle-clickable, and keyboard-navigable.
 */
const ROUTE_LINKS = [
  { label: "For LLMs", href: "/llms.txt", Icon: BotIcon },
  { label: "JSON API Route", href: "/api/profile", Icon: BracesIcon },
  { label: "Markdown API Route", href: "/api/profile.md", Icon: FileTextIcon },
];

/**
 * The button base sets `whitespace-nowrap` and a fixed height, which forces the
 * longer endpoint labels to overflow a half-width column on narrow phones.
 * Below `sm` the labels wrap and the button grows instead.
 */
const TOOLBAR_BUTTON =
  "flex h-auto min-h-9 w-full items-center justify-center gap-1.5 whitespace-normal px-2.5 py-1.5 text-center text-[11px] leading-tight sm:h-9 sm:w-auto sm:whitespace-nowrap sm:px-3 sm:py-2 sm:text-xs md:gap-2 md:px-4 md:text-sm";

const TOOLBAR_ICON = "h-3 w-3 shrink-0 md:h-4 md:w-4";

export function JsonDisplay({ data, title = "API Data" }: JsonDisplayProps) {
  const [copyState, dispatchCopy] = useReducer(copyReducer, INITIAL_COPY_STATE);
  // Computed during render so the JSON is part of the server HTML
  // instead of popping in after hydration.
  const jsonString = useMemo(() => JSON.stringify(data, null, 2), [data]);

  // Reset feedback after COPY_RESET_MS; keyed on nonce so rapid clicks restart the timer cleanly.
  const copyNonce = copyState.kind === "idle" ? 0 : copyState.nonce;
  useEffect(() => {
    if (copyNonce === 0) return;
    const timer = window.setTimeout(() => dispatchCopy({ type: "RESET" }), COPY_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [copyNonce]);

  const copyToClipboard = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      dispatchCopy({ type: "FAILED" });
      return;
    }
    try {
      await navigator.clipboard.writeText(jsonString);
      dispatchCopy({ type: "SUCCEEDED" });
    } catch {
      dispatchCopy({ type: "FAILED" });
    }
  };

  const downloadJson = () => {
    const blob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "resume-data.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const liveAnnouncement =
    copyState.kind === "copied"
      ? "Profile JSON copied to clipboard."
      : copyState.kind === "failed"
        ? "Could not copy to clipboard. Use Download JSON instead."
        : "";

  return (
    <div className="mx-auto w-full max-w-6xl space-y-3 sm:space-y-4">
      <Card className="p-0">
        <CardHeader className="mb-0 px-3 py-2 sm:px-4 sm:py-2.5 md:px-6 md:py-3">
          <div className="flex flex-col justify-center gap-2 sm:min-h-[3.5rem] sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-center text-base font-semibold leading-none sm:text-left sm:text-xl sm:leading-7 md:text-2xl md:leading-8">
              {title}
            </h2>
            <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:justify-end sm:gap-2">
              <Button
                onClick={copyToClipboard}
                variant="outline"
                size="sm"
                className={TOOLBAR_BUTTON}
                data-copy-state={copyState.kind}
              >
                {copyState.kind === "copied" ? (
                  <>
                    <CheckIcon className={TOOLBAR_ICON} />
                    <span>Copied!</span>
                  </>
                ) : copyState.kind === "failed" ? (
                  <>
                    <AlertCircleIcon className={TOOLBAR_ICON} />
                    <span>Copy failed</span>
                  </>
                ) : (
                  <>
                    <CopyIcon className={TOOLBAR_ICON} />
                    <span>Copy data</span>
                  </>
                )}
              </Button>

              <Button
                onClick={downloadJson}
                variant="outline"
                size="sm"
                className={TOOLBAR_BUTTON}
              >
                <DownloadIcon className={TOOLBAR_ICON} />
                <span>Download JSON</span>
              </Button>

              {ROUTE_LINKS.map(({ label, href, Icon }, index) => (
                <Button
                  key={href}
                  asChild
                  variant="outline"
                  size="sm"
                  className={cn(
                    TOOLBAR_BUTTON,
                    index === ROUTE_LINKS.length - 1 && "col-span-2 sm:col-span-1",
                  )}
                >
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    <Icon className={TOOLBAR_ICON} />
                    <span>{label}</span>
                  </a>
                </Button>
              ))}
            </div>
          </div>
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {liveAnnouncement ? <span key={copyNonce}>{liveAnnouncement}</span> : null}
          </span>
        </CardHeader>
      </Card>

      <Card className="p-0">
        <CardContent className="p-0">
          <div className="max-h-[58dvh] overflow-auto overscroll-contain sm:max-h-[75vh]">
            <pre className="whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-relaxed text-foreground sm:whitespace-pre sm:break-normal sm:p-4 sm:text-sm sm:leading-5 md:p-6">
              <code className="language-json">{jsonString}</code>
            </pre>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
