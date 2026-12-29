const LONGEST_SIDE = 2000;
const SMALLEST_SIDE = 600;
const QUALITIES = [0.8, 0.65, 0.5];

export const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const toJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

/** By its first bytes, as the server decides: a photo named .pdf is still a photo. */
const isPdf = (file: File): Promise<boolean> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result === "%PDF-");
    reader.onerror = () => resolve(false);
    reader.readAsText(file.slice(0, 5));
  });

/**
 * The file to send. A PDF goes as it is. Anything else is redrawn as a JPEG,
 * which leaves behind where and when a photo was taken: the original is never
 * sent. Throws a sentence for the person when that can't be done.
 */
export async function prepareReceipt(file: File, maxMb: number): Promise<File> {
  const max = maxMb * 1024 * 1024;
  if (await isPdf(file)) {
    if (file.size <= max) return file;
    throw new Error(`This file is ${sizeText(file.size)}. The limit is ${maxMb} MB.`);
  }
  let bitmap: ImageBitmap;
  try {
    // Turned upright from the camera's EXIF note, which the new JPEG won't carry.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("Your browser couldn't open this as a photo, so it wasn't added. Try a JPEG, PNG or PDF.");
  }
  try {
    const canvas = document.createElement("canvas");
    for (let side = LONGEST_SIDE; side >= SMALLEST_SIDE; side = Math.round(side * 0.8)) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Your browser couldn't prepare this photo, so it wasn't added.");
      // JPEG has no transparency; without this it would turn black.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await toJpeg(canvas, quality);
        if (blob && blob.size <= max) {
          const stem = file.name.replace(/\.[^.]*$/, "") || "receipt";
          return new File([blob], `${stem}.jpg`, { type: "image/jpeg" });
        }
      }
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error(`Couldn't make this image smaller than ${maxMb} MB.`);
}
