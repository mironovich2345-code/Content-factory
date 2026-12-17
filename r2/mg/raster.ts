// Browser-safe checks. The Node render boundary additionally decodes every image.
export class RasterError extends Error {
  constructor(public readonly id: string) {
    super('Invalid or oversized raster: ' + id);
  }
}

export function raster(src: string, id: string) {
  const [prefix, encoded] = src.split(',');
  if (!encoded || encoded.length % 4) throw new RasterError(id);
  const bytes = atob(encoded);
  if (btoa(bytes) !== encoded) throw new RasterError(id);
  const codec = bytes.startsWith('\x89PNG\r\n\x1a\n')
    ? 'png'
    : bytes.startsWith('\xff\xd8\xff')
      ? 'mjpeg'
      : bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
        ? 'webp'
        : undefined;
  if (!codec || prefix !== 'data:image/' + (codec === 'mjpeg' ? 'jpeg' : codec) + ';base64')
    throw new RasterError(id);
  return { bytes, codec };
}
