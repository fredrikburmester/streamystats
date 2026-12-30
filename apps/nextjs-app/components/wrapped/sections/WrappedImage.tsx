"use client";

import Image, { type ImageProps } from "next/image";
import { type ReactNode, useState } from "react";

interface WrappedImageProps extends Omit<ImageProps, "src" | "onError"> {
  src: string | null;
  /** Shown when there is no image, or when it can't be loaded. */
  fallback: ReactNode;
}

/**
 * Wrapped looks back on titles that may have left Jellyfin since. We still know
 * the image such a title had, so only loading it tells that it's gone.
 */
export function WrappedImage({ src, fallback, ...props }: WrappedImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!src || src === failedSrc) return fallback;

  return <Image {...props} src={src} onError={() => setFailedSrc(src)} />;
}
