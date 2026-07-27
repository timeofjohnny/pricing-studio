"use client";

import { useRef, useState, useTransition } from "react";
import Image from "next/image";
import { ImageUp, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { uploadScreenshotAction } from "@/server/actions/app-actions";
import { cn } from "@/lib/utils";

/**
 * Upload and preview a review screenshot. Files land in `assets/` under a
 * content-hashed name; the document only stores the path.
 */
export function ScreenshotPicker({
  value,
  onChange,
  fallback = null,
  className,
}: {
  value: string | null;
  onChange: (path: string | null) => void;
  /** Shown greyed out when nothing is set here — usually the app-level image. */
  fallback?: string | null;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isPending, startTransition] = useTransition();
  const [dragging, setDragging] = useState(false);

  const upload = (file: File) => {
    const data = new FormData();
    data.set("file", file);
    startTransition(async () => {
      const result = await uploadScreenshotAction(data);
      if (!result.ok) {
        toast.error("Upload failed", { description: result.error });
        return;
      }
      onChange(result.data.path);
      toast.success("Screenshot uploaded");
    });
  };

  const shown = value ?? fallback;
  const inherited = !value && Boolean(fallback);

  return (
    <div className={cn("flex items-start gap-4", className)}>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) upload(file);
        }}
        className={cn(
          "relative grid h-40 w-24 shrink-0 place-items-center overflow-hidden rounded-md border border-dashed bg-muted/40 transition-colors",
          dragging ? "border-primary bg-primary/5" : "hover:border-input hover:bg-muted",
        )}
      >
        {isPending ? (
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        ) : shown ? (
          <Image
            src={`/api/assets/${shown.split("/").map(encodeURIComponent).join("/")}`}
            alt="Review screenshot"
            fill
            sizes="96px"
            className={cn("object-cover", inherited && "opacity-40")}
            unoptimized
          />
        ) : (
          <span className="flex flex-col items-center gap-1 px-2 text-center text-[10px] text-muted-foreground">
            <ImageUp className="size-4" />
            Drop or click
          </span>
        )}
      </button>

      <div className="min-w-0 flex-1 space-y-2">
        <p className="break-all font-mono text-[11px] text-muted-foreground">
          {value ?? (fallback ? `Inherited: ${fallback}` : "No screenshot set")}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="h-7" onClick={() => inputRef.current?.click()}>
            {value ? "Replace" : "Choose file"}
          </Button>
          {value ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-muted-foreground"
              onClick={() => onChange(null)}
            >
              <X className="size-3.5" />
              Clear
            </Button>
          ) : null}
        </div>
        <p className="text-[11px] text-muted-foreground">PNG or JPEG, up to 5 MB.</p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) upload(file);
          event.target.value = "";
        }}
      />
    </div>
  );
}
