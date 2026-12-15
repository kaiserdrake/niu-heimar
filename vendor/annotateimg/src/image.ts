import type { PluginImage } from '@9hub/plugin-sdk';
import { scaledSize, type Mark, type Size } from './shapes';
import { context, paint } from './render';

const MB = 1024 * 1024;

export async function inputBlob(image: PluginImage) {
  if (image.file) return image.file;
  if (image.blob) return image.blob;
  const url = new URL(image.url!, location.href);
  if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== location.origin)
    throw new Error('Expected a local screenshot.');
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('Could not load screenshot.');
  return response.blob();
}

export async function decode(file: Blob) {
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

export async function encode(source: HTMLCanvasElement, marks: Mark[], size: Size, ink: string) {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, size);
  paint(canvas, source, marks, ink);
  const blob = (type: string) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(result => result ? resolve(result) : reject(new Error('Image encoding failed.')), type, 0.92));
  const png = await blob('image/png');
  const data = png.size > 5 * MB ? await blob('image/jpeg') : png;
  return new File([data], data.type === 'image/png' ? 'annotation.png' : 'annotation.jpg', { type: data.type });
}
