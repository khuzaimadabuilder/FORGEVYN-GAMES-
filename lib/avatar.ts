/**
 * Browser avatar compression: center-crops to a square, resizes to at most
 * 512x512 and encodes as WebP (JPEG fallback) before upload.
 */

export type CompressedAvatar = {
  blob: Blob;
  extension: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
};

const MAX_SIZE = 512;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const QUALITY = 0.8;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

async function loadBitmap(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup?: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to the Image element path.
    }
  }

  const url = URL.createObjectURL(file);
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("Could not read that image."));
    element.src = url;
  });

  return {
    source: image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    cleanup: () => URL.revokeObjectURL(url),
  };
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, QUALITY);
  });
}

export async function compressAvatar(file: File): Promise<CompressedAvatar> {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Choose a JPG, PNG or WebP image.");
  }

  if (file.size === 0) throw new Error("That image is empty.");
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("Profile pictures must be 8 MB or smaller.");
  }

  const loaded = await loadBitmap(file);

  try {
    const side = Math.min(loaded.width, loaded.height);
    if (side < 1) throw new Error("Could not read that image.");

    const target = Math.min(MAX_SIZE, side);
    const canvas = document.createElement("canvas");
    canvas.width = target;
    canvas.height = target;

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image compression is not supported here.");

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#060913";
    ctx.fillRect(0, 0, target, target);
    ctx.drawImage(
      loaded.source,
      (loaded.width - side) / 2,
      (loaded.height - side) / 2,
      side,
      side,
      0,
      0,
      target,
      target,
    );

    let blob = await canvasToBlob(canvas, "image/webp");
    if (!blob || blob.type !== "image/webp") {
      blob = await canvasToBlob(canvas, "image/jpeg");
    }
    if (!blob) throw new Error("Could not compress that image.");

    const chosen = blob.size < file.size ? blob : file;
    const extension =
      chosen.type === "image/webp"
        ? "webp"
        : chosen.type === "image/png"
          ? "png"
          : "jpg";

    return {
      blob: chosen,
      extension,
      originalBytes: file.size,
      compressedBytes: chosen.size,
      width: target,
      height: target,
    };
  } finally {
    loaded.cleanup?.();
  }
}
