const LONGEST_SIDE = 2400;
const QUALITIES = [0.85, 0.7, 0.55, 0.4];

export const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const toJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

/**
 * The file to send: as it is when within the limit, otherwise an image scaled
 * down to a JPEG. Throws a sentence for the person when it can't be made to fit.
 */
export async function prepareReceipt(file: File, maxMb: number): Promise<File> {
  const max = maxMb * 1024 * 1024;
  if (file.size <= max) return file;
  if (!file.type.startsWith("image/")) {
    throw new Error(`This file is ${sizeText(file.size)}. The limit is ${maxMb} MB.`);
  }
  let bitmap: ImageBitmap;
  try {
    // Turned upright from the camera's EXIF note, which the new JPEG won't carry.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("Couldn't read this image to make it smaller.");
  }
  try {
    const canvas = document.createElement("canvas");
    for (let side = LONGEST_SIDE; side >= 600; side = Math.round(side * 0.7)) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) break;
      // JPEG has no transparency; without this it would turn black.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await toJpeg(canvas, quality);
        if (blob && blob.size <= max) {
          return new File([blob], `${file.name.replace(/\.[^.]*$/, "")}.jpg`, { type: "image/jpeg" });
        }
      }
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error(`Couldn't make this image smaller than ${maxMb} MB.`);
}
