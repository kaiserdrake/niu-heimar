import type { PluginImage } from '@9hub/plugin-sdk';
import { scaledSize, type Mark, type Size } from './shapes';
import { context, paint } from './render';

const MB = 1024 * 1024;

export async function inputBlob(image: PluginImage): Promise<Blob> {
  if (image.file) return image.file;
  if (image.blob) return image.blob;
  const url = new URL(image.url!, location.href);
  if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== location.origin)
    throw new Error('Expected a local screenshot.');
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('Could not load screenshot.');
  return response.blob();
}

export async function decode(file: Blob): Promise<HTMLCanvasElement> {
  if (file.size > 25 * MB) throw new Error('Choose an image up to 25 MB.');
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    Object.assign(canvas, scaledSize(image.naturalWidth, image.naturalHeight, 8192));
    const ctx = context(canvas);
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export async function encode(
  source: HTMLCanvasElement,
  marks: readonly Mark[],
  size: Size,
  options?: { forcePng?: boolean },
): Promise<File> {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, size);
  paint(canvas, source, marks, null);
  const toBlob = (type: string) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      result => (result ? resolve(result) : reject(new Error('Image encoding failed.'))),
      type,
      0.92,
    ));
  const png = await toBlob('image/png');
  const data = !options?.forcePng && png.size > 5 * MB ? await toBlob('image/jpeg') : png;
  return new File(
    [data],
    data.type === 'image/png' ? 'annotation.png' : 'annotation.jpg',
    { type: data.type },
  );
}

export async function encodeThumbnailBlob(
  source: HTMLCanvasElement,
  marks: readonly Mark[],
  maxSide = 480,
): Promise<Blob> {
  const full = document.createElement('canvas');
  full.width = source.width;
  full.height = source.height;
  paint(full, source, marks, null);

  const thumbSize = scaledSize(source.width, source.height, maxSide);
  const thumb = document.createElement('canvas');
  thumb.width = thumbSize.width;
  thumb.height = thumbSize.height;
  const ctx = context(thumb);
  ctx.drawImage(full, 0, 0, thumb.width, thumb.height);

  return new Promise<Blob>((resolve, reject) =>
    thumb.toBlob(
      result => (result ? resolve(result) : reject(new Error('Thumbnail encoding failed.'))),
      'image/png',
    ));
}
