export async function readBoardPhoto(uri: string) {
  try {
    const image = new Image();
    image.src = uri;
    await image.decode();
    const scale = Math.min(1, 900 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) throw Error('当前浏览器无法读取照片');
    context.drawImage(image, 0, 0, width, height);
    const rgba = context.getImageData(0, 0, width, height).data;
    return {uri: canvas.toDataURL('image/jpeg', 0.92), width, height, data: new Uint8Array(rgba.buffer)};
  } finally {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  }
}
