const LARGEST = 2000;
const SENDABLE = /^image\/(png|jpeg|gif|webp)$/;

/** Images an agent accepts as they are stay so; others are redrawn, smaller. */
export async function prepareImage(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/'))
    throw new Error(`${file.name || 'This file'} is not an image.`);
  const image = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name || 'This image'} cannot be opened.`);
  });
  const scale = Math.min(1, LARGEST / Math.max(image.width, image.height));
  if (scale === 1 && SENDABLE.test(file.type) && file.size < 4_000_000)
    return file;
  const canvas = new OffscreenCanvas(
    Math.round(image.width * scale),
    Math.round(image.height * scale)
  );
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = await canvas.convertToBlob({ type: 'image/png' });
  if (png.size < 4_000_000) return png;
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}
