import { FORMULA_IMAGE_SIZE } from '../../../../formulaRecognition';

export function formulaPixels(source: CanvasImageSource, width: number, height: number): Uint8Array {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', {willReadFrequently: true});
  if (!context) throw new Error('Image processing is unavailable.');

  const w = canvas.width, h = canvas.height;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, w, h);
  context.drawImage(source, 0, 0, w, h);
  const {data} = context.getImageData(0, 0, w, h);
  const brightness = (index: number) => (data[index]! * 3 + data[index + 1]! * 6 + data[index + 2]!) / 10;
  const background = [0, w - 1, (h - 1) * w, h * w - 1].map(index => brightness(4 * index)).sort((a, b) => a - b);
  const level = (background[1]! + background[2]!) / 2;
  let left = w, top = h, right = -1, bottom = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (Math.abs(brightness(4 * (y * w + x)) - level) < 36) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) throw new Error('No formula marks were found in the image.');

  const size = FORMULA_IMAGE_SIZE;
  const padding = 12;
  const image = document.createElement('canvas');
  image.width = image.height = size;
  const output = image.getContext('2d');
  if (!output) throw new Error('Image processing is unavailable.');
  output.fillStyle = level < 128 ? '#000' : '#fff';
  output.fillRect(0, 0, size, size);
  output.imageSmoothingQuality = 'high';
  output.drawImage(canvas, left, top, right - left + 1, bottom - top + 1, padding, padding, size - 2 * padding, size - 2 * padding);
  const pixels = output.getImageData(0, 0, size, size).data;
  if (level < 128) {
    for (let index = 0; index < pixels.length; index += 4) {
      pixels[index] = 255 - pixels[index]!;
      pixels[index + 1] = 255 - pixels[index + 1]!;
      pixels[index + 2] = 255 - pixels[index + 2]!;
    }
  }
  return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
}
